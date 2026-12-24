import { describe, expect, it } from 'vitest';
import {
  createEmbroideryObject, createEmptyProject, createPathObject, createStitchPlanMeta,
  decodeProject, digitize, DigitizeObjectCache, encodeProject,
  type ProjectSnapshot, type StitchEditingState,
} from '@aemb/core';
import { StitchEditingService as edits, type StitchEditOutcome } from '../StitchEditingService';
import { StitchPlanService } from '../StitchPlanService';
import { prepareStitchRework } from '../StitchReworkService';

function apply(result: StitchEditOutcome) {
  if (!result.ok) throw Error(result.message);
  return result.editing;
}

function generate(project: ProjectSnapshot, id: string) {
  const output = digitize({ design: project.design, embroidery: structuredClone(project.embroidery) });
  const plan = createStitchPlanMeta({ project, stitches: output.stitches, colorBlocks: output.colorBlocks, id });
  return { output, plan };
}

function fixture() {
  const project = createEmptyProject({ id: 'rework', name: 'rework', appVersion: '0.2.0', widthMm: 120, heightMm: 120 });
  for (const [i, x] of [5, 40, 75].entries()) {
    const path = createPathObject({ name: '区域' + i, zOrder: i, fillColor: '#c62828', sourceRef: { kind: 'manual', tool: 'test' },
      rings: [[{ x, y: 5 }, { x: x + 20, y: 5 }, { x: x + 20, y: 25 }, { x, y: 25 }]] });
    path.id = 'p' + i;
    project.design.objects.push(path);
    project.embroidery.objects.push(createEmbroideryObject(path.id, 'th_red', 'fill', i, { densityMm: 0.6 }));
  }
  const { output, plan } = generate(project, 'before');
  project.runtime = { schemaVersion: 2, plan, run: null, quality: null, validation: [], warnings: [], exports: [] };
  const initial = edits.createFromPlan({ plan, ...output });
  const target = initial.basePlan.stitches.find(s => s.kind === 'normal' && s.sourceObjectId === 'p1')!;
  const moved = apply(edits.move(initial, [{ stitchId: target.id, x: target.x + 0.5, y: target.y }]));
  return { project: edits.applyToProject(project, moved), initial, target };
}

function rework(project: ProjectSnapshot, replace = false) {
  const { output, plan } = generate(project, 'after');
  return prepareStitchRework(project, plan, output, replace);
}

describe('protected stitch rework', () => {
  it('moves stable IDs across a changed prefix, supports undo/redo and survives save/reopen', () => {
    const { project, target } = fixture();
    project.embroidery.objects[0]!.stitchType = 'running';
    const { output, plan } = generate(project, 'after');
    const result = prepareStitchRework(project, plan, output);
    if (!result.ok) throw Error(result.reason);
    const { editing } = result;
    const index = (state: StitchEditingState) => state.basePlan.stitches.findIndex(s => s.id === target.id);
    expect(index(editing)).toBeGreaterThan(0);
    expect(index(editing)).not.toBe(index(project.stitchEditing!));
    expect(editing.finalDocument.stitches[index(editing)]!.x).toBe(target.x + 0.5);
    expect(editing.editLayer.operations).toEqual(project.stitchEditing!.editLayer.operations);
    expect(editing.editLayer.operations).not.toBe(project.stitchEditing!.editLayer.operations);
    const published = edits.applyToProject(project, editing);
    published.runtime!.plan = plan;
    expect(StitchPlanService.isFresh(published)).toBe(true);
    const saved = decodeProject(encodeProject(published)).project;
    const undone = apply(edits.undo(saved.stitchEditing!));
    expect(undone.finalDocument.stitches[index(editing)]!.x).toBe(target.x);
    expect(apply(edits.redo(undone)).finalDocument.digest).toBe(editing.finalDocument.digest);
  });

  it('replays inserted anchors and their dependent redo stack in actual redo order', () => {
    const { project, initial, target } = fixture();
    const inserted = apply(edits.insert(initial, { id: 'manual', afterStitchId: target.id, x: 41, y: 9 }));
    const changed = apply(edits.changeKind(inserted, [{ stitchId: 'manual', kind: 'jump' }]));
    const undone = apply(edits.undo(apply(edits.undo(changed))));
    const redoOnly = edits.applyToProject(project, undone);
    expect(StitchPlanService.canAutoDigitize(redoOnly)).toBe(false);
    expect(edits.redigitizeConflict(redoOnly).operationCount).toBe(2);
    redoOnly.embroidery.objects[2]!.threadColorId = 'th_black';
    const result = rework(redoOnly);
    if (!result.ok) throw Error(result.reason);
    const redone = apply(edits.redo(apply(edits.redo(result.editing))));
    expect(redone.finalDocument.stitches.find(s => s.id === 'manual')?.kind).toBe('jump');
    expect(edits.validate(redone)).toEqual([]);
  });

  it('preserves a deletion after changing the sewing order', () => {
    const { project, target } = fixture();
    const removed = edits.applyToProject(project, apply(edits.delete(project.stitchEditing!, [target.id])));
    removed.embroidery.objects.forEach(row => row.sequence = 2 - row.sequence);
    const result = rework(removed);
    if (!result.ok) throw Error(result.reason);
    expect(result.editing.finalDocument.stitches.some(s => s.id === target.id)).toBe(false);
    expect(apply(edits.undo(result.editing)).finalDocument.stitches.some(s => s.id === target.id)).toBe(true);
  });

  it.each(['thread', 'geometry', 'deleted', 'engine', 'canvas', 'missing-snapshot', 'source-less'])(
    'aborts the entire update on %s conflict and keeps the original edit layer', reason => {
      const { project } = fixture();
      const path = project.design.objects[1]!;
      if (reason === 'thread') project.embroidery.objects[1]!.threadColorId = 'th_blue';
      if (reason === 'geometry' && path.type === 'path') path.rings[0]![0]!.x++;
      if (reason === 'deleted') { project.design.objects.splice(1, 1); project.embroidery.objects.splice(1, 1); }
      if (reason === 'engine') project.runtime!.plan!.parameterSnapshot!.engine.id = 'another';
      if (reason === 'canvas') project.design.canvas.widthMm++;
      if (reason === 'missing-snapshot') delete project.runtime!.plan!.parameterSnapshot;
      if (reason === 'source-less') {
        project.stitchEditing = apply(edits.insert(project.stitchEditing!, { afterStitchId: null, x: 2, y: 2 }));
      }
      const original = structuredClone(project.stitchEditing);
      expect(rework(project).ok).toBe(false);
      expect(project.stitchEditing).toEqual(original);
      const reset = rework(project, true);
      expect(reset.ok && reset.editing.editLayer.operations.length).toBe(0);
    });

  it('checks generated coordinates even when the object input looks unchanged', () => {
    const { project } = fixture();
    const { output, plan } = generate(project, 'after');
    output.stitches.find(row => row.kind === 'normal' && row.sourceObjectId === 'p1')!.y += 0.01;
    expect(prepareStitchRework(project, plan, output).ok).toBe(false);
  });
});

describe('builtin object-local reuse', () => {
  it('matches cold stitches, color blocks and statistics across input changes and cancellation', () => {
    const { project } = fixture();
    const objectCache = new DigitizeObjectCache();
    const check = () => {
      const warm = digitize(project, { objectCache });
      const cold = digitize(project);
      expect(warm.stitches).toEqual(cold.stitches);
      expect(warm.colorBlocks).toEqual(cold.colorBlocks);
      expect(warm.stats).toEqual(cold.stats);
      expect(warm.warnings).toEqual(cold.warnings);
      return warm;
    };
    const first = check();
    expect(objectCache.reused).toBe(0);
    first.stitches[1]!.x++;
    check();
    expect(objectCache.reused).toBe(3);
    project.embroidery.objects[2]!.parameters.angleDeg = 31;
    check();
    expect(objectCache.reused).toBe(2);
    project.embroidery.objects[0]!.threadColorId = 'th_blue';
    project.embroidery.objects[1]!.trimAfter = true;
    project.embroidery.objects[1]!.stopAfter = true;
    check();
    expect(objectCache.reused).toBe(3);
    const controller = new AbortController();
    expect(() => digitize(project, { objectCache, signal: controller.signal, onProgress: () => controller.abort() })).toThrow();
    check();
    expect(objectCache.reused).toBe(3);
    project.embroidery.objects[0]!.endPoint = { x: 41, y: 10 };
    check();
    expect(objectCache.reused).toBe(2);
  });
});
