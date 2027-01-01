import * as ort from 'onnxruntime-web/webgpu';
import {
  istftMdxTensorToChunk,
  MDX_CHUNK_SAMPLES,
  MDX_DIM_F,
  MDX_DIM_T,
  MDX_SAMPLE_RATE,
  resampleLinear,
  stftChunkToMdxTensor,
} from './mdxStft';

export const VOCAL_MODEL_URL =
  'https://huggingface.co/aaatmy/uvr-mdx-net-onnx/resolve/main/UVR-MDX-NET-Voc_FT.onnx';
export const VOCAL_MODEL_CACHE = 'beatz-ai-models-v1';
const MODEL_APPROX_BYTES = 66762490; // 63.7 MB
const CHUNK_MARGIN = 16384; // ~0.37s overlap each side for seamless crossfades

export interface VocalWorkerRequest {
  type: 'separate';
  requestId: number;
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  ortBaseUrl: string;
}

export type VocalWorkerResponse =
  | { type: 'progress'; requestId: number; percent: number; stage: string }
  | {
      type: 'done';
      requestId: number;
      vocalMono: Float32Array;
      sampleRate: number;
      backend: 'webgpu' | 'wasm';
    }
  | { type: 'error'; requestId: number; message: string };

let cachedSession: ort.InferenceSession | null = null;
let cachedBackend: 'webgpu' | 'wasm' | null = null;

function postProgress(requestId: number, percent: number, stage: string): void {
  const msg: VocalWorkerResponse = { type: 'progress', requestId, percent, stage };
  self.postMessage(msg);
}

async function fetchModelBytes(requestId: number): Promise<Uint8Array> {
  // 1. Try persistent Cache API first
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(VOCAL_MODEL_CACHE);
      const cached = await cache.match(VOCAL_MODEL_URL);
      if (cached) {
        postProgress(requestId, 30, 'ИИ-модель вокала загружена из кэша...');
        const buf = await cached.arrayBuffer();
        if (buf.byteLength > 10_000_000) {
          return new Uint8Array(buf);
        }
      }
    } catch {
      // Cache API unavailable (private mode / restricted origin); continue to network
    }
  }

  // 2. Stream download with live MB progress (4% -> 34%)
  postProgress(requestId, 4, 'Загрузка ИИ-модели вокала (63.7 МБ, один раз)...');
  const res = await fetch(VOCAL_MODEL_URL, { mode: 'cors' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} при скачивании ИИ-модели вокала`);
  }

  const totalBytes = Number(res.headers.get('content-length')) || MODEL_APPROX_BYTES;
  let bytes: Uint8Array;

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    let lastReport = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        const now = performance.now();
        if (now - lastReport > 120 || received >= totalBytes) {
          lastReport = now;
          const frac = Math.min(1, received / totalBytes);
          const gotMb = (received / (1024 * 1024)).toFixed(1);
          const totMb = (totalBytes / (1024 * 1024)).toFixed(1);
          postProgress(
            requestId,
            4 + frac * 30,
            `Загрузка ИИ-модели: ${gotMb} / ${totMb} МБ (1 раз)...`,
          );
        }
      }
    }

    bytes = new Uint8Array(received);
    let offset = 0;
    for (const c of chunks) {
      bytes.set(c, offset);
      offset += c.byteLength;
    }
  } else {
    const buf = await res.arrayBuffer();
    bytes = new Uint8Array(buf);
  }

  // 3. Persist to Cache API (best effort)
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(VOCAL_MODEL_CACHE);
      await cache.put(
        VOCAL_MODEL_URL,
        new Response(bytes.slice().buffer, {
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
      );
    } catch {
      // Ignore quota errors in private browsing
    }
  }

  return bytes;
}

async function ensureSession(
  requestId: number,
  ortBaseUrl: string,
): Promise<{ session: ort.InferenceSession; backend: 'webgpu' | 'wasm' }> {
  if (cachedSession && cachedBackend) {
    return { session: cachedSession, backend: cachedBackend };
  }

  const g = globalThis as unknown as {
    crossOriginIsolated?: boolean;
    navigator?: {
      hardwareConcurrency?: number;
      gpu?: { requestAdapter?: () => Promise<unknown> };
    };
  };

  // CRITICAL: GitHub Pages does not send COOP/COEP headers, so NEVER enable
  // multi-threaded WASM when !crossOriginIsolated (SharedArrayBuffer throws).
  ort.env.wasm.wasmPaths = ortBaseUrl;
  ort.env.wasm.proxy = false;
  ort.env.wasm.numThreads = g.crossOriginIsolated
    ? Math.min(4, Math.max(1, g.navigator?.hardwareConcurrency || 2))
    : 1;

  const modelBytes = await fetchModelBytes(requestId);

  // Prefer WebGPU when supported and adapter is actually available
  let hasWebGpu = false;
  try {
    if (g.navigator?.gpu && typeof g.navigator.gpu.requestAdapter === 'function') {
      const adapter = await g.navigator.gpu.requestAdapter();
      hasWebGpu = Boolean(adapter);
    }
  } catch {
    hasWebGpu = false;
  }

  if (hasWebGpu) {
    try {
      postProgress(requestId, 36, 'Инициализация нейросети (WebGPU)...');
      const session = await ort.InferenceSession.create(modelBytes, {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'all',
      });
      cachedSession = session;
      cachedBackend = 'webgpu';
      return { session, backend: 'webgpu' };
    } catch {
      // Gracefully fall back to single-threaded WASM CPU execution
    }
  }

  postProgress(requestId, 36, 'Инициализация нейросети (WASM CPU)...');
  const session = await ort.InferenceSession.create(modelBytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  cachedSession = session;
  cachedBackend = 'wasm';
  return { session, backend: 'wasm' };
}

async function runVocalSeparation(req: VocalWorkerRequest): Promise<void> {
  const { requestId, ortBaseUrl } = req;
  const { session, backend } = await ensureSession(requestId, ortBaseUrl);
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  const backendLabel = backend === 'webgpu' ? 'WebGPU' : 'WASM';

  // Resample stereo input to 44.1 kHz (required by UVR-MDX-NET-Voc_FT.onnx)
  postProgress(requestId, 38, `Подготовка аудио (${backendLabel})...`);
  const left44 = resampleLinear(req.left, req.sampleRate, MDX_SAMPLE_RATE);
  const right44 =
    req.left === req.right
      ? left44
      : resampleLinear(req.right, req.sampleRate, MDX_SAMPLE_RATE);
  const origLen = Math.min(left44.length, right44.length);

  if (origLen === 0) {
    const empty = new Float32Array(0);
    const done: VocalWorkerResponse = {
      type: 'done',
      requestId,
      vocalMono: empty,
      sampleRate: MDX_SAMPLE_RATE,
      backend,
    };
    (self as unknown as DedicatedWorkerGlobalScope).postMessage(done, [empty.buffer]);
    return;
  }

  const step = MDX_CHUNK_SAMPLES - 2 * CHUNK_MARGIN;
  const paddedLen = origLen + 2 * CHUNK_MARGIN;
  const totalChunks = Math.max(1, Math.ceil((paddedLen - MDX_CHUNK_SAMPLES) / step) + 1);

  const vocalOut = new Float32Array(origLen);
  const weightSum = new Float32Array(origLen);

  // Smooth linear fade weights inside each chunk's margin regions
  const chunkLeft = new Float32Array(MDX_CHUNK_SAMPLES);
  const chunkRight = new Float32Array(MDX_CHUNK_SAMPLES);
  const tensorBuf = new Float32Array(4 * MDX_DIM_F * MDX_DIM_T);

  for (let c = 0; c < totalChunks; c++) {
    const chunkStart = c * step - CHUNK_MARGIN;
    let peak = 0;

    for (let i = 0; i < MDX_CHUNK_SAMPLES; i++) {
      const srcIdx = chunkStart + i;
      if (srcIdx >= 0 && srcIdx < origLen) {
        const l = left44[srcIdx];
        const r = right44[srcIdx];
        chunkLeft[i] = l;
        chunkRight[i] = r;
        const abs = Math.max(Math.abs(l), Math.abs(r));
        if (abs > peak) peak = abs;
      } else {
        chunkLeft[i] = 0;
        chunkRight[i] = 0;
      }
    }

    const pct = 40 + ((c / totalChunks) * 44);
    postProgress(
      requestId,
      pct,
      `ИИ выделяет голос (${backendLabel}): чанк ${c + 1}/${totalChunks}...`,
    );

    if (peak >= 1e-4) {
      stftChunkToMdxTensor(chunkLeft, chunkRight, tensorBuf);

      const inputTensor = new ort.Tensor('float32', tensorBuf, [1, 4, MDX_DIM_F, MDX_DIM_T]);
      let outTensor: ort.Tensor | undefined;
      let outData: Float32Array;
      try {
        const feeds: Record<string, ort.Tensor> = { [inputName]: inputTensor };
        const results = await session.run(feeds);
        outTensor = results[outputName];
        // Copy out before disposing GPU/WASM tensor buffer
        outData = (outTensor.data as Float32Array).slice();
      } finally {
        inputTensor.dispose?.();
        outTensor?.dispose?.();
      }

      const stems = istftMdxTensorToChunk(outData);

      for (let i = 0; i < MDX_CHUNK_SAMPLES; i++) {
        const dstIdx = chunkStart + i;
        if (dstIdx < 0 || dstIdx >= origLen) continue;

        let w = 1;
        if (c > 0 && i < CHUNK_MARGIN * 2) {
          w = Math.min(w, i / (CHUNK_MARGIN * 2));
        }
        if (c < totalChunks - 1 && i >= MDX_CHUNK_SAMPLES - CHUNK_MARGIN * 2) {
          const rem = MDX_CHUNK_SAMPLES - 1 - i;
          w = Math.min(w, rem / (CHUNK_MARGIN * 2));
        }
        vocalOut[dstIdx] += 0.5 * (stems.left[i] + stems.right[i]) * w;
        weightSum[dstIdx] += w;
      }
    }
  }

  for (let i = 0; i < origLen; i++) {
    if (weightSum[i] > 1e-6) {
      vocalOut[i] /= weightSum[i];
    }
  }

  postProgress(requestId, 86, `Голос выделен (${backendLabel})! Анализ нот...`);
  const done: VocalWorkerResponse = {
    type: 'done',
    requestId,
    vocalMono: vocalOut,
    sampleRate: MDX_SAMPLE_RATE,
    backend,
  };
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(done, [vocalOut.buffer]);
}

self.onmessage = (event: MessageEvent<VocalWorkerRequest>) => {
  const msg = event.data;
  if (!msg || msg.type !== 'separate') return;

  void runVocalSeparation(msg).catch((err: unknown) => {
    const resp: VocalWorkerResponse = {
      type: 'error',
      requestId: msg.requestId,
      message: err instanceof Error ? err.message : 'Ошибка ИИ-выделения вокала',
    };
    self.postMessage(resp);
  });
};
