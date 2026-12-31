import type { AnalysisProgress, AudioSourceInfo, Chart, Difficulty } from '../types/game';
import { generateChartFromMono } from './chartGenerator';
import type { ChartWorkerRequest, ChartWorkerResponse } from './chartWorker';
import { downmixToMono } from './dsp';

/**
 * Extracts mono samples from an AudioBuffer and runs the Multi-Band Chart Engine
 * inside a Web Worker with automatic main-thread fallback if Worker is unavailable.
 */
export async function generateChartAsync(
  audioBuffer: AudioBuffer,
  info: AudioSourceInfo,
  difficulty: Difficulty,
  onProgress?: (progress: AnalysisProgress) => void,
): Promise<Chart> {
  onProgress?.({ percent: 3, stage: 'Сведение аудио в моно и нормализация...' });

  const channels: Float32Array[] = [];
  for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
    channels.push(audioBuffer.getChannelData(c));
  }
  const mono = downmixToMono(channels);

  if (typeof Worker !== 'undefined') {
    try {
      return await runInWorker(
        {
          mono,
          sampleRate: audioBuffer.sampleRate,
          trackId: info.trackId,
          title: info.title,
          difficulty,
        },
        onProgress,
      );
    } catch {
      // Fallback to main thread if Worker fails to initialize on strict environments
    }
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
        reject(new Error(msg.message));
      }
    };

    worker.onerror = (err) => {
      worker.terminate();
      reject(new Error(err.message || 'Worker error'));
    };

    worker.postMessage(payload, [payload.mono.buffer]);
  });
}
