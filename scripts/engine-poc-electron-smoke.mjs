/**
 * Electron PoC smoke: launch the isolated engine-poc entry, execute the
 * renderer -> preload -> main -> Rust sidecar roundtrip and assert the result.
 * Usage: npm run build:engine && npm run build:electron --workspace @aemb/desktop && npm run test:engine-poc
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const electronBinary = process.env.AEMB_ELECTRON_PATH || require('electron');
const entry = join(root, 'apps', 'desktop', 'dist-electron', 'engine-poc.js');
const fixture = join(root, 'golden', 'inputs', 'F1-fill-square.json');
const demoFixture = join(root, 'golden', 'p5.4', 'inputs', 'F9-running-demo-open.json');
const sidecar =
  [
    join(root, 'engines', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
    join(root, 'engines', 'aemb-engine', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  ].find((candidate) => existsSync(candidate)) ||
  join(root, 'engines', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine');
for (const [label, file] of [
  ['Electron PoC bundle', entry],
  ['F1 fixture', fixture],
  ['P5.4 demo fixture', demoFixture],
  ['Rust sidecar', sidecar],
]) {
  if (!existsSync(file)) {
    console.error(`[engine-poc-smoke] missing ${label}: ${file}`);
    process.exit(1);
  }
}

const env = {
  ...process.env,
  AEMB_ENGINE_POC_SMOKE: '1',
  AEMB_ENGINE_POC_FIXTURE: fixture,
  AEMB_ENGINE_POC_DEMO_FIXTURE: demoFixture,
  AEMB_ENGINE_BIN: sidecar,
};
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electronBinary, ['--disable-gpu', entry], {
  cwd: root,
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
let stdout = '';
let stderr = '';
let finished = false;
const timer = setTimeout(() => {
  if (finished) return;
  console.error('[engine-poc-smoke] timeout');
  try {
    child.kill();
  } catch {
    // already gone
  }
  process.exit(2);
}, 45_000);

child.stdout.on('data', (chunk) => {
  stdout += chunk.toString();
  process.stdout.write(chunk);
});
child.stderr.on('data', (chunk) => {
  stderr += chunk.toString();
});

child.on('error', (error) => {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  console.error(`[engine-poc-smoke] spawn error: ${error.message}`);
  process.exit(1);
});

child.on('exit', (code) => {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  const line = stdout.split(/\r?\n/).find((item) => item.startsWith('AEMB_ENGINE_POC_RESULT='));
  if (!line) {
    console.error(`[engine-poc-smoke] no result line. exit=${code}\n${stderr.slice(-3000)}`);
    process.exit(1);
  }
  let result;
  try {
    result = JSON.parse(line.slice('AEMB_ENGINE_POC_RESULT='.length));
  } catch (error) {
    console.error(`[engine-poc-smoke] invalid result JSON: ${error.message}`);
    process.exit(1);
  }
  const summary = {
    ok: Boolean(result.ok),
    exitCode: code,
    implementation: result.health?.data?.implementation,
    engine: result.generated?.plan?.engine,
    requestId: result.generated?.run?.requestId,
    stitches: result.generated?.plan?.stitches?.length,
    diagnostic: result.generated?.plan?.diagnostics?.[0]?.code,
    demoStitches: result.demo?.plan?.stitches?.length,
    demoDiagnostic: result.demo?.plan?.diagnostics?.[0]?.code,
    unsupportedCode: result.unsupported?.error?.code,
    invalidCode: result.invalid?.error?.code,
    progressCount: result.progressCount,
  };
  console.log(`ENGINE_POC_SMOKE=${JSON.stringify(summary)}`);
  if (!result.ok || code !== 0) {
    console.error(`[engine-poc-smoke] failed. stderr tail:\n${stderr.slice(-2000)}`);
    process.exit(1);
  }
  process.exit(0);
});
