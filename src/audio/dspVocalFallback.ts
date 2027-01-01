import { createHannWindow, fftInPlace } from './fft';

const FFT_SIZE = 2048;
const HOP_SIZE = 512;
const HALF_BINS = (FFT_SIZE >> 1) + 1; // 1025
const HPSS_HALF_T = 4; // 9-frame horizontal median for harmonic lines
const HPSS_HALF_F = 4; // 9-bin vertical median for percussive bursts

function medianOfSmall(buf: Float32Array, len: number): number {
  // Insertion sort on tiny (<=9) scratch buffer
  for (let i = 1; i < len; i++) {
    const v = buf[i];
    let j = i - 1;
    while (j >= 0 && buf[j] > v) {
      buf[j + 1] = buf[j];
      j--;
    }
    buf[j + 1] = v;
  }
  return buf[len >> 1];
}

function vocalBandGain(hz: number): number {
  if (hz < 85) return 0;
  if (hz < 130) {
    const t = (hz - 85) / 45;
    return t * t;
  }
  if (hz <= 4200) return 1.0;
  if (hz <= 7200) {
    const t = (hz - 4200) / 3000;
    return 1.0 - 0.85 * t;
  }
  return 0.12;
}

/**
 * Pure TypeScript offline fallback vocal isolator used when ONNX Runtime /
 * HuggingFace is unreachable. Combines:
 *   1. Stereo Mid/Side center soft-mask (suppresses wide-panned guitars/synths)
 *   2. Vocal formant bandpass weighting (120 Hz – 6000 Hz)
 *   3. Lightweight HPSS harmonic median mask (suppresses center kick/snare/hi-hat)
 */
export function extractVocalsDspFallback(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
): Float32Array {
  const len = Math.min(left.length, right.length);
  if (len === 0) return new Float32Array(0);

  const isStereo = left !== right;
  const win = createHannWindow(FFT_SIZE);
  const frameCount = Math.max(1, Math.floor((len - FFT_SIZE) / HOP_SIZE) + 1);

  // Precompute vocal bandpass curve
  const bandGain = new Float32Array(HALF_BINS);
  for (let b = 0; b < HALF_BINS; b++) {
    bandGain[b] = vocalBandGain((b * sampleRate) / FFT_SIZE);
  }

  // Only keep bins inside vocal range for HPSS (saves memory & CPU)
  const minVocalBin = Math.max(1, Math.floor((90 * FFT_SIZE) / sampleRate));
  const maxVocalBin = Math.min(HALF_BINS - 1, Math.ceil((7500 * FFT_SIZE) / sampleRate));
  const bandBins = maxVocalBin - minVocalBin + 1;

  const midMag = new Float32Array(frameCount * bandBins);
  const sideMag = isStereo ? new Float32Array(frameCount * bandBins) : null;

  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const reS = new Float32Array(FFT_SIZE);
  const imS = new Float32Array(FFT_SIZE);

  // Pass 1: compute magnitude spectrograms for Mid (and Side if stereo)
  for (let t = 0; t < frameCount; t++) {
    const start = t * HOP_SIZE;
    for (let i = 0; i < FFT_SIZE; i++) {
      const idx = start + i;
      const l = idx < len ? left[idx] : 0;
      const r = idx < len ? right[idx] : 0;
      const w = win[i];
      re[i] = 0.5 * (l + r) * w;
      im[i] = 0;
      if (isStereo) {
        reS[i] = 0.5 * (l - r) * w;
        imS[i] = 0;
      }
    }
    fftInPlace(re, im);
    if (isStereo) fftInPlace(reS, imS);

    const rowOff = t * bandBins;
    for (let b = 0; b < bandBins; b++) {
      const k = minVocalBin + b;
      midMag[rowOff + b] = Math.hypot(re[k], im[k]);
      if (sideMag) {
        sideMag[rowOff + b] = Math.hypot(reS[k], imS[k]);
      }
    }
  }

  // Pass 2: mask & overlap-add iSTFT directly into mono output
  const out = new Float32Array(len);
  const winSq = new Float32Array(len);
  const scratch = new Float32Array(16);

  for (let t = 0; t < frameCount; t++) {
    const start = t * HOP_SIZE;
    for (let i = 0; i < FFT_SIZE; i++) {
      const idx = start + i;
      const l = idx < len ? left[idx] : 0;
      const r = idx < len ? right[idx] : 0;
      re[i] = 0.5 * (l + r) * win[i];
      im[i] = 0;
    }
    fftInPlace(re, im);

    // Zero out bins below/above vocal band
    re[0] = 0;
    im[0] = 0;
    for (let k = 1; k < minVocalBin; k++) {
      re[k] = 0;
      im[k] = 0;
      re[FFT_SIZE - k] = 0;
      im[FFT_SIZE - k] = 0;
    }
    for (let k = maxVocalBin + 1; k < FFT_SIZE >> 1; k++) {
      re[k] = 0;
      im[k] = 0;
      re[FFT_SIZE - k] = 0;
      im[FFT_SIZE - k] = 0;
    }
    re[FFT_SIZE >> 1] = 0;
    im[FFT_SIZE >> 1] = 0;

    const rowOff = t * bandBins;
    for (let b = 0; b < bandBins; b++) {
      const k = minVocalBin + b;
      const mVal = midMag[rowOff + b];

      // 1) Stereo Mid/Side center soft-mask
      let centerMask = 1.0;
      if (sideMag) {
        const sVal = sideMag[rowOff + b];
        const ratio = sVal / (mVal + 1e-6);
        // Strongly suppress side-panned guitars/synths while keeping center voice intact
        const raw = Math.max(0, Math.min(1, 1 - 1.15 * ratio));
        centerMask = raw * Math.sqrt(raw);
      }

      // 2) HPSS harmonic soft-mask
      let hCount = 0;
      const t0 = Math.max(0, t - HPSS_HALF_T);
      const t1 = Math.min(frameCount - 1, t + HPSS_HALF_T);
      for (let tt = t0; tt <= t1; tt++) {
        scratch[hCount++] = midMag[tt * bandBins + b];
      }
      const harm = medianOfSmall(scratch, hCount);

      let pCount = 0;
      const b0 = Math.max(0, b - HPSS_HALF_F);
      const b1 = Math.min(bandBins - 1, b + HPSS_HALF_F);
      for (let bb = b0; bb <= b1; bb++) {
        scratch[pCount++] = midMag[rowOff + bb];
      }
      const perc = medianOfSmall(scratch, pCount);

      const h2 = harm * harm;
      const p2 = perc * perc;
      const hpssMask = h2 / (h2 + p2 * 1.1 + 1e-12);

      const gain = bandGain[k] * centerMask * hpssMask;
      re[k] *= gain;
      im[k] *= gain;
      re[FFT_SIZE - k] = re[k];
      im[FFT_SIZE - k] = -im[k];
    }

    // Inverse FFT via conjugation
    for (let i = 0; i < FFT_SIZE; i++) im[i] = -im[i];
    fftInPlace(re, im);
    const invN = 1 / FFT_SIZE;

    for (let i = 0; i < FFT_SIZE; i++) {
      const idx = start + i;
      if (idx >= len) break;
      const w = win[i];
      out[idx] += re[i] * invN * w;
      winSq[idx] += w * w;
    }
  }

  for (let i = 0; i < len; i++) {
    out[i] = winSq[i] > 1e-6 ? out[i] / winSq[i] : out[i];
  }
  return out;
}
