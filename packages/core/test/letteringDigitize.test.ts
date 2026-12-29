import { describe, expect, it } from 'vitest';
import {
  DigitizeObjectCache, computeStitchInputDigest, computeStitchInputDigestFromSnapshot,
  createEmbroideryObject, createEmptyProject, createPathObject, createStitchPlanMeta,
  decodeProject, digitize, encodeDst, encodeProject, fresh, normalizeStitchInput, objectArea,
  runQualityChecks, verifyDstRoundTrip,
} from '../src/index.js';

function box(x: number, y: number, size: number) {
  return [{ x, y }, { x: x + size, y }, { x: x + size, y: y + size }, { x, y: y + size }];
}

function scene() {
  const project = createEmptyProject({ id: 'letters', name: 'OO', appVersion: '0.2.0', widthMm: 120, heightMm: 120 });
  const line = createPathObject({
    name: 'OO', fillColor: '#111111', sourceRef: { kind: 'manual', tool: 'lettering' }, zOrder: 0,
    rings: [10, 30].flatMap(x => [box(x, 10, 10), box(x + 2, 12, 6).reverse()]),
  });
  line.lettering = { text: 'OO', font: 'Test', heightMm: 10, spacingMm: 10, ringCounts: [2, 2] };
  const row = createEmbroideryObject(line.id, 'th_black', 'tatami', 0, { angleDeg: 0 });
  project.design.objects.push(line);
  project.embroidery.objects.push(row);
  return { project, line, row };
}

describe('one editable lettering line with independent sewing components', () => {
  it('checks jump and trim travel without including anchors in sewn dimensions', () => {
    const { project, line, row } = scene();
    const check = () => runQualityChecks({ ...project, ...digitize(project), machineAreaMm: { width: 100, height: 100 } });
    const reference = check();
    row.endPoint = { x: 101, y: 30 };
    const outside = check();
    expect(outside.metrics.widthMm).toBe(reference.metrics.widthMm);
    expect(outside.metrics.heightMm).toBe(reference.metrics.heightMm);
    expect(outside.checks.find(c => c.id === 'fit-area')).toMatchObject({
      status: 'fail', locations: [{ objectId: line.id, stitchIndex: expect.any(Number) }],
    });
    row.endPoint = { x: 40, y: 0 };
    row.trimAfter = true;
    expect(check().checks.find(c => c.id === 'fit-area')?.status).toBe('fail');
    row.endPoint.y = 0.2;
    expect(check().checks.find(c => c.id === 'fit-area')?.status).toBe('pass');
  });

  it('only invalidates pre-fix desktop plans with user-defined anchors on reopen', () => {
    const { project, row } = scene();
    const engine = { id: 'aemb-engine', version: '0.1.0' };
    const plain = createStitchPlanMeta({ project, engine });
    expect(plain.explicitAnchorJumps).toBeUndefined();
    expect(fresh(plain, project)).toBe(true);
    row.endPoint = { x: 52, y: 23 };
    const plan = createStitchPlanMeta({ project, engine });
    const old = { ...plan, explicitAnchorJumps: undefined };
    expect(fresh(old, project)).toBe(false);
    expect(fresh(plan, project)).toBe(true);
    expect(fresh(createStitchPlanMeta({ project }), project)).toBe(true);
  });

  it('keeps holes with their contours, reserves real IDs and applies row controls only once', () => {
    const { project, line, row } = scene();
    const collision = normalizeStitchInput(project).objects[1]!.embroideryObjectId;
    const next = createPathObject({ name: 'next', fillColor: '#111111', zOrder: 1,
      sourceRef: { kind: 'manual', tool: 'test' }, rings: [box(60, 10, 5)] });
    const nextRow = createEmbroideryObject(next.id, 'th_black', 'running', 1);
    nextRow.id = collision;
    project.design.objects.push(next);
    project.embroidery.objects.unshift(nextRow);
    row.trimBefore = false;
    row.trimAfter = row.stopAfter = true;
    row.startPoint = { x: 8, y: 8 };
    row.endPoint = { x: 42, y: 22 };
    const snapshot = normalizeStitchInput(project);
    const rows = snapshot.objects;
    expect(rows.map(o => o.designObjectId)).toEqual([line.id, line.id, next.id]);
    expect(rows.map(o => o.sequence)).toEqual([0, 1, 2]);
    expect(rows.map(o => o.rings.length)).toEqual([2, 2, 1]);
    expect(new Set(rows.map(o => o.embroideryObjectId)).size).toBe(3);
    expect(rows[0]).toMatchObject({ embroideryObjectId: row.id, startPoint: row.startPoint, endPoint: null,
      trimBefore: false, trimAfter: false, stopAfter: false });
    expect(rows[1]).toMatchObject({ startPoint: null, endPoint: row.endPoint, trimBefore: true,
      trimAfter: true, stopAfter: true, parameters: row.parameters });
    expect(rows[2]!.embroideryObjectId).toBe(nextRow.id);
    expect(computeStitchInputDigestFromSnapshot(snapshot)).toBe(computeStitchInputDigest(project));
    const selected = digitize({ ...project, objectIds: [row.id] });
    expect(selected.stitches.filter(s => s.kind === 'stop')).toHaveLength(1);
    expect(selected.stitches[0]).toMatchObject({ ...row.startPoint, kind: 'jump' });
    expect(selected.stitches.slice(-4).map(s => s.kind)).toEqual(['jump', 'trim', 'stop', 'end']);
    expect(selected.stitches.at(-4)).toMatchObject(row.endPoint);
    expect(selected.stitches.some(s => s.sourceObjectId === next.id)).toBe(false);
  });

  it('compensates and underlays both O shapes, verifies DST and restores one editable line', () => {
    const { project, line } = scene();
    expect(objectArea(line)).toBe(128);
    const result = digitize(project);
    for (const x of [10, 30]) {
      const points = result.stitches.filter(s => s.kind === 'normal' && s.x > x - 1 && s.x < x + 11);
      expect(points.some(s => s.role === 'underlay')).toBe(true);
      expect(Math.min(...points.map(s => s.x))).toBeCloseTo(x - 0.2);
      expect(Math.max(...points.map(s => s.x))).toBeCloseTo(x + 10.2);
      expect(points.some(s => s.x > x + 2.3 && s.x < x + 7.7 && s.y > 12.3 && s.y < 17.7)).toBe(false);
    }
    const report = runQualityChecks({ ...project, stitches: [], colorBlocks: [] });
    expect(report.checks.find(c => c.id === 'coverage')?.locations).toMatchObject([{ objectId: line.id }]);
    expect(verifyDstRoundTrip(encodeDst(result.stitches), result.stitches).ok).toBe(true);
    project.stitches = result.stitches;
    project.colorBlocks = result.colorBlocks;
    project.runtime!.plan = createStitchPlanMeta({ project, ...result });
    const restored = decodeProject(encodeProject(project)).project;
    expect(restored.design.objects).toEqual([line]);
    expect(restored.embroidery.objects).toHaveLength(1);
    expect(restored.runtime?.plan?.parameterSnapshot?.objects).toHaveLength(2);
    expect(fresh(restored.runtime?.plan, restored)).toBe(true);
    expect(digitize(restored).stitches).toEqual(result.stitches);
  });

  it('trims between disconnected strokes and invalidates cached runs only for sewing changes', () => {
    const { project, line, row } = scene();
    line.rings = [box(10, 10, 4), box(10, 20, 4)];
    line.lettering = { ...line.lettering!, text: '二', ringCounts: [1, 1] };
    row.trimBefore = false;
    const objectCache = new DigitizeObjectCache();
    const first = digitize(project, { objectCache });
    expect(first.stats.trim).toBe(1);
    expect(first.stats.colorChanges).toBe(0);
    expect(first.colorBlocks).toHaveLength(2);
    line.lettering.font = 'Other font with identical outlines';
    const reused = digitize(project, { objectCache });
    expect(objectCache.reused).toBe(1);
    expect(reused.stitches).toEqual(first.stitches);
    expect(reused.meta.inputDigest).toBe(first.meta.inputDigest);
    line.lettering.ringCounts = [2];
    const regrouped = digitize(project, { objectCache });
    expect(objectCache.reused).toBe(0);
    expect(regrouped.meta.inputDigest).not.toBe(first.meta.inputDigest);
    expect(regrouped.stitches).toEqual(digitize(project).stitches);
    delete line.lettering;
    expect(computeStitchInputDigest(project)).toBe(regrouped.meta.inputDigest);
  });
});
