import { computeMagnitudeSpectrum, createHannWindow, fftInPlace } from '../audio/fft';

export const FFT_SIZE = 2048;
export const HOP_SIZE = 512;

export interface AudioFeatures {
  frameCount: number;
  hopSec: number;
  duration: number;
  /** 5 perceptual SuperFlux onset novelty envelopes (normalized [0..1]). */
  subKick: Float32Array;
  bass: Float32Array;
  mid: Float32Array;
  lead: Float32Array;
  air: Float32Array;
  /** Combined weighted onset novelty envelope (normalized [0..1]). */
  onsetEnv: Float32Array;
  /** Kick + Mid emphasis for beat phase locking. */
  kickMidEnv: Float32Array;
  /** Smooth macro energy curve (2.5s window, normalized [0..1]). */
  macroEnergy: Float32Array;
  /** Normalized spectral centroid across 300-5500 Hz [0..1] (melody contour). */
  centroid: Float32Array;
  /** Spectral flatness [0..1] (0 = tonal/sustained, 1 = noise/percussive). */
  flatness: Float32Array;
  /** Short-term tonal sustain energy (bass + mid + lead, normalized [0..1]). */
  sustainEnergy: Float32Array;
  /** High-band micro-onset density proxy for snare rolls / build-ups. */
  rollFlux: Float32Array;
}

export function downmixToMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0);
  const length = channels[0].length;
  const mono = new Float32Array(length);
  const inv = 1 / channels.length;

  for (let c = 0; c < channels.length; c++) {
    const ch = channels[c];
    const limit = Math.min(length, ch.length);
    for (let i = 0; i < limit; i++) {
      mono[i] += ch[i] * inv;
    }
  }

  // RMS normalization toward target 0.18 so quiet and loud tracks behave consistently
  let sumSq = 0;
  for (let i = 0; i < length; i++) {
    sumSq += mono[i] * mono[i];
  }
  const rms = Math.sqrt(sumSq / Math.max(1, length));
  if (rms > 1e-5) {
    const gain = Math.min(6.0, 0.18 / rms);
    for (let i = 0; i < length; i++) {
      mono[i] *= gain;
    }
  }

  return mono;
}

function percentile(values: Float32Array, p: number): number {
  if (values.length === 0) return 0;
  // Subsample large arrays for speed while remaining deterministic
  const stride = Math.max(1, Math.floor(values.length / 4096));
  const sample: number[] = [];
  for (let i = 0; i < values.length; i += stride) {
    sample.push(values[i]);
  }
  sample.sort((a, b) => a - b);
  const idx = Math.min(sample.length - 1, Math.max(0, Math.floor(sample.length * p)));
  return sample[idx];
}

function normalizeByPercentile(arr: Float32Array, p = 0.99): void {
  const ref = percentile(arr, p);
  if (ref <= 1e-6) {
    arr.fill(0);
    return;
  }
  const inv = 1 / ref;
  for (let i = 0; i < arr.length; i++) {
    arr[i] = Math.min(1.5, Math.max(0, arr[i] * inv));
  }
}

function movingAverage(arr: Float32Array, halfWin: number): Float32Array {
  const n = arr.length;
  const out = new Float32Array(n);
  if (n === 0) return out;
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    prefix[i + 1] = prefix[i] + arr[i];
  }
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - halfWin);
    const hi = Math.min(n - 1, i + halfWin);
    out[i] = (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
  }
  return out;
}

/**
 * Extracts 5-band log-compressed SuperFlux onset envelopes and musical descriptors.
 */
export function analyzeAudioFeatures(
  mono: Float32Array,
  sampleRate: number,
  onProgress?: (fraction: number) => void,
): AudioFeatures {
  const hopSec = HOP_SIZE / sampleRate;
  const duration = mono.length / sampleRate;
  const frameCount = mono.length >= FFT_SIZE
    ? Math.floor((mono.length - FFT_SIZE) / HOP_SIZE) + 1
    : 1;
  const binCount = FFT_SIZE / 2;
  const hzPerBin = sampleRate / FFT_SIZE;

  const win = createHannWindow(FFT_SIZE);
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const mag = new Float32Array(binCount);
  const logMag = new Float32Array(binCount);

  // SuperFlux ring buffer storing previous 2 frames for max-filtering across [k-1, k, k+1]
  const prev1 = new Float32Array(binCount);
  const prev2 = new Float32Array(binCount);

  const subKick = new Float32Array(frameCount);
  const bass = new Float32Array(frameCount);
  const mid = new Float32Array(frameCount);
  const lead = new Float32Array(frameCount);
  const air = new Float32Array(frameCount);
  const rawRms = new Float32Array(frameCount);
  const centroid = new Float32Array(frameCount);
  const flatness = new Float32Array(frameCount);
  const sustainRaw = new Float32Array(frameCount);

  const binForHz = (hz: number) =>
    Math.min(binCount - 1, Math.max(1, Math.round(hz / hzPerBin)));

  const bSubLo = binForHz(20);
  const bSubHi = binForHz(120);
  const bBassHi = binForHz(350);
  const bMidHi = binForHz(1800);
  const bLeadHi = binForHz(5500);
  const bAirHi = binForHz(16000);
  const bCentLo = binForHz(250);
  const bCentHi = binForHz(5500);
  const progressStep = Math.max(1, Math.floor(frameCount / 20));

  for (let f = 0; f < frameCount; f++) {
    const start = f * HOP_SIZE;
    let sumSq = 0;
    for (let i = 0; i < FFT_SIZE; i++) {
      const s = start + i < mono.length ? mono[start + i] : 0;
      sumSq += s * s;
      re[i] = s * win[i];
      im[i] = 0;
    }
    rawRms[f] = Math.sqrt(sumSq / FFT_SIZE);

    fftInPlace(re, im);
    computeMagnitudeSpectrum(re, im, mag);

    // Log magnitude compression (perceptual loudness)
    for (let k = 0; k < binCount; k++) {
      logMag[k] = Math.log1p(10 * mag[k]);
    }

    // SuperFlux per perceptual band (compare against local max in frame f-2)
    let fSub = 0;
    let fBass = 0;
    let fMid = 0;
    let fLead = 0;
    let fAir = 0;
    let sustainSum = 0;

    let centNum = 0;
    let centDen = 0;
    let logGeoSum = 0;
    let arithSum = 0;
    let flatCount = 0;

    const hasPrev = f >= 2;
    for (let k = bSubLo; k <= bAirHi; k++) {
      const cur = logMag[k];
      if (hasPrev) {
        const kLo = k > 0 ? k - 1 : 0;
        const kHi = k + 1 < binCount ? k + 1 : binCount - 1;
        const refMax = Math.max(prev2[kLo], prev2[k], prev2[kHi]);
        const diff = cur - refMax;
        if (diff > 0) {
          if (k <= bSubHi) fSub += diff;
          else if (k <= bBassHi) fBass += diff;
          else if (k <= bMidHi) fMid += diff;
          else if (k <= bLeadHi) fLead += diff;
          else fAir += diff;
        }
      }

      if (k >= bSubHi && k <= bLeadHi) {
        sustainSum += cur;
      }

      if (k >= bCentLo && k <= bCentHi) {
        const m = mag[k];
        centNum += k * m;
        centDen += m;
        logGeoSum += Math.log(m + 1e-6);
        arithSum += m + 1e-6;
        flatCount++;
      }
    }

    subKick[f] = fSub / Math.max(1, bSubHi - bSubLo + 1);
    bass[f] = fBass / Math.max(1, bBassHi - bSubHi);
    mid[f] = fMid / Math.max(1, bMidHi - bBassHi);
    lead[f] = fLead / Math.max(1, bLeadHi - bMidHi);
    air[f] = fAir / Math.max(1, bAirHi - bLeadHi);
    sustainRaw[f] = sustainSum / Math.max(1, bLeadHi - bSubHi + 1);

    if (centDen > 1e-5) {
      const rawBin = centNum / centDen;
      centroid[f] = Math.min(1, Math.max(0, (rawBin - bCentLo) / Math.max(1, bCentHi - bCentLo)));
    } else {
      centroid[f] = f > 0 ? centroid[f - 1] : 0.5;
    }

    if (flatCount > 0 && arithSum > 1e-5) {
      const geoMean = Math.exp(logGeoSum / flatCount);
      const arithMean = arithSum / flatCount;
      flatness[f] = Math.min(1, Math.max(0, geoMean / arithMean));
    } else {
      flatness[f] = 1;
    }

    prev2.set(prev1);
    prev1.set(logMag);

    if (onProgress && f % progressStep === 0) {
      onProgress(f / frameCount);
    }
  }

  // Normalize all SuperFlux bands independently so melody/vocal attacks aren't buried by bass
  normalizeByPercentile(subKick, 0.985);
  normalizeByPercentile(bass, 0.985);
  normalizeByPercentile(mid, 0.985);
  normalizeByPercentile(lead, 0.985);
  normalizeByPercentile(air, 0.985);

  const onsetEnv = new Float32Array(frameCount);
  const kickMidEnv = new Float32Array(frameCount);
  const rollRaw = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    onsetEnv[i] =
      0.30 * subKick[i] +
      0.16 * bass[i] +
      0.26 * mid[i] +
      0.18 * lead[i] +
      0.10 * air[i];
    kickMidEnv[i] = 0.58 * subKick[i] + 0.14 * bass[i] + 0.28 * mid[i];
    rollRaw[i] = 0.45 * mid[i] + 0.55 * air[i];
  }
  normalizeByPercentile(onsetEnv, 0.99);
  normalizeByPercentile(kickMidEnv, 0.99);

  // Smooth macro energy over ~2.5s window to distinguish verse vs chorus/drop
  const macroHalfWin = Math.max(4, Math.round(1.25 / hopSec));
  const macroRaw = movingAverage(rawRms, macroHalfWin);
  normalizeByPercentile(macroRaw, 0.95);
  for (let i = 0; i < frameCount; i++) {
    macroRaw[i] = Math.min(1, macroRaw[i]);
  }

  // Smooth sustain energy over ~90ms
  const sustainHalfWin = Math.max(1, Math.round(0.045 / hopSec));
  const sustainEnergy = movingAverage(sustainRaw, sustainHalfWin);
  normalizeByPercentile(sustainEnergy, 0.97);

  // Smooth roll flux over ~180ms to spot snare rolls and rapid build-ups
  const rollHalfWin = Math.max(2, Math.round(0.09 / hopSec));
  const rollFlux = movingAverage(rollRaw, rollHalfWin);
  normalizeByPercentile(rollFlux, 0.98);

  if (onProgress) onProgress(1);

  return {
    frameCount,
    hopSec,
    duration,
    subKick,
    bass,
    mid,
    lead,
    air,
    onsetEnv,
    kickMidEnv,
    macroEnergy: macroRaw,
    centroid,
    flatness,
    sustainEnergy,
    rollFlux,
  };
}
