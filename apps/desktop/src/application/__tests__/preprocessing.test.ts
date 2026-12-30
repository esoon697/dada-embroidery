import { describe, expect, it } from 'vitest';
import { createEmptyProject, type PathObject } from '@aemb/core';
import { dragPreview, type GeometryDrag } from '../../lib/designDrag';
import { canJoinDraft, createImportDraftItem, finishTrace, patchImportItem } from '../../state/importDraftSlice';
import { normalizeTraceOptions, traceRasterImage } from '../DesignImportService';

const project = createEmptyProject({ id: 'preview', name: 'Preview', widthMm: 120, heightMm: 120, appVersion: '1' });
const source = { fileName: 'art.png', mime: 'image/png', dataBase64: 'AQID', widthPx: 16, heightPx: 16 };
const options = normalizeTraceOptions({ maxColors: 6, removeBackground: false });
const result = traceRasterImage({
  payload: { source, options, canvasWidthMm: 120, canvasHeightMm: 120 },
  raster: { width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4).fill(255) },
  widthPx: 16, heightPx: 16,
});

function draft(id: string, token: number) {
  return {
    ...createImportDraftItem({ id, fileName: source.fileName, kind: 'image', source, traceOptions: options }),
    traceRequest: { token, projectId: project.manifest.id, widthMm: 120, heightMm: 120 },
  };
}

describe('shared bitmap preview state', () => {
  it('retains a one-pixel line while filtering isolated specks before tracing', () => {
    const width = 300;
    const data = new Uint8ClampedArray(width * width * 4);
    for (let x = 10; x < 30; x++) data[(20 * width + x) * 4 + 3] = 255;
    data[3] = 255;
    const trace = (thinLinesToStitches: boolean) => traceRasterImage({
      payload: {
        source: { ...source, widthPx: width, heightPx: width },
        options: { ...options, thinLinesToStitches, ignoreSpecksMm: 1 },
        canvasWidthMm: 120, canvasHeightMm: 120,
      },
      raster: { width, height: width, data }, widthPx: width, heightPx: width,
    });
    expect(trace(false).objects).toHaveLength(0);
    const fine = trace(true);
    expect(fine.objects).toHaveLength(1);
    expect(fine.objects[0]!.rings[0]).toHaveLength(4);
    expect(fine.warnings).toContain('已过滤 1 个小于 1 mm 的杂点。');
  });

  it('discards superseded successes, errors and removed jobs independently for each item', () => {
    const active = { activeId: 'b', items: [draft('a', 3), draft('b', 2)] };
    expect(finishTrace(active, 'a', 1, { result })).toBe(active);
    expect(finishTrace(active, 'a', 1, { error: 'late' })).toBe(active);
    expect(finishTrace(active, 'deleted', 4, { result })).toBe(active);
    const wrongOptions = { ...result, options: { ...result.options, maxColors: 12 } };
    expect(finishTrace(active, 'a', 3, { result: wrongOptions }).items[0]?.status).toBe('error');
    const next = finishTrace(active, 'a', 3, { result });
    expect(next.activeId).toBe('b');
    expect(next.items[1]).toBe(active.items[1]);
    expect(canJoinDraft(next.items[0]!, project)).toBe(true);
    expect(canJoinDraft(next.items[1]!, project)).toBe(false);
    const failed = finishTrace(next, 'b', 2, { error: 'failed' });
    expect(failed.items[1]).toMatchObject({ status: 'error', error: 'failed' });
    expect(finishTrace(failed, 'b', 2, { result })).toBe(failed);
  });

  it('only accepts populated, current, unsubmitted results for the same project and canvas', () => {
    const initial = { activeId: 'a', items: [draft('a', 8)] };
    const ready = finishTrace(initial, 'a', 8, { result });
    const item = ready.items[0]!;
    expect(canJoinDraft(item, project)).toBe(true);
    expect(canJoinDraft({ ...item, traceOptions: { ...options, maxColors: 4 } }, project)).toBe(false);
    const done = patchImportItem(ready, 'a', { status: 'done' }).items[0]!;
    const joined = structuredClone(project);
    const object = structuredClone(result.objects[0]!);
    object.sourceRef.artworkSourceId = 'a';
    joined.design.objects.push(object);
    expect(canJoinDraft(done, joined)).toBe(false);
    expect(canJoinDraft(done, project)).toBe(true); // undo removed all links
    expect(canJoinDraft({ ...item, status: 'processing' }, project)).toBe(false);
    expect(canJoinDraft({ ...item, traceResult: { ...result, objects: [] } }, project)).toBe(false);
    const other = structuredClone(project);
    other.design.canvas.widthMm++;
    expect(canJoinDraft(item, other)).toBe(false);
    other.design.canvas.widthMm--;
    other.manifest.id = 'other';
    expect(canJoinDraft(item, other)).toBe(false);
  });
});

describe('geometry drag previews', () => {
  it('only replaces the affected vertex and shares unrelated rings, never accumulating pointer deltas', () => {
    const object = structuredClone(result.objects[0]!);
    object.rings.push([{ x: 50, y: 50 }, { x: 55, y: 50 }, { x: 55, y: 55 }]);
    const initial = structuredClone(object);
    const drag: GeometryDrag = { object, pointerId: 1, start: { x: 10, y: 10 }, node: { ring: 0, index: 0 } };
    expect(dragPreview(drag, drag.start)).toBeNull();
    dragPreview(drag, { x: 20, y: 20 });
    const node = dragPreview(drag, { x: 13, y: 9 }) as PathObject;
    expect(node.rings[0]![0]!.x).toBe(object.rings[0]![0]!.x + 3);
    expect(node.rings[0]![1]).toBe(object.rings[0]![1]);
    expect(node.rings[1]).toBe(object.rings[1]);
    const moved = dragPreview({ ...drag, node: undefined }, { x: 13, y: 9 }) as PathObject;
    expect(moved.rings[1]![0]).toEqual({ x: 53, y: 49 });
    expect(object).toEqual(initial);
    expect(dragPreview({ ...drag, object: { ...object, locked: true } }, { x: 20, y: 12 })).toBeNull();
  });
});
