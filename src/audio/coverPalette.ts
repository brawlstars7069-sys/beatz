import type { RgbColor, TrackColorTheme } from '../types/game';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) * 0.5;
  const d = max - min;
  if (d < 1e-6) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h * 360, s, l];
}

function hslToRgb(h: number, s: number, l: number): RgbColor {
  const hh = (((h % 360) + 360) % 360) / 360;
  const ss = clamp(s, 0, 1);
  const ll = clamp(l, 0, 1);
  if (ss < 1e-6) {
    const v = Math.round(ll * 255);
    return [v, v, v];
  }
  const q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss;
  const p = 2 * ll - q;
  const hue2rgb = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [
    Math.round(hue2rgb(hh + 1 / 3) * 255),
    Math.round(hue2rgb(hh) * 255),
    Math.round(hue2rgb(hh - 1 / 3) * 255),
  ];
}

function hueDist(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/**
 * Extracts a moody, game-readable TrackColorTheme from raw RGBA pixel data
 * using a 24-bucket perceptual HSL dominant-hue quantizer.
 * Guarantees ultra-dark `bgTint` luminance so 4-lane highway tiles always pop.
 */
export function extractCoverThemeFromPixels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): TrackColorTheme {
  const BUCKETS = 24;
  const bucketW = new Float64Array(BUCKETS);
  const bucketSin = new Float64Array(BUCKETS);
  const bucketCos = new Float64Array(BUCKETS);
  const bucketSat = new Float64Array(BUCKETS);
  const bucketLum = new Float64Array(BUCKETS);

  let darkR = 0;
  let darkG = 0;
  let darkB = 0;
  let darkCount = 0;
  let totalVibrantW = 0;

  const pixelCount = Math.min(width * height, Math.floor(pixels.length / 4));
  const stride = pixelCount > 4096 ? Math.floor(pixelCount / 4096) : 1;

  for (let p = 0; p < pixelCount; p += stride) {
    const off = p * 4;
    const a = pixels[off + 3];
    if (a < 128) continue;
    const r = pixels[off];
    const g = pixels[off + 1];
    const b = pixels[off + 2];
    const [h, s, l] = rgbToHsl(r, g, b);

    if (l < 0.45) {
      darkR += r;
      darkG += g;
      darkB += b;
      darkCount++;
    }

    if (l >= 0.08 && l <= 0.92 && s >= 0.14) {
      const w = Math.pow(s, 1.35) * Math.max(0.05, 1 - Math.abs(l - 0.52) * 1.35);
      const bIdx = Math.min(BUCKETS - 1, Math.floor((h / 360) * BUCKETS));
      const rad = (h * Math.PI) / 180;
      bucketW[bIdx] += w;
      bucketSin[bIdx] += Math.sin(rad) * w;
      bucketCos[bIdx] += Math.cos(rad) * w;
      bucketSat[bIdx] += s * w;
      bucketLum[bIdx] += l * w;
      totalVibrantW += w;
    }
  }

  // Fallback cool silver-teal palette for pure grayscale / monochrome covers
  if (totalVibrantW < 0.5) {
    const primary: RgbColor = [76, 168, 192];
    const secondary: RgbColor = [132, 146, 172];
    return {
      primary,
      secondary,
      warmShadow: [24, 22, 28],
      bgTint: [6, 11, 16],
      eqLow: hslToRgb(193, 0.54, 0.24),
      eqMid: hslToRgb(193, 0.62, 0.52),
      eqHigh: hslToRgb(193, 0.68, 0.72),
      railAccent: hslToRgb(193, 0.68, 0.62),
      dropAccent: hslToRgb(215, 0.60, 0.62),
    };
  }

  // Pick dominant hue bucket
  let bestIdx = 0;
  for (let i = 1; i < BUCKETS; i++) {
    if (bucketW[i] > bucketW[bestIdx]) bestIdx = i;
  }

  const hueOfBucket = (idx: number): number => {
    const ang = (Math.atan2(bucketSin[idx], bucketCos[idx]) * 180) / Math.PI;
    return ((ang % 360) + 360) % 360;
  };

  const primHue = hueOfBucket(bestIdx);
  const primRawS = bucketSat[bestIdx] / Math.max(1e-6, bucketW[bestIdx]);
  const primRawL = bucketLum[bestIdx] / Math.max(1e-6, bucketW[bestIdx]);

  // Pick strongest secondary bucket at least 45 deg away in hue
  let secIdx = -1;
  let secWeight = 0;
  for (let i = 0; i < BUCKETS; i++) {
    if (bucketW[i] <= 0) continue;
    const h = hueOfBucket(i);
    if (hueDist(h, primHue) >= 45 && bucketW[i] > secWeight) {
      secWeight = bucketW[i];
      secIdx = i;
    }
  }

  const secHue = secIdx >= 0 ? hueOfBucket(secIdx) : (primHue + 42) % 360;
  const secRawS =
    secIdx >= 0 ? bucketSat[secIdx] / Math.max(1e-6, bucketW[secIdx]) : primRawS * 0.9;
  const secRawL =
    secIdx >= 0 ? bucketLum[secIdx] / Math.max(1e-6, bucketW[secIdx]) : primRawL;

  const shadowHue =
    darkCount > 8
      ? rgbToHsl(darkR / darkCount, darkG / darkCount, darkB / darkCount)[0]
      : secHue;

  const primary = hslToRgb(
    primHue,
    clamp(primRawS, 0.46, 0.85),
    clamp(primRawL, 0.46, 0.64),
  );
  const secondary = hslToRgb(
    secHue,
    clamp(secRawS, 0.42, 0.82),
    clamp(secRawL, 0.40, 0.58),
  );

  // Strictly dark atmospheric sky & warm shadow so foreground tiles stay razor sharp
  const warmShadow = hslToRgb(shadowHue, clamp(secRawS * 0.65, 0.32, 0.55), 0.11);
  const bgTint = hslToRgb(primHue, clamp(primRawS * 0.55, 0.28, 0.48), 0.055);

  const eqLow = hslToRgb(primHue, clamp(primRawS, 0.48, 0.80), 0.24);
  const eqMid = hslToRgb(primHue, clamp(primRawS, 0.55, 0.86), 0.52);
  const eqHigh = hslToRgb((primHue * 0.75 + secHue * 0.25) % 360, clamp(primRawS, 0.58, 0.90), 0.72);

  const railAccent = hslToRgb(primHue, clamp(primRawS, 0.62, 0.92), 0.62);
  const dropAccent = hslToRgb(secHue, clamp(secRawS, 0.62, 0.94), 0.62);

  return {
    primary,
    secondary,
    warmShadow,
    bgTint,
    eqLow,
    eqMid,
    eqHigh,
    railAccent,
    dropAccent,
  };
}

function readSynchsafe32(bytes: Uint8Array, off: number): number {
  return (
    ((bytes[off] & 0x7f) << 21) |
    ((bytes[off + 1] & 0x7f) << 14) |
    ((bytes[off + 2] & 0x7f) << 7) |
    (bytes[off + 3] & 0x7f)
  );
}

function readUint32BE(bytes: Uint8Array, off: number): number {
  return (
    ((bytes[off] << 24) |
      (bytes[off + 1] << 16) |
      (bytes[off + 2] << 8) |
      bytes[off + 3]) >>>
    0
  );
}

function readAscii(bytes: Uint8Array, off: number, len: number): string {
  let out = '';
  for (let i = 0; i < len && off + i < bytes.length; i++) {
    out += String.fromCharCode(bytes[off + i]);
  }
  return out;
}

/**
 * Extracts embedded cover artwork from local MP3 (ID3v2.3/2.4 `APIC`) or MP4/M4A (`covr` atom).
 * Zero external dependencies. Returns `null` if no valid artwork is found.
 */
export function extractEmbeddedCoverFromBuffer(buffer: ArrayBuffer): Blob | null {
  const bytes = new Uint8Array(buffer);
  const scanLimit = Math.min(bytes.length, 2 * 1024 * 1024);
  if (scanLimit < 16) return null;

  // --- 1. MP3 ID3v2.3 / ID3v2.4 APIC frame ---
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const majorVer = bytes[3];
    if (majorVer === 3 || majorVer === 4) {
      const flags = bytes[5];
      const tagSize = Math.min(readSynchsafe32(bytes, 6), scanLimit - 10);
      let pos = 10;
      // Skip extended header if present
      if ((flags & 0x40) !== 0 && pos + 4 <= 10 + tagSize) {
        const extSize =
          majorVer === 4 ? readSynchsafe32(bytes, pos) : readUint32BE(bytes, pos) + 4;
        pos += Math.max(4, extSize);
      }
      const tagEnd = 10 + tagSize;

      while (pos + 10 <= tagEnd) {
        const frameId = readAscii(bytes, pos, 4);
        if (bytes[pos] === 0) break; // padding
        const frameSize =
          majorVer === 4 ? readSynchsafe32(bytes, pos + 4) : readUint32BE(bytes, pos + 4);
        if (frameSize <= 0 || pos + 10 + frameSize > tagEnd) break;

        if (frameId === 'APIC') {
          const fStart = pos + 10;
          const fEnd = fStart + frameSize;
          let cur = fStart;
          const encoding = bytes[cur++]; // 0=ISO-8859-1, 1=UTF-16, 2=UTF-16BE, 3=UTF-8

          // MIME null-terminated ASCII string
          const mimeStart = cur;
          while (cur < fEnd && bytes[cur] !== 0) cur++;
          const mime = readAscii(bytes, mimeStart, cur - mimeStart).toLowerCase() || 'image/jpeg';
          cur++; // skip null terminator

          if (cur >= fEnd) break;
          cur++; // skip picture type byte

          // Skip description null-terminated string (UTF-16 uses 0x00 0x00)
          if (encoding === 1 || encoding === 2) {
            while (cur + 1 < fEnd && !(bytes[cur] === 0 && bytes[cur + 1] === 0)) {
              cur += 2;
            }
            cur += 2;
          } else {
            while (cur < fEnd && bytes[cur] !== 0) cur++;
            cur++;
          }

          if (cur < fEnd) {
            const imgSlice = bytes.slice(cur, fEnd);
            if (imgSlice.length >= 32) {
              const safeMime = mime.startsWith('image/') ? mime : 'image/jpeg';
              return new Blob([imgSlice], { type: safeMime });
            }
          }
        }
        pos += 10 + frameSize;
      }
    }
  }

  // --- 2. MP4 / M4A `covr` atom ---
  for (let i = 0; i + 24 < scanLimit; i++) {
    if (
      bytes[i] === 0x63 && // 'c'
      bytes[i + 1] === 0x6f && // 'o'
      bytes[i + 2] === 0x76 && // 'v'
      bytes[i + 3] === 0x72 // 'r'
    ) {
      // Look for child 'data' atom right after 'covr'
      for (let j = i + 4; j + 16 < Math.min(scanLimit, i + 64); j++) {
        if (
          bytes[j] === 0x64 && // 'd'
          bytes[j + 1] === 0x61 && // 'a'
          bytes[j + 2] === 0x74 && // 't'
          bytes[j + 3] === 0x61 // 'a'
        ) {
          const dataAtomSize = j >= 4 ? readUint32BE(bytes, j - 4) : 0;
          const payloadStart = j + 4 + 8; // skip 'data' + 4-byte type + 4-byte locale
          const payloadEnd =
            dataAtomSize > 16 ? Math.min(bytes.length, j - 4 + dataAtomSize) : Math.min(bytes.length, payloadStart + 512 * 1024);
          if (payloadStart + 8 < payloadEnd) {
            const isJpeg = bytes[payloadStart] === 0xff && bytes[payloadStart + 1] === 0xd8;
            const isPng =
              bytes[payloadStart] === 0x89 &&
              bytes[payloadStart + 1] === 0x50 &&
              bytes[payloadStart + 2] === 0x4e &&
              bytes[payloadStart + 3] === 0x47;
            if (isJpeg || isPng) {
              const imgSlice = bytes.slice(payloadStart, payloadEnd);
              return new Blob([imgSlice], { type: isPng ? 'image/png' : 'image/jpeg' });
            }
          }
        }
      }
    }
  }

  return null;
}

/**
 * Decodes an image Blob in the browser, downscales to 48x48, extracts a
 * TrackColorTheme, and embeds a tiny JPEG data-URL preview (no dangling blob URLs).
 */
export async function extractCoverThemeFromBlob(blob: Blob): Promise<TrackColorTheme | null> {
  if (typeof document === 'undefined') return null;

  const size = 48;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  try {
    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(blob);
      ctx.drawImage(bitmap, 0, 0, size, size);
      bitmap.close?.();
    } else {
      const objectUrl = URL.createObjectURL(blob);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Image decode failed'));
          el.src = objectUrl;
        });
        ctx.drawImage(img, 0, 0, size, size);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    }

    const imgData = ctx.getImageData(0, 0, size, size);
    const theme = extractCoverThemeFromPixels(imgData.data, size, size);
    try {
      theme.previewUrl = canvas.toDataURL('image/jpeg', 0.8);
    } catch {
      // Preview URL optional
    }
    return theme;
  } catch {
    return null;
  }
}

/**
 * Fetches a track thumbnail (via proxy if configured to avoid CORS) and extracts
 * its color-grading theme. Never throws — returns `null` on any failure/timeout.
 */
export async function fetchCoverThemeFromUrl(
  thumbUrl: string,
  proxyBase: string,
): Promise<TrackColorTheme | null> {
  const cleanThumb = thumbUrl.trim();
  if (!cleanThumb) return null;

  const cleanProxy = proxyBase.trim().replace(/\/+$/, '');
  const fetchUrl = cleanProxy
    ? `${cleanProxy}/api/thumb?url=${encodeURIComponent(cleanThumb)}`
    : cleanThumb;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);

  try {
    const res = await fetch(fetchUrl, { method: 'GET', signal: controller.signal });
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct && !ct.startsWith('image/')) return null;
    const blob = await res.blob();
    if (blob.size < 32) return null;
    return await extractCoverThemeFromBlob(blob);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
