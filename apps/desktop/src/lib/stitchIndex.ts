import type { IdentifiedStitch, Vec2 } from '@aemb/core';

export type StitchRect = { minX: number; minY: number; maxX: number; maxY: number };
type Bucket = { points: number[]; segments: number[] };
const cell = (value: number) => Math.max(-1e8, Math.min(1e8, Math.floor(value / 4)));
const key = (x: number, y: number) => x + ',' + y;
const around = (p: Vec2, r: number): StitchRect =>
  ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });

/** A final document publishes a new stitch array on every edit. */
export function buildStitchIndex(rows: readonly IdentifiedStitch[]) {
  const buckets = new Map<string, Bucket>();
  const byId = new Map<string, number>();
  const bucket = (x: number, y: number) => {
    const id = key(x, y);
    let b = buckets.get(id);
    if (!b) {
      b = { points: [], segments: [] };
      buckets.set(id, b);
    }
    return b;
  };
  rows.forEach((s, i) => {
    byId.set(s.id, i);
    const x = cell(s.x), y = cell(s.y);
    bucket(x, y).points.push(i);
    const p = rows[i - 1];
    if (!p || p.kind !== 'normal' || s.kind !== 'normal' || p.sourceObjectId !== s.sourceObjectId) return;
    const d2 = (p.x - s.x) ** 2 + (p.y - s.y) ** 2;
    if (d2 < 0.0004 || d2 > 1600) return;
    const u = cell(p.x), v = cell(p.y);
    for (let a = Math.min(x, u); a <= Math.max(x, u); a++) {
      for (let b = Math.min(y, v); b <= Math.max(y, v); b++) bucket(a, b).segments.push(i);
    }
  });

  function visit(rect: StitchRect, fn: (b: Bucket) => void) {
    const x0 = cell(rect.minX), x1 = cell(rect.maxX);
    const y0 = cell(rect.minY), y1 = cell(rect.maxY);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > buckets.size * 3) {
      buckets.forEach(fn);
      return;
    }
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const b = buckets.get(key(x, y));
        if (b) fn(b);
      }
    }
  }

  function points(rect: StitchRect, fn: (i: number, s: IdentifiedStitch) => void) {
    visit(rect, b => {
      for (const i of b.points) {
        const s = rows[i]!;
        if (s.x >= rect.minX && s.x <= rect.maxX && s.y >= rect.minY && s.y <= rect.maxY) fn(i, s);
      }
    });
  }

  function nearest(p: Vec2, radius: number, selected: ReadonlySet<string>) {
    let best = -1;
    let distance = radius ** 2;
    let priority = -1;
    points(around(p, radius), (i, s) => {
      const d = (s.x - p.x) ** 2 + (s.y - p.y) ** 2;
      const rank = selected.has(s.id) ? 2 : s.kind === 'normal' ? 1 : 0;
      if (d < distance || (d === distance && (rank > priority || (rank === priority && i > best)))) {
        distance = d;
        priority = rank;
        best = i;
      }
    });
    return rows[best];
  }

  function segment(p: Vec2, radius: number, includeUnderlay = true) {
    let distance = radius ** 2, best = -1;
    let point: Vec2 | undefined;
    visit(around(p, radius), b => {
      for (const i of b.segments) {
        const from = rows[i - 1]!, to = rows[i]!;
        if (!includeUnderlay && to.role === 'underlay') continue;
        const dx = to.x - from.x, dy = to.y - from.y;
        const t = ((p.x - from.x) * dx + (p.y - from.y) * dy) / (dx * dx + dy * dy);
        if (t <= 0 || t >= 1) continue;
        const x = from.x + t * dx, y = from.y + t * dy;
        const d = (p.x - x) ** 2 + (p.y - y) ** 2;
        if (d > distance || (d === distance && i <= best)) continue;
        const q = { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
        if ([from, to].some(s => Math.hypot(s.x - q.x, s.y - q.y) < 0.009)) continue;
        point = q;
        distance = d;
        best = i;
      }
    });
    return point ? { afterStitchId: rows[best - 1]!.id, ...point } : undefined;
  }

  function box(rect: StitchRect) {
    const indices: number[] = [];
    points(rect, i => indices.push(i));
    return indices.sort((a, b) => a - b).map(i => rows[i]!.id);
  }

  // Limit SVG nodes only. Hit testing and selection always use all records.
  function visible(rect: StitchRect, selected: ReadonlySet<string>, budget = 1100) {
    const regular: number[] = [], active: number[] = [];
    points(rect, (i, s) => (selected.has(s.id) ? active : regular).push(i));
    const result: IdentifiedStitch[] = [];
    function sample(indices: number[], count: number) {
      const size = Math.min(count, indices.length);
      for (let i = 0; i < size; i++) result.push(rows[indices[Math.floor(i * indices.length / size)]!]!);
    }
    sample(regular, budget - Math.min(budget, active.length));
    sample(active, budget);
    return result;
  }

  return { byId, nearest, segment, box, visible };
}

let documents = new WeakMap<readonly IdentifiedStitch[], ReturnType<typeof buildStitchIndex>>();
export function stitchIndex(rows: readonly IdentifiedStitch[]) {
  let index = documents.get(rows);
  if (!index) {
    index = buildStitchIndex(rows);
    // Undo history may retain many large arrays. Keep only the most recent index.
    documents = new WeakMap();
    documents.set(rows, index);
  }
  return index;
}
