import type { AudioSourceInfo } from '../types/game';

export interface LoadedAudio {
  buffer: AudioBuffer;
  info: AudioSourceInfo;
}

const STREAMING_DOMAINS: Array<{ match: string; name: string }> = [
  { match: 'open.spotify.com', name: 'Spotify' },
  { match: 'spotify.com', name: 'Spotify' },
  { match: 'music.yandex.', name: 'Яндекс Музыка' },
  { match: 'vk.com', name: 'VK / VK Музыка' },
  { match: 'vk.ru', name: 'VK / VK Музыка' },
  { match: 'youtube.com', name: 'YouTube' },
  { match: 'youtu.be', name: 'YouTube' },
  { match: 'music.youtube.com', name: 'YouTube Music' },
  { match: 'music.apple.com', name: 'Apple Music' },
  { match: 'soundcloud.com', name: 'SoundCloud' },
  { match: 'deezer.com', name: 'Deezer' },
  { match: 'tidal.com', name: 'Tidal' },
];

export function detectStreamingPlatform(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    for (const entry of STREAMING_DOMAINS) {
      if (host === entry.match || host.endsWith('.' + entry.match) || host.includes(entry.match)) {
        return entry.name;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export class AudioLoadError extends Error {
  public readonly reason: 'invalid-url' | 'streaming-drm' | 'cors' | 'not-audio' | 'decode' | 'http';

  constructor(
    message: string,
    reason: AudioLoadError['reason'],
  ) {
    super(message);
    this.name = 'AudioLoadError';
    this.reason = reason;
  }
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

export async function loadAudioFromUrl(
  rawUrl: string,
  audioCtx: AudioContext,
): Promise<LoadedAudio> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new AudioLoadError('Вставьте прямую ссылку на аудиофайл (.mp3, .ogg или .wav).', 'invalid-url');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AudioLoadError(
      'Некорректный формат ссылки. Укажите полный URL (например, https://example.com/track.mp3).',
      'invalid-url',
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AudioLoadError('Поддерживаются только ссылки http:// и https://.', 'invalid-url');
  }

  const platform = detectStreamingPlatform(trimmed);
  if (platform) {
    throw new AudioLoadError(
      `${platform} защищает аудиопоток с помощью DRM/CORS и не отдаёт прямой файл в браузер. ` +
        `Загрузите локальный файл MP3/OGG/WAV или включите встроенный демо-трек.`,
      'streaming-drm',
    );
  }

  let response: Response;
  try {
    response = await fetch(trimmed, { mode: 'cors' });
  } catch {
    throw new AudioLoadError(
      'Не удалось загрузить аудио: сервер запретил доступ (CORS) или ссылка недоступна. ' +
        'Загрузите файл MP3/OGG/WAV с устройства или используйте демо-трек.',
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
    throw new AudioLoadError(
      'Ссылка ведёт на веб-страницу, а не на прямой аудиофайл. Укажите прямую ссылку на MP3/OGG/WAV, загрузите файл или выберите демо-трек.',
      'not-audio',
    );
  }

  const data = await response.arrayBuffer();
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
      'Браузер не смог декодировать аудио. Возможно, формат не поддерживается или ссылка защищена DRM. Загрузите MP3/OGG/WAV или включите демо-трек.',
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
      trackId: `url:${trimmed}`,
      title: extractTitleFromUrl(trimmed),
      sourceType: 'url',
      duration: buffer.duration,
      sampleRate: buffer.sampleRate,
    },
  };
}

export async function loadAudioFromFile(
  file: File,
  audioCtx: AudioContext,
): Promise<LoadedAudio> {
  const data = await file.arrayBuffer();
  let buffer: AudioBuffer;
  try {
    buffer = await audioCtx.decodeAudioData(data.slice(0));
  } catch {
    throw new AudioLoadError(
      'Не удалось декодировать этот файл. Попробуйте другой MP3, OGG или WAV.',
      'decode',
    );
  }

  if (buffer.duration < 4) {
    throw new AudioLoadError(
      'Аудиофайл слишком короткий (нужно минимум 4 секунды).',
      'decode',
    );
  }

  const cleanName = file.name.replace(/\.(mp3|ogg|wav|m4a|flac|webm|aac)$/i, '').trim() || 'Локальный трек';
  return {
    buffer,
    info: {
      trackId: `file:${file.name}:${file.size}:${file.lastModified}`,
      title: cleanName,
      sourceType: 'file',
      duration: buffer.duration,
      sampleRate: buffer.sampleRate,
    },
  };
}
