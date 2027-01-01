import type {
  AnalysisProgress,
  Chart,
  ChartMode,
  Difficulty,
  VocalSeparationBackend,
} from '../types/game';
import { generateChartFromMono } from './chartGenerator';
import { generateVocalChartFromStems, NoVocalsError } from './vocalChartGenerator';

export interface ChartWorkerRequest {
  mono: Float32Array;
  sampleRate: number;
  trackId: string;
  title: string;
  difficulty: Difficulty;
  mode?: ChartMode;
  vocalMono?: Float32Array;
  vocalSampleRate?: number;
  vocalBackend?: VocalSeparationBackend;
}

export type ChartWorkerResponse =
  | { type: 'progress'; progress: AnalysisProgress }
  | { type: 'done'; chart: Chart }
  | { type: 'error'; message: string; errorCode?: 'no-vocals' };

self.onmessage = (event: MessageEvent<ChartWorkerRequest>) => {
  try {
    const {
      mono,
      sampleRate,
      trackId,
      title,
      difficulty,
      mode = 'full',
      vocalMono,
      vocalSampleRate,
      vocalBackend,
    } = event.data;

    const onProgress = (progress: AnalysisProgress) => {
      const msg: ChartWorkerResponse = { type: 'progress', progress };
      self.postMessage(msg);
    };

    const chart =
      mode === 'vocal' && vocalMono
        ? generateVocalChartFromStems(
            mono,
            sampleRate,
            vocalMono,
            vocalSampleRate ?? sampleRate,
            { trackId, title, difficulty, vocalBackend },
            onProgress,
          )
        : generateChartFromMono(
            mono,
            sampleRate,
            { trackId, title, difficulty },
            onProgress,
          );

    const done: ChartWorkerResponse = { type: 'done', chart };
    self.postMessage(done);
  } catch (err) {
    const msg: ChartWorkerResponse = {
      type: 'error',
      message: err instanceof Error ? err.message : 'Ошибка анализа аудио',
      ...(err instanceof NoVocalsError ? { errorCode: 'no-vocals' as const } : {}),
    };
    self.postMessage(msg);
  }
};
