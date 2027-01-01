import { execFile, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_DIR = path.join(__dirname, 'bin');
const IS_WIN = process.platform === 'win32';
const LOCAL_YTDLP = path.join(BIN_DIR, IS_WIN ? 'yt-dlp.exe' : 'yt-dlp');

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '127.0.0.1';
const MAX_DURATION_SEC = 900; // 15 minutes
const MAX_DIRECT_BYTES = 35 * 1024 * 1024; // 35 MB
const MAX_THUMB_BYTES = 5 * 1024 * 1024; // 5 MB
const CACHE_MAX_ITEMS = 5;
const CACHE_TTL_MS = 10 * 60 * 1000;

const DIRECT_AUDIO_EXT_RE = /\.(mp3|ogg|wav|m4a|webm|flac|aac)(\?.*)?$/i;

const MIME_BY_EXT = {
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.webm': 'audio/webm',
  '.opus': 'audio/webm',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
};

/** @type {Map<string, { filePath: string; title: string; duration: number; thumbnail: string; contentType: string; createdAt: number }>} */
const audioCache = new Map();

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'X-Track-Title, X-Track-Duration, X-Track-Thumbnail, Content-Type',
  );
}

function sendJson(res, status, payload) {
  setCorsHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function isBlockedPrivateHost(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '0.0.0.0' || h === '::1' || h.endsWith('.local')) return true;
  if (/^127\./.test(h)) return true;
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  const m172 = h.match(/^172\.(\d+)\./);
  if (m172) {
    const oct = Number(m172[1]);
    if (oct >= 16 && oct <= 31) return true;
  }
  return false;
}

function validateTargetUrl(raw) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: 'Некорректная ссылка. Укажите полный URL (http:// или https://).' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Поддерживаются только ссылки http:// и https://.' };
  }
  if (isBlockedPrivateHost(parsed.hostname)) {
    return { ok: false, error: 'Доступ к локальным/внутренним адресам запрещён.' };
  }
  return { ok: true, parsed };
}

let cachedYtDlp = null;

function discoverYtDlp() {
  if (cachedYtDlp && cachedYtDlp.available) return cachedYtDlp;

  const candidates = [
    ...(process.env.YTDLP_PATH
      ? [{ cmd: process.env.YTDLP_PATH, prefixArgs: [], label: process.env.YTDLP_PATH }]
      : []),
    ...(fs.existsSync(LOCAL_YTDLP)
      ? [{ cmd: LOCAL_YTDLP, prefixArgs: [], label: 'server/bin/yt-dlp' }]
      : []),
    { cmd: 'yt-dlp', prefixArgs: [], label: 'yt-dlp' },
    { cmd: 'py', prefixArgs: ['-m', 'yt_dlp'], label: 'py -m yt_dlp' },
    { cmd: 'python3', prefixArgs: ['-m', 'yt_dlp'], label: 'python3 -m yt_dlp' },
    { cmd: 'python', prefixArgs: ['-m', 'yt_dlp'], label: 'python -m yt_dlp' },
  ];

  for (const c of candidates) {
    try {
      const check = spawnSync(c.cmd, [...c.prefixArgs, '--version'], {
        encoding: 'utf8',
        timeout: 6000,
        windowsHide: true,
      });
      if (check.status === 0 && check.stdout && check.stdout.trim()) {
        const version = check.stdout.trim().split(/\r?\n/)[0];
        cachedYtDlp = { available: true, cmd: c.cmd, prefixArgs: c.prefixArgs, label: c.label, version };
        return cachedYtDlp;
      }
    } catch {
      // Try next candidate
    }
  }

  return { available: false, cmd: null, prefixArgs: [], label: null, version: null };
}

function runYtDlp(ytdlp, args, timeoutMs) {
  const proxyArgs = process.env.YTDLP_PROXY ? ['--proxy', process.env.YTDLP_PROXY] : [];
  return new Promise((resolve, reject) => {
    execFile(
      ytdlp.cmd,
      [...ytdlp.prefixArgs, ...proxyArgs, ...args],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          if (err.killed || err.signal === 'SIGTERM' || err.code === 'ETIMEDOUT') {
            reject(new Error('ETIMEDOUT'));
            return;
          }
          const errText = (stderr || err.message || 'yt-dlp failed').trim();
          reject(new Error(errText));
          return;
        }
        resolve(stdout.trim());
      },
    );
  });
}

function formatYtDlpError(rawMsg) {
  const lower = rawMsg.toLowerCase();
  if (lower.includes('connection aborted') || lower.includes('10054') || lower.includes('connection reset')) {
    return 'Сеть/провайдер разорвал соединение с сервером видео. Если YouTube ограничен в вашем регионе, включите VPN или укажите YTDLP_PROXY=http://... (либо загрузите MP3/OGG/WAV).';
  }
  if (lower.includes('sign in to confirm') || lower.includes('not a bot') || lower.includes('captcha')) {
    return 'YouTube запросил проверку/авторизацию для этого IP. Попробуйте локальный запуск с домашнего интернета, загрузите MP3/OGG/WAV или выберите демо-трек.';
  }
  if (lower.includes('private video') || lower.includes('video unavailable')) {
    return 'Видео недоступно, удалено или является приватным.';
  }
  if (lower.includes('age-restricted') || lower.includes('confirm your age') || lower.includes('members-only')) {
    return 'Видео имеет возрастные ограничения или доступно только спонсорам.';
  }
  if (lower.includes('unsupported url')) {
    return 'Эта ссылка не поддерживается yt-dlp. Попробуйте YouTube, SoundCloud или прямой URL на MP3/OGG/WAV.';
  }
  if (lower.includes('etimedout') || lower.includes('timed out')) {
    return 'Превышено время ожидания ответа от видеосервиса. Попробуйте ещё раз или выберите более короткий трек.';
  }
  const firstLine = rawMsg.split(/\r?\n/).filter(Boolean).slice(-1)[0] || rawMsg;
  return `Не удалось извлечь аудио: ${firstLine.slice(0, 220)}`;
}

function cleanupCache() {
  const now = Date.now();
  for (const [key, entry] of audioCache.entries()) {
    if (now - entry.createdAt > CACHE_TTL_MS || !fs.existsSync(entry.filePath)) {
      audioCache.delete(key);
      try {
        if (fs.existsSync(entry.filePath)) fs.unlinkSync(entry.filePath);
      } catch {
        // Ignore cleanup errors
      }
    }
  }
  while (audioCache.size > CACHE_MAX_ITEMS) {
    const oldestKey = audioCache.keys().next().value;
    if (!oldestKey) break;
    const entry = audioCache.get(oldestKey);
    audioCache.delete(oldestKey);
    try {
      if (entry && fs.existsSync(entry.filePath)) fs.unlinkSync(entry.filePath);
    } catch {
      // Ignore cleanup errors
    }
  }
}

function streamCachedFile(res, entry) {
  const stat = fs.statSync(entry.filePath);
  setCorsHeaders(res);
  const headers = {
    'Content-Type': entry.contentType,
    'Content-Length': String(stat.size),
    'X-Track-Title': encodeURIComponent(entry.title),
    'X-Track-Duration': String(Math.round(entry.duration || 0)),
    'Cache-Control': 'no-store',
  };
  if (entry.thumbnail) {
    headers['X-Track-Thumbnail'] = encodeURIComponent(entry.thumbnail);
  }
  res.writeHead(200, headers);
  const stream = fs.createReadStream(entry.filePath);
  stream.on('error', () => {
    if (!res.headersSent) sendJson(res, 500, { error: 'Ошибка чтения временного аудиофайла.' });
    else res.destroy();
  });
  stream.pipe(res);
}

async function handleThumbProxy(rawTarget, res) {
  const check = validateTargetUrl(rawTarget);
  if (!check.ok) {
    sendJson(res, 400, { error: check.error });
    return;
  }

  try {
    const upstream = await fetch(check.parsed.toString(), { redirect: 'follow' });
    if (!upstream.ok) {
      sendJson(res, 502, { error: `Сервер обложки вернул HTTP ${upstream.status}.` });
      return;
    }
    const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
    if (!contentType.startsWith('image/')) {
      sendJson(res, 400, { error: 'Ссылка не является изображением.' });
      return;
    }
    const lenHeader = Number(upstream.headers.get('content-length') || '0');
    if (lenHeader > MAX_THUMB_BYTES) {
      sendJson(res, 413, { error: 'Обложка слишком большая (максимум 5 МБ).' });
      return;
    }
    const arr = Buffer.from(await upstream.arrayBuffer());
    if (arr.length > MAX_THUMB_BYTES) {
      sendJson(res, 413, { error: 'Обложка слишком большая (максимум 5 МБ).' });
      return;
    }
    setCorsHeaders(res);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': String(arr.length),
      'Cache-Control': 'public, max-age=600',
    });
    res.end(arr);
  } catch {
    sendJson(res, 502, { error: 'Не удалось загрузить обложку.' });
  }
}

async function handleDirectProxy(reqUrl, res) {
  const upstream = await fetch(reqUrl.toString(), { redirect: 'follow' });
  if (!upstream.ok) {
    sendJson(res, 502, { error: `Сервер вернул ошибку HTTP ${upstream.status}.` });
    return;
  }
  const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html') || contentType.includes('application/json')) {
    sendJson(res, 400, { error: 'Ссылка ведёт на веб-страницу, а не на аудиофайл.' });
    return;
  }
  const lenHeader = Number(upstream.headers.get('content-length') || '0');
  if (lenHeader > MAX_DIRECT_BYTES) {
    sendJson(res, 413, { error: 'Файл слишком большой (максимум 35 МБ).' });
    return;
  }

  const arr = Buffer.from(await upstream.arrayBuffer());
  if (arr.length > MAX_DIRECT_BYTES) {
    sendJson(res, 413, { error: 'Файл слишком большой (максимум 35 МБ).' });
    return;
  }
  const ext = path.extname(reqUrl.pathname).toLowerCase();
  const segments = reqUrl.pathname.split('/').filter(Boolean);
  const title = decodeURIComponent(segments[segments.length - 1] || 'Track').replace(DIRECT_AUDIO_EXT_RE, '');

  setCorsHeaders(res);
  res.writeHead(200, {
    'Content-Type': contentType.startsWith('audio/') ? contentType : (MIME_BY_EXT[ext] || 'audio/mpeg'),
    'Content-Length': String(arr.length),
    'X-Track-Title': encodeURIComponent(title),
    'Cache-Control': 'no-store',
  });
  res.end(arr);
}

async function handleAudioRequest(rawTarget, res) {
  const check = validateTargetUrl(rawTarget);
  if (!check.ok) {
    sendJson(res, 400, { error: check.error });
    return;
  }

  const normalizedUrl = check.parsed.toString();

  // Direct audio files (.mp3/.ogg/.wav/.m4a/.webm/.flac) proxy cleanly without yt-dlp
  if (DIRECT_AUDIO_EXT_RE.test(check.parsed.pathname)) {
    try {
      await handleDirectProxy(check.parsed, res);
    } catch {
      sendJson(res, 502, { error: 'Не удалось загрузить прямой аудиофайл через прокси.' });
    }
    return;
  }

  const ytdlp = discoverYtDlp();
  if (!ytdlp.available) {
    sendJson(res, 503, {
      error: 'yt-dlp не установлен. Выполните «npm run setup:yt» в папке проекта и перезапустите прокси.',
    });
    return;
  }

  cleanupCache();
  const cached = audioCache.get(normalizedUrl);
  if (cached && fs.existsSync(cached.filePath)) {
    streamCachedFile(res, cached);
    return;
  }

  // Format priority avoids needing ffmpeg (browsers decode m4a/aac, mp3 & webm/opus natively)
  const formatSelector = 'bestaudio[ext=m4a]/bestaudio[ext=mp3]/bestaudio[ext=webm]/bestaudio';

  let metaOut;
  try {
    metaOut = await runYtDlp(
      ytdlp,
      [
        '--no-playlist',
        '--playlist-items',
        '1',
        '--no-warnings',
        '--print',
        '%(title)s\n%(duration)s\n%(thumbnail)s',
        '-f',
        formatSelector,
        normalizedUrl,
      ],
      40_000,
    );
  } catch (err) {
    sendJson(res, 502, { error: formatYtDlpError(err instanceof Error ? err.message : String(err)) });
    return;
  }

  const lines = metaOut.split(/\r?\n/);
  const title = (lines[0] || 'Audio Track').trim();
  const duration = Number(lines[1]);
  const rawThumb = (lines[2] || '').trim();
  const thumbnail = rawThumb && /^https?:\/\//i.test(rawThumb) && rawThumb !== 'NA' ? rawThumb : '';
  if (Number.isFinite(duration) && duration > MAX_DURATION_SEC) {
    sendJson(res, 400, {
      error: `Трек слишком длинный (${Math.round(duration / 60)} мин). Максимум — 15 минут.`,
    });
    return;
  }

  const id = crypto.randomBytes(6).toString('hex');
  const tmpPrefix = `beatz-proxy-${id}`;
  const outTemplate = path.join(os.tmpdir(), `${tmpPrefix}.%(ext)s`);

  try {
    await runYtDlp(
      ytdlp,
      [
        '--no-playlist',
        '--playlist-items',
        '1',
        '--no-warnings',
        '--no-progress',
        '-f',
        formatSelector,
        '-o',
        outTemplate,
        normalizedUrl,
      ],
      90_000,
    );
  } catch (err) {
    sendJson(res, 502, { error: formatYtDlpError(err instanceof Error ? err.message : String(err)) });
    return;
  }

  // Locate finalized downloaded temp file
  const dirFiles = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith(`${tmpPrefix}.`) && !f.endsWith('.part'));
  if (dirFiles.length === 0) {
    sendJson(res, 502, { error: 'Аудиофайл не был создан после загрузки.' });
    return;
  }

  const filePath = path.join(os.tmpdir(), dirFiles[0]);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_BY_EXT[ext] || 'audio/mp4';

  const entry = {
    filePath,
    title,
    duration: Number.isFinite(duration) ? duration : 0,
    thumbnail,
    contentType,
    createdAt: Date.now(),
  };
  audioCache.set(normalizedUrl, entry);
  cleanupCache();
  streamCachedFile(res, entry);
}

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    setCorsHeaders(res);
    res.writeHead(204);
    res.end();
    return;
  }

  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);

  if (req.method === 'GET' && reqUrl.pathname === '/health') {
    const ytdlp = discoverYtDlp();
    sendJson(res, 200, {
      ok: true,
      ytdlp: {
        available: ytdlp.available,
        label: ytdlp.label,
        version: ytdlp.version,
      },
    });
    return;
  }

  if (req.method === 'GET' && reqUrl.pathname === '/api/audio') {
    const target = reqUrl.searchParams.get('url') || '';
    if (!target.trim()) {
      sendJson(res, 400, { error: 'Не передан параметр url.' });
      return;
    }
    void handleAudioRequest(target.trim(), res);
    return;
  }

  if (req.method === 'GET' && reqUrl.pathname === '/api/thumb') {
    const target = reqUrl.searchParams.get('url') || '';
    if (!target.trim()) {
      sendJson(res, 400, { error: 'Не передан параметр url.' });
      return;
    }
    void handleThumbProxy(target.trim(), res);
    return;
  }

  sendJson(res, 404, { error: 'Not found. Use GET /health, GET /api/audio?url=... or GET /api/thumb?url=...' });
});

server.listen(PORT, HOST, () => {
  const ytdlp = discoverYtDlp();
  console.log(`[beatz-proxy] Слушаю http://${HOST}:${PORT}`);
  if (ytdlp.available) {
    console.log(`[beatz-proxy] yt-dlp найден: ${ytdlp.label} (v${ytdlp.version})`);
  } else {
    console.log(`[beatz-proxy] ВНИМАНИЕ: yt-dlp не найден. Запустите «npm run setup:yt» для поддержки YouTube/SoundCloud.`);
  }
});

function shutdown() {
  for (const entry of audioCache.values()) {
    try {
      if (fs.existsSync(entry.filePath)) fs.unlinkSync(entry.filePath);
    } catch {
      // Ignore cleanup errors
    }
  }
  audioCache.clear();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
