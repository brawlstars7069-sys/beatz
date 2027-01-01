import type { AudioSourceInfo, TrackColorTheme } from '../types/game';
import {
  extractCoverThemeFromBlob,
  extractEmbeddedCoverFromBuffer,
  fetchCoverThemeFromUrl,
} from './coverPalette';

export interface LoadedAudio {
  buffer: AudioBuffer;
  info: AudioSourceInfo;
}

export interface LoadUrlOptions {
  proxyUrl?: string;
}

export interface ProxyHealthResult {
  ok: boolean;
  ytdlpAvailable: boolean;
  version?: string;
  label?: string;
  error?: string;
}

/** Platforms that work via the local/self-hosted yt-dlp audio proxy. */
const PROXY_EXTRACTABLE_DOMAINS: Array<{ match: string; name: string }> = [
  { match: 'youtube.com', name: 'YouTube' },
  { match: 'youtu.be', name: 'YouTube' },
  { match: 'music.youtube.com', name: 'YouTube Music' },
  { match: 'soundcloud.com', name: 'SoundCloud' },
  { match: 'snd.sc', name: 'SoundCloud' },
  { match: 'bandcamp.com', name: 'Bandcamp' },
  { match: 'vimeo.com', name: 'Vimeo' },
  { match: 'dailymotion.com', name: 'Dailymotion' },
];

/** Platforms protected by strict DRM where extraction fails even via proxy. */
const DRM_LOCKED_DOMAINS: Array<{ match: string; name: string }> = [
  { match: 'open.spotify.com', name: 'Spotify' },
  { match: 'spotify.com', name: 'Spotify' },
  { match: 'music.yandex.', name: 'Яндекс Музыка' },
  { match: 'vk.com', name: 'VK / VK Музыка' },
  { match: 'vk.ru', name: 'VK / VK Музыка' },
  { match: 'music.apple.com', name: 'Apple Music' },
  { match: 'deezer.com', name: 'Deezer' },
  { match: 'tidal.com', name: 'Tidal' },
];

export type PlatformKind =
  | { kind: 'proxy'; name: string }
  | { kind: 'drm'; name: string }
  | null;

export function classifyPlatform(rawUrl: string): PlatformKind {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    for (const entry of DRM_LOCKED_DOMAINS) {
      if (host === entry.match || host.endsWith('.' + entry.match) || host.includes(entry.match)) {
        return { kind: 'drm', name: entry.name };
      }
    }
    for (const entry of PROXY_EXTRACTABLE_DOMAINS) {
      if (host === entry.match || host.endsWith('.' + entry.match) || host.includes(entry.match)) {
        return { kind: 'proxy', name: entry.name };
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function detectStreamingPlatform(rawUrl: string): string | null {
  return classifyPlatform(rawUrl)?.name ?? null;
}

export class AudioLoadError extends Error {
  public readonly reason:
    | 'invalid-url'
    | 'streaming-drm'
    | 'proxy-required'
    | 'proxy-error'
    | 'cors'
    | 'not-audio'
    | 'decode'
    | 'http';

  constructor(message: string, reason: AudioLoadError['reason']) {
    super(message);
    this.name = 'AudioLoadError';
    this.reason = reason;
  }
}

function normalizeProxyBase(raw?: string): string {
  return (raw ?? '').trim().replace(/\/+$/, '');
}

function extractTitleFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const last = segments[segments.length - 1] ?? parsed.hostname;
    const decoded = decodeURIComponent(last).replace(/\.(mp3|ogg|wav|m4a|flac|webm|aac)$/i, '');
    return decoded.replace(/[_-]+/g, ' ').trim() || parsed.hostname;
  } catch {
    return 'Внешний трек';
  }
}

export async function checkProxyHealth(proxyUrl: string): Promise<ProxyHealthResult> {
  const base = normalizeProxyBase(proxyUrl);
  if (!base) {
    return { ok: false, ytdlpAvailable: false, error: 'Укажите адрес прокси (например, http://127.0.0.1:8787).' };
  }
  try {
    const res = await fetch(`${base}/health`, { method: 'GET' });
    if (!res.ok) {
      return { ok: false, ytdlpAvailable: false, error: `Прокси вернул HTTP ${res.status}.` };
    }
    const data = (await res.json()) as {
      ok?: boolean;
      ytdlp?: { available?: boolean; version?: string; label?: string };
    };
    return {
      ok: Boolean(data.ok),
      ytdlpAvailable: Boolean(data.ytdlp?.available),
      version: data.ytdlp?.version,
      label: data.ytdlp?.label,
    };
  } catch {
    return {
      ok: false,
      ytdlpAvailable: false,
      error: `Нет связи с ${base}. Запустите «npm run proxy» или «npm run dev:yt».`,
    };
  }
}

async function decodeAndBuildLoaded(
  data: ArrayBuffer,
  audioCtx: AudioContext,
  trackId: string,
  title: string,
  sourceType: 'url' | 'file',
  coverTheme?: TrackColorTheme,
): Promise<LoadedAudio> {
  if (data.byteLength < 64) {
    throw new AudioLoadError(
      'Файл слишком мал или пуст. Попробуйте другую ссылку, локальный MP3/OGG/WAV или демо-трек.',
      'not-audio',
    );
  }

  let buffer: AudioBuffer;
  try {
    buffer = await audioCtx.decodeAudioData(data.slice(0));
  } catch {
    throw new AudioLoadError(
      'Браузер не смог декодировать аудио. Возможно, формат не поддерживается. Загрузите MP3/OGG/WAV или включите демо-трек.',
      'decode',
    );
  }

  if (buffer.duration < 4) {
    throw new AudioLoadError(
      'Трек слишком короткий (нужно минимум 4 секунды, так как первые 3 секунды — подготовка).',
      'decode',
    );
  }

  return {
    buffer,
    info: {
      trackId,
      title,
      sourceType,
      duration: buffer.duration,
      sampleRate: buffer.sampleRate,
      ...(coverTheme ? { coverTheme } : {}),
    },
  };
}

async function fetchViaProxy(
  targetUrl: string,
  proxyBase: string,
  audioCtx: AudioContext,
): Promise<LoadedAudio> {
  const endpoint = `${proxyBase}/api/audio?url=${encodeURIComponent(targetUrl)}`;
  let res: Response;
  try {
    res = await fetch(endpoint, { method: 'GET' });
  } catch {
    throw new AudioLoadError(
      `Аудио-прокси недоступен по адресу ${proxyBase}. Запустите «npm run dev:yt» или «npm run proxy» локально, либо загрузите MP3/OGG/WAV.`,
      'proxy-error',
    );
  }

  if (!res.ok) {
    let serverMsg = `Ошибка прокси HTTP ${res.status}.`;
    try {
      const json = (await res.json()) as { error?: string };
      if (json.error) serverMsg = json.error;
    } catch {
      // Keep fallback message
    }
    throw new AudioLoadError(serverMsg, 'proxy-error');
  }

  const headerTitle = res.headers.get('x-track-title');
  let title = extractTitleFromUrl(targetUrl);
  if (headerTitle) {
    try {
      title = decodeURIComponent(headerTitle).trim() || title;
    } catch {
      title = headerTitle.trim() || title;
    }
  }

  const headerThumb = res.headers.get('x-track-thumbnail');
  let coverTheme: TrackColorTheme | undefined;
  if (headerThumb) {
    try {
      const thumbUrl = decodeURIComponent(headerThumb).trim();
      if (thumbUrl) {
        coverTheme = (await fetchCoverThemeFromUrl(thumbUrl, proxyBase)) ?? undefined;
      }
    } catch {
      coverTheme = undefined;
    }
  }

  const data = await res.arrayBuffer();
  return decodeAndBuildLoaded(data, audioCtx, `url:${targetUrl}`, title, 'url', coverTheme);
}

export async function loadAudioFromUrl(
  rawUrl: string,
  audioCtx: AudioContext,
  options?: LoadUrlOptions,
): Promise<LoadedAudio> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new AudioLoadError(
      'Вставьте прямую ссылку на MP3/OGG/WAV или ссылку YouTube (с включённым прокси).',
      'invalid-url',
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AudioLoadError(
      'Некорректный формат ссылки. Укажите полный URL (например, https://youtube.com/... или https://example.com/track.mp3).',
      'invalid-url',
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AudioLoadError('Поддерживаются только ссылки http:// и https://.', 'invalid-url');
  }

  const proxyBase = normalizeProxyBase(options?.proxyUrl);
  const platform = classifyPlatform(trimmed);

  if (platform?.kind === 'drm') {
    throw new AudioLoadError(
      `${platform.name} защищает аудиопоток с помощью DRM и не отдаёт прямой файл даже через прокси. ` +
        `Используйте ссылку YouTube (с локальным прокси), загрузите MP3/OGG/WAV или включите демо-трек.`,
      'streaming-drm',
    );
  }

  if (platform?.kind === 'proxy') {
    if (!proxyBase) {
      throw new AudioLoadError(
        `Для загрузки с ${platform.name} нужен аудио-прокси (браузер не может скачать поток напрямую из-за CORS). ` +
          `Запустите «npm run proxy» или «npm run dev:yt» в папке проекта и укажите http://127.0.0.1:8787 в «Настройках», либо загрузите MP3/OGG/WAV.`,
        'proxy-required',
      );
    }
    return fetchViaProxy(trimmed, proxyBase, audioCtx);
  }

  // Direct URL: try CORS fetch first, and automatically retry through proxy if configured
  let response: Response;
  try {
    response = await fetch(trimmed, { mode: 'cors' });
  } catch {
    if (proxyBase) {
      return fetchViaProxy(trimmed, proxyBase, audioCtx);
    }
    throw new AudioLoadError(
      'Не удалось загрузить аудио: сервер запретил доступ (CORS) или ссылка недоступна. ' +
        'Подключите аудио-прокси в «Настройках», загрузите файл MP3/OGG/WAV или используйте демо-трек.',
      'cors',
    );
  }

  if (!response.ok) {
    throw new AudioLoadError(
      `Сервер вернул ошибку HTTP ${response.status}. Проверьте ссылку, загрузите файл MP3/OGG/WAV или включите демо-трек.`,
      'http',
    );
  }

  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  if (
    contentType.includes('text/html') ||
    contentType.includes('application/json') ||
    contentType.includes('text/plain')
  ) {
    if (proxyBase) {
      return fetchViaProxy(trimmed, proxyBase, audioCtx);
    }
    throw new AudioLoadError(
      'Ссылка ведёт на веб-страницу, а не на прямой аудиофайл. Подключите аудио-прокси в «Настройках», загрузите MP3/OGG/WAV или выберите демо-трек.',
      'not-audio',
    );
  }

  const data = await response.arrayBuffer();
  return decodeAndBuildLoaded(data, audioCtx, `url:${trimmed}`, extractTitleFromUrl(trimmed), 'url');
}

export async function loadAudioFromFile(
  file: File,
  audioCtx: AudioContext,
): Promise<LoadedAudio> {
  const data = await file.arrayBuffer();
  const cleanName =
    file.name.replace(/\.(mp3|ogg|wav|m4a|flac|webm|aac)$/i, '').trim() || 'Локальный трек';
  let coverTheme: TrackColorTheme | undefined;
  try {
    const coverBlob = extractEmbeddedCoverFromBuffer(data);
    if (coverBlob) {
      coverTheme = (await extractCoverThemeFromBlob(coverBlob)) ?? undefined;
    }
  } catch {
    coverTheme = undefined;
  }
  return decodeAndBuildLoaded(
    data,
    audioCtx,
    `file:${file.name}:${file.size}:${file.lastModified}`,
    cleanName,
    'file',
    coverTheme,
  );
}
