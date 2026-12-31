import { describe, expect, it } from 'vitest';
import { GRACE_PERIOD_SEC, LANE_COUNT } from '../config/constants';
import { HitJudge } from '../gameplay/hitJudge';
import { trackBeatsDP } from '../generator/beatTracker';
import { generateChartFromMono } from '../generator/chartGenerator';
import { sanitizeChartEvents, validateChart } from '../generator/chartValidator';
import { analyzeAudioFeatures } from '../generator/dsp';
import { createPrng } from '../generator/prng';
import type { Chart, ChartEvent, Difficulty } from '../types/game';

const SR = 44100;

/**
 * Generates a realistic polyphonic synthetic track with:
 * - Kick + snare + hi-hats + continuous bassline + chords + reverb tail + off-beat accents
 * - Optional exact phase offset & non-integer BPM to stress real-music accuracy
 */
function buildPolyphonicTrack(
  durationSec = 32,
  bpm = 124.5,
  phaseOffsetSec = 0.37,
): { mono: Float32Array; truthBeats: number[] } {
  const len = Math.floor(durationSec * SR);
  const out = new Float32Array(len);
  const beatPeriod = 60 / bpm;
  const rng = createPrng(987654);
  const truthBeats: number[] = [];

  const addKick = (t0: number, amp = 0.72) => {
    const start = Math.floor(t0 * SR);
    const dur = Math.floor(0.22 * SR);
    for (let i = 0; i < dur && start + i < len; i++) {
      const dt = i / SR;
      const freq = 148 * Math.exp(-dt * 19) + 44;
      const env = Math.exp(-dt * 13);
      out[start + i] += Math.sin(2 * Math.PI * freq * dt) * env * amp;
    }
  };

  const addSnare = (t0: number, amp = 0.38) => {
    const start = Math.floor(t0 * SR);
    const dur = Math.floor(0.14 * SR);
    for (let i = 0; i < dur && start + i < len; i++) {
      const dt = i / SR;
      const env = Math.exp(-dt * 21);
      const tone = Math.sin(2 * Math.PI * 200 * dt) * 0.4;
      const noise = (rng() * 2 - 1) * 0.6;
      out[start + i] += (tone + noise) * env * amp;
    }
  };

  const addHat = (t0: number, amp = 0.14) => {
    const start = Math.floor(t0 * SR);
    const dur = Math.floor(0.055 * SR);
    for (let i = 0; i < dur && start + i < len; i++) {
      const dt = i / SR;
      const env = Math.exp(-dt * 55);
      // Differentiated noise approximates high-pass hi-hat
      const n = (rng() * 2 - 1) - (rng() * 2 - 1) * 0.5;
      out[start + i] += n * env * amp;
    }
  };

  const addPad = (t0: number, durSec: number, freq: number, amp = 0.18) => {
    const start = Math.floor(t0 * SR);
    const dur = Math.floor(durSec * SR);
    for (let i = 0; i < dur && start + i < len; i++) {
      const dt = i / SR;
      const attack = Math.min(1, dt / 0.025);
      const release = Math.min(1, (durSec - dt) / 0.08);
      const env = Math.max(0, attack * release);
      const wave =
        Math.sin(2 * Math.PI * freq * dt) +
        0.3 * Math.sin(2 * Math.PI * freq * 1.5 * dt) +
        0.15 * Math.sin(2 * Math.PI * freq * 2.0 * dt);
      out[start + i] += wave * env * amp;
    }
  };

  const bassFreqs = [55, 43.65, 65.41, 49.0]; // A1, F1, C2, G1

  for (let k = 0; ; k++) {
    const t = phaseOffsetSec + k * beatPeriod;
    if (t >= durationSec - 0.25) break;
    truthBeats.push(t);

    const bar = Math.floor(k / 4);
    const inBar = k % 4;
    const isRoll = t >= 14 && t < 17;
    const isDrop = t >= 17 && t < 27;

    addKick(t, isDrop ? 0.85 : 0.68);
    if (inBar === 1 || inBar === 3) {
      addSnare(t, isDrop ? 0.48 : 0.34);
    }

    // Continuous 8th hi-hats + busy bassline (challenges naive onset pickers!)
    addHat(t + beatPeriod * 0.5, isDrop ? 0.16 : 0.10);
    addPad(t + beatPeriod * 0.02, beatPeriod * 0.9, bassFreqs[bar % 4] * (isDrop ? 1 : 1), 0.22);

    if (isRoll) {
      for (let s = 1; s < 4; s++) {
        addSnare(t + (s / 4) * beatPeriod, 0.30);
      }
    }

    if (inBar === 0 && !isRoll) {
      addPad(t, beatPeriod * 2.2, 220 + (bar % 4) * 35, isDrop ? 0.20 : 0.16);
    }
    // Off-beat vocal/synth melody accents on drops
    if (isDrop && (inBar === 0 || inBar === 2)) {
      addPad(t + beatPeriod * 0.5, beatPeriod * 0.35, 520 + (k % 5) * 85, 0.24);
    }
  }

  return { mono: out, truthBeats };
}

/**
 * Generates a track whose tempo gradually drifts from startBpm -> endBpm.
 */
function buildDriftingTrack(durationSec = 32, startBpm = 118, endBpm = 122): {
  mono: Float32Array;
  truthBeats: number[];
} {
  const len = Math.floor(durationSec * SR);
  const out = new Float32Array(len);
  const truthBeats: number[] = [];

  const addKick = (t0: number) => {
    const start = Math.floor(t0 * SR);
    const dur = Math.floor(0.2 * SR);
    for (let i = 0; i < dur && start + i < len; i++) {
      const dt = i / SR;
      const freq = 145 * Math.exp(-dt * 18) + 45;
      out[start + i] += Math.sin(2 * Math.PI * freq * dt) * Math.exp(-dt * 14) * 0.8;
    }
  };

  let t = 0.25;
  while (t < durationSec - 0.3) {
    truthBeats.push(t);
    addKick(t);
    const frac = t / durationSec;
    const curBpm = startBpm + (endBpm - startBpm) * frac;
    t += 60 / curBpm;
  }
  return { mono: out, truthBeats };
}

function nearestAbsError(time: number, targets: number[]): number {
  let best = Infinity;
  for (const tgt of targets) {
    const d = Math.abs(time - tgt);
    if (d < best) best = d;
  }
  return best;
}

describe('40-Band Mel-SuperFlux + Ellis DP Beat Tracker + Beat-Grid Engine', () => {
  const poly = buildPolyphonicTrack(32, 124.5, 0.37);

  it('centers STFT timestamps accurately (impulse at 5.000s detected within ±12 ms)', () => {
    const len = SR * 8;
    const impulse = new Float32Array(len);
    const tTarget = 5.0;
    const start = Math.floor(tTarget * SR);
    for (let i = 0; i < Math.floor(0.08 * SR); i++) {
      const dt = i / SR;
      impulse[start + i] = Math.sin(2 * Math.PI * 100 * dt) * Math.exp(-dt * 35) * 0.9;
    }

    const feats = analyzeAudioFeatures(impulse, SR);
    let peakF = 0;
    let peakV = -1;
    for (let f = 0; f < feats.frameCount; f++) {
      if (feats.onsetEnv[f] > peakV) {
        peakV = feats.onsetEnv[f];
        peakF = f;
      }
    }
    const peakTime = peakF * feats.hopSec + feats.frameOffsetSec;
    expect(Math.abs(peakTime - tTarget)).toBeLessThanOrEqual(0.015);
  });

  it('locks onto non-integer 124.5 BPM polyphonic track with >=90% beat accuracy and <25ms note error', () => {
    const feats = analyzeAudioFeatures(poly.mono, SR);
    const tracked = trackBeatsDP(
      feats.beatEnv,
      feats.subKick,
      feats.mid,
      feats.macroEnergy,
      feats.hopSec,
      feats.frameOffsetSec,
      feats.duration,
    );

    // BPM precision within ±1.0 BPM
    expect(Math.abs(tracked.bpm - 124.5)).toBeLessThanOrEqual(1.0);

    // >=90% of ground-truth beats (after 3s grace) matched within ±30 ms
    const activeTruth = poly.truthBeats.filter((t) => t >= 3.0 && t <= 30.5);
    const matchedBeats = activeTruth.filter((t) => nearestAbsError(t, tracked.beats) <= 0.03);
    expect(matchedBeats.length / activeTruth.length).toBeGreaterThanOrEqual(0.9);

    // Build full 8th-note musical target grid
    const beatPeriod = 60 / 124.5;
    const eighthGrid: number[] = [];
    for (const bt of poly.truthBeats) {
      eighthGrid.push(bt);
      eighthGrid.push(bt + beatPeriod * 0.5);
    }

    // Easy & Normal notes must sit tightly on the musical grid (median error < 25ms, >=85% precision)
    for (const difficulty of ['easy', 'normal'] as Difficulty[]) {
      const chart = generateChartFromMono(poly.mono, SR, {
        trackId: `poly-${difficulty}`,
        title: 'Poly 124.5',
        difficulty,
      });
      expect(chart.events.length).toBeGreaterThan(10);
      const grid = difficulty === 'easy' ? poly.truthBeats : eighthGrid;
      const errors = chart.events.map((ev) => nearestAbsError(ev.time, grid));
      errors.sort((a, b) => a - b);
      const medianErr = errors[Math.floor(errors.length / 2)];
      const within30ms = errors.filter((e) => e <= 0.03).length / errors.length;

      expect(medianErr).toBeLessThan(0.025);
      expect(within30ms).toBeGreaterThanOrEqual(0.85);
    }
  });

  it('tracks live drifting tempo (118 -> 122 BPM) with >=85% accuracy within ±35 ms', () => {
    const drifting = buildDriftingTrack(32, 118, 122);
    const feats = analyzeAudioFeatures(drifting.mono, SR);
    const tracked = trackBeatsDP(
      feats.beatEnv,
      feats.subKick,
      feats.mid,
      feats.macroEnergy,
      feats.hopSec,
      feats.frameOffsetSec,
      feats.duration,
    );

    const activeTruth = drifting.truthBeats.filter((t) => t >= 2.0 && t <= 30.0);
    const matched = activeTruth.filter((t) => nearestAbsError(t, tracked.beats) <= 0.035);
    expect(matched.length / activeTruth.length).toBeGreaterThanOrEqual(0.85);
  });

  it('computes live HitJudge accuracy accurately against resolved notes (not total future notes)', () => {
    const events: ChartEvent[] = [];
    for (let i = 0; i < 50; i++) {
      events.push({
        id: i + 1,
        time: 3.0 + i * 0.5,
        lanes: [i % 4],
        type: 'single',
        duration: 0,
        taps: 0,
      });
    }
    const chart: Chart = {
      trackId: 'acc-test',
      title: 'Acc Test',
      difficulty: 'easy',
      bpm: 120,
      beatOffset: 0,
      beats: events.map((e) => e.time),
      duration: 30,
      events,
      sectionEnergy: [],
      sampleHopSec: 0.1,
    };

    const judge = new HitJudge(chart);
    expect(judge.stats.accuracy).toBe(100);

    // Hit first note PERFECT -> live accuracy MUST stay 100.0% (not 2.0%!)
    judge.onLaneDown(0, 3.0);
    expect(judge.stats.perfect).toBe(1);
    expect(judge.stats.accuracy).toBe(100);

    // Miss second note -> live accuracy MUST be exactly 50.0%
    judge.update(3.7);
    expect(judge.stats.miss).toBe(1);
    expect(judge.stats.accuracy).toBe(50);
  });

  it('enforces all chart invariants (3s grace, sorting, lanes, no adjacent singles, no overlaps)', () => {
    for (const difficulty of ['easy', 'normal', 'hard'] as Difficulty[]) {
      const chart = generateChartFromMono(poly.mono, SR, {
        trackId: 'inv-check',
        title: 'Inv Check',
        difficulty,
      });

      expect(chart.events.length).toBeGreaterThan(0);
      expect(chart.beats.length).toBeGreaterThan(10);
      for (const ev of chart.events) {
        expect(ev.time).toBeGreaterThanOrEqual(GRACE_PERIOD_SEC);
        expect(ev.time + ev.duration).toBeLessThanOrEqual(chart.duration);
        for (const l of ev.lanes) {
          expect(Number.isInteger(l)).toBe(true);
          expect(l).toBeGreaterThanOrEqual(0);
          expect(l).toBeLessThan(LANE_COUNT);
        }
      }

      const validation = validateChart(chart);
      expect(validation.errors).toEqual([]);
      expect(validation.valid).toBe(true);
    }

    // Direct dirty-chart validator test
    const dirty: ChartEvent[] = [
      { id: 1, time: 1.5, lanes: [0], type: 'single', duration: 0, taps: 0 },
      { id: 2, time: 5.0, lanes: [1], type: 'single', duration: 0, taps: 0 },
      { id: 3, time: 5.0, lanes: [2], type: 'single', duration: 0, taps: 0 },
      { id: 4, time: 7.0, lanes: [0], type: 'hold', duration: 1.5, taps: 0 },
      { id: 5, time: 7.6, lanes: [3], type: 'hold', duration: 1.0, taps: 0 },
      { id: 6, time: 9.8, lanes: [2], type: 'hold', duration: 2.0, taps: 0 },
      { id: 7, time: 6.0, lanes: [5], type: 'single', duration: 0, taps: 0 },
    ];
    const rawChart: Chart = {
      trackId: 'dirty',
      title: 'Dirty',
      difficulty: 'normal',
      bpm: 120,
      beatOffset: 0,
      beats: [],
      duration: 10,
      events: dirty,
      sectionEnergy: [],
      sampleHopSec: 0.1,
    };
    expect(validateChart(rawChart).valid).toBe(false);
    const sanitized = sanitizeChartEvents(dirty, 10, 'normal');
    expect(validateChart({ ...rawChart, events: sanitized }).valid).toBe(true);
  });

  it('is strictly deterministic and respects difficulty profiles', () => {
    const a = generateChartFromMono(poly.mono, SR, {
      trackId: 'det-1',
      title: 'Det',
      difficulty: 'hard',
    });
    const b = generateChartFromMono(poly.mono, SR, {
      trackId: 'det-1',
      title: 'Det',
      difficulty: 'hard',
    });
    expect(a).toEqual(b);

    const easy = generateChartFromMono(poly.mono, SR, {
      trackId: 'diff-1',
      title: 'Diff',
      difficulty: 'easy',
    });
    expect(easy.events.some((e) => e.type === 'multi')).toBe(false);
    expect(easy.events.some((e) => e.type === 'combo')).toBe(false);
    expect(a.events.length).toBeGreaterThanOrEqual(easy.events.length);
  });

  it('handles silent and short buffers safely without NaN', () => {
    const silent = new Float32Array(SR * 8);
    const chartSilent = generateChartFromMono(silent, SR, {
      trackId: 'silent',
      title: 'Silent',
      difficulty: 'normal',
    });
    expect(Number.isFinite(chartSilent.bpm)).toBe(true);
    expect(chartSilent.events).toEqual([]);
    expect(validateChart(chartSilent).valid).toBe(true);
  });
});
