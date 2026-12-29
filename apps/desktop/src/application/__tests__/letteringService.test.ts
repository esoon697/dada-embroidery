import { describe, expect, it } from 'vitest';
import {
  applySimplify, createEmptyProject, decodeProject, encodeProject, objectBounds, pathParts, validLettering,
  type PathObject,
} from '@aemb/core';
import { dragPreview } from '../../lib/designDrag';
import { placeLettering, prepareLettering, prepareOutlineConversion, transformLettering } from '../LetteringService';

const settings = { text: 'OI', font: 'Unavailable Family', heightMm: 10, spacingMm: 2 };
function rect(x: number, y: number, w: number, h: number) {
  return [{ x, y }, { x: x+w, y }, { x: x+w, y: y+h }, { x, y: y+h }];
}
const shapes = [[rect(0,0,10,10), rect(2,2,6,6).reverse()], [rect(12,0,2,10)]];
function fixture() {
  const project = createEmptyProject({ id: 'line', name: '姓名', appVersion: '0.2.0', widthMm: 120, heightMm: 100 });
  const parts = placeLettering(shapes, project, null);
  const input = { settings, parts, target: null, threadId: project.embroidery.threadPalette[0]!.id };
  const change = prepareLettering(project, input)!;
  change.apply(project);
  const target = project.design.objects[0] as PathObject;
  return { project, target, row: project.embroidery.objects[0]!, input };
}

describe('editable lettering commands', () => {
  it('places a single centered line and drags every ring without exposing nodes', () => {
    const { project, target, row } = fixture();
    expect(project.design.objects).toHaveLength(1);
    expect(project.embroidery.objects).toHaveLength(1);
    expect(row).toMatchObject({ designObjectId: target.id, stitchType: 'tatami' });
    expect(objectBounds(target)).toMatchObject({ minX: 53, maxX: 67, minY: 45, maxY: 55 });
    const drag = { object: target, start: { x: 4, y: 3 }, pointerId: 1 };
    const point = { x: 6, y: 2 };
    expect(dragPreview({ ...drag, node: { ring: 1, index: 0 } }, point)).toBeNull();
    const moved = dragPreview(drag, point) as PathObject;
    expect(moved.rings).toEqual(target.rings.map(r => r.map(({ x, y }) => ({ x: x+2, y: y-1 }))));
    expect(moved.lettering).toEqual(target.lettering);
  });

  it('preserves placement, rotation, mirroring, scale, custom name and stitch settings on re-edit', () => {
    const { project, target, input, row } = fixture();
    target.name = '胸标';
    row.parameters.angleDeg = 31;
    transformLettering(target, [0,-1,1,0]);
    transformLettering(target, [-1,0,0,1]);
    transformLettering(target, [2,0,0,2]);
    target.rings = placeLettering(shapes, project, target).flat();
    const moved = dragPreview({ object: target, pointerId: 1, start: { x: 0, y: 0 } }, { x: 6, y: -3 }) as PathObject;
    project.design.objects[0] = moved;
    const parts = placeLettering([shapes[0]!], project, moved);
    prepareLettering(project, { ...input, target: moved, settings: { ...settings, text: 'O' }, parts })!.apply(project);
    const edited = project.design.objects[0] as PathObject;
    expect(edited).toMatchObject({ id: target.id, name: '胸标', lettering: { text: 'O', ringCounts: [2] } });
    expect(edited.rings[0]!.slice(0, 3)).toEqual([{ x: 56, y: 37 }, { x: 56, y: 57 }, { x: 76, y: 57 }]);
    expect(project.embroidery.objects).toEqual([{ ...row, status: 'stale' }]);
  });

  it('reopens without the original font and keeps frozen geometry for thread-only changes', () => {
    const { project, input } = fixture();
    const loaded = decodeProject(encodeProject(project)).project;
    const target = loaded.design.objects[0] as PathObject;
    expect(validLettering(target)).toBe(true);
    expect(prepareLettering(loaded, { ...input, target })).toBeNull();
    const thread = loaded.embroidery.threadPalette[1]!;
    prepareLettering(loaded, { ...input, target, threadId: thread.id, parts: [shapes[0]!] })!.apply(loaded);
    expect(loaded.design.objects[0]).toEqual({ ...target, updatedAt: loaded.design.objects[0]!.updatedAt, fillColor: thread.hex });
    expect(loaded.embroidery.objects[0]!.threadColorId).toBe(thread.id);
  });

  it('releases holes with their own outlines and moves trailing rows in one change', () => {
    const { project, target, row, input } = fixture();
    const trailing = prepareLettering(project, input)!;
    trailing.apply(project);
    Object.assign(row, { startPoint: { x: 1, y: 2 }, endPoint: { x: 5, y: 6 }, trimBefore: false, trimAfter: true, stopAfter: true });
    const draft = structuredClone(project);
    prepareOutlineConversion(project, target)(draft);
    const objects = draft.design.objects as PathObject[];
    expect(objects.map(o => o.zOrder)).toEqual([0,1,2]);
    expect(objects.slice(0,2).map(o => o.rings)).toEqual(pathParts(target));
    expect(objects.slice(0,2).every(o => !o.lettering)).toBe(true);
    const [first, last, next] = draft.embroidery.objects;
    expect(first).toMatchObject({ id: row.id, sequence: 0, startPoint: row.startPoint, trimBefore: false, trimAfter: false, stopAfter: false });
    expect(first?.endPoint).toBeUndefined();
    expect(last).toMatchObject({ sequence: 1, endPoint: row.endPoint, trimBefore: true, trimAfter: true, stopAfter: true });
    expect(last?.startPoint).toBeUndefined();
    expect(next).toMatchObject({ sequence: 2, designObjectId: trailing.id });
    expect(project.design.objects).toHaveLength(2);
    expect(validLettering(target)).toBe(true);
  });

  it('protects locked, stale and invalid input without changing the project', () => {
    const { project, input, target } = fixture();
    expect(() => prepareLettering(project, { ...input, target: { ...target, updatedAt: 'old' } })).toThrow('变化');
    expect(() => prepareLettering(project, { ...input, threadId: 'missing' })).toThrow('绣线');
    expect(() => prepareLettering(project, { ...input, parts: [[rect(-1,1,4,5)]] })).toThrow('画布');
    expect(() => prepareLettering(project, { ...input, settings: { ...settings, heightMm: 0 } })).toThrow('字高');
    target.locked = true;
    expect(() => prepareLettering(project, { ...input, target })).toThrow('解锁');
    expect(() => prepareOutlineConversion(project, target)).toThrow('解锁');
    expect(project.design.objects).toHaveLength(1);
  });

  it('centers new text in the intersection of canvas and hoop and rejects overflow', () => {
    const { project, input } = fixture();
    project.design.canvas = { widthMm: 300, heightMm: 80 };
    project.runtime!.selectedHoopId = 'hoop_100x100';
    const parts = placeLettering(shapes, project, null);
    expect(parts[0]![0]![0]).toEqual({ x: 43, y: 35 });
    expect(() => prepareLettering(project, { ...input, parts: [[rect(94,20,10,10)]] })).toThrow('绣框');
  });

  it('keeps overlapping editable copies intact through tiny-detail removal and union', () => {
    const { project, input } = fixture();
    prepareLettering(project, input)!.apply(project);
    for (const minAreaMm2 of [1, 100]) {
      const { design, embroidery } = applySimplify(project.design, project.embroidery, {
        minAreaMm2, removeSmallDetails: true, mergeCompatibleObjects: true,
      });
      expect(design.objects).toEqual(project.design.objects);
      expect(embroidery.objects).toHaveLength(2);
    }
  });

  it('reports corrupt grouping on load and retains all saved rings', () => {
    const { project, target } = fixture();
    target.lettering!.ringCounts = [2,2];
    const loaded = decodeProject(encodeProject(project));
    expect(loaded.warnings.some(w => w.code === 'bad-lettering')).toBe(true);
    const restored = loaded.project.design.objects[0] as PathObject;
    expect(restored.lettering).toBeUndefined();
    expect(restored.rings).toEqual(target.rings);
  });
});
