/**
 * Regenerate the P5.3 Golden Corpus.
 *
 * Inputs are deterministic project documents. Two kinds of expectations are
 * frozen:
 *  - legacy-builtin baseline: exact current TypeScript Builtin output (the
 *    migration oracle; algorithms must not change until Rust passes golden).
 *  - aemb-engine stub plan: exact output of the P5.3 empty Rust sidecar for
 *    canonical requests (structural/protocol regression, not an algorithm).
 *
 * Usage: npm run build:engine && npm run golden:update
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '../packages/core/dist/index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const goldenDir = join(root, 'golden');
const binary =
  [
    join(root, 'engines', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
    join(root, 'engines', 'aemb-engine', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  ].find((candidate) => existsSync(candidate)) ||
  join(root, 'engines', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine');
const FIXED_TIME = '2026-01-01T00:00:00.000Z';
const TARGET_ENGINE = { id: core.AEMB_ENGINE_ID, version: core.AEMB_ENGINE_VERSION };

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function makeDocs(name = 'Golden fixture', canvasMm = 120) {
  const design = core.createDesignDocument({ widthMm: canvasMm, heightMm: canvasMm }, name);
  design.metadata.createdAt = FIXED_TIME;
  design.metadata.modifiedAt = FIXED_TIME;
  const embroidery = core.createEmbroideryDocument();
  return { design, embroidery };
}

function ring(x, y, w, h) {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

function addPath(design, { id, name, rings, fillColor, zOrder = 0, openContours = false }) {
  const pathObject = {
    id,
    type: 'path',
    name,
    rings,
    ...(openContours ? { openContours: true } : {}),
    fillColor,
    visible: true,
    locked: false,
    zOrder,
    sourceRef: { kind: 'manual', tool: 'golden-corpus' },
    createdAt: FIXED_TIME,
    updatedAt: FIXED_TIME,
  };
  design.objects.push(pathObject);
  return pathObject;
}

function addEmbroidery(embroidery, { id, designObjectId, threadColorId, stitchType, sequence, parameters = {}, extra = {} }) {
  const object = {
    id,
    designObjectId,
    stitchType,
    threadColorId,
    parameters: { ...core.DEFAULT_PARAMETERS, ...parameters },
    sequence,
    status: 'ready',
    ...extra,
  };
  embroidery.objects.push(object);
  return object;
}

function fixture(id, title, purpose, docs, extra = {}) {
  return {
    schemaVersion: 1,
    id,
    title,
    purpose,
    input: { design: docs.design, embroidery: docs.embroidery },
    ...extra,
  };
}

function buildFill() {
  const docs = makeDocs('F1 fill square');
  addPath(docs.design, { id: 'obj_f1_square', name: '60 mm square', rings: [ring(20, 20, 40, 40)], fillColor: '#c62828' });
  addEmbroidery(docs.embroidery, {
    id: 'emb_f1_red',
    designObjectId: 'obj_f1_square',
    threadColorId: 'th_red',
    stitchType: 'fill',
    sequence: 0,
    parameters: { densityMm: 0.4, angleDeg: 45, underlay: 'edge' },
  });
  return fixture('F1-fill-square', 'Single red fill square', 'Minimal fill loop, underlay and source mapping', docs, {
    tags: ['fill', 'single-color', 'basic'],
  });
}

function buildTwoColors() {
  const docs = makeDocs('F2 two colors with hole');
  addPath(docs.design, {
    id: 'obj_f2_red',
    name: 'Red base',
    rings: [ring(20, 20, 50, 50)],
    fillColor: '#c62828',
    zOrder: 1,
  });
  addPath(docs.design, {
    id: 'obj_f2_blue',
    name: 'Blue ring with hole',
    rings: [ring(40, 35, 40, 40), ring(52, 47, 16, 16)],
    fillColor: '#1565c0',
    zOrder: 0,
  });
  addEmbroidery(docs.embroidery, {
    id: 'emb_f2_red',
    designObjectId: 'obj_f2_red',
    threadColorId: 'th_red',
    stitchType: 'fill',
    sequence: 0,
    parameters: { densityMm: 0.5, angleDeg: 0, underlay: 'edge' },
  });
  addEmbroidery(docs.embroidery, {
    id: 'emb_f2_blue',
    designObjectId: 'obj_f2_blue',
    threadColorId: 'th_blue',
    stitchType: 'tatami',
    sequence: 1,
    parameters: { densityMm: 0.5, angleDeg: 90, underlay: 'zigzag' },
  });
  return fixture('F2-two-colors-hole', 'Two colors, overlap, z-order differs from sequence', 'Color blocks, color changes, holes, sequence vs zOrder', docs, {
    tags: ['fill', 'tatami', 'multi-color', 'hole', 'overlap'],
  });
}

function buildSatin() {
  const docs = makeDocs('F3 satin column');
  addPath(docs.design, { id: 'obj_f3_band', name: '8×40 mm band', rings: [ring(50, 20, 8, 40)], fillColor: '#2e7d32' });
  addEmbroidery(docs.embroidery, {
    id: 'emb_f3_green',
    designObjectId: 'obj_f3_band',
    threadColorId: 'th_green',
    stitchType: 'satin',
    sequence: 0,
    parameters: { satinSpacingMm: 0.45, densityMm: 0.4, angleDeg: 45, underlay: 'center', pullCompensationMm: 0.2 },
  });
  return fixture('F3-satin-band', 'Narrow satin band', 'Satin station/column capability and lean/pull mapping', docs, {
    tags: ['satin', 'narrow'],
  });
}

function buildRunningOpen() {
  const docs = makeDocs('F4 running open polyline');
  addPath(docs.design, {
    id: 'obj_f4_line',
    name: 'Open polyline',
    rings: [
      [
        { x: 20, y: 20 },
        { x: 50, y: 30 },
        { x: 80, y: 25 },
        { x: 100, y: 50 },
      ],
    ],
    fillColor: '#6a1b9a',
    zOrder: 0,
    openContours: true,
  });
  addEmbroidery(docs.embroidery, {
    id: 'emb_f4_running',
    designObjectId: 'obj_f4_line',
    threadColorId: 'th_purple',
    stitchType: 'running',
    sequence: 0,
    parameters: { runningStitchLengthMm: 2.5, underlay: 'none' },
  });
  return fixture('F4-running-open', 'Open running polyline', 'Open contour must not be closed automatically', docs, {
    tags: ['running', 'open-contour'],
  });
}

function buildCustomColor() {
  const docs = makeDocs('F5 custom thread color');
  docs.embroidery.threadPalette.push({ id: 'th_custom_teal', name: 'Custom Teal', hex: '#12ab9f', catalog: '' });
  addPath(docs.design, { id: 'obj_f5_square', name: 'Custom teal square', rings: [ring(25, 25, 30, 30)], fillColor: '#12ab9f' });
  addEmbroidery(docs.embroidery, {
    id: 'emb_f5_custom',
    designObjectId: 'obj_f5_square',
    threadColorId: 'th_custom_teal',
    stitchType: 'fill',
    sequence: 0,
    parameters: { densityMm: 0.4, angleDeg: 30 },
  });
  return fixture('F5-custom-color', 'Custom thread outside the built-in palette', 'Custom threadColorId must be preserved without rewriting the palette', docs, {
    tags: ['fill', 'custom-color'],
  });
}

function buildUnsupported() {
  const docs = makeDocs('F6 unsupported density');
  addPath(docs.design, { id: 'obj_f6_square', name: 'Dense square', rings: [ring(20, 20, 30, 30)], fillColor: '#ef6c00' });
  addEmbroidery(docs.embroidery, {
    id: 'emb_f6_orange',
    designObjectId: 'obj_f6_square',
    threadColorId: 'th_orange',
    stitchType: 'fill',
    sequence: 0,
    parameters: { densityMm: 5 },
  });
  return fixture('F6-unsupported-density', 'Unsupported density value', 'Validation must reject out-of-range parameters explicitly', docs, {
    tags: ['invalid', 'capability'],
    expect: { valid: false, validationErrorCodes: ['unsupported-density'] },
  });
}

function buildTrimStop() {
  const docs = makeDocs('F8 trim and stop');
  addPath(docs.design, { id: 'obj_f8_a', name: 'Square A', rings: [ring(15, 15, 20, 20)], fillColor: '#c62828' });
  addPath(docs.design, { id: 'obj_f8_b', name: 'Square B', rings: [ring(45, 15, 20, 20)], fillColor: '#c62828' });
  addEmbroidery(docs.embroidery, {
    id: 'emb_f8_a',
    designObjectId: 'obj_f8_a',
    threadColorId: 'th_red',
    stitchType: 'fill',
    sequence: 0,
    parameters: { densityMm: 0.6, angleDeg: 0 },
    extra: { trimBefore: true, trimAfter: true },
  });
  addEmbroidery(docs.embroidery, {
    id: 'emb_f8_b',
    designObjectId: 'obj_f8_b',
    threadColorId: 'th_red',
    stitchType: 'fill',
    sequence: 1,
    parameters: { densityMm: 0.6, angleDeg: 0 },
    extra: {
      trimBefore: false,
      stopAfter: true,
      startPoint: { x: 40, y: 40 },
      endPoint: { x: 100, y: 100 },
    },
  });
  return fixture('F8-trim-stop', 'Same-thread trim/stop and anchors', 'trim / stop / jump event mapping and same-thread block splitting', docs, {
    tags: ['fill', 'trim', 'stop', 'events'],
  });
}

function demoRunningParams(extra = {}) {
  return {
    pullCompensationMm: 0,
    underlay: 'none',
    runningStitchLengthMm: 2.5,
    maxStitchLengthMm: 7,
    ...extra,
  };
}

function buildRunningDemoOpen() {
  const docs = makeDocs('P5.4 demo running open');
  addPath(docs.design, {
    id: 'obj_demo_open',
    name: 'Open polyline',
    rings: [
      [
        { x: 20, y: 20 },
        { x: 50, y: 30 },
        { x: 80, y: 25 },
        { x: 100, y: 50 },
      ],
    ],
    fillColor: '#c62828',
    zOrder: 0,
    openContours: true,
  });
  addEmbroidery(docs.embroidery, {
    id: 'emb_demo_open',
    designObjectId: 'obj_demo_open',
    threadColorId: 'th_red',
    stitchType: 'running',
    sequence: 0,
    parameters: demoRunningParams(),
  });
  return fixture('F9-running-demo-open', 'Open running polyline (demo parity)', 'Minimal Rust running demo vs Builtin on an open polyline', docs, {
    tags: ['p5.4', 'running', 'demo', 'open-contour'],
  });
}

function buildRunningDemoClosed() {
  const docs = makeDocs('P5.4 demo running closed');
  addPath(docs.design, {
    id: 'obj_demo_closed',
    name: 'Closed rectangle',
    rings: [ring(20, 20, 30, 20)],
    fillColor: '#1565c0',
    zOrder: 0,
  });
  addEmbroidery(docs.embroidery, {
    id: 'emb_demo_closed',
    designObjectId: 'obj_demo_closed',
    threadColorId: 'th_blue',
    stitchType: 'running',
    sequence: 0,
    parameters: demoRunningParams(),
  });
  return fixture('F10-running-demo-closed', 'Closed running ring (demo parity)', 'Closed ring resampling and return-to-start parity', docs, {
    tags: ['p5.4', 'running', 'demo', 'closed-contour'],
  });
}

function buildRunningDemoMulti() {
  const docs = makeDocs('P5.4 demo running multi');
  addPath(docs.design, {
    id: 'obj_demo_a',
    name: 'Open line A',
    rings: [
      [
        { x: 15, y: 15 },
        { x: 35, y: 25 },
        { x: 55, y: 15 },
      ],
    ],
    fillColor: '#c62828',
    zOrder: 0,
    openContours: true,
  });
  addPath(docs.design, {
    id: 'obj_demo_b',
    name: 'Closed square B',
    rings: [ring(60, 40, 20, 20)],
    fillColor: '#c62828',
    zOrder: 1,
  });
  addPath(docs.design, {
    id: 'obj_demo_c',
    name: 'Open line C',
    rings: [
      [
        { x: 20, y: 70 },
        { x: 50, y: 80 },
        { x: 90, y: 70 },
      ],
    ],
    fillColor: '#1565c0',
    zOrder: 2,
    openContours: true,
  });
  addEmbroidery(docs.embroidery, {
    id: 'emb_demo_a',
    designObjectId: 'obj_demo_a',
    threadColorId: 'th_red',
    stitchType: 'running',
    sequence: 0,
    parameters: demoRunningParams({ runningStitchLengthMm: 2 }),
  });
  addEmbroidery(docs.embroidery, {
    id: 'emb_demo_b',
    designObjectId: 'obj_demo_b',
    threadColorId: 'th_red',
    stitchType: 'running',
    sequence: 1,
    parameters: demoRunningParams({ runningStitchLengthMm: 2 }),
    extra: {
      trimBefore: true,
      stopAfter: true,
      startPoint: { x: 55, y: 40 },
      endPoint: { x: 110, y: 90 },
    },
  });
  addEmbroidery(docs.embroidery, {
    id: 'emb_demo_c',
    designObjectId: 'obj_demo_c',
    threadColorId: 'th_blue',
    stitchType: 'running',
    sequence: 2,
    parameters: demoRunningParams({ runningStitchLengthMm: 2 }),
    extra: { trimBefore: true },
  });
  return fixture('F11-running-demo-multi', 'Multi-object running (demo parity)', 'Same-thread trim, color change, stop, anchors and multiple source objects', docs, {
    tags: ['p5.4', 'running', 'demo', 'multi-object', 'events'],
  });
}

function buildBeanOpen() {
  const docs = makeDocs('P5.6 bean open');
  addPath(docs.design, {
    id: 'obj_bean_open',
    name: 'Bean open line',
    rings: [
      [
        { x: 20, y: 20 },
        { x: 60, y: 30 },
        { x: 100, y: 20 },
      ],
    ],
    fillColor: '#c62828',
    zOrder: 0,
    openContours: true,
  });
  addEmbroidery(docs.embroidery, {
    id: 'emb_bean_open',
    designObjectId: 'obj_bean_open',
    threadColorId: 'th_red',
    stitchType: 'bean',
    sequence: 0,
    parameters: { pullCompensationMm: 0, underlay: 'none', runningStitchLengthMm: 2.5, maxStitchLengthMm: 7 },
  });
  return fixture('F12-bean-open', 'Bean stitch on open polyline', 'Triple-pass bean stitch along an open path', docs, {
    tags: ['p5.6', 'bean', 'open-contour'],
  });
}

function buildBeanClosed() {
  const docs = makeDocs('P5.6 bean closed');
  addPath(docs.design, {
    id: 'obj_bean_closed',
    name: 'Bean closed square',
    rings: [ring(20, 20, 20, 20)],
    fillColor: '#1565c0',
    zOrder: 0,
  });
  addEmbroidery(docs.embroidery, {
    id: 'emb_bean_closed',
    designObjectId: 'obj_bean_closed',
    threadColorId: 'th_blue',
    stitchType: 'bean',
    sequence: 0,
    parameters: { pullCompensationMm: 0, underlay: 'none', runningStitchLengthMm: 2, maxStitchLengthMm: 7 },
  });
  return fixture('F13-bean-closed', 'Bean stitch on closed shape', 'Triple-pass bean stitch along a closed ring', docs, {
    tags: ['p5.6', 'bean', 'closed-contour'],
  });
}

function buildUnderlayCenter() {
  const docs = makeDocs('P5.6 fill center underlay');
  addPath(docs.design, {
    id: 'obj_underlay_center',
    name: 'Fill square with center underlay',
    rings: [ring(40, 40, 20, 20)],
    fillColor: '#2e7d32',
    zOrder: 0,
  });
  addEmbroidery(docs.embroidery, {
    id: 'emb_underlay_center',
    designObjectId: 'obj_underlay_center',
    threadColorId: 'th_green',
    stitchType: 'fill',
    sequence: 0,
    parameters: {
      densityMm: 0.5,
      angleDeg: 45,
      underlay: 'center',
      pullCompensationMm: 0,
      runningStitchLengthMm: 2.5,
      maxStitchLengthMm: 7,
    },
  });
  return fixture('F14-fill-underlay-center', 'Fill with center underlay', 'Basic center underlay must produce stitches through the shape center', docs, {
    tags: ['p5.6', 'fill', 'underlay'],
  });
}

function buildColorGroupOrder() {
  const docs = makeDocs('P5.7 color group order');
  const specs = [
    ['obj_a', 10, 10, 'th_red', 0],
    ['obj_b', 30, 10, 'th_blue', 1],
    ['obj_c', 50, 10, 'th_red', 2],
    ['obj_d', 70, 10, 'th_blue', 3],
  ];
  for (const [id, x, y, thread, sequence] of specs) {
    addPath(docs.design, { id, name: id, rings: [ring(x, y, 10, 10)], fillColor: '#c62828', zOrder: 0 });
    addEmbroidery(docs.embroidery, {
      id: `emb_${id}`,
      designObjectId: id,
      threadColorId: thread,
      stitchType: 'fill',
      sequence,
      parameters: { densityMm: 0.6, angleDeg: 0, underlay: 'none', pullCompensationMm: 0 },
    });
  }
  return fixture('F15-color-group-order', 'Color grouping and object ordering', 'Alternating colors are grouped by first-occurrence color order while preserving determinism', docs, {
    tags: ['p5.7', 'ordering', 'color'],
  });
}

function buildDensityWarning() {
  const docs = makeDocs('P5.7 density warning');
  addPath(docs.design, { id: 'obj_dense', name: 'Dense square', rings: [ring(20, 20, 20, 20)], fillColor: '#c62828', zOrder: 0 });
  addEmbroidery(docs.embroidery, {
    id: 'emb_dense',
    designObjectId: 'obj_dense',
    threadColorId: 'th_red',
    stitchType: 'fill',
    sequence: 0,
    parameters: { densityMm: 1.5, angleDeg: 0, underlay: 'none', pullCompensationMm: 0 },
  });
  return fixture('F16-density-warning', 'Density outside recommended range', 'Engine emits density-out-of-recommended-range while still producing a valid plan', docs, {
    tags: ['p5.7', 'density', 'quality'],
  });
}

function buildUnderpathTravel() {
  const docs = makeDocs('P5.7 underpath travel');
  addPath(docs.design, { id: 'obj_travel_a', name: 'Travel A', rings: [ring(10, 10, 40, 10)], fillColor: '#c62828', zOrder: 0 });
  addPath(docs.design, { id: 'obj_travel_b', name: 'Travel B', rings: [ring(5, 19, 20, 16)], fillColor: '#c62828', zOrder: 0 });
  addEmbroidery(docs.embroidery, {
    id: 'emb_travel_a',
    designObjectId: 'obj_travel_a',
    threadColorId: 'th_red',
    stitchType: 'fill',
    sequence: 0,
    parameters: { densityMm: 1.0, angleDeg: 0, underlay: 'none', pullCompensationMm: 0 },
  });
  addEmbroidery(docs.embroidery, {
    id: 'emb_travel_b',
    designObjectId: 'obj_travel_b',
    threadColorId: 'th_red',
    stitchType: 'fill',
    sequence: 1,
    parameters: { densityMm: 1.0, angleDeg: 0, underlay: 'none', pullCompensationMm: 0 },
    extra: { trimBefore: false },
  });
  return fixture('F17-underpath-travel', 'Hidden underpath travel between same-thread objects', 'Same-thread travel inside previous/next shapes uses underlay-role underpath instead of trim+jump', docs, {
    tags: ['p5.7', 'travel', 'underpath'],
  });
}

function buildScale(n) {  const cols = Math.ceil(Math.sqrt(n));
  const canvas = cols * 9 + 12;
  const docs = makeDocs(`F7 scale ${n}`, canvas);
  for (let index = 0; index < n; index += 1) {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const id = `obj_f7_${index}`;
    addPath(docs.design, {
      id,
      name: `Square ${index}`,
      rings: [ring(6 + col * 9, 6 + row * 9, 6, 6)],
      fillColor: '#c62828',
      zOrder: index,
    });
    addEmbroidery(docs.embroidery, {
      id: `emb_f7_${index}`,
      designObjectId: id,
      threadColorId: 'th_red',
      stitchType: 'fill',
      sequence: index,
      parameters: { densityMm: 0.5, angleDeg: 45, underlay: 'none' },
    });
  }
  return fixture(`F7-scale-${n}`, `Scale corpus: ${n} fill squares`, 'Performance and envelope-size scaling', docs, {
    tags: ['scale', 'fill'],
    summaryOnlyBaseline: true,
  });
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function canonicalRequest(fx, requestId, type = 'generate') {
  const snapshot = core.normalizeStitchInput({
    design: fx.input.design,
    embroidery: fx.input.embroidery,
    engine: TARGET_ENGINE,
  });
  const inputDigest = core.computeStitchInputDigestFromSnapshot(snapshot);
  const validation = core.validateEngineGenerateInput({ inputDigest, snapshot });
  if (!validation.ok) throw new Error(`Canonical input invalid for ${fx.id}: ${JSON.stringify(validation.issues)}`);
  return {
    protocolVersion: core.ENGINE_PROTOCOL_VERSION,
    type,
    requestId,
    input: { inputDigest, snapshot },
  };
}

function legacyBaseline(fx, adapter) {
  const cloned = JSON.parse(JSON.stringify(fx.input));
  const validation = adapter.validateInput({ design: cloned.design, embroidery: cloned.embroidery });
  if (!validation.ok) {
    return {
      schemaVersion: 1,
      fixtureId: fx.id,
      engine: { id: core.BUILTIN_ENGINE_ID, version: core.BUILTIN_ENGINE_VERSION },
      valid: false,
      validation,
    };
  }
  const run = core.digitize({ design: cloned.design, embroidery: cloned.embroidery });
  const base = {
    schemaVersion: 1,
    fixtureId: fx.id,
    engine: { id: core.BUILTIN_ENGINE_ID, version: core.BUILTIN_ENGINE_VERSION },
    valid: true,
    validation,
    inputDigest: run.meta.inputDigest,
    fingerprint: run.meta.fingerprint,
    paramsHash: run.meta.paramsHash,
    stats: run.stats,
    colorBlocks: run.colorBlocks,
    warnings: run.warnings,
    stitchDigest: core.fnv1a64(core.canonicalJson(run.stitches)),
    stitchCount: run.stitches.length,
  };
  if (!fx.summaryOnlyBaseline) base.stitches = run.stitches;
  return base;
}

function runStubEngine(requests) {
  if (!existsSync(binary)) {
    throw new Error(`Rust sidecar not built at ${binary}. Run "npm run build:engine" first.`);
  }
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let stderr = '';
    let ready = false;
    let index = 0;
    let currentRequestId = null;
    let settled = false;
    const plans = new Map();
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    const finish = (error) => {
      if (settled) return;
      settled = true;
      reader.close();
      try {
        child.kill();
      } catch {
        // already gone
      }
      if (error) rejectPromise(error);
      else resolvePromise(plans);
    };
    const write = (value) => child.stdin.write(`${JSON.stringify(value)}\n`);
    const sendNext = () => {
      if (index >= requests.length) {
        write({ protocolVersion: 1, type: 'shutdown', requestId: 'golden_shutdown' });
        return;
      }
      currentRequestId = requests[index].requestId;
      write(requests[index]);
    };
    reader.on('line', (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch (error) {
        finish(new Error(`aemb-engine emitted non-JSON line: ${line}`));
        return;
      }
      if (!ready) {
        if (message.type !== 'ready') {
          finish(new Error(`aemb-engine did not start with ready: ${line}`));
          return;
        }
        ready = true;
        sendNext();
        return;
      }
      if (message.type === 'progress') return;
      if (message.type === 'result' && message.requestId === currentRequestId) {
        plans.set(message.requestId, message.plan);
        index += 1;
        sendNext();
        return;
      }
      if (message.type === 'error') {
        finish(new Error(`aemb-engine returned error: ${JSON.stringify(message.error)}`));
        return;
      }
      if (message.type === 'shutdownAck') {
        finish();
        return;
      }
    });
    child.on('error', (error) => finish(error));
    child.on('exit', (code) => {
      if (!settled) finish(new Error(`aemb-engine exited ${code}: ${stderr}`));
    });
  });
}

const fixtures = [
  buildFill(),
  buildTwoColors(),
  buildSatin(),
  buildRunningOpen(),
  buildCustomColor(),
  buildUnsupported(),
  buildScale(16),
  buildScale(64),
  buildScale(144),
  buildTrimStop(),
];

const adapter = new core.BuiltinDigitizerAdapter();

for (const dir of ['inputs', 'expected/legacy-builtin', 'expected/aemb-engine', 'requests/aemb-engine']) {
  rmSync(join(goldenDir, dir), { recursive: true, force: true });
  mkdirSync(join(goldenDir, dir), { recursive: true });
}

const validFixtures = fixtures.filter((fx) => !fx.expect || fx.expect.valid !== false);
const requests = [];
for (const fx of validFixtures) {
  const requestId = `golden_${fx.id}`;
  const request = canonicalRequest(fx, requestId);
  requests.push(request);
  writeJson(join(goldenDir, 'requests', 'aemb-engine', `${fx.id}.generate.json`), request);
}
const stubPlans = await runStubEngine(requests);

const manifest = {
  schemaVersion: 1,
  description:
    'P5.3 golden corpus: deterministic project inputs, frozen legacy TypeScript Builtin baselines and aemb-engine production plans.',
  legacyEngine: { id: core.BUILTIN_ENGINE_ID, version: core.BUILTIN_ENGINE_VERSION },
  targetEngine: TARGET_ENGINE,
  fixtures: [],
};

for (const fx of validFixtures) {
  if (stubPlans.size === 0) throw new Error('No stub plans produced.');
}
const planByRequest = stubPlans;

for (const fx of fixtures) {
  writeJson(join(goldenDir, 'inputs', `${fx.id}.json`), fx);
  const baseline = legacyBaseline(fx, adapter);
  writeJson(join(goldenDir, 'expected', 'legacy-builtin', `${fx.id}.json`), baseline);
  const valid = !fx.expect || fx.expect.valid !== false;
  const entry = {
    id: fx.id,
    title: fx.title,
    purpose: fx.purpose,
    tags: fx.tags ?? [],
    valid,
    input: `inputs/${fx.id}.json`,
    legacyBaseline: `expected/legacy-builtin/${fx.id}.json`,
  };
  if (valid) {
    const requestId = `golden_${fx.id}`;
    const plan = planByRequest.get(requestId);
    if (!plan) throw new Error(`No stub plan for ${fx.id}`);
    const checked = core.validateCanonicalStitchPlan(plan);
    if (!checked.ok) throw new Error(`Stub plan for ${fx.id} failed contract: ${JSON.stringify(checked.issues)}`);
    const requestPath = `requests/aemb-engine/${fx.id}.generate.json`;
    const planPath = `expected/aemb-engine/${fx.id}.plan.json`;
    writeJson(join(goldenDir, planPath), plan);
    entry.request = requestPath;
    entry.stubPlan = planPath;
  }
  manifest.fixtures.push(entry);
}
writeJson(join(goldenDir, 'manifest.json'), manifest);

// ---------------------------------------------------------------------------
// P5.4 minimal running-stitch demo parity corpus
// ---------------------------------------------------------------------------
const p54Dir = join(goldenDir, 'p5.4');
for (const dir of ['inputs', 'expected-legacy', 'expected-rust', 'requests']) {
  rmSync(join(p54Dir, dir), { recursive: true, force: true });
  mkdirSync(join(p54Dir, dir), { recursive: true });
}
const demoFixtures = [buildRunningDemoOpen(), buildRunningDemoClosed(), buildRunningDemoMulti()];
const demoRequests = demoFixtures.map((fx) => canonicalRequest(fx, `golden_${fx.id}`, 'demo'));
const demoPlans = await runStubEngine(demoRequests);
const p54Manifest = {
  schemaVersion: 1,
  description:
    'P5.4 Builtin-vs-Rust parity corpus for the explicit non-production running-polyline demo. pullCompensationMm=0, underlay=none.',
  legacyEngine: { id: core.BUILTIN_ENGINE_ID, version: core.BUILTIN_ENGINE_VERSION },
  targetEngine: TARGET_ENGINE,
  demoAlgorithm: 'running-polyline',
  fixtures: [],
};
for (const fx of demoFixtures) {
  writeJson(join(p54Dir, 'inputs', `${fx.id}.json`), fx);
  const baseline = legacyBaseline(fx, adapter);
  if (!baseline.valid) throw new Error(`P5.4 fixture ${fx.id} is invalid: ${JSON.stringify(baseline.validation)}`);
  writeJson(join(p54Dir, 'expected-legacy', `${fx.id}.json`), baseline);
  const requestId = `golden_${fx.id}`;
  const request = demoRequests.find((item) => item.requestId === requestId);
  writeJson(join(p54Dir, 'requests', `${fx.id}.demo.json`), request);
  const plan = demoPlans.get(requestId);
  if (!plan) throw new Error(`No Rust demo plan for ${fx.id}`);
  const checked = core.validateCanonicalStitchPlan(plan);
  if (!checked.ok) throw new Error(`Rust demo plan for ${fx.id} failed contract: ${JSON.stringify(checked.issues)}`);
  writeJson(join(p54Dir, 'expected-rust', `${fx.id}.plan.json`), plan);
  p54Manifest.fixtures.push({
    id: fx.id,
    title: fx.title,
    purpose: fx.purpose,
    tags: fx.tags ?? [],
    input: `inputs/${fx.id}.json`,
    legacyBaseline: `expected-legacy/${fx.id}.json`,
    request: `requests/${fx.id}.demo.json`,
    rustPlan: `expected-rust/${fx.id}.plan.json`,
  });
}
writeJson(join(p54Dir, 'manifest.json'), p54Manifest);
console.log(`[golden] wrote ${demoFixtures.length} P5.4 demo parity fixtures into ${p54Dir}`);

// ---------------------------------------------------------------------------
// P5.6 basic stitch corpus: bean stitch + center underlay (production engine)
// ---------------------------------------------------------------------------
const p56Dir = join(goldenDir, 'p5.6');
for (const dir of ['inputs', 'expected-rust', 'requests', 'expected-legacy']) {
  rmSync(join(p56Dir, dir), { recursive: true, force: true });
  mkdirSync(join(p56Dir, dir), { recursive: true });
}
const basicFixtures = [buildBeanOpen(), buildBeanClosed(), buildUnderlayCenter()];
const basicRequests = basicFixtures.map((fx) => canonicalRequest(fx, `golden_${fx.id}`, 'generate'));
const basicPlans = await runStubEngine(basicRequests);
const p56Manifest = {
  schemaVersion: 1,
  description:
    'P5.6 basic stitch corpus: bean stitch (open/closed) and fill center underlay generated by the production Rust pipeline.',
  legacyEngine: { id: core.BUILTIN_ENGINE_ID, version: core.BUILTIN_ENGINE_VERSION },
  targetEngine: TARGET_ENGINE,
  fixtures: [],
};
for (const fx of basicFixtures) {
  writeJson(join(p56Dir, 'inputs', `${fx.id}.json`), fx);
  const requestId = `golden_${fx.id}`;
  const request = basicRequests.find((item) => item.requestId === requestId);
  writeJson(join(p56Dir, 'requests', `${fx.id}.generate.json`), request);
  const plan = basicPlans.get(requestId);
  if (!plan) throw new Error(`No Rust production plan for ${fx.id}`);
  const checked = core.validateCanonicalStitchPlan(plan);
  if (!checked.ok) throw new Error(`Rust plan for ${fx.id} failed contract: ${JSON.stringify(checked.issues)}`);
  writeJson(join(p56Dir, 'expected-rust', `${fx.id}.plan.json`), plan);
  const entry = {
    id: fx.id,
    title: fx.title,
    purpose: fx.purpose,
    tags: fx.tags ?? [],
    input: `inputs/${fx.id}.json`,
    request: `requests/${fx.id}.generate.json`,
    rustPlan: `expected-rust/${fx.id}.plan.json`,
  };
  // Bean has no Builtin reference; center-underlay fill keeps a legacy
  // baseline so tests can compare top-role stitches and document the fix.
  if (fx.id !== 'F12-bean-open' && fx.id !== 'F13-bean-closed') {
    const baseline = legacyBaseline(fx, adapter);
    if (!baseline.valid) throw new Error(`P5.6 fixture ${fx.id} invalid: ${JSON.stringify(baseline.validation)}`);
    writeJson(join(p56Dir, 'expected-legacy', `${fx.id}.json`), baseline);
    entry.legacyBaseline = `expected-legacy/${fx.id}.json`;
  }
  p56Manifest.fixtures.push(entry);
}
writeJson(join(p56Dir, 'manifest.json'), p56Manifest);
console.log(`[golden] wrote ${basicFixtures.length} P5.6 basic stitch fixtures into ${p56Dir}`);

// ---------------------------------------------------------------------------
// P5.7 global planner / optimization corpus
// ---------------------------------------------------------------------------
const p57Dir = join(goldenDir, 'p5.7');
for (const dir of ['inputs', 'expected-rust', 'requests']) {
  rmSync(join(p57Dir, dir), { recursive: true, force: true });
  mkdirSync(join(p57Dir, dir), { recursive: true });
}
const plannerFixtures = [buildColorGroupOrder(), buildDensityWarning(), buildUnderpathTravel()];
const plannerRequests = plannerFixtures.map((fx) => canonicalRequest(fx, `golden_${fx.id}`, 'generate'));
const plannerPlans = await runStubEngine(plannerRequests);
const p57Manifest = {
  schemaVersion: 1,
  description:
    'P5.7 global planning corpus: object/color ordering, density warning and hidden underpath travel generated by the production Rust pipeline.',
  targetEngine: TARGET_ENGINE,
  fixtures: [],
};
for (const fx of plannerFixtures) {
  writeJson(join(p57Dir, 'inputs', `${fx.id}.json`), fx);
  const requestId = `golden_${fx.id}`;
  const request = plannerRequests.find((item) => item.requestId === requestId);
  writeJson(join(p57Dir, 'requests', `${fx.id}.generate.json`), request);
  const plan = plannerPlans.get(requestId);
  if (!plan) throw new Error(`No Rust planner plan for ${fx.id}`);
  const checked = core.validateCanonicalStitchPlan(plan);
  if (!checked.ok) throw new Error(`Rust plan for ${fx.id} failed contract: ${JSON.stringify(checked.issues)}`);
  writeJson(join(p57Dir, 'expected-rust', `${fx.id}.plan.json`), plan);
  p57Manifest.fixtures.push({
    id: fx.id,
    title: fx.title,
    purpose: fx.purpose,
    tags: fx.tags ?? [],
    input: `inputs/${fx.id}.json`,
    request: `requests/${fx.id}.generate.json`,
    rustPlan: `expected-rust/${fx.id}.plan.json`,
  });
}
writeJson(join(p57Dir, 'manifest.json'), p57Manifest);
console.log(`[golden] wrote ${plannerFixtures.length} P5.7 planner fixtures into ${p57Dir}`);

const byteSummary = fixtures.map((fx) => `${fx.id}:${legacyBaselineSummary(fx)}`).join(', ');
console.log(`[golden] wrote ${fixtures.length} fixtures (${validFixtures.length} valid) into ${goldenDir}`);
console.log(`[golden] ${byteSummary}`);

function legacyBaselineSummary(fx) {
  const file = join(goldenDir, 'expected', 'legacy-builtin', `${fx.id}.json`);
  return existsSync(file) ? 'ok' : 'missing';
}
