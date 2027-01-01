import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(root, 'node_modules', 'onnxruntime-web', 'dist');
const dstDir = join(root, 'public', 'ort');

// Current onnxruntime-web/webgpu selects the asyncify runtime for both WebGPU and WASM fallback.
const FILES = [
  'ort-wasm-simd-threaded.asyncify.mjs',
  'ort-wasm-simd-threaded.asyncify.wasm',
];

if (!existsSync(srcDir)) {
  console.warn('[copyOrtWasm] onnxruntime-web/dist not found; skipping WASM copy.');
  process.exit(0);
}

mkdirSync(dstDir, { recursive: true });
// Remove any stale runtime files not in FILES so dist/ort/ stays minimal for GitHub Pages.
for (const existing of readdirSync(dstDir)) {
  if (!FILES.includes(existing)) {
    rmSync(join(dstDir, existing), { force: true });
  }
}

for (const file of FILES) {
  const from = join(srcDir, file);
  const to = join(dstDir, file);
  if (!existsSync(from)) {
    throw new Error(`[copyOrtWasm] Missing required runtime asset: ${from}`);
  }
  const needCopy = !existsSync(to) || statSync(from).size !== statSync(to).size;
  if (needCopy) {
    copyFileSync(from, to);
    console.log(`[copyOrtWasm] Copied ${file}`);
  }
}
