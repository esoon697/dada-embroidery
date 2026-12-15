import type { Rgb, QuantizedImage } from './color.js';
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

export type LabelOptions = {
  /** Components smaller than this many pixels are discarded. */
  minAreaPx: number;
  /** Fill holes smaller than this many pixels (0 disables). */
  fillHolesBelowPx?: number;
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
  const stack = new Int32Array(total);
  const minArea = Math.max(1, Math.floor(options.minAreaPx));

  for (let start = 0; start < total; start += 1) {
    const paletteIndex = labels[start] ?? -1;
    if (paletteIndex < 0 || componentIds[start] !== -1) continue;
    const componentId = components.length;
    let stackSize = 0;
    stack[stackSize++] = start;
    componentIds[start] = componentId;
    let pixelCount = 0;
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    while (stackSize > 0) {
      const pixel = stack[--stackSize] as number;
      const x = pixel % width;
      const y = (pixel / width) | 0;
      pixelCount += 1;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      const neighbors = [
        x > 0 ? pixel - 1 : -1,
        x + 1 < width ? pixel + 1 : -1,
        y > 0 ? pixel - width : -1,
        y + 1 < height ? pixel + width : -1,
      ];
      for (const neighbor of neighbors) {
        if (neighbor < 0) continue;
        if (componentIds[neighbor] !== -1) continue;
        if (labels[neighbor] !== paletteIndex) continue;
        componentIds[neighbor] = componentId;
        stack[stackSize++] = neighbor;
      }
    }
    if (pixelCount < minArea) {
      // Mark discarded component with a sentinel so it is not revisited.
      for (let pixel = 0; pixel < total; pixel += 1) {
        if (componentIds[pixel] === componentId) componentIds[pixel] = -2;
      }
      continue;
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

type Edge = { from: string; to: string; used: boolean; dx: number; dy: number; fromX: number; fromY: number; toX: number; toY: number };

function vertexKey(x: number, y: number): string {
  return `${x},${y}`;
}

function directionKey(dx: number, dy: number): string {
  return `${dx},${dy}`;
}

/**
 * Extract boundary loops of one component using directed unit edges with the
 * interior kept on the right-hand side. Returns pixel-space loops (closed,
 * first point not repeated).
 */
export function traceComponentLoops(labeling: RegionLabeling, component: RegionComponent): Vec2[][] {
  const { width, componentIds } = labeling;
  const { minX, minY, maxX, maxY } = component.bbox;
  const pad = 1;
  const x0 = Math.max(0, minX - pad);
  const y0 = Math.max(0, minY - pad);
  const x1 = Math.min(labeling.width, maxX + pad);
  const y1 = Math.min(labeling.height, maxY + pad);
  const inside = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= width) return false;
    return componentIds[y * width + x] === component.id;
  };
  const edges: Edge[] = [];
  const outgoing = new Map<string, Edge[]>();
  const addEdge = (fx: number, fy: number, tx: number, ty: number): void => {
    const edge: Edge = {
      from: vertexKey(fx, fy),
      to: vertexKey(tx, ty),
      used: false,
      dx: tx - fx,
      dy: ty - fy,
      fromX: fx,
      fromY: fy,
      toX: tx,
      toY: ty,
    };
    edges.push(edge);
    const list = outgoing.get(edge.from);
    if (list) list.push(edge);
    else outgoing.set(edge.from, [edge]);
  };

  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      if (!inside(x, y)) continue;
      if (!inside(x, y - 1)) addEdge(x, y, x + 1, y);
      if (!inside(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1);
      if (!inside(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1);
      if (!inside(x - 1, y)) addEdge(x, y + 1, x, y);
    }
  }

  const loops: Vec2[][] = [];
  for (const firstEdge of edges) {
    if (firstEdge.used) continue;
    const loop: Vec2[] = [{ x: firstEdge.fromX, y: firstEdge.fromY }];
    let edge: Edge | undefined = firstEdge;
    let guard = 0;
    while (edge && guard < 2_000_000) {
      edge.used = true;
      guard += 1;
      const endKey: string = edge.to;
      if (endKey === firstEdge.from) break;
      const candidates: Edge[] = (outgoing.get(endKey) ?? []).filter((candidate: Edge) => !candidate.used);
      if (candidates.length === 0) break;
      const right = directionKey(-edge.dy, edge.dx);
      const straight = directionKey(edge.dx, edge.dy);
      const left = directionKey(edge.dy, -edge.dx);
      const order = [right, straight, left];
      let next: Edge | undefined;
      for (const direction of order) {
        next = candidates.find((candidate: Edge) => directionKey(candidate.dx, candidate.dy) === direction);
        if (next) break;
      }
      edge = next ?? candidates[0];
      if (!edge) break;
      loop.push({ x: edge.fromX, y: edge.fromY });
    }
    const cleaned = removeCollinear(loop);
    if (cleaned.length >= 3) loops.push(cleaned);
  }
  return loops;
}

function removeCollinear(points: Vec2[]): Vec2[] {
  if (points.length < 3) return points;
  const result: Vec2[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const prev = points[(i - 1 + points.length) % points.length]!;
    const current = points[i]!;
    const next = points[(i + 1) % points.length]!;
    const cross = (current.x - prev.x) * (next.y - current.y) - (current.y - prev.y) * (next.x - current.x);
    if (Math.abs(cross) > 1e-9) result.push(current);
  }
  return result.length >= 3 ? result : points;
}

export type TracedRegion = {
  paletteIndex: number;
  colorHex: string;
  ringsMm: Vec2[][];
  areaPx: number;
};

export type TraceImageOptions = {
  /** Millimetres per source pixel. */
  mmPerPixel: number;
  /** Offset applied to converted coordinates, in millimetres. */
  offsetMm: Vec2;
  minAreaPx: number;
  /** Simplification tolerance in source pixels. */
  simplifyTolerancePx?: number;
  /** Ignore palette entries by index (e.g. faint background clusters). */
  ignorePaletteIndices?: number[];
};

export function traceRegions(image: QuantizedImage, options: TraceImageOptions): TracedRegion[] {
  const labeling = labelRegions(image, { minAreaPx: options.minAreaPx });
  const ignore = new Set(options.ignorePaletteIndices ?? []);
  const tolerance = options.simplifyTolerancePx ?? 0.8;
  const regions: TracedRegion[] = [];
  for (const component of labeling.components) {
    if (ignore.has(component.paletteIndex)) continue;
    const color = image.palette[component.paletteIndex];
    if (!color) continue;
    const loops = traceComponentLoops(labeling, component);
    if (loops.length === 0) continue;
    const positive: Vec2[][] = [];
    const negative: Vec2[][] = [];
    for (const loop of loops) {
      if (ringSignedArea(loop) >= 0) positive.push(loop);
      else negative.push(loop);
    }
    if (positive.length === 0) continue;
    positive.sort((a, b) => Math.abs(ringSignedArea(b)) - Math.abs(ringSignedArea(a)));
    const outerSource = positive[0]!;
    const holes: Vec2[][] = [];
    for (const hole of negative) {
      if (pointInRing(hole[0]!, outerSource)) holes.push(hole);
    }
    const convert = (ring: Vec2[]): Vec2[] => {
      const simplified = simplifyPolyline(ring, tolerance);
      const mapped = simplified.map((point) => ({
        x: point.x * options.mmPerPixel + options.offsetMm.x,
        y: point.y * options.mmPerPixel + options.offsetMm.y,
      }));
      return mapped;
    };
    const outerMm = ensureWinding(convert(outerSource), true);
    const holesMm = holes.map((hole) => ensureWinding(convert(hole), false));
    if (outerMm.length < 3) continue;
    regions.push({
      paletteIndex: component.paletteIndex,
      colorHex: rgbToHex(color),
      ringsMm: [outerMm, ...holesMm],
      areaPx: component.pixelCount,
    });
  }
  regions.sort((a, b) => b.areaPx - a.areaPx);
  return regions;
}

function ensureWinding(ring: Vec2[], positive: boolean): Vec2[] {
  const isPositive = ringSignedArea(ring) >= 0;
  return isPositive === positive ? ring : [...ring].reverse();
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


