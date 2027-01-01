import { GRACE_PERIOD_SEC, LANE_COUNT } from '../config/constants';
import type { AnalysisProgress, Chart, ChartEvent, Difficulty } from '../types/game';
import { trackBeatsDP, type BeatTrackResult } from './beatTracker';
import { sanitizeChartEvents } from './chartValidator';
import { analyzeAudioFeatures, timbreCosineSimilarity, type AudioFeatures } from './dsp';
import { computeAudioFingerprint, createChartSeed, createPrng } from './prng';
import { analyzeTrackStructure, getSectionAtTime, type TrackStructureAnalysis } from './sectionAnalyzer';

export interface GenerateChartOptions {
  trackId: string;
  title: string;
  difficulty: Difficulty;
}

interface DifficultyProfile {
  minIoiFloor: number;
  minIoiBeatFrac: number;
  minPeak: number;
  minProminence: number;
  madWeight: number;
  madCap: number;
  domRatio: number;
  beatValTol: number;
  beatDomTol: number;
  npsMin: number;
  npsMax: number;
  allowHold: boolean;
  minHoldSec: number;
  maxHoldSec: number;
  allowCombo: boolean;
  /** Max inter-hit gap for a rapid same-sound run to qualify as a combo tile (sec). */
  comboMaxIoiSec: number;
  comboMaxCps: number;
  comboCooldownSec: number;
  maxMultiLanes: number;
  multiThreshold: number;
  multiCooldown: number;
  multiMinEnergy: number;
  multiAir: number;
  multiThreeEnergy: number;
  multiThreeCross: number;
  multiFourEnergy: number;
  multiFourVal: number;
  multiFourCooldown: number;
  multiFourAir: number;
  dualSingleChance: number;
  dualAir: number;
  dualKick: number;
  dualLead: number;
}

const PROFILES: Record<Difficulty, DifficultyProfile> = {
  easy: {
    minIoiFloor: 0.30,
    minIoiBeatFrac: 0.62,
    minPeak: 0.14,
    minProminence: 0.10,
    madWeight: 0.65,
    madCap: 0.32,
    domRatio: 0.48,
    beatValTol: 0.26,
    beatDomTol: 0.26,
    npsMin: 1.3,
    npsMax: 2.6,
    allowHold: true,
    minHoldSec: 0.36,
    maxHoldSec: 1.5,
    allowCombo: false,
    comboMaxIoiSec: 0,
    comboMaxCps: 0,
    comboCooldownSec: 99,
    maxMultiLanes: 1,
    multiThreshold: 99,
    multiCooldown: 99,
    multiMinEnergy: 99,
    multiAir: 99,
    multiThreeEnergy: 99,
    multiThreeCross: 99,
    multiFourEnergy: 99,
    multiFourVal: 99,
    multiFourCooldown: 99,
    multiFourAir: 99,
    dualSingleChance: 0,
    dualAir: 99,
    dualKick: 99,
    dualLead: 99,
  },
  normal: {
    minIoiFloor: 0.175,
    minIoiBeatFrac: 0.36,
    minPeak: 0.12,
    minProminence: 0.085,
    madWeight: 0.50,
    madCap: 0.28,
    domRatio: 0.42,
    beatValTol: 0.24,
    beatDomTol: 0.24,
    npsMin: 2.0,
    npsMax: 4.2,
    allowHold: true,
    minHoldSec: 0.34,
    maxHoldSec: 1.85,
    allowCombo: true,
    comboMaxIoiSec: 0.135,
    comboMaxCps: 5.5,
    comboCooldownSec: 6.0,
    maxMultiLanes: 2,
    multiThreshold: 0.74,
    multiCooldown: 1.6,
    multiMinEnergy: 0.56,
    multiAir: 0.24,
    multiThreeEnergy: 99,
    multiThreeCross: 99,
    multiFourEnergy: 99,
    multiFourVal: 99,
    multiFourCooldown: 99,
    multiFourAir: 99,
    dualSingleChance: 0.06,
    dualAir: 0.28,
    dualKick: 0.68,
    dualLead: 0.58,
  },
  hard: {
    minIoiFloor: 0.115,
    minIoiBeatFrac: 0.24,
    minPeak: 0.11,
    minProminence: 0.075,
    madWeight: 0.35,
    madCap: 0.24,
    domRatio: 0.36,
    beatValTol: 0.20,
    beatDomTol: 0.22,
    npsMin: 2.8,
    npsMax: 6.2,
    allowHold: true,
    minHoldSec: 0.34,
    maxHoldSec: 2.0,
    allowCombo: true,
    comboMaxIoiSec: 0.105, // Only true fast same-sound rolls (> ~9.5 hits/s)
    comboMaxCps: 6.8,
    comboCooldownSec: 5.5,
    maxMultiLanes: 4,
    multiThreshold: 0.68,
    multiCooldown: 1.1,
    multiMinEnergy: 0.52,
    multiAir: 0.18,
    multiThreeEnergy: 0.66,
    multiThreeCross: 0.74,
    multiFourEnergy: 0.85,
    multiFourVal: 0.92,
    multiFourCooldown: 4.0,
    multiFourAir: 0.26,
    dualSingleChance: 0.10,
    dualAir: 0.22,
    dualKick: 0.65,
    dualLead: 0.55,
  },
  beatz: {
    minIoiFloor: 0.078,
    minIoiBeatFrac: 0.18,
    minPeak: 0.09,
    minProminence: 0.058,
    madWeight: 0.15,
    madCap: 0.18,
    domRatio: 0.27,
    beatValTol: 0.18,
    beatDomTol: 0.18,
    npsMin: 4.0,
    npsMax: 9.0,
    allowHold: true,
    minHoldSec: 0.30,
    maxHoldSec: 2.2,
    allowCombo: true,
    comboMaxIoiSec: 0.082, // Only true fast same-sound rolls (> ~12.2 hits/s)
    comboMaxCps: 8.8,
    comboCooldownSec: 5.0,
    maxMultiLanes: 4,
    multiThreshold: 0.60,
    multiCooldown: 0.65,
    multiMinEnergy: 0.44,
    multiAir: 0.13,
    multiThreeEnergy: 0.62,
    multiThreeCross: 0.68,
    multiFourEnergy: 0.78,
    multiFourVal: 0.86,
    multiFourCooldown: 2.4,
    multiFourAir: 0.18,
    dualSingleChance: 0.20,
    dualAir: 0.16,
    dualKick: 0.58,
    dualLead: 0.48,
  },
};

interface RawOnsetPeak {
  frame: number;
  rawTime: number;
  time: number;
  barIndex: number;
  isBeat: boolean;
  isDownbeat: boolean;
  metricalWeight: number;
  val: number;
  prominence: number;
  score: number;
  kick: number;
  mid: number;
  lead: number;
  air: number;
  macroE: number;
  centroid: number;
  flatness: number;
}

interface ComboRun {
  startTime: number;
  duration: number;
  taps: number;
  startFrame: number;
  centroid: number;
}

function parabolicOffset(ym1: number, y0: number, yp1: number): number {
  const denom = ym1 - 2 * y0 + yp1;
  if (Math.abs(denom) < 1e-9) return 0;
  return Math.max(-0.5, Math.min(0.5, 0.5 * (ym1 - yp1) / denom));
}

function downsampleEnergy(macroEnergy: Float32Array, hopSec: number): { values: number[]; hopSec: number } {
  const targetHop = 0.1;
  const stride = Math.max(1, Math.round(targetHop / hopSec));
  const values: number[] = [];
  for (let i = 0; i < macroEnergy.length; i += stride) {
    values.push(Math.round(macroEnergy[i] * 1000) / 1000);
  }
  return { values, hopSec: stride * hopSec };
}

function localFloorPercentile(env: Float32Array, centerFrame: number, halfWin: number): number {
  const lo = Math.max(0, centerFrame - halfWin);
  const hi = Math.min(env.length - 1, centerFrame + halfWin);
  const vals: number[] = [];
  const stride = Math.max(1, Math.floor((hi - lo + 1) / 32));
  for (let i = lo; i <= hi; i += stride) {
    vals.push(env[i]);
  }
  vals.sort((a, b) => a - b);
  return vals[Math.floor(vals.length * 0.3)] ?? 0;
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

/**
 * Finds the nearest tracked beat index <= t via binary search.
 */
function findPrevBeatIndex(beats: number[], t: number): number {
  let lo = 0;
  let hi = beats.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (beats[mid] <= t) lo = mid + 1;
    else hi = mid - 1;
  }
  return hi;
}

/**
 * Scores a raw onset time against the DP-tracked beat grid WITHOUT discarding off-grid hits.
 */
function alignWithBeatGrid(
  rawTime: number,
  beatTrack: BeatTrackResult,
): { time: number; barIndex: number; isBeat: boolean; isDownbeat: boolean; metricalWeight: number } {
  const beats = beatTrack.beats;
  if (beats.length < 2) {
    return {
      time: rawTime,
      barIndex: Math.floor(rawTime / Math.max(0.5, beatTrack.beatPeriod * 4)),
      isBeat: false,
      isDownbeat: false,
      metricalWeight: 0.85,
    };
  }

  const prevIdx = findPrevBeatIndex(beats, rawTime);
  const k0 = Math.max(0, Math.min(beats.length - 1, prevIdx));
  const b0 = beats[k0];
  const b1 = k0 + 1 < beats.length ? beats[k0 + 1] : b0 + beatTrack.beatPeriod;
  const dt = Math.max(0.2, Math.min(1.5, b1 - b0));

  // Check main beat (either b0 or b1)
  const d0 = Math.abs(rawTime - b0);
  const d1 = Math.abs(rawTime - b1);
  if (d0 <= 0.030 || d1 <= 0.030) {
    const beatIdx = d0 <= d1 ? k0 : Math.min(beats.length - 1, k0 + 1);
    const beatTime = beats[beatIdx];
    const barIndex = Math.floor((beatIdx - beatTrack.downbeatPhase + 4000) / 4);
    const isDownbeat = ((beatIdx - beatTrack.downbeatPhase) % 4 + 4) % 4 === 0;
    return {
      time: 0.75 * rawTime + 0.25 * beatTime, // gentle 25% micro-pull
      barIndex,
      isBeat: true,
      isDownbeat,
      metricalWeight: isDownbeat ? 1.18 : 1.08,
    };
  }

  const barIndex = Math.floor((k0 - beatTrack.downbeatPhase + 4000) / 4);

  // Check 8th-note (0.5)
  const halfTime = b0 + 0.5 * dt;
  if (Math.abs(rawTime - halfTime) <= 0.026) {
    return {
      time: 0.80 * rawTime + 0.20 * halfTime, // gentle 20% pull
      barIndex,
      isBeat: false,
      isDownbeat: false,
      metricalWeight: 0.94,
    };
  }

  // Check 16th-note (0.25, 0.75) or triplet (1/3, 2/3)
  const subFracs = [0.25, 0.75, 1 / 3, 2 / 3];
  for (const frac of subFracs) {
    const st = b0 + frac * dt;
    if (Math.abs(rawTime - st) <= 0.022) {
      return {
        time: rawTime,
        barIndex,
        isBeat: false,
        isDownbeat: false,
        metricalWeight: 0.86,
      };
    }
  }

  // Expressive off-grid hit (syncopation / vocal / rubato) — KEPT at exact audio time!
  return {
    time: rawTime,
    barIndex,
    isBeat: false,
    isDownbeat: false,
    metricalWeight: 0.78,
  };
}

/**
 * Extracts all genuine local onset maxima directly from onsetEnv with sub-frame precision.
 */
function extractRawOnsetPeaks(
  features: AudioFeatures,
  beatTrack: BeatTrackResult,
  duration: number,
): RawOnsetPeak[] {
  const n = features.frameCount;
  const env = features.onsetEnv;
  const floorHalfWin = Math.max(6, Math.round(0.45 / features.hopSec));
  const peaks: RawOnsetPeak[] = [];

  for (let f = 2; f < n - 2; f++) {
    const v = env[f];
    if (v < 0.05) continue;
    // Strict local maximum across ±2 frames (~±23 ms)
    if (v < env[f - 1] || v < env[f + 1] || v < env[f - 2] || v < env[f + 2]) continue;
    // Avoid picking flat plateau duplicates
    if (v === env[f - 1]) continue;

    const macroE = features.macroEnergy[f];
    if (macroE < 0.04 && v < 0.12) continue;

    const frac = parabolicOffset(env[f - 1], v, env[f + 1]);
    const rawTime = Math.max(0, (f + frac) * features.hopSec + features.frameOffsetSec);
    if (rawTime < GRACE_PERIOD_SEC || rawTime > duration - 0.35) continue;

    const floor = localFloorPercentile(env, f, floorHalfWin);
    const prominence = Math.max(0, v - floor * 0.85);
    if (prominence < 0.025) continue;

    const aligned = alignWithBeatGrid(rawTime, beatTrack);
    const score = prominence * aligned.metricalWeight * (0.65 + 0.35 * v);

    peaks.push({
      frame: f,
      rawTime,
      time: aligned.time,
      barIndex: aligned.barIndex,
      isBeat: aligned.isBeat,
      isDownbeat: aligned.isDownbeat,
      metricalWeight: aligned.metricalWeight,
      val: v,
      prominence,
      score,
      kick: features.subKick[f],
      mid: features.mid[f],
      lead: features.lead[f],
      air: features.air[f],
      macroE,
      centroid: features.centroid[f],
      flatness: features.flatness[f],
    });
  }

  return peaks;
}

/**
 * Detects ONLY genuine rapid repetitions of the SAME sound (high timbre cosine similarity
 * and tight centroid stability relative to the opening hit) that are too fast for ordinary
 * single tiles on the chosen difficulty.
 */
function detectSameSoundComboRuns(
  rawPeaks: RawOnsetPeak[],
  features: AudioFeatures,
  profile: DifficultyProfile,
): { combos: ComboRun[]; consumed: Set<number> } {
  const combos: ComboRun[] = [];
  const consumed = new Set<number>();
  if (!profile.allowCombo || profile.comboMaxIoiSec <= 0) {
    return { combos, consumed };
  }

  // Only consider strong clear hits for combo run detection
  const eligibleIndices: number[] = [];
  for (let i = 0; i < rawPeaks.length; i++) {
    const p = rawPeaks[i];
    if (p.val >= 0.20 && p.prominence >= 0.08) {
      eligibleIndices.push(i);
    }
  }

  let lastComboEnd = -999;
  let ptr = 0;

  while (ptr < eligibleIndices.length) {
    const startIdx = eligibleIndices[ptr];
    const startPeak = rawPeaks[startIdx];

    if (startPeak.rawTime < lastComboEnd + profile.comboCooldownSec) {
      ptr++;
      continue;
    }

    const runIndices: number[] = [startIdx];
    let curPtr = ptr + 1;

    while (curPtr < eligibleIndices.length) {
      const nextIdx = eligibleIndices[curPtr];
      const prevPeak = rawPeaks[runIndices[runIndices.length - 1]];
      const nextPeak = rawPeaks[nextIdx];
      const gap = nextPeak.rawTime - prevPeak.rawTime;

      if (gap > profile.comboMaxIoiSec) break;
      if (gap < 0.032) {
        // Ignore sub-32ms double-trigger artifact inside same attack
        curPtr++;
        continue;
      }

      // Limit max combo run length to 1.6s
      if (nextPeak.rawTime - startPeak.rawTime > 1.6) break;

      // Strict SAME-SOUND check anchored to the opening hit p_0 (blocks melody drifts!)
      const sim = timbreCosineSimilarity(features.timbreVecs, startPeak.frame, nextPeak.frame);
      const centDiff = Math.abs(nextPeak.centroid - startPeak.centroid);
      if (sim < 0.88 || centDiff > 0.14) break;

      runIndices.push(nextIdx);
      curPtr++;
    }

    const lastPeak = rawPeaks[runIndices[runIndices.length - 1]];
    const rawSpan = lastPeak.rawTime - startPeak.rawTime;

    if (runIndices.length >= 4 && rawSpan >= 0.28) {
      // Guard: reject continuous tonal/vibrato sustained notes so they become HOLD tiles, not COMBO!
      // Use median per-interval valley ratio (immune to a single release-tail frame dropping to 0).
      let flatSum = 0;
      let flatCnt = 0;
      const interiorLo = Math.min(lastPeak.frame, startPeak.frame + 1);
      const interiorHi = Math.max(interiorLo, lastPeak.frame - 1);
      for (let f = interiorLo; f <= interiorHi; f++) {
        flatSum += features.flatness[f];
        flatCnt++;
      }

      const pairValleys: number[] = [];
      for (let k = 1; k < runIndices.length; k++) {
        const fA = rawPeaks[runIndices[k - 1]].frame;
        const fB = rawPeaks[runIndices[k]].frame;
        const peakRef = Math.max(
          features.sustainEnergy[fA],
          features.bassSustain[fA],
          features.melodySustain[fA],
        );
        let minS = Infinity;
        for (let f = fA; f <= fB; f++) {
          const s = Math.max(
            features.sustainEnergy[f],
            features.bassSustain[f],
            features.melodySustain[f],
          );
          if (s < minS) minS = s;
        }
        if (peakRef > 1e-4) {
          pairValleys.push(minS / peakRef);
        }
      }

      const avgFlatness = flatCnt > 0 ? flatSum / flatCnt : 1;
      const medValleyRatio = pairValleys.length > 0 ? computeMedian(pairValleys) : 0;

      if (avgFlatness < 0.36 && medValleyRatio > 0.74) {
        // Sustained tonal note with vibrato/wobble -> let hold detection handle it!
        ptr++;
        continue;
      }

      const duration = Math.max(0.5, Math.min(1.6, rawSpan + 0.06));
      const maxPlayableTaps = Math.max(3, Math.floor(duration * profile.comboMaxCps));
      const taps = Math.max(3, Math.min(maxPlayableTaps, runIndices.length));

      combos.push({
        startTime: startPeak.time,
        duration,
        taps,
        startFrame: startPeak.frame,
        centroid: startPeak.centroid,
      });

      // Mark all raw peaks inside this combo span (+ safety gap) as consumed
      const consumeFrom = startPeak.rawTime - 0.04;
      const consumeUntil = startPeak.rawTime + duration + 0.12;
      for (let k = 0; k < rawPeaks.length; k++) {
        if (rawPeaks[k].rawTime >= consumeFrom && rawPeaks[k].rawTime <= consumeUntil) {
          consumed.add(k);
        }
      }

      lastComboEnd = startPeak.rawTime + duration;
      ptr = curPtr;
    } else {
      ptr++;
    }
  }

  return { combos, consumed };
}

/**
 * Hybrid Real-Onset + Beat-Guided Salience Musical Chart Engine.
 * - Direct raw STFT peak picking (never misses syncopations, vocals, or fast fills).
 * - Daniel Ellis (2007) DP beat tracker guides metrical salience and road beat lines.
 * - All 4 modes share the calibrated pipeline: anti-hiss filter, Median+MAD floor,
 *   ±0.65s local dominance filter, BPM-independent 2s sliding-window NPS budget,
 *   chord air-space, Pattern 1/2/3 holds, and smooth melodic lane flow.
 * - Combo tiles fire ONLY on ultra-fast same-sound repetitions beyond single-tile speed.
 */
export function generateChartFromMono(
  mono: Float32Array,
  sampleRate: number,
  options: GenerateChartOptions,
  onProgress?: (progress: AnalysisProgress) => void,
): Chart {
  const { trackId, title, difficulty } = options;
  const profile = PROFILES[difficulty];
  const duration = mono.length / sampleRate;

  onProgress?.({ percent: 8, stage: 'Анализ спектра (40-полосный Mel-SuperFlux)...' });
  const features = analyzeAudioFeatures(mono, sampleRate, (frac) => {
    onProgress?.({
      percent: 8 + Math.round(frac * 46),
      stage: 'Анализ спектра (40-полосный Mel-SuperFlux)...',
    });
  });

  onProgress?.({ percent: 58, stage: 'Трекинг бита (DP Beat Tracker)...' });
  const beatTrack = trackBeatsDP(
    features.beatEnv,
    features.subKick,
    features.mid,
    features.macroEnergy,
    features.hopSec,
    features.frameOffsetSec,
    duration,
  );

  onProgress?.({ percent: 66, stage: 'Анализ дропов, разгонов и ям...' });
  const structure: TrackStructureAnalysis = analyzeTrackStructure(features, beatTrack, duration);

  const findTransitionImpact = (time: number): 'drop' | 'surge' | null => {
    for (const tr of structure.transitions) {
      if ((tr.kind === 'drop' || tr.kind === 'surge') && Math.abs(time - tr.time) <= 0.09) {
        return tr.kind;
      }
    }
    return null;
  };

  onProgress?.({ percent: 72, stage: 'Поиск реальных атак и повторов звука...' });
  const fingerprint = computeAudioFingerprint(mono);
  const seed = createChartSeed(trackId, difficulty, fingerprint);
  const rng = createPrng(seed);

  const rawPeaks = extractRawOnsetPeaks(features, beatTrack, duration);

  // 1. Detect strict same-sound ultra-fast combo runs BEFORE normal single selection
  const { combos, consumed } = detectSameSoundComboRuns(rawPeaks, features, profile);

  // 2. Unified calibrated salience-priority thinning across all 4 modes
  const minIoi = Math.max(profile.minIoiFloor, beatTrack.beatPeriod * profile.minIoiBeatFrac);

  // Median + MAD adaptive prominence floor
  let adaptivePromFloor = profile.minProminence;
  const promSample: number[] = [];
  for (let i = 0; i < rawPeaks.length; i++) {
    if (consumed.has(i)) continue;
    if (rawPeaks[i].val >= 0.08) {
      promSample.push(rawPeaks[i].prominence);
    }
  }
  if (promSample.length >= 6) {
    const med = computeMedian(promSample);
    const mad = computeMedian(promSample.map((v) => Math.abs(v - med)));
    adaptivePromFloor = Math.max(
      profile.minProminence,
      Math.min(profile.madCap, med + profile.madWeight * mad),
    );
  }

  const eligiblePeaks: RawOnsetPeak[] = [];
  for (let i = 0; i < rawPeaks.length; i++) {
    if (consumed.has(i)) continue;
    const p = rawPeaks[i];
    if (p.val < profile.minPeak) continue;

    // Anti-hiss / cymbal-wash / vocal-sibilance filter
    if (p.air > 0.55 && p.kick < 0.12 && p.mid < 0.18 && p.lead < 0.22) continue;

    const sec = structure ? getSectionAtTime(structure.sections, p.time) : null;
    const impactKind = findTransitionImpact(p.time);

    // Global Median + MAD floor (main tracked beats get slight tolerance)
    const isStrongBeat = p.isBeat && p.val >= profile.beatValTol && p.prominence >= profile.minProminence;
    if (p.prominence < adaptivePromFloor && !isStrongBeat && !impactKind) continue;

    // Local relative dominance (±0.65s window): drop ghost ripples in dense mixes
    let localMaxVal = p.val;
    for (let j = i - 1; j >= 0 && p.time - rawPeaks[j].time <= 0.65; j--) {
      if (rawPeaks[j].val > localMaxVal) localMaxVal = rawPeaks[j].val;
    }
    for (let j = i + 1; j < rawPeaks.length && rawPeaks[j].time - p.time <= 0.65; j++) {
      if (rawPeaks[j].val > localMaxVal) localMaxVal = rawPeaks[j].val;
    }
    let domRatio = profile.domRatio;
    if (structure && sec) {
      if (sec.kind === 'breakdown') domRatio += 0.06;
      else if (sec.kind === 'buildup') domRatio -= 0.05;
      else if (sec.kind === 'drop' || sec.kind === 'surge') domRatio -= 0.04;
      domRatio = Math.max(0.20, domRatio);
    }
    if (p.val < localMaxVal * domRatio && !(p.isBeat && p.val >= profile.beatDomTol) && !impactKind) continue;

    if (impactKind === 'drop') {
      p.score += 1.6;
    } else if (impactKind === 'surge') {
      p.score += 0.6;
    }

    eligiblePeaks.push(p);
  }

  eligiblePeaks.sort((a, b) => b.score - a.score);

  const acceptedPeaks: RawOnsetPeak[] = [];

  for (const p of eligiblePeaks) {
    const sec = structure ? getSectionAtTime(structure.sections, p.time) : null;
    const effMinIoi =
      structure && sec && (sec.kind === 'drop' || sec.kind === 'surge') && sec.tempoFeel === 2
        ? Math.max(profile.minIoiFloor, minIoi * 0.90)
        : minIoi;

    // Enforce minIoi against already accepted stronger peaks and count notes in ±1.0s window
    let tooClose = false;
    let countIn2s = 0;
    for (let j = 0; j < acceptedPeaks.length; j++) {
      const dt = Math.abs(acceptedPeaks[j].time - p.time);
      if (dt < effMinIoi) {
        tooClose = true;
        break;
      }
      if (dt <= 1.0) {
        countIn2s++;
      }
    }
    if (tooClose) continue;

    // BPM-independent 2s sliding-window NPS cap (scales smoothly with causal section energy on all 4 modes)
    const effE =
      sec?.kind === 'breakdown'
        ? structure.causalFutureE[p.frame]
        : Math.max(p.macroE, structure.causalFutureE[p.frame]);
    const energyFactor = Math.min(1, Math.max(0, (effE - 0.15) / 0.70));
    let targetNps = profile.npsMin + energyFactor * (profile.npsMax - profile.npsMin);
    if (sec) {
      const bdScale =
        difficulty === 'easy' ? 0.78 : difficulty === 'normal' ? 0.75 : difficulty === 'hard' ? 0.74 : 0.72;
      const bdMin =
        difficulty === 'easy' ? 1.1 : difficulty === 'normal' ? 1.6 : difficulty === 'hard' ? 2.2 : 2.4;
      const buildScale = difficulty === 'easy' ? 1.04 : difficulty === 'normal' ? 1.06 : 1.08;
      const dropScale =
        difficulty === 'easy' ? 1.08 : difficulty === 'normal' ? 1.10 : difficulty === 'hard' ? 1.12 : 1.14;
      const npsCap =
        difficulty === 'easy' ? 2.75 : difficulty === 'normal' ? 4.4 : difficulty === 'hard' ? 6.4 : 9.2;

      if (sec.kind === 'breakdown') targetNps = Math.max(bdMin, targetNps * bdScale);
      else if (sec.kind === 'buildup' || sec.kind === 'surge') targetNps = Math.min(npsCap, targetNps * buildScale);
      else if (sec.kind === 'drop') targetNps = Math.min(npsCap, targetNps * dropScale);
    }
    const maxIn2s = Math.round(targetNps * 2.0);
    if (countIn2s >= maxIn2s) continue;

    acceptedPeaks.push(p);
  }

  acceptedPeaks.sort((a, b) => a.time - b.time);

  onProgress?.({ percent: 84, stage: 'Построение типов плиток и эргономики...' });

  // Merge chronological stream of accepted peaks and pre-detected combo runs
  type StreamItem =
    | { kind: 'peak'; time: number; peak: RawOnsetPeak }
    | { kind: 'combo'; time: number; combo: ComboRun };

  const stream: StreamItem[] = [
    ...acceptedPeaks.map((peak) => ({ kind: 'peak' as const, time: peak.time, peak })),
    ...combos.map((combo) => ({ kind: 'combo' as const, time: combo.startTime, combo })),
  ];
  stream.sort((a, b) => a.time - b.time);

  const rawEvents: ChartEvent[] = [];
  let prevLane = Math.floor(rng() * LANE_COUNT);
  let prevFrame = -1;
  let sameLaneStreak = 0;
  let lastHand: 'L' | 'R' = prevLane < 2 ? 'L' : 'R';
  let prevCentroid = acceptedPeaks[0]?.centroid ?? 0.5;
  let lastTime = -1;
  let skipUntilTime = 0;
  let lastMultiTime = -999;
  let lastHoldTime = -999;
  let lastHoldEnd = -999;
  let lastHoldLane = -1;
  let holdChainCount = 0;
  let lastDoubleHoldTime = -999;
  let lastHoldWithTapsTime = -999;

  const combinedSustainAt = (f: number): number =>
    Math.max(features.sustainEnergy[f], features.bassSustain[f], features.melodySustain[f]);

  const measureHoldSpan = (
    env: Float32Array,
    startFrame: number,
    maxHoldSec: number,
    threshRatio = 0.56,
  ): number => {
    const peakS = env[startFrame];
    if (peakS < 0.18) return 0;
    const maxFrames = Math.round(maxHoldSec / features.hopSec);
    const thresh = peakS * threshRatio;
    let endFrame = startFrame;
    for (let f = startFrame + 1; f < Math.min(features.frameCount - 1, startFrame + maxFrames); f++) {
      if (env[f] >= thresh) endFrame = f;
      else break;
    }
    return (endFrame - startFrame) * features.hopSec;
  };

  const handOfLane = (l: number): 'L' | 'R' => (l < 2 ? 'L' : 'R');

  const pickLaneInHand = (hand: 'L' | 'R', centroid: number, avoidLane = -1): number => {
    const pool = hand === 'L' ? [0, 1] : [2, 3];
    const preferred =
      hand === 'L'
        ? centroid < 0.35 ? 0 : 1
        : centroid > 0.65 ? 3 : 2;
    if (preferred !== avoidLane) return preferred;
    return pool.find((l) => l !== avoidLane) ?? pool[0];
  };

  const chooseNextLane = (frame: number, centroid: number, ioi: number): number => {
    const delta = centroid - prevCentroid;
    prevCentroid = centroid;

    // Readable same-sound slow repeat (keeps repeating sound on same lane up to 3x!)
    if (
      prevFrame >= 0 &&
      ioi >= 0.22 &&
      Math.abs(delta) < 0.05 &&
      sameLaneStreak < 2 &&
      timbreCosineSimilarity(features.timbreVecs, prevFrame, frame) >= 0.92
    ) {
      sameLaneStreak++;
      prevFrame = frame;
      return prevLane;
    }

    // Fast streams alternate hands (L={0,1} <-> R={2,3}) for ergonomic playability
    if (ioi < 0.27) {
      const targetHand: 'L' | 'R' = lastHand === 'L' ? 'R' : 'L';
      const handLanes = targetHand === 'L' ? [0, 1] : [2, 3];
      const pick =
        delta > 0.04
          ? handLanes[1]
          : delta < -0.04
            ? handLanes[0]
            : handLanes[rng() < 0.5 ? 0 : 1];
      lastHand = targetHand;
      prevLane = pick;
      prevFrame = frame;
      sameLaneStreak = 0;
      return pick;
    }

    // Melodic contour mapping (smooth flow across all 4 modes to avoid jarring 0->3->0 zigzags)
    let target = prevLane;
    if (delta > 0.22) target += 2;
    else if (delta > 0.07) target += 1;
    else if (delta < -0.22) target -= 2;
    else if (delta < -0.07) target -= 1;
    else if (ioi < 0.55) {
      // Gentle adjacent step on flat melody
      target += prevLane === 0 ? 1 : prevLane === LANE_COUNT - 1 ? -1 : rng() < 0.5 ? 1 : -1;
    }

    target = Math.max(0, Math.min(LANE_COUNT - 1, target));
    if (target === prevLane && ioi < 0.55) {
      target = (prevLane + (rng() < 0.5 ? 1 : 3)) % LANE_COUNT;
    }
    sameLaneStreak = target === prevLane ? sameLaneStreak + 1 : 0;
    lastHand = target < 2 ? 'L' : 'R';
    prevLane = target;
    prevFrame = frame;
    return target;
  };

  for (let i = 0; i < stream.length; i++) {
    const item = stream[i];
    if (item.time < skipUntilTime) continue;

    const ioi = lastTime >= 0 ? item.time - lastTime : 1.0;

    if (item.kind === 'combo') {
      const c = item.combo;
      const lane = chooseNextLane(c.startFrame, c.centroid, ioi);
      rawEvents.push({
        id: 0,
        time: c.startTime,
        lanes: [lane],
        type: 'combo',
        duration: c.duration,
        taps: c.taps,
      });
      lastTime = c.startTime;
      holdChainCount = 0;
      skipUntilTime = c.startTime + c.duration + 0.14;
      continue;
    }

    const p = item.peak;
    const sec = structure ? getSectionAtTime(structure.sections, p.time) : null;
    const impactKind = findTransitionImpact(p.time);
    const isDropImpact = impactKind === 'drop';
    const effE = structure
      ? sec?.kind === 'breakdown'
        ? structure.causalFutureE[p.frame]
        : Math.max(p.macroE, structure.causalFutureE[p.frame])
      : p.macroE;
    const effMinHoldSec = structure && sec?.kind === 'breakdown' ? 0.28 : profile.minHoldSec;
    const nextItemTime = stream[i + 1]?.time ?? duration - 0.3;
    const gapToNext = nextItemTime - p.time;
    const crossBandScore =
      Math.min(1, p.kick) * 0.45 + Math.min(1, p.mid) * 0.35 + Math.min(1, p.lead) * 0.2;
    const prevGap = lastTime >= 0 ? p.time - lastTime : 1.0;

    // Reset alternating hold chain if too much time has elapsed since previous hold ended
    if (p.time - lastHoldEnd > 0.35) {
      holdChainCount = 0;
    }

    // --- PATTERN 2: Synchronized DOUBLE HOLD (both hands hold dual-band sustained chord) ---
    if (
      !isDropImpact &&
      profile.allowHold &&
      difficulty !== 'easy' &&
      p.time - lastDoubleHoldTime >= 4.2 &&
      p.flatness < 0.50 &&
      features.bassSustain[p.frame] >= 0.38 &&
      features.melodySustain[p.frame] >= 0.38 &&
      (p.isDownbeat || crossBandScore >= 0.54) &&
      gapToNext >= effMinHoldSec + 0.14
    ) {
      const maxWin = Math.min(1.8, profile.maxHoldSec, gapToNext - 0.12);
      const dBass = measureHoldSpan(features.bassSustain, p.frame, maxWin, 0.56);
      const dMel = measureHoldSpan(features.melodySustain, p.frame, maxWin, 0.56);
      let commonDur = Math.min(dBass, dMel, maxWin);
      if (commonDur >= Math.max(0.42, profile.minHoldSec)) {
        const halfBeat = beatTrack.beatPeriod / 2;
        const snapped = Math.round(commonDur / halfBeat) * halfBeat;
        if (snapped >= 0.42 && snapped <= maxWin) commonDur = snapped;

        // 1 left-hand lane + 1 right-hand lane with |laneL - laneR| >= 2
        const laneL = rng() < 0.5 ? 0 : 1;
        const validR = [2, 3].filter((r) => r - laneL >= 2);
        const laneR = validR[Math.floor(rng() * validR.length)] ?? 3;

        rawEvents.push(
          { id: 0, time: p.time, lanes: [laneL], type: 'hold', duration: commonDur, taps: 0 },
          { id: 0, time: p.time, lanes: [laneR], type: 'hold', duration: commonDur, taps: 0 },
        );
        lastDoubleHoldTime = p.time;
        lastHoldTime = p.time;
        lastHoldEnd = p.time + commonDur;
        lastHoldLane = laneR;
        holdChainCount = 0;
        lastTime = p.time;
        skipUntilTime = p.time + commonDur + 0.12;
        continue;
      }
    }

    // --- PATTERN 3: Alternating Hold Chain (L -> R -> L legato chord/melody handoffs) ---
    const isInChainWindow =
      lastHoldLane >= 0 &&
      holdChainCount >= 1 &&
      holdChainCount < 4 &&
      p.time >= lastHoldEnd - 0.025 &&
      p.time - lastHoldEnd <= 0.30;

    if (
      profile.allowHold &&
      isInChainWindow &&
      p.flatness < 0.54 &&
      gapToNext >= profile.minHoldSec + 0.06
    ) {
      const maxWin = Math.min(profile.maxHoldSec, gapToNext - (difficulty === 'easy' ? 0.10 : 0.02));
      const peakS = combinedSustainAt(p.frame);
      if (peakS >= 0.18 && maxWin >= profile.minHoldSec) {
        const maxFrames = Math.round(maxWin / features.hopSec);
        const thresh = peakS * 0.56;
        let endF = p.frame;
        for (let f = p.frame + 1; f < Math.min(features.frameCount - 1, p.frame + maxFrames); f++) {
          if (combinedSustainAt(f) >= thresh) endF = f;
          else break;
        }
        let holdDur = Math.min((endF - p.frame) * features.hopSec, maxWin);
        if (holdDur >= Math.max(0.32, profile.minHoldSec)) {
          const nextHand: 'L' | 'R' = handOfLane(lastHoldLane) === 'L' ? 'R' : 'L';
          const lane = pickLaneInHand(nextHand, p.centroid);
          rawEvents.push({
            id: 0,
            time: p.time,
            lanes: [lane],
            type: 'hold',
            duration: holdDur,
            taps: 0,
          });
          lastHoldTime = p.time;
          lastHoldEnd = p.time + holdDur;
          lastHoldLane = lane;
          holdChainCount++;
          lastHand = nextHand;
          prevLane = lane;
          prevFrame = p.frame;
          lastTime = p.time;
          skipUntilTime = p.time + holdDur - (difficulty === 'easy' ? -0.10 : 0.02);
          continue;
        }
      }
    }

    // --- MULTI chord tile (heavy cross-band downbeats / chorus impacts / exact drop impact) ---
    const hasChordAir = prevGap >= profile.multiAir && gapToNext >= profile.multiAir;
    const forceDropChord =
      isDropImpact &&
      hasChordAir &&
      p.val >= 0.42 &&
      crossBandScore >= 0.40;
    const regularMultiOk =
      p.time - lastMultiTime >= profile.multiCooldown &&
      crossBandScore >= profile.multiThreshold &&
      effE >= profile.multiMinEnergy &&
      (p.isDownbeat || (p.isBeat && p.val > 0.78));

    if (profile.maxMultiLanes >= 2 && hasChordAir && (forceDropChord || regularMultiOk)) {
      let laneCount = 2;
      if (forceDropChord) {
        if (
          profile.maxMultiLanes >= 4 &&
          effE >= 0.72 &&
          p.val >= 0.76 &&
          prevGap >= profile.multiFourAir &&
          gapToNext >= profile.multiFourAir
        ) {
          laneCount = 4;
        } else if (profile.maxMultiLanes >= 3 && effE >= 0.56 && crossBandScore >= 0.50) {
          laneCount = 3;
        }
      } else {
        const allowThree =
          effE > profile.multiThreeEnergy &&
          crossBandScore > profile.multiThreeCross &&
          p.isDownbeat;
        if (profile.maxMultiLanes >= 3 && allowThree) {
          laneCount = 3;
        }
        const allowFour =
          effE >= profile.multiFourEnergy &&
          p.val >= profile.multiFourVal &&
          p.isDownbeat &&
          p.time - lastMultiTime >= profile.multiFourCooldown &&
          prevGap >= profile.multiFourAir &&
          gapToNext >= profile.multiFourAir;
        if (profile.maxMultiLanes >= 4 && allowFour) {
          laneCount = 4;
        }
      }

      const chordLanes = new Set<number>();
      if (laneCount === 4) {
        [0, 1, 2, 3].forEach((l) => chordLanes.add(l));
      } else {
        const anchor = chooseNextLane(p.frame, p.centroid, ioi);
        chordLanes.add(anchor);
        while (chordLanes.size < laneCount) {
          const cand =
            chordLanes.size === 1
              ? anchor < 2
                ? 2 + Math.floor(rng() * 2)
                : Math.floor(rng() * 2)
              : Math.floor(rng() * LANE_COUNT);
          chordLanes.add(cand);
        }
      }

      rawEvents.push({
        id: 0,
        time: p.time,
        lanes: Array.from(chordLanes).sort((a, b) => a - b),
        type: 'multi',
        duration: 0,
        taps: 0,
      });
      lastMultiTime = p.time;
      lastTime = p.time;
      holdChainCount = 0;
      continue;
    }

    // --- HOLD tile (Single Hold OR Pattern 1: Hold + Opposite-Hand Single Taps) ---
    const holdCooldown = difficulty === 'easy' ? 0.9 : 0.60;
    if (profile.allowHold && p.flatness < 0.56 && p.time - lastHoldTime >= holdCooldown) {
      // A) Clean single hold when gap to next note fits naturally
      if (gapToNext >= effMinHoldSec + 0.14) {
        const peakS = combinedSustainAt(p.frame);
        if (peakS >= 0.18) {
          // Reserve room for crisp handoff if next note could chain into another hold
          const maxHoldWindow = Math.min(profile.maxHoldSec, gapToNext - (difficulty === 'easy' ? 0.12 : 0.02));
          const maxFrames = Math.round(maxHoldWindow / features.hopSec);
          const minHoldThresh = peakS * 0.56;
          let holdEndFrame = p.frame;
          for (let f = p.frame + 1; f < Math.min(features.frameCount - 1, p.frame + maxFrames); f++) {
            if (combinedSustainAt(f) >= minHoldThresh) holdEndFrame = f;
            else break;
          }
          let holdDur = Math.min((holdEndFrame - p.frame) * features.hopSec, maxHoldWindow);

          if (holdDur >= effMinHoldSec) {
            const halfBeat = beatTrack.beatPeriod / 2;
            const snappedDur = Math.round(holdDur / halfBeat) * halfBeat;
            if (snappedDur >= effMinHoldSec && snappedDur <= maxHoldWindow) {
              holdDur = snappedDur;
            }
            const lane =
              lastHoldLane >= 0 && p.time - lastHoldEnd <= 0.45
                ? pickLaneInHand(handOfLane(lastHoldLane) === 'L' ? 'R' : 'L', p.centroid)
                : chooseNextLane(p.frame, p.centroid, ioi);
            rawEvents.push({
              id: 0,
              time: p.time,
              lanes: [lane],
              type: 'hold',
              duration: holdDur,
              taps: 0,
            });
            lastHoldTime = p.time;
            lastHoldEnd = p.time + holdDur;
            lastHoldLane = lane;
            holdChainCount = 1;
            lastHand = handOfLane(lane);
            prevLane = lane;
            prevFrame = p.frame;
            lastTime = p.time;
            skipUntilTime = p.time + holdDur + (difficulty === 'easy' ? 0.10 : -0.02);
            continue;
          }
        }
      }

      // B) PATTERN 1: Hold on one hand while opposite hand plays 1..4 ordinary single taps!
      if (
        difficulty !== 'easy' &&
        p.time - lastHoldWithTapsTime >= 2.8 &&
        p.flatness < 0.54 &&
        gapToNext < profile.minHoldSec + 0.14
      ) {
        const bPeak = features.bassSustain[p.frame];
        const mPeak = features.melodySustain[p.frame];
        const useBass = bPeak >= mPeak && bPeak >= 0.30;
        const useMel = !useBass && mPeak >= 0.30;

        if (useBass || useMel) {
          const susEnv = useBass ? features.bassSustain : features.melodySustain;
          const susSpan = measureHoldSpan(susEnv, p.frame, 1.65, 0.58);
          if (susSpan >= 0.55) {
            const minTapGap = difficulty === 'beatz' ? 0.10 : 0.13;
            const companions: RawOnsetPeak[] = [];
            let j = i + 1;
            let lastTapT = p.time;
            let blockedByCombo = false;

            while (j < stream.length && companions.length < 4) {
              const nxt = stream[j];
              if (nxt.kind === 'combo') {
                if (nxt.time < p.time + susSpan + 0.12) blockedByCombo = true;
                break;
              }
              if (nxt.time > p.time + susSpan - 0.04) break;
              if (nxt.time - lastTapT >= minTapGap) {
                companions.push(nxt.peak);
                lastTapT = nxt.time;
              }
              j++;
            }

            if (!blockedByCombo && companions.length >= 1) {
              const holdEndT = Math.min(p.time + susSpan, lastTapT + 0.14);
              const holdDur = Math.max(0.50, holdEndT - p.time);
              // Hold bass on Left hand, melody on Right hand (alternating if previous hold was same hand)
              let holdHand: 'L' | 'R' = useBass ? 'L' : 'R';
              if (lastHoldLane >= 0 && p.time - lastHoldEnd <= 0.6) {
                holdHand = handOfLane(lastHoldLane) === 'L' ? 'R' : 'L';
              }
              const tapHand: 'L' | 'R' = holdHand === 'L' ? 'R' : 'L';
              const holdLane = pickLaneInHand(holdHand, p.centroid);

              rawEvents.push({
                id: 0,
                time: p.time,
                lanes: [holdLane],
                type: 'hold',
                duration: holdDur,
                taps: 0,
              });

              let prevTapLane = -1;
              for (const cp of companions) {
                const tapLane = pickLaneInHand(tapHand, cp.centroid, prevTapLane);
                rawEvents.push({
                  id: 0,
                  time: cp.time,
                  lanes: [tapLane],
                  type: 'single',
                  duration: 0,
                  taps: 0,
                });
                prevTapLane = tapLane;
              }

              lastHoldWithTapsTime = p.time;
              lastHoldTime = p.time;
              lastHoldEnd = p.time + holdDur;
              lastHoldLane = holdLane;
              holdChainCount = 1;
              lastHand = tapHand;
              prevLane = prevTapLane >= 0 ? prevTapLane : holdLane;
              lastTime = lastTapT;
              skipUntilTime = p.time + holdDur + 0.08;
              i = j - 1;
              continue;
            }
          }
        }
      }
    }

    // Default SINGLE (plus occasional non-adjacent dual pair on strong accents)
    const primaryLane = chooseNextLane(p.frame, p.centroid, ioi);
    rawEvents.push({
      id: 0,
      time: p.time,
      lanes: [primaryLane],
      type: 'single',
      duration: 0,
      taps: 0,
    });

    const allowDualPair =
      prevGap >= profile.dualAir &&
      gapToNext >= profile.dualAir &&
      p.kick > profile.dualKick &&
      p.lead > profile.dualLead;

    if (
      profile.dualSingleChance > 0 &&
      p.isBeat &&
      allowDualPair &&
      p.macroE > 0.45 &&
      rng() < profile.dualSingleChance
    ) {
      const validPartners = [0, 1, 2, 3].filter((l) => Math.abs(l - primaryLane) >= 2);
      const partner = validPartners[Math.floor(rng() * validPartners.length)];
      if (partner !== undefined) {
        rawEvents.push({
          id: 0,
          time: p.time,
          lanes: [partner],
          type: 'single',
          duration: 0,
          taps: 0,
        });
      }
    }

    lastTime = p.time;
  }

  onProgress?.({ percent: 94, stage: 'Валидация и оптимизация паттернов...' });
  const events = sanitizeChartEvents(rawEvents, duration, difficulty);
  const energyTrack = downsampleEnergy(features.macroEnergy, features.hopSec);

  onProgress?.({ percent: 100, stage: 'Готово!' });

  return {
    trackId,
    title,
    difficulty,
    bpm: beatTrack.bpm,
    beatOffset: beatTrack.beatOffset,
    beats: beatTrack.beats.map((t) => Math.round(t * 1000) / 1000),
    duration,
    events,
    sectionEnergy: energyTrack.values,
    sampleHopSec: energyTrack.hopSec,
    ...(structure ? { sections: structure.sections, transitions: structure.transitions } : {}),
  };
}
