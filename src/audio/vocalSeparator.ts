import type { AnalysisProgress, VocalSeparationBackend } from '../types/game';
import { extractVocalsDspFallback } from './dspVocalFallback';
import type { VocalWorkerRequest, VocalWorkerResponse } from './vocalOnnxWorker';

const VOCAL_MODEL_URL =
  'https://huggingface.co/aaatmy/uvr-mdx-net-onnx/resolve/main/UVR-MDX-NET-Voc_FT.onnx';
const VOCAL_MODEL_CACHE = 'beatz-ai-models-v1';

export interface VocalStemResult {
  vocalMono: Float32Array;
  sampleRate: number;
  backend: VocalSeparationBackend;
}

const stemCache = new Map<string, VocalStemResult>();
const MAX_CACHED_STEMS = 3;

let sharedWorker: Worker | null = null;
let nextRequestId = 1;

function getOrCreateWorker(): Worker {
  if (!sharedWorker) {
    sharedWorker = new Worker(new URL('./vocalOnnxWorker.ts', import.meta.url), {
      type: 'module',
    });
  }
  return sharedWorker;
}

function resetWorker(): void {
  if (sharedWorker) {
    sharedWorker.terminate();
    sharedWorker = null;
  }
}

function putCachedStem(trackId: string, stem: VocalStemResult): void {
  if (stemCache.has(trackId)) {
    stemCache.delete(trackId);
  } else if (stemCache.size >= MAX_CACHED_STEMS) {
    const oldest = stemCache.keys().next().value;
    if (oldest !== undefined) stemCache.delete(oldest);
  }
  stemCache.set(trackId, stem);
}

export async function isVocalModelCached(): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    const cache = await caches.open(VOCAL_MODEL_CACHE);
    const match = await cache.match(VOCAL_MODEL_URL);
    return Boolean(match);
  } catch {
    return false;
  }
}

function runWorkerSeparation(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  onProgress?: (progress: AnalysisProgress) => void,
  signal?: AbortSignal,
): Promise<VocalStemResult> {
  return new Promise<VocalStemResult>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Анализ отменён', 'AbortError'));
      return;
    }

    let worker: Worker;
    try {
      worker = getOrCreateWorker();
    } catch (err) {
      reject(err);
      return;
    }

    const requestId = nextRequestId++;
    const ortBaseUrl = new URL('./ort/', window.location.href).href;

    const cleanup = () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      cleanup();
      // Terminate worker immediately to free GPU/CPU compute
      resetWorker();
      reject(new DOMException('Анализ отменён', 'AbortError'));
    };

    const onMessage = (event: MessageEvent<VocalWorkerResponse>) => {
      const msg = event.data;
      if (!msg || msg.requestId !== requestId) return;
      if (msg.type === 'progress') {
        onProgress?.({ percent: msg.percent, stage: msg.stage });
      } else if (msg.type === 'done') {
        cleanup();
        resolve({
          vocalMono: msg.vocalMono,
          sampleRate: msg.sampleRate,
          backend: msg.backend,
        });
      } else if (msg.type === 'error') {
        cleanup();
        reject(new Error(msg.message));
      }
    };

    const onError = (err: ErrorEvent) => {
      cleanup();
      resetWorker();
      reject(new Error(err.message || 'Ошибка Web Worker ИИ-вокала'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);

    // Clone buffers so original AudioBuffer remains intact for playback & mix analysis
    const leftCopy = new Float32Array(left);
    const rightCopy = left === right ? leftCopy : new Float32Array(right);

    const payload: VocalWorkerRequest = {
      type: 'separate',
      requestId,
      left: leftCopy,
      right: rightCopy,
      sampleRate,
      ortBaseUrl,
    };

    if (leftCopy === rightCopy) {
      worker.postMessage(payload, [leftCopy.buffer]);
    } else {
      worker.postMessage(payload, [leftCopy.buffer, rightCopy.buffer]);
    }
  });
}

/**
 * Separates the musician's vocals directly in the browser using
 * UVR-MDX-NET-Voc_FT.onnx (WebGPU with single-threaded WASM fallback).
 * Automatically falls back to the offline Mid/Side + HPSS DSP isolator if
 * HuggingFace/ONNX fails, and caches the last 3 stems in memory for instant replay.
 */
export async function separateVocalsInBrowser(
  audioBuffer: AudioBuffer,
  trackId: string,
  onProgress?: (progress: AnalysisProgress) => void,
  signal?: AbortSignal,
): Promise<VocalStemResult> {
  const cached = stemCache.get(trackId);
  if (cached) {
    onProgress?.({ percent: 84, stage: 'Вокальная дорожка взята из кэша...' });
    return cached;
  }

  const left = audioBuffer.getChannelData(0);
  const right =
    audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : left;

  if (typeof Worker !== 'undefined') {
    try {
      const stem = await runWorkerSeparation(
        left,
        right,
        audioBuffer.sampleRate,
        onProgress,
        signal,
      );
      putCachedStem(trackId, stem);
      return stem;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      if (signal?.aborted) {
        throw new DOMException('Анализ отменён', 'AbortError');
      }
      console.warn('[BeatZ Vocal AI] ONNX separation failed, falling back to DSP:', err);
    }
  }

  // Offline / fallback path: Mid/Side + vocal bandpass + HPSS
  onProgress?.({
    percent: 45,
    stage: 'Нет сети/WebGPU — встроенный DSP-фильтр вокала...',
  });
  await new Promise((r) => setTimeout(r, 20));
  if (signal?.aborted) {
    throw new DOMException('Анализ отменён', 'AbortError');
  }

  const vocalMono = extractVocalsDspFallback(left, right, audioBuffer.sampleRate);
  onProgress?.({ percent: 85, stage: 'DSP-фильтр вокала завершён...' });

  const result: VocalStemResult = {
    vocalMono,
    sampleRate: audioBuffer.sampleRate,
    backend: 'dsp-fallback',
  };
  putCachedStem(trackId, result);
  return result;
}
