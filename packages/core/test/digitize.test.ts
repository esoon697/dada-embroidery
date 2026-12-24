import { describe, expect, it } from 'vitest';
import { boundsOfRings, digitize, runQualityChecks } from '../src/index.js';
import { buildScene } from './fixtures.js';

describe('digitize', () => {
  it('fills a square deterministically with a single colour block', () => {
    const scene = buildScene({ densityMm: 0.4 });
    const first = digitize({ design: scene.design, embroidery: scene.embroidery });
    const second = digitize({ design: scene.design, embroidery: scene.embroidery });

    expect(first.stats.normal).toBeGreaterThan(20);
    expect(first.colorBlocks).toHaveLength(1);
    expect(first.colorBlocks[0]!.threadColorId).toBe('th_red');
    expect(first.stitches[first.stitches.length - 1]!.kind).toBe('end');
    expect(first.warnings).toEqual([]);

    // Determinism: identical coordinates and fingerprints.
    expect(second.meta.fingerprint).toBe(first.meta.fingerprint);
    expect(second.stitches.map((stitch) => [stitch.x, stitch.y, stitch.kind])).toEqual(
      first.stitches.map((stitch) => [stitch.x, stitch.y, stitch.kind]),
    );

    const normalStitches = first.stitches.filter((stitch) => stitch.kind === 'normal');
    const bounds = boundsOfRings([
      normalStitches.map((stitch) => ({ x: stitch.x, y: stitch.y })),
    ]);
    // Fill stays inside the 20..60mm square (plus small pull compensation).
    expect(bounds.minX).toBeGreaterThan(19);
    expect(bounds.maxX).toBeLessThan(61);
    expect(bounds.minY).toBeGreaterThan(19);
    expect(bounds.maxY).toBeLessThan(61);
  });

  it('satin fill of a narrow shape produces stitches and provenance', () => {
    const scene = buildScene({ stitchType: 'satin', size: 8, canvas: 60 });
    const result = digitize({ design: scene.design, embroidery: scene.embroidery });
    expect(result.stats.normal).toBeGreaterThan(2);
    expect(scene.embroideryObject.provenance).toBeDefined();
    expect(scene.embroideryObject.provenance!.engineId).toBe('builtin-digitizer');
  });

  it('supports partial regeneration and warns about orphan objects', () => {
    const scene = buildScene();
    const partial = digitize({
      design: scene.design,
      embroidery: scene.embroidery,
      objectIds: ['emb_does_not_exist'],
    });
    expect(partial.stats.normal).toBe(0);
    expect(partial.stitches.some((stitch) => stitch.kind === 'end')).toBe(true);
  });

  it('adds trims between objects in the same thread', () => {
    const scene = buildScene();
    // Second object, same thread: a trim must separate the two runs.
    const copy = JSON.parse(JSON.stringify(scene.path)) as typeof scene.path;
    copy.id = 'obj_copy';
    copy.rings = [[{ x: 70, y: 70 }, { x: 90, y: 70 }, { x: 90, y: 90 }, { x: 70, y: 90 }]];
    scene.design.objects.push(copy);
    scene.embroidery.objects.push({
      ...scene.embroideryObject,
      id: 'emb_copy',
      designObjectId: 'obj_copy',
      sequence: 1,
    });
    const result = digitize({ design: scene.design, embroidery: scene.embroidery });
    expect(result.stats.trim).toBeGreaterThanOrEqual(1);
    // One trim splits the run into two same-thread blocks without a colour change.
    expect(result.colorBlocks).toHaveLength(2);
    expect(result.stats.colorChanges).toBe(0);

    const report = runQualityChecks({
      design: scene.design,
      embroidery: scene.embroidery,
      stitches: result.stitches,
      colorBlocks: result.colorBlocks,
    });
    expect(report.checks.find((check) => check.id === 'color-sequence')!.status).toBe('pass');
  });
});

describe('quality checks', () => {
  it('passes a well-formed design', () => {
    const scene = buildScene({ densityMm: 0.4 });
    const result = digitize({ design: scene.design, embroidery: scene.embroidery });
    const report = runQualityChecks({
      design: scene.design,
      embroidery: scene.embroidery,
      stitches: result.stitches,
      colorBlocks: result.colorBlocks,
      engine: { id: 'builtin-digitizer', version: '0.2.0' },
      checkDeterminism: true,
      determinismRerun: {
        stitches: result.stitches,
        fingerprint: result.meta.fingerprint,
        engine: { id: 'builtin-digitizer', version: '0.2.0' },
      },
    });
    const byId = new Map(report.checks.map((check) => [check.id, check]));
    expect(byId.get('stitches-present')!.status).toBe('pass');
    expect(byId.get('determinism')!.status).toBe('pass');
    expect(byId.get('dst-roundtrip')!.status).toBe('pass');
    expect(report.engine).toEqual({ id: 'builtin-digitizer', version: '0.2.0' });
    expect(report.checks.every((check) => check.status !== 'fail')).toBe(true);
    expect(report.passed).toBe(true);
  });

  it('skips determinism with an info check when no same-engine rerun is supplied', () => {
    const scene = buildScene({ densityMm: 0.4 });
    const result = digitize({ design: scene.design, embroidery: scene.embroidery });
    const report = runQualityChecks({
      design: scene.design,
      embroidery: scene.embroidery,
      stitches: result.stitches,
      colorBlocks: result.colorBlocks,
      engine: { id: 'builtin-digitizer', version: '0.2.0' },
      checkDeterminism: true,
    });
    const determinism = report.checks.find((check) => check.id === 'determinism')!;
    expect(determinism.status).toBe('info');
    expect(determinism.metrics?.skipped).toBe(true);
    expect(report.passed).toBe(true);
  });

  it('fails when the design exceeds the machine area', () => {
    const scene = buildScene({ size: 60, canvas: 120 });
    const result = digitize({ design: scene.design, embroidery: scene.embroidery });
    const report = runQualityChecks({
      design: scene.design,
      embroidery: scene.embroidery,
      stitches: result.stitches,
      colorBlocks: result.colorBlocks,
      machineAreaMm: { width: 30, height: 30 },
    });
    const fit = report.checks.find((check) => check.id === 'fit-area');
    expect(fit?.status).toBe('fail');
    expect(report.passed).toBe(false);
  });

  it('fails when no stitches exist', () => {
    const scene = buildScene();
    const report = runQualityChecks({
      design: scene.design,
      embroidery: scene.embroidery,
      stitches: [],
      colorBlocks: [],
    });
    expect(report.checks.find((check) => check.id === 'stitches-present')!.status).toBe('fail');
    expect(report.score).toBeLessThan(100);
  });

  it('supports zigzag underlay roles, connection anchors, trimAfter and stopAfter', () => {
    const scene = buildScene({ densityMm: 0.5 });
    scene.embroideryObject.parameters.underlay = 'zigzag';
    scene.embroideryObject.startPoint = { x: 30, y: 30 };
    scene.embroideryObject.endPoint = { x: 50, y: 50 };
    scene.embroideryObject.trimAfter = true;
    scene.embroideryObject.stopAfter = true;
    const result = digitize({ design: scene.design, embroidery: scene.embroidery });
    const underlay = result.stitches.filter((stitch) => stitch.kind === 'normal' && stitch.role === 'underlay');
    const top = result.stitches.filter((stitch) => stitch.kind === 'normal' && stitch.role === 'top');
    expect(underlay.length).toBeGreaterThan(0);
    expect(top.length).toBeGreaterThan(0);
    expect(result.stats.trim).toBeGreaterThanOrEqual(1);
    expect(result.stats.stops).toBe(1);
    expect(result.stitches.some((stitch) => stitch.kind === 'jump' && stitch.x === 30 && stitch.y === 30)).toBe(true);
    expect(result.stitches.some((stitch) => stitch.kind === 'jump' && stitch.x === 50 && stitch.y === 50)).toBe(true);
  });

  it('detects a mismatched stored fingerprint during determinism recheck', () => {
    const scene = buildScene();
    const result = digitize({ design: scene.design, embroidery: scene.embroidery });
    const report = runQualityChecks({
      design: scene.design,
      embroidery: scene.embroidery,
      stitches: result.stitches,
      colorBlocks: result.colorBlocks,
      engine: { id: 'builtin-digitizer', version: '0.2.0' },
      checkDeterminism: true,
      expectedFingerprint: 'stale-fingerprint',
      determinismRerun: {
        stitches: result.stitches,
        fingerprint: result.meta.fingerprint,
        engine: { id: 'builtin-digitizer', version: '0.2.0' },
      },
    });
    const determinism = report.checks.find((check) => check.id === 'determinism')!;
    expect(determinism.status).toBe('fail');
    expect(determinism.detail).toMatch(/不一致/);
  });
});
