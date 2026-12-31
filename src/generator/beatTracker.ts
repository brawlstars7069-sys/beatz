import type { Difficulty } from '../types/game';

export interface TempoEstimate {
  bpm: number;
  beatOffset: number; // phase offset in seconds within [0, beatPeriod)
  beatPeriod: number;
  confidence: number;
}

const MIN_BPM = 75;
const MAX_BPM = 185;
const PREFERRED_BPM = 120;
const TEMPO_PRIOR_SIGMA = 0.28; // log-space Gaussian width

/**
 * Estimates BPM using autocorrelation + perceptual tempo prior + octave check,
 * then sweeps phase offset against kick/mid onset energy to lock beat 1 accurately.
 */
export function estimateTempoAndPhase(
  onsetEnv: Float32Array,
  kickMidEnv: Float32Array,
  hopSec: number,
): TempoEstimate {
  const n = onsetEnv.length;
  const fallbackPeriod = 60 / 120;
  if (n < 32) {
    return { bpm: 120, beatOffset: 0, beatPeriod: fallbackPeriod, confidence: 0 };
  }

  // Zero-mean envelope for clean autocorrelation
  let mean = 0;
  for (let i = 0; i < n; i++) mean += onsetEnv[i];
  mean /= n;

  const centered = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = onsetEnv[i] - mean;
    centered[i] = v > 0 ? v : v * 0.35;
  }

  const maxLag = Math.min(n - 4, Math.ceil((60 / MIN_BPM) / hopSec) + 2);
  const minLag = Math.max(4, Math.floor((60 / MAX_BPM) / hopSec) - 2);

  // Compute normalized autocorrelation for lags covering [minLag..maxLag*2]
  const acLen = Math.min(n - 2, maxLag * 2 + 2);
  const ac = new Float32Array(acLen);
  // Limit summation window to at most ~90s for speed on long tracks
  const evalLen = Math.min(n, Math.round(90 / hopSec));
  const startIdx = Math.max(0, Math.floor((n - evalLen) / 2));

  for (let lag = Math.max(1, Math.floor(minLag * 0.5)); lag < acLen; lag++) {
    let sum = 0;
    let count = 0;
    const end = Math.min(startIdx + evalLen, n - lag);
    for (let i = startIdx; i < end; i++) {
      sum += centered[i] * centered[i + lag];
      count++;
    }
    ac[lag] = count > 0 ? Math.max(0, sum / count) : 0;
  }

  const sampleAc = (lagFloat: number): number => {
    const idx = Math.floor(lagFloat);
    if (idx < 1 || idx >= acLen - 1) return 0;
    const frac = lagFloat - idx;
    return ac[idx] * (1 - frac) + ac[idx + 1] * frac;
  };

  let bestBpm = 120;
  let bestScore = -1;
  let secondBest = 0;

  for (let bpm = MIN_BPM; bpm <= MAX_BPM; bpm += 0.5) {
    const lag = (60 / bpm) / hopSec;
    if (lag >= acLen - 2) continue;

    // Comb-style harmonic reinforcement (1x beat + 2x bar + 0.5x half-beat)
    const s1 = sampleAc(lag);
    const s2 = sampleAc(lag * 2);
    const sHalf = sampleAc(lag * 0.5);
    const raw = s1 + 0.45 * s2 + 0.18 * sHalf;

    // Log-normal perceptual prior centered at 120 BPM to prevent 70 vs 140 octave flips
    const logDist = Math.log2(bpm / PREFERRED_BPM);
    const prior = Math.exp(-(logDist * logDist) / (2 * TEMPO_PRIOR_SIGMA * TEMPO_PRIOR_SIGMA));
    const score = raw * (0.55 + 0.45 * prior);

    if (score > bestScore) {
      secondBest = bestScore;
      bestScore = score;
      bestBpm = bpm;
    } else if (score > secondBest) {
      secondBest = score;
    }
  }

  // Octave disambiguation check: if double/half tempo has strong peak near 100-150 BPM
  const candidates = [bestBpm * 0.5, bestBpm, bestBpm * 2].filter(
    (b) => b >= MIN_BPM && b <= MAX_BPM,
  );
  let finalBpm = bestBpm;
  let bestFinal = -1;
  for (const bpm of candidates) {
    const lag = (60 / bpm) / hopSec;
    const harmonic = sampleAc(lag) + 0.4 * sampleAc(lag * 2);
    const logDist = Math.log2(bpm / PREFERRED_BPM);
    const prior = Math.exp(-(logDist * logDist) / (2 * TEMPO_PRIOR_SIGMA * TEMPO_PRIOR_SIGMA));
    const weighted = harmonic * (0.48 + 0.52 * prior);
    if (weighted > bestFinal) {
      bestFinal = weighted;
      finalBpm = bpm;
    }
  }

  const beatPeriod = 60 / finalBpm;

  // --- Phase alignment sweep ---
  const phaseSteps = 64;
  const sigmaSec = Math.min(0.045, beatPeriod * 0.1);
  let bestPhase = 0;
  let bestPhaseScore = -1;

  // Use middle-to-full active range of kickMidEnv for clean lock
  const trackDur = n * hopSec;
  for (let p = 0; p < phaseSteps; p++) {
    const phase = (p / phaseSteps) * beatPeriod;
    let score = 0;
    let beatsChecked = 0;
    for (let t = phase; t < trackDur - hopSec; t += beatPeriod) {
      const centerFrame = Math.round(t / hopSec);
      const winFrames = Math.max(1, Math.round((sigmaSec * 2) / hopSec));
      let localMax = 0;
      for (let d = -winFrames; d <= winFrames; d++) {
        const idx = centerFrame + d;
        if (idx >= 0 && idx < n) {
          const dt = idx * hopSec - t;
          const w = Math.exp(-(dt * dt) / (2 * sigmaSec * sigmaSec));
          const val = kickMidEnv[idx] * w;
          if (val > localMax) localMax = val;
        }
      }
      score += localMax;
      beatsChecked++;
    }
    const avgScore = beatsChecked > 0 ? score / beatsChecked : 0;
    if (avgScore > bestPhaseScore) {
      bestPhaseScore = avgScore;
      bestPhase = phase;
    }
  }

  const confidence = bestScore > 0
    ? Math.min(1, Math.max(0, (bestScore - secondBest * 0.5) / bestScore))
    : 0;

  return {
    bpm: Math.round(finalBpm * 2) / 2,
    beatOffset: bestPhase,
    beatPeriod,
    confidence,
  };
}

/**
 * Soft magnetic quantization to the phase-locked musical grid.
 * Events within ±35ms snap exactly to the grid; strong syncopations stay untouched.
 */
export function snapTimeToGrid(
  time: number,
  tempo: TempoEstimate,
  difficulty: Difficulty,
  snapToleranceSec = 0.035,
): number {
  const subdivisions = difficulty === 'easy' ? [1] : difficulty === 'normal' ? [2] : [4, 3];
  let bestTime = time;
  let bestErr = snapToleranceSec;

  for (const sub of subdivisions) {
    const step = tempo.beatPeriod / sub;
    const idx = Math.round((time - tempo.beatOffset) / step);
    const snapped = tempo.beatOffset + idx * step;
    const err = Math.abs(time - snapped);
    if (err <= bestErr) {
      bestErr = err;
      bestTime = snapped;
    }
  }

  return Math.max(0, bestTime);
}
