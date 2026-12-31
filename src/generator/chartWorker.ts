import type { AnalysisProgress, Chart, Difficulty } from '../types/game';
import { generateChartFromMono } from './chartGenerator';

export interface ChartWorkerRequest {
  mono: Float32Array;
  sampleRate: number;
  trackId: string;
  title: string;
  difficulty: Difficulty;
}

export type ChartWorkerResponse =
  | { type: 'progress'; progress: AnalysisProgress }
  | { type: 'done'; chart: Chart }
  | { type: 'error'; message: string };

self.onmessage = (event: MessageEvent<ChartWorkerRequest>) => {
  try {
    const { mono, sampleRate, trackId, title, difficulty } = event.data;
    const chart = generateChartFromMono(
      mono,
      sampleRate,
      { trackId, title, difficulty },
      (progress) => {
        const msg: ChartWorkerResponse = { type: 'progress', progress };
        self.postMessage(msg);
      },
    );
    const done: ChartWorkerResponse = { type: 'done', chart };
    self.postMessage(done);
  } catch (err) {
    const msg: ChartWorkerResponse = {
      type: 'error',
      message: err instanceof Error ? err.message : 'Ошибка анализа аудио',
    };
    self.postMessage(msg);
  }
};
