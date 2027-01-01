import type {
  AnalysisProgress,
  AudioSourceInfo,
  Chart,
  ChartMode,
  Difficulty,
  VocalSeparationBackend,
} from '../types/game';
import { generateChartFromMono } from './chartGenerator';
import type { ChartWorkerRequest, ChartWorkerResponse } from './chartWorker';
import { downmixToMono } from './dsp';
import { generateVocalChartFromStems, NoVocalsError } from './vocalChartGenerator';

export interface VocalChartOptions {
  mode: ChartMode;
  vocalMono?: Float32Array;
  vocalSampleRate?: number;
  vocalBackend?: VocalSeparationBackend;
}

/**
 * Extracts mono samples from an AudioBuffer and runs the Chart Engine
 * (full mix or isolated vocal mode) inside a Web Worker with main-thread fallback.
 */
export async function generateChartAsync(
  audioBuffer: AudioBuffer,
  info: AudioSourceInfo,
  difficulty: Difficulty,
  onProgress?: (progress: AnalysisProgress) => void,
  vocalOptions?: VocalChartOptions,
): Promise<Chart> {
  const mode = vocalOptions?.mode ?? 'full';
  onProgress?.({
    percent: mode === 'vocal' ? 84 : 3,
    stage: mode === 'vocal' ? 'Подготовка вокального анализа...' : 'Сведение аудио в моно и нормализация...',
  });

  const channels: Float32Array[] = [];
  for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
    channels.push(audioBuffer.getChannelData(c));
  }
  const mono = downmixToMono(channels);

  // Clone vocal stem if passed so caller's in-memory LRU cache stays intact
  const vocalClone =
    mode === 'vocal' && vocalOptions?.vocalMono
      ? new Float32Array(vocalOptions.vocalMono)
      : undefined;

  if (typeof Worker !== 'undefined') {
    try {
      return await runInWorker(
        {
          mono,
          sampleRate: audioBuffer.sampleRate,
          trackId: info.trackId,
          title: info.title,
          difficulty,
          mode,
          vocalMono: vocalClone,
          vocalSampleRate: vocalOptions?.vocalSampleRate,
          vocalBackend: vocalOptions?.vocalBackend,
        },
        onProgress,
      );
    } catch (err) {
      // Preserve real domain errors (like NoVocalsError) instead of re-running on main thread
      if (err instanceof NoVocalsError) {
        throw err;
      }
      // Fallback to main thread only if Worker initialization itself failed
    }
  }

  if (mode === 'vocal' && vocalOptions?.vocalMono) {
    return generateVocalChartFromStems(
      mono,
      audioBuffer.sampleRate,
      vocalOptions.vocalMono,
      vocalOptions.vocalSampleRate ?? audioBuffer.sampleRate,
      {
        trackId: info.trackId,
        title: info.title,
        difficulty,
        vocalBackend: vocalOptions.vocalBackend,
      },
      onProgress,
    );
  }

  return generateChartFromMono(
    mono,
    audioBuffer.sampleRate,
    { trackId: info.trackId, title: info.title, difficulty },
    onProgress,
  );
}

function runInWorker(
  payload: ChartWorkerRequest,
  onProgress?: (progress: AnalysisProgress) => void,
): Promise<Chart> {
  return new Promise<Chart>((resolve, reject) => {
    const worker = new Worker(new URL('./chartWorker.ts', import.meta.url), {
      type: 'module',
    });

    worker.onmessage = (event: MessageEvent<ChartWorkerResponse>) => {
      const msg = event.data;
      if (msg.type === 'progress') {
        onProgress?.(msg.progress);
      } else if (msg.type === 'done') {
        worker.terminate();
        resolve(msg.chart);
      } else if (msg.type === 'error') {
        worker.terminate();
        if (msg.errorCode === 'no-vocals') {
          reject(new NoVocalsError(msg.message));
        } else {
          reject(new Error(msg.message));
        }
      }
    };

    worker.onerror = (err) => {
      worker.terminate();
      reject(new Error(err.message || 'Worker error'));
    };

    const transfers: Transferable[] = [payload.mono.buffer];
    if (payload.vocalMono) {
      transfers.push(payload.vocalMono.buffer);
    }
    worker.postMessage(payload, transfers);
  });
}
