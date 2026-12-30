import { describe, expect, it } from 'vitest';
import {
  createEmbroideryObject, createEmptyProject, createImageObject, createPathObject,
  createStitchPlanMeta, digitize, planSewingOrder, type StitchType,
} from '@aemb/core';
import { extendSelection, normalizeSelection, pruneSelection } from '../../state/selectionSlice';
import { historyService } from '../HistoryService';
import { applyObjectStyle, planObjectStyle } from '../ObjectStyleService';
import { applyOrder, moveInOrder, planSequence, previewSequence, sequenceInput, sewingRows, validateOrder } from '../SequenceService';
import { StitchEditingService, StitchPlanService } from '../index';

const types: StitchType[] = ['running', 'bean', 'fill'];
function fixture(xs = [5, 25, 45, 65], colors = ['th_red', 'th_blue', 'th_red', 'th_blue']) {
  const project = createEmptyProject({ id: 'editor', name: 'editor', appVersion: '0.2.0', widthMm: 120, heightMm: 120,
    now: '2026-12-23T00:00:00.000Z' });
  const paths = xs.map((x, i) => {
    const path = createPathObject({ name: String(i), fillColor: '#ffffff', zOrder: i, sourceRef: { kind: 'manual', tool: 'test' },
      rings: [[{ x, y: 5 }, { x: x + 8, y: 5 }, { x: x + 8, y: 13 }, { x, y: 13 }]] });
    path.id = 'p' + i;
    const row = createEmbroideryObject(path.id, colors[i] ?? 'th_red', 'fill', i, { densityMm: 0.6, angleDeg: 31 + i });
    row.id = 'e' + i;
    project.embroidery.objects.push(row);
    return path;
  });
  project.design.objects = paths;
  return { project, paths, rows: project.embroidery.objects };
}

describe('shared object selection', () => {
  it('toggles IDs, selects reverse ranges in the current rail and prunes missing objects', () => {
    const order = ['p3', 'p1', 'p2', 'p0'];
    expect(extendSelection(['p1'], 'p1', true)).toEqual([]);
    expect(extendSelection(['p0'], 'p3', false, { order, anchor: 'p2' })).toEqual(order.slice(0, 3));
    expect(extendSelection(['p0', 'p2'], 'p1', true, { order, anchor: 'p2' })).toEqual(['p0', 'p2', 'p1']);
    expect(extendSelection(['p3'], 'p2', false, { order, anchor: 'missing' })).toEqual(['p2']);
    const group = normalizeSelection(['p2', 'p2', 'gone']);
    expect(group.selectedId).toBeNull();
    expect(pruneSelection(group, fixture().project)).toEqual({ selectedId: 'p2', selectedIds: ['p2'] });
  });
});

describe('atomic embroidery style edits', () => {
  it('applies only the changed rows and retains geometry, order, parameters and history', () => {
    const { project, paths, rows } = fixture();
    const before = historyService.snapshot(project);
    const patch = { threadColorId: 'th_black', stitchType: 'running' as const };
    const ids = ['p0', 'p2', 'p2'];
    const plan = planObjectStyle(project, ids, patch, types);
    expect(plan.changes.size).toBe(2);
    applyObjectStyle(project, plan);
    for (const i of [0, 2]) {
      expect(rows[i]).toMatchObject({ ...patch, sequence: i, manuallyEdited: true, status: 'stale',
        parameters: before.embroidery.objects[i]!.parameters });
      expect(paths[i]!.fillColor).toBe('#111111');
    }
    expect(rows[1]).toEqual(before.embroidery.objects[1]);
    expect(planObjectStyle(project, ids, patch, types).changes.size).toBe(0);
    expect(historyService.restore(before, project.design.assets).project.embroidery.objects[2]!.stitchType).toBe('fill');
  });

  it('rejects a mixed selection before any write, including a missing target thread or unsupported stitch', () => {
    const { project, paths } = fixture();
    paths[1]!.locked = true;
    paths[2]!.openContours = true;
    const ref = createImageObject({ name: 'ref', x: 1, y: 1, widthMm: 5, heightMm: 5, assetId: 'ref', zOrder: 5,
      sourceRef: { kind: 'manual', tool: 'test' } });
    project.design.objects.push(ref);
    const original = structuredClone(project);
    for (const plan of [
      ...['p1', 'missing', ref.id].map(id => planObjectStyle(project, ['p0', id], { threadColorId: 'th_blue' }, types)),
      planObjectStyle(project, ['p0'], { threadColorId: 'gone' }, types),
      planObjectStyle(project, ['p0'], { stitchType: 'tatami' }, types),
      planObjectStyle(project, ['p0', 'p2'], { stitchType: 'fill', threadColorId: 'th_blue' }, types),
    ]) {
      expect(plan.error).toBeTruthy();
      expect(plan.changes.size).toBe(0);
      applyObjectStyle(project, plan);
    }
    expect(project).toEqual(original);
    expect(planObjectStyle(project, ['p0', 'p2'], { stitchType: 'bean' }, types).changes.size).toBe(2);
    for (const stitchType of ['doubleRun', 'sculpture', 'zigzag', 'blanket', 'stem'] as const) {
      expect(planObjectStyle(project, ['p0', 'p2'], { stitchType }, [...types, stitchType]).changes.size).toBe(2);
      expect(planObjectStyle(project, ['p0', 'p2'], { stitchType }, types).changes.size).toBe(0);
    }
  });

  it('keeps moved stitches intact and regeneration paused after style and sequence edits', () => {
    const { project } = fixture();
    const { stitches, colorBlocks } = digitize({ design: project.design, embroidery: project.embroidery });
    const plan = createStitchPlanMeta({ project, stitches, colorBlocks });
    const initial = StitchEditingService.createFromPlan({ plan, stitches, colorBlocks });
    const row = initial.finalDocument.stitches.find(item => item.kind === 'normal')!;
    const moved = StitchEditingService.move(initial, [{ stitchId: row.id, x: row.x + 1, y: row.y }]);
    if (!moved.ok) throw Error('failed to prepare stitch edit');
    const edited = StitchEditingService.applyToProject(project, moved.editing);
    const original = structuredClone(edited.stitchEditing);
    applyObjectStyle(edited, planObjectStyle(edited, ['p0', 'p1'], { stitchType: 'bean' }, types));
    applyOrder(edited, ['e3', 'e0', 'e1', 'e2']);
    expect(edited.stitchEditing).toEqual(original);
    expect(StitchPlanService.canAutoDigitize(edited)).toBe(false);
  });
});

describe('sewing sequence', () => {
  const order = ['e0', 'e1', 'e2', 'e3'];
  it('transfers only the bounds and sewing metadata to the planner, independent of later edits', () => {
    const { project, paths } = fixture();
    const snapshot = structuredClone(sequenceInput(project));
    const plan = previewSequence(project);
    expect(Object.keys(snapshot)).toEqual(['rows', 'paths']);
    expect(snapshot.paths.get('p0')).not.toHaveProperty('rings');
    expect(snapshot.rows[0]).not.toHaveProperty('parameters');
    paths[1]!.locked = true;
    expect(planSequence(snapshot)).toEqual(plan);
    expect(previewSequence(project).ids).not.toEqual(plan.ids);
  });
  it('uses sewing order within non-contiguous drag groups and supports both edges', () => {
    expect(moveInOrder(order, ['e2', 'e0'], 'e3', true)).toEqual(['e1', 'e3', 'e0', 'e2']);
    expect(moveInOrder(order, ['e2', 'e0'], 'e3', false)).toEqual(['e1', 'e0', 'e2', 'e3']);
    expect(moveInOrder(order, ['e0'], 'e0', false)).toBe(order);
    expect(moveInOrder(order, ['missing'], 'e1', false)).toBe(order);
  });
  it('rejects stale permutations and displaced locks without changing layers', () => {
    const { project, paths } = fixture();
    paths[1]!.locked = true;
    for (const ids of [order.slice(1), [...order.slice(1), 'e3'], [...order.slice(1), 'gone'], [...order].reverse()]) {
      expect(validateOrder(project, ids).error).toBeTruthy();
    }
    expect(validateOrder(project, order)).toEqual({ changed: false, error: '' });
    const next = ['e0', 'e1', 'e3', 'e2'];
    expect(validateOrder(project, next).changed).toBe(true);
    const design = structuredClone(project.design);
    applyOrder(project, next);
    expect(sewingRows(project).map(row => row.id)).toEqual(next);
    expect(project.design).toEqual(design);
  });
  it('groups threads without mutating the preview input and keeps lower overlapping layers first', () => {
    const { project } = fixture();
    const plan = previewSequence(project);
    expect(plan.before.changes).toBe(3);
    expect(plan.after.changes).toBe(1);
    expect(plan.ids).toEqual(['e0', 'e2', 'e1', 'e3']);
    expect(sewingRows(project).map(row => row.id)).toEqual(order);
    const overlap = fixture([5, 25, 26, 65]).project;
    const safe = previewSequence(overlap);
    expect(safe.ids.indexOf('e1')).toBeLessThan(safe.ids.indexOf('e2'));
    expect(safe.after.changes).toBeLessThanOrEqual(safe.before.changes);
  });
  it.each(['lock', 'stop', 'missing'])('never plans across a %s boundary', boundary => {
    const { project, rows, paths } = fixture();
    if (boundary === 'lock') paths[1]!.locked = true;
    if (boundary === 'stop') rows[1]!.stopAfter = true;
    if (boundary === 'missing') paths.splice(1, 1);
    const plan = previewSequence(project);
    expect(plan.fixed).toBe(1);
    expect(plan.improved).toBe(false);
    expect(plan.ids).toEqual(order);
  });
  it('uses endpoints when available and proposes shorter travel only with a real gain', () => {
    const { project, rows } = fixture([5, 85, 25], []);
    expect(planSewingOrder(project.design, project.embroidery).orderedEmbroideryIds).toEqual(order.slice(0, 3));
    const plan = previewSequence(project);
    expect(plan.ids).toEqual(['e0', 'e2', 'e1']);
    expect(plan.after.distance).toBeLessThan(plan.before.distance);
    rows[0]!.endPoint = { x: 89, y: 9 };
    expect(previewSequence(project).improved).toBe(false);
  });
});
