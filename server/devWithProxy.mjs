import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const isWin = process.platform === 'win32';

const proxyProc = spawn(process.execPath, [path.join(__dirname, 'audioProxy.mjs')], {
  cwd: rootDir,
  stdio: 'inherit',
});

const viteProc = spawn(isWin ? 'npm.cmd' : 'npm', ['run', 'dev'], {
  cwd: rootDir,
  stdio: 'inherit',
  shell: isWin,
});

function stopAll() {
  if (!proxyProc.killed) proxyProc.kill('SIGTERM');
  if (!viteProc.killed) viteProc.kill('SIGTERM');
  setTimeout(() => process.exit(0), 600).unref();
}

proxyProc.on('exit', (code) => {
  if (code && code !== 0) console.error(`[dev:yt] proxy завершился с кодом ${code}`);
});

viteProc.on('exit', (code) => {
  if (!proxyProc.killed) proxyProc.kill('SIGTERM');
  process.exit(code ?? 0);
});

process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);
