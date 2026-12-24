/**
 * P5.3 benchmark harness: legacy Builtin digitize time vs aemb-engine empty
 * sidecar envelope overhead on the same golden fixtures. This measures the
 * boundary/process cost, NOT algorithm quality (the Rust engine has none yet).
 */
import { spawn, spawnSync } from 'node:child_process';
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
  console.error(`[bench] missing sidecar binary: ${binary}. Run npm run build:engine first.`);
  process.exit(1);
}

const round = (value) => Number(value.toFixed(3));
const clone = (value) => JSON.parse(JSON.stringify(value));

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

class LineQueue {
  constructor() {
    this.lines = [];
    this.waiters = [];
    this.closed = false;
  }
  push(line) {
    if (this.waiters.length > 0) this.waiters.shift().resolve(line);
    else this.lines.push(line);
  }
  close() {
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) waiter.reject(new Error('sidecar stdout closed'));
  }
  next(timeoutMs = 5000) {
    if (this.lines.length > 0) return Promise.resolve(this.lines.shift());
    if (this.closed) return Promise.reject(new Error('sidecar stdout closed'));
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        rejectPromise(new Error('sidecar response timeout'));
      }, timeoutMs);
      const waiter = {
        resolve: (line) => {
          clearTimeout(timer);
          resolvePromise(line);
        },
        reject: (error) => {
          clearTimeout(timer);
          rejectPromise(error);
        },
      };
      this.waiters.push(waiter);
    });
  }
}

async function startEngine() {
  const startedAt = performance.now();
  const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const queue = new LineQueue();
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  reader.on('line', (line) => queue.push(line));
  reader.on('close', () => queue.close());
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  child.on('exit', () => queue.close());
  const ready = JSON.parse(await queue.next(5000));
  if (ready.type !== 'ready') throw new Error(`expected ready, got ${JSON.stringify(ready)} (${stderr})`);
  return { child, queue, reader, readyMs: performance.now() - startedAt };
}

function stopEngine(engine) {
  try {
    engine.child.kill();
  } catch {
    // already gone
  }
  engine.reader.close();
}

async function gracefulStop(engine) {
  try {
    engine.child.stdin.write(`${JSON.stringify({ protocolVersion: 1, type: 'shutdown', requestId: 'bench_shutdown' })}\n`);
    const ack = JSON.parse(await engine.queue.next(2000));
    if (ack.type !== 'shutdownAck') throw new Error(`unexpected shutdown response ${JSON.stringify(ack)}`);
    await new Promise((resolvePromise) => {
      const timer = setTimeout(resolvePromise, 1000);
      engine.child.once('exit', () => {
        clearTimeout(timer);
        resolvePromise();
      });
    });
  } catch {
    // force stop below
  }
  stopEngine(engine);
}

async function generateRtt(engine, request) {
  const startedAt = performance.now();
  engine.child.stdin.write(`${JSON.stringify(request)}\n`);
  for (;;) {
    const message = JSON.parse(await engine.queue.next(10_000));
    if (message.type === 'progress') continue;
    if (message.type === 'error') throw new Error(`generate error: ${JSON.stringify(message.error)}`);
    if (message.type === 'result' && message.requestId === request.requestId) {
      return { elapsedMs: performance.now() - startedAt, plan: message.plan };
    }
  }
}

async function pingRtt(engine, id) {
  const startedAt = performance.now();
  engine.child.stdin.write(`${JSON.stringify({ protocolVersion: 1, type: 'ping', requestId: id })}\n`);
  for (;;) {
    const message = JSON.parse(await engine.queue.next(5000));
    if (message.type === 'pong' && message.requestId === id) return performance.now() - startedAt;
  }
}

function readRssKb(pid) {
  try {
    if (process.platform === 'win32') {
      const result = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
      const match = result.stdout.match(/"([^"]+)","(\d+)","[^"]*","\d+","([\d.,]+)\s*K"/);
      if (match) return Number(match[3].replace(/[.,]/g, ''));
    } else if (process.platform === 'linux') {
      const status = readFileSync(`/proc/${pid}/status`, 'utf8');
      const match = status.match(/VmRSS:\s+(\d+)\s+kB/);
      if (match) return Number(match[1]);
    } else {
      const result = spawnSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' });
      const value = Number(result.stdout.trim());
      if (Number.isFinite(value)) return value;
    }
  } catch {
    // optional metric
  }
  return null;
}

function benchmarkBuiltinAt(inputPath, iterations = 7) {
  const fixture = JSON.parse(readFileSync(inputPath, 'utf8'));
  const times = [];
  let stitches = 0;
  for (let i = 0; i < 2; i += 1) {
    const copy = clone(fixture.input);
    core.digitize({ design: copy.design, embroidery: copy.embroidery });
  }
  for (let i = 0; i < iterations; i += 1) {
    const copy = clone(fixture.input);
    const startedAt = performance.now();
    const run = core.digitize({ design: copy.design, embroidery: copy.embroidery });
    times.push(performance.now() - startedAt);
    stitches = run.stitches.length;
  }
  return {
    p50Ms: round(percentile(times, 50)),
    p95Ms: round(percentile(times, 95)),
    stitches,
  };
}

function benchmarkBuiltin(fixtureId, iterations = 7) {
  return benchmarkBuiltinAt(join(root, 'golden', 'inputs', `${fixtureId}.json`), iterations);
}

const requestIds = {
  'F1-fill-square': 'bench_F1',
  'F7-scale-64': 'bench_F7_64',
  'F7-scale-144': 'bench_F7_144',
};
const rawRequests = Object.fromEntries(
  Object.entries(requestIds).map(([fixtureId, requestId]) => {
    const request = JSON.parse(
      readFileSync(join(root, 'golden', 'requests', 'aemb-engine', `${fixtureId}.generate.json`), 'utf8'),
    );
    request.requestId = requestId;
    return [fixtureId, request];
  }),
);
const payloadBytes = Object.fromEntries(
  Object.entries(rawRequests).map(([fixtureId, request]) => [fixtureId, Buffer.byteLength(JSON.stringify(request), 'utf8')]),
);

// 1) Builtin legacy baseline timings (same fixtures).
const builtin = {};
for (const fixtureId of Object.keys(requestIds)) {
  builtin[fixtureId] = benchmarkBuiltin(fixtureId);
}

// 2) Sidecar cold start (spawn -> ready).
const coldStart = [];
for (let i = 0; i < 7; i += 1) {
  const engine = await startEngine();
  coldStart.push(engine.readyMs);
  await gracefulStop(engine);
}

// 3) Warm sidecar: ping + generate RTT on the same golden requests.
const engine = await startEngine();
const pingTimes = [];
for (let i = 0; i < 30; i += 1) pingTimes.push(await pingRtt(engine, `bench_ping_${i}`));
const generate = {};
for (const [fixtureId, request] of Object.entries(rawRequests)) {
  const iterations = fixtureId === 'F1-fill-square' ? 20 : 10;
  await generateRtt(engine, { ...request, requestId: `${requestIds[fixtureId]}_warm` });
  const times = [];
  for (let i = 0; i < iterations; i += 1) {
    times.push((await generateRtt(engine, { ...request, requestId: `${requestIds[fixtureId]}_${i}` })).elapsedMs);
  }
  generate[fixtureId] = {
    p50Ms: round(percentile(times, 50)),
    p95Ms: round(percentile(times, 95)),
    payloadBytes: payloadBytes[fixtureId],
  };
}

// 4) P5.4 minimal running demo vs Builtin on the same parity fixtures.
const p54Dir = join(root, 'golden', 'p5.4');
const p54Manifest = JSON.parse(readFileSync(join(p54Dir, 'manifest.json'), 'utf8'));
const demo = {};
for (const fixture of p54Manifest.fixtures) {
  const inputPath = join(p54Dir, fixture.input);
  const baseline = JSON.parse(readFileSync(join(p54Dir, fixture.legacyBaseline), 'utf8'));
  const request = JSON.parse(readFileSync(join(p54Dir, fixture.request), 'utf8'));
  const builtin = benchmarkBuiltinAt(inputPath, 7);
  const warm = await generateRtt(engine, { ...request, requestId: `bench_demo_${fixture.id}_warm` });
  const times = [];
  let lastPlan = warm.plan;
  for (let i = 0; i < 15; i += 1) {
    const outcome = await generateRtt(engine, { ...request, requestId: `bench_demo_${fixture.id}_${i}` });
    times.push(outcome.elapsedMs);
    lastPlan = outcome.plan;
  }
  const parity =
    core.canonicalJson(lastPlan.stitches) === core.canonicalJson(baseline.stitches) &&
    core.canonicalJson(lastPlan.colorBlocks) === core.canonicalJson(baseline.colorBlocks) &&
    core.canonicalJson(lastPlan.statistics) === core.canonicalJson(baseline.stats);
  demo[fixture.id] = {
    builtin,
    sidecar: {
      p50Ms: round(percentile(times, 50)),
      p95Ms: round(percentile(times, 95)),
      payloadBytes: Buffer.byteLength(JSON.stringify(request), 'utf8'),
      stitches: lastPlan.stitches.length,
    },
    parity,
  };
}

// 5) P5.6 production basic stitches vs Builtin (F1-F5/F8) and new bean/center-underlay fixtures.
const basic = {};
const goldenManifest = JSON.parse(readFileSync(join(root, 'golden', 'manifest.json'), 'utf8'));
const basicIds = ['F1-fill-square', 'F2-two-colors-hole', 'F3-satin-band', 'F4-running-open', 'F5-custom-color', 'F8-trim-stop'];
for (const fixtureId of basicIds) {
  const fixture = goldenManifest.fixtures.find((item) => item.id === fixtureId);
  const request = JSON.parse(readFileSync(join(root, 'golden', fixture.request), 'utf8'));
  const expected = JSON.parse(readFileSync(join(root, 'golden', fixture.stubPlan), 'utf8'));
  const builtinPerf = benchmarkBuiltinAt(join(root, 'golden', fixture.input), 7);
  await generateRtt(engine, { ...request, requestId: `bench_prod_${fixtureId}_warm` });
  const times = [];
  let lastPlan = null;
  for (let i = 0; i < 12; i += 1) {
    const outcome = await generateRtt(engine, { ...request, requestId: `bench_prod_${fixtureId}_${i}` });
    times.push(outcome.elapsedMs);
    lastPlan = outcome.plan;
  }
  const parity = core.canonicalJson(lastPlan) === core.canonicalJson(expected);
  const summary = lastPlan.diagnostics.find((item) => item.code === 'planner-summary');
  basic[fixtureId] = {
    builtin: builtinPerf,
    sidecar: {
      p50Ms: round(percentile(times, 50)),
      p95Ms: round(percentile(times, 95)),
      payloadBytes: Buffer.byteLength(JSON.stringify(request), 'utf8'),
      stitches: lastPlan.stitches.length,
      normal: lastPlan.statistics.normal,
      underlay: lastPlan.stitches.filter((stitch) => stitch.role === 'underlay').length,
    },
    parity,
    optimization: summary?.details ?? null,
  };
}

const p56Dir = join(root, 'golden', 'p5.6');
const p56Manifest = JSON.parse(readFileSync(join(p56Dir, 'manifest.json'), 'utf8'));
const p56 = {};
for (const fixture of p56Manifest.fixtures) {
  const request = JSON.parse(readFileSync(join(p56Dir, fixture.request), 'utf8'));
  const expected = JSON.parse(readFileSync(join(p56Dir, fixture.rustPlan), 'utf8'));
  await generateRtt(engine, { ...request, requestId: `bench_p56_${fixture.id}_warm` });
  const times = [];
  let lastPlan = null;
  for (let i = 0; i < 12; i += 1) {
    const outcome = await generateRtt(engine, { ...request, requestId: `bench_p56_${fixture.id}_${i}` });
    times.push(outcome.elapsedMs);
    lastPlan = outcome.plan;
  }
  p56[fixture.id] = {
    sidecar: {
      p50Ms: round(percentile(times, 50)),
      p95Ms: round(percentile(times, 95)),
      payloadBytes: Buffer.byteLength(JSON.stringify(request), 'utf8'),
      stitches: lastPlan.stitches.length,
      normal: lastPlan.statistics.normal,
      underlay: lastPlan.stitches.filter((stitch) => stitch.role === 'underlay').length,
    },
    parity: core.canonicalJson(lastPlan) === core.canonicalJson(expected),
  };
}

const p57Dir = join(root, 'golden', 'p5.7');
const p57Manifest = JSON.parse(readFileSync(join(p57Dir, 'manifest.json'), 'utf8'));
const p57 = {};
for (const fixture of p57Manifest.fixtures) {
  const request = JSON.parse(readFileSync(join(p57Dir, fixture.request), 'utf8'));
  const expected = JSON.parse(readFileSync(join(p57Dir, fixture.rustPlan), 'utf8'));
  await generateRtt(engine, { ...request, requestId: `bench_p57_${fixture.id}_warm` });
  const times = [];
  let lastPlan = null;
  for (let i = 0; i < 12; i += 1) {
    const outcome = await generateRtt(engine, { ...request, requestId: `bench_p57_${fixture.id}_${i}` });
    times.push(outcome.elapsedMs);
    lastPlan = outcome.plan;
  }
  p57[fixture.id] = {
    sidecar: {
      p50Ms: round(percentile(times, 50)),
      p95Ms: round(percentile(times, 95)),
      payloadBytes: Buffer.byteLength(JSON.stringify(request), 'utf8'),
      stitches: lastPlan.stitches.length,
      normal: lastPlan.statistics.normal,
      trims: lastPlan.statistics.trim,
      jumps: lastPlan.statistics.jump,
      colorChanges: lastPlan.statistics.colorChanges,
    },
    parity: core.canonicalJson(lastPlan) === core.canonicalJson(expected),
  };
}

const rssKb = readRssKb(engine.child.pid);
const sidecarPid = engine.child.pid;
await gracefulStop(engine);

const report = {
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  sidecarPid,
  builtinDigitize: builtin,
  sidecar: {
    coldStartMs: { p50Ms: round(percentile(coldStart, 50)), p95Ms: round(percentile(coldStart, 95)) },
    pingRttMs: { p50Ms: round(percentile(pingTimes, 50)), p95Ms: round(percentile(pingTimes, 95)) },
    generate,
    rssKb,
  },
  demo,
  basic,
  p56,
  p57,
};
console.log(`BENCH_RESULT=${JSON.stringify(report)}`);
