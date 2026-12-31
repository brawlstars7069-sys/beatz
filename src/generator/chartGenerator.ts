import { GRACE_PERIOD_SEC, LANE_COUNT } from '../config/constants';
import type { AnalysisProgress, Chart, ChartEvent, Difficulty } from '../types/game';
import { trackBeatsDP } from './beatTracker';
import { sanitizeChartEvents } from './chartValidator';
import { analyzeAudioFeatures, type AudioFeatures } from './dsp';
import { computeAudioFingerprint, createChartSeed, createPrng } from './prng';

export interface GenerateChartOptions {
  trackId: string;
  title: string;
  difficulty: Difficulty;
}

interface DifficultyProfile {
  minBarNotes: number;
  maxBarNotes: number;
  minIoiFloor: number;
  minIoiBeatFrac: number;
  minSalience: number;
  minPeak: number;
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
    minBarNotes: 2,
    maxBarNotes: 4,
    minIoiFloor: 0.36,
    minIoiBeatFrac: 0.72,
    minSalience: 0.08,
    minPeak: 0.14,
    allowHold: true,
    minHoldSec: 0.42,
    maxHoldSec: 1.4,
    allowCombo: false,
    comboMinCps: 0,
    comboMaxCps: 0,
    comboCooldownSec: 99,
    maxMultiLanes: 1,
    multiThreshold: 99,
    dualSingleChance: 0,
  },
  normal: {
    minBarNotes: 3,
    maxBarNotes: 7,
    minIoiFloor: 0.18,
    minIoiBeatFrac: 0.42,
    minSalience: 0.065,
    minPeak: 0.12,
    allowHold: true,
    minHoldSec: 0.38,
    maxHoldSec: 1.8,
    allowCombo: true,
    comboMinCps: 3.4,
    comboMaxCps: 4.8,
    comboCooldownSec: 7.0,
    maxMultiLanes: 2,
    multiThreshold: 0.72,
    dualSingleChance: 0.2,
  },
  hard: {
    minBarNotes: 4,
    maxBarNotes: 13,
    minIoiFloor: 0.10,
    minIoiBeatFrac: 0.21,
    minSalience: 0.055,
    minPeak: 0.10,
    allowHold: true,
    minHoldSec: 0.36,
    maxHoldSec: 2.2,
    allowCombo: true,
    comboMinCps: 5.2,
    comboMaxCps: 7.0,
    comboCooldownSec: 6.5,
    maxMultiLanes: 4,
    multiThreshold: 0.58,
    dualSingleChance: 0.26,
  },
};

interface SubdivisionSlot {
  barIndex: number;
  beatIndex: number;
  slotTime: number;
  finalTime: number;
  isBeat: boolean;
  isDownbeat: boolean;
  metricalWeight: number;
  searchWinSec: number;
  peakFrame: number;
  peakVal: number;
  prominence: number;
  score: number;
  kick: number;
  mid: number;
  lead: number;
  air: number;
  macroE: number;
  centroid: number;
  flatness: number;
  rollFlux: number;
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

function measureSlot(
  features: AudioFeatures,
  barIndex: number,
  beatIndex: number,
  slotTime: number,
  isBeat: boolean,
  isDownbeat: boolean,
  metricalWeight: number,
  searchWinSec: number,
  floorHalfWin: number,
): SubdivisionSlot | null {
  const n = features.frameCount;
  const centerF = Math.round((slotTime - features.frameOffsetSec) / features.hopSec);
  if (centerF < 0 || centerF >= n) return null;

  const winFrames = Math.max(1, Math.round(searchWinSec / features.hopSec));
  const lo = Math.max(0, centerF - winFrames);
  const hi = Math.min(n - 1, centerF + winFrames);

  let peakF = centerF;
  let peakVal = -1;
  let maxKick = 0;
  let maxMid = 0;
  let maxLead = 0;
  let maxAir = 0;

  for (let f = lo; f <= hi; f++) {
    const v = features.onsetEnv[f];
    if (v > peakVal) {
      peakVal = v;
      peakF = f;
    }
    if (features.subKick[f] > maxKick) maxKick = features.subKick[f];
    if (features.mid[f] > maxMid) maxMid = features.mid[f];
    if (features.lead[f] > maxLead) maxLead = features.lead[f];
    if (features.air[f] > maxAir) maxAir = features.air[f];
  }

  const floor = localFloorPercentile(features.onsetEnv, peakF, floorHalfWin);
  const prominence = Math.max(0, peakVal - floor * 0.85);

  // Tight micro-timing lock: 70% musical grid + 30% exact transient peak (capped ±6 ms)
  const peakTime = peakF * features.hopSec + features.frameOffsetSec;
  const delta = Math.max(-0.02, Math.min(0.02, peakTime - slotTime));
  const finalTime = slotTime + delta * 0.3;

  const score = prominence * metricalWeight * (0.68 + 0.32 * peakVal);

  return {
    barIndex,
    beatIndex,
    slotTime,
    finalTime,
    isBeat,
    isDownbeat,
    metricalWeight,
    searchWinSec,
    peakFrame: peakF,
    peakVal,
    prominence,
    score,
    kick: maxKick,
    mid: maxMid,
    lead: maxLead,
    air: maxAir,
    macroE: features.macroEnergy[peakF],
    centroid: features.centroid[peakF],
    flatness: features.flatness[peakF],
    rollFlux: features.rollFlux[peakF],
  };
}

/**
 * Computes summed onset energy near fractional subdivisions within one beat [b0, b1]
 * to choose straight 16ths vs triplet swing per beat on Hard.
 */
function sumSubdivisionEnergy(
  features: AudioFeatures,
  b0: number,
  dt: number,
  fracs: number[],
): number {
  const n = features.frameCount;
  let total = 0;
  for (const frac of fracs) {
    const t = b0 + frac * dt;
    const f = Math.round((t - features.frameOffsetSec) / features.hopSec);
    let localMax = 0;
    for (let d = -1; d <= 1; d++) {
      const idx = f + d;
      if (idx >= 0 && idx < n && features.onsetEnv[idx] > localMax) {
        localMax = features.onsetEnv[idx];
      }
    }
    total += localMax;
  }
  return total;
}

/**
 * Beat-Grid Salience-Priority Musical Chart Engine.
 * 1. Extracts 40-band Mel-SuperFlux envelopes with exact STFT center timestamps.
 * 2. Tracks beats via Daniel Ellis (2007) Dynamic Programming (handles non-integer BPM & drift).
 * 3. Scores musical subdivision slots bar-by-bar so strong beats ALWAYS beat weak noise.
 * 4. Classifies hold/combo/multi/single without clobbering upcoming beats.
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

  onProgress?.({ percent: 72, stage: 'Отбор музыкальных акцентов по тактам...' });
  const fingerprint = computeAudioFingerprint(mono);
  const seed = createChartSeed(trackId, difficulty, fingerprint);
  const rng = createPrng(seed);

  const floorHalfWin = Math.max(6, Math.round(0.45 / features.hopSec));
  const beats = beatTrack.beats;
  const barMap = new Map<number, SubdivisionSlot[]>();

  const pushSlot = (slot: SubdivisionSlot | null) => {
    if (!slot) return;
    if (slot.finalTime < GRACE_PERIOD_SEC || slot.finalTime > duration - 0.35) return;
    if (slot.macroE < 0.05 && slot.peakVal < 0.14) return;
    if (slot.peakVal < profile.minPeak || slot.prominence < profile.minSalience) return;
    let arr = barMap.get(slot.barIndex);
    if (!arr) {
      arr = [];
      barMap.set(slot.barIndex, arr);
    }
    arr.push(slot);
  };

  for (let k = 0; k < beats.length; k++) {
    const b0 = beats[k];
    const b1 = k + 1 < beats.length ? beats[k + 1] : b0 + beatTrack.beatPeriod;
    const dt = b1 - b0;
    const barIndex = Math.floor((k - beatTrack.downbeatPhase + 4000) / 4);
    const isDownbeat = ((k - beatTrack.downbeatPhase) % 4 + 4) % 4 === 0;

    // Main beat slot (highest metrical priority)
    pushSlot(
      measureSlot(
        features,
        barIndex,
        k,
        b0,
        true,
        isDownbeat,
        isDownbeat ? 1.08 : 0.96,
        0.032,
        floorHalfWin,
      ),
    );

    if (dt < 0.25 || dt > 1.2) continue;

    // 8th-note off-beat slot
    const halfWeight = difficulty === 'easy' ? 0.55 : 0.78;
    pushSlot(
      measureSlot(
        features,
        barIndex,
        k,
        b0 + 0.5 * dt,
        false,
        false,
        halfWeight,
        0.024,
        floorHalfWin,
      ),
    );

    // Hard: choose straight 16ths vs triplets per beat based on actual audio evidence
    if (difficulty === 'hard') {
      const e16 = sumSubdivisionEnergy(features, b0, dt, [0.25, 0.75]);
      const eTri = sumSubdivisionEnergy(features, b0, dt, [1 / 3, 2 / 3]);
      const subFracs = eTri > e16 * 1.18 ? [1 / 3, 2 / 3] : [0.25, 0.75];
      for (const frac of subFracs) {
        pushSlot(
          measureSlot(
            features,
            barIndex,
            k,
            b0 + frac * dt,
            false,
            false,
            0.58,
            0.018,
            floorHalfWin,
          ),
        );
      }
    }
  }

  // Bar-wise salience-priority selection (strong beats ALWAYS win over weak noise!)
  const minIoi = Math.max(profile.minIoiFloor, beatTrack.beatPeriod * profile.minIoiBeatFrac);
  const selectedSlots: SubdivisionSlot[] = [];
  const barIndices = Array.from(barMap.keys()).sort((a, b) => a - b);

  for (const barIdx of barIndices) {
    const barSlots = barMap.get(barIdx)!;
    const avgMacro = barSlots.reduce((s, x) => s + x.macroE, 0) / Math.max(1, barSlots.length);

    // Scale notes-per-bar smoothly with section energy (verse vs chorus/drop)
    const energyFactor = Math.min(1, Math.max(0, (avgMacro - 0.12) / 0.72));
    const targetNotes = Math.max(
      profile.minBarNotes,
      Math.min(
        profile.maxBarNotes,
        Math.round(profile.minBarNotes + (profile.maxBarNotes - profile.minBarNotes) * energyFactor),
      ),
    );

    // Sort descending by salience × metrical priority
    barSlots.sort((a, b) => b.score - a.score);

    const pickedInBar: SubdivisionSlot[] = [];
    for (const slot of barSlots) {
      if (pickedInBar.length >= targetNotes) break;

      // Enforce minIoi against already picked slots in this bar AND previously picked global notes
      const conflictsInBar = pickedInBar.some((p) => Math.abs(p.finalTime - slot.finalTime) < minIoi);
      if (conflictsInBar) continue;

      const conflictsPrevBar =
        selectedSlots.length > 0 &&
        Math.abs(slot.finalTime - selectedSlots[selectedSlots.length - 1].finalTime) < minIoi;
      if (conflictsPrevBar) continue;

      pickedInBar.push(slot);
    }

    pickedInBar.sort((a, b) => a.finalTime - b.finalTime);
    for (const p of pickedInBar) {
      selectedSlots.push(p);
    }
  }

  selectedSlots.sort((a, b) => a.finalTime - b.finalTime);

  onProgress?.({ percent: 84, stage: 'Построение типов плиток и эргономики...' });

  const rawEvents: ChartEvent[] = [];
  let prevLane = Math.floor(rng() * LANE_COUNT);
  let lastHand: 'L' | 'R' = prevLane < 2 ? 'L' : 'R';
  let prevCentroid = selectedSlots[0]?.centroid ?? 0.5;
  let lastTime = -1;
  let skipUntilTime = 0;
  let lastComboTime = -999;
  let lastMultiTime = -999;
  let lastHoldTime = -999;

  const chooseNextLane = (centroid: number, ioi: number): number => {
    const delta = centroid - prevCentroid;
    prevCentroid = centroid;

    // Fast passages alternate hands (L={0,1} <-> R={2,3}) for ergonomic playability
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
      return pick;
    }

    // Melody-contour mapping: rising pitch shifts rightward, falling shifts leftward
    let target = prevLane;
    if (delta > 0.20) target += 2;
    else if (delta > 0.06) target += 1;
    else if (delta < -0.20) target -= 2;
    else if (delta < -0.06) target -= 1;
    else if (rng() < 0.45) {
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

  for (let i = 0; i < selectedSlots.length; i++) {
    const s = selectedSlots[i];
    if (s.finalTime < skipUntilTime) continue;

    const ioi = lastTime >= 0 ? s.finalTime - lastTime : 1.0;
    const nextSlotTime = selectedSlots[i + 1]?.finalTime ?? duration - 0.3;
    const gapToNext = nextSlotTime - s.finalTime;

    // 1. COMBO tile (only on genuine sustained mid+high roll / rapid burst build-up)
    if (
      profile.allowCombo &&
      s.finalTime - lastComboTime >= profile.comboCooldownSec &&
      s.rollFlux > 0.42 &&
      s.finalTime + 1.0 < duration - 0.3
    ) {
      const maxComboFrames = Math.round(1.5 / features.hopSec);
      let rollEndFrame = s.peakFrame;
      for (let f = s.peakFrame + 1; f < Math.min(features.frameCount - 1, s.peakFrame + maxComboFrames); f++) {
        if (features.rollFlux[f] >= 0.30) rollEndFrame = f;
        else if ((f - rollEndFrame) * features.hopSec > 0.16) break;
      }
      const comboDur = Math.min(1.5, (rollEndFrame - s.peakFrame) * features.hopSec);

      // Verify at least 3 actual elevated onset hits inside the roll span
      let burstHits = 0;
      let prevBurstF = -999;
      for (let f = s.peakFrame; f <= rollEndFrame; f++) {
        if (features.mid[f] + features.air[f] > 0.42 && f - prevBurstF >= Math.round(0.08 / features.hopSec)) {
          burstHits++;
          prevBurstF = f;
        }
      }

      if (comboDur >= 0.65 && burstHits >= 3) {
        const lane = chooseNextLane(s.centroid, ioi);
        const targetCps =
          profile.comboMinCps + (profile.comboMaxCps - profile.comboMinCps) * Math.min(1, s.rollFlux);
        const taps = Math.max(3, Math.min(11, Math.round(comboDur * targetCps)));
        rawEvents.push({
          id: 0,
          time: s.finalTime,
          lanes: [lane],
          type: 'combo',
          duration: comboDur,
          taps,
        });
        lastComboTime = s.finalTime;
        lastTime = s.finalTime;
        skipUntilTime = s.finalTime + comboDur + 0.16;
        continue;
      }
    }

    // 2. MULTI chord tile (only on genuine heavy cross-band downbeats / chorus impacts)
    const crossBandScore =
      Math.min(1, s.kick) * 0.45 + Math.min(1, s.mid) * 0.35 + Math.min(1, s.lead) * 0.2;

    if (
      profile.maxMultiLanes >= 2 &&
      s.finalTime - lastMultiTime >= (difficulty === 'hard' ? 0.52 : 0.9) &&
      crossBandScore >= profile.multiThreshold &&
      s.macroE >= 0.45 &&
      (s.isDownbeat || (s.isBeat && s.peakVal > 0.8))
    ) {
      let laneCount = 2;
      if (profile.maxMultiLanes >= 3 && s.macroE > 0.68 && crossBandScore > 0.76 && s.isDownbeat) {
        laneCount = 3;
      }
      if (
        profile.maxMultiLanes >= 4 &&
        s.macroE > 0.82 &&
        s.peakVal > 0.9 &&
        s.isDownbeat &&
        s.finalTime - lastMultiTime >= 3.0 &&
        gapToNext >= 0.3
      ) {
        laneCount = 4;
      }

      const chordLanes = new Set<number>();
      if (laneCount === 4) {
        [0, 1, 2, 3].forEach((l) => chordLanes.add(l));
      } else {
        const anchor = chooseNextLane(s.centroid, ioi);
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
        time: s.finalTime,
        lanes: Array.from(chordLanes).sort((a, b) => a - b),
        type: 'multi',
        duration: 0,
        taps: 0,
      });
      lastMultiTime = s.finalTime;
      lastTime = s.finalTime;
      continue;
    }

    // 3. HOLD tile (NEVER swallows an upcoming selected beat!)
    if (
      profile.allowHold &&
      s.flatness < 0.42 &&
      s.finalTime - lastHoldTime >= (difficulty === 'easy' ? 1.4 : 1.1) &&
      gapToNext >= profile.minHoldSec + 0.16
    ) {
      const peakSustain = features.sustainEnergy[s.peakFrame];
      if (peakSustain > 0.22) {
        const maxHoldWindow = Math.min(profile.maxHoldSec, gapToNext - 0.14);
        const maxFrames = Math.round(maxHoldWindow / features.hopSec);
        const minHoldThresh = peakSustain * 0.55;
        let holdEndFrame = s.peakFrame;
        for (let f = s.peakFrame + 1; f < Math.min(features.frameCount - 1, s.peakFrame + maxFrames); f++) {
          if (features.sustainEnergy[f] >= minHoldThresh) holdEndFrame = f;
          else break;
        }
        let holdDur = (holdEndFrame - s.peakFrame) * features.hopSec;
        holdDur = Math.min(holdDur, maxHoldWindow);

        if (holdDur >= profile.minHoldSec) {
          const halfBeat = beatTrack.beatPeriod / 2;
          const snappedDur = Math.round(holdDur / halfBeat) * halfBeat;
          if (snappedDur >= profile.minHoldSec && snappedDur <= maxHoldWindow) {
            holdDur = snappedDur;
          }
          const lane = chooseNextLane(s.centroid, ioi);
          rawEvents.push({
            id: 0,
            time: s.finalTime,
            lanes: [lane],
            type: 'hold',
            duration: holdDur,
            taps: 0,
          });
          lastHoldTime = s.finalTime;
          lastTime = s.finalTime;
          skipUntilTime = s.finalTime + holdDur + 0.12;
          continue;
        }
      }
    }

    // 4. Default SINGLE (plus occasional non-adjacent dual pair on strong accents)
    const primaryLane = chooseNextLane(s.centroid, ioi);
    rawEvents.push({
      id: 0,
      time: s.finalTime,
      lanes: [primaryLane],
      type: 'single',
      duration: 0,
      taps: 0,
    });

    if (
      profile.dualSingleChance > 0 &&
      s.isBeat &&
      s.kick > 0.55 &&
      s.lead > 0.45 &&
      s.macroE > 0.45 &&
      rng() < profile.dualSingleChance
    ) {
      const validPartners = [0, 1, 2, 3].filter((l) => Math.abs(l - primaryLane) >= 2);
      const partner = validPartners[Math.floor(rng() * validPartners.length)];
      if (partner !== undefined) {
        rawEvents.push({
          id: 0,
          time: s.finalTime,
          lanes: [partner],
          type: 'single',
          duration: 0,
          taps: 0,
        });
      }
    }

    lastTime = s.finalTime;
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
  };
}
