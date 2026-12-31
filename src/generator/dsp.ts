import { computeMagnitudeSpectrum, createHannWindow, fftInPlace } from '../audio/fft';

export const FFT_SIZE = 2048;
export const HOP_SIZE = 512;
export const MEL_BANDS = 40;
export const TIMBRE_DIMS = 8;
const MEL_MIN_HZ = 35;
const MEL_MAX_HZ = 14000;

/**
 * Exact timestamp (seconds) at the CENTER of STFT frame `frame`.
 * Eliminates the -FFT_SIZE/2 (~23.2 ms @ 44.1 kHz) systematic early shift.
 */
export function frameToTimeSec(frame: number, sampleRate: number): number {
  return (frame * HOP_SIZE + FFT_SIZE * 0.5) / sampleRate;
}

export interface AudioFeatures {
  frameCount: number;
  hopSec: number;
  /** Offset in seconds from frame*hopSec to the STFT window center. */
  frameOffsetSec: number;
  duration: number;
  /** 5 perceptual Mel-SuperFlux band onset envelopes (normalized relative to global scale). */
  subKick: Float32Array;
  bass: Float32Array;
  mid: Float32Array;
  lead: Float32Array;
  air: Float32Array;
  /** Local-mean-subtracted onset novelty envelope for note selection [0..1+]. */
  onsetEnv: Float32Array;
  /** Smoothed beat-salience envelope (kick + bass + mid + lead) for DP beat tracking. */
  beatEnv: Float32Array;
  /** Smooth macro energy curve (2.5s window, normalized [0..1]). */
  macroEnergy: Float32Array;
  /** Fast causal RMS envelope (~180ms window, normalized [0..1.2]) for crisp drop detection. */
  shortRms: Float32Array;
  /** Normalized melodic contour across 200-3500 Hz [0..1]. */
  centroid: Float32Array;
  /** Spectral flatness [0..1] (0 = tonal/sustained, 1 = noise/percussive). */
  flatness: Float32Array;
  /** Short-term tonal sustain energy (bass + mid + lead, normalized [0..1]). */
  sustainEnergy: Float32Array;
  /** Short-term low-band sustain energy (60-350 Hz, normalized [0..1]). */
  bassSustain: Float32Array;
  /** Short-term melodic sustain energy (350-3500 Hz, normalized [0..1]). */
  melodySustain: Float32Array;
  /** Mid+high micro-onset density proxy for snare rolls / build-ups. */
  rollFlux: Float32Array;
  /** Per-frame L2-normalized 8-band Mel timbre vector (length = frameCount * TIMBRE_DIMS). */
  timbreVecs: Float32Array;
}

/**
 * Cosine similarity [0..1] between two frames' 8-band L2-normalized Mel timbre vectors.
 * High similarity (>= 0.88) indicates the same sound/instrument repeating.
 */
export function timbreCosineSimilarity(
  timbreVecs: Float32Array,
  frameA: number,
  frameB: number,
): number {
  const offA = frameA * TIMBRE_DIMS;
  const offB = frameB * TIMBRE_DIMS;
  let dot = 0;
  for (let i = 0; i < TIMBRE_DIMS; i++) {
    dot += timbreVecs[offA + i] * timbreVecs[offB + i];
  }
  return Math.max(0, Math.min(1, dot));
}

interface MelFilter {
  startBin: number;
  weights: Float32Array;
  centerHz: number;
}

function hzToMel(hz: number): number {
  return 2595 * Math.log10(1 + hz / 700);
}

function melToHz(mel: number): number {
  return 700 * (Math.pow(10, mel / 2595) - 1);
}

function buildMelFilterbank(sampleRate: number, binCount: number): MelFilter[] {
  const minMel = hzToMel(MEL_MIN_HZ);
  const maxMel = hzToMel(Math.min(MEL_MAX_HZ, sampleRate * 0.48));
  const pointsHz: number[] = [];
  for (let i = 0; i < MEL_BANDS + 2; i++) {
    const mel = minMel + ((maxMel - minMel) * i) / (MEL_BANDS + 1);
    pointsHz.push(melToHz(mel));
  }

  const hzPerBin = sampleRate / FFT_SIZE;
  const filters: MelFilter[] = [];

  for (let m = 0; m < MEL_BANDS; m++) {
    const leftHz = pointsHz[m];
    const centerHz = pointsHz[m + 1];
    const rightHz = pointsHz[m + 2];

    const startBin = Math.max(1, Math.floor(leftHz / hzPerBin));
    const endBin = Math.min(binCount - 1, Math.ceil(rightHz / hzPerBin));
    const len = Math.max(1, endBin - startBin + 1);
    const weights = new Float32Array(len);
    let sum = 0;

    for (let i = 0; i < len; i++) {
      const binHz = (startBin + i) * hzPerBin;
      let w = 0;
      if (binHz >= leftHz && binHz <= centerHz) {
        w = (binHz - leftHz) / Math.max(1e-6, centerHz - leftHz);
      } else if (binHz > centerHz && binHz <= rightHz) {
        w = (rightHz - binHz) / Math.max(1e-6, rightHz - centerHz);
      }
      weights[i] = w;
      sum += w;
    }

    // Fallback: ensure narrow low-frequency Mel bands always capture at least their nearest FFT bin
    if (sum < 1e-6) {
      const nearest = Math.min(binCount - 1, Math.max(1, Math.round(centerHz / hzPerBin)));
      filters.push({
        startBin: nearest,
        weights: new Float32Array([1]),
        centerHz,
      });
    } else {
      const inv = 1 / sum;
      for (let i = 0; i < len; i++) weights[i] *= inv;
      filters.push({ startBin, weights, centerHz });
    }
  }

  return filters;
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
  const stride = Math.max(1, Math.floor(values.length / 4096));
  const sample: number[] = [];
  for (let i = 0; i < values.length; i += stride) {
    sample.push(values[i]);
  }
  sample.sort((a, b) => a - b);
  const idx = Math.min(sample.length - 1, Math.max(0, Math.floor(sample.length * p)));
  return sample[idx];
}

function arrayMax(arr: Float32Array): number {
  let max = 0;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] > max) max = arr[i];
  }
  return max;
}

function normalizeByPercentile(arr: Float32Array, p = 0.99, cap = 1.6): void {
  let ref = percentile(arr, p);
  if (ref <= 1e-6) {
    // Fallback to true max so sparse tracks (single hit / long quiet intro) are never zeroed out
    ref = arrayMax(arr);
  }
  if (ref <= 1e-6) {
    arr.fill(0);
    return;
  }
  const inv = 1 / ref;
  for (let i = 0; i < arr.length; i++) {
    arr[i] = Math.min(cap, Math.max(0, arr[i] * inv));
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

function subtractLocalMeanHwr(arr: Float32Array, halfWin: number, meanScale = 0.92): Float32Array {
  const localMean = movingAverage(arr, halfWin);
  const out = new Float32Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    const diff = arr[i] - localMean[i] * meanScale;
    out[i] = diff > 0 ? diff : 0;
  }
  return out;
}

/**
 * Extracts calibrated 40-band Mel-SuperFlux onset/beat envelopes and clean musical descriptors.
 */
export function analyzeAudioFeatures(
  mono: Float32Array,
  sampleRate: number,
  onProgress?: (fraction: number) => void,
): AudioFeatures {
  const hopSec = HOP_SIZE / sampleRate;
  const frameOffsetSec = (FFT_SIZE * 0.5) / sampleRate;
  const duration = mono.length / sampleRate;
  const frameCount =
    mono.length >= FFT_SIZE ? Math.floor((mono.length - FFT_SIZE) / HOP_SIZE) + 1 : 1;
  const binCount = FFT_SIZE / 2;
  const magScale = 1 / (FFT_SIZE * 0.25); // Hann window coherent gain normalization

  const win = createHannWindow(FFT_SIZE);
  const filters = buildMelFilterbank(sampleRate, binCount);
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const mag = new Float32Array(binCount);
  const melLog = new Float32Array(MEL_BANDS);
  const prev1 = new Float32Array(MEL_BANDS);
  const prev2 = new Float32Array(MEL_BANDS);
  const melSortScratch: number[] = new Array(MEL_BANDS);

  // Classify Mel bands into 5 perceptual regions
  const bandGroup: Uint8Array = new Uint8Array(MEL_BANDS);
  const counts = [0, 0, 0, 0, 0];
  let centBandLo = MEL_BANDS;
  let centBandHi = 0;

  for (let m = 0; m < MEL_BANDS; m++) {
    const hz = filters[m].centerHz;
    if (hz < 140) bandGroup[m] = 0; // subKick
    else if (hz < 320) bandGroup[m] = 1; // bass
    else if (hz < 2200) bandGroup[m] = 2; // mid
    else if (hz < 6500) bandGroup[m] = 3; // lead
    else bandGroup[m] = 4; // air
    counts[bandGroup[m]]++;

    if (hz >= 200 && hz <= 3500) {
      if (m < centBandLo) centBandLo = m;
      if (m > centBandHi) centBandHi = m;
    }
  }
  if (centBandLo >= centBandHi) {
    centBandLo = 0;
    centBandHi = MEL_BANDS - 1;
  }

  const subKick = new Float32Array(frameCount);
  const bass = new Float32Array(frameCount);
  const mid = new Float32Array(frameCount);
  const lead = new Float32Array(frameCount);
  const air = new Float32Array(frameCount);
  const rawRms = new Float32Array(frameCount);
  const centroid = new Float32Array(frameCount);
  const flatness = new Float32Array(frameCount);
  const sustainRaw = new Float32Array(frameCount);
  const bassSusRaw = new Float32Array(frameCount);
  const melodySusRaw = new Float32Array(frameCount);
  const timbreVecs = new Float32Array(frameCount * TIMBRE_DIMS);

  const hzPerBin = sampleRate / FFT_SIZE;
  const bFlatLo = Math.max(1, Math.round(250 / hzPerBin));
  const bFlatHi = Math.min(binCount - 1, Math.round(5500 / hzPerBin));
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

    // Apply coherent gain scaling for amplitude-invariant Mel energies
    for (let k = 0; k < binCount; k++) {
      mag[k] *= magScale;
    }

    // 40-band triangular Mel energies with calibrated log compression
    for (let m = 0; m < MEL_BANDS; m++) {
      const flt = filters[m];
      let e = 0;
      const w = flt.weights;
      const sb = flt.startBin;
      for (let i = 0; i < w.length; i++) {
        e += mag[sb + i] * w[i];
      }
      const lm = Math.log1p(80 * e);
      melLog[m] = lm;
      melSortScratch[m] = lm;
    }

    // Pool 40 Mel log energies into 8 L2-normalized timbre bins for same-sound detection
    const tOff = f * TIMBRE_DIMS;
    let normSq = 0;
    const binsPerDim = MEL_BANDS / TIMBRE_DIMS;
    for (let d = 0; d < TIMBRE_DIMS; d++) {
      let sum = 0;
      const startM = d * binsPerDim;
      for (let k = 0; k < binsPerDim; k++) {
        sum += melLog[startM + k];
      }
      timbreVecs[tOff + d] = sum;
      normSq += sum * sum;
    }
    if (normSq > 1e-8) {
      const invNorm = 1 / Math.sqrt(normSq);
      for (let d = 0; d < TIMBRE_DIMS; d++) {
        timbreVecs[tOff + d] *= invNorm;
      }
    }

    // Per-band SuperFlux without bass smearing
    let fSub = 0;
    let fBass = 0;
    let fMid = 0;
    let fLead = 0;
    let fAir = 0;
    let sustainSum = 0;
    let sustainCnt = 0;
    let bassSusSum = 0;
    let bassSusCnt = 0;
    let melSusSum = 0;
    let melSusCnt = 0;

    if (f >= 1) {
      for (let m = 0; m < MEL_BANDS; m++) {
        const cur = melLog[m];
        const hz = filters[m].centerHz;
        let ref: number;
        if (hz < 250) {
          // Low bands: clean temporal positive difference (prevents basslines smearing kicks)
          ref = f >= 2 ? Math.max(prev1[m], prev2[m]) : prev1[m];
        } else {
          // Mid/high bands: 3-band local max-filter at t-1 (suppresses vibrato/tremolo)
          const mLo = m > 0 ? m - 1 : 0;
          const mHi = m + 1 < MEL_BANDS ? m + 1 : MEL_BANDS - 1;
          ref = Math.max(prev1[mLo], prev1[m], prev1[mHi]);
        }
        const diff = cur - ref;
        if (diff > 0) {
          const grp = bandGroup[m];
          if (grp === 0) fSub += diff;
          else if (grp === 1) fBass += diff;
          else if (grp === 2) fMid += diff;
          else if (grp === 3) fLead += diff;
          else fAir += diff;
        }
        if (grpIsTonal(bandGroup[m])) {
          sustainSum += cur;
          sustainCnt++;
        }
        if (hz >= 60 && hz <= 350) {
          bassSusSum += cur;
          bassSusCnt++;
        }
        if (hz > 350 && hz <= 3500) {
          melSusSum += cur;
          melSusCnt++;
        }
      }
    } else {
      for (let m = 0; m < MEL_BANDS; m++) {
        const cur = melLog[m];
        const hz = filters[m].centerHz;
        if (grpIsTonal(bandGroup[m])) {
          sustainSum += cur;
          sustainCnt++;
        }
        if (hz >= 60 && hz <= 350) {
          bassSusSum += cur;
          bassSusCnt++;
        }
        if (hz > 350 && hz <= 3500) {
          melSusSum += cur;
          melSusCnt++;
        }
      }
    }

    subKick[f] = fSub / Math.max(1, counts[0]);
    bass[f] = fBass / Math.max(1, counts[1]);
    mid[f] = fMid / Math.max(1, counts[2]);
    lead[f] = fLead / Math.max(1, counts[3]);
    air[f] = fAir / Math.max(1, counts[4]);
    sustainRaw[f] = sustainSum / Math.max(1, sustainCnt);
    bassSusRaw[f] = bassSusSum / Math.max(1, bassSusCnt);
    melodySusRaw[f] = melSusSum / Math.max(1, melSusCnt);

    // Melodic contour across 200-3500 Hz using only Mel bands above frame median
    melSortScratch.sort((a, b) => a - b);
    const frameMedian = melSortScratch[MEL_BANDS >> 1] ?? 0;
    let cNum = 0;
    let cDen = 0;
    for (let m = centBandLo; m <= centBandHi; m++) {
      const above = melLog[m] - frameMedian;
      if (above > 0.02) {
        cNum += (m - centBandLo) * above;
        cDen += above;
      }
    }
    if (cDen > 1e-4) {
      centroid[f] = Math.min(1, Math.max(0, cNum / (cDen * Math.max(1, centBandHi - centBandLo))));
    } else {
      centroid[f] = f > 0 ? centroid[f - 1] : 0.5;
    }

    // Spectral flatness over 250-5500 Hz (0 = tonal/sustained, 1 = noise/percussive)
    let logGeoSum = 0;
    let arithSum = 0;
    let flatCount = 0;
    for (let k = bFlatLo; k <= bFlatHi; k++) {
      const m = mag[k];
      logGeoSum += Math.log(m + 1e-6);
      arithSum += m + 1e-6;
      flatCount++;
    }
    if (flatCount > 0 && arithSum > 1e-5) {
      flatness[f] = Math.min(1, Math.max(0, Math.exp(logGeoSum / flatCount) / (arithSum / flatCount)));
    } else {
      flatness[f] = 1;
    }

    prev2.set(prev1);
    prev1.set(melLog);

    if (onProgress && f % progressStep === 0) {
      onProgress(f / frameCount);
    }
  }

  // Normalize perceptual bands gently using 99th percentile (fallback to max for sparse audio;
  // do NOT amplify sparse noisy air band to equal kicks!)
  const bandRef = (arr: Float32Array) => {
    const p = percentile(arr, 0.99);
    return p > 1e-6 ? p : arrayMax(arr);
  };
  const pSub = bandRef(subKick);
  const pBass = bandRef(bass);
  const pMid = bandRef(mid);
  const pLead = bandRef(lead);
  const pAir = bandRef(air);
  const globalRef = Math.max(pSub, pBass, pMid, pLead, pAir, 1e-5);

  const scaleBand = (arr: Float32Array, pBand: number, selfWeight: number) => {
    const denom = Math.max(1e-5, pBand * selfWeight + globalRef * (1 - selfWeight));
    const inv = 1 / denom;
    for (let i = 0; i < arr.length; i++) {
      arr[i] = Math.min(1.6, Math.max(0, arr[i] * inv));
    }
  };

  scaleBand(subKick, pSub, 0.72);
  scaleBand(bass, pBass, 0.60);
  scaleBand(mid, pMid, 0.72);
  scaleBand(lead, pLead, 0.65);
  scaleBand(air, pAir, 0.35); // keep hi-hat hiss restrained

  // Weighted onset & beat envelopes
  const rawOnset = new Float32Array(frameCount);
  const rawBeat = new Float32Array(frameCount);
  const rawRoll = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    rawBeat[i] = 0.45 * subKick[i] + 0.15 * bass[i] + 0.30 * mid[i] + 0.10 * lead[i];
    rawOnset[i] =
      0.34 * subKick[i] +
      0.14 * bass[i] +
      0.30 * mid[i] +
      0.18 * lead[i] +
      0.04 * air[i];
    rawRoll[i] = 0.40 * mid[i] + 0.35 * lead[i] + 0.25 * air[i];
  }

  // Local-mean subtraction + half-wave rectification eliminates steady loudness & reverb mud
  const meanHalfWin = Math.max(3, Math.round(0.14 / hopSec));
  const onsetEnv = subtractLocalMeanHwr(rawOnset, meanHalfWin, 0.92);
  const beatHwr = subtractLocalMeanHwr(rawBeat, meanHalfWin, 0.92);

  // Mild [0.2, 0.6, 0.2] smoothing on beatEnv for stable DP beat tracking
  const beatEnv = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i++) {
    const a = i > 0 ? beatHwr[i - 1] : beatHwr[i];
    const b = beatHwr[i];
    const c = i + 1 < frameCount ? beatHwr[i + 1] : beatHwr[i];
    beatEnv[i] = 0.2 * a + 0.6 * b + 0.2 * c;
  }

  normalizeByPercentile(onsetEnv, 0.99, 1.8);
  normalizeByPercentile(beatEnv, 0.99, 1.8);

  // Smooth macro energy over ~2.5s window (distinguishes verse vs chorus/drop)
  const macroHalfWin = Math.max(4, Math.round(1.25 / hopSec));
  const macroEnergy = movingAverage(rawRms, macroHalfWin);
  normalizeByPercentile(macroEnergy, 0.92, 1.0);

  // Fast ~180ms RMS envelope for causal drop & breakdown detection
  const shortHalfWin = Math.max(2, Math.round(0.09 / hopSec));
  const shortRms = movingAverage(rawRms, shortHalfWin);
  normalizeByPercentile(shortRms, 0.96, 1.2);

  // Smooth sustain energy over ~90ms
  const sustainHalfWin = Math.max(1, Math.round(0.045 / hopSec));
  const sustainEnergy = movingAverage(sustainRaw, sustainHalfWin);
  normalizeByPercentile(sustainEnergy, 0.97, 1.0);
  const bassSustain = movingAverage(bassSusRaw, sustainHalfWin);
  normalizeByPercentile(bassSustain, 0.97, 1.0);
  const melodySustain = movingAverage(melodySusRaw, sustainHalfWin);
  normalizeByPercentile(melodySustain, 0.97, 1.0);

  // Smooth roll flux over ~180ms for snare rolls / build-ups
  const rollHalfWin = Math.max(2, Math.round(0.09 / hopSec));
  const rollFlux = movingAverage(rawRoll, rollHalfWin);
  normalizeByPercentile(rollFlux, 0.98, 1.2);

  if (onProgress) onProgress(1);

  return {
    frameCount,
    hopSec,
    frameOffsetSec,
    duration,
    subKick,
    bass,
    mid,
    lead,
    air,
    onsetEnv,
    beatEnv,
    macroEnergy,
    shortRms,
    centroid,
    flatness,
    sustainEnergy,
    bassSustain,
    melodySustain,
    rollFlux,
    timbreVecs,
  };
}

function grpIsTonal(group: number): boolean {
  return group === 1 || group === 2 || group === 3;
}
