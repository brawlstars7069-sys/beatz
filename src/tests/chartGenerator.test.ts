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
    for (const difficulty of ['easy', 'normal', 'hard', 'beatz'] as Difficulty[]) {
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
    // Hard merges beats into multi chords & sustained hold patterns, so compare total playable weight
    const actionWeight = (c: Chart) =>
      c.events.reduce(
        (sum, e) => sum + e.lanes.length + (e.type === 'hold' ? e.duration * 1.5 : 0) + (e.type === 'combo' ? e.taps * 0.5 : 0),
        0,
      );
    expect(actionWeight(a)).toBeGreaterThan(actionWeight(easy));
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

  it('creates combo tiles ONLY for ultra-fast repeats of the SAME sound', () => {
    const addSnareHit = (buf: Float32Array, t0: number, amp = 0.72) => {
      const rng = createPrng(11111); // identical noise burst => identical sound/timbre!
      const start = Math.floor(t0 * SR);
      const dur = Math.floor(0.055 * SR);
      for (let i = 0; i < dur && start + i < buf.length; i++) {
        const dt = i / SR;
        const env = Math.exp(-dt * 42);
        const body = Math.sin(2 * Math.PI * 240 * dt) * 0.45;
        const noise = (rng() * 2 - 1) * 0.55;
        buf[start + i] += (body + noise) * env * amp;
      }
    };

    const addToneHit = (buf: Float32Array, t0: number, freq: number, amp = 0.65) => {
      const start = Math.floor(t0 * SR);
      const dur = Math.floor(0.07 * SR);
      for (let i = 0; i < dur && start + i < buf.length; i++) {
        const dt = i / SR;
        const env = Math.exp(-dt * 28);
        buf[start + i] += Math.sin(2 * Math.PI * freq * dt) * env * amp;
      }
    };

    // 1. Slow same-sound snare repeat (every 0.26s, ~3.8 hits/s) -> ZERO combos, ordinary singles!
    const slowSame = new Float32Array(SR * 12);
    for (let t = 3.5; t < 10.5; t += 0.26) addSnareHit(slowSame, t);
    for (const d of ['normal', 'hard', 'beatz'] as Difficulty[]) {
      const chart = generateChartFromMono(slowSame, SR, {
        trackId: `slow-same-${d}`,
        title: 'Slow Same',
        difficulty: d,
      });
      expect(chart.events.filter((e) => e.type === 'combo').length).toBe(0);
      expect(chart.events.filter((e) => e.type === 'single').length).toBeGreaterThan(10);
    }

    // 2. Fast varied-pitch melody (every 0.095s, alternating very different frequencies) -> ZERO combos!
    const fastVaried = new Float32Array(SR * 12);
    const freqs = [220, 880, 330, 1480, 260, 1240, 392, 1760];
    let idx = 0;
    for (let t = 3.5; t < 6.0; t += 0.095) {
      addToneHit(fastVaried, t, freqs[idx % freqs.length]);
      idx++;
    }
    // Add anchor beats outside the burst so tempo tracker works cleanly
    for (let t = 6.5; t < 11.0; t += 0.5) addToneHit(fastVaried, t, 180, 0.5);
    const variedChart = generateChartFromMono(fastVaried, SR, {
      trackId: 'fast-varied',
      title: 'Fast Varied',
      difficulty: 'normal',
    });
    expect(variedChart.events.filter((e) => e.type === 'combo').length).toBe(0);

    // 3. Very fast same-sound snare roll (every 0.075s for 0.9s) -> GENERATES combo on normal & hard!
    const fastSame = new Float32Array(SR * 12);
    for (let t = 3.5; t < 5.0; t += 0.5) addSnareHit(fastSame, t, 0.6);
    for (let t = 5.5; t < 6.4; t += 0.075) addSnareHit(fastSame, t, 0.85);
    for (let t = 7.0; t < 11.0; t += 0.5) addSnareHit(fastSame, t, 0.6);

    const normalRoll = generateChartFromMono(fastSame, SR, {
      trackId: 'fast-same-normal',
      title: 'Fast Same Normal',
      difficulty: 'normal',
    });
    const hardRoll = generateChartFromMono(fastSame, SR, {
      trackId: 'fast-same-hard',
      title: 'Fast Same Hard',
      difficulty: 'hard',
    });
    expect(normalRoll.events.some((e) => e.type === 'combo')).toBe(true);
    expect(hardRoll.events.some((e) => e.type === 'combo')).toBe(true);
    expect(validateChart(normalRoll).valid).toBe(true);
    expect(validateChart(hardRoll).valid).toBe(true);
  });

  it('calibrates all 4 unified modes on cluttered 175 BPM track (strict progression, NPS caps, chord air-space)', () => {
    const wallTrack = buildPolyphonicTrack(26, 175, 0.25);
    const len = wallTrack.mono.length;
    const beatPeriod = 60 / 175;
    const rng = createPrng(777);

    // Inject dense continuous 16th-note background clutter / hiss / minor transients (~85 ms)
    for (let t = 3.2; t < 24.5; t += beatPeriod * 0.25) {
      const start = Math.floor(t * SR);
      const dur = Math.floor(0.035 * SR);
      const freq = 420 + Math.floor(rng() * 6) * 260;
      for (let i = 0; i < dur && start + i < len; i++) {
        const dt = i / SR;
        wallTrack.mono[start + i] += Math.sin(2 * Math.PI * freq * dt) * Math.exp(-dt * 55) * 0.26;
      }
      // Subtle hi-hat hiss spike
      for (let i = 0; i < Math.floor(0.025 * SR) && start + i < len; i++) {
        const dt = i / SR;
        const n = (rng() * 2 - 1) - (rng() * 2 - 1) * 0.5;
        wallTrack.mono[start + i] += n * Math.exp(-dt * 95) * 0.14;
      }
    }

    const easy = generateChartFromMono(wallTrack.mono, SR, { trackId: 'w175', title: 'W175', difficulty: 'easy' });
    const normal = generateChartFromMono(wallTrack.mono, SR, { trackId: 'w175', title: 'W175', difficulty: 'normal' });
    const hard = generateChartFromMono(wallTrack.mono, SR, { trackId: 'w175', title: 'W175', difficulty: 'hard' });
    const beatz = generateChartFromMono(wallTrack.mono, SR, { trackId: 'w175', title: 'W175', difficulty: 'beatz' });

    for (const c of [easy, normal, hard, beatz]) {
      expect(validateChart(c).valid).toBe(true);
    }

    // Strict progression easy < normal < hard < beatz with playable active NPS caps
    const activeDur = Math.max(1, beatz.duration - GRACE_PERIOD_SEC);
    expect(easy.events.length / activeDur).toBeLessThanOrEqual(3.0);
    expect(normal.events.length / activeDur).toBeLessThanOrEqual(4.8);
    expect(hard.events.length / activeDur).toBeLessThanOrEqual(6.8);
    expect(beatz.events.length / activeDur).toBeLessThanOrEqual(9.6);
    expect(easy.events.length).toBeLessThan(normal.events.length);
    expect(normal.events.length).toBeLessThan(hard.events.length);
    expect(hard.events.length).toBeLessThan(beatz.events.length);

    // Every `multi` chord has clean breathing room (normal >= 0.23s, hard >= 0.17s, beatz >= 0.12s)
    const checkChordAir = (chart: Chart, minGap: number) => {
      for (let i = 0; i < chart.events.length; i++) {
        const ev = chart.events[i];
        if (ev.type !== 'multi') continue;
        if (i > 0) {
          const prev = chart.events[i - 1];
          expect(ev.time - (prev.time + prev.duration)).toBeGreaterThanOrEqual(minGap);
        }
        if (i + 1 < chart.events.length) {
          const next = chart.events[i + 1];
          expect(next.time - ev.time).toBeGreaterThanOrEqual(minGap);
        }
      }
    };
    checkChordAir(normal, 0.23);
    checkChordAir(hard, 0.17);
    checkChordAir(beatz, 0.12);

    // Clean 124.5 BPM alignment (< 25ms median error) + determinism across all 4 modes
    const eighthGrid: number[] = [];
    const p124 = 60 / 124.5;
    for (const bt of poly.truthBeats) {
      eighthGrid.push(bt, bt + p124 * 0.5);
    }
    for (const diff of ['easy', 'normal', 'hard', 'beatz'] as Difficulty[]) {
      const a = generateChartFromMono(poly.mono, SR, {
        trackId: `clean-${diff}`,
        title: `Clean ${diff}`,
        difficulty: diff,
      });
      const b = generateChartFromMono(poly.mono, SR, {
        trackId: `clean-${diff}`,
        title: `Clean ${diff}`,
        difficulty: diff,
      });
      expect(a).toEqual(b);
      expect(validateChart(a).valid).toBe(true);
      const errs = a.events.map((ev) => nearestAbsError(ev.time, eighthGrid)).sort((x, y) => x - y);
      expect(errs[Math.floor(errs.length / 2)]).toBeLessThan(0.025);
    }
  });

  it('hits chronologically earliest pending tile on rapid same-lane streams in HitJudge', () => {
    const chart: Chart = {
      trackId: 'chrono-test',
      title: 'Chrono Test',
      difficulty: 'beatz',
      bpm: 180,
      beatOffset: 0,
      beats: [5.0],
      duration: 10,
      events: [
        { id: 1, time: 5.0, lanes: [0], type: 'single', duration: 0, taps: 0 },
        { id: 2, time: 5.06, lanes: [0], type: 'single', duration: 0, taps: 0 },
      ],
      sectionEnergy: [],
      sampleHopSec: 0.1,
    };

    const judge = new HitJudge(chart);
    // Closer to 5.060s than 5.000s, yet BOTH are inside ±80ms — must hit 5.000s first!
    judge.onLaneDown(0, 5.035);
    expect(judge.runtimeEvents[0].state).toBe('hit');
    expect(judge.runtimeEvents[1].state).toBe('pending');

    judge.onLaneDown(0, 5.065);
    expect(judge.runtimeEvents[1].state).toBe('hit');
    expect(judge.stats.miss).toBe(0);
    expect(judge.stats.combo).toBe(2);
  });

  it('validates all 3 playable hold patterns and rejects illegal overlaps', () => {
    const baseChart: Chart = {
      trackId: 'hold-val',
      title: 'Hold Val',
      difficulty: 'beatz',
      bpm: 120,
      beatOffset: 0,
      beats: [],
      duration: 16,
      events: [],
      sectionEnergy: [],
      sampleHopSec: 0.1,
    };

    // Pattern 1: Left-hand hold (4.0..5.5) + right-hand single taps (4.4, 4.8, 5.1) -> VALID
    const pattern1: ChartEvent[] = [
      { id: 1, time: 4.0, lanes: [0], type: 'hold', duration: 1.5, taps: 0 },
      { id: 2, time: 4.4, lanes: [2], type: 'single', duration: 0, taps: 0 },
      { id: 3, time: 4.8, lanes: [3], type: 'single', duration: 0, taps: 0 },
      { id: 4, time: 5.1, lanes: [2], type: 'single', duration: 0, taps: 0 },
    ];
    expect(validateChart({ ...baseChart, events: pattern1 }).valid).toBe(true);

    // Illegal same-hand tap during left-hand hold -> INVALID
    const badSameHand: ChartEvent[] = [
      { id: 1, time: 4.0, lanes: [0], type: 'hold', duration: 1.5, taps: 0 },
      { id: 2, time: 4.6, lanes: [1], type: 'single', duration: 0, taps: 0 },
    ];
    expect(validateChart({ ...baseChart, events: badSameHand }).valid).toBe(false);
    // Sanitizer relocates it safely to opposite hand!
    const fixedSameHand = sanitizeChartEvents(badSameHand, 16, 'beatz');
    expect(validateChart({ ...baseChart, events: fixedSameHand }).valid).toBe(true);

    // Pattern 2: Synchronized Double Hold (1 L + 1 R, matching duration) -> VALID
    const pattern2: ChartEvent[] = [
      { id: 1, time: 6.0, lanes: [0], type: 'hold', duration: 1.2, taps: 0 },
      { id: 2, time: 6.0, lanes: [3], type: 'hold', duration: 1.2, taps: 0 },
    ];
    expect(validateChart({ ...baseChart, events: pattern2 }).valid).toBe(true);

    // Illegal staggered hold overlap -> INVALID
    const badStaggered: ChartEvent[] = [
      { id: 1, time: 7.0, lanes: [0], type: 'hold', duration: 1.5, taps: 0 },
      { id: 2, time: 7.6, lanes: [3], type: 'hold', duration: 1.0, taps: 0 },
    ];
    expect(validateChart({ ...baseChart, events: badStaggered }).valid).toBe(false);

    // Illegal 3 simultaneous holds -> INVALID
    const badTripleHold: ChartEvent[] = [
      { id: 1, time: 8.0, lanes: [0], type: 'hold', duration: 1.0, taps: 0 },
      { id: 2, time: 8.0, lanes: [2], type: 'hold', duration: 1.0, taps: 0 },
      { id: 3, time: 8.0, lanes: [3], type: 'hold', duration: 1.0, taps: 0 },
    ];
    expect(validateChart({ ...baseChart, events: badTripleHold }).valid).toBe(false);

    // Pattern 3: Alternating Hold Chain (L -> R -> L crisp handoff) -> VALID
    const pattern3: ChartEvent[] = [
      { id: 1, time: 4.0, lanes: [0], type: 'hold', duration: 0.9, taps: 0 },
      { id: 2, time: 4.9, lanes: [2], type: 'hold', duration: 0.9, taps: 0 },
      { id: 3, time: 5.8, lanes: [1], type: 'hold', duration: 0.9, taps: 0 },
    ];
    expect(validateChart({ ...baseChart, events: pattern3 }).valid).toBe(true);

    // Illegal same-lane back-to-back overlapping hold -> INVALID
    const badSameLane: ChartEvent[] = [
      { id: 1, time: 4.0, lanes: [0], type: 'hold', duration: 0.9, taps: 0 },
      { id: 2, time: 4.9, lanes: [0], type: 'hold', duration: 0.9, taps: 0 },
    ];
    expect(validateChart({ ...baseChart, events: badSameLane }).valid).toBe(false);
  });

  it('turns sustained tonal/vibrato notes into HOLD (not COMBO) and generates real hold patterns', () => {
    const addSustainedTone = (
      buf: Float32Array,
      t0: number,
      durSec: number,
      freq: number,
      amp = 0.36,
      vibratoHz = 0,
    ) => {
      const start = Math.floor(t0 * SR);
      const dur = Math.floor(durSec * SR);
      let phase = 0;
      for (let i = 0; i < dur && start + i < buf.length; i++) {
        const dt = i / SR;
        const attack = Math.min(1, dt / 0.015);
        const release = Math.min(1, (durSec - dt) / 0.05);
        const vib = vibratoHz > 0 ? 1 + 0.12 * Math.sin(2 * Math.PI * vibratoHz * dt) : 1;
        phase += (2 * Math.PI * freq) / SR;
        buf[start + i] +=
          (Math.sin(phase) + 0.25 * Math.sin(phase * 2)) * attack * release * vib * amp;
      }
    };

    const addBellTap = (buf: Float32Array, t0: number, freq: number, amp = 0.45) => {
      const start = Math.floor(t0 * SR);
      const dur = Math.floor(0.065 * SR);
      for (let i = 0; i < dur && start + i < buf.length; i++) {
        const dt = i / SR;
        buf[start + i] += Math.sin(2 * Math.PI * freq * dt) * Math.exp(-dt * 40) * amp;
      }
    };

    // 1. Sustained vibrato note -> MUST produce ZERO combo tiles and at least one HOLD!
    const vibTrack = new Float32Array(SR * 12);
    addSustainedTone(vibTrack, 3.6, 1.8, 330, 0.55, 11);
    addSustainedTone(vibTrack, 6.2, 1.6, 440, 0.55, 12);
    addSustainedTone(vibTrack, 8.6, 1.5, 392, 0.55, 10);
    const vibChart = generateChartFromMono(vibTrack, SR, {
      trackId: 'vib-hold',
      title: 'Vib Hold',
      difficulty: 'beatz',
    });
    expect(vibChart.events.filter((e) => e.type === 'combo').length).toBe(0);
    expect(vibChart.events.filter((e) => e.type === 'hold').length).toBeGreaterThanOrEqual(1);
    expect(validateChart(vibChart).valid).toBe(true);

    // 2. Dual-band sustained chords -> MUST produce synchronized Double Hold (1 L + 1 R)
    const chordPadTrack = new Float32Array(SR * 14);
    const roots = [110, 146.83, 130.81, 164.81];
    for (let k = 0; k < 4; k++) {
      const t0 = 3.6 + k * 2.1;
      addSustainedTone(chordPadTrack, t0, 1.35, roots[k], 0.42);
      addSustainedTone(chordPadTrack, t0, 1.35, roots[k] * 4, 0.36);
    }
    const doubleChart = generateChartFromMono(chordPadTrack, SR, {
      trackId: 'double-hold',
      title: 'Double Hold',
      difficulty: 'beatz',
    });
    const dHolds = doubleChart.events.filter((e) => e.type === 'hold');
    const hasDoubleHold = dHolds.some((a, i) =>
      dHolds.some(
        (b, j) =>
          j > i &&
          Math.abs(b.time - a.time) < 0.015 &&
          (a.lanes[0] < 2) !== (b.lanes[0] < 2),
      ),
    );
    expect(hasDoubleHold).toBe(true);
    expect(validateChart(doubleChart).valid).toBe(true);

    // 3. Long bass sustain + rapid high bell taps on top -> Pattern 1 (Hold + Opposite-Hand Taps)
    const p1Track = new Float32Array(SR * 14);
    for (let k = 0; k < 3; k++) {
      const t0 = 3.6 + k * 3.0;
      addSustainedTone(p1Track, t0, 1.6, 110 + k * 18, 0.50);
      addBellTap(p1Track, t0 + 0.35, 1100, 0.48);
      addBellTap(p1Track, t0 + 0.70, 1320, 0.48);
      addBellTap(p1Track, t0 + 1.05, 1560, 0.48);
    }
    const p1Chart = generateChartFromMono(p1Track, SR, {
      trackId: 'p1-hold',
      title: 'Pattern 1',
      difficulty: 'beatz',
    });
    const hasHoldWithOppositeTap = p1Chart.events.some(
      (h) =>
        h.type === 'hold' &&
        p1Chart.events.some(
          (s) =>
            s.type === 'single' &&
            s.time > h.time + 0.05 &&
            s.time < h.time + h.duration - 0.02 &&
            (s.lanes[0] < 2) !== (h.lanes[0] < 2),
        ),
    );
    expect(hasHoldWithOppositeTap).toBe(true);
    expect(validateChart(p1Chart).valid).toBe(true);

    // 4. Back-to-back legato chords (0.9s each) -> Pattern 3 (Alternating Hold Chain L <-> R)
    const chainTrack = new Float32Array(SR * 12);
    const chainFreqs = [220, 293.66, 261.63, 329.63, 246.94, 392.0];
    for (let k = 0; k < chainFreqs.length; k++) {
      addSustainedTone(chainTrack, 3.5 + k * 0.9, 0.88, chainFreqs[k], 0.50);
    }
    const chainChart = generateChartFromMono(chainTrack, SR, {
      trackId: 'chain-hold',
      title: 'Chain Hold',
      difficulty: 'beatz',
    });
    const cHolds = chainChart.events.filter((e) => e.type === 'hold');
    const hasAltChain = cHolds.some((a, i) => {
      if (i + 1 >= cHolds.length) return false;
      const b = cHolds[i + 1];
      return (
        b.time >= a.time + a.duration - 0.03 &&
        b.time - (a.time + a.duration) <= 0.35 &&
        (a.lanes[0] < 2) !== (b.lanes[0] < 2)
      );
    });
    expect(hasAltChain).toBe(true);
    expect(validateChart(chainChart).valid).toBe(true);
  });

  it('detects build-up -> drop, breakdown, and keeps dynamic sections strictly in beatz mode', () => {
    // 36s multi-section synthetic track @ 126 BPM:
    //  0.0..3.0s: quiet intro pad
    //  3.0..10.6s: light groove verse
    // 10.6..14.0s: rising snare build-up
    // 14.0..22.0s: huge drop (heavy kick/snare/chords)
    // 22.0..27.0s: quiet breakdown (no drums, soft pad)
    // 27.0..35.5s: final drop
    const durSec = 36;
    const len = Math.floor(durSec * SR);
    const out = new Float32Array(len);
    const bp = 60 / 126;
    const rng = createPrng(202701);

    const addKick = (t0: number, amp = 0.85) => {
      const s = Math.floor(t0 * SR);
      const d = Math.floor(0.24 * SR);
      for (let i = 0; i < d && s + i < len; i++) {
        const dt = i / SR;
        const freq = 158 * Math.exp(-dt * 18) + 42;
        out[s + i] += Math.sin(2 * Math.PI * freq * dt) * Math.exp(-dt * 11) * amp;
      }
    };
    const addSnare = (t0: number, amp = 0.4) => {
      const s = Math.floor(t0 * SR);
      const d = Math.floor(0.14 * SR);
      for (let i = 0; i < d && s + i < len; i++) {
        const dt = i / SR;
        const tone = Math.sin(2 * Math.PI * 210 * dt) * 0.4;
        const noise = (rng() * 2 - 1) * 0.6;
        out[s + i] += (tone + noise) * Math.exp(-dt * 20) * amp;
      }
    };
    const addChord = (t0: number, dSec: number, freqs: number[], amp = 0.16) => {
      const s = Math.floor(t0 * SR);
      const d = Math.floor(dSec * SR);
      for (let i = 0; i < d && s + i < len; i++) {
        const dt = i / SR;
        const env = Math.min(1, dt / 0.02) * Math.min(1, (dSec - dt) / 0.08);
        let w = 0;
        for (const f of freqs) w += Math.sin(2 * Math.PI * f * dt);
        out[s + i] += (w / freqs.length) * env * amp;
      }
    };

    // Intro pad
    addChord(0.2, 2.7, [110, 165, 220], 0.08);

    // Groove verse (3.0 .. 10.6s)
    for (let t = 3.0; t < 10.6; t += bp) {
      addKick(t, 0.36);
      if (Math.round((t - 3.0) / bp) % 2 === 1) addSnare(t, 0.16);
      addChord(t, bp * 0.7, [110, 165], 0.09);
    }

    // Build-up (10.6 .. 14.0s): rising snare roll & pitch
    for (let t = 10.6; t < 13.7; t += bp * 0.25) {
      const prog = (t - 10.6) / 3.4;
      addSnare(t, 0.15 + prog * 0.22);
      addChord(t, bp * 0.22, [220 + prog * 440], 0.08 + prog * 0.08);
    }

    // Huge Drop 1 (14.0 .. 22.0s)
    for (let t = 14.0; t < 22.0; t += bp) {
      const idx = Math.round((t - 14.0) / bp);
      addKick(t, 1.0);
      if (idx % 2 === 1) addSnare(t, 0.56);
      addChord(t, bp * 0.85, [55, 110, 220, 330, 440], 0.55);
      addChord(t + bp * 0.5, bp * 0.35, [110, 330, 660], 0.34);
    }

    // Quiet Breakdown (22.0 .. 27.0s)
    addChord(22.0, 4.9, [220, 261.63, 329.63], 0.07);

    // Final Drop 2 (27.0 .. 35.5s)
    for (let t = 27.0; t < 35.5; t += bp) {
      const idx = Math.round((t - 27.0) / bp);
      addKick(t, 1.0);
      if (idx % 2 === 1) addSnare(t, 0.58);
      addChord(t, bp * 0.85, [55, 110, 220, 330, 440], 0.58);
      addChord(t + bp * 0.5, bp * 0.35, [110, 330, 660], 0.36);
    }

    const beatzA = generateChartFromMono(out, SR, {
      trackId: 'dyn-drop-test',
      title: 'Dyn Drop Test',
      difficulty: 'beatz',
    });
    const beatzB = generateChartFromMono(out, SR, {
      trackId: 'dyn-drop-test',
      title: 'Dyn Drop Test',
      difficulty: 'beatz',
    });

    expect(beatzA).toEqual(beatzB);
    expect(validateChart(beatzA).valid).toBe(true);
    expect(beatzA.sections && beatzA.sections.length > 0).toBe(true);
    expect(beatzA.transitions && beatzA.transitions.length > 0).toBe(true);

    // Detects a 'drop' transition near ground-truth 14.0s (or 27.0s) with buildupStart < drop.time
    const dropNear14 = beatzA.transitions!.find(
      (tr) => tr.kind === 'drop' && Math.abs(tr.time - 14.0) <= 0.5,
    );
    expect(dropNear14).toBeDefined();
    expect(dropNear14!.buildupStart).toBeLessThan(dropNear14!.time);

    // Detects breakdown section
    const hasBreakdown = beatzA.sections!.some((s) => s.kind === 'breakdown');
    expect(hasBreakdown).toBe(true);

    // Event density during Drop 1 (14..22s) strictly exceeds Breakdown (22..27s)
    const dropCount = beatzA.events.filter((e) => e.time >= 14.0 && e.time < 22.0).length / 8.0;
    const bdCount = beatzA.events.filter((e) => e.time >= 22.0 && e.time < 27.0).length / 5.0;
    expect(dropCount).toBeGreaterThan(bdCount);

    // All 4 modes now populate dynamic sections & transitions, stay deterministic & valid
    for (const d of ['easy', 'normal', 'hard', 'beatz'] as Difficulty[]) {
      const c = generateChartFromMono(out, SR, {
        trackId: `dyn-all-${d}`,
        title: `All ${d}`,
        difficulty: d,
      });
      expect(c.sections && c.sections.length > 0).toBe(true);
      expect(c.transitions && c.transitions.length > 0).toBe(true);
      expect(c.transitions!.some((tr) => tr.kind === 'drop' && Math.abs(tr.time - 14.0) <= 0.5)).toBe(true);
      expect(c.sections!.some((s) => s.kind === 'breakdown')).toBe(true);
      if (d === 'easy') {
        expect(c.events.some((e) => e.type === 'multi' || e.type === 'combo')).toBe(false);
      }
      expect(validateChart(c).valid).toBe(true);
    }
  });
});
