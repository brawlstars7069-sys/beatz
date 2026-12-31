import { GRACE_PERIOD_SEC, LANE_COUNT } from '../config/constants';
import type { AnalysisProgress, Chart, ChartEvent, Difficulty } from '../types/game';
import { estimateTempoAndPhase, snapTimeToGrid } from './beatTracker';
import { sanitizeChartEvents } from './chartValidator';
import { analyzeAudioFeatures } from './dsp';
import { computeAudioFingerprint, createChartSeed, createPrng } from './prng';

export interface GenerateChartOptions {
  trackId: string;
  title: string;
  difficulty: Difficulty;
}

interface DifficultyProfile {
  minIoiSec: number;
  baseThreshold: number;
  energyThresholdSlope: number; // higher macro energy lowers threshold slightly
  maxNotesPerSec: number;
  allowHold: boolean;
  minHoldSec: number;
  maxHoldSec: number;
  allowCombo: boolean;
  comboMinCps: number;
  comboMaxCps: number;
  comboCooldownSec: number;
  maxMultiLanes: number;
  multiThreshold: number;
  dualSingleChance: number;
}

const PROFILES: Record<Difficulty, DifficultyProfile> = {
  easy: {
    minIoiSec: 0.42,
    baseThreshold: 0.36,
    energyThresholdSlope: 0.14,
    maxNotesPerSec: 2.2,
    allowHold: true,
    minHoldSec: 0.38,
    maxHoldSec: 1.05,
    allowCombo: false,
    comboMinCps: 0,
    comboMaxCps: 0,
    comboCooldownSec: 99,
    maxMultiLanes: 1,
    multiThreshold: 99,
    dualSingleChance: 0,
  },
  normal: {
    minIoiSec: 0.22,
    baseThreshold: 0.26,
    energyThresholdSlope: 0.13,
    maxNotesPerSec: 4.2,
    allowHold: true,
    minHoldSec: 0.38,
    maxHoldSec: 1.75,
    allowCombo: true,
    comboMinCps: 3.4,
    comboMaxCps: 4.8,
    comboCooldownSec: 6.5,
    maxMultiLanes: 2,
    multiThreshold: 0.68,
    dualSingleChance: 0.22,
  },
  hard: {
    minIoiSec: 0.115,
    baseThreshold: 0.19,
    energyThresholdSlope: 0.11,
    maxNotesPerSec: 7.5,
    allowHold: true,
    minHoldSec: 0.34,
    maxHoldSec: 2.2,
    allowCombo: true,
    comboMinCps: 5.2,
    comboMaxCps: 7.2,
    comboCooldownSec: 5.0,
    maxMultiLanes: 4,
    multiThreshold: 0.56,
    dualSingleChance: 0.28,
  },
};

function computeLocalThreshold(
  env: Float32Array,
  idx: number,
  halfWin: number,
  macroE: number,
  profile: DifficultyProfile,
): number {
  const lo = Math.max(0, idx - halfWin);
  const hi = Math.min(env.length - 1, idx + halfWin);
  const sample: number[] = [];
  let sum = 0;
  for (let i = lo; i <= hi; i++) {
    const v = env[i];
    sample.push(v);
    sum += v;
  }
  sample.sort((a, b) => a - b);
  const median = sample[Math.floor(sample.length / 2)] ?? 0;
  const mean = sum / Math.max(1, sample.length);

  // Quiet sections raise threshold slightly; energetic drops lower it for richer density
  const dynamicOffset =
    profile.baseThreshold - (macroE - 0.35) * profile.energyThresholdSlope;
  const clampedOffset = Math.max(0.08, Math.min(0.45, dynamicOffset));
  return median * 0.62 + mean * 0.38 + clampedOffset;
}

interface CandidatePeak {
  frame: number;
  time: number;
  strength: number;
  kick: number;
  mid: number;
  lead: number;
  air: number;
  macroE: number;
  centroid: number;
  flatness: number;
  rollFlux: number;
}

/**
 * Downsamples macro energy curve so the runtime background stays lightweight.
 */
function downsampleEnergy(macroEnergy: Float32Array, hopSec: number): { values: number[]; hopSec: number } {
  const targetHop = 0.1;
  const stride = Math.max(1, Math.round(targetHop / hopSec));
  const values: number[] = [];
  for (let i = 0; i < macroEnergy.length; i += stride) {
    values.push(Math.round(macroEnergy[i] * 1000) / 1000);
  }
  return { values, hopSec: stride * hopSec };
}

/**
 * Full deterministic Multi-Band Musical Chart Engine.
 * Runs identically in Web Worker and Node (Vitest).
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

  onProgress?.({ percent: 8, stage: 'Анализ спектра (5-полосный SuperFlux)...' });
  const features = analyzeAudioFeatures(mono, sampleRate, (frac) => {
    onProgress?.({
      percent: 8 + Math.round(frac * 46),
      stage: 'Анализ спектра (5-полосный SuperFlux)...',
    });
  });

  onProgress?.({ percent: 58, stage: 'Поиск BPM и фазы первого бита...' });
  const tempo = estimateTempoAndPhase(features.onsetEnv, features.kickMidEnv, features.hopSec);

  onProgress?.({ percent: 70, stage: 'Разметка секций и поиск акцентов...' });
  const fingerprint = computeAudioFingerprint(mono);
  const seed = createChartSeed(trackId, difficulty, fingerprint);
  const rng = createPrng(seed);

  // Peak picking with local median/mean adaptive threshold modulated by macro energy
  const peakHalfWin = Math.max(2, Math.round(0.035 / features.hopSec));
  const threshHalfWin = Math.max(6, Math.round(0.45 / features.hopSec));
  const rawPeaks: CandidatePeak[] = [];

  for (let f = 2; f < features.frameCount - 2; f++) {
    const val = features.onsetEnv[f];
    if (val < 0.14) continue;

    // Strict local maximum inside peakHalfWin
    let isMax = true;
    for (let d = -peakHalfWin; d <= peakHalfWin; d++) {
      if (d === 0) continue;
      const idx = f + d;
      if (idx >= 0 && idx < features.frameCount && features.onsetEnv[idx] > val) {
        isMax = false;
        break;
      }
    }
    if (!isMax) continue;

    const macroE = features.macroEnergy[f];
    const thresh = computeLocalThreshold(features.onsetEnv, f, threshHalfWin, macroE, profile);
    if (val < thresh) continue;

    const rawTime = f * features.hopSec;
    const snapped = snapTimeToGrid(rawTime, tempo, difficulty, 0.035);
    if (snapped < GRACE_PERIOD_SEC || snapped > duration - 0.35) continue;

    rawPeaks.push({
      frame: f,
      time: snapped,
      strength: val,
      kick: features.subKick[f],
      mid: features.mid[f],
      lead: features.lead[f],
      air: features.air[f],
      macroE,
      centroid: features.centroid[f],
      flatness: features.flatness[f],
      rollFlux: features.rollFlux[f],
    });
  }

  // Filter peaks by minimum IOI keeping the stronger peak on collisions
  const peaks: CandidatePeak[] = [];
  for (const p of rawPeaks) {
    const prev = peaks[peaks.length - 1];
    if (!prev || p.time - prev.time >= profile.minIoiSec) {
      peaks.push(p);
    } else if (p.strength > prev.strength * 1.08) {
      peaks[peaks.length - 1] = p;
    }
  }

  // Apply gentle rolling note-rate budget so tracks don't exceed difficulty NPS cap
  const maxNotesWindow = 2.0;
  const budgetedPeaks: CandidatePeak[] = [];
  for (const p of peaks) {
    const windowStart = p.time - maxNotesWindow;
    let countInWindow = 0;
    for (let j = budgetedPeaks.length - 1; j >= 0; j--) {
      if (budgetedPeaks[j].time >= windowStart) countInWindow++;
      else break;
    }
    const maxAllowed = Math.ceil(profile.maxNotesPerSec * maxNotesWindow);
    if (countInWindow < maxAllowed || p.strength > 0.85) {
      budgetedPeaks.push(p);
    }
  }

  onProgress?.({ percent: 84, stage: 'Генерация эргономичного чарта...' });

  const rawEvents: ChartEvent[] = [];
  let prevLane = Math.floor(rng() * LANE_COUNT);
  let lastHand: 'L' | 'R' = prevLane < 2 ? 'L' : 'R';
  let prevCentroid = budgetedPeaks[0]?.centroid ?? 0.5;
  let lastTime = -1;
  let skipUntilTime = 0;
  let lastComboTime = -999;
  let lastMultiTime = -999;
  let lastHoldTime = -999;

  const chooseNextLane = (centroid: number, ioi: number): number => {
    const delta = centroid - prevCentroid;
    prevCentroid = centroid;

    // Fast streams alternate hands (L={0,1} <-> R={2,3}) for ergonomic playability
    if (ioi < 0.27) {
      const targetHand: 'L' | 'R' = lastHand === 'L' ? 'R' : 'L';
      const handLanes = targetHand === 'L' ? [0, 1] : [2, 3];
      const pick = delta > 0.04 ? handLanes[1] : delta < -0.04 ? handLanes[0] : handLanes[rng() < 0.5 ? 0 : 1];
      lastHand = targetHand;
      prevLane = pick;
      return pick;
    }

    // Melody-contour mapping: rising centroid shifts rightward, falling shifts leftward
    let target = prevLane;
    if (delta > 0.08) target += 1;
    else if (delta > 0.22) target += 2;
    else if (delta < -0.08) target -= 1;
    else if (delta < -0.22) target -= 2;
    else if (rng() < 0.45) {
      // Avoid monotonous same-lane jacks when pitch stays flat
      target += rng() < 0.5 ? 1 : -1;
    }

    target = Math.max(0, Math.min(LANE_COUNT - 1, target));
    if (target === prevLane && ioi < 0.55) {
      target = (prevLane + (rng() < 0.5 ? 1 : 3)) % LANE_COUNT;
    }
    lastHand = target < 2 ? 'L' : 'R';
    prevLane = target;
    return target;
  };

  for (let i = 0; i < budgetedPeaks.length; i++) {
    const p = budgetedPeaks[i];
    if (p.time < skipUntilTime) continue;

    const ioi = lastTime >= 0 ? p.time - lastTime : 1.0;
    const nextPeakTime = budgetedPeaks[i + 1]?.time ?? duration - 0.3;
    const gapToNext = nextPeakTime - p.time;

    // 1. Check COMBO tile (snare roll / dense burst build-up)
    if (
      profile.allowCombo &&
      p.time - lastComboTime >= profile.comboCooldownSec &&
      p.rollFlux > 0.44 &&
      p.time + 1.0 < duration - 0.3
    ) {
      // Measure how long elevated rollFlux persists
      const maxComboFrames = Math.round(1.6 / features.hopSec);
      let rollEndFrame = p.frame;
      for (let k = p.frame + 1; k < Math.min(features.frameCount - 1, p.frame + maxComboFrames); k++) {
        if (features.rollFlux[k] >= 0.32) rollEndFrame = k;
        else if ((k - rollEndFrame) * features.hopSec > 0.16) break;
      }
      const comboDur = Math.min(1.65, (rollEndFrame - p.frame) * features.hopSec);
      if (comboDur >= 0.65) {
        const lane = chooseNextLane(p.centroid, ioi);
        const targetCps =
          profile.comboMinCps + (profile.comboMaxCps - profile.comboMinCps) * Math.min(1, p.rollFlux);
        const taps = Math.max(3, Math.min(12, Math.round(comboDur * targetCps)));
        rawEvents.push({
          id: 0,
          time: p.time,
          lanes: [lane],
          type: 'combo',
          duration: comboDur,
          taps,
        });
        lastComboTime = p.time;
        lastTime = p.time;
        skipUntilTime = p.time + comboDur + 0.18;
        continue;
      }
    }

    // 2. Check MULTI chord tile (simultaneous cross-band impact on energetic beats)
    const crossBandScore =
      Math.min(1, p.kick) * 0.45 + Math.min(1, p.mid) * 0.35 + Math.min(1, p.lead) * 0.2;
    const isNearDownbeat =
      Math.abs(((p.time - tempo.beatOffset) % tempo.beatPeriod + tempo.beatPeriod) % tempo.beatPeriod) < 0.06 ||
      Math.abs(((p.time - tempo.beatOffset) % tempo.beatPeriod + tempo.beatPeriod) % tempo.beatPeriod - tempo.beatPeriod) < 0.06;

    if (
      profile.maxMultiLanes >= 2 &&
      p.time - lastMultiTime >= (difficulty === 'hard' ? 0.52 : 0.85) &&
      crossBandScore >= profile.multiThreshold &&
      p.macroE >= 0.38 &&
      (isNearDownbeat || p.strength > 0.78)
    ) {
      let laneCount = 2;
      if (profile.maxMultiLanes >= 3 && p.macroE > 0.66 && crossBandScore > 0.74) {
        laneCount = 3;
      }
      if (
        profile.maxMultiLanes >= 4 &&
        p.macroE > 0.8 &&
        p.strength > 0.9 &&
        isNearDownbeat &&
        p.time - lastMultiTime >= 2.8 &&
        gapToNext >= 0.28
      ) {
        laneCount = 4;
      }

      const chordLanes = new Set<number>();
      if (laneCount === 4) {
        [0, 1, 2, 3].forEach((l) => chordLanes.add(l));
      } else {
        const anchor = chooseNextLane(p.centroid, ioi);
        chordLanes.add(anchor);
        while (chordLanes.size < laneCount) {
          // Prefer balanced L/R hand distribution
          const cand = chordLanes.size === 1
            ? (anchor < 2 ? 2 + Math.floor(rng() * 2) : Math.floor(rng() * 2))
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
      continue;
    }

    // 3. Check HOLD tile (sustained tonal energy after onset)
    if (
      profile.allowHold &&
      p.flatness < 0.44 &&
      p.time - lastHoldTime >= (difficulty === 'easy' ? 1.5 : 1.1) &&
      gapToNext >= profile.minHoldSec + 0.14
    ) {
      const peakSustain = features.sustainEnergy[p.frame];
      if (peakSustain > 0.24) {
        const maxFrames = Math.round(profile.maxHoldSec / features.hopSec);
        const minHoldThreshold = peakSustain * 0.56;
        let holdEndFrame = p.frame;
        for (let k = p.frame + 1; k < Math.min(features.frameCount - 1, p.frame + maxFrames); k++) {
          if (features.sustainEnergy[k] >= minHoldThreshold) holdEndFrame = k;
          else break;
        }
        let holdDur = (holdEndFrame - p.frame) * features.hopSec;
        holdDur = Math.min(holdDur, profile.maxHoldSec, gapToNext - 0.14);

        if (holdDur >= profile.minHoldSec) {
          // Snap hold duration smoothly to nearest half-beat when close
          const halfBeat = tempo.beatPeriod / 2;
          const snappedDur = Math.round(holdDur / halfBeat) * halfBeat;
          if (snappedDur >= profile.minHoldSec && snappedDur <= gapToNext - 0.12) {
            holdDur = snappedDur;
          }
          const lane = chooseNextLane(p.centroid, ioi);
          rawEvents.push({
            id: 0,
            time: p.time,
            lanes: [lane],
            type: 'hold',
            duration: holdDur,
            taps: 0,
          });
          lastHoldTime = p.time;
          lastTime = p.time;
          skipUntilTime = p.time + holdDur + 0.14;
          continue;
        }
      }
    }

    // 4. Default SINGLE (plus occasional non-adjacent dual single pair on Normal/Hard)
    const primaryLane = chooseNextLane(p.centroid, ioi);
    rawEvents.push({
      id: 0,
      time: p.time,
      lanes: [primaryLane],
      type: 'single',
      duration: 0,
      taps: 0,
    });

    if (
      profile.dualSingleChance > 0 &&
      p.kick > 0.55 &&
      p.lead > 0.45 &&
      p.macroE > 0.45 &&
      rng() < profile.dualSingleChance
    ) {
      // Strictly non-adjacent: |a - b| >= 2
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
    bpm: tempo.bpm,
    beatOffset: tempo.beatOffset,
    duration,
    events,
    sectionEnergy: energyTrack.values,
    sampleHopSec: energyTrack.hopSec,
  };
}
