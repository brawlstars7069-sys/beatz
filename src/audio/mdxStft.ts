import { fftInPlace } from './fft';

/**
 * Official UVR-MDX-NET-Voc_FT.onnx audio/STFT constants
 * (verified against aaatmy/uvr-mdx-net-onnx manifest.json).
 */
export const MDX_SAMPLE_RATE = 44100;
export const MDX_N_FFT = 7680; // 15 * 512
export const MDX_HOP_LENGTH = 1024;
export const MDX_DIM_F = 3072;
export const MDX_DIM_T = 256;
export const MDX_CHUNK_SAMPLES = (MDX_DIM_T - 1) * MDX_HOP_LENGTH; // 261,120 (~5.921s)
export const MDX_PAD = MDX_N_FFT >> 1; // 3,840
export const MDX_PADDED_LEN = MDX_CHUNK_SAMPLES + MDX_PAD * 2; // 268,800

const N1 = 15;
const N2 = 512;

// Precomputed twiddle tables for exact mixed-radix 7680 = 15 * 512 FFT
const TWIDDLE_COS = new Float32Array(N1 * N2);
const TWIDDLE_SIN = new Float32Array(N1 * N2);
for (let n1 = 0; n1 < N1; n1++) {
  for (let k2 = 0; k2 < N2; k2++) {
    const angle = (-2 * Math.PI * n1 * k2) / MDX_N_FFT;
    const idx = n1 * N2 + k2;
    TWIDDLE_COS[idx] = Math.cos(angle);
    TWIDDLE_SIN[idx] = Math.sin(angle);
  }
}

const DFT15_COS = new Float32Array(N1 * N1);
const DFT15_SIN = new Float32Array(N1 * N1);
for (let k1 = 0; k1 < N1; k1++) {
  for (let n1 = 0; n1 < N1; n1++) {
    const angle = (-2 * Math.PI * k1 * n1) / N1;
    const idx = k1 * N1 + n1;
    DFT15_COS[idx] = Math.cos(angle);
    DFT15_SIN[idx] = Math.sin(angle);
  }
}

// Reusable scratch buffers (zero allocations per frame)
const subRe = new Float32Array(N2);
const subIm = new Float32Array(N2);
const stageRe = new Float32Array(MDX_N_FFT);
const stageIm = new Float32Array(MDX_N_FFT);

let cachedPeriodicHann: Float32Array | null = null;
let cachedWinSqSum: Float32Array | null = null;

/**
 * Matches PyTorch `torch.hann_window(7680, periodic=True)`.
 */
export function createPeriodicHannWindow(size = MDX_N_FFT): Float32Array {
  if (size === MDX_N_FFT && cachedPeriodicHann) {
    return cachedPeriodicHann;
  }
  const win = new Float32Array(size);
  const factor = (2 * Math.PI) / size;
  for (let n = 0; n < size; n++) {
    win[n] = 0.5 * (1 - Math.cos(factor * n));
  }
  if (size === MDX_N_FFT) {
    cachedPeriodicHann = win;
  }
  return win;
}

function getWindowSqSum(): Float32Array {
  if (cachedWinSqSum) return cachedWinSqSum;
  const win = createPeriodicHannWindow(MDX_N_FFT);
  const sqSum = new Float32Array(MDX_PADDED_LEN);
  for (let t = 0; t < MDX_DIM_T; t++) {
    const off = t * MDX_HOP_LENGTH;
    for (let n = 0; n < MDX_N_FFT; n++) {
      const w = win[n];
      sqSum[off + n] += w * w;
    }
  }
  cachedWinSqSum = sqSum;
  return sqSum;
}

/**
 * Exact in-place mixed-radix Cooley-Tukey FFT of length 7680 (15 × 512).
 */
export function fft7680(re: Float32Array, im: Float32Array): void {
  // Step 1: 15 independent 512-point radix-2 FFTs + twiddle multiply
  for (let n1 = 0; n1 < N1; n1++) {
    for (let n2 = 0; n2 < N2; n2++) {
      const srcIdx = n1 + N1 * n2;
      subRe[n2] = re[srcIdx];
      subIm[n2] = im[srcIdx];
    }
    fftInPlace(subRe, subIm);

    const rowOff = n1 * N2;
    for (let k2 = 0; k2 < N2; k2++) {
      const tidx = rowOff + k2;
      const wc = TWIDDLE_COS[tidx];
      const ws = TWIDDLE_SIN[tidx];
      const sr = subRe[k2];
      const si = subIm[k2];
      stageRe[tidx] = sr * wc - si * ws;
      stageIm[tidx] = sr * ws + si * wc;
    }
  }

  // Step 2: 512 independent 15-point DFTs across n1 -> k1
  for (let k2 = 0; k2 < N2; k2++) {
    for (let k1 = 0; k1 < N1; k1++) {
      const dOff = k1 * N1;
      let accRe = 0;
      let accIm = 0;
      for (let n1 = 0; n1 < N1; n1++) {
        const sIdx = n1 * N2 + k2;
        const sr = stageRe[sIdx];
        const si = stageIm[sIdx];
        const c = DFT15_COS[dOff + n1];
        const s = DFT15_SIN[dOff + n1];
        accRe += sr * c - si * s;
        accIm += sr * s + si * c;
      }
      const outIdx = k1 * N2 + k2;
      re[outIdx] = accRe;
      im[outIdx] = accIm;
    }
  }
}

/**
 * Exact in-place inverse FFT of length 7680 via conjugation.
 */
export function ifft7680(re: Float32Array, im: Float32Array): void {
  for (let i = 0; i < MDX_N_FFT; i++) {
    im[i] = -im[i];
  }
  fft7680(re, im);
  const invN = 1 / MDX_N_FFT;
  for (let i = 0; i < MDX_N_FFT; i++) {
    re[i] *= invN;
    im[i] = -im[i] * invN;
  }
}

/**
 * High-speed linear resampler with exact pass-through when sample rates match.
 */
export function resampleLinear(
  samples: Float32Array,
  fromRate: number,
  toRate: number,
): Float32Array {
  if (fromRate === toRate || samples.length === 0) {
    return samples;
  }
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(outLen);
  const maxIdx = samples.length - 1;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = samples[Math.min(idx, maxIdx)];
    const b = samples[Math.min(idx + 1, maxIdx)];
    out[i] = a + (b - a) * frac;
  }
  return out;
}

function reflectPadInto(src: Float32Array, dst: Float32Array, pad: number): void {
  const len = src.length;
  dst.fill(0);
  dst.set(src, pad);

  if (len <= 1) {
    const v = src[0] ?? 0;
    for (let i = 0; i < pad; i++) {
      dst[i] = v;
      dst[pad + len + i] = v;
    }
    return;
  }

  // Left reflect (matches PyTorch pad='reflect': x[1], x[2], ... mirrored)
  const period = 2 * (len - 1);
  for (let i = 0; i < pad; i++) {
    let idx = (pad - i) % period;
    if (idx >= len) idx = period - idx;
    dst[i] = src[idx];
  }
  // Right reflect
  for (let i = 0; i < pad; i++) {
    let idx = (len - 2 - i) % period;
    if (idx < 0) idx += period;
    if (idx >= len) idx = period - idx;
    dst[pad + len + i] = src[idx];
  }
}

/**
 * Converts a stereo chunk (`MDX_CHUNK_SAMPLES` per channel) into an NCHW
 * Float32Array tensor of shape `[1, 4, 3072, 256]`:
 *   plane 0 = L_re, plane 1 = L_im, plane 2 = R_re, plane 3 = R_im.
 */
export function stftChunkToMdxTensor(
  left: Float32Array,
  right: Float32Array,
  outTensor?: Float32Array,
): Float32Array {
  const planeSize = MDX_DIM_F * MDX_DIM_T;
  const tensor =
    outTensor && outTensor.length === 4 * planeSize
      ? outTensor
      : new Float32Array(4 * planeSize);

  const win = createPeriodicHannWindow(MDX_N_FFT);
  const padded = new Float32Array(MDX_PADDED_LEN);
  const re = new Float32Array(MDX_N_FFT);
  const im = new Float32Array(MDX_N_FFT);

  const channels: [Float32Array, number][] = [
    [left, 0],
    [right, 2],
  ];

  for (const [sig, basePlane] of channels) {
    // Ensure exact length MDX_CHUNK_SAMPLES
    if (sig.length === MDX_CHUNK_SAMPLES) {
      reflectPadInto(sig, padded, MDX_PAD);
    } else {
      const exact = new Float32Array(MDX_CHUNK_SAMPLES);
      exact.set(sig.subarray(0, Math.min(sig.length, MDX_CHUNK_SAMPLES)));
      reflectPadInto(exact, padded, MDX_PAD);
    }

    const reOff = basePlane * planeSize;
    const imOff = (basePlane + 1) * planeSize;

    for (let t = 0; t < MDX_DIM_T; t++) {
      const off = t * MDX_HOP_LENGTH;
      for (let n = 0; n < MDX_N_FFT; n++) {
        re[n] = padded[off + n] * win[n];
        im[n] = 0;
      }
      fft7680(re, im);

      for (let f = 0; f < MDX_DIM_F; f++) {
        const idx = f * MDX_DIM_T + t;
        tensor[reOff + idx] = re[f];
        tensor[imOff + idx] = im[f];
      }
    }
  }

  return tensor;
}

/**
 * Reconstructs stereo audio (`MDX_CHUNK_SAMPLES` per channel) from an MDX-Net
 * output tensor `[1, 4, 3072, 256]` using Hermitian-symmetric zero-padded iSTFT.
 */
export function istftMdxTensorToChunk(
  tensor: Float32Array,
): { left: Float32Array; right: Float32Array } {
  const planeSize = MDX_DIM_F * MDX_DIM_T;
  const win = createPeriodicHannWindow(MDX_N_FFT);
  const winSqSum = getWindowSqSum();
  const re = new Float32Array(MDX_N_FFT);
  const im = new Float32Array(MDX_N_FFT);
  const halfN = MDX_N_FFT >> 1; // 3840

  const reconstructChannel = (basePlane: number): Float32Array => {
    const paddedOut = new Float32Array(MDX_PADDED_LEN);
    const reOff = basePlane * planeSize;
    const imOff = (basePlane + 1) * planeSize;

    for (let t = 0; t < MDX_DIM_T; t++) {
      re.fill(0);
      im.fill(0);

      for (let f = 0; f < MDX_DIM_F; f++) {
        const idx = f * MDX_DIM_T + t;
        const rv = tensor[reOff + idx];
        const iv = tensor[imOff + idx];
        re[f] = rv;
        im[f] = iv;
        if (f > 0 && f < halfN) {
          re[MDX_N_FFT - f] = rv;
          im[MDX_N_FFT - f] = -iv;
        }
      }
      im[0] = 0;
      im[halfN] = 0;

      ifft7680(re, im);

      const off = t * MDX_HOP_LENGTH;
      for (let n = 0; n < MDX_N_FFT; n++) {
        paddedOut[off + n] += re[n] * win[n];
      }
    }

    const out = new Float32Array(MDX_CHUNK_SAMPLES);
    for (let i = 0; i < MDX_CHUNK_SAMPLES; i++) {
      const pIdx = i + MDX_PAD;
      const norm = winSqSum[pIdx];
      out[i] = norm > 1e-8 ? paddedOut[pIdx] / norm : 0;
    }
    return out;
  };

  return {
    left: reconstructChannel(0),
    right: reconstructChannel(2),
  };
}
