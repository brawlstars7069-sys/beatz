import type { LaneIconId } from '../types/game';

export type LaneIconCategory = 'default' | 'hands' | 'feet' | 'head' | 'body';

export interface PixelIconCategoryMeta {
  id: LaneIconCategory;
  label: string;
}

export interface PixelIconMeta {
  id: LaneIconId;
  label: string;
  shortLabel: string;
  category: LaneIconCategory;
  /** 16x16 ASCII sprite matrix (null for standard letter mode). */
  grid: readonly string[] | null;
}

export interface LaneIconPreset {
  id: string;
  label: string;
  icons: [LaneIconId, LaneIconId, LaneIconId, LaneIconId];
}

export const PIXEL_PALETTE: Record<string, string> = {
  k: '#12081f', // deep outline
  h: '#ffebd6', // skin highlight
  s: '#ffcca0', // skin mid
  S: '#e89c6c', // skin shadow
  d: '#b86c44', // skin deep shade
  w: '#ffffff', // pure white
  g: '#c8d4e8', // light gray
  G: '#6f7c99', // dark gray
  r: '#ff3355', // bright red
  R: '#b81639', // dark red
  p: '#ff66aa', // pink
  P: '#c93377', // dark pink
  y: '#ffe14d', // yellow
  o: '#ff8c24', // orange
  c: '#00f5ff', // cyan
  b: '#3574ff', // blue
  B: '#1d409e', // dark blue
  m: '#ff2bd6', // magenta
  l: '#39ff88', // lime
};

export const PIXEL_ICON_CATEGORIES: readonly PixelIconCategoryMeta[] = [
  { id: 'default', label: 'Буква' },
  { id: 'hands', label: 'Руки' },
  { id: 'feet', label: 'Ноги' },
  { id: 'head', label: 'Голова и лицо' },
  { id: 'body', label: 'Тело и вайб' },
];

function flipGridHorizontal(grid: readonly string[]): string[] {
  return grid.map((row) => row.split('').reverse().join(''));
}

// Left raised open palm (4 fingers + thumb right) + cyan left arrow top-left
const HAND_LEFT_SPRITE: readonly string[] = [
  '.c....kk.kk.....',
  'cc...kshkshk.kk.',
  'cccc.kshkshkkshk',
  'cc...kskkskkksk.',
  '.c...kshkshkskk.',
  '....ksshhsssssk.',
  '....kssssssssk..',
  '....kshsssssskkk',
  '....ksssSSsskhsk',
  '....ksssssssSsk.',
  '....ksssSSssSk..',
  '.....kSSSSSSk...',
  '.....kSSddSSk...',
  '......kSSSSk....',
  '......kSddSk....',
  '.......kkkk.....',
];

// Left bare foot (big toe inner right + 4 toes + sole) + cyan left arrow top-left
const FOOT_LEFT_SPRITE: readonly string[] = [
  '.c.........kkk..',
  'cc...kk.kkkshhk.',
  'cccckskkshkssSk.',
  'cc..kSkksskSSSk.',
  '.c...kk..kkkkk..',
  '....kshssssSSk..',
  '...kshssssssSk..',
  '...kssssssssSk..',
  '...kssSSSSSSSk..',
  '....kSSSSSSSk...',
  '.....kSSSSSk....',
  '....kSssssSSk...',
  '....ksssssSSk...',
  '....kSSSddSSk...',
  '.....kSSSSSk....',
  '......kkkkk.....',
];

export const PIXEL_ICON_LIST: readonly PixelIconMeta[] = [
  {
    id: 'key',
    label: 'Буква (клавиша)',
    shortLabel: 'Буква',
    category: 'default',
    grid: null,
  },

  // --- HANDS / ARMS ---
  {
    id: 'clap',
    label: 'Хлопок',
    shortLabel: 'Хлопок',
    category: 'hands',
    grid: [
      '..y....w....y...',
      '...y...w...y....',
      '.......y........',
      '...kk.....kk....',
      '..kshk...kshk...',
      '.kshskk.kkshsk..',
      '.kssshk.khsssk..',
      '.kssssk.kssssk..',
      '..kssSk.kSssk...',
      '..kssSkwkhssk...',
      '...ksSkwkSsk....',
      '...ksSk.kSsk....',
      '....kSk.kSk.....',
      '...kcck.kcck....',
      '...kbwk.kwbk....',
      '....kk...kk.....',
    ],
  },
  {
    id: 'hand_left',
    label: 'Левая рука',
    shortLabel: 'Л. рука',
    category: 'hands',
    grid: HAND_LEFT_SPRITE,
  },
  {
    id: 'hand_right',
    label: 'Правая рука',
    shortLabel: 'П. рука',
    category: 'hands',
    grid: flipGridHorizontal(HAND_LEFT_SPRITE),
  },
  {
    id: 'fist',
    label: 'Кулак',
    shortLabel: 'Кулак',
    category: 'hands',
    grid: [
      '................',
      '................',
      '....kkkk.kkkk...',
      '...kshhkkshhhk..',
      '..kshskshhskshk.',
      '..kssSkssSkssSk.',
      '..kssSkssSkssSk.',
      '..kshssssSSkSsk.',
      '..ksskkkkkkSSsk.',
      '..ksSkshhssSSsk.',
      '..ksSkssssSSSk..',
      '...kSSkkkkSSSk..',
      '...kSSSSSSSSk...',
      '....kSddddSk....',
      '....kSSSSSSk....',
      '.....kkkkkk.....',
    ],
  },
  {
    id: 'snap',
    label: 'Щелчок',
    shortLabel: 'Щелчок',
    category: 'hands',
    grid: [
      '......w...y.....',
      '...y..y..y......',
      '....y...y...w...',
      '......kkk..kk...',
      '.....kshhkkshk..',
      '....kshsskkssk..',
      '...kkssSskkSk...',
      '..kshhssssSkk...',
      '..kssshSSSSSk...',
      '...kssSSssSSk...',
      '....ksssSSSSk...',
      '....kSSssSSk....',
      '.....kSSSSSk....',
      '.....kSdddSk....',
      '.....kSSSSSk....',
      '......kkkkk.....',
    ],
  },
  {
    id: 'point_up',
    label: 'Палец вверх',
    shortLabel: 'Палец',
    category: 'hands',
    grid: [
      '....kk..........',
      '...kshk.........',
      '...kshk.........',
      '...kssk.........',
      '...kssk.........',
      '...ksskkkkkk....',
      '...ksskshkshk...',
      '...ksskkskssSk..',
      '..kshssskssSSk..',
      '..kssSSskssSSk..',
      '..kssskkkSSssk..',
      '...kssSSSSSSk...',
      '...kSSSSSSSSk...',
      '....kSSddSSk....',
      '....kSSSSSSk....',
      '.....kkkkkk.....',
    ],
  },
  {
    id: 'biceps',
    label: 'Бицепс / плечо',
    shortLabel: 'Бицепс',
    category: 'hands',
    grid: [
      '................',
      '..kkkk..........',
      '.kshhhk.........',
      '.kssSSk.........',
      '..kssSk.........',
      '..ksSSk.kkkkk...',
      '..kSSSkkshhhsk..',
      '..kssSShssssSSk.',
      '..kshssssssssSSk',
      '..kssssSSssssSSk',
      '..ksssSSssSSsSSk',
      '...kssssssssSSSk',
      '...kSSSdddSSSSk.',
      '....kSSSSSSSSk..',
      '.....kkkkkkkk...',
      '................',
    ],
  },

  // --- FEET / LEGS ---
  {
    id: 'foot_left',
    label: 'Левая стопа',
    shortLabel: 'Л. стопа',
    category: 'feet',
    grid: FOOT_LEFT_SPRITE,
  },
  {
    id: 'foot_right',
    label: 'Правая стопа',
    shortLabel: 'П. стопа',
    category: 'feet',
    grid: flipGridHorizontal(FOOT_LEFT_SPRITE),
  },
  {
    id: 'stomp',
    label: 'Топот / кроссовок',
    shortLabel: 'Топот',
    category: 'feet',
    grid: [
      '....kkkkkk......',
      '...krrRRrrk.....',
      '...krwrrRrk.....',
      '...krRRrRrk.....',
      '...krrrrrrk.....',
      '..krrwrrwrrkk...',
      '..krrrrrrwrrrk..',
      '.krrrrrrrrrrwwk.',
      '.krrRRRRrrrrwwk.',
      '.kwwggggggggwwk.',
      '.kwwwwwwwwwwwwk.',
      '..kkkkkkkkkkkk..',
      '.y...y....y...y.',
      'y...y..ww..y...y',
      '................',
      '................',
    ],
  },
  {
    id: 'knee',
    label: 'Колено',
    shortLabel: 'Колено',
    category: 'feet',
    grid: [
      '.....c..y.......',
      '....c..y........',
      '.kkkkk...c......',
      'kbBBbbk.........',
      'kbbBBbbk........',
      'kbbBbbbk........',
      '.kkkksskk.......',
      '....kshhhk..y...',
      '....ksSSshk.....',
      '.....kSSssk.....',
      '.....kssSSk.....',
      '....kssSSSk.....',
      '...kssSSk.......',
      '..krrwrrk.......',
      '..kwwwwwk.......',
      '...kkkkk........',
    ],
  },
  {
    id: 'jump',
    label: 'Прыжок',
    shortLabel: 'Прыжок',
    category: 'feet',
    grid: [
      '.......ww.......',
      '......wccw......',
      '.....wcwwcw.....',
      '....wc.cc.cw....',
      '.......cc.......',
      '.....wc..cw.....',
      '....wc.cc.cw....',
      '.......cc.......',
      '....kk....kk....',
      '...kBbk..kbBk...',
      '...kBbk..kbBk...',
      '..kssSk..kSssk..',
      '..krrrk..krrrk..',
      '.kwrwrrk.krrwrwk',
      '.kwwwwwk.kwwwwwk',
      '..kkkkk...kkkkk.',
    ],
  },

  // --- HEAD & FACE ---
  {
    id: 'head',
    label: 'Голова / кивок',
    shortLabel: 'Голова',
    category: 'head',
    grid: [
      '.......cc.......',
      '....kkkkkkkk....',
      '...kddddddddk...',
      '..kddshhhhsddk..',
      '..kdshsssshsdk..',
      '.ksshsssssshsdk.',
      '.kssskwsskwsSsk.',
      '.kssskksskkssSk.',
      '.ksspssssspsSSk.',
      '..kssssssssSSk..',
      '..kssskkkkssSk..',
      '...kssppppSSk...',
      '....kSSSSSSk....',
      '.....cc..cc.....',
      '......cccc......',
      '.......cc.......',
    ],
  },
  {
    id: 'eyes',
    label: 'Глаза',
    shortLabel: 'Глаза',
    category: 'head',
    grid: [
      '................',
      '................',
      '................',
      '..kkk......kkk..',
      '.kwwwk....kwwwk.',
      'kwwwwwk..kwwwwwk',
      'kwkckwk..kwkckwk',
      'kwkwkwk..kwkwkwk',
      'kwkkkkk..kwkkkkk',
      'kwkcckk..kwkcckk',
      'kwwwwwk..kwwwwwk',
      '.kwwwk....kwwwk.',
      '..kkk......kkk..',
      '................',
      '................',
      '................',
    ],
  },
  {
    id: 'nose',
    label: 'Нос',
    shortLabel: 'Нос',
    category: 'head',
    grid: [
      '......kkk.......',
      '.....kshsk......',
      '.....kshsk......',
      '.....kshsk......',
      '.....kshSsk.....',
      '....ksshSSk.....',
      '....kshhSSsk....',
      '...kshhhSSssk...',
      '...kshhsSSssSk..',
      '..kshhssSSSSSSk.',
      '..kssSSdSSSdSSk.',
      '..kssSddSSddSSk.',
      '...kSSddSSddSk..',
      '....kSSSSSSSk...',
      '.....kkkkkkk....',
      '................',
    ],
  },
  {
    id: 'lips',
    label: 'Губы / рот',
    shortLabel: 'Губы',
    category: 'head',
    grid: [
      '................',
      '................',
      '................',
      '...kkk....kkk...',
      '..krrrk..krrrk..',
      '.krrwrrkkrrrrrk.',
      'krrrrrRRRRrrrrrk',
      'kRkkkRRRRRRkkkRk',
      'kRrRRkkkkkkRRrRk',
      '.kRrrrrrrrrrrRk.',
      '.krrwrrrrrRRrRk.',
      '..krrRRRRRRrrk..',
      '...kkRRRRRRkk...',
      '.....kkkkkk.....',
      '................',
      '................',
    ],
  },
  {
    id: 'tongue',
    label: 'Язык',
    shortLabel: 'Язык',
    category: 'head',
    grid: [
      '................',
      '..kkkkkkkkkkkk..',
      '.kRRkkkkkkkkRRk.',
      '.kRkkwwwwwwkkRk.',
      '.kRkRRRRRRRRkRk.',
      '..kRppppppppRk..',
      '...kppwPPwppk...',
      '...kpppPPpppk...',
      '...kpppPPpppk...',
      '...kpppPPpppk...',
      '...kpppPPpppk...',
      '....kppPPppk....',
      '....kppPPppk....',
      '.....kppppk.....',
      '......kkkk......',
      '................',
    ],
  },
  {
    id: 'ear',
    label: 'Ухо',
    shortLabel: 'Ухо',
    category: 'head',
    grid: [
      '....kkkkkkk.....',
      '...kshhhhhsk....',
      '..kshssssSSsk...',
      '..kshsSSddSSk...',
      '.kshsSdSSsdSSk..',
      '.ksssSdsssdSSk..',
      '.kssSSdsssSSSk..',
      '..kssSSdSSdSSk..',
      '..kssSSdSSdSk...',
      '...kssSSddSSk...',
      '...kssSSSSSSk...',
      '...ksSSSSSSk....',
      '...kSSddddSk....',
      '....kSSSSSk.....',
      '.....kkkkk......',
      '................',
    ],
  },

  // --- BODY & VIBE ---
  {
    id: 'chest',
    label: 'Грудь / корпус',
    shortLabel: 'Грудь',
    category: 'body',
    grid: [
      '.....kkkkkk.....',
      '..kkkssSSsskkk..',
      '.kbbbkkkkkkbbbk.',
      'kbbbbbccccbbbbbk',
      'kbbBbbbbbbbbBbbk',
      'kbbkbbbrrbbbkbbk',
      '.kk.kbrwrrbk.kk.',
      '....kbbrrbbk....',
      '....kbbBBbbk....',
      '....kbbBBbbk....',
      '....kbbBBbbk....',
      '....kbbBBbbk....',
      '....kBBccBBk....',
      '....kBBBBBBk....',
      '....kBBBBBBk....',
      '.....kkkkkk.....',
    ],
  },
  {
    id: 'hips',
    label: 'Бёдра / танец',
    shortLabel: 'Бёдра',
    category: 'body',
    grid: [
      '.....kkkkkk.....',
      '.....kshSSk.....',
      '.....kssSSk.....',
      '....kmmmmmkk....',
      '..c.kmmmmmmk.c..',
      '.cckmmmPPmmmkcc.',
      'cc.kmmwmmwmmk.cc',
      '.cckmmBBBBmmkcc.',
      '..ckmmBccBmmk.c.',
      '...kmmBBBBmmk...',
      '...kmmBBBBmmk...',
      '...kBBk..kBBk...',
      '...kBBk..kBBk...',
      '...kSSk..kSSk...',
      '...kSSk..kSSk...',
      '...kkkk..kkkk...',
    ],
  },
  {
    id: 'heart',
    label: 'Сердце / бит',
    shortLabel: 'Сердце',
    category: 'body',
    grid: [
      '................',
      '..kkkk....kkkk..',
      '.krrrrk..krrrrk.',
      'krwrrrrkkrrrrrrk',
      'krwrrrrrrrrrrrrk',
      'krrrrrrrrrrrrrrk',
      'krrrrrrrrrrrrRrk',
      '.krrrrrrrrrrRRk.',
      '..krrrrrrrrRRk..',
      '...krrrrrrRRk...',
      '....krrrrRRk....',
      '.....krrRRk.....',
      '......kRRk......',
      '.......kk.......',
      '................',
      '................',
    ],
  },
  {
    id: 'fire',
    label: 'Огонь',
    shortLabel: 'Огонь',
    category: 'body',
    grid: [
      '.......kk.......',
      '......krrk......',
      '......kork......',
      '.....koorok.....',
      '....kooroork..k.',
      '...koorooork.krk',
      '..krooyyyoorkork',
      '..krooywyooorork',
      '.krooyyywyyoork.',
      '.krooyyyyyyyork.',
      '.krooyywwyyoork.',
      '..krooyyyyoorRk.',
      '..kRrooyyooorRk.',
      '...kRrooooRRRk..',
      '....kkRRRRRkk...',
      '......kkkkk.....',
    ],
  },
  {
    id: 'skull',
    label: 'Череп',
    shortLabel: 'Череп',
    category: 'body',
    grid: [
      '....kkkkkkkk....',
      '...kwwwwwwwwk...',
      '..kwwwwwwwwwgk..',
      '.kwwwwwwwwwwwgk.',
      '.kwwwwwwwwwwwgk.',
      '.kwkkkkwwkkkkgk.',
      '.kwkkkkwwkkkkgk.',
      '.kwkkkkwwkkkkgk.',
      '.kwwwwkggkwwwgk.',
      '..kwwwwkkwwwgk..',
      '...kwwgwwgwgk...',
      '...kggkggkggk...',
      '...kwwkwwkwwk...',
      '...kggkggkggk...',
      '....kkkkkkkk....',
      '................',
    ],
  },
  {
    id: 'star',
    label: 'Звезда',
    shortLabel: 'Звезда',
    category: 'body',
    grid: [
      '.......kk.......',
      '......kyyk......',
      '......kywk......',
      '.....kyyyyk.....',
      '.kkkkyyyyyykkkk.',
      'kywyyyyyyyyyyyyk',
      '.kyyyyyyyyyyyok.',
      '..kyyyyyyyyyok..',
      '...kyyyyyyyok...',
      '...kyyyyyyook...',
      '..kyyyokkyyook..',
      '..kyook..koyok..',
      '.kyook....koyok.',
      '.kook......koyk.',
      '.kkk........kkk.',
      '................',
    ],
  },
];

export const PIXEL_ICON_MAP: ReadonlyMap<LaneIconId, PixelIconMeta> = new Map(
  PIXEL_ICON_LIST.map((meta) => [meta.id, meta]),
);

export const LANE_ICON_PRESETS: readonly LaneIconPreset[] = [
  { id: 'letters', label: 'Буквы', icons: ['key', 'key', 'key', 'key'] },
  { id: 'hands_feet', label: 'Руки + Ноги', icons: ['hand_left', 'foot_left', 'foot_right', 'hand_right'] },
  { id: 'clap_stomp', label: 'Хлопок + Топот', icons: ['clap', 'foot_left', 'foot_right', 'snap'] },
  { id: 'full_body', label: 'Голова + Тело', icons: ['head', 'clap', 'hips', 'stomp'] },
  { id: 'face', label: 'Лицо', icons: ['eyes', 'nose', 'lips', 'tongue'] },
];

export function isValidLaneIconId(value: unknown): value is LaneIconId {
  return typeof value === 'string' && PIXEL_ICON_MAP.has(value as LaneIconId);
}

export function getPixelIconMeta(id: LaneIconId): PixelIconMeta {
  return PIXEL_ICON_MAP.get(id) ?? PIXEL_ICON_LIST[0];
}

const canvasCache = new Map<LaneIconId, HTMLCanvasElement>();
const dataUrlCache = new Map<LaneIconId, string>();

export function getPixelIconCanvas(id: LaneIconId): HTMLCanvasElement | null {
  if (id === 'key') return null;
  if (typeof document === 'undefined') return null;

  const cached = canvasCache.get(id);
  if (cached) return cached;

  const meta = PIXEL_ICON_MAP.get(id);
  if (!meta?.grid) return null;

  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  for (let y = 0; y < meta.grid.length; y++) {
    const row = meta.grid[y];
    for (let x = 0; x < row.length; x++) {
      const ch = row[x];
      if (ch === '.' || ch === ' ') continue;
      const color = PIXEL_PALETTE[ch];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(x, y, 1, 1);
    }
  }

  canvasCache.set(id, canvas);
  return canvas;
}

export function getPixelIconDataUrl(id: LaneIconId): string | null {
  if (id === 'key') return null;
  const cached = dataUrlCache.get(id);
  if (cached) return cached;

  const canvas = getPixelIconCanvas(id);
  if (!canvas) return null;

  const url = canvas.toDataURL('image/png');
  dataUrlCache.set(id, url);
  return url;
}

export function drawPixelIcon(
  ctx: CanvasRenderingContext2D,
  id: LaneIconId,
  centerX: number,
  centerY: number,
  drawSize: number,
): boolean {
  const sprite = getPixelIconCanvas(id);
  if (!sprite) return false;

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  const x = Math.round(centerX - drawSize * 0.5);
  const y = Math.round(centerY - drawSize * 0.5);
  ctx.drawImage(sprite, x, y, drawSize, drawSize);
  ctx.restore();
  return true;
}
