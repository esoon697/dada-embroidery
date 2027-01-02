import type { QuantizedImage } from './color.js';
import { rgbToHex } from './color.js';
import type { Vec2 } from './units.js';
import { newId } from './ids.js';
import type { PathObject, SourceRef } from './design.js';
import { pointInRing, ringSignedArea, simplifyPolyline } from './geometry.js';

export type RegionComponent = {
  id: number;
  paletteIndex: number;
  pixelCount: number;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
};

export type RegionLabeling = {
  width: number;
  height: number;
  components: RegionComponent[];
  componentIds: Int32Array;
};

export class RegionLimitError extends Error {
  constructor() {
    super('图案碎片过多，请降低细节或颜色数，或改用连续色调。');
  }
}

export type LabelOptions = {
  /** Components smaller than this many pixels are discarded. */
  minAreaPx: number;
  /** Reject small bounding boxes before allocating edge maps. */
  minSpanPx?: number;
  onSmallSpan?: () => void;
  /** Fill holes smaller than this many pixels (0 disables). */
  fillHolesBelowPx?: number;
  maxComponents?: number;
};

/**
 * 4-connected component labeling over quantized palette labels.
 * Deterministic scan order (top-left to bottom-right).
 */
export function labelRegions(image: QuantizedImage, options: LabelOptions): RegionLabeling {
  const { width, height, labels } = image;
  const total = width * height;
  const componentIds = new Int32Array(total).fill(-1);
  const components: RegionComponent[] = [];
  const queue = new Int32Array(total);
  const minArea = Math.max(1, Math.floor(options.minAreaPx));

  for (let start = 0; start < total; start += 1) {
    const paletteIndex = labels[start] ?? -1;
    if (paletteIndex < 0 || componentIds[start] !== -1) continue;
    const componentId = components.length;
    let queueSize = 0;
    let head = 0;
    queue[queueSize++] = start;
    componentIds[start] = componentId;
    let pixelCount = 0;
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    while (head < queueSize) {
      const pixel = queue[head++] as number;
      const x = pixel % width;
      const y = (pixel / width) | 0;
      pixelCount += 1;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (x > 0) visit(pixel - 1);
      if (x + 1 < width) visit(pixel + 1);
      if (y > 0) visit(pixel - width);
      if (y + 1 < height) visit(pixel + width);
    }
    function visit(next: number): void {
      if (componentIds[next] !== -1 || labels[next] !== paletteIndex) return;
      componentIds[next] = componentId;
      queue[queueSize++] = next;
    }
    const span = Math.max(maxX - minX, maxY - minY) + 1;
    if (pixelCount < minArea || span < (options.minSpanPx ?? 0)) {
      if (pixelCount >= minArea) options.onSmallSpan?.();
      // The queue still contains exactly this component, including visited pixels.
      for (let i = 0; i < queueSize; i++) componentIds[queue[i]!] = -2;
      continue;
    }
    if (components.length >= (options.maxComponents ?? Infinity)) {
      throw new RegionLimitError();
    }
    components.push({
      id: componentId,
      paletteIndex,
      pixelCount,
      bbox: { minX, minY, maxX: maxX + 1, maxY: maxY + 1 },
    });
  }
  return { width, height, components, componentIds };
}

/**
 * Directed grid edges, clockwise in screen coordinates. One bit per outgoing
 * direction, keyed by vertex index. At a diagonal contact within one connected
 * component, turn left to separate the two background faces (e.g. tiny holes).
 */
export function traceComponentLoops(labeling: RegionLabeling, component: RegionComponent, junction?: (vertex:number)=>boolean): Vec2[][] {
  const { width, height, componentIds } = labeling;
  const { minX, minY, maxX, maxY } = component.bbox;
  const stride = width + 1;
  const delta = [1, stride, -1, -stride];
  const edges = new Map<number, number>();
  const add = (vertex: number, bit: number) => edges.set(vertex, (edges.get(vertex) ?? 0) | bit);
  const id = component.id;
  for (let y = minY; y < maxY; y++) {
    for (let x = minX; x < maxX; x++) {
      const pixel = y * width + x;
      if (componentIds[pixel] !== id) continue;
      const v = pixel + y;
      if (!y || componentIds[pixel - width] !== id) add(v, 1);
      if (x + 1 === width || componentIds[pixel + 1] !== id) add(v + 1, 2);
      if (y + 1 === height || componentIds[pixel + width] !== id) add(v + stride + 1, 4);
      if (!x || componentIds[pixel - 1] !== id) add(v + stride, 8);
    }
  }

  const loops: Vec2[][] = [];
  for (const start of edges.keys()) {
    while (edges.get(start)) {
      let v = start;
      let dir = 31 - Math.clz32(edges.get(start)!);
      const initial = dir;
      const loop: Vec2[] = [];
      // Every iteration consumes one edge. Never close an incomplete walk by
      // inventing a straight segment from its end back to its start.
      do {
        edges.set(v, edges.get(v)! & ~(1 << dir));
        v += delta[dir]!;
        const mask = edges.get(v) ?? 0;
        if (v !== start && !mask) break;
        const left = (dir + 3) % 4;
        const next = v === start ? initial : (mask & (1 << left)) ? left : 31 - Math.clz32(mask);
        if (next !== dir || junction?.(v)) loop.push({ x: v % stride, y: Math.floor(v / stride) });
        dir = next;
      } while (v !== start);
      if (v === start && loop.length >= 3) {
        // Keep the first corner stable for downstream stitch start points.
        loop.unshift(loop.pop()!);
        loops.push(loop);
      }
    }
  }
  return loops;
}

/** Split a cycle at a distant pair, so the closing edge participates in RDP.
 * Keep the original if detail loss would collapse a dot, counter or narrow arm. */
function simplifyLoop(ring: Vec2[], tolerance: number): Vec2[] {
  if (tolerance <= 0 || ring.length <= 4) return ring;
  let opposite = 1;
  let farthest = 0;
  const first = ring[0]!;
  for (let i = 1; i < ring.length; i++) {
    const d = (ring[i]!.x - first.x) ** 2 + (ring[i]!.y - first.y) ** 2;
    if (d > farthest) {
      opposite = i;
      farthest = d;
    }
  }
  const a = simplifyPolyline(ring.slice(0, opposite + 1), tolerance);
  const b = simplifyPolyline([...ring.slice(opposite), first], tolerance);
  const simple = a.concat(b.slice(1, -1));
  if (simple.length < 3 || simple.length === ring.length) return ring;
  const ratio = ringSignedArea(simple) / ringSignedArea(ring);
  return ratio >= 0.9 && ratio <= 1.1 ? simple : ring;
}

// Sweep bounding boxes to catch new contacts between holes and self-crossings.
// All points are still integer pixel corners, so orientation is exact.
function hasContacts(rings: Vec2[][]): boolean {
  const edges = rings.flatMap(ring => ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    return { a, b, left: Math.min(a.x, b.x), right: Math.max(a.x, b.x),
      top: Math.min(a.y, b.y), bottom: Math.max(a.y, b.y) };
  }));
  const side = (a: Vec2, b: Vec2, c: Vec2) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  // Bound work for comb-like masks with many parallel segments. Falling
  // back to the exact grid is safe when validation would become quadratic.
  let budget = 64 * edges.length;
  const active: typeof edges = [];
  for (const edge of edges.sort((a, b) => a.left - b.left)) {
    const { a, b } = edge;
    for (let i = active.length - 1; i >= 0; i--) {
      if (--budget < 0) return true;
      const other = active[i]!;
      if (other.right < edge.left) {
        active[i] = active[active.length - 1]!;
        active.pop();
        continue;
      }
      if (other.top > edge.bottom || other.bottom < edge.top) continue;
      const { a: c, b: d } = other;
      if (a === d || b === c) continue;
      if (side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0) return true;
    }
    active.push(edge);
  }
  // A large tolerance can cut off a whole counter without crossing its edges.
  const outer = rings[0]!;
  for (let i = 1; i < rings.length; i++) {
    budget -= outer.length;
    if (budget < 0 || !pointInRing(rings[i]![0]!, outer)) return true;
  }
  return false;
}

// Build a planar subdivision. Split both owners at every junction, including
// a third region meeting the middle of a straight edge and diagonal contacts.
// A chain is identified by its first directed grid edge in either orientation.
function partition(labels: RegionLabeling, tolerance: number) {
  const { width, height, componentIds } = labels;
  const stride = width + 1;
  const vertex = (p: Vec2) => p.y * stride + p.x;
  const cell = (x: number, y: number) => x < 0 || y < 0 || x >= width || y >= height
    ? -1 : componentIds[y * width + x]!;
  const junction = (v: number) => {
    const x = v % stride, y = Math.floor(v / stride);
    if ((x===0 || x===width) && (y===0 || y===height)) return true;
    const a = cell(x-1,y-1), b = cell(x,y-1), c = cell(x,y), d = cell(x-1,y);
    return +(a !== b) + +(b !== c) + +(c !== d) + +(d !== a) >= 3;
  };
  type Chain = { raw: Vec2[]; points: Vec2[]; owners: number[] };
  type Half = { chain: Chain; reverse: boolean };
  type Face = { paths: Half[][]; loops: Vec2[][]; neighbors: Set<number> };
  const faces = new Map<number, Face>();
  const lookup = new Map<number, Half>();
  const key = (a: Vec2, b: Vec2) => 4 * vertex(a) + (a.x < b.x ? 0 : a.y < b.y ? 1 : a.x > b.x ? 2 : 3);
  const split = (loop: Vec2[], owner: number) => {
    let first = loop.findIndex(p => junction(vertex(p)));
    // Isolated cycles have no junction. Both windings start at the same corner.
    if (first < 0) first = loop.reduce((i, p, j) => vertex(p) < vertex(loop[i]!) ? j : i, 0);
    const parts: Half[] = [];
    let raw = [loop[first]!];
    for (let i=1; i<=loop.length; i++) {
      const p = loop[(i+first)%loop.length]!;
      raw.push(p);
      if (i !== loop.length && !junction(vertex(p))) continue;
      const start = key(raw[0]!,raw[1]!);
      let half = lookup.get(start);
      if (!half) {
        const closed = vertex(raw[0]!) === vertex(p);
        const points = closed ? [...simplifyLoop(raw.slice(0,-1), tolerance), p]
          : simplifyPolyline(raw,tolerance);
        const chain: Chain = { raw, points, owners: [] };
        half = { chain, reverse:false };
        lookup.set(start, half);
        lookup.set(key(p,raw[raw.length-2]!), { chain, reverse:true });
      }
      half.chain.owners.push(owner);
      parts.push(half);
      raw = [p];
    }
    return parts;
  };
  for (const component of labels.components) {
    const loops = traceComponentLoops(labels,component,junction);
    const outer = loops.findIndex(loop => ringSignedArea(loop)>0);
    if (outer < 0) continue;
    if (outer > 0) loops.unshift(...loops.splice(outer,1));
    faces.set(component.id, { paths: loops.map(loop => split(loop,component.id)), loops, neighbors:new Set() });
  }
  const assemble = (parts: Half[], exact=false) => parts.flatMap(({chain,reverse}) => {
    const pts = exact ? chain.raw : chain.points;
    return reverse ? pts.slice(1).reverse() : pts.slice(0,-1);
  });
  // A rollback must affect both owners. Recheck affected neighbors only.
  const queue = new Set(faces.keys());
  for (const id of queue) {
    queue.delete(id);
    const face = faces.get(id)!;
    const loops = face.paths.map(path => assemble(path));
    let changed = false;
    for (const path of face.paths) for (const {chain} of path) {
      if (chain.raw.length !== chain.points.length) changed = true;
      for (const other of chain.owners) if (other !== id) face.neighbors.add(other);
    }
    if (changed && (loops.some((loop,i) => {
      const ratio = ringSignedArea(loop) / ringSignedArea(assemble(face.paths[i]!,true));
      return loop.length < 3 || !(ratio >= 0.88 && ratio <= 1.12);
    }) || hasContacts(loops))) {
      for (const path of face.paths) for (const {chain} of path) {
        if (chain.points.length === chain.raw.length) continue;
        chain.points = chain.raw;
        for (const owner of chain.owners) queue.add(owner);
      }
    } else face.loops = loops;
  }
  return faces;
}

export type TracedRegion = {
  paletteIndex: number;
  colorHex: string;
  ringsMm: Vec2[][];
  areaPx: number;
  topology?: { face: number; neighbors: number[] };
};

export type TraceImageOptions = {
  /** Millimetres per source pixel. */
  mmPerPixel: number;
  /** Offset applied to converted coordinates, in millimetres. */
  offsetMm: Vec2;
  minAreaPx: number;
  minSpanMm?: number;
  onSmallSpan?: () => void;
  /** Simplification tolerance in source pixels. */
  simplifyTolerancePx?: number;
  sharedBoundaries?: boolean;
  /** Inspect component IDs before contour simplification or area sorting. */
  onLabeling?: (labeling: RegionLabeling) => void;
  maxComponents?: number;
  /** Ignore palette entries by index (e.g. faint background clusters). */
  ignorePaletteIndices?: number[];
};

export function traceRegions(image: QuantizedImage, options: TraceImageOptions): TracedRegion[] {
  const labeling = labelRegions(image, {
    minAreaPx: options.minAreaPx,
    maxComponents: options.maxComponents,
    minSpanPx: (options.minSpanMm ?? 0) / options.mmPerPixel - 1e-9,
    onSmallSpan: options.onSmallSpan,
  });
  options.onLabeling?.(labeling);
  const ignore = new Set(options.ignorePaletteIndices ?? []);
  const tolerance = options.simplifyTolerancePx ?? 0.8;
  const shared = options.sharedBoundaries ? partition(labeling, tolerance) : undefined;
  const regions: TracedRegion[] = [];
  for (const component of labeling.components) {
    if (ignore.has(component.paletteIndex)) continue;
    const color = image.palette[component.paletteIndex];
    if (!color) continue;
    const face = shared?.get(component.id);
    const loops = face?.loops ?? traceComponentLoops(labeling, component);
    if (loops.length === 0) continue;
    // A single 4-connected component has one outer boundary. Its other
    // faces are holes, including ones whose first corner touches the exterior.
    const outer = loops.findIndex(loop => ringSignedArea(loop) > 0);
    if (outer < 0) continue;
    if (outer !== 0) loops.unshift(...loops.splice(outer, 1));
    const simplified = face ? loops : loops.map(loop => simplifyLoop(loop, tolerance));
    const changed = simplified.some((ring, i) => ring !== loops[i]);
    const safe = changed && hasContacts(simplified) ? loops : simplified;
    const ringsMm = safe.map(ring => ring.map(point => ({
      x: point.x * options.mmPerPixel + options.offsetMm.x,
      y: point.y * options.mmPerPixel + options.offsetMm.y,
    })));
    regions.push({
      paletteIndex: component.paletteIndex,
      colorHex: rgbToHex(color),
      ringsMm,
      areaPx: component.pixelCount,
      ...(face ? { topology: { face: component.id, neighbors: [...face.neighbors].sort((a,b)=>a-b) } } : {}),
    });
  }
  regions.sort((a, b) => b.areaPx - a.areaPx);
  return regions;
}

export function tracedRegionsToObjects(
  regions: readonly TracedRegion[],
  context: { assetId: string; startZOrder: number; colorNames?: (index: number) => string },
): PathObject[] {
  const now = new Date().toISOString();
  return regions.map((region, index) => {
    const sourceRef: SourceRef = {
      kind: 'raster-trace',
      assetId: context.assetId,
      paletteIndex: region.paletteIndex,
      clusterColor: region.colorHex,
    };
    const name = context.colorNames?.(index) ?? `Region ${index + 1} ${region.colorHex}`;
    return {
      id: newId('obj'),
      type: 'path',
      name,
      rings: region.ringsMm,
      fillColor: region.colorHex,
      visible: true,
      locked: false,
      zOrder: context.startZOrder + index,
      sourceRef,
      createdAt: now,
      updatedAt: now,
    };
  });
}


