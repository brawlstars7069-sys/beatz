import type { Difficulty } from '../types/game';

/** 32-bit FNV-1a string hash (deterministic across platforms). */
export function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Deterministic Mulberry32 PRNG returning values in [0, 1). */
export function createPrng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Fast deterministic audio fingerprint based on buffer length and evenly spaced samples.
 */
export function computeAudioFingerprint(mono: Float32Array): string {
  const len = mono.length;
  if (len === 0) return 'empty';
  const sampleCount = 64;
  const step = Math.max(1, Math.floor(len / sampleCount));
  let h = 0x811c9dc5 ^ len;
  for (let i = 0; i < len; i += step) {
    const quantized = Math.round(Math.max(-1, Math.min(1, mono[i])) * 32767);
    h ^= quantized & 0xffff;
    h = Math.imul(h, 0x01000193);
  }
  return `${len}:${(h >>> 0).toString(16)}`;
}

export function createChartSeed(
  trackId: string,
  difficulty: Difficulty,
  fingerprint: string,
): number {
  return fnv1aHash(`${trackId}::${difficulty}::${fingerprint}`);
}
