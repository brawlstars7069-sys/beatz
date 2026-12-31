import type { Difficulty } from '../types/game';

/** Base hit timing window in milliseconds (±80 ms around the hit line). */
export const TIMING_WINDOW_MS = 80;

/** Inner timing window for PERFECT judgment (±38 ms). */
export const PERFECT_WINDOW_MS = 38;

/** First 3 seconds of every track contain no tiles (preparation window). */
export const GRACE_PERIOD_SEC = 3.0;

/** Number of lanes on the perspective highway. */
export const LANE_COUNT = 4;

/** Default keyboard bindings from left to right: C, V, N, M. */
export const DEFAULT_KEYBINDS: [string, string, string, string] = [
  'KeyC',
  'KeyV',
  'KeyN',
  'KeyM',
];

export const DIFFICULTY_ORDER: Difficulty[] = ['easy', 'normal', 'hard', 'beatz', 'beatz_plus'];

export const DIFFICULTY_LABELS: Record<Difficulty, string> = {
  easy: 'Лёгкий',
  normal: 'Средний',
  hard: 'Сложный',
  beatz: 'BeatZ',
  beatz_plus: 'BeatZ+',
};

export const DIFFICULTY_COLORS: Record<Difficulty, string> = {
  easy: '#39ff88',
  normal: '#ffe14d',
  hard: '#ff2bd6',
  beatz: '#00f5ff',
  beatz_plus: '#ff3b6b',
};

export const LANE_COLORS: [string, string, string, string] = [
  '#00f5ff', // Cyan
  '#ff2bd6', // Magenta
  '#ffe14d', // Gold/Yellow
  '#39ff88', // Neon Lime
];

export const LANE_DARK_COLORS: [string, string, string, string] = [
  '#005e66',
  '#690b56',
  '#6b5a0a',
  '#0d6331',
];

export const TILE_ACCENTS = {
  multi: '#ffffff',
  multiGlow: '#ff6bff',
  combo: '#ff5e3a',
  comboGlow: '#ffae42',
  comboBg: '#4d140c',
  holdHighlight: '#e8ffff',
};

/** How many seconds ahead a tile spawns at the horizon before reaching the hit line. */
export const APPROACH_TIME_SEC: Record<Difficulty, number> = {
  easy: 1.75,
  normal: 1.45,
  hard: 1.18,
  beatz: 1.22,
  beatz_plus: 1.05,
};

/** Scoring constants. */
export const SCORE_PERFECT = 300;
export const SCORE_GOOD = 150;
export const SCORE_HOLD_TICK = 40;
export const SCORE_COMBO_TAP = 120;
export const SCORE_COMBO_BONUS = 250;

/** Minimum post-release gap after hold/combo events (seconds). */
export const HOLD_SAFETY_GAP_SEC = 0.12;
