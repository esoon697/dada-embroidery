import { createElement, type SetStateAction } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  createAsset, createEmbroideryObject, createEmptyProject, createImageObject,
  createPathObject, normalizeStitchInput, objectBounds, type PathObject, type Vec2,
} from '@aemb/core';
import { dragPreview } from '../../lib/designDrag';
import { useDesignController } from '../../state/controllers/designController';
import { useHistoryController } from '../../state/controllers/historyController';
import type { WorkspaceInternalState } from '../../state/workspaceController';
import type { WorkspaceControllerContext } from '../../state/workspaceControllerContext';

const blank = (id: string) => createEmptyProject({ id, name: id, appVersion: '0.2.0', widthMm: 100, heightMm: 100 });

function setup() {
  const project = blank('source');
  const path = createPathObject({
    name: '叶片', fillColor: '#008844', zOrder: 1,
    rings: [[{ x: 10, y: 20 }, { x: 15, y: 20 }, { x: 12, y: 30 }]],
    sourceRef: { kind: 'svg', artworkSourceId: 'original', regionKey: 'leaf' },
  });
  const row = createEmbroideryObject(path.id, project.embroidery.threadPalette[0].id, 'fill', 2, { angleDeg: 31 });
  project.design.objects.push(path);
  project.embroidery.objects.push(row);
  const stateRef = { current: {
    project, selectedId: path.id, selectedIds: [path.id], past: [], future: [], warnings: [], validation: [], artworkSources: [],
  } as unknown as WorkspaceInternalState };
  const setState = (next: SetStateAction<WorkspaceInternalState>) => {
    stateRef.current = typeof next === 'function' ? next(stateRef.current) : next;
  };
  const ctx = { stateRef, setState, notify: vi.fn(), ensureEditable: () => true } as unknown as WorkspaceControllerContext;
  let actions!: ReturnType<typeof useDesignController>;
  function Harness() {
    ctx.history = useHistoryController(ctx);
    actions = useDesignController(ctx);
    return null;
  }
  renderToString(createElement(Harness));
  return { path, row, stateRef, actions, history: ctx.history };
}

describe('copying embroidery with absolute coordinates', () => {
  it.each(['duplicate', 'paste'])('translates all existing controls by the same 4 mm as the shape on %s', operation => {
    const { actions, stateRef, path, row, history } = setup();
    row.startPoint = { x: 0, y: 3.25 };
    row.endPoint = { x: 13.5, y: 20 };
    row.parameters.directionCenterMm = { x: 12, y: 21 };
    row.stopAfter = true;
    const original = structuredClone(row);
    if (operation === 'duplicate') actions.duplicateObject(path.id);
    else { actions.copySelected(); actions.pasteClipboard(); }
    const { project, selectedId, past } = stateRef.current;
    expect(past).toHaveLength(1);
    expect(project.design.objects[0]).toEqual(path);
    expect(project.embroidery.objects[0]).toEqual(original);
    expect(row).toEqual(original);
    const copy = project.design.objects[1];
    expect(copy).toMatchObject({ id: selectedId, name: '叶片 副本', zOrder: 2 });
    expect(copy.sourceRef).toEqual({ kind: 'svg' });
    const clone = project.embroidery.objects[1];
    expect(clone.id).not.toBe(row.id);
    expect(clone).toMatchObject({ designObjectId: copy.id, sequence: 3, status: 'stale', stopAfter: true });
    expect(normalizeStitchInput(project).objects[1]).toMatchObject({
      rings: [[[14, 24], [19, 24], [16, 34]]],
      startPoint: { x: 4, y: 7.25 }, endPoint: { x: 17.5, y: 24 },
      parameters: { angleDeg: 31, directionCenterMm: { x: 16, y: 25 } },
    });
    history.undo();
    expect(stateRef.current.project.embroidery.objects).toEqual([original]);
    history.redo();
    expect(stateRef.current.project.embroidery.objects[1]).toEqual(clone);
  });

  it('reuses an unchanged clipboard across projects and handles aliased points once each', () => {
    const { actions, stateRef, row } = setup();
    row.startPoint = row.endPoint = row.parameters.directionCenterMm = { x: 10, y: 12 };
    actions.copySelected();
    row.startPoint.x = 50;
    stateRef.current.project = blank('destination');
    actions.pasteClipboard();
    actions.pasteClipboard();
    const [first, second] = stateRef.current.project.embroidery.objects;
    expect(first.id).not.toBe(second.id);
    expect(first.designObjectId).not.toBe(second.designObjectId);
    for (const clone of [first, second]) {
      expect(clone.startPoint).toEqual({ x: 14, y: 16 });
      expect(clone.endPoint).toEqual(clone.startPoint);
      expect(clone.parameters.directionCenterMm).toEqual(clone.startPoint);
      expect(clone.endPoint).not.toBe(clone.startPoint);
    }
    expect(row.endPoint).toEqual({ x: 50, y: 12 });
  });

  it('does not invent missing control points or embroidery rows for a reference image', () => {
    const { actions, stateRef, row, path } = setup();
    actions.duplicateObject(path.id);
    const clone = stateRef.current.project.embroidery.objects[1];
    expect(clone).not.toHaveProperty('startPoint');
    expect(clone).not.toHaveProperty('endPoint');
    expect(clone.parameters).toEqual(row.parameters);
    const asset = createAsset({ kind: 'import-image', mime: 'image/png', dataBase64: 'AQ==', widthPx: 1, heightPx: 1 });
    const image = createImageObject({ name: '参考图', x: 3, y: 7, widthMm: 10, heightMm: 20,
      sourceRef: { kind: 'manual', tool: 'test' }, zOrder: 1, assetId: asset.id });
    stateRef.current.project.design.assets[asset.id] = asset;
    stateRef.current.project.design.objects.push(image);
    actions.setSelected(image.id);
    actions.copySelected();
    stateRef.current.project = blank('destination');
    actions.pasteClipboard();
    expect(stateRef.current.project.design.objects[0]).toMatchObject({ x: 7, y: 11, assetId: asset.id });
    expect(stateRef.current.project.design.assets[asset.id]).toEqual(asset);
    expect(stateRef.current.project.embroidery.objects).toHaveLength(0);
    expect(image).toMatchObject({ x: 3, y: 7 });
  });
});

function withControls() {
  const fixture = setup();
  const { row, path, stateRef } = fixture;
  row.startPoint = { x: 9, y: 19 };
  row.endPoint = { x: 15, y: 20 };
  row.parameters.directionCenterMm = { x: 12, y: 24 };
  const original = structuredClone(row);
  const shape = () => stateRef.current.project.design.objects[0] as PathObject;
  const controls = () => stateRef.current.project.embroidery.objects[0];
  const check = (map: (p: Vec2) => Vec2) => {
    const near = (actual: Vec2, wanted: Vec2) => {
      expect(actual.x).toBeCloseTo(wanted.x, 8);
      expect(actual.y).toBeCloseTo(wanted.y, 8);
    };
    const input = normalizeStitchInput(stateRef.current.project).objects[0];
    near(input.startPoint!, map(original.startPoint!));
    near(input.endPoint!, map(original.endPoint!));
    near(input.parameters.directionCenterMm!, map(original.parameters.directionCenterMm!));
    expect(input.parameters.angleDeg).toBe(original.parameters.angleDeg);
    path.rings.forEach((ring, i) => ring.forEach((pt, j) => near(shape().rings[i][j], map(pt))));
    expect(row).toEqual(original);
  };
  return { ...fixture, original, shape, controls, check };
}

describe('moving embroidery controls with the workbench geometry', () => {
  it('scales about the upper left and then translates, with undo and redo in one history entry', () => {
    const { path, actions, check, controls, history, original, stateRef } = withControls();
    actions.setObjectBounds(path.id, { x: 16, y: 18, width: 10 });
    const transformed = ({ x, y }: Vec2) => ({ x: 16 + (x - 10) * 2, y: 18 + (y - 20) * 2 });
    check(transformed);
    expect(controls().status).toBe('stale');
    expect(stateRef.current.past).toHaveLength(1);
    history.undo();
    expect(controls()).toEqual(original);
    history.redo();
    check(transformed);
  });

  it.each(['horizontal', 'vertical', 'both'] as const)('centers along %s', axis => {
    const { path, actions, check } = withControls();
    actions.centerObject(path.id, axis);
    check(({ x, y }) => ({ x: axis === 'vertical' ? x : x + 37.5, y: axis === 'horizontal' ? y : y + 25 }));
  });

  it('scales from the shape center and moves to the canvas center on fit', () => {
    const { path, actions, check } = withControls();
    actions.fitObjectToCanvas(path.id);
    check(({ x, y }) => ({ x: 50 + 9 * (x - 12.5), y: 50 + 9 * (y - 25) }));
  });

  it('rotates a lettering line about its own center, then mirrors its controls with the glyphs', () => {
    const { path, actions, check, shape } = withControls();
    path.lettering = { font: 'Arial', text: 'A', heightMm: 10, spacingMm: 1, ringCounts: [1] };
    actions.rotateObject(path.id, 90);
    check(({ x, y }) => ({ x: 12.5 - (y - 25), y: 25 + (x - 12.5) }));
    actions.flipObject(path.id, 'horizontal');
    check(({ x, y }) => ({ x: 12.5 + (y - 25), y: 25 + (x - 12.5) }));
    actions.flipObject(path.id, 'vertical');
    check(({ x, y }) => ({ x: 12.5 + (y - 25), y: 25 - (x - 12.5) }));
    expect(shape().lettering!.matrix![1]).toBeCloseTo(1);
    expect(shape().lettering!.matrix![2]).toBeCloseTo(-1);
  });

  it('translates all contours on a pointer drag and leaves controls alone on a single-node edit', () => {
    const { path, actions, check, shape, controls } = withControls();
    path.rings.push([{ x: 11, y: 21 }, { x: 12, y: 23 }, { x: 13, y: 21 }]);
    const drag = { start: { x: 3, y: 7 }, pointerId: 1, object: path };
    const moved = dragPreview(drag, { x: 5.125, y: 2 })!;
    actions.commitGeometryDrag(path, moved, '移动对象');
    check(({ x, y }) => ({ x: x + 2.125, y: y - 5 }));
    const before = structuredClone(controls());
    const node = dragPreview({ ...drag, object: shape(), node: { ring: 0, index: 0 } }, { x: 1, y: 2 })!;
    actions.commitGeometryDrag(shape(), node, '编辑节点');
    expect(shape().rings[0][0]).toEqual({ x: 10.125, y: 10 });
    expect(controls()).toEqual(before);
  });

  it.each(['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom', 'horizontal', 'vertical'] as const)(
    'applies each selected object’s own offset for %s and leaves unselected rows unchanged', mode => {
      const { stateRef, actions } = withControls();
      const source = stateRef.current.project;
      for (const [x, y] of [[21, 33], [58, 65], [77, 80]]) {
        const path = createPathObject({ name: '方块', fillColor: '#ffffff', zOrder: source.design.objects.length,
          rings: [[{ x, y }, { x: x + 6, y }, { x: x + 6, y: y + 8 }, { x, y: y + 8 }]],
          sourceRef: { kind: 'manual', tool: 'test' } });
        const row = createEmbroideryObject(path.id, 'th_red', 'fill', 2 + path.zOrder);
        row.startPoint = row.endPoint = row.parameters.directionCenterMm = { x: x + 1, y: y + 2 };
        source.design.objects.push(path);
        source.embroidery.objects.push(row);
      }
      const ids = source.design.objects.slice(0, 3).map(obj => obj.id);
      if (mode === 'horizontal' || mode === 'vertical') actions.distributeObjects(ids, mode);
      else actions.alignObjects(ids, mode);
      const after = stateRef.current.project;
      expect(after.design.objects[3]).toEqual(source.design.objects[3]);
      expect(after.embroidery.objects[3]).toEqual(source.embroidery.objects[3]);
      let moved = 0;
      for (const i of [0, 1, 2]) {
        const oldBox = objectBounds(source.design.objects[i]), box = objectBounds(after.design.objects[i]);
        const dx = box.minX - oldBox.minX, dy = box.minY - oldBox.minY;
        if (dx || dy) moved++;
        const before = source.embroidery.objects[i], row = after.embroidery.objects[i];
        const shift = (p: Vec2) => ({ x: p.x + dx, y: p.y + dy });
        expect(row.startPoint).toEqual(shift(before.startPoint!));
        expect(row.endPoint).toEqual(shift(before.endPoint!));
        expect(row.parameters.directionCenterMm).toEqual(shift(before.parameters.directionCenterMm!));
      }
      expect(moved).toBeGreaterThan(0);
    });

  it('leaves automatic controls unset and refuses outdated drag commits', () => {
    const { path, row, stateRef, actions } = setup();
    const moved = dragPreview({ object: path, start: { x: 1, y: 2 }, pointerId: 1 }, { x: 2, y: 3 })!;
    actions.setObjectBounds(path.id, { height: 8 });
    actions.rotateObject(path.id, 37);
    actions.flipObject(path.id, 'vertical');
    actions.centerObject(path.id, 'both');
    const before = stateRef.current;
    actions.commitGeometryDrag({ ...path, updatedAt: 'old' }, moved, '移动对象');
    expect(stateRef.current).toBe(before);
    expect(before.project.embroidery.objects[0]).toEqual(row);
  });
});
