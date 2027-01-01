import { GRACE_PERIOD_SEC, LANE_COUNT } from '../config/constants';
import type {
  AnalysisProgress,
  Chart,
  ChartEvent,
  Difficulty,
  VocalSeparationBackend,
} from '../types/game';
import { trackBeatsDP } from './beatTracker';
import { sanitizeChartEvents } from './chartValidator';
import {
  analyzeAudioFeatures,
  FFT_SIZE,
  frameToTimeSec,
  HOP_SIZE,
  timbreCosineSimilarity,
} from './dsp';
import { computeAudioFingerprint, createChartSeed, createPrng } from './prng';
import { analyzeTrackStructure } from './sectionAnalyzer';

export class NoVocalsError extends Error {
  constructor(
    message = 'В этом треке не найден голос музыканта (инструментал). Загрузите песню с вокалом или переключите режим на «Вся песня».',
  ) {
    super(message);
    this.name = 'NoVocalsError';
  }
}

export interface GenerateVocalChartOptions {
  trackId: string;
  title: string;
  difficulty: Difficulty;
  vocalBackend?: VocalSeparationBackend;
}

interface VocalDifficultyProfile {
  minIoiFloor: number;
  minIoiBeatFrac: number;
  minPeak: number;
  minProminence: number;
  npsMin: number;
  npsMax: number;
  allowHold: boolean;
  minHoldSec: number;
  maxHoldSec: number;
  allowCombo: boolean;
  comboMaxIoiSec: number;
  comboMaxCps: number;
  comboCooldownSec: number;
  maxMultiLanes: number;
  multiMinEnergy: number;
  multiCooldown: number;
}

const VOCAL_PROFILES: Record<Difficulty, VocalDifficultyProfile> = {
  easy: {
    minIoiFloor: 0.32,
    minIoiBeatFrac: 0.65,
    minPeak: 0.24,
    minProminence: 0.14,
    npsMin: 1.1,
    npsMax: 2.2,
    allowHold: true,
    minHoldSec: 0.38,
    maxHoldSec: 2.2,
    allowCombo: false,
    comboMaxIoiSec: 0,
    comboMaxCps: 0,
    comboCooldownSec: 99,
    maxMultiLanes: 1,
    multiMinEnergy: 99,
    multiCooldown: 99,
  },
  normal: {
    minIoiFloor: 0.19,
    minIoiBeatFrac: 0.38,
    minPeak: 0.18,
    minProminence: 0.10,
    npsMin: 1.8,
    npsMax: 3.8,
    allowHold: true,
    minHoldSec: 0.34,
    maxHoldSec: 2.4,
    allowCombo: true,
    comboMaxIoiSec: 0.14,
    comboMaxCps: 5.5,
    comboCooldownSec: 6.0,
    maxMultiLanes: 2,
    multiMinEnergy: 0.72,
    multiCooldown: 2.4,
  },
  hard: {
    minIoiFloor: 0.125,
    minIoiBeatFrac: 0.24,
    minPeak: 0.14,
    minProminence: 0.08,
    npsMin: 2.5,
    npsMax: 5.8,
    allowHold: true,
    minHoldSec: 0.30,
    maxHoldSec: 2.6,
    allowCombo: true,
    comboMaxIoiSec: 0.11,
    comboMaxCps: 6.8,
    comboCooldownSec: 4.5,
    maxMultiLanes: 3,
    multiMinEnergy: 0.68,
    multiCooldown: 1.9,
  },
  beatz: {
    minIoiFloor: 0.085,
    minIoiBeatFrac: 0.16,
    minPeak: 0.11,
    minProminence: 0.065,
    npsMin: 3.5,
    npsMax: 8.2,
    allowHold: true,
    minHoldSec: 0.28,
    maxHoldSec: 2.8,
    allowCombo: true,
    comboMaxIoiSec: 0.088,
    comboMaxCps: 8.5,
    comboCooldownSec: 3.5,
    maxMultiLanes: 3,
    multiMinEnergy: 0.64,
    multiCooldown: 1.5,
  },
};

function computePercentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

function computeFrameRms(mono: Float32Array, frameCount: number): Float32Array {
  const rms = new Float32Array(frameCount);
  const len = mono.length;
  for (let f = 0; f < frameCount; f++) {
    const start = f * HOP_SIZE;
    const end = Math.min(len, start + FFT_SIZE);
    let sumSq = 0;
    const count = Math.max(1, end - start);
    for (let i = start; i < end; i++) {
      const s = mono[i];
      sumSq += s * s;
    }
    rms[f] = Math.sqrt(sumSq / count);
  }
  return rms;
}

function downsampleEnergy(
  macroEnergy: Float32Array,
  hopSec: number,
  targetHopSec = 0.05,
): { values: number[]; hopSec: number } {
  const step = Math.max(1, Math.round(targetHopSec / Math.max(1e-4, hopSec)));
  const values: number[] = [];
  for (let i = 0; i < macroEnergy.length; i += step) {
    let sum = 0;
    let cnt = 0;
    for (let j = i; j < Math.min(macroEnergy.length, i + step); j++) {
      sum += macroEnergy[j];
      cnt++;
    }
    values.push(cnt > 0 ? Math.round((sum / cnt) * 1000) / 1000 : 0);
  }
  return { values, hopSec: hopSec * step };
}

function estimateVocalPitchContour(
  centroid: Float32Array,
  vocalRms: Float32Array,
  voiceGate: number,
): Float32Array {
  const activeCentroids: number[] = [];
  for (let f = 0; f < centroid.length; f++) {
    if (vocalRms[f] >= voiceGate) {
      activeCentroids.push(centroid[f]);
    }
  }
  const p10 = computePercentile(activeCentroids, 0.10);
  const p90 = computePercentile(activeCentroids, 0.90);
  const span = Math.max(0.08, p90 - p10);

  const pitch = new Float32Array(centroid.length);
  let lastVal = 0.5;
  for (let f = 0; f < centroid.length; f++) {
    if (vocalRms[f] >= voiceGate) {
      const norm = Math.max(0, Math.min(1, (centroid[f] - p10) / span));
      lastVal = lastVal * 0.35 + norm * 0.65;
    }
    pitch[f] = lastVal;
  }
  return pitch;
}

interface VocalPeak {
  frame: number;
  time: number;
  val: number;
  prominence: number;
  rms: number;
  pitch: number;
  isSustained: boolean;
  sustainEndTime: number;
}

/**
 * Generates a BeatZ chart locked strictly to the musician's isolated vocal stem,
 * while borrowing BPM, beat timestamps, and drop/section structure from the mix.
 */
export function generateVocalChartFromStems(
  mixMono: Float32Array,
  mixSampleRate: number,
  vocalMono: Float32Array,
  vocalSampleRate: number,
  options: GenerateVocalChartOptions,
  onProgress?: (progress: AnalysisProgress) => void,
): Chart {
  const { trackId, title, difficulty, vocalBackend } = options;
  const profile = VOCAL_PROFILES[difficulty];
  const duration = mixMono.length / Math.max(1, mixSampleRate);

  onProgress?.({ percent: 84, stage: 'Анализ ритма и структуры трека...' });
  const mixFeatures = analyzeAudioFeatures(mixMono, mixSampleRate);
  const beatTrack = trackBeatsDP(
    mixFeatures.beatEnv,
    mixFeatures.subKick,
    mixFeatures.mid,
    mixFeatures.macroEnergy,
    mixFeatures.hopSec,
    mixFeatures.frameOffsetSec,
    duration,
  );
  const structure = analyzeTrackStructure(mixFeatures, beatTrack, duration);

  onProgress?.({ percent: 88, stage: 'Выделение слогов и гласных из вокала...' });
  const vocalFeatures = analyzeAudioFeatures(vocalMono, vocalSampleRate);
  const vfCount = vocalFeatures.frameCount;

  // Measure per-frame vocal RMS and apply a strict Voice Activity Gate
  const vocalRms = computeFrameRms(vocalMono, vfCount);
  const nonZeroRms: number[] = [];
  for (let f = 0; f < vfCount; f++) {
    if (vocalRms[f] > 1e-4) nonZeroRms.push(vocalRms[f]);
  }
  const activeRefRms = computePercentile(nonZeroRms, 0.92);
  const voiceGate = Math.max(0.006, activeRefRms * 0.14);

  let activeFrames = 0;
  for (let f = 0; f < vfCount; f++) {
    if (vocalRms[f] >= voiceGate) activeFrames++;
  }

  // Guard against pure instrumentals / karaoke tracks with no singer
  if (activeRefRms < 0.010 || activeFrames < 12) {
    throw new NoVocalsError();
  }

  // Build vocal-tailored onset novelty (mid + lead + light air; zero sub-bass!)
  const rawVocalOnset = new Float32Array(vfCount);
  for (let f = 0; f < vfCount; f++) {
    rawVocalOnset[f] =
      0.42 * vocalFeatures.mid[f] +
      0.48 * vocalFeatures.lead[f] +
      0.10 * vocalFeatures.air[f];
  }

  // Subtract local mean (±8 frames) so sustained vowels don't hide crisp consonants,
  // and hard-gate silent instrumental sections strictly to 0!
  const vocalOnset = new Float32Array(vfCount);
  let maxOnset = 1e-6;
  const meanWin = 8;
  for (let f = 0; f < vfCount; f++) {
    if (vocalRms[f] < voiceGate) {
      vocalOnset[f] = 0;
      continue;
    }
    const f0 = Math.max(0, f - meanWin);
    const f1 = Math.min(vfCount - 1, f + meanWin);
    let sum = 0;
    let cnt = 0;
    for (let j = f0; j <= f1; j++) {
      sum += rawVocalOnset[j];
      cnt++;
    }
    const nov = Math.max(0, rawVocalOnset[f] - (cnt > 0 ? (sum / cnt) * 0.72 : 0));
    vocalOnset[f] = nov;
    if (nov > maxOnset) maxOnset = nov;
  }

  // Normalize active novelty to [0..1] using 98th percentile (robust to single shout spike)
  const activeNovs: number[] = [];
  for (let f = 0; f < vfCount; f++) {
    if (vocalOnset[f] > 1e-5) activeNovs.push(vocalOnset[f]);
  }
  const normScale = Math.max(
    1e-5,
    activeNovs.length >= 8 ? computePercentile(activeNovs, 0.98) : maxOnset,
  );
  for (let f = 0; f < vfCount; f++) {
    vocalOnset[f] = Math.min(1.35, vocalOnset[f] / normScale);
  }

  const pitchContour = estimateVocalPitchContour(
    vocalFeatures.centroid,
    vocalRms,
    voiceGate,
  );

  // Extract local onset peaks strictly inside active vocal regions
  const candidates: VocalPeak[] = [];
  const halfLocal = 3;
  const endMargin = 0.25;

  const measureSustainEnd = (startFrame: number, peakRms: number): number => {
    const floor = Math.max(voiceGate * 0.95, peakRms * 0.48);
    const maxFrames = Math.ceil(profile.maxHoldSec / vocalFeatures.hopSec);
    let endF = startFrame;
    for (let f = startFrame + 1; f < Math.min(vfCount - 1, startFrame + maxFrames); f++) {
      if (vocalRms[f] >= floor) {
        endF = f;
      } else {
        // Allow tiny 1-2 frame breath/dip inside vibrato
        const look1 = vocalRms[Math.min(vfCount - 1, f + 1)] >= floor;
        const look2 = vocalRms[Math.min(vfCount - 1, f + 2)] >= floor;
        if (look1 || look2) {
          endF = f;
        } else {
          break;
        }
      }
    }
    return frameToTimeSec(endF, vocalSampleRate);
  };

  for (let f = 2; f < vfCount - 2; f++) {
    const v = vocalOnset[f];
    if (v < profile.minPeak) continue;
    if (vocalRms[f] < voiceGate) continue;
    if (v < vocalOnset[f - 1] || v < vocalOnset[f + 1]) continue;
    if (v < vocalOnset[f - 2] * 0.95 || v < vocalOnset[f + 2] * 0.95) continue;

    // Parabolic sub-frame interpolation
    const prev = vocalOnset[f - 1];
    const next = vocalOnset[f + 1];
    const denom = prev - 2 * v + next;
    const sub = Math.abs(denom) > 1e-6 ? Math.max(-0.5, Math.min(0.5, (0.5 * (prev - next)) / denom)) : 0;
    const t = frameToTimeSec(f + sub, vocalSampleRate);
    if (t < GRACE_PERIOD_SEC || t > duration - endMargin) continue;

    // Local trough prominence
    let minL = v;
    for (let j = Math.max(0, f - halfLocal); j < f; j++) {
      if (vocalOnset[j] < minL) minL = vocalOnset[j];
    }
    let minR = v;
    for (let j = f + 1; j <= Math.min(vfCount - 1, f + halfLocal); j++) {
      if (vocalOnset[j] < minR) minR = vocalOnset[j];
    }
    const prom = v - Math.max(minL, minR) * 0.55;
    if (prom < profile.minProminence) continue;

    const pRms = vocalRms[f];
    const sustainEndTime = measureSustainEnd(f, pRms);
    candidates.push({
      frame: f,
      time: t,
      val: v,
      prominence: prom,
      rms: pRms,
      pitch: pitchContour[f],
      isSustained: sustainEndTime - t >= profile.minHoldSec,
      sustainEndTime,
    });
  }

  // Also inject phrase-entry events when a singer starts a gentle sustained note
  // after >= 0.45s of silence (even if attack onset novelty was soft!)
  const phraseGapFrames = Math.ceil(0.45 / vocalFeatures.hopSec);
  let lastActiveF = -phraseGapFrames - 1;
  for (let f = 1; f < vfCount - 2; f++) {
    if (vocalRms[f] >= voiceGate * 1.15) {
      if (f - lastActiveF >= phraseGapFrames) {
        const t = frameToTimeSec(f, vocalSampleRate);
        if (t >= GRACE_PERIOD_SEC && t <= duration - endMargin) {
          const alreadyNear = candidates.some((c) => Math.abs(c.time - t) < 0.22);
          if (!alreadyNear) {
            const pRms = Math.max(vocalRms[f], vocalRms[f + 1], vocalRms[f + 2]);
            const sustainEndTime = measureSustainEnd(f, pRms);
            candidates.push({
              frame: f,
              time: t,
              val: 0.65,
              prominence: 0.45,
              rms: pRms,
              pitch: pitchContour[f],
              isSustained: sustainEndTime - t >= profile.minHoldSec,
              sustainEndTime,
            });
          }
        }
      }
      lastActiveF = f;
    }
  }

  candidates.sort((a, b) => a.time - b.time);

  // Filter candidates with minimum IOI + sliding 2-second NPS cap
  onProgress?.({ percent: 92, stage: 'Сборка вокального чарта...' });
  const minIoi = Math.max(profile.minIoiFloor, beatTrack.beatPeriod * profile.minIoiBeatFrac);
  const kept: VocalPeak[] = [];
  const comboRuns: { startIdx: number; endIdx: number; taps: number }[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];

    // Detect rapid same-sound vocal chops/stutters for combo tiles
    if (
      profile.allowCombo &&
      i + 2 < candidates.length &&
      candidates[i + 1].time - c.time <= profile.comboMaxIoiSec
    ) {
      let runEnd = i;
      while (
        runEnd + 1 < candidates.length &&
        candidates[runEnd + 1].time - candidates[runEnd].time <= profile.comboMaxIoiSec &&
        timbreCosineSimilarity(
          vocalFeatures.timbreVecs,
          candidates[runEnd].frame,
          candidates[runEnd + 1].frame,
        ) >= 0.85
      ) {
        runEnd++;
      }
      if (runEnd - i + 1 >= 3) {
        const span = Math.max(0.25, candidates[runEnd].time - c.time);
        const taps = Math.min(8, Math.max(3, Math.round(span * profile.comboMaxCps)));
        comboRuns.push({ startIdx: i, endIdx: runEnd, taps });
        kept.push(c);
        i = runEnd;
        continue;
      }
    }

    if (kept.length > 0 && c.time - kept[kept.length - 1].time < minIoi) {
      // Keep the stronger vocal attack within minIoi
      const prev = kept[kept.length - 1];
      if (c.val > prev.val * 1.18) {
        kept[kept.length - 1] = c;
      }
      continue;
    }

    // Sliding 2s window NPS cap
    const recentCount = kept.filter((k) => c.time - k.time <= 2.0).length;
    if (recentCount / 2.0 >= profile.npsMax && c.val < 0.72) {
      continue;
    }

    kept.push(c);
  }

  // Deterministic PRNG seeded from track fingerprint + difficulty + 'vocal'
  const fingerprint = computeAudioFingerprint(mixMono);
  const seed = createChartSeed(`${trackId}|vocal`, difficulty, fingerprint);
  const rng = createPrng(seed);

  const comboStartMap = new Map<number, { endTime: number; taps: number }>();
  for (const run of comboRuns) {
    comboStartMap.set(candidates[run.startIdx].frame, {
      endTime: candidates[run.endIdx].time + 0.14,
      taps: run.taps,
    });
  }

  const rawEvents: ChartEvent[] = [];
  let prevLane = 1;
  let prevHand: 'L' | 'R' = 'L';
  let lastComboTime = -99;
  let lastMultiTime = -99;
  let skipUntil = -1;

  const pickVocalLane = (pitch: number, ioi: number): number => {
    // Map vocal pitch [0..1] directly across lanes 0..3
    let ideal = Math.min(LANE_COUNT - 1, Math.max(0, Math.floor(pitch * LANE_COUNT)));

    // Ergonomic hand alternation on fast rap / fast syllables
    if (ioi < 0.26 && ideal === prevLane) {
      ideal = prevHand === 'L' ? 2 + (pitch > 0.65 ? 1 : 0) : pitch > 0.35 ? 1 : 0;
    } else if (ioi < 0.45 && Math.abs(ideal - prevLane) > 2) {
      ideal = prevLane < 2 ? 2 : 1;
    }

    prevLane = ideal;
    prevHand = ideal < 2 ? 'L' : 'R';
    return ideal;
  };

  for (let i = 0; i < kept.length; i++) {
    const p = kept[i];
    if (p.time < skipUntil) continue;

    const prevTime = i > 0 ? kept[i - 1].time : -10;
    const nextTime = i + 1 < kept.length ? kept[i + 1].time : duration;
    const ioi = p.time - prevTime;
    const gapToNext = nextTime - p.time;

    // 1. Combo vocal chop / rapid stutter
    const comboInfo = comboStartMap.get(p.frame);
    if (
      profile.allowCombo &&
      comboInfo &&
      p.time - lastComboTime >= profile.comboCooldownSec
    ) {
      const dur = Math.min(1.6, Math.max(0.45, comboInfo.endTime - p.time));
      const lane = pickVocalLane(p.pitch, 0.2);
      rawEvents.push({
        id: 0,
        time: p.time,
        lanes: [lane],
        type: 'combo',
        duration: dur,
        taps: comboInfo.taps,
      });
      lastComboTime = p.time;
      skipUntil = p.time + dur + 0.14;
      continue;
    }

    // 2. Sustained sung vowel -> HOLD tile
    if (profile.allowHold && p.isSustained && gapToNext >= profile.minHoldSec + 0.10) {
      const maxWin = Math.min(profile.maxHoldSec, gapToNext - 0.08);
      const holdDur = Math.min(p.sustainEndTime - p.time, maxWin);
      if (holdDur >= profile.minHoldSec) {
        const lane = pickVocalLane(p.pitch, ioi);
        rawEvents.push({
          id: 0,
          time: p.time,
          lanes: [lane],
          type: 'hold',
          duration: holdDur,
          taps: 0,
        });
        skipUntil = p.time + holdDur + 0.08;
        continue;
      }
    }

    // 3. Powerful chorus vocal belt / peak accent -> MULTI chord (normal/hard/beatz)
    const energyNorm = Math.min(1, p.rms / Math.max(1e-5, activeRefRms));
    if (
      profile.maxMultiLanes >= 2 &&
      p.time - lastMultiTime >= profile.multiCooldown &&
      energyNorm >= profile.multiMinEnergy &&
      p.val >= 0.78 &&
      ioi >= 0.24 &&
      gapToNext >= 0.24
    ) {
      const laneCount =
        profile.maxMultiLanes >= 3 && energyNorm >= 0.90 && p.val >= 0.95 ? 3 : 2;
      const anchor = pickVocalLane(p.pitch, ioi);
      const chosen = new Set<number>([anchor]);
      while (chosen.size < laneCount) {
        const other =
          chosen.size === 1
            ? anchor < 2
              ? 2 + Math.floor(rng() * 2)
              : Math.floor(rng() * 2)
            : Math.floor(rng() * LANE_COUNT);
        chosen.add(other);
      }
      rawEvents.push({
        id: 0,
        time: p.time,
        lanes: Array.from(chosen).sort((a, b) => a - b),
        type: 'multi',
        duration: 0,
        taps: 0,
      });
      lastMultiTime = p.time;
      continue;
    }

    // 4. Standard vocal syllable -> SINGLE tile
    const lane = pickVocalLane(p.pitch, ioi);
    rawEvents.push({
      id: 0,
      time: p.time,
      lanes: [lane],
      type: 'single',
      duration: 0,
      taps: 0,
    });
  }

  onProgress?.({ percent: 97, stage: 'Проверка вокального чарта...' });
  const events = sanitizeChartEvents(rawEvents, duration, difficulty);
  const energyTrack = downsampleEnergy(mixFeatures.macroEnergy, mixFeatures.hopSec);

  onProgress?.({ percent: 100, stage: 'Готово!' });

  return {
    trackId,
    title,
    difficulty,
    chartMode: 'vocal',
    vocalBackend,
    bpm: beatTrack.bpm,
    beatOffset: beatTrack.beatOffset,
    beats: beatTrack.beats.map((t) => Math.round(t * 1000) / 1000),
    duration,
    events,
    sectionEnergy: energyTrack.values,
    sampleHopSec: energyTrack.hopSec,
    sections: structure.sections,
    transitions: structure.transitions,
  };
}
