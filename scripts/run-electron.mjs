/**
 * Electron launcher that is safe to use from IDE/agent terminals.
 *
 * Some tool environments (VS Code extensions, DeepSeek Harness, CI shells) export
 * `ELECTRON_RUN_AS_NODE=1`. Electron then starts as a plain Node.js process, so the
 * window never opens and `electron .` fails with "Cannot find module ..." or
 * "bad option: --no-sandbox". This launcher removes that variable for the child
 * process only and forwards all arguments.
 *
 * Usage:
 *   node scripts/run-electron.mjs                     # 打开桌面应用（apps/desktop）
 *   node scripts/run-electron.mjs --version           # 检查 Electron 版本
 *   node scripts/run-electron.mjs . --no-sandbox --disable-gpu   # 容器/调试
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const electronBinary = process.env.AEMB_ELECTRON_PATH || require('electron');
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const defaultApp = resolve(repoRoot, 'apps', 'desktop');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const args = process.argv.slice(2);
if (args.length === 0) args.push(defaultApp);

const child = spawn(electronBinary, args, {
  cwd: repoRoot,
  env,
  stdio: 'inherit',
  windowsHide: false,
});

child.on('error', (error) => {
  console.error('[run-electron] 无法启动 Electron：', error.message);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  if (signal) {
    console.error(`[run-electron] Electron 被信号终止：${signal}`);
    process.exit(1);
  }
  process.exit(code ?? 0);
});
