/**
 * Fast iterative Radix-2 Cooley-Tukey FFT and windowing helpers.
 * Pure TypeScript with zero DOM dependencies (works in Web Worker and Node).
 */

export function createHannWindow(size: number): Float32Array {
  const win = new Float32Array(size);
  if (size <= 1) {
    win.fill(1);
    return win;
  }
  const factor = (2 * Math.PI) / (size - 1);
  for (let i = 0; i < size; i++) {
    win[i] = 0.5 * (1 - Math.cos(factor * i));
  }
  return win;
}

/**
 * In-place iterative Radix-2 FFT.
 * `re.length` must be a power of 2.
 */
export function fftInPlace(re: Float32Array, im: Float32Array): void {
  const n = re.length;

  // Bit-reversal permutation
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  // Butterfly stages
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wCos = Math.cos(angle);
    const wSin = Math.sin(angle);

    for (let i = 0; i < n; i += len) {
      let curCos = 1;
      let curSin = 0;
      for (let k = 0; k < half; k++) {
        const evenIdx = i + k;
        const oddIdx = evenIdx + half;

        const or = re[oddIdx];
        const oi = im[oddIdx];
        const tr = or * curCos - oi * curSin;
        const ti = or * curSin + oi * curCos;

        re[oddIdx] = re[evenIdx] - tr;
        im[oddIdx] = im[evenIdx] - ti;
        re[evenIdx] += tr;
        im[evenIdx] += ti;

        const nextCos = curCos * wCos - curSin * wSin;
        curSin = curCos * wSin + curSin * wCos;
        curCos = nextCos;
      }
    }
  }
}

export function computeMagnitudeSpectrum(
  re: Float32Array,
  im: Float32Array,
  outMag: Float32Array,
): void {
  const bins = outMag.length;
  for (let i = 0; i < bins; i++) {
    const r = re[i];
    const imv = im[i];
    outMag[i] = Math.sqrt(r * r + imv * imv);
  }
}
