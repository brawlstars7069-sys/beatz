import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_DIR = path.join(__dirname, 'bin');
const IS_WIN = process.platform === 'win32';
const TARGET_FILE = path.join(BIN_DIR, IS_WIN ? 'yt-dlp.exe' : 'yt-dlp');
const DOWNLOAD_URL = IS_WIN
  ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'
  : process.platform === 'darwin'
    ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos'
    : 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';

function probe(cmd, args) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', timeout: 8000, windowsHide: true });
  if (res.status === 0 && res.stdout && res.stdout.trim()) {
    return res.stdout.trim().split(/\r?\n/)[0];
  }
  return null;
}

function findExisting() {
  const checks = [
    ...(process.env.YTDLP_PATH ? [{ cmd: process.env.YTDLP_PATH, args: ['--version'], label: process.env.YTDLP_PATH }] : []),
    { cmd: TARGET_FILE, args: ['--version'], label: TARGET_FILE },
    { cmd: 'yt-dlp', args: ['--version'], label: 'yt-dlp (PATH)' },
    { cmd: 'py', args: ['-m', 'yt_dlp', '--version'], label: 'py -m yt_dlp' },
    { cmd: 'python3', args: ['-m', 'yt_dlp', '--version'], label: 'python3 -m yt_dlp' },
    { cmd: 'python', args: ['-m', 'yt_dlp', '--version'], label: 'python -m yt_dlp' },
  ];
  for (const c of checks) {
    if (c.cmd === TARGET_FILE && !fs.existsSync(TARGET_FILE)) continue;
    const ver = probe(c.cmd, c.args);
    if (ver) return { label: c.label, version: ver };
  }
  return null;
}

async function main() {
  const existing = findExisting();
  if (existing) {
    console.log(`[setup:yt] yt-dlp уже доступен: ${existing.label} (v${existing.version})`);
    return;
  }

  console.log(`[setup:yt] Скачиваю официальный standalone yt-dlp с GitHub Releases...`);
  console.log(`[setup:yt] URL: ${DOWNLOAD_URL}`);

  const res = await fetch(DOWNLOAD_URL, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`Не удалось скачать yt-dlp: HTTP ${res.status} ${res.statusText}`);
  }

  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length < 500_000) {
    throw new Error(`Скачанный файл подозрительно мал (${bytes.length} байт).`);
  }

  fs.mkdirSync(BIN_DIR, { recursive: true });
  fs.writeFileSync(TARGET_FILE, bytes);
  if (!IS_WIN) {
    fs.chmodSync(TARGET_FILE, 0o755);
  }

  const version = probe(TARGET_FILE, ['--version']);
  if (!version) {
    throw new Error('Файл скачан, но проверка «yt-dlp --version» завершилась ошибкой.');
  }

  console.log(`[setup:yt] Готово! Установлен yt-dlp v${version} -> ${TARGET_FILE}`);
  console.log(`[setup:yt] Теперь запустите: npm run dev:yt (игра + прокси) или npm run proxy (только прокси).`);
}

main().catch((err) => {
  console.error('[setup:yt] Ошибка:', err instanceof Error ? err.message : err);
  process.exit(1);
});
