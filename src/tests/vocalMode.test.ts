import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractVocalsDspFallback } from '../audio/dspVocalFallback';
import {
  fft7680,
  ifft7680,
  istftMdxTensorToChunk,
  MDX_CHUNK_SAMPLES,
  MDX_DIM_F,
  MDX_DIM_T,
  MDX_N_FFT,
  MDX_SAMPLE_RATE,
  resampleLinear,
  stftChunkToMdxTensor,
} from '../audio/mdxStft';
import { generateVocalChartFromStems, NoVocalsError } from '../generator/vocalChartGenerator';
import { getDefaultSettings, loadSettings, saveSettings } from '../storage/settingsStore';
import type { Difficulty } from '../types/game';

function synthSine(freq: number, sr: number, len: number, amp = 0.5): Float32Array {
  const out = new Float32Array(len);
  const w = (2 * Math.PI * freq) / sr;
  for (let i = 0; i < len; i++) {
    out[i] = Math.sin(w * i) * amp;
  }
  return out;
}

function rms(buf: Float32Array, start = 0, end = buf.length): number {
  let sum = 0;
  const n = Math.max(1, end - start);
  for (let i = start; i < end; i++) {
    sum += buf[i] * buf[i];
  }
  return Math.sqrt(sum / n);
}

describe('mdxStft exact mixed-radix 7680 FFT & STFT round-trip', () => {
  it('round-trips fft7680 -> ifft7680 with max error < 1e-4', () => {
    const re = new Float32Array(MDX_N_FFT);
    const im = new Float32Array(MDX_N_FFT);
    const orig = new Float32Array(MDX_N_FFT);
    for (let i = 0; i < MDX_N_FFT; i++) {
      const v =
        0.4 * Math.sin((2 * Math.PI * 17 * i) / MDX_N_FFT) +
        0.3 * Math.cos((2 * Math.PI * 311 * i) / MDX_N_FFT) +
        0.15 * Math.sin((2 * Math.PI * 1029 * i) / MDX_N_FFT);
      re[i] = v;
      orig[i] = v;
    }

    fft7680(re, im);
    // Verify a known frequency bin (k = 17) matches energy expectation
    const bin17Mag = Math.hypot(re[17], im[17]);
    expect(bin17Mag).toBeGreaterThan(MDX_N_FFT * 0.19);

    ifft7680(re, im);
    let maxErr = 0;
    for (let i = 0; i < MDX_N_FFT; i++) {
      const err = Math.abs(re[i] - orig[i]);
      if (err > maxErr) maxErr = err;
    }
    expect(maxErr).toBeLessThan(1e-4);
  });

  it('matches direct DFT at selected bins for fft7680', () => {
    const re = new Float32Array(MDX_N_FFT);
    const im = new Float32Array(MDX_N_FFT);
    const orig = new Float32Array(MDX_N_FFT);
    for (let i = 0; i < MDX_N_FFT; i++) {
      const v = Math.sin(i * 0.037) * 0.5 + Math.cos(i * 0.213) * 0.3;
      re[i] = v;
      orig[i] = v;
    }
    fft7680(re, im);

    for (const k of [0, 1, 15, 511, 512, 1234, 3071]) {
      let dRe = 0;
      let dIm = 0;
      const factor = (-2 * Math.PI * k) / MDX_N_FFT;
      for (let n = 0; n < MDX_N_FFT; n++) {
        const ang = factor * n;
        dRe += orig[n] * Math.cos(ang);
        dIm += orig[n] * Math.sin(ang);
      }
      expect(Math.abs(re[k] - dRe)).toBeLessThan(1e-2);
      expect(Math.abs(im[k] - dIm)).toBeLessThan(1e-2);
    }
  });

  it('round-trips stftChunkToMdxTensor -> istftMdxTensorToChunk cleanly for vocal-band audio', () => {
    // Low-to-mid vocal-band stereo mix (all energy well below dim_f=3072 -> ~17.6 kHz)
    const left = new Float32Array(MDX_CHUNK_SAMPLES);
    const right = new Float32Array(MDX_CHUNK_SAMPLES);
    for (let i = 0; i < MDX_CHUNK_SAMPLES; i++) {
      const t = i / MDX_SAMPLE_RATE;
      left[i] = 0.35 * Math.sin(2 * Math.PI * 440 * t) + 0.2 * Math.sin(2 * Math.PI * 1100 * t);
      right[i] = 0.30 * Math.sin(2 * Math.PI * 660 * t) + 0.15 * Math.sin(2 * Math.PI * 1800 * t);
    }

    const tensor = stftChunkToMdxTensor(left, right);
    expect(tensor.length).toBe(4 * MDX_DIM_F * MDX_DIM_T);

    const out = istftMdxTensorToChunk(tensor);
    expect(out.left.length).toBe(MDX_CHUNK_SAMPLES);
    expect(out.right.length).toBe(MDX_CHUNK_SAMPLES);

    let maxErrL = 0;
    let maxErrR = 0;
    // Check interior away from reflect-pad edges
    for (let i = 2000; i < MDX_CHUNK_SAMPLES - 2000; i++) {
      const el = Math.abs(out.left[i] - left[i]);
      const er = Math.abs(out.right[i] - right[i]);
      if (el > maxErrL) maxErrL = el;
      if (er > maxErrR) maxErrR = er;
    }
    expect(maxErrL).toBeLessThan(1e-3);
    expect(maxErrR).toBeLessThan(1e-3);
  });

  it('resamples linearly and passes through matching rates', () => {
    const src = synthSine(440, 44100, 4410);
    expect(resampleLinear(src, 44100, 44100)).toBe(src);
    const res = resampleLinear(src, 48000, 44100);
    expect(Math.abs(res.length - Math.round((4410 * 44100) / 48000))).toBeLessThanOrEqual(1);
  });
});

describe('extractVocalsDspFallback', () => {
  it('preserves center harmonic vocals while attenuating wide-panned instruments', () => {
    const sr = 22050;
    const len = sr * 2;
    const left = new Float32Array(len);
    const right = new Float32Array(len);

    // First half: pure wide-panned guitar/synth (opposite polarity L = -R at 800 Hz)
    for (let i = 0; i < sr; i++) {
      const s = 0.5 * Math.sin((2 * Math.PI * 800 * i) / sr);
      left[i] = s;
      right[i] = -s;
    }
    // Second half: center harmonic vocal tone (identical L = R at 520 Hz + 1040 Hz)
    for (let i = sr; i < len; i++) {
      const s =
        0.35 * Math.sin((2 * Math.PI * 520 * i) / sr) +
        0.2 * Math.sin((2 * Math.PI * 1040 * i) / sr);
      left[i] = s;
      right[i] = s;
    }

    const out = extractVocalsDspFallback(left, right, sr);
    const sideRms = rms(out, 2048, sr - 2048);
    const centerRms = rms(out, sr + 2048, len - 2048);

    expect(centerRms).toBeGreaterThan(0.15);
    expect(sideRms).toBeLessThan(centerRms * 0.15);
  });
});

describe('generateVocalChartFromStems', () => {
  function buildMixAndVocalStems(sr = 22050, durationSec = 24) {
    const len = sr * durationSec;
    const mix = new Float32Array(len);
    const vocal = new Float32Array(len);

    // Steady 120 BPM kick pulse across entire mix (every 0.5s)
    for (let beat = 0; beat < durationSec * 2; beat++) {
      const start = Math.floor(beat * 0.5 * sr);
      for (let i = 0; i < Math.floor(0.15 * sr) && start + i < len; i++) {
        const t = i / sr;
        mix[start + i] += 0.45 * Math.exp(-t * 25) * Math.sin(2 * Math.PI * 75 * t);
      }
    }

    // Vocal stem strictly SILENT during 0..11s (instrumental intro + verse)
    // Crisp syllables during 11..18s (every 0.5s with varying pitch)
    const freqs = [330, 392, 440, 523, 587, 494, 440, 392, 523, 659, 587, 440, 349, 392];
    for (let s = 0; s < freqs.length; s++) {
      const t0 = 11.0 + s * 0.5;
      const start = Math.floor(t0 * sr);
      const dur = Math.floor(0.24 * sr);
      const f0 = freqs[s];
      for (let i = 0; i < dur && start + i < len; i++) {
        const t = i / sr;
        const env = Math.sin((Math.PI * i) / dur);
        const v =
          env *
          (0.42 * Math.sin(2 * Math.PI * f0 * t) +
            0.25 * Math.sin(2 * Math.PI * f0 * 2 * t) +
            0.12 * Math.sin(2 * Math.PI * f0 * 3 * t));
        vocal[start + i] += v;
        mix[start + i] += v;
      }
    }

    // Long sustained sung vowel 19.0s .. 21.2s (should produce HOLD tile!)
    const hStart = Math.floor(19.0 * sr);
    const hLen = Math.floor(2.2 * sr);
    for (let i = 0; i < hLen && hStart + i < len; i++) {
      const t = i / sr;
      const attack = Math.min(1, i / (0.04 * sr));
      const release = Math.min(1, (hLen - i) / (0.08 * sr));
      const v =
        attack *
        release *
        (0.45 * Math.sin(2 * Math.PI * 523 * t) + 0.25 * Math.sin(2 * Math.PI * 1046 * t));
      vocal[hStart + i] += v;
      mix[hStart + i] += v;
    }

    return { mix, vocal, sr };
  }

  it('throws NoVocalsError for pure instrumental tracks', () => {
    const sr = 22050;
    const len = sr * 12;
    const mix = synthSine(100, sr, len, 0.4);
    const silentVocal = new Float32Array(len);

    expect(() =>
      generateVocalChartFromStems(mix, sr, silentVocal, sr, {
        trackId: 'inst-only',
        title: 'Instrumental',
        difficulty: 'normal',
      }),
    ).toThrow(NoVocalsError);
  });

  it('places ZERO tiles in instrumental sections, generates HOLD for sustained vowels, and obeys invariants across all 4 modes', () => {
    const { mix, vocal, sr } = buildMixAndVocalStems();
    const diffs: Difficulty[] = ['easy', 'normal', 'hard', 'beatz'];

    for (const diff of diffs) {
      const chart = generateVocalChartFromStems(
        mix,
        sr,
        vocal,
        sr,
        { trackId: 'vocal-test', title: 'Vocal Test', difficulty: diff, vocalBackend: 'webgpu' },
      );

      expect(chart.chartMode).toBe('vocal');
      expect(chart.vocalBackend).toBe('webgpu');
      expect(chart.events.length).toBeGreaterThanOrEqual(5);

      // Zero tiles during pure instrumental window (3.0s .. 10.6s)!
      const instEvents = chart.events.filter((e) => e.time >= 3.0 && e.time < 10.6);
      expect(instEvents.length, `${diff}: must have 0 tiles in instrumental break`).toBe(0);

      // Sustained note around 19.0s -> hold tile
      const holdNear19 = chart.events.find(
        (e) => e.type === 'hold' && e.time >= 18.7 && e.time <= 19.6,
      );
      expect(holdNear19, `${diff}: sustained vowel at 19s must produce hold tile`).toBeDefined();

      // Core chart invariants
      for (let i = 0; i < chart.events.length; i++) {
        const ev = chart.events[i];
        expect(ev.time).toBeGreaterThanOrEqual(3.0);
        expect(ev.time).toBeLessThanOrEqual(chart.duration);
        for (const l of ev.lanes) {
          expect(l).toBeGreaterThanOrEqual(0);
          expect(l).toBeLessThanOrEqual(3);
        }
        if (i > 0) {
          expect(ev.time).toBeGreaterThanOrEqual(chart.events[i - 1].time);
        }
      }
    }

    // Determinism check
    const c1 = generateVocalChartFromStems(mix, sr, vocal, sr, {
      trackId: 'det',
      title: 'Det',
      difficulty: 'hard',
    });
    const c2 = generateVocalChartFromStems(mix, sr, vocal, sr, {
      trackId: 'det',
      title: 'Det',
      difficulty: 'hard',
    });
    expect(c1.events).toEqual(c2.events);
  });
});

describe('settingsStore chartMode persistence', () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('persists vocal chartMode and migrates legacy settings to full', () => {
    const s = getDefaultSettings();
    expect(s.chartMode).toBe('full');
    s.chartMode = 'vocal';
    saveSettings(s);
    expect(loadSettings().chartMode).toBe('vocal');

    store.set('beatz_settings_v1', JSON.stringify({ volume: 0.6 }));
    expect(loadSettings().chartMode).toBe('full');
  });
});
