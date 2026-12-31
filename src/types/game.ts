export type Difficulty = 'easy' | 'normal' | 'hard' | 'beatz' | 'beatz_plus';

export type TileType = 'single' | 'hold' | 'multi' | 'combo';

export interface ChartEvent {
  id: number;
  /** Time in seconds when the tile front reaches the hit line. */
  time: number;
  /** Sorted unique lane indices in [0..3]. */
  lanes: number[];
  type: TileType;
  /** Duration in seconds for hold/combo tiles; 0 for single/multi. */
  duration: number;
  /** Required tap count for combo tiles; 0 otherwise. */
  taps: number;
}

export interface Chart {
  trackId: string;
  title: string;
  difficulty: Difficulty;
  bpm: number;
  beatOffset: number;
  /** Exact DP-tracked beat timestamps (seconds) across the track. */
  beats: number[];
  duration: number;
  events: ChartEvent[];
  /** Normalized macro energy curve (sampled every sampleHopSec) for background reactivity. */
  sectionEnergy: number[];
  sampleHopSec: number;
}

export interface Settings {
  keybinds: [string, string, string, string];
  volume: number; // 0..1
  audioOffsetMs: number; // -200..+200
  reducedEffects: boolean;
  /** Optional audio proxy server URL (e.g. http://127.0.0.1:8787) for YouTube/SoundCloud/CORS. */
  proxyUrl: string;
}

export interface AudioSourceInfo {
  trackId: string;
  title: string;
  sourceType: 'url' | 'file' | 'demo';
  duration: number;
  sampleRate: number;
}

export interface GameStats {
  score: number;
  combo: number;
  maxCombo: number;
  perfect: number;
  good: number;
  miss: number;
  totalWeight: number;
  achievedWeight: number;
  accuracy: number; // 0..100
  difficulty: Difficulty;
  bpm: number;
  trackTitle: string;
}

export type ScreenState = 'menu' | 'loading' | 'playing' | 'results';

export interface AnalysisProgress {
  percent: number;
  stage: string;
}

export interface RealtimeBands {
  bass: number;
  mid: number;
  high: number;
  energy: number;
  spectrum: Uint8Array;
}

export type JudgmentKind = 'perfect' | 'good' | 'miss' | 'hold' | 'combo';

export interface JudgeFeedback {
  kind: JudgmentKind;
  lanes: number[];
  text: string;
  pointsDelta: number;
  time: number;
  intensity: number;
  isPartial?: boolean;
}
