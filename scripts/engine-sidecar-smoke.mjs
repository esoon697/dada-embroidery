/**
 * Standalone sidecar smoke: drive the built Rust binary over NDJSON with
 * 1) the F1 empty-engine `generate` request and 2) the P5.4 running demo
 * `demo` request, validating both canonical plans.
 * Usage: npm run test:sidecar
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '../packages/core/dist/index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const binary =
  process.env.AEMB_ENGINE_BIN ||
  [
    join(root, 'engines', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
    join(root, 'engines', 'aemb-engine', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  ].find((candidate) => existsSync(candidate)) ||
  join(root, 'engines', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine');
if (!existsSync(binary)) {
  console.error(`[sidecar-smoke] binary missing: ${binary}. Run npm run build:engine.`);
  process.exit(1);
}
const generateRequest = JSON.parse(
  readFileSync(join(root, 'golden', 'requests', 'aemb-engine', 'F1-fill-square.generate.json'), 'utf8'),
);
const demoRequest = JSON.parse(
  readFileSync(join(root, 'golden', 'p5.4', 'requests', 'F9-running-demo-open.demo.json'), 'utf8'),
);

const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
const startedAt = performance.now();
let readyAt = 0;
let phase = 'generate';
let sentAt = 0;
let progressCount = 0;
let summary = { ok: true };
let finished = false;

const timer = setTimeout(() => {
  if (finished) return;
  console.error('[sidecar-smoke] timeout');
  child.kill();
  process.exit(2);
}, 15_000);

function finish(code, message) {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  reader.close();
  try {
    child.kill();
  } catch {
    // already gone
  }
  if (message) console.log(message);
  process.exit(code);
}

reader.on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    finish(1, `[sidecar-smoke] non-JSON line: ${line}`);
    return;
  }
  if (message.type === 'shutdownAck') {
    finish(0, `SIDECAR_SMOKE=${JSON.stringify(summary)}`);
    return;
  }
  if (message.type === 'ready') {
    readyAt = performance.now();
    const descriptor = message.descriptor;
    if (descriptor.engine.id !== core.AEMB_ENGINE_ID || descriptor.engine.version !== core.AEMB_ENGINE_VERSION) {
      finish(1, '[sidecar-smoke] engine identity mismatch');
      return;
    }
    if (descriptor.implementation !== 'production' || !Array.isArray(descriptor.stitchTypes) || descriptor.stitchTypes.length < 5) {
      finish(1, '[sidecar-smoke] production descriptor is not truthful');
      return;
    }
    if (!Array.isArray(descriptor.parameters) || descriptor.parameters.length === 0) {
      finish(1, '[sidecar-smoke] descriptor is missing parameter capabilities');
      return;
    }
    if (!Array.isArray(descriptor.demoAlgorithms) || !descriptor.demoAlgorithms.includes('running-polyline')) {
      finish(1, '[sidecar-smoke] descriptor is missing demoAlgorithms');
      return;
    }
    sentAt = performance.now();
    child.stdin.write(`${JSON.stringify(generateRequest)}\n`);
    return;
  }
  if (message.type === 'progress') {
    progressCount += 1;
    return;
  }
  if (message.type === 'error') {
    finish(1, `[sidecar-smoke] protocol error: ${JSON.stringify(message.error)}`);
    return;
  }
  if (message.type !== 'result') return;

  const checked = core.validateCanonicalStitchPlan(message.plan);
  if (!checked.ok) {
    finish(1, `[sidecar-smoke] invalid plan: ${JSON.stringify(checked.issues)}`);
    return;
  }
  if (phase === 'generate') {
    if (message.requestId !== generateRequest.requestId) {
      finish(1, '[sidecar-smoke] unexpected generate requestId');
      return;
    }
    if (message.plan.stitches.length === 0 || message.plan.statistics.normal === 0 || message.plan.partial !== false) {
      finish(1, '[sidecar-smoke] production generate plan is empty or partial');
      return;
    }
    if (message.plan.diagnostics.some((item) => item.code === 'engine-stub-no-stitches')) {
      finish(1, '[sidecar-smoke] production plan still reports the stub diagnostic');
      return;
    }
    summary = {
      ok: true,
      readyMs: Number((readyAt - startedAt).toFixed(2)),
      generateMs: Number((performance.now() - sentAt).toFixed(2)),
      progressCount,
      engine: message.plan.engine,
      inputDigest: message.plan.inputDigest,
      stitches: message.plan.stitches.length,
      normal: message.plan.statistics.normal,
      colorBlocks: message.plan.colorBlocks.length,
      diagnostic: message.plan.diagnostics[0]?.code ?? null,
    };
    phase = 'demo';
    sentAt = performance.now();
    child.stdin.write(`${JSON.stringify(demoRequest)}\n`);
    return;
  }

  if (message.requestId !== demoRequest.requestId) {
    finish(1, '[sidecar-smoke] unexpected demo requestId');
    return;
  }
  if (message.plan.stitches.length === 0 || message.plan.statistics.normal === 0) {
    finish(1, '[sidecar-smoke] demo plan has no stitches');
    return;
  }
  if (!message.plan.diagnostics.some((item) => item.code === 'demo-only-running-polyline')) {
    finish(1, '[sidecar-smoke] missing demo-only diagnostic');
    return;
  }
  summary = {
    ...summary,
    demoMs: Number((performance.now() - sentAt).toFixed(2)),
    demoStitches: message.plan.stitches.length,
    demoNormal: message.plan.statistics.normal,
    demoColorBlocks: message.plan.colorBlocks.length,
    demoDiagnostic: message.plan.diagnostics[0]?.code,
    progressCount,
  };
  child.stdin.write(`${JSON.stringify({ protocolVersion: 1, type: 'shutdown', requestId: 'smoke_shutdown' })}\n`);
});
child.on('error', (error) => finish(1, `[sidecar-smoke] spawn error: ${error.message}`));
child.on('exit', (code) => {
  if (!finished) finish(1, `[sidecar-smoke] sidecar exited early (${code})`);
});
