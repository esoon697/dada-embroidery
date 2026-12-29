/**
 * Run from the repository root with node scripts/measure.mjs.
 * Add --regions to inspect the two-region update example instead of timing.
 * Add --sequence to time the batch style and sewing previews at different object counts.
 * Add --rework to compare a one-object change with and without cached runs.
 * Add --inspection for point queries and playback frames.
 * Add --ai-queue for the number of job records sent to the workspace during 500 simulated requests.
 * No network, UI, project I/O or generated files.
 */
import { build } from 'esbuild';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const root = fileURLToPath(new URL('../', import.meta.url));
const compiled = await build({
  stdin: {
    resolveDir: root,
    contents: [
      "export { digitize, DigitizeObjectCache, createPathObject, createEmbroideryObject, rasterToObjects, createEmptyProject, createBaseStitchPlan, createStitchEditingState, moveStitches, finalStitchDigest } from './packages/core/src/index.ts'",
      "export { buildStitchOverlay, createOverlayRenderer } from './apps/desktop/src/lib/stitchOverlay.ts'",
      "export { buildStitchIndex } from './apps/desktop/src/lib/stitchIndex.ts'",
      "export { AiJobCoordinator } from './apps/desktop/src/application/AiJobCoordinator.ts'",
      "export { planObjectStyle } from './apps/desktop/src/application/ObjectStyleService.ts'",
      "export { sequenceInput, planSequence } from './apps/desktop/src/application/SequenceService.ts'",
      "export { dragPreview } from './apps/desktop/src/lib/designDrag.ts'",
      "export { createLightweightSnapshot, cloneProjectLight, restoreLightweightSnapshot, createProjectVersion } from './apps/desktop/src/application/HistoryService.ts'",
      "export { applyArtworkCommit } from './apps/desktop/src/application/ArtworkCommitService.ts'",
      "export { planCreationHandoff } from './apps/desktop/src/application/CreationHandoffService.ts'",
    ].join(';'),
  },
  bundle: true, write: false, platform: 'node', format: 'esm',
});
const api = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].contents).toString('base64'));

function inspectRegionUpdate() {
  function trace(redWidth) {
    const data = new Uint8ClampedArray(128 * 128 * 4).fill(255);
    for (const [left, size, color] of [[6, redWidth, [255, 0, 0]], [70, 40, [0, 0, 255]]]) {
      for (let x = left; x < left + size; x++) {
        for (let y = 10; y < 10 + size; y++) data.set(color, 4 * (y * 128 + x));
      }
    }
    return api.rasterToObjects({ width: 128, height: 128, data }, {
      assetId: 'ast_test', canvasWidthMm: 120, canvasHeightMm: 120, maxColors: 2,
    }).objects;
  }
  const project = api.createEmptyProject({ id: 'prj_demo', name: 'Test', widthMm: 120, heightMm: 120, appVersion: '0.2.0' });
  const base = { sourceId: 'src_demo', sourceName: 'Test', candidateRevisionId: 'r0', mode: 'append', objects: trace(48) };
  const first = api.applyArtworkCommit(project, base).project;
  first.embroidery.objects[0].parameters.angleDeg = 73;
  first.embroidery.objects[0].manuallyEdited = true;
  const handoff = api.planCreationHandoff(first, { id: base.sourceId, adopted: null, candidate: { objects: base.objects } });
  const update = api.applyArtworkCommit(first, { ...base, mode: 'update', confirmManual: true, objects: trace(36), candidateRevisionId: 'r1' });
  const summary = p => p.design.objects.map(obj => {
    const e = p.embroidery.objects.find(entry => entry.designObjectId === obj.id);
    return { region: obj.sourceRef.regionKey, color: obj.fillColor, thread: e.threadColorId, angle: e.parameters.angleDeg, manual: !!e.manuallyEdited };
  });
  console.log(JSON.stringify({ handoffIfAdoptedNull: handoff.mode, manualAffected: update.preview.manualAffected,
    before: summary(first), afterConfirmation: summary(update.project) }, null, 2));
}
if (process.argv.includes('--ai-queue')) {
  const coordinator = new api.AiJobCoordinator({ concurrency: 2, retainCompleted: false });
  let updates = 0, records = 0;
  const unsubscribe = coordinator.subscribe(jobs => { updates++; records += jobs.length; });
  const requests = 500;
  for (let i = 0; i < requests; i++) {
    const outcome = await coordinator.submit({
      id: 'job' + i, projectId: 'p', sessionId: 's', candidateId: 'c' + i, requestDigest: 'd' + i,
      providerId: 'synthetic', modelId: 'test', supportsCancellation: true,
      run: async (_signal, progress) => {
        progress(1);
        return { outputType: 'raster', outputs: [], providerId: 'synthetic', modelId: 'test', synthetic: true, createdAt: '' };
      },
    });
    if (outcome.job.status !== 'completed') throw Error('Simulated request failed');
  }
  unsubscribe();
  console.log({ requests, updates, records, retained: coordinator.getJobs().length });
} else if (process.argv.includes('--regions')) {
  inspectRegionUpdate();
} else if (process.argv.includes('--rework')) {
  measureRework();
} else {
  measureCosts();
}

function measureRework() {
  const readings = [];
  for (const n of [100, 400]) {
    const cols = Math.sqrt(n);
    const project = api.createEmptyProject({ id: 'grid', name: 'Grid', appVersion: '0.2.0',
      widthMm: cols * 12, heightMm: cols * 12 });
    for (let i = 0; i < n; i++) {
      const x = (i % cols) * 12 + 6, y = Math.floor(i / cols) * 12 + 6;
      const color = project.embroidery.threadPalette[i % 6];
      const ring = Array.from({ length: 64 }, (_, j) => {
        const a = 2 * Math.PI * j / 64;
        return { x: x + 5 * Math.cos(a), y: y + 5 * Math.sin(a) };
      });
      const path = api.createPathObject({ name: String(i), fillColor: color.hex, zOrder: i,
        sourceRef: { kind: 'manual', tool: 'test' }, rings: [ring] });
      project.design.objects.push(path);
      project.embroidery.objects.push(api.createEmbroideryObject(path.id, color.id, 'fill', i));
    }
    const cache = new api.DigitizeObjectCache();
    api.digitize(project, { objectCache: cache });
    const full = [], reused = [];
    let records;
    for (let j = 0; j < 8; j++) {
      project.embroidery.objects[n / 2].parameters.angleDeg = j % 2 ? 31 : 56;
      function run(times, objectCache) {
        const start = performance.now();
        const result = api.digitize(project, { objectCache });
        if (j) times.push(+(performance.now() - start).toFixed(2));
        records = result.stitches.length;
        return JSON.stringify([result.stitches, result.colorBlocks, result.stats, result.warnings]);
      }
      const cold = () => run(full, undefined);
      const warm = () => run(reused, cache);
      if (j % 2 ? warm() !== cold() : cold() !== warm()) throw new Error('Different plans');
      if (cache.reused < n - 2) throw new Error('Unexpected cache miss');
    }
    const median = times => [...times].sort((a, b) => a - b)[3];
    readings.push({ objects: n, records, reusedObjects: cache.reused, fullMs: full, reusedMs: reused,
      fullMedianMs: median(full), reusedMedianMs: median(reused) });
  }
  console.log(JSON.stringify({ node: process.version, cpu: cpus()[0]?.model, samples: 7, readings }, null, 2));
}

function measureCosts() {
  const readings = [];
  function measure(task, size, fn) {
    const expected = fn();
    const ms = [];
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      const value = fn();
      ms.push(performance.now() - start);
      if (value !== expected) throw new Error('Unstable result for ' + task);
    }
    ms.sort((a, b) => a - b);
    readings.push({ task, size, medianMs: +ms[2].toFixed(2), minMs: +ms[0].toFixed(2), maxMs: +ms[4].toFixed(2) });
  }

  if (process.argv.includes('--inspection')) {
    for (const n of [10000, 100000]) {
      const project = api.createEmptyProject({ id: 'frames', name: 'Frames', widthMm: 120, heightMm: 120, appVersion: '1' });
      const rows = Array.from({ length: n }, (_, i) => ({
        id: 's' + i, kind: 'normal', role: 'top', x: 10 + (Math.floor(i / 100) % 2 ? 99 - i % 100 : i % 100),
        y: 10 + Math.floor(i / 100) / 10,
      }));
      project.stitches = rows;
      project.colorBlocks = [{ index: 0, startStitch: 0, endStitch: n - 1, threadColorId: 'th_red', stitchCount: n }];
      const targets = Array.from({ length: 32 }, (_, i) => rows[(i * 3317) % n]);
      const index = api.buildStitchIndex(rows);
      const selected = new Set();
      measure('buildIndex', n, () => api.buildStitchIndex(rows).byId.size);
      measure('scan32', n, () => targets.reduce((hits, p) => {
        let best, radius = 0.3;
        for (const row of rows) {
          const d = Math.hypot(p.x - row.x, p.y - row.y);
          if (d <= radius) { radius = d; best = row; }
        }
        return hits + Number(best === p);
      }, 0));
      measure('indexed32', n, () => targets.filter(p => index.nearest(p, 0.3, selected) === p).length);
      measure('visibleHandles', n, () => index.visible({ minX: 40, minY: 10, maxX: 70, maxY: 40 }, selected).length);
      const renderer = api.createOverlayRenderer(project, 'thread');
      renderer();
      const limit = n - 117;
      const count = model => model.blocks.reduce((sum, b) => sum + b.threadPath.length, 0);
      if (count(renderer({ limit })) !== count(api.buildStitchOverlay(project, 'thread', { limit }))) throw Error('Playback mismatch');
      measure('rebuildThreadPrefix', n, () => count(api.buildStitchOverlay(project, 'thread', { limit })));
      measure('cachedThreadPrefix', n, () => count(renderer({ limit })));
    }
    console.log(JSON.stringify({ node: process.version, cpu: cpus()[0]?.model, samples: 5, warmups: 1, readings }, null, 2));
    return;
  }
  if (process.argv.includes('--sequence')) {
    for (const n of [100, 500, 1000, 2000]) {
      const project = api.createEmptyProject({ id: 'grid', name: 'Grid', appVersion: '0.2.0', widthMm: 120, heightMm: 120 });
      const ids = [];
      for (let i = 0; i < n; i++) {
        const x = (i % 50) * 2 + 5, y = Math.floor(i / 50) * 2 + 5;
        const color = project.embroidery.threadPalette[i % 6];
        const path = api.createPathObject({ name: String(i), fillColor: color.hex, zOrder: i, sourceRef: { kind: 'manual', tool: 'test' },
          rings: [[{ x, y }, { x: x + 1, y }, { x: x + 1, y: y + 1 }, { x, y: y + 1 }]] });
        ids.push(path.id);
        project.design.objects.push(path);
        project.embroidery.objects.push(api.createEmbroideryObject(path.id, color.id, 'fill', i));
      }
      measure('planObjectStyle', n, () => api.planObjectStyle(project, ids, { stitchType: 'running' }, ['running']).changes.size);
      measure('sequenceInput', n, () => api.sequenceInput(project).paths.size);
      const input = api.sequenceInput(project);
      measure('planSequence', n, () => {
        const result = api.planSequence(input);
        if (result.after.changes !== 5 || result.ids.length !== n) throw new Error('Unexpected sequence');
        return result.after.distance;
      });
    }
    console.log(JSON.stringify({ node: process.version, cpu: cpus()[0]?.model, samples: 5, warmups: 1, readings }, null, 2));
    return;
  }
  for (const n of [512, 1024, 2048]) {
    const data = new Uint8ClampedArray(n * n * 4).fill(255);
    const palette = [[28, 99, 95], [215, 83, 81], [233, 182, 63], [125, 63, 101], [54, 113, 179], [78, 159, 110]];
    for (let y = n / 8; y < n * 7 / 8; y++) {
      for (let x = n / 8; x < n * 7 / 8; x++) {
        const index = Math.floor((x - n / 8) * 4 / n) + (y < n / 2 ? 0 : 3);
        data.set(palette[index], 4 * (y * n + x));
      }
    }
    const raster = { width: n, height: n, data };
    measure('rasterToObjects', n, () => {
      const result = api.rasterToObjects(raster, {
        assetId: 'ast_bench', canvasWidthMm: 120, canvasHeightMm: 120,
        crop: { x: 0, y: 0, width: 1, height: 1 }, maxColors: 8, simplifyTolerancePx: 0.57,
        quantize: { removeBackground: true, backgroundTolerance: 18 },
      });
      if (result.objects.length !== 6) throw new Error('Expected six regions');
      return result.objects.length;
    });
  }
  for (const n of [10000, 50000, 100000]) {
    const project = api.createEmptyProject({ id: 'prj_bench', name: 'Bench', appVersion: '0.2.0', widthMm: 120, heightMm: 120 });
    const stitches = Array.from({ length: n }, (_, i) => ({
      x: 10 + (Math.floor(i / 100) % 2 ? 99 - i % 100 : i % 100),
      y: 10 + Math.floor(i / 100) / 10,
      kind: 'normal', role: 'top', sourceObjectId: 'obj_bench',
    }));
    const colorBlocks = [{ index: 0, threadColorId: project.embroidery.threadPalette[0].id, startStitch: 0, endStitch: n - 1, stitchCount: n }];
    const plan = { id: 'plan_bench', projectId: project.manifest.id, inputDigest: 'sample', fingerprint: 'sample',
      engine: { id: 'synthetic', version: '1' }, createdAt: '2026-12-22T00:00:00.000Z' };
    const editing = api.createStitchEditingState(api.createBaseStitchPlan({ plan, stitches, colorBlocks }));
    const doc = editing.finalDocument;
    Object.assign(project, { stitchEditing: editing, stitches: doc.stitches, colorBlocks: doc.colorBlocks });
    const object = {
      id: 'obj_bench', type: 'path', locked: false,
      rings: [Array.from({ length: 1000 }, (_, i) => ({
        x: 60 + 30 * Math.cos(i * Math.PI / 500),
        y: 60 + 30 * Math.sin(i * Math.PI / 500),
      }))],
    };
    project.design.objects.push(object);
    const drag = { object, pointerId: 1, start: { x: 60, y: 60 } };
    const point = { x: 64, y: 62 };
    // Isolate geometry work. DOM painting, pointer-up history and engine jobs are excluded.
    measure('oldDragProjectCloneOnly', n, () => structuredClone(project).design.objects[0].rings[0].length);
    measure('objectDragPreview', n, () => api.dragPreview(drag, point).rings[0][0].x);
    measure('nodeDragPreview', n, () => api.dragPreview({ ...drag, node: { ring: 0, index: 0 } }, point).rings[0][0].x);
    measure('threadPath', n, () => api.buildStitchOverlay(project, 'thread', { limit: n }).blocks[0].threadPath.length);
    measure('finalStitchDigest', n, () => api.finalStitchDigest(plan.id, doc.stitches, doc.colorBlocks));
    measure('firstMove', n, () => {
      const moved = api.moveStitches(editing, [{ stitchId: doc.stitches[2].id, x: 12.1, y: 10.1 }]);
      if (!moved.ok) throw new Error(JSON.stringify(moved.issues));
      return moved.finalDocument.digest;
    });
    // New input arrays on each cold sample. Exclude fixture construction from timing.
    const cold = Array.from({ length: 6 }, () => structuredClone(project));
    measure('historyFirstSnapshot', n, () => api.createLightweightSnapshot(cold.pop()).stitches.length);
    measure('historySnapshot', n, () => api.createLightweightSnapshot(project).stitches.length);
    const snapshot = api.createLightweightSnapshot(project);
    measure('historyRestore', n, () => api.restoreLightweightSnapshot(snapshot, project.design.assets).project.stitches.length);
    measure('designCommitHistory', n, () => {
      const draft = api.cloneProjectLight(project);
      api.createProjectVersion({ project: draft, label: 'move' });
      return api.createLightweightSnapshot(project).stitches.length;
    });
  }
  console.log(JSON.stringify({ node: process.version, cpu: cpus()[0]?.model, samples: 5, warmups: 1, readings }, null, 2));
}
