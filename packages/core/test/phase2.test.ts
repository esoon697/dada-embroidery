import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import {
  AssetStore,
  CURRENT_HASH_VERSION,
  PROJECT_ENTRY,
  buildMachinePlan,
  buildProjectFiles,
  computeStitchInputDigest,
  computeStitchInputDigestFromSnapshot,
  computeStitchMetrics,
  createAsset,
  createDesignDocument,
  createEmbroideryDocument,
  createEmbroideryObject,
  createEmptyProject,
  createPathObject,
  createStitchPlanMeta,
  decodeProject,
  designAssetRefs,
  digitize,
  encodeProject,
  evaluatePlanStatus,
  fresh,
  normalizeStitchInput,
  runQualityChecks,
  stitchMetrics,
  stripDesignAssetPayloads,
  type ColorBlock,
  type DesignDocument,
  type EmbroideryDocument,
  type ProjectSnapshot,
  type Stitch,
} from '../src/index.js';
import { buildScene, squareRing } from './fixtures.js';

function withManifest(design: DesignDocument, embroidery: EmbroideryDocument): ProjectSnapshot {
  const snapshot = createEmptyProject({
    id: 'prj_phase2',
    name: 'Phase 2',
    appVersion: '0.2.0',
    widthMm: design.canvas.widthMm,
    heightMm: design.canvas.heightMm,
  });
  snapshot.design = design;
  snapshot.embroidery = embroidery;
  return snapshot;
}

describe('T06 canonical digest and plan identity', () => {
  it('includes every stitch-affecting input and ignores presentation-only fields', () => {
    const scene = buildScene({ densityMm: 0.4 });
    const baseline = computeStitchInputDigest(scene);
    expect(baseline).toHaveLength(16);

    const renamed = structuredClone(scene);
    renamed.path.name = 'renamed';
    renamed.path.fillColor = '#00ff00';
    renamed.path.visible = false;
    renamed.embroideryObject.threadColorId = 'th_red';
    expect(computeStitchInputDigest(renamed)).toBe(baseline);

    const withReference = structuredClone(scene);
    // A hidden reference image and a visible path name/colour change must not affect the digest.
    withReference.design.objects.push({
      id: 'img_ref',
      type: 'image',
      name: 'reference',
      assetId: 'ast_ref',
      x: 0,
      y: 0,
      widthMm: 10,
      heightMm: 10,
      opacity: 0.3,
      visible: false,
      locked: true,
      zOrder: 9,
      sourceRef: { kind: 'manual', tool: 'test' },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(computeStitchInputDigest(withReference)).toBe(baseline);

    const paramChange = structuredClone(scene);
    paramChange.embroideryObject.parameters.densityMm = 0.55;
    expect(computeStitchInputDigest(paramChange)).not.toBe(baseline);

    const trimChange = structuredClone(scene);
    trimChange.embroideryObject.trimBefore = false;
    expect(computeStitchInputDigest(trimChange)).not.toBe(baseline);

    const fabricChange = structuredClone(scene);
    fabricChange.embroidery.fabric.maxStitchLengthMm = 9;
    expect(computeStitchInputDigest(fabricChange)).not.toBe(baseline);

    const canvasChange = structuredClone(scene);
    canvasChange.design.canvas.widthMm = 130;
    expect(computeStitchInputDigest(canvasChange)).not.toBe(baseline);

    const engineChange = { ...scene, engine: { id: 'other', version: '9' } };
    expect(computeStitchInputDigest(engineChange)).not.toBe(baseline);
  });

  it('recomputes the same digest from the stored parameterSnapshot', () => {
    const scene = buildScene({ densityMm: 0.42 });
    const snapshot = normalizeStitchInput(scene);
    const digest = computeStitchInputDigest(scene);
    expect(snapshot.hashVersion).toBe(CURRENT_HASH_VERSION);
    expect(computeStitchInputDigestFromSnapshot(snapshot)).toBe(digest);
    const run = digitize({ design: scene.design, embroidery: scene.embroidery });
    expect(run.meta.fingerprint).toBe(digest);
    expect(run.meta.inputDigest).toBe(digest);
    const stored = run.stitchDocument.parameterSnapshot as unknown as ReturnType<typeof normalizeStitchInput>;
    expect(computeStitchInputDigestFromSnapshot(stored)).toBe(digest);
  });

  it('derives fresh/stale/legacy exclusively from plan digest + project id', () => {
    const scene = buildScene();
    const project = withManifest(scene.design, scene.embroidery);
    const run = digitize({ design: project.design, embroidery: project.embroidery });
    const plan = createStitchPlanMeta({
      project,
      stitches: run.stitches,
      colorBlocks: run.colorBlocks,
      engine: { id: 'builtin-digitizer', version: '0.2.0' },
    });
    expect(fresh(plan, project)).toBe(true);
    expect(evaluatePlanStatus({ ...project, runtime: { ...project.runtime!, plan } }).state).toBe('fresh');

    const edited = structuredClone(project);
    const editedPath = edited.design.objects[0] as any;
    editedPath.rings[0][0].x += 1;
    expect(fresh(plan, edited)).toBe(false);
    expect(evaluatePlanStatus({ ...edited, runtime: { ...project.runtime!, plan } }).state).toBe('stale');

    const restored = structuredClone(project);
    expect(fresh(plan, restored)).toBe(true);
    expect(fresh(plan, { ...project, manifest: { ...project.manifest, id: 'prj_other' } })).toBe(false);
    expect(fresh({ ...plan, hashVersion: 1 }, project)).toBe(false);
    expect(evaluatePlanStatus({ ...project, runtime: { ...project.runtime!, plan: { ...plan, hashVersion: 1 } } }).state).toBe('legacy');
  });
});

describe('T07 parameter effects and quality thresholds', () => {
  it('enforces maxStitchLengthMm for fill and satin and uses per-object quality thresholds', () => {
    const scene = buildScene({ densityMm: 0.4, stitchType: 'fill' });
    scene.embroideryObject.parameters.maxStitchLengthMm = 4;
    scene.embroideryObject.parameters.underlay = 'none';
    const run = digitize({ design: scene.design, embroidery: scene.embroidery });
    let maxNormal = 0;
    for (let i = 1; i < run.stitches.length; i += 1) {
      const a = run.stitches[i - 1]!;
      const b = run.stitches[i]!;
      if (a.kind === 'normal' && b.kind === 'normal') {
        maxNormal = Math.max(maxNormal, Math.hypot(b.x - a.x, b.y - a.y));
      }
    }
    expect(maxNormal).toBeLessThanOrEqual(4.01);
    const report = runQualityChecks({
      design: scene.design,
      embroidery: scene.embroidery,
      stitches: run.stitches,
      colorBlocks: run.colorBlocks,
    });
    expect(report.checks.find((check) => check.id === 'stitch-length')!.status).toBe('pass');

    const satin = buildScene({ stitchType: 'satin', size: 14, canvas: 60 });
    satin.embroideryObject.parameters.maxStitchLengthMm = 3;
    satin.embroideryObject.parameters.underlay = 'none';
    const satinRun = digitize({ design: satin.design, embroidery: satin.embroidery });
    let satinMax = 0;
    for (let i = 1; i < satinRun.stitches.length; i += 1) {
      const a = satinRun.stitches[i - 1]!;
      const b = satinRun.stitches[i]!;
      if (a.kind === 'normal' && b.kind === 'normal') {
        satinMax = Math.max(satinMax, Math.hypot(b.x - a.x, b.y - a.y));
      }
    }
    expect(satinMax).toBeLessThanOrEqual(3.01);
  });

  it('warns explicitly for unsupported parameter fields during validation', () => {
    const scene = buildScene();
    (scene.embroideryObject.parameters as unknown as Record<string, unknown>).bogusKnob = 1;
    const run = digitize({ design: scene.design, embroidery: scene.embroidery });
    expect(run.warnings.some((warning) => warning.includes('bogusKnob'))).toBe(true);
  });
});

describe('T08 satin multi-band coverage', () => {
  it('covers both sides of a hole without any cross-hole stitch', () => {
    const design = createDesignDocument({ widthMm: 80, heightMm: 80 }, 'hole');
    const embroidery = createEmbroideryDocument();
    const outer = squareRing(20, 20, 40);
    const hole = squareRing(32, 32, 16).reverse();
    const path = createPathObject({
      name: 'ring',
      rings: [outer, hole],
      fillColor: '#c62828',
      sourceRef: { kind: 'manual', tool: 'test' },
      zOrder: 0,
    });
    design.objects.push(path);
    const emb = createEmbroideryObject(path.id, 'th_red', 'satin', 0, {
      angleDeg: 0,
      underlay: 'none',
      satinSpacingMm: 0.5,
      maxStitchLengthMm: 12,
      pullCompensationMm: 0,
    });
    embroidery.objects.push(emb);
    const run = digitize({ design, embroidery });
    const top = run.stitches.filter((stitch) => stitch.kind === 'normal' && stitch.role === 'top');
    const inHole = (x: number, y: number) => x > 32.05 && x < 47.95 && y > 32.05 && y < 47.95;
    const above = top.filter((stitch) => stitch.y < 32).length;
    const below = top.filter((stitch) => stitch.y > 48).length;
    expect(above).toBeGreaterThan(10);
    expect(below).toBeGreaterThan(10);
    expect(top.some((stitch) => inHole(stitch.x, stitch.y))).toBe(false);
    for (let i = 1; i < top.length; i += 1) {
      const a = top[i - 1]!;
      const b = top[i]!;
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      expect(inHole(midX, midY)).toBe(false);
    }
  });

  it('covers U-shaped concave outline bands and remains deterministic', () => {
    const design = createDesignDocument({ widthMm: 100, heightMm: 100 }, 'u');
    const embroidery = createEmbroideryDocument();
    const uShape = [
      { x: 20, y: 20 }, { x: 80, y: 20 }, { x: 80, y: 80 }, { x: 65, y: 80 },
      { x: 65, y: 40 }, { x: 35, y: 40 }, { x: 35, y: 80 }, { x: 20, y: 80 },
    ];
    const path = createPathObject({
      name: 'U',
      rings: [uShape],
      fillColor: '#1565c0',
      sourceRef: { kind: 'manual', tool: 'test' },
      zOrder: 0,
    });
    design.objects.push(path);
    embroidery.objects.push(
      createEmbroideryObject(path.id, 'th_blue', 'satin', 0, {
        angleDeg: 0,
        underlay: 'none',
        satinSpacingMm: 0.6,
        maxStitchLengthMm: 12,
        pullCompensationMm: 0,
      }),
    );
    const a = digitize({ design, embroidery });
    const b = digitize({ design, embroidery });
    expect(a.stitches.map((s) => [s.x, s.y, s.kind])).toEqual(b.stitches.map((s) => [s.x, s.y, s.kind]));
    const top = a.stitches.filter((stitch) => stitch.kind === 'normal' && stitch.role === 'top');
    expect(top.filter((stitch) => stitch.y < 40).length).toBeGreaterThan(10);
    expect(top.filter((stitch) => stitch.x < 35 && stitch.y > 40).length).toBeGreaterThan(4);
    expect(top.filter((stitch) => stitch.x > 65 && stitch.y > 40).length).toBeGreaterThan(4);
    // No stitch may cross the concave empty notch.
    for (let i = 1; i < top.length; i += 1) {
      const s = top[i - 1]!;
      const e = top[i]!;
      const midX = (s.x + e.x) / 2;
      const midY = (s.y + e.y) / 2;
      expect(midX > 35.5 && midX < 64.5 && midY > 40.5 && midY < 79.5).toBe(false);
    }
  });
});

describe('T09 unified StitchMetrics and T10 hoop model', () => {
  it('uses one path/time model for metrics, quality and machine simulator', () => {
    const scene = buildScene({ densityMm: 0.5 });
    const run = digitize({ design: scene.design, embroidery: scene.embroidery });
    const metrics = computeStitchMetrics(run.stitches, run.colorBlocks);
    expect(metrics).toEqual(stitchMetrics(run.stitches, run.colorBlocks));
    const plan = buildMachinePlan(run.stitches, run.colorBlocks);
    expect(metrics.totalMs).toBe(plan.totalMs);
    expect(metrics.estimatedSeconds).toBeCloseTo(plan.totalMs / 1000, 3);
    let manual = 0;
    for (let i = 1; i < run.stitches.length; i += 1) {
      const a = run.stitches[i - 1]!;
      const b = run.stitches[i]!;
      if (a.kind === 'normal' && b.kind === 'normal') manual += Math.hypot(b.x - a.x, b.y - a.y);
    }
    expect(metrics.normalPathMm).toBeCloseTo(manual, 1);
    expect(metrics.normalPathMm).toBeLessThan(manual * 1.02 + 0.1);
    expect(metrics.colorBlocks).toBe(run.colorBlocks.length);
    const report = runQualityChecks({
      design: scene.design,
      embroidery: scene.embroidery,
      stitches: run.stitches,
      colorBlocks: run.colorBlocks,
    });
    expect(report.metrics.estimatedThreadMm).toBeCloseTo(metrics.estimatedThreadMm, 1);
    expect(report.metrics.estimatedSeconds).toBeCloseTo(metrics.estimatedSeconds, 1);
  });

  it('checks fit-area against the selected hoop and marks canvas fallback', () => {
    const scene = buildScene({ size: 60, canvas: 120 });
    const run = digitize({ design: scene.design, embroidery: scene.embroidery });
    const onCanvas = runQualityChecks({
      design: scene.design,
      embroidery: scene.embroidery,
      stitches: run.stitches,
      colorBlocks: run.colorBlocks,
    });
    const canvasFit = onCanvas.checks.find((check) => check.id === 'fit-area')!;
    expect(canvasFit.status).toBe('pass');
    expect(canvasFit.metrics?.areaSource).toBe('canvas');
    expect(onCanvas.fitArea?.source).toBe('canvas');

    const inHoop = runQualityChecks({
      design: scene.design,
      embroidery: scene.embroidery,
      stitches: run.stitches,
      colorBlocks: run.colorBlocks,
      hoop: { id: 'hoop_100', name: '100×100', widthMm: 100, heightMm: 100 },
    });
    expect(inHoop.checks.find((check) => check.id === 'fit-area')!.status).toBe('pass');
    expect(inHoop.fitArea?.source).toBe('hoop');
    expect(inHoop.fitArea?.hoopId).toBe('hoop_100');

    const tooSmall = runQualityChecks({
      design: scene.design,
      embroidery: scene.embroidery,
      stitches: run.stitches,
      colorBlocks: run.colorBlocks,
      hoop: { id: 'hoop_40', name: '40×40', widthMm: 40, heightMm: 40 },
    });
    expect(tooSmall.checks.find((check) => check.id === 'fit-area')!.status).toBe('fail');
    expect(tooSmall.passed).toBe(false);
  });
});

describe('T11 storage v2 and lightweight assets', () => {
  function projectWithAsset(): ProjectSnapshot {
    const scene = buildScene({ densityMm: 0.6 });
    const snapshot = withManifest(scene.design, scene.embroidery);
    const payload = new Uint8Array(1_000_000);
    for (let i = 0; i < payload.length; i += 1) payload[i] = i % 251;
    const dataBase64 = Buffer.from(payload).toString('base64');
    const asset = createAsset({
      kind: 'import-image',
      mime: 'image/png',
      dataBase64,
      widthPx: 512,
      heightPx: 512,
      fileName: 'one-megabyte.png',
    });
    snapshot.design.assets[asset.id] = asset;
    const run = digitize({ design: snapshot.design, embroidery: snapshot.embroidery });
    snapshot.stitches = run.stitches;
    snapshot.colorBlocks = run.colorBlocks;
    snapshot.versions = Array.from({ length: 30 }, (_, index) => ({
      schemaVersion: 1,
      id: `ver_${index}`,
      label: `编辑 ${index}`,
      createdAt: '2026-01-01T00:00:00.000Z',
      design: stripDesignAssetPayloads(snapshot.design),
      embroidery: snapshot.embroidery,
      assetRefs: designAssetRefs(snapshot.design),
    }));
    return snapshot;
  }

  it('stores exactly one asset payload and keeps design/version JSON free of base64', () => {
    const project = projectWithAsset();
    const files = buildProjectFiles(project);
    const assetMembers = Object.keys(files).filter((path) => path.startsWith(PROJECT_ENTRY.assetsDir));
    expect(assetMembers).toHaveLength(1);
    expect(new TextDecoder().decode(files[PROJECT_ENTRY.design]!)).not.toContain('dataBase64');
    expect(new TextDecoder().decode(files[PROJECT_ENTRY.versions]!)).not.toContain('dataBase64');
    const rawZip = encodeProject(project);
    expect(rawZip.length).toBeLessThan(3_000_000);
    const loaded = decodeProject(rawZip);
    expect(loaded.warnings.filter((warning) => warning.code !== 'legacy-schema-v1')).toEqual([]);
    expect(Object.keys(loaded.project.design.assets)).toHaveLength(1);
    expect(loaded.project.design.assets[Object.keys(loaded.project.design.assets)[0]!]!.dataBase64?.length).toBeGreaterThan(1_000_000);
    expect(loaded.project.versions).toHaveLength(30);
    expect(loaded.project.versions!.every((version) => version.design.assets[Object.keys(version.design.assets)[0]!]?.dataBase64 === undefined)).toBe(true);
    expect(Object.keys(buildProjectFiles(loaded.project)).filter((path) => path.startsWith(PROJECT_ENTRY.assetsDir))).toHaveLength(1);
  });

  it('deduplicates immutable assets in AssetStore and keeps snapshot payloads out', () => {
    const store = new AssetStore();
    const first = store.put(
      createAsset({ kind: 'ai-image', mime: 'image/png', dataBase64: 'AAAA', widthPx: 1, heightPx: 1 }),
    );
    const duplicate = store.put(
      createAsset({ kind: 'ai-image', mime: 'image/png', dataBase64: 'AAAA', widthPx: 1, heightPx: 1 }),
    );
    expect(duplicate.id).toBe(first.id);
    expect(store.size).toBe(1);
    expect(() =>
      store.put({ ...first, contentHash: 'different', dataBase64: 'BBBB' }),
    ).toThrow(/immutable/i);
    const design = createDesignDocument({ widthMm: 10, heightMm: 10 }, 'snap');
    design.assets[first.id] = first;
    expect(stripDesignAssetPayloads(design).assets[first.id]?.dataBase64).toBeUndefined();
  });

  it('loads v1 projects as legacy plans and re-saves them as v3 without fabricating machine data', () => {
    const legacy = projectWithAsset();
    const files = buildProjectFiles(legacy);
    // Rebuild a schema-v1 package: inline asset payload + legacy runtime + legacy manifest.
    const legacyFiles: Record<string, Uint8Array> = {};
    for (const [path, bytes] of Object.entries(files)) {
      if (path.startsWith(PROJECT_ENTRY.assetsDir)) continue;
      legacyFiles[path] = bytes;
    }
    const manifest = JSON.parse(new TextDecoder().decode(files[PROJECT_ENTRY.manifest]!)) as Record<string, unknown>;
    manifest.schemaVersion = 1;
    legacyFiles[PROJECT_ENTRY.manifest] = strToU8(JSON.stringify(manifest));
    const design = JSON.parse(JSON.stringify(legacy.design)) as DesignDocument;
    legacyFiles[PROJECT_ENTRY.design] = strToU8(JSON.stringify(design));
    const stitchFile = JSON.parse(new TextDecoder().decode(files[PROJECT_ENTRY.stitches]!)) as Record<string, unknown>;
    stitchFile.schemaVersion = 1;
    legacyFiles[PROJECT_ENTRY.stitches] = strToU8(JSON.stringify(stitchFile));
    delete legacyFiles[PROJECT_ENTRY.plan];
    const run = digitize({ design: legacy.design, embroidery: legacy.embroidery });
    legacyFiles[PROJECT_ENTRY.runtime] = strToU8(
      JSON.stringify({
        schemaVersion: 1,
        run: {
          engineId: 'builtin-digitizer',
          engineVersion: '0.1.0',
          startedAt: '2026-01-01T00:00:00.000Z',
          durationMs: 5,
          inputDigest: 'old-digest',
          parameterSnapshot: { legacy: true },
          warnings: [],
          fingerprint: 'old-fingerprint',
          paramsHash: 'old-params',
        },
        quality: null,
        validation: [],
        warnings: [],
        stitchesStale: false,
      }),
    );
    legacyFiles[PROJECT_ENTRY.stitches] = strToU8(
      JSON.stringify({
        schemaVersion: 1,
        engine: { id: 'builtin-digitizer', version: '0.1.0' },
        units: 'mm',
        origin: 'top-left',
        yAxis: 'down',
        kinds: ['normal', 'jump', 'trim', 'color-change', 'stop', 'end'],
        data: run.stitches.map((stitch: Stitch) => [stitch.x, stitch.y, ['normal', 'jump', 'trim', 'color-change', 'stop', 'end'].indexOf(stitch.kind)]),
      }),
    );
    delete legacyFiles[PROJECT_ENTRY.checksums];
    legacyFiles[PROJECT_ENTRY.checksums] = strToU8('{}');
    const v1Zip = zipSync(legacyFiles);
    const loaded = decodeProject(v1Zip);
    expect(loaded.sourceSchemaVersion).toBe(1);
    expect(loaded.warnings.some((warning) => warning.code === 'legacy-schema-v1')).toBe(true);
    const legacyPlan = loaded.project.runtime!.plan!;
    expect(legacyPlan.hashVersion).toBe(1);
    expect(legacyPlan.legacy).toBe(true);
    expect(evaluatePlanStatus(loaded.project).state).toBe('legacy');
    // Legacy inline asset payload is still readable.
    expect(Object.values(loaded.project.design.assets)[0]!.dataBase64).toBeTruthy();
    const resaved = decodeProject(encodeProject(loaded.project));
    expect(resaved.sourceSchemaVersion).toBe(3);
    expect(resaved.warnings.some((warning) => warning.code === 'legacy-schema-v1')).toBe(false);
    expect(resaved.project.manifest.schemaVersion).toBe(3);
    expect(resaved.project.machineDocuments).toEqual({});
  });
});
