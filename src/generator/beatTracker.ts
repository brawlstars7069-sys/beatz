export interface BeatTrackResult {
  bpm: number;
  beatPeriod: number;
  beatOffset: number;
  /** Exact DP-tracked beat timestamps (seconds), sorted ascending. */
  beats: number[];
  /** Index mod 4 representing the strongest 4/4 downbeat phase. */
  downbeatPhase: number;
  confidence: number;
}

const MIN_BPM = 65;
const MAX_BPM = 195;
const PREFERRED_BPM = 118;
const TEMPO_PRIOR_SIGMA = 0.36;
const DP_ALPHA = 180; // Ellis (2007) tempo transition stiffness

function logNormalPrior(bpm: number): number {
  const logDist = Math.log2(bpm / PREFERRED_BPM);
  return Math.exp(-(logDist * logDist) / (2 * TEMPO_PRIOR_SIGMA * TEMPO_PRIOR_SIGMA));
}

function parabolicOffset(ym1: number, y0: number, yp1: number): number {
  const denom = ym1 - 2 * y0 + yp1;
  if (Math.abs(denom) < 1e-9) return 0;
  return Math.max(-0.5, Math.min(0.5, 0.5 * (ym1 - yp1) / denom));
}

/**
 * High-precision tempo estimation (< 0.05 BPM accuracy) via unbiased autocorrelation,
 * comb-filter harmonic reinforcement, 3-point parabolic interpolation, and octave check.
 */
export function estimateTempo(
  beatEnv: Float32Array,
  subKick: Float32Array,
  hopSec: number,
): { bpm: number; confidence: number } {
  const n = beatEnv.length;
  if (n < 48) return { bpm: 120, confidence: 0 };

  const minLag = Math.max(4, Math.floor((60 / MAX_BPM) / hopSec));
  const maxLag = Math.min(Math.floor(n * 0.4), Math.ceil((60 / MIN_BPM) / hopSec) + 2);
  const acLen = Math.min(n - 2, maxLag * 4 + 4);

  // Use up to 110s centered on the track for speed on very long songs
  const evalLen = Math.min(n, Math.round(110 / hopSec));
  const startIdx = Math.max(0, Math.floor((n - evalLen) / 2));

  // Unbiased autocorrelation (mean-subtracted positive emphasis)
  let mean = 0;
  for (let i = startIdx; i < startIdx + evalLen; i++) mean += beatEnv[i];
  mean /= Math.max(1, evalLen);

  const sig = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = beatEnv[i] - mean * 0.65;
    sig[i] = v > 0 ? v : 0;
  }

  const ac = new Float32Array(acLen);
  const acKick = new Float32Array(Math.min(acLen, maxLag * 2 + 4));

  for (let lag = Math.max(2, Math.floor(minLag * 0.5)); lag < acLen; lag++) {
    let sum = 0;
    let sumK = 0;
    const end = Math.min(startIdx + evalLen, n - lag);
    const count = end - startIdx;
    if (count <= 0) break;
    const doKick = lag < acKick.length;
    for (let i = startIdx; i < end; i++) {
      sum += sig[i] * sig[i + lag];
      if (doKick) sumK += subKick[i] * subKick[i + lag];
    }
    ac[lag] = sum / count;
    if (doKick) acKick[lag] = sumK / count;
  }

  const sampleArr = (arr: Float32Array, lagFloat: number): number => {
    const idx = Math.floor(lagFloat);
    if (idx < 1 || idx >= arr.length - 1) return 0;
    const frac = lagFloat - idx;
    return arr[idx] * (1 - frac) + arr[idx + 1] * frac;
  };

  // Comb-filter scoring directly per integer lag for crisp peak interpolation
  const comb = new Float32Array(maxLag + 2);
  let bestLag = Math.round((60 / 120) / hopSec);
  let bestScore = -1;
  let secondScore = 0;

  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = 60 / (lag * hopSec);
    if (bpm < MIN_BPM || bpm > MAX_BPM) continue;

    const raw =
      1.0 * sampleArr(ac, lag) +
      0.55 * sampleArr(ac, lag * 2) +
      0.28 * sampleArr(ac, lag * 3) +
      0.18 * sampleArr(ac, lag * 4);
    const kickBoost = 1 + 0.25 * Math.min(1, sampleArr(acKick, lag) / Math.max(1e-5, acKick[lag] + 0.05));
    const prior = logNormalPrior(bpm);
    const score = raw * kickBoost * (0.45 + 0.55 * prior);
    comb[lag] = score;

    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      bestLag = lag;
    } else if (score > secondScore && Math.abs(lag - bestLag) > 3) {
      secondScore = score;
    }
  }

  // 3-point parabolic refinement around best integer lag for < 0.05 BPM precision
  let refinedLag = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    refinedLag = bestLag + parabolicOffset(comb[bestLag - 1], comb[bestLag], comb[bestLag + 1]);
  }
  const primaryBpm = 60 / (refinedLag * hopSec);

  // Octave disambiguation (0.5x, 1x, 2x)
  const octaveCandidates = [primaryBpm * 0.5, primaryBpm, primaryBpm * 2].filter(
    (b) => b >= MIN_BPM && b <= MAX_BPM,
  );
  let finalBpm = primaryBpm;
  let bestOctScore = -1;

  for (const candBpm of octaveCandidates) {
    const lag = (60 / candBpm) / hopSec;
    const harmonic =
      sampleArr(ac, lag) +
      0.5 * sampleArr(ac, lag * 2) +
      0.22 * sampleArr(ac, lag * 3) +
      0.25 * sampleArr(acKick, lag);
    const prior = logNormalPrior(candBpm);
    const sc = harmonic * (0.42 + 0.58 * prior);
    if (sc > bestOctScore) {
      bestOctScore = sc;
      finalBpm = candBpm;
    }
  }

  // Local fine refinement around chosen octave (±0.6 BPM in 0.05 BPM steps)
  let fineBpm = finalBpm;
  let fineBest = -1;
  for (let b = Math.max(MIN_BPM, finalBpm - 0.6); b <= Math.min(MAX_BPM, finalBpm + 0.6); b += 0.05) {
    const lag = (60 / b) / hopSec;
    const raw =
      sampleArr(ac, lag) +
      0.55 * sampleArr(ac, lag * 2) +
      0.28 * sampleArr(ac, lag * 3) +
      0.18 * sampleArr(ac, lag * 4);
    if (raw > fineBest) {
      fineBest = raw;
      fineBpm = b;
    }
  }

  const confidence =
    bestScore > 0 ? Math.min(1, Math.max(0, (bestScore - secondScore * 0.5) / bestScore)) : 0;

  return {
    bpm: Math.round(fineBpm * 20) / 20, // 0.05 BPM precision
    confidence,
  };
}

/**
 * Daniel Ellis (2007) Dynamic Programming Beat Tracker.
 * Stays rock-steady through breakdowns while tracking live tempo drift and exact beat phase.
 */
export function trackBeatsDP(
  beatEnv: Float32Array,
  subKick: Float32Array,
  mid: Float32Array,
  macroEnergy: Float32Array,
  hopSec: number,
  frameOffsetSec: number,
  duration: number,
): BeatTrackResult {
  const { bpm, confidence } = estimateTempo(beatEnv, subKick, hopSec);
  const beatPeriod = 60 / bpm;
  const periodFrames = beatPeriod / hopSec;
  const n = beatEnv.length;

  if (n < Math.max(16, Math.round(periodFrames * 2))) {
    const beats: number[] = [];
    for (let t = 0; t < duration; t += beatPeriod) beats.push(t);
    return { bpm, beatPeriod, beatOffset: 0, beats, downbeatPhase: 0, confidence: 0 };
  }

  // Slightly smoothed pulse curve for DP alignment
  const localPulse = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = i > 0 ? beatEnv[i - 1] : beatEnv[i];
    const b = beatEnv[i];
    const c = i + 1 < n ? beatEnv[i + 1] : beatEnv[i];
    localPulse[i] = 0.15 * a + 0.7 * b + 0.15 * c;
  }

  const minTau = Math.max(2, Math.round(0.65 * periodFrames));
  const maxTau = Math.max(minTau + 1, Math.round(1.5 * periodFrames));
  const penalty = new Float32Array(maxTau + 1);
  for (let tau = minTau; tau <= maxTau; tau++) {
    const ratio = Math.log(tau / periodFrames);
    penalty[tau] = DP_ALPHA * ratio * ratio;
  }

  const cumScore = new Float32Array(n);
  const backlink = new Int32Array(n);
  backlink.fill(-1);

  for (let t = 0; t < n; t++) {
    let bestPrev = -1;
    let bestVal = -Infinity;
    const loTau = Math.min(t, maxTau);

    for (let tau = minTau; tau <= loTau; tau++) {
      const prevIdx = t - tau;
      const val = cumScore[prevIdx] - penalty[tau];
      if (val > bestVal) {
        bestVal = val;
        bestPrev = prevIdx;
      }
    }

    if (bestPrev >= 0 && bestVal > 0) {
      cumScore[t] = localPulse[t] + bestVal;
      backlink[t] = bestPrev;
    } else {
      cumScore[t] = localPulse[t];
      backlink[t] = -1;
    }
  }

  // Find last active audio frame so silent fade-out doesn't shift the end backtrack
  let lastActive = n - 1;
  while (lastActive > Math.round(periodFrames * 2) && macroEnergy[lastActive] < 0.05) {
    lastActive--;
  }

  const searchStart = Math.max(0, lastActive - Math.round(1.5 * periodFrames));
  let endFrame = lastActive;
  let maxEndScore = -Infinity;
  for (let t = searchStart; t <= lastActive; t++) {
    if (cumScore[t] > maxEndScore) {
      maxEndScore = cumScore[t];
      endFrame = t;
    }
  }

  // Backtrack beat frame indices
  const beatFrames: number[] = [];
  let cur = endFrame;
  while (cur >= 0) {
    beatFrames.push(cur);
    cur = backlink[cur];
  }
  beatFrames.reverse();

  // Sub-frame peak refinement (±2 frames parabolic snap onto true transient peak)
  const refinedBeats: number[] = [];
  for (const bf of beatFrames) {
    let peakF = bf;
    let peakV = beatEnv[bf];
    for (let d = -2; d <= 2; d++) {
      const idx = bf + d;
      if (idx >= 0 && idx < n && beatEnv[idx] > peakV) {
        peakV = beatEnv[idx];
        peakF = idx;
      }
    }

    let fracFrame = bf;
    if (peakV > 0.12 && peakV >= beatEnv[bf] * 1.05) {
      fracFrame = peakF;
    }
    if (fracFrame > 0 && fracFrame < n - 1 && beatEnv[fracFrame] > 0.08) {
      fracFrame += parabolicOffset(beatEnv[fracFrame - 1], beatEnv[fracFrame], beatEnv[fracFrame + 1]);
    }
    const tSec = Math.max(0, fracFrame * hopSec + frameOffsetSec);
    if (tSec <= duration) {
      refinedBeats.push(tSec);
    }
  }

  // Ensure monotonic spacing and extrapolate evenly to cover quiet intro / outro
  const beats: number[] = [];
  for (const bt of refinedBeats) {
    if (beats.length === 0 || bt - beats[beats.length - 1] >= beatPeriod * 0.45) {
      beats.push(bt);
    }
  }

  if (beats.length === 0) {
    for (let t = 0; t < duration; t += beatPeriod) beats.push(t);
  } else {
    while (beats[0] - beatPeriod >= 0) {
      beats.unshift(beats[0] - beatPeriod);
    }
    while (beats[beats.length - 1] + beatPeriod <= duration) {
      beats.push(beats[beats.length - 1] + beatPeriod);
    }
  }

  // Detect 4/4 downbeat phase by scoring kick + mid energy across phase ∈ {0,1,2,3}
  const phaseScores = [0, 0, 0, 0];
  for (let k = 0; k < beats.length; k++) {
    const f = Math.round((beats[k] - frameOffsetSec) / hopSec);
    if (f >= 0 && f < n) {
      phaseScores[k % 4] += subKick[f] * 1.2 + mid[f] * 0.7;
    }
  }
  let downbeatPhase = 0;
  for (let p = 1; p < 4; p++) {
    if (phaseScores[p] > phaseScores[downbeatPhase]) downbeatPhase = p;
  }

  const beatOffset = beats.length > 0 ? beats[0] % beatPeriod : 0;
  return {
    bpm,
    beatPeriod,
    beatOffset,
    beats,
    downbeatPhase,
    confidence,
  };
}
