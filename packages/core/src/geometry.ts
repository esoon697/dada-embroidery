import type { Rect, Vec2 } from './units.js';

export const EPSILON = 1e-9;

export function vec(x: number, y: number): Vec2 {
  return { x, y };
}

export function add(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function sub(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function scale(a: Vec2, factor: number): Vec2 {
  return { x: a.x * factor, y: a.y * factor };
}

export function dot(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

export function cross(a: Vec2, b: Vec2): number {
  return a.x * b.y - a.y * b.x;
}

export function length(a: Vec2): number {
  return Math.hypot(a.x, a.y);
}

export function distance(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function normalize(a: Vec2): Vec2 {
  const len = length(a);
  return len < EPSILON ? { x: 0, y: 0 } : { x: a.x / len, y: a.y / len };
}

export function rotatePoint(point: Vec2, center: Vec2, degrees: number): Vec2 {
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  return {
    x: center.x + dx * cos - dy * sin,
    y: center.y + dx * sin + dy * cos,
  };
}

export function boundsOfRings(rings: readonly (readonly Vec2[])[]): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of rings) {
    for (const point of ring) {
      if (point.x < minX) minX = point.x;
      if (point.y < minY) minY = point.y;
      if (point.x > maxX) maxX = point.x;
      if (point.y > maxY) maxY = point.y;
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  return { minX, minY, maxX, maxY };
}

export function boundsOfPoints(points: readonly Vec2[]): Rect {
  return boundsOfRings([points]);
}

export function rectWidth(rect: Rect): number {
  return rect.maxX - rect.minX;
}

export function rectHeight(rect: Rect): number {
  return rect.maxY - rect.minY;
}

export function rectCenter(rect: Rect): Vec2 {
  return { x: (rect.minX + rect.maxX) / 2, y: (rect.minY + rect.maxY) / 2 };
}

export function unionRect(a: Rect | null, b: Rect): Rect {
  if (!a) return { ...b };
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

export function rectContains(rect: Rect, point: Vec2): boolean {
  return point.x >= rect.minX && point.x <= rect.maxX && point.y >= rect.minY && point.y <= rect.maxY;
}

export function ringSignedArea(ring: readonly Vec2[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const current = ring[i] as Vec2;
    const next = ring[(i + 1) % ring.length] as Vec2;
    sum += current.x * next.y - next.x * current.y;
  }
  return sum / 2;
}

export function ringAreaAbs(ring: readonly Vec2[]): number {
  return Math.abs(ringSignedArea(ring));
}

export function ringsArea(rings: readonly (readonly Vec2[])[]): number {
  if (rings.length === 0) return 0;
  // Outer rings are normally positive and holes negative. If every ring has the
  // same winding (e.g. flattenRingSets of disjoint regions), treat them all as
  // outer rings and sum their absolute areas instead of subtracting "holes".
  const signed = rings.map((ring) => ringSignedArea(ring));
  const allSameWinding = signed.every((area) => area >= 0) || signed.every((area) => area <= 0);
  if (allSameWinding) return signed.reduce((sum, area) => sum + Math.abs(area), 0);
  let area = ringAreaAbs(rings[0] as readonly Vec2[]);
  for (let i = 1; i < rings.length; i += 1) {
    area -= ringAreaAbs(rings[i] as readonly Vec2[]);
  }
  return Math.max(0, area);
}

export function ringPerimeter(ring: readonly Vec2[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i += 1) {
    sum += distance(ring[i] as Vec2, ring[(i + 1) % ring.length] as Vec2);
  }
  return sum;
}

export function ringsPerimeter(rings: readonly (readonly Vec2[])[]): number {
  return rings.reduce((sum, ring) => sum + ringPerimeter(ring), 0);
}

export function ringCentroid(ring: readonly Vec2[]): Vec2 {
  const area = ringSignedArea(ring);
  if (Math.abs(area) < EPSILON) {
    if (ring.length === 0) return { x: 0, y: 0 };
    const sum = ring.reduce((acc, point) => ({ x: acc.x + point.x, y: acc.y + point.y }), { x: 0, y: 0 });
    return { x: sum.x / ring.length, y: sum.y / ring.length };
  }
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i] as Vec2;
    const b = ring[(i + 1) % ring.length] as Vec2;
    const factor = a.x * b.y - b.x * a.y;
    cx += (a.x + b.x) * factor;
    cy += (a.y + b.y) * factor;
  }
  return { x: cx / (6 * area), y: cy / (6 * area) };
}

export function ringsCentroid(rings: readonly (readonly Vec2[])[]): Vec2 {
  const outer = rings[0];
  if (!outer || outer.length === 0) return { x: 0, y: 0 };
  return ringCentroid(outer);
}

/** Even-odd point in polygon across an outer ring and its holes. */
export function pointInRings(point: Vec2, rings: readonly (readonly Vec2[])[]): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const a = ring[i] as Vec2;
      const b = ring[j] as Vec2;
      const intersects =
        a.y > point.y !== b.y > point.y &&
        point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y + EPSILON) + a.x;
      if (intersects) inside = !inside;
    }
  }
  return inside;
}

export function pointInRing(point: Vec2, ring: readonly Vec2[]): boolean {
  return pointInRings(point, [ring]);
}

/** Ensure a ring is counter-clockwise in the Y-down coordinate system (positive signed area). */
export function ensureRingWinding(ring: Vec2[], clockwise: boolean): Vec2[] {
  const positive = ringSignedArea(ring) > 0;
  if (positive === clockwise) return ring;
  return [...ring].reverse();
}

export function dedupeRing(ring: readonly Vec2[], tolerance = 1e-4): Vec2[] {
  const result: Vec2[] = [];
  for (const point of ring) {
    const last = result[result.length - 1];
    if (!last || distance(last, point) > tolerance) result.push({ x: point.x, y: point.y });
  }
  const first = result[0];
  const last = result[result.length - 1];
  if (result.length > 1 && first && last && distance(first, last) <= tolerance) result.pop();
  return result;
}

function distanceToSegmentSquared(point: Vec2, a: Vec2, b: Vec2): number {
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  if (dx === 0 && dy === 0) {
    dx = point.x - a.x;
    dy = point.y - a.y;
    return dx * dx + dy * dy;
  }
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy)));
  const px = a.x + t * dx;
  const py = a.y + t * dy;
  const ex = point.x - px;
  const ey = point.y - py;
  return ex * ex + ey * ey;
}

/** Ramer-Douglas-Peucker simplification. Closed rings are simplified as an open polyline. */
export function simplifyPolyline(points: readonly Vec2[], tolerance: number): Vec2[] {
  if (points.length <= 2 || tolerance <= 0) return points.map((p) => ({ x: p.x, y: p.y }));
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  const toleranceSq = tolerance * tolerance;
  while (stack.length > 0) {
    const [start, end] = stack.pop() as [number, number];
    const a = points[start] as Vec2;
    const b = points[end] as Vec2;
    let maxDist = 0;
    let maxIndex = -1;
    for (let i = start + 1; i < end; i += 1) {
      const dist = distanceToSegmentSquared(points[i] as Vec2, a, b);
      if (dist > maxDist) {
        maxDist = dist;
        maxIndex = i;
      }
    }
    if (maxIndex !== -1 && maxDist > toleranceSq) {
      keep[maxIndex] = 1;
      stack.push([start, maxIndex], [maxIndex, end]);
    }
  }
  const result: Vec2[] = [];
  for (let i = 0; i < points.length; i += 1) {
    if (keep[i]) result.push({ x: (points[i] as Vec2).x, y: (points[i] as Vec2).y });
  }
  return result;
}

export function resamplePolyline(points: readonly Vec2[], maxSpacing: number): Vec2[] {
  if (points.length < 2) return points.map((p) => ({ x: p.x, y: p.y }));
  const result: Vec2[] = [{ x: (points[0] as Vec2).x, y: (points[0] as Vec2).y }];
  const step = Math.max(0.1, maxSpacing);
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1] as Vec2;
    const b = points[i] as Vec2;
    const segmentLength = distance(a, b);
    const count = Math.max(1, Math.ceil(segmentLength / step));
    for (let k = 1; k <= count; k += 1) {
      const t = k / count;
      result.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return result;
}

/** Principal axis angle (degrees) of boundary points, in image coordinates. */
export function principalAxis(points: readonly Vec2[]): { center: Vec2; angle: number; length: number; width: number } {
  if (points.length === 0) return { center: { x: 0, y: 0 }, angle: 0, length: 0, width: 0 };
  let meanX = 0;
  let meanY = 0;
  for (const p of points) {
    meanX += p.x;
    meanY += p.y;
  }
  meanX /= points.length;
  meanY /= points.length;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of points) {
    const dx = p.x - meanX;
    const dy = p.y - meanY;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  const angleRad = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const angle = (angleRad * 180) / Math.PI;
  let minAlong = Infinity;
  let maxAlong = -Infinity;
  let minAcross = Infinity;
  let maxAcross = -Infinity;
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  for (const p of points) {
    const dx = p.x - meanX;
    const dy = p.y - meanY;
    const along = dx * cos + dy * sin;
    const across = -dx * sin + dy * cos;
    if (along < minAlong) minAlong = along;
    if (along > maxAlong) maxAlong = along;
    if (across < minAcross) minAcross = across;
    if (across > maxAcross) maxAcross = across;
  }
  return {
    center: { x: meanX, y: meanY },
    angle,
    length: maxAlong - minAlong,
    width: maxAcross - minAcross,
  };
}

/**
 * Intersect a polygon (outer + holes, even-odd) with an infinite scanline.
 * Returns sorted x coordinates of boundary crossings.
 */
export function scanlineIntersections(rings: readonly (readonly Vec2[])[], y: number): number[] {
  const xs: number[] = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i] as Vec2;
      const b = ring[(i + 1) % ring.length] as Vec2;
      if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
        const t = (y - a.y) / (b.y - a.y);
        xs.push(a.x + (b.x - a.x) * t);
      }
    }
  }
  xs.sort((left, right) => left - right);
  return xs;
}

/** Pairs scanline crossings into even-odd interior spans. */
export function spansAt(rings: readonly (readonly Vec2[])[], y: number): Array<[number, number]> {
  const xs = scanlineIntersections(rings, y);
  const spans: Array<[number, number]> = [];
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const start = xs[i] as number;
    const end = xs[i + 1] as number;
    if (end - start > 1e-6) spans.push([start, end]);
  }
  return spans;
}

/** Offset a closed ring toward its interior by a distance (approx. miter offset). */
export function insetRing(ring: readonly Vec2[], distanceMm: number): Vec2[] {
  if (ring.length < 3 || distanceMm === 0) return ring.map((p) => ({ x: p.x, y: p.y }));
  const orientation = ringSignedArea(ring) >= 0 ? 1 : -1;
  const result: Vec2[] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const prev = ring[(i - 1 + ring.length) % ring.length] as Vec2;
    const current = ring[i] as Vec2;
    const next = ring[(i + 1) % ring.length] as Vec2;
    const prevDir = normalize(sub(current, prev));
    const nextDir = normalize(sub(next, current));
    const prevNormal = { x: -prevDir.y * orientation, y: prevDir.x * orientation };
    const nextNormal = { x: -nextDir.y * orientation, y: nextDir.x * orientation };
    const miter = normalize({ x: prevNormal.x + nextNormal.x, y: prevNormal.y + nextNormal.y });
    const denominator = Math.max(0.35, dot(miter, nextNormal));
    result.push({
      x: current.x + miter.x * (distanceMm / denominator),
      y: current.y + miter.y * (distanceMm / denominator),
    });
  }
  return result;
}

export function translateRings(rings: readonly (readonly Vec2[])[], dx: number, dy: number): Vec2[][] {
  return rings.map((ring) => ring.map((p) => ({ x: p.x + dx, y: p.y + dy })));
}

export function mirrorRingsY(rings: readonly (readonly Vec2[])[], axisY: number): Vec2[][] {
  return rings.map((ring) => ring.map((p) => ({ x: p.x, y: 2 * axisY - p.y })));
}

export function clampPointToRect(point: Vec2, rect: Rect): Vec2 {
  return {
    x: Math.min(Math.max(point.x, rect.minX), rect.maxX),
    y: Math.min(Math.max(point.y, rect.minY), rect.maxY),
  };
}

export function nearestPointOnRing(point: Vec2, ring: readonly Vec2[]): { point: Vec2; index: number; distance: number } {
  let best: { point: Vec2; index: number; distance: number } = {
    point: { x: point.x, y: point.y },
    index: 0,
    distance: Infinity,
  };
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i] as Vec2;
    const b = ring[(i + 1) % ring.length] as Vec2;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq < EPSILON ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lenSq));
    const projected = { x: a.x + dx * t, y: a.y + dy * t };
    const dist = distance(point, projected);
    if (dist < best.distance) best = { point: projected, index: i, distance: dist };
  }
  return best;
}
