import { describe, expect, it } from 'vitest';
import {
  createDesignDocument,
  createEmbroideryDocument,
  createEmbroideryObject,
  createPathObject,
  planSewingOrder,
} from '../src/index.js';

const square = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

function scene() {
  const design = createDesignDocument({ widthMm: 120, heightMm: 120 }, 'plan');
  const embroidery = createEmbroideryDocument();
  embroidery.threadPalette = [
    { id: 'th_red', name: 'Red', hex: '#c62828', catalog: '' },
    { id: 'th_blue', name: 'Blue', hex: '#1565c0', catalog: '' },
  ];
  return { design, embroidery };
}

describe('sewing planner', () => {
  it('keeps overlapping lower-z objects before upper-z objects', () => {
    const { design, embroidery } = scene();
    const add = (name: string, x: number, y: number, z: number, thread: string) => {
      const path = createPathObject({
        name,
        rings: [square(x, y, x + 30, y + 30)],
        fillColor: '#ccc',
        sourceRef: { kind: 'manual', tool: 'test' },
        zOrder: z,
      });
      design.objects.push(path);
      const emb = createEmbroideryObject(path.id, thread, 'fill', z);
      embroidery.objects.push(emb);
      return { path, emb };
    };
    const a = add('A', 10, 10, 0, 'th_red');
    const b = add('B', 20, 20, 1, 'th_blue'); // overlaps A
    const c = add('C', 70, 70, 2, 'th_red'); // independent
    const plan = planSewingOrder(design, embroidery);
    const order = plan.orderedEmbroideryIds;
    expect(order.indexOf(a.emb.id)).toBeLessThan(order.indexOf(b.emb.id));
    expect(plan.constraints).toBeGreaterThanOrEqual(1);
    expect(order).toHaveLength(3);
    // Independent same-colour objects are grouped to reduce colour changes.
    expect(plan.colorChanges).toBeLessThanOrEqual(1);
    expect(order).toContain(c.emb.id);
  });

  it('groups non-overlapping objects by thread colour', () => {
    const { design, embroidery } = scene();
    const add = (name: string, x: number, y: number, thread: string) => {
      const path = createPathObject({
        name,
        rings: [square(x, y, x + 10, y + 10)],
        fillColor: '#ccc',
        sourceRef: { kind: 'manual', tool: 'test' },
        zOrder: design.objects.length,
      });
      design.objects.push(path);
      const emb = createEmbroideryObject(path.id, thread, 'fill', design.objects.length);
      embroidery.objects.push(emb);
      return emb;
    };
    const red1 = add('r1', 0, 0, 'th_red');
    const blue1 = add('b1', 30, 0, 'th_blue');
    const red2 = add('r2', 60, 0, 'th_red');
    const blue2 = add('b2', 90, 0, 'th_blue');
    const plan = planSewingOrder(design, embroidery);
    const threads = plan.orderedEmbroideryIds.map(
      (id) => embroidery.objects.find((item) => item.id === id)!.threadColorId,
    );
    expect(plan.constraints).toBe(0);
    // red, red, blue, blue is the minimum colour-change order.
    expect(plan.colorChanges).toBe(1);
    expect(threads.filter((thread) => thread === 'th_red')).toHaveLength(2);
    expect(threads.filter((thread) => thread === 'th_blue')).toHaveLength(2);
    expect(plan.orderedEmbroideryIds).toHaveLength(4);
    expect([red1.id, blue1.id, red2.id, blue2.id].every((id) => plan.orderedEmbroideryIds.includes(id))).toBe(true);
  });
});
