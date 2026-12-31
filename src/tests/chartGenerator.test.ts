import { describe, expect, it } from 'vitest';
import { GRACE_PERIOD_SEC, LANE_COUNT } from '../config/constants';
import { generateChartFromMono } from '../generator/chartGenerator';
import { sanitizeChartEvents, validateChart } from '../generator/chartValidator';
import { createPrng } from '../generator/prng';
import type { Chart, ChartEvent, Difficulty } from '../types/game';

const SR = 44100;

/**
 * Generates a deterministic synthetic multi-section track with:
 * - Loud beats during 0..3s (to verify grace period suppression)
 * - Kick + snare + bass + sustained pad + hi-hat roll build-up + drop
 */
function buildSyntheticTrack(durationSec = 28, bpm = 128, phaseOffsetSec = 0.0): Float32Array {
  const len = Math.floor(durationSec * SR);
  const out = new Float32Array(len);
  const beatPeriod = 60 / bpm;
  const rng = createPrng(424242);

  const addKick = (t0: number, amp = 0.7) => {
    const start = Math.floor(t0 * SR);
    const dur = Math.floor(0.18 * SR);
    for (let i = 0; i < dur && start + i < len; i++) {
      const dt = i / SR;
      const freq = 140 * Math.exp(-dt * 18) + 45;
      const env = Math.exp(-dt * 14);
      out[start + i] += Math.sin(2 * Math.PI * freq * dt) * env * amp;
    }
  };

  const addSnare = (t0: number, amp = 0.4) => {
    const start = Math.floor(t0 * SR);
    const dur = Math.floor(0.11 * SR);
    for (let i = 0; i < dur && start + i < len; i++) {
      const dt = i / SR;
      const env = Math.exp(-dt * 26);
      const tone = Math.sin(2 * Math.PI * 195 * dt) * 0.45;
      const noise = (rng() * 2 - 1) * 0.55;
      out[start + i] += (tone + noise) * env * amp;
    }
  };

  const addPad = (t0: number, durSec: number, freq: number, amp = 0.25) => {
    const start = Math.floor(t0 * SR);
    const dur = Math.floor(durSec * SR);
    for (let i = 0; i < dur && start + i < len; i++) {
      const dt = i / SR;
      const attack = Math.min(1, dt / 0.02);
      const release = Math.min(1, (durSec - dt) / 0.06);
      const env = Math.max(0, attack * release);
      const wave =
        Math.sin(2 * Math.PI * freq * dt) + 0.35 * Math.sin(2 * Math.PI * freq * 1.5 * dt);
      out[start + i] += wave * env * amp;
    }
  };

  // Deliberately place strong beats inside [0..3s] to verify they are excluded
  for (let t = phaseOffsetSec; t < durationSec - 0.2; t += beatPeriod) {
    const beatIdx = Math.round((t - phaseOffsetSec) / beatPeriod);
    const inBar = ((beatIdx % 4) + 4) % 4;
    const isRoll = t >= 12 && t < 16;
    const isDrop = t >= 16 && t < 24;

    addKick(t, isDrop ? 0.85 : 0.65);

    if (inBar === 1 || inBar === 3) {
      addSnare(t, isDrop ? 0.5 : 0.35);
    }

    if (isRoll) {
      // Rapid 16th-note snare/hat burst to trigger combo detection
      for (let s = 1; s < 4; s++) {
        addSnare(t + (s / 4) * beatPeriod, 0.32);
      }
    }

    if (inBar === 0 && !isRoll) {
      addPad(t, beatPeriod * 1.8, 220 + (beatIdx % 8) * 35, isDrop ? 0.3 : 0.22);
    } else if (isDrop) {
      addPad(t + beatPeriod * 0.5, beatPeriod * 0.32, 520 + (beatIdx % 5) * 90, 0.28);
    }
  }

  return out;
}

describe('Multi-Band Musical Chart Engine', () => {
  const track = buildSyntheticTrack(28, 128, 0.0);

  it('produces zero tiles before the 3.0s grace period across all difficulties', () => {
    const diffs: Difficulty[] = ['easy', 'normal', 'hard'];
    for (const difficulty of diffs) {
      const chart = generateChartFromMono(track, SR, {
        trackId: 'test-grace',
        title: 'Test Grace',
        difficulty,
      });
      expect(chart.events.length).toBeGreaterThan(0);
      for (const ev of chart.events) {
        expect(ev.time).toBeGreaterThanOrEqual(GRACE_PERIOD_SEC);
      }
      const validation = validateChart(chart);
      expect(validation.errors).toEqual([]);
      expect(validation.valid).toBe(true);
    }
  });

  it('keeps events strictly sorted, lanes in 0..3, and within track duration', () => {
    for (const difficulty of ['easy', 'normal', 'hard'] as Difficulty[]) {
      const chart = generateChartFromMono(track, SR, {
        trackId: 'test-valid',
        title: 'Test Valid',
        difficulty,
      });

      for (let i = 0; i < chart.events.length; i++) {
        const ev = chart.events[i];
        if (i > 0) {
          expect(ev.time).toBeGreaterThanOrEqual(chart.events[i - 1].time);
        }
        expect(ev.lanes.length).toBeGreaterThanOrEqual(1);
        expect(new Set(ev.lanes).size).toBe(ev.lanes.length);
        for (const l of ev.lanes) {
          expect(Number.isInteger(l)).toBe(true);
          expect(l).toBeGreaterThanOrEqual(0);
          expect(l).toBeLessThan(LANE_COUNT);
        }
        expect(ev.time + ev.duration).toBeLessThanOrEqual(chart.duration);
      }
    }
  });

  it('forbids adjacent single tiles at the same timestamp (generator + validator)', () => {
    // 1. Check generated charts directly
    for (const difficulty of ['easy', 'normal', 'hard'] as Difficulty[]) {
      const chart = generateChartFromMono(track, SR, {
        trackId: 'test-adj',
        title: 'Test Adj',
        difficulty,
      });
      const validation = validateChart(chart);
      expect(validation.valid).toBe(true);

      for (let i = 0; i < chart.events.length; i++) {
        const a = chart.events[i];
        if (a.type !== 'single') continue;
        for (let j = i + 1; j < chart.events.length; j++) {
          const b = chart.events[j];
          if (Math.abs(b.time - a.time) >= 0.015) break;
          if (b.type !== 'single') continue;
          expect(Math.abs(a.lanes[0] - b.lanes[0])).toBeGreaterThanOrEqual(2);
        }
      }
    }

    // 2. Directly inject invalid adjacent singles, overlapping holds, pre-3s & out-of-duration events
    const dirty: ChartEvent[] = [
      { id: 1, time: 1.5, lanes: [0], type: 'single', duration: 0, taps: 0 }, // < 3s
      { id: 2, time: 5.0, lanes: [1], type: 'single', duration: 0, taps: 0 }, // adjacent pair
      { id: 3, time: 5.0, lanes: [2], type: 'single', duration: 0, taps: 0 }, // adjacent pair
      { id: 4, time: 7.0, lanes: [0], type: 'hold', duration: 1.5, taps: 0 }, // colliding hold
      { id: 5, time: 7.6, lanes: [3], type: 'hold', duration: 1.0, taps: 0 }, // overlaps hold #4
      { id: 6, time: 9.8, lanes: [2], type: 'hold', duration: 2.0, taps: 0 }, // exceeds duration 10s
      { id: 7, time: 6.0, lanes: [5], type: 'single', duration: 0, taps: 0 }, // invalid lane 5
    ];

    const rawChart: Chart = {
      trackId: 'dirty',
      title: 'Dirty',
      difficulty: 'normal',
      bpm: 120,
      beatOffset: 0,
      duration: 10,
      events: dirty,
      sectionEnergy: [],
      sampleHopSec: 0.1,
    };
    expect(validateChart(rawChart).valid).toBe(false);

    const sanitized = sanitizeChartEvents(dirty, 10, 'normal');
    const cleanChart: Chart = { ...rawChart, events: sanitized };
    expect(validateChart(cleanChart).valid).toBe(true);
    expect(validateChart(cleanChart).errors).toEqual([]);
  });

  it('is strictly deterministic for the same track, id, and difficulty', () => {
    const a = generateChartFromMono(track, SR, {
      trackId: 'det-track-1',
      title: 'Det Track',
      difficulty: 'hard',
    });
    const b = generateChartFromMono(track, SR, {
      trackId: 'det-track-1',
      title: 'Det Track',
      difficulty: 'hard',
    });
    expect(a).toEqual(b);

    const c = generateChartFromMono(track, SR, {
      trackId: 'det-track-2',
      title: 'Det Track',
      difficulty: 'hard',
    });
    expect(a.trackId).not.toBe(c.trackId);
  });

  it('enforces difficulty profiles (Easy has no multi/combo, Hard is denser than Easy)', () => {
    const easy = generateChartFromMono(track, SR, {
      trackId: 'diff-check',
      title: 'Diff Check',
      difficulty: 'easy',
    });
    const hard = generateChartFromMono(track, SR, {
      trackId: 'diff-check',
      title: 'Diff Check',
      difficulty: 'hard',
    });

    expect(easy.events.some((e) => e.type === 'multi')).toBe(false);
    expect(easy.events.some((e) => e.type === 'combo')).toBe(false);
    expect(hard.events.length).toBeGreaterThanOrEqual(easy.events.length);
  });

  it('detects BPM within ±2 BPM and aligns beat phase on a shifted 120 BPM track', () => {
    const shifted = buildSyntheticTrack(20, 120, 0.37);
    const chart = generateChartFromMono(shifted, SR, {
      trackId: 'phase-120',
      title: 'Phase 120',
      difficulty: 'normal',
    });
    expect(chart.bpm).toBeGreaterThanOrEqual(118);
    expect(chart.bpm).toBeLessThanOrEqual(122);
    // Beat phase offset mod 0.5s should sit near 0.37s (±0.07s)
    const period = 60 / chart.bpm;
    const rawDiff = Math.abs(chart.beatOffset - 0.37);
    const wrappedDiff = Math.min(rawDiff, period - rawDiff);
    expect(wrappedDiff).toBeLessThan(0.08);
  });

  it('handles silent and short buffers safely without NaN or throwing', () => {
    const silent = new Float32Array(SR * 8);
    const chartSilent = generateChartFromMono(silent, SR, {
      trackId: 'silent',
      title: 'Silent',
      difficulty: 'normal',
    });
    expect(Number.isFinite(chartSilent.bpm)).toBe(true);
    expect(chartSilent.events).toEqual([]);
    expect(validateChart(chartSilent).valid).toBe(true);

    const tiny = new Float32Array(SR * 4);
    const chartTiny = generateChartFromMono(tiny, SR, {
      trackId: 'tiny',
      title: 'Tiny',
      difficulty: 'easy',
    });
    expect(validateChart(chartTiny).valid).toBe(true);
  });
});
