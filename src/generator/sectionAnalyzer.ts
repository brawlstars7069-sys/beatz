import { GRACE_PERIOD_SEC } from '../config/constants';
import type { SectionKind, TrackSection, TrackTransition } from '../types/game';
import type { BeatTrackResult } from './beatTracker';
import type { AudioFeatures } from './dsp';

export interface TrackStructureAnalysis {
  sections: TrackSection[];
  transitions: TrackTransition[];
  /** Per-frame mean shortRms over [t + 0.02s, t + 2.0s]. */
  causalFutureE: Float32Array;
  /** Per-frame relative onset density over [t, t + 1.5s] normalized against track median density. */
  localDensity: Float32Array;
}

function buildPrefixSum(arr: Float32Array): Float64Array {
  const p = new Float64Array(arr.length + 1);
  for (let i = 0; i < arr.length; i++) {
    p[i + 1] = p[i] + arr[i];
  }
  return p;
}

function rangeMean(prefix: Float64Array, lo: number, hi: number, n: number): number {
  const a = Math.max(0, Math.min(n - 1, lo));
  const b = Math.max(0, Math.min(n - 1, hi));
  if (b < a || n <= 0) return 0;
  return (prefix[b + 1] - prefix[a]) / (b - a + 1);
}

function rangeSum(prefix: Float64Array, lo: number, hi: number, n: number): number {
  const a = Math.max(0, Math.min(n - 1, lo));
  const b = Math.max(0, Math.min(n - 1, hi));
  if (b < a || n <= 0) return 0;
  return prefix[b + 1] - prefix[a];
}

function computeMedianPositive(values: number[], minThreshold: number, floor: number): number {
  const filtered: number[] = [];
  for (let i = 0; i < values.length; i++) {
    if (values[i] >= minThreshold) filtered.push(values[i]);
  }
  if (filtered.length === 0) return floor;
  filtered.sort((a, b) => a - b);
  const mid = filtered.length >> 1;
  const med = filtered.length % 2 === 1 ? filtered[mid] : (filtered[mid - 1] + filtered[mid]) * 0.5;
  return Math.max(floor, med);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function timeToFrame(t: number, hopSec: number, offsetSec: number, frameCount: number): number {
  return Math.max(0, Math.min(frameCount - 1, Math.round((t - offsetSec) / Math.max(1e-5, hopSec))));
}

/**
 * Binary-search helper returning the active TrackSection at `time` (seconds).
 */
export function getSectionAtTime(
  sections: TrackSection[] | undefined,
  time: number,
): TrackSection | null {
  if (!sections || sections.length === 0) return null;
  let lo = 0;
  let hi = sections.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = sections[mid];
    if (time < s.start) {
      hi = mid - 1;
    } else if (time >= s.end) {
      lo = mid + 1;
    } else {
      return s;
    }
  }
  return sections[Math.max(0, Math.min(sections.length - 1, lo))] ?? null;
}

/**
 * Analyzes causal energy jumps, drum entries, roll flux, and onset density
 * to detect build-up -> drop transitions, tempo-feel surges, and breakdowns.
 */
export function analyzeTrackStructure(
  features: AudioFeatures,
  beatTrack: BeatTrackResult,
  duration: number,
): TrackStructureAnalysis {
  const n = features.frameCount;
  const hop = features.hopSec;
  const offset = features.frameOffsetSec;
  const causalFutureE = new Float32Array(n);
  const localDensity = new Float32Array(n);

  if (n < 8 || duration < GRACE_PERIOD_SEC + 2.0) {
    return {
      sections: [
        {
          start: 0,
          end: Math.max(0.1, duration),
          kind: 'groove',
          intensity: 0.5,
          tempoFeel: 1,
          brightness: 0.5,
        },
      ],
      transitions: [],
      causalFutureE,
      localDensity,
    };
  }

  // Strong local-onset indicator array for density rate computation
  const strongOnset = new Float32Array(n);
  for (let f = 1; f < n - 1; f++) {
    const v = features.onsetEnv[f];
    if (v >= 0.16 && v >= features.onsetEnv[f - 1] && v >= features.onsetEnv[f + 1]) {
      strongOnset[f] = 1;
    }
  }

  // O(N) prefix sums
  const preShortE = buildPrefixSum(features.shortRms);
  const preKick = buildPrefixSum(features.subKick);
  const preBass = buildPrefixSum(features.bass);
  const preLead = buildPrefixSum(features.lead);
  const preRoll = buildPrefixSum(features.rollFlux);
  const preCent = buildPrefixSum(features.centroid);
  const preOnset = buildPrefixSum(strongOnset);

  const f002 = Math.max(1, Math.round(0.02 / hop));
  const f008 = Math.max(1, Math.round(0.08 / hop));
  const f15 = Math.max(2, Math.round(1.5 / hop));
  const f18 = Math.max(2, Math.round(1.8 / hop));
  const f20 = Math.max(3, Math.round(2.0 / hop));

  const pastE = new Float32Array(n);
  const pastKick = new Float32Array(n);
  const futureKick = new Float32Array(n);
  const pastBass = new Float32Array(n);
  const futureBass = new Float32Array(n);
  const pastLead = new Float32Array(n);
  const futureLead = new Float32Array(n);
  const pastDensityRaw = new Float32Array(n);
  const futureDensityRaw = new Float32Array(n);

  const eSamples: number[] = [];
  const kSamples: number[] = [];
  const dSamples: number[] = [];
  const rSamples: number[] = [];
  const sampleStride = Math.max(1, Math.round(0.1 / hop));

  for (let f = 0; f < n; f++) {
    pastE[f] = rangeMean(preShortE, f - f20, f - f008, n);
    causalFutureE[f] = rangeMean(preShortE, f + f002, f + f20, n);
    pastKick[f] = rangeMean(preKick, f - f20, f - f008, n);
    futureKick[f] = rangeMean(preKick, f, f + f20, n);
    pastBass[f] = rangeMean(preBass, f - f20, f - f008, n);
    futureBass[f] = rangeMean(preBass, f, f + f20, n);
    pastLead[f] = rangeMean(preLead, f - f20, f - f008, n);
    futureLead[f] = rangeMean(preLead, f, f + f20, n);

    const pLo = Math.max(0, f - f20);
    const pHi = Math.max(pLo, f - f008);
    const pDur = Math.max(hop, (pHi - pLo + 1) * hop);
    pastDensityRaw[f] = rangeSum(preOnset, pLo, pHi, n) / pDur;

    const fuLo = f;
    const fuHi = Math.min(n - 1, f + f18);
    const fuDur = Math.max(hop, (fuHi - fuLo + 1) * hop);
    futureDensityRaw[f] = rangeSum(preOnset, fuLo, fuHi, n) / fuDur;

    if (f % sampleStride === 0) {
      eSamples.push(features.shortRms[f]);
      kSamples.push(rangeMean(preKick, f - Math.round(0.5 / hop), f + Math.round(0.5 / hop), n));
      dSamples.push(futureDensityRaw[f]);
      rSamples.push(features.rollFlux[f]);
    }
  }

  const trackMedianE = computeMedianPositive(eSamples, 0.04, 0.12);
  const trackMedianKick = computeMedianPositive(kSamples, 0.04, 0.06);
  const trackMedianDensity = computeMedianPositive(dSamples, 0.04, 0.8);
  const medianRoll = computeMedianPositive(rSamples, 0.04, 0.12);

  for (let f = 0; f < n; f++) {
    const hi15 = Math.min(n - 1, f + f15);
    const dur15 = Math.max(hop, (hi15 - f + 1) * hop);
    localDensity[f] = (rangeSum(preOnset, f, hi15, n) / dur15) / trackMedianDensity;
  }

  // --- Detect 'drop' and 'surge' transition candidates on beats (or 0.5s grid fallback) ---
  const candidateTimes: Array<{ time: number; isDownbeat: boolean }> = [];
  if (beatTrack.beats.length >= 4) {
    for (let i = 0; i < beatTrack.beats.length; i++) {
      const bt = beatTrack.beats[i];
      if (bt < GRACE_PERIOD_SEC + 1.0 || bt > duration - 1.8) continue;
      const isDownbeat = ((i - beatTrack.downbeatPhase) % 4 + 4) % 4 === 0;
      candidateTimes.push({ time: bt, isDownbeat });
    }
  } else {
    for (let t = GRACE_PERIOD_SEC + 1.0; t <= duration - 1.8; t += 0.5) {
      candidateTimes.push({ time: t, isDownbeat: false });
    }
  }

  interface DropCandidate {
    time: number;
    score: number;
    eJump: number;
    kJump: number;
    futureE: number;
    buildupSignal: boolean;
    kind: 'drop' | 'surge';
  }

  const rawCandidates: DropCandidate[] = [];
  const f005 = Math.max(1, Math.round(0.05 / hop));
  const f006 = Math.max(1, Math.round(0.06 / hop));
  const f055 = Math.max(2, Math.round(0.55 / hop));
  const f34 = Math.max(4, Math.round(3.4 / hop));
  const f08 = Math.max(2, Math.round(0.8 / hop));

  for (const cand of candidateTimes) {
    const f = timeToFrame(cand.time, hop, offset, n);
    const futureE = causalFutureE[f];
    const eJump = Math.max(0, futureE - pastE[f]);
    const kJump = Math.max(0, futureKick[f] - pastKick[f]);
    const bJump = Math.max(0, futureBass[f] - pastBass[f]);
    const lJump = Math.max(0, futureLead[f] - pastLead[f]);
    const bandJump = kJump * 0.65 + bJump * 0.25 + lJump * 0.10;
    const pDens = pastDensityRaw[f] / trackMedianDensity;
    const fDens = futureDensityRaw[f] / trackMedianDensity;
    const dJump = Math.max(0, fDens - pDens);

    // Check build-up signal in [t - 3.4s, t - 0.06s]
    const bLo = Math.max(0, f - f34);
    const bHi = Math.max(bLo, f - f006);
    let maxRoll = 0;
    for (let k = bLo; k <= bHi; k++) {
      if (features.rollFlux[k] > maxRoll) maxRoll = features.rollFlux[k];
    }
    const earlyCent = rangeMean(preCent, bLo, bLo + f08, n);
    const lateCent = rangeMean(preCent, Math.max(bLo, bHi - f08), bHi, n);
    const centRise = lateCent - earlyCent;

    const dLo = Math.max(0, f - f055);
    const dHi = Math.max(dLo, f - f005);
    let minDip = Infinity;
    for (let k = dLo; k <= dHi; k++) {
      if (features.shortRms[k] < minDip) minDip = features.shortRms[k];
    }
    const preDropDip = minDip < futureE * 0.62;
    const drumsReturn = pastKick[f] < trackMedianKick * 0.48 && futureKick[f] >= trackMedianKick * 0.85;
    const buildupSignal = maxRoll > medianRoll * 1.35 || centRise >= 0.12 || preDropDip || drumsReturn;

    const dropScore =
      eJump * 1.45 +
      bandJump * 1.05 +
      dJump * 0.55 +
      (buildupSignal ? 0.24 : 0) +
      (cand.isDownbeat ? 0.10 : 0);

    const minFutureE = Math.max(0.36, trackMedianE * 0.82);
    const strongJump = eJump >= 0.14 || bandJump >= 0.16 || (dJump >= 0.38 && fDens >= 1.28);

    if (dropScore >= 0.45 && futureE >= minFutureE && strongJump) {
      const kind: 'drop' | 'surge' =
        dropScore >= 0.60 || (eJump >= 0.21 && futureE >= 0.58) || (kJump >= 0.24 && buildupSignal)
          ? 'drop'
          : 'surge';
      rawCandidates.push({
        time: cand.time,
        score: dropScore,
        eJump,
        kJump,
        futureE,
        buildupSignal,
        kind,
      });
    }
  }

  // Non-maximum suppression (±3.5s) and minimum 5.2s spacing
  rawCandidates.sort((a, b) => b.score - a.score);
  const pickedDrops: DropCandidate[] = [];
  for (const c of rawCandidates) {
    const tooClose = pickedDrops.some((p) => Math.abs(p.time - c.time) < 5.2);
    if (tooClose) continue;
    pickedDrops.push(c);
  }
  pickedDrops.sort((a, b) => a.time - b.time);

  const transitions: TrackTransition[] = [];
  let prevTransitionEnd = GRACE_PERIOD_SEC;

  for (const c of pickedDrops) {
    const minLookback = c.kind === 'drop' ? 1.6 : 1.2;
    const maxLookback = c.kind === 'drop' ? 3.6 : 2.2;
    let buildupStart = Math.max(GRACE_PERIOD_SEC, prevTransitionEnd + 1.0, c.time - maxLookback);

    // Refine buildup start: find earliest elevated rollFlux / rising energy inside [c.time - max, c.time - min]
    const sLo = timeToFrame(c.time - maxLookback, hop, offset, n);
    const sHi = timeToFrame(c.time - minLookback, hop, offset, n);
    for (let k = sLo; k <= sHi; k++) {
      if (features.rollFlux[k] > medianRoll * 1.15) {
        buildupStart = Math.max(GRACE_PERIOD_SEC, prevTransitionEnd + 1.0, k * hop + offset);
        break;
      }
    }
    if (buildupStart > c.time - minLookback) {
      buildupStart = Math.max(GRACE_PERIOD_SEC, prevTransitionEnd + 1.0, c.time - minLookback);
    }
    if (buildupStart >= c.time - 0.35) {
      buildupStart = Math.max(GRACE_PERIOD_SEC, c.time - 0.8);
    }

    transitions.push({
      time: Math.round(c.time * 1000) / 1000,
      kind: c.kind,
      strength: clamp01(c.score / 1.15),
      buildupStart: Math.round(buildupStart * 1000) / 1000,
    });
    prevTransitionEnd = c.time;
  }

  // --- Detect 'breakdown' spans (>= 2.2s contiguous after GRACE_PERIOD_SEC) ---
  const stepSec = 0.5;
  const f04 = Math.max(1, Math.round(0.4 / hop));
  const f05 = Math.max(1, Math.round(0.5 / hop));
  const breakdownSpans: Array<{ start: number; end: number }> = [];
  let bdStart = -1;

  for (let t = GRACE_PERIOD_SEC; t < duration; t += stepSec) {
    const f = timeToFrame(t + stepSec * 0.5, hop, offset, n);
    const smoothE08 = rangeMean(preShortE, f - f04, f + f04, n);
    const localKick1s = rangeMean(preKick, f - f05, f + f05, n);
    const localE1s = rangeMean(preShortE, f - f05, f + f05, n);

    const isQuiet =
      smoothE08 < Math.max(0.26, trackMedianE * 0.60) ||
      (localKick1s < trackMedianKick * 0.30 && localE1s < trackMedianE * 0.86);

    if (isQuiet) {
      if (bdStart < 0) bdStart = t;
    } else if (bdStart >= 0) {
      if (t - bdStart >= 2.2) {
        breakdownSpans.push({ start: bdStart, end: t });
      }
      bdStart = -1;
    }
  }
  if (bdStart >= 0 && duration - bdStart >= 2.2) {
    breakdownSpans.push({ start: bdStart, end: duration });
  }

  for (const bd of breakdownSpans) {
    // Skip adding a breakdown transition right on top of a drop/surge transition
    if (transitions.some((tr) => Math.abs(tr.time - bd.start) < 0.8)) continue;
    transitions.push({
      time: Math.round(bd.start * 1000) / 1000,
      kind: 'breakdown',
      strength: 0.7,
      buildupStart: Math.round(bd.start * 1000) / 1000,
    });
  }

  transitions.sort((a, b) => a.time - b.time);

  // Precompute active 'drop' windows following each drop transition
  const dropWindows: Array<{ start: number; end: number }> = [];
  const dropTransitions = transitions.filter((t) => t.kind === 'drop');
  for (let i = 0; i < dropTransitions.length; i++) {
    const dt = dropTransitions[i];
    const start = dt.time;
    const hardLimit = Math.min(duration, start + 16.0);
    let end = Math.min(hardLimit, start + 4.0);

    // Stop if another buildup or breakdown begins
    const nextInterrupt = transitions.find(
      (t) =>
        t.time > start + 0.5 &&
        ((t.kind === 'breakdown' && t.time < hardLimit) ||
          ((t.kind === 'drop' || t.kind === 'surge') && t.buildupStart < hardLimit)),
    );
    const interruptCap = nextInterrupt
      ? nextInterrupt.kind === 'breakdown'
        ? nextInterrupt.time
        : nextInterrupt.buildupStart
      : hardLimit;

    if (interruptCap < end) {
      end = Math.max(start + 1.0, interruptCap);
    } else {
      for (let t = end; t + stepSec <= interruptCap; t += stepSec) {
        const f = timeToFrame(t + stepSec * 0.5, hop, offset, n);
        const locE = rangeMean(preShortE, f - f05, f + f05, n);
        const locK = rangeMean(preKick, f - f05, f + f05, n);
        if (locE >= Math.max(0.46, trackMedianE * 0.88) && locK >= trackMedianKick * 0.45) {
          end = t + stepSec;
        } else {
          break;
        }
      }
    }
    dropWindows.push({ start, end });
  }

  // --- Build contiguous TrackSection[] over [0, duration] ---
  // Collect sorted unique boundary timestamps from 0.5s grid + transitions + breakdown edges
  const boundarySet = new Set<number>([0, duration]);
  for (let t = stepSec; t < duration; t += stepSec) {
    boundarySet.add(Math.round(t * 1000) / 1000);
  }
  for (const tr of transitions) {
    boundarySet.add(Math.max(0, Math.min(duration, tr.buildupStart)));
    boundarySet.add(Math.max(0, Math.min(duration, tr.time)));
  }
  for (const bd of breakdownSpans) {
    boundarySet.add(Math.max(0, Math.min(duration, bd.start)));
    boundarySet.add(Math.max(0, Math.min(duration, bd.end)));
  }
  for (const dw of dropWindows) {
    boundarySet.add(Math.max(0, Math.min(duration, dw.start)));
    boundarySet.add(Math.max(0, Math.min(duration, dw.end)));
  }
  const boundaries = Array.from(boundarySet).sort((a, b) => a - b);

  interface RawSlice {
    start: number;
    end: number;
    kind: SectionKind;
  }

  const slices: RawSlice[] = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const start = boundaries[i];
    const end = boundaries[i + 1];
    if (end - start < 0.02) continue;
    const midT = (start + end) * 0.5;
    const f = timeToFrame(midT, hop, offset, n);

    let kind: SectionKind = 'groove';
    const inBuildup = transitions.some(
      (tr) => (tr.kind === 'drop' || tr.kind === 'surge') && midT >= tr.buildupStart && midT < tr.time,
    );
    const inBreakdown = breakdownSpans.some((bd) => midT >= bd.start && midT < bd.end);
    const inDrop = dropWindows.some((dw) => midT >= dw.start && midT < dw.end);

    if (inBuildup) {
      kind = 'buildup';
    } else if (inBreakdown) {
      kind = 'breakdown';
    } else if (inDrop) {
      kind = 'drop';
    } else {
      const locE = rangeMean(preShortE, f - f05, f + f05, n);
      const locD = localDensity[f];
      if (locD >= 1.32 || locE >= Math.min(0.95, trackMedianE * 1.18)) {
        kind = 'surge';
      }
    }

    const last = slices[slices.length - 1];
    if (last && last.kind === kind) {
      last.end = end;
    } else {
      slices.push({ start, end, kind });
    }
  }

  const sections: TrackSection[] = slices.map((sl) => {
    const fStart = timeToFrame(sl.start, hop, offset, n);
    const fEnd = timeToFrame(sl.end, hop, offset, n);
    const avgE = rangeMean(preShortE, fStart, fEnd, n);
    const avgBright = rangeMean(preCent, fStart, fEnd, n);
    let densSum = 0;
    let densCnt = 0;
    for (let f = fStart; f <= fEnd; f += 2) {
      densSum += localDensity[f];
      densCnt++;
    }
    const avgDensity = densCnt > 0 ? densSum / densCnt : 1;
    const tempoFeel: 0.5 | 1 | 2 =
      sl.kind === 'breakdown' || avgDensity < 0.62
        ? 0.5
        : (sl.kind === 'drop' || sl.kind === 'surge') && avgDensity >= 1.26
          ? 2
          : 1;

    return {
      start: Math.round(sl.start * 1000) / 1000,
      end: Math.round(sl.end * 1000) / 1000,
      kind: sl.kind,
      intensity: clamp01(avgE),
      tempoFeel,
      brightness: clamp01(avgBright),
    };
  });

  // Reference unused preRoll cleanly (used via features.rollFlux above)
  void preRoll;

  return {
    sections,
    transitions,
    causalFutureE,
    localDensity,
  };
}
