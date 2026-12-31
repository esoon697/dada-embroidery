import { translateObject, type DesignObject, type Vec2 } from '@aemb/core';

export type GeometryDrag = {
  object: DesignObject;
  start: Vec2;
  pointerId: number;
  motifId?: string;
  node?: { ring: number; index: number };
};

/** Project a pointer position onto just the dragged geometry, always from pointer-down. */
export function dragPreview(drag: GeometryDrag, point: Vec2): DesignObject | null {
  const { object, node } = drag;
  const dx = point.x - drag.start.x;
  const dy = point.y - drag.start.y;
  if (object.locked || Math.hypot(dx, dy) < 0.001) return null;
  if (!node) {
    const moved = { ...object };
    translateObject(moved, dx, dy);
    return moved;
  }
  if (object.type !== 'path' || object.lettering) return null;
  const ring = object.rings[node.ring];
  const original = ring?.[node.index];
  if (!ring || !original) return null;
  const rings = object.rings.slice();
  const changed = ring.slice();
  changed[node.index] = { x: original.x + dx, y: original.y + dy };
  rings[node.ring] = changed;
  return { ...object, rings, updatedAt: new Date().toISOString() };
}
