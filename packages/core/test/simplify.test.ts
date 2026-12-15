import { describe, expect, it } from 'vitest';
import {
  applySimplify,
  createDesignDocument,
  createEmbroideryDocument,
  createEmbroideryObject,
  createPathObject,
} from '../src/index.js';

const square = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

describe('simplify design', () => {
  it('removes tiny details, merges close colours, reorders and connects short jumps', () => {
    const design = createDesignDocument({ widthMm: 120, heightMm: 120 }, 'simplify');
    const embroidery = createEmbroideryDocument();
    embroidery.threadPalette = [
      { id: 'th_red', name: 'Red', hex: '#c62828', catalog: '' },
      { id: 'th_red2', name: 'Near Red', hex: '#c82828', catalog: '' },
      { id: 'th_blue', name: 'Blue', hex: '#1565c0', catalog: '' },
    ];
    const add = (name: string, x0: number, y0: number, x1: number, y1: number, z: number, thread: string) => {
      const path = createPathObject({
        name,
        rings: [square(x0, y0, x1, y1)],
        fillColor: '#ccc',
        sourceRef: { kind: 'manual', tool: 'test' },
        zOrder: z,
      });
      design.objects.push(path);
      const emb = createEmbroideryObject(path.id, thread, 'fill', z, { densityMm: 0.5 });
      embroidery.objects.push(emb);
      return { path, emb };
    };
    const bigRed = add('BigRed', 10, 10, 50, 50, 0, 'th_red');
    const nearRed = add('NearRed', 54, 10, 70, 30, 1, 'th_red2');
    const tinyBlue = add('TinyBlue', 100, 100, 100.8, 100.8, 2, 'th_blue');
    bigRed.emb.trimAfter = true;
    nearRed.emb.trimBefore = true;

    const beforeSourceObjects = design.objects.length;
    const result = applySimplify(design, embroidery, {
      mergeSimilarColors: true,
      colorThreshold: 10,
      removeSmallDetails: true,
      minAreaMm2: 1,
      connectShortJumps: true,
      maxConnectDistanceMm: 8,
      autoSort: true,
    });

    expect(result.summary.removedObjectIds).toEqual([tinyBlue.path.id]);
    expect(result.design.objects).toHaveLength(2);
    expect(result.embroidery.threadPalette.map((thread) => thread.id)).not.toContain('th_red2');
    expect(result.embroidery.objects.find((item) => item.designObjectId === nearRed.path.id)!.threadColorId).toBe('th_red');
    expect(result.summary.mergedThreads).toHaveLength(1);
    expect(result.summary.mergedThreads[0]!.to).toBe('th_red');
    expect(result.summary.connectedObjectIds).toContain(nearRed.emb.id);
    expect(result.embroidery.objects.find((item) => item.id === nearRed.emb.id)!.trimBefore).toBe(false);
    expect(result.embroidery.objects.find((item) => item.id === bigRed.emb.id)!.trimAfter).toBe(false);
    // Source documents must stay untouched for preview/cancel semantics.
    expect(design.objects).toHaveLength(beforeSourceObjects);
    expect(embroidery.objects.find((item) => item.id === bigRed.emb.id)!.trimAfter).toBe(true);
  });

  it('unions touching compatible objects when mergeCompatibleObjects is enabled', () => {
    const design = createDesignDocument({ widthMm: 120, heightMm: 120 }, 'merge-shapes');
    const embroidery = createEmbroideryDocument();
    embroidery.threadPalette = [{ id: 'th_red', name: 'Red', hex: '#c62828', catalog: '' }];
    const add = (name: string, x0: number, x1: number, z: number) => {
      const path = createPathObject({
        name,
        rings: [square(x0, 10, x1, 30)],
        fillColor: '#c62828',
        sourceRef: { kind: 'manual', tool: 'test' },
        zOrder: z,
      });
      design.objects.push(path);
      embroidery.objects.push(createEmbroideryObject(path.id, 'th_red', 'fill', z, { densityMm: 0.5 }));
      return path;
    };
    add('Left', 10, 20, 0);
    add('Right', 20, 30, 1);
    // A third identical object that is far away must stay separate.
    add('Far', 70, 80, 2);
    const result = applySimplify(design, embroidery, {
      mergeSimilarColors: false,
      removeSmallDetails: false,
      connectShortJumps: false,
      autoSort: false,
      mergeCompatibleObjects: true,
    });
    expect(result.summary.mergedObjectCount).toBe(1);
    expect(result.design.objects).toHaveLength(2);
    expect(result.embroidery.objects).toHaveLength(2);
    const merged = result.design.objects.find((object) => object.name.includes('合并'));
    expect(merged).toBeDefined();
  });

  it('does not connect across different thread colours or preserved stops', () => {
    const design = createDesignDocument({ widthMm: 120, heightMm: 120 }, 'simplify-stop');
    const embroidery = createEmbroideryDocument();
    embroidery.threadPalette = [
      { id: 'th_red', name: 'Red', hex: '#c62828', catalog: '' },
      { id: 'th_blue', name: 'Blue', hex: '#1565c0', catalog: '' },
    ];
    const add = (name: string, x0: number, thread: string, seq: number) => {
      const path = createPathObject({
        name,
        rings: [square(x0, 10, x0 + 10, 20)],
        fillColor: '#ccc',
        sourceRef: { kind: 'manual', tool: 'test' },
        zOrder: seq,
      });
      design.objects.push(path);
      const emb = createEmbroideryObject(path.id, thread, 'fill', seq, { densityMm: 0.5 });
      embroidery.objects.push(emb);
      return emb;
    };
    const first = add('first', 10, 'th_red', 0);
    const second = add('second', 22, 'th_red', 1);
    const third = add('third', 34, 'th_red', 2);
    const fourth = add('fourth', 46, 'th_blue', 3);
    first.stopAfter = true;
    const result = applySimplify(design, embroidery, {
      mergeSimilarColors: false,
      removeSmallDetails: false,
      connectShortJumps: true,
      maxConnectDistanceMm: 20,
      autoSort: false,
    });
    const byId = new Map(result.embroidery.objects.map((item) => [item.id, item]));
    // first.stopAfter blocks connecting first→second.
    expect(byId.get(second.id)!.trimBefore).not.toBe(false);
    // second→third can connect; third→fourth cannot cross thread colours.
    expect(byId.get(third.id)!.trimBefore).toBe(false);
    expect(byId.get(fourth.id)!.trimBefore).not.toBe(false);
  });
});
