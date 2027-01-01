import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isValidLaneIconId,
  LANE_ICON_PRESETS,
  PIXEL_ICON_CATEGORIES,
  PIXEL_ICON_LIST,
  PIXEL_ICON_MAP,
  PIXEL_PALETTE,
} from '../render/pixelIcons';
import {
  DEFAULT_LANE_ICONS,
  getDefaultSettings,
  loadSettings,
  saveSettings,
} from '../storage/settingsStore';

describe('pixelIcons sprite integrity & presets', () => {
  it('defines valid 16x16 grids with known palette characters for every non-key icon', () => {
    const nonKeyIcons = PIXEL_ICON_LIST.filter((m) => m.id !== 'key');
    expect(nonKeyIcons.length).toBe(24);

    for (const meta of nonKeyIcons) {
      expect(meta.grid, `${meta.id} must have a pixel grid`).not.toBeNull();
      const grid = meta.grid!;
      expect(grid.length, `${meta.id} height`).toBe(16);

      let visiblePixels = 0;
      for (let y = 0; y < grid.length; y++) {
        const row = grid[y];
        expect(row.length, `${meta.id} row ${y} width`).toBe(16);
        for (let x = 0; x < row.length; x++) {
          const ch = row[x];
          if (ch !== '.') {
            expect(PIXEL_PALETTE[ch], `${meta.id} (${x},${y}) unknown color '${ch}'`).toBeDefined();
            visiblePixels++;
          }
        }
      }
      expect(visiblePixels, `${meta.id} must have visible pixels`).toBeGreaterThan(20);
    }
  });

  it('covers all body-part categories and required TikTok challenge icons', () => {
    const catIds = PIXEL_ICON_CATEGORIES.map((c) => c.id);
    expect(catIds).toEqual(['default', 'hands', 'feet', 'head', 'body']);

    for (const cat of ['hands', 'feet', 'head', 'body'] as const) {
      const count = PIXEL_ICON_LIST.filter((i) => i.category === cat).length;
      expect(count, `category ${cat} should have multiple icons`).toBeGreaterThanOrEqual(5);
    }

    for (const req of [
      'clap',
      'hand_left',
      'hand_right',
      'foot_left',
      'foot_right',
      'stomp',
      'head',
      'eyes',
      'lips',
      'hips',
    ]) {
      expect(isValidLaneIconId(req), `required icon ${req}`).toBe(true);
    }
  });

  it('mirrors left/right hands and feet horizontally', () => {
    const flip = (grid: readonly string[]) => grid.map((r) => r.split('').reverse().join(''));

    expect(PIXEL_ICON_MAP.get('hand_right')?.grid).toEqual(
      flip(PIXEL_ICON_MAP.get('hand_left')!.grid!),
    );
    expect(PIXEL_ICON_MAP.get('foot_right')?.grid).toEqual(
      flip(PIXEL_ICON_MAP.get('foot_left')!.grid!),
    );
  });

  it('contains only valid 4-lane presets', () => {
    expect(LANE_ICON_PRESETS.length).toBeGreaterThanOrEqual(4);
    for (const preset of LANE_ICON_PRESETS) {
      expect(preset.icons.length).toBe(4);
      for (const id of preset.icons) {
        expect(isValidLaneIconId(id), `preset ${preset.id} icon ${id}`).toBe(true);
      }
    }
  });
});

describe('settingsStore laneIcons persistence', () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('round-trips custom laneIcons via saveSettings / loadSettings', () => {
    const s = getDefaultSettings();
    s.laneIcons = ['clap', 'foot_left', 'foot_right', 'hips'];
    saveSettings(s);

    const loaded = loadSettings();
    expect(loaded.laneIcons).toEqual(['clap', 'foot_left', 'foot_right', 'hips']);
  });

  it('migrates legacy settings JSON without laneIcons to default letters', () => {
    store.set(
      'beatz_settings_v1',
      JSON.stringify({
        keybinds: ['KeyA', 'KeyS', 'KeyK', 'KeyL'],
        volume: 0.5,
        audioOffsetMs: 10,
        reducedEffects: true,
        proxyUrl: '',
      }),
    );

    const loaded = loadSettings();
    expect(loaded.laneIcons).toEqual(DEFAULT_LANE_ICONS);
    expect(loaded.keybinds).toEqual(['KeyA', 'KeyS', 'KeyK', 'KeyL']);
  });

  it('sanitizes invalid or corrupted laneIcons entries back to key', () => {
    store.set(
      'beatz_settings_v1',
      JSON.stringify({
        laneIcons: ['clap', 'not_real_icon', 123, 'stomp'],
      }),
    );

    const loaded = loadSettings();
    expect(loaded.laneIcons).toEqual(['clap', 'key', 'key', 'stomp']);
  });
});
