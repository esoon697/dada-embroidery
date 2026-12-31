import { objectBounds, pointInRings, type PathObject } from '@aemb/core';
import { inverseMap, motifOf } from './Motif';

function describe(path: PathObject) {
  const ref = path.sourceRef;
  const placement = motifOf(path);
  const unplace = placement && inverseMap(placement);
  // Match in trace coordinates, even after a motif was moved or rotated.
  const local = unplace ? { ...path, rings: path.rings.map(ring => ring.map(point => {
    const {x,y} = unplace(point);
    return {x:Math.round(x*1e7)/1e7,y:Math.round(y*1e7)/1e7};
  })) } : path;
  return {
    path,
    local, bounds: objectBounds(local),
    color: (ref.kind === 'raster-trace' ? ref.clusterColor : path.fillColor).toLowerCase(),
    shape: JSON.stringify([!!path.openContours,local.rings]),
  };
}

type Region = ReturnType<typeof describe>;

// Bound the cost of comparing irregular outlines. The even-odd test skips holes.
// Small or thin shapes without enough samples deliberately remain unmatched.
function overlap(a: Region, b: Region): number {
  const l = a.bounds;
  const r = b.bounds;
  if (l.maxX <= r.minX || r.maxX <= l.minX || l.maxY <= r.minY || r.maxY <= l.minY) return 0;
  const x = Math.min(l.minX, r.minX);
  const y = Math.min(l.minY, r.minY);
  const dx = (Math.max(l.maxX, r.maxX) - x) / 12;
  const dy = (Math.max(l.maxY, r.maxY) - y) / 12;
  let intersection = 0;
  let union = 0;
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 12; j++) {
      const point = { x: x + (i + 0.5) * dx, y: y + (j + 0.5) * dy };
      const insideA = pointInRings(point, a.local.rings);
      const insideB = pointInRings(point, b.local.rings);
      if (insideA || insideB) union++;
      if (insideA && insideB) intersection++;
    }
  }
  return union >= 8 ? intersection / union : 0;
}

/** Match only mutually unique pairs within a single source. Area rank and palette index are unstable. */
export function matchRasterRegions(previous: PathObject[], next: PathObject[]): Map<PathObject, PathObject> {
  const old = previous.map(describe);
  const incoming = next.map(describe);
  const matches = new Map<PathObject, PathObject>();
  const taken = new Set<PathObject>();
  const byShape = new Map<string, Region[]>();
  const counts = new Map<string, number>();
  for (const region of old) {
    const bucket = byShape.get(region.shape) ?? [];
    bucket.push(region);
    byShape.set(region.shape, bucket);
  }
  for (const region of incoming) counts.set(region.shape, (counts.get(region.shape) ?? 0) + 1);
  for (const region of incoming) {
    const bucket = byShape.get(region.shape);
    if (bucket?.length === 1 && counts.get(region.shape) === 1) {
      matches.set(region.path, bucket[0]!.path);
      taken.add(bucket[0]!.path);
    }
  }
  // An open line or multi-row tone layer has no polygon interior.
  const remaining = old.filter(region => !taken.has(region.path) && !region.path.openContours)
    .sort((a,b)=>a.bounds.minX-b.bounds.minX);
  const degree = new Map<Region, number>();
  const pairs: [Region, Region][] = [];
  for (const region of incoming) {
    if (matches.has(region.path) || region.path.openContours) continue;
    for (const prior of remaining) {
      if (prior.bounds.minX>=region.bounds.maxX) break;
      const score = overlap(prior, region);
      // Include weaker overlaps as evidence of possible splits or merges.
      if (score < 0.12) continue;
      degree.set(prior, (degree.get(prior) ?? 0) + 1);
      degree.set(region, (degree.get(region) ?? 0) + 1);
      if (score >= (prior.color === region.color ? 0.5 : 0.8)) pairs.push([region, prior]);
    }
  }
  for (const [region, prior] of pairs) {
    if (degree.get(prior) === 1 && degree.get(region) === 1) matches.set(region.path, prior.path);
  }
  return matches;
}
