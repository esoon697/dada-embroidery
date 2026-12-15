import type { Vec2 } from './units.js';
import { pointInRing, pointInRings, ringSignedArea } from './geometry.js';

export type BooleanRingSet = Vec2[][];
export type BooleanOperation = 'unite' | 'subtract' | 'intersect' | 'exclude';

const QUANT = 1e4;
const EPS = 1e-7;

function quant(value: number): number {
  return Math.round(value * QUANT) / QUANT;
}

function pointKey(point: Vec2): string {
  return `${quant(point.x)},${quant(point.y)}`;
}

function isZeroLength(a: Vec2, b: Vec2): boolean {
  return Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
}

function lerp(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function collectEdges(rings: BooleanRingSet): Array<[Vec2, Vec2]> {
  const edges: Array<[Vec2, Vec2]> = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      if (!isZeroLength(a, b)) edges.push([a, b]);
    }
  }
  return edges;
}

/**
 * Add the parameters on segment a→b where it meets c→d, including collinear
 * overlap endpoints. Collinear segments are split at both overlap boundaries so
 * boundary classification can cancel or keep each atomic piece consistently.
 */
function addIntersections(a: Vec2, b: Vec2, c: Vec2, d: Vec2, out: number[]): void {
  const r = { x: b.x - a.x, y: b.y - a.y };
  const s = { x: d.x - c.x, y: d.y - c.y };
  const rxs = r.x * s.y - r.y * s.x;
  const qpxr = (c.x - a.x) * r.y - (c.y - a.y) * r.x;
  const rLen = Math.hypot(r.x, r.y);
  if (rLen < EPS) return;
  if (Math.abs(rxs) < 1e-9) {
    if (Math.abs(qpxr) > 1e-7 * rLen) return;
    const rr = r.x * r.x + r.y * r.y;
    const t0 = ((c.x - a.x) * r.x + (c.y - a.y) * r.y) / rr;
    const t1 = ((d.x - a.x) * r.x + (d.y - a.y) * r.y) / rr;
    const lo = Math.max(0, Math.min(t0, t1));
    const hi = Math.min(1, Math.max(t0, t1));
    if (hi - lo > 1e-7) {
      out.push(lo, hi);
    }
    return;
  }
  const t = ((c.x - a.x) * s.y - (c.y - a.y) * s.x) / rxs;
  const u = ((c.x - a.x) * r.y - (c.y - a.y) * r.x) / rxs;
  if (t > -1e-7 && t < 1 + 1e-7 && u > -1e-7 && u < 1 + 1e-7) {
    out.push(Math.min(1, Math.max(0, t)));
  }
}

function evaluateOperation(op: BooleanOperation, inA: boolean, inB: boolean): boolean {
  switch (op) {
    case 'unite':
      return inA || inB;
    case 'intersect':
      return inA && inB;
    case 'subtract':
      return inA && !inB;
    case 'exclude':
      return inA !== inB;
  }
}

function clockwiseDelta(fromAngle: number, toAngle: number): number {
  let delta = fromAngle - toAngle;
  while (delta <= 0) delta += Math.PI * 2;
  while (delta > Math.PI * 2) delta -= Math.PI * 2;
  return delta;
}

type DirectedEdge = { from: Vec2; to: Vec2; angle: number; used: boolean };

function cleanRing(ring: Vec2[]): Vec2[] {
  const result: Vec2[] = [];
  for (const point of ring) {
    const rounded = { x: quant(point.x), y: quant(point.y) };
    const last = result[result.length - 1];
    if (!last || Math.abs(last.x - rounded.x) > 1e-5 || Math.abs(last.y - rounded.y) > 1e-5) {
      result.push(rounded);
    }
  }
  if (result.length > 1) {
    const first = result[0]!;
    const last = result[result.length - 1]!;
    if (Math.abs(first.x - last.x) < 1e-5 && Math.abs(first.y - last.y) < 1e-5) result.pop();
  }
  // Drop collinear intermediate points.
  const simplified: Vec2[] = [];
  for (let i = 0; i < result.length; i += 1) {
    const prev = result[(i - 1 + result.length) % result.length]!;
    const current = result[i]!;
    const next = result[(i + 1) % result.length]!;
    const cross = (current.x - prev.x) * (next.y - current.y) - (current.y - prev.y) * (next.x - current.x);
    if (Math.abs(cross) > 1e-6) simplified.push(current);
  }
  return simplified.length >= 3 ? simplified : result;
}

function groupRings(loops: Vec2[][]): BooleanRingSet[] {
  const outers = loops.filter((ring) => ringSignedArea(ring) > 0).sort((a, b) => Math.abs(ringSignedArea(b)) - Math.abs(ringSignedArea(a)));
  const holes = loops.filter((ring) => ringSignedArea(ring) < 0);
  if (outers.length === 0) return [];
  const groups: BooleanRingSet[] = outers.map((outer) => [outer]);
  for (const hole of holes) {
    let bestIndex = -1;
    let bestArea = Number.POSITIVE_INFINITY;
    for (let i = 0; i < outers.length; i += 1) {
      const outer = outers[i]!;
      if (!pointInRing(hole[0]!, outer)) continue;
      const area = Math.abs(ringSignedArea(outer));
      if (area < bestArea) {
        bestArea = area;
        bestIndex = i;
      }
    }
    if (bestIndex >= 0) groups[bestIndex]!.push(hole);
  }
  return groups;
}

/**
 * Polygon boolean operation over even-odd ring sets (outer ring plus holes).
 * Returns zero or more connected ring sets; each set is [outer, ...holes].
 *
 * The implementation builds an arrangement of the two operands' edges, splits
 * where they cross, keeps atomic boundary pieces whose left/right membership
 * differs for the requested operation, orients interior to the left, then
 * chains directed edges into loops. It is exact up to 0.0001 mm quantisation
 * and deterministic for a fixed input.
 */
export function booleanRings(a: BooleanRingSet, b: BooleanRingSet, op: BooleanOperation): BooleanRingSet[] {
  if (a.length === 0 || b.length === 0) {
    if (op === 'unite') return a.length === 0 ? groupRings(b.map(cleanRing)) : groupRings(a.map(cleanRing));
    if (op === 'intersect') return [];
    if (op === 'subtract') return a.length === 0 ? [] : groupRings(a.map(cleanRing));
    if (op === 'exclude') {
      const rings = a.length === 0 ? b : a;
      return groupRings(rings.map(cleanRing));
    }
  }
  const edgesA = collectEdges(a);
  const edgesB = collectEdges(b);
  type RawEdge = { from: Vec2; to: Vec2; source: 'a' | 'b' };
  const raw: RawEdge[] = [];
  for (const [from, to] of edgesA) raw.push({ from, to, source: 'a' });
  for (const [from, to] of edgesB) raw.push({ from, to, source: 'b' });

  const directedKeys = new Map<string, { from: Vec2; to: Vec2 }>();
  const addDirected = (from: Vec2, to: Vec2): void => {
    if (isZeroLength(from, to)) return;
    const key = `${pointKey(from)}>${pointKey(to)}`;
    if (!directedKeys.has(key)) directedKeys.set(key, { from: { x: quant(from.x), y: quant(from.y) }, to: { x: quant(to.x), y: quant(to.y) } });
  };
  const removeDirected = (from: Vec2, to: Vec2): void => {
    directedKeys.delete(`${pointKey(from)}>${pointKey(to)}`);
  };

  for (const edge of raw) {
    const cuts: number[] = [0, 1];
    const others = edge.source === 'a' ? edgesB : edgesA;
    for (const [c, d] of others) addIntersections(edge.from, edge.to, c, d, cuts);
    cuts.sort((x, y) => x - y);
    const unique: number[] = [];
    for (const t of cuts) {
      if (unique.length === 0 || Math.abs(t - unique[unique.length - 1]!) > 1e-7) unique.push(t);
    }
    for (let i = 0; i + 1 < unique.length; i += 1) {
      const p = lerp(edge.from, edge.to, unique[i]!);
      const q = lerp(edge.from, edge.to, unique[i + 1]!);
      if (isZeroLength(p, q)) continue;
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      const len = Math.hypot(dx, dy);
      const nx = -dy / len;
      const ny = dx / len;
      const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      const eps = 1e-4;
      const left = { x: mid.x + nx * eps, y: mid.y + ny * eps };
      const right = { x: mid.x - nx * eps, y: mid.y - ny * eps };
      const aLeft = pointInRings(left, a);
      const aRight = pointInRings(right, a);
      const bLeft = pointInRings(left, b);
      const bRight = pointInRings(right, b);
      const resultLeft = evaluateOperation(op, aLeft, bLeft);
      const resultRight = evaluateOperation(op, aRight, bRight);
      if (resultLeft === resultRight) continue;
      if (resultRight) addDirected(q, p);
      else addDirected(p, q);
    }
  }

  // Opposite directed copies cancel (shared boundaries with interior on both sides).
  for (const [key, edge] of [...directedKeys.entries()]) {
    const reverse = `${pointKey(edge.to)}>${pointKey(edge.from)}`;
    if (directedKeys.has(reverse)) {
      directedKeys.delete(key);
      directedKeys.delete(reverse);
    }
  }

  const outgoing = new Map<string, DirectedEdge[]>();
  for (const { from, to } of directedKeys.values()) {
    const key = pointKey(from);
    const list = outgoing.get(key);
    const edge: DirectedEdge = { from, to, angle: Math.atan2(to.y - from.y, to.x - from.x), used: false };
    if (list) list.push(edge);
    else outgoing.set(key, [edge]);
  }

  const loops: Vec2[][] = [];
  const allEdges = [...outgoing.values()].flat();
  for (const start of allEdges) {
    if (start.used) continue;
    const loop: Vec2[] = [start.from];
    let current: DirectedEdge | null = start;
    let guard = 0;
    const startKey = pointKey(start.from);
    while (current && guard < 100000) {
      guard += 1;
      current.used = true;
      loop.push(current.to);
      if (pointKey(current.to) === startKey) break;
      const candidates: DirectedEdge[] = (outgoing.get(pointKey(current.to)) ?? []).filter((edge) => !edge.used);
      if (candidates.length === 0) {
        current = null;
        break;
      }
      const reverseAngle = Math.atan2(current.from.y - current.to.y, current.from.x - current.to.x);
      let best: DirectedEdge | null = null;
      let bestDelta = Number.POSITIVE_INFINITY;
      for (const candidate of candidates) {
        const delta = clockwiseDelta(reverseAngle, candidate.angle);
        if (delta < bestDelta) {
          bestDelta = delta;
          best = candidate;
        }
      }
      current = best;
    }
    if (!current) continue;
    if (loop.length > 1 && pointKey(loop[loop.length - 1]!) === pointKey(loop[0]!)) loop.pop();
    const cleaned = cleanRing(loop);
    if (cleaned.length >= 3 && Math.abs(ringSignedArea(cleaned)) > 1e-5) loops.push(cleaned);
  }

  return groupRings(loops);
}

export function flattenRingSets(sets: BooleanRingSet[]): BooleanRingSet {
  return sets.flatMap((set) => set);
}
