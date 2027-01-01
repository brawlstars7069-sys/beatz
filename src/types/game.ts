export type Difficulty = 'easy' | 'normal' | 'hard' | 'beatz';

export type ChartMode = 'full' | 'vocal';

export type VocalSeparationBackend = 'webgpu' | 'wasm' | 'dsp-fallback';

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

export type SectionKind = 'breakdown' | 'groove' | 'buildup' | 'surge' | 'drop';

export interface TrackSection {
  start: number;
  end: number;
  kind: SectionKind;
  intensity: number; // 0..1
  tempoFeel: 0.5 | 1 | 2;
  brightness: number; // 0..1
}

export interface TrackTransition {
  time: number;
  kind: 'drop' | 'surge' | 'breakdown';
  strength: number; // 0..1
  buildupStart: number;
}

export interface DynamicVisualState {
  active: boolean;
  sectionKind: SectionKind;
  intensity: number; // 0..1
  tempoFeel: 0.5 | 1 | 2;
  brightness: number; // 0..1
  buildupProgress: number; // 0..1 while anticipating drop/surge
  upcomingKind: 'drop' | 'surge' | null;
  timeToNextNote: number;
  nextNoteGapSec: number;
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
  /** Dynamic musical structure & transitions (populated strictly for `beatz` preview mode). */
  sections?: TrackSection[];
  transitions?: TrackTransition[];
  /** Chart generation mode ('full' song or 'vocal' AI-isolated vocals). */
  chartMode?: ChartMode;
  vocalBackend?: VocalSeparationBackend;
}

export type LaneIconId =
  | 'key'
  | 'clap'
  | 'hand_left'
  | 'hand_right'
  | 'fist'
  | 'snap'
  | 'point_up'
  | 'biceps'
  | 'foot_left'
  | 'foot_right'
  | 'stomp'
  | 'knee'
  | 'jump'
  | 'head'
  | 'eyes'
  | 'nose'
  | 'lips'
  | 'tongue'
  | 'ear'
  | 'chest'
  | 'hips'
  | 'heart'
  | 'fire'
  | 'skull'
  | 'star';

export interface Settings {
  keybinds: [string, string, string, string];
  laneIcons: [LaneIconId, LaneIconId, LaneIconId, LaneIconId];
  chartMode: ChartMode;
  volume: number; // 0..1
  audioOffsetMs: number; // -200..+200
  reducedEffects: boolean;
  /** Optional audio proxy server URL (e.g. http://127.0.0.1:8787) for YouTube/SoundCloud/CORS. */
  proxyUrl: string;
}

export type RgbColor = [number, number, number];

export interface TrackColorTheme {
  primary: RgbColor;
  secondary: RgbColor;
  warmShadow: RgbColor;
  bgTint: RgbColor;
  eqLow: RgbColor;
  eqMid: RgbColor;
  eqHigh: RgbColor;
  railAccent: RgbColor;
  dropAccent: RgbColor;
  previewUrl?: string;
}

export interface AudioSourceInfo {
  trackId: string;
  title: string;
  sourceType: 'url' | 'file' | 'demo';
  duration: number;
  sampleRate: number;
  coverTheme?: TrackColorTheme;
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
  chartMode?: ChartMode;
  vocalBackend?: VocalSeparationBackend;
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
