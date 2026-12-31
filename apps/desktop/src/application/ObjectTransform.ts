import { translateObject, type DesignObject, type EmbroideryObject, type PathObject, type ProjectSnapshot, type Vec2 } from '@aemb/core';

type PointTransform = (point: Vec2) => Vec2;

/** Canvas coordinates, unlike stitch lengths and fill angles, follow the
 * object. Replace individual points so a shared origin is never moved twice. */
export function transformControls(row: EmbroideryObject, map: PointTransform) {
  const center = row.parameters.directionCenterMm;
  if (!row.startPoint && !row.endPoint && !center) return;
  if (row.startPoint) row.startPoint = map(row.startPoint);
  if (row.endPoint) row.endPoint = map(row.endPoint);
  if (center) row.parameters = { ...row.parameters, directionCenterMm: map(center) };
  row.status = 'stale';
}

function transformPathControls(draft: ProjectSnapshot, path: PathObject, map: PointTransform) {
  for (const row of draft.embroidery.objects) {
    if (row.designObjectId === path.id) transformControls(row, map);
  }
}

export function transformPath(draft: ProjectSnapshot, path: PathObject, map: PointTransform) {
  path.rings = path.rings.map(ring => ring.map(map));
  transformPathControls(draft, path, map);
}

function translation(dx: number, dy: number): PointTransform {
  return ({ x, y }) => ({ x: x + dx, y: y + dy });
}

export function moveObject(draft: ProjectSnapshot, object: DesignObject, dx: number, dy: number) {
  translateObject(object, dx, dy);
  if (object.type === 'path' && (dx || dy)) transformPathControls(draft, object, translation(dx, dy));
}

/** Alignment and distribution can give every selected path a different delta. */
export function moveObjects(draft: ProjectSnapshot, offsets: ReadonlyMap<string, Vec2>) {
  for (const object of draft.design.objects) {
    const delta = offsets.get(object.id);
    if (delta) translateObject(object, delta.x, delta.y);
  }
  for (const row of draft.embroidery.objects) {
    const delta = offsets.get(row.designObjectId);
    if (delta && (delta.x || delta.y)) transformControls(row, translation(delta.x, delta.y));
  }
}

/** A node drag may change the bounds as well. Only a uniform translation
 * across all contours moves the embroidery controls. */
export function moveDraggedControls(draft: ProjectSnapshot, original: PathObject, moved: PathObject) {
  const start = original.rings[0]?.[0], end = moved.rings[0]?.[0];
  if (!start || !end || original.rings.length !== moved.rings.length) return;
  const dx = end.x - start.x, dy = end.y - start.y;
  if (!dx && !dy) return;
  const rows = draft.embroidery.objects.filter(row => row.designObjectId === original.id &&
    (row.startPoint || row.endPoint || row.parameters.directionCenterMm));
  if (!rows.length) return;
  for (const [i, ring] of original.rings.entries()) {
    const next = moved.rings[i];
    if (ring.length !== next.length) return;
    for (const [j, point] of ring.entries()) {
      if (Math.abs(next[j].x - point.x - dx) > 1e-8 || Math.abs(next[j].y - point.y - dy) > 1e-8) return;
    }
  }
  for (const row of rows) transformControls(row, translation(dx, dy));
}
