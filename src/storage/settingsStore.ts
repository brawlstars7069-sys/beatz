import { DEFAULT_KEYBINDS, LANE_COUNT } from '../config/constants';
import type { Settings } from '../types/game';

const STORAGE_KEY = 'beatz_settings_v1';
export const LOCAL_PROXY_URL = 'http://127.0.0.1:8787';

function getDefaultProxyUrl(): string {
  try {
    if (typeof window !== 'undefined' && window.location) {
      const h = window.location.hostname;
      if (h === 'localhost' || h === '127.0.0.1') {
        return LOCAL_PROXY_URL;
      }
    }
  } catch {
    // Ignore outside browser environments
  }
  return '';
}

export function getDefaultSettings(): Settings {
  return {
    keybinds: [...DEFAULT_KEYBINDS] as [string, string, string, string],
    volume: 0.75,
    audioOffsetMs: 0,
    reducedEffects: false,
    proxyUrl: getDefaultProxyUrl(),
  };
}

export function loadSettings(): Settings {
  const defaults = getDefaultSettings();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<Settings>;

    const keybinds = Array.isArray(parsed.keybinds) && parsed.keybinds.length === LANE_COUNT
      ? parsed.keybinds.map((k, idx) =>
          typeof k === 'string' && k.trim().length > 0 ? k : defaults.keybinds[idx],
        )
      : defaults.keybinds;

    // Ensure unique keybinds
    const uniqueSet = new Set(keybinds);
    const finalKeybinds: [string, string, string, string] =
      uniqueSet.size === LANE_COUNT
        ? (keybinds as [string, string, string, string])
        : defaults.keybinds;

    const volume =
      typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
        ? Math.min(1, Math.max(0, parsed.volume))
        : defaults.volume;

    const audioOffsetMs =
      typeof parsed.audioOffsetMs === 'number' && Number.isFinite(parsed.audioOffsetMs)
        ? Math.min(200, Math.max(-200, Math.round(parsed.audioOffsetMs)))
        : defaults.audioOffsetMs;

    const reducedEffects =
      typeof parsed.reducedEffects === 'boolean'
        ? parsed.reducedEffects
        : defaults.reducedEffects;

    const proxyUrl =
      typeof parsed.proxyUrl === 'string'
        ? parsed.proxyUrl.trim().replace(/\/+$/, '')
        : defaults.proxyUrl;

    return {
      keybinds: finalKeybinds,
      volume,
      audioOffsetMs,
      reducedEffects,
      proxyUrl,
    };
  } catch {
    return defaults;
  }
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or private mode failures.
  }
}

export function formatKeyLabel(code: string): string {
  if (code.startsWith('Key')) return code.slice(3).toUpperCase();
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'N' + code.slice(6);
  const map: Record<string, string> = {
    Space: 'SPC',
    ArrowLeft: '←',
    ArrowRight: '→',
    ArrowUp: '↑',
    ArrowDown: '↓',
    Comma: ',',
    Period: '.',
    Slash: '/',
    Semicolon: ';',
    Quote: "'",
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Minus: '-',
    Equal: '=',
    ShiftLeft: 'LSH',
    ShiftRight: 'RSH',
    ControlLeft: 'LCT',
    ControlRight: 'RCT',
    Enter: 'ENT',
  };
  return map[code] ?? code.slice(0, 4).toUpperCase();
}
