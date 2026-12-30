import type { Rect, Vec2 } from './units.js';
import { clamp } from './units.js';
import { pathParts, type DesignDocument, type PathObject } from './design.js';
import {
  boundsOfRings,
  distance,
  insetRing,
  principalAxis,
  resamplePolyline,
  rotatePoint,
  spansAt,
} from './geometry.js';
import type { EmbroideryDocument, EmbroideryObject, EmbroideryParameters, StitchType } from './embroidery.js';
import { DEFAULT_OUTLINE_WIDTH_MM, getThread, isOutlineStitch, validateParameterSupport, type OutlineStitchType } from './embroidery.js';
import type { ColorBlock, Stitch, StitchDocument, StitchStatistics } from './stitch.js';
import { StitchBuilder } from './stitch.js';
import { fnv1a64 } from './ids.js';
import {
  CURRENT_HASH_VERSION,
  canonicalJson,
  computeStitchInputDigestFromSnapshot,
  normalizeStitchInput,
  type StitchInputSnapshot,
} from './plan.js';

export const BUILTIN_ENGINE_ID = 'builtin-digitizer';
export const BUILTIN_ENGINE_VERSION = '0.2.0';

function effectiveMaxStitch(parameters: EmbroideryParameters): number {
  const value = Number.isFinite(parameters.maxStitchLengthMm) ? parameters.maxStitchLengthMm : 7;
  return Math.min(12.7, Math.max(0.5, value));
}

function effectiveMinStitch(parameters: EmbroideryParameters): number {
  const max = effectiveMaxStitch(parameters);
  const value = Number.isFinite(parameters.minStitchLengthMm) ? parameters.minStitchLengthMm : 0.6;
  return Math.min(max, Math.max(0, value));
}

/** Stitch to a target point in segments no longer than maxStitchMm. */
function stitchLimited(builder: StitchBuilder, target: Vec2, maxStitchMm: number): void {
  const maxLen = Math.max(0.2, maxStitchMm);
  const from = builder.currentPoint;
  const dist = Math.hypot(target.x - from.x, target.y - from.y);
  if (dist < 0.01) return;
  const steps = Math.max(1, Math.ceil(dist / maxLen));
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    builder.stitchTo(from.x + (target.x - from.x) * t, from.y + (target.y - from.y) * t);
  }
}

export type DigitizeRequest = {
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  /** When present, only these embroidery objects are generated (preview / partial regeneration). */
  objectIds?: string[];
  options?: { sourceFingerprint?: string };
};

export type DigitizeResult = {
  stitchDocument: StitchDocument;
  stitches: Stitch[];
  colorBlocks: ColorBlock[];
  stats: StitchStatistics;
  warnings: string[];
  meta: { inputDigest: string; fingerprint: string; paramsHash: string };
};

function rotateRings(rings: readonly (readonly Vec2[])[], angleDeg: number, center: Vec2): Vec2[][] {
  return rings.map((ring) => ring.map((point) => rotatePoint(point, center, -angleDeg)));
}

function unrotate(point: Vec2, angleDeg: number, center: Vec2): Vec2 {
  return rotatePoint(point, center, angleDeg);
}

function compensationRings(rings: readonly (readonly Vec2[])[], pullCompensationMm: number): Vec2[][] {
  if (pullCompensationMm <= 0) return rings.map((ring) => ring.map((p) => ({ x: p.x, y: p.y })));
  return rings.map((ring, index) => insetRing(ring, index === 0 ? -pullCompensationMm : pullCompensationMm));
}

type RingSet = Vec2[][];

// Keep in sync with aemb-engine/algorithms/outline.rs. Distribute pitch
// by arc length on smooth sections, retaining corners sharper than 45°.
function outlineStations(ring: Vec2[], close: boolean, pitch: number): Vec2[] {
  const path: Vec2[] = [ring[0]!];
  for (const point of ring) {
    if (distance(path[path.length - 1]!, point) >= 1e-8) path.push(point);
  }
  if (close && distance(path[0]!, path[path.length - 1]!) >= 1e-8) path.push(path[0]!);
  const out = [path[0]!];
  let start = 0;
  let length = 0;
  for (let end = 1; end < path.length; end++) {
    const a = path[end - 1]!;
    const b = path[end]!;
    const c = path[end + 1];
    const edge = distance(a, b);
    length += edge;
    if (c && (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y) >
        Math.SQRT1_2 * edge * distance(b, c)) continue;
    const count = Math.max(start === 0 && close && !c ? 3 : 1, Math.ceil(length / pitch));
    if (out.length + count > 1_000_000) throw new Error('Outline exceeds the stitch limit.');
    let i = start;
    let prior = 0;
    for (let k = 1; k < count; k++) {
      const offset = length * k / count;
      while (i + 1 < end && prior + distance(path[i]!, path[i + 1]!) < offset) {
        prior += distance(path[i]!, path[i + 1]!);
        i++;
      }
      const from = path[i]!;
      const to = path[i + 1]!;
      const t = (offset - prior) / distance(from, to);
      out.push({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t });
    }
    out.push(b);
    start = end;
    length = 0;
  }
  return out;
}

function decorativePass(
  builder: StitchBuilder, rings: RingSet, kind: Exclude<OutlineStitchType, 'running'>,
  parameters: EmbroideryParameters, close: boolean,
): void {
  const max = effectiveMaxStitch(parameters);
  const pitch = clamp(parameters.runningStitchLengthMm, 0.2, max);
  const width = parameters.outlineWidthMm ?? DEFAULT_OUTLINE_WIDTH_MM;
  const sew = (p: Vec2) => {
    if (builder.stitchCount >= 1_000_000) throw new Error('Outline exceeds the stitch limit.');
    stitchLimited(builder, p, max);
  };
  for (const ring of rings) {
    if (ring.length < 2) continue;
    const points = kind === 'bean'
      ? resamplePolyline(close ? [...ring, ring[0]!] : ring, pitch)
      : outlineStations(ring, close, pitch);
    if (points.length < 2) continue;
    builder.jumpTo(points[0]!.x, points[0]!.y);
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len < 1e-9) continue;
      const at = (t: number, across: number) => ({
        x: a.x + dx * t - dy / len * width * across,
        y: a.y + dy * t + dx / len * width * across,
      });
      switch (kind) {
        case 'doubleRun':
          sew(b);
          break;
        case 'bean':
        case 'sculpture':
          sew(b);
          if (kind === 'bean' || i % 2 === 1) {
            sew(a);
            sew(b);
          }
          break;
        case 'zigzag':
          sew(at(0.25, 0.5));
          sew(at(0.75, -0.5));
          break;
        case 'blanket':
          sew(b);
          sew(at(1, 1));
          sew(b);
          break;
        case 'stem':
          sew(at(1, 0.5));
          sew(at(0.5, -0.5));
          break;
      }
    }
    if (kind === 'doubleRun') {
      for (let i = points.length - 2; i >= 0; i--) sew(points[i]!);
    } else if (kind === 'zigzag' || kind === 'stem') sew(points[points.length - 1]!);
  }
}

function runningPass(
  builder: StitchBuilder,
  rings: RingSet,
  stitchLengthMm: number,
  close: boolean,
  maxStitchLengthMm = stitchLengthMm,
): void {
  const step = Math.max(0.2, Math.min(stitchLengthMm, maxStitchLengthMm));
  for (const ring of rings) {
    if (ring.length < 2) continue;
    const points = resamplePolyline(close ? [...ring, ring[0]!] : ring, step);
    if (points.length === 0) continue;
    const first = points[0]!;
    builder.jumpTo(first.x, first.y);
    for (let i = 1; i < points.length; i += 1) {
      const point = points[i]!;
      stitchLimited(builder, point, maxStitchLengthMm);
    }
  }
}

function edgeUnderlay(builder: StitchBuilder, outerRing: ReadonlyArray<Vec2>, insetMm = 0.8, maxStitchLengthMm = 7): void {
  if (outerRing.length < 3) return;
  const ring = insetRing(outerRing, insetMm);
  runningPass(builder, [ring], Math.min(2.2, maxStitchLengthMm), true, maxStitchLengthMm);
}

function centerUnderlay(
  builder: StitchBuilder,
  rings: RingSet,
  angleDeg: number,
  stitchLengthMm: number,
  maxStitchLengthMm = stitchLengthMm,
): void {
  const bounds = boundsOfRings(rings);
  const center = { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
  const rotated = rotateRings(rings, angleDeg, center);
  const spans = spansAt(rotated, 0);
  const middle = spans.length > 0 ? spans[Math.floor(spans.length / 2)]! : null;
  if (!middle) return;
  const startLocal = { x: middle[0], y: 0 };
  const endLocal = { x: middle[1], y: 0 };
  const start = unrotate(startLocal, angleDeg, center);
  const end = unrotate(endLocal, angleDeg, center);
  const points = resamplePolyline([start, end], Math.min(stitchLengthMm, maxStitchLengthMm));
  if (points.length < 2) return;
  builder.jumpTo(points[0]!.x, points[0]!.y);
  for (let i = 1; i < points.length; i += 1) stitchLimited(builder, points[i]!, maxStitchLengthMm);
}

/**
 * Tatami / fill: scanline rows in a rotated frame, alternating direction.
 * Holes are handled by the even-odd rule. Rows connect with a short turn stitch
 * when the gap is small, otherwise with a trim + jump.
 */
export function fillRings(builder: StitchBuilder, rings: RingSet, parameters: EmbroideryParameters): void {
  const bounds = boundsOfRings(rings);
  const center = { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
  const angle = parameters.angleDeg;
  const rotated = rotateRings(rings, angle, center);
  const rotatedBounds = boundsOfRings(rotated);
  const density = clamp(parameters.densityMm, 0.2, 2);
  const maxStitch = effectiveMaxStitch(parameters);
  const minStitch = effectiveMinStitch(parameters);
  const stitchLength = Math.max(Math.min(maxStitch, Math.max(0.5, minStitch)), Math.min(clamp(density * 8, 2, 4), maxStitch));
  const height = rotatedBounds.maxY - rotatedBounds.minY;
  if (height <= 0) return;
  let phaseShift = 0;
  if (parameters.directionCenterMm) {
    const rotatedCenter = rotatePoint(parameters.directionCenterMm, center, -angle);
    const delta = rotatedCenter.y - center.y;
    const normalized = ((delta % density) + density) % density;
    // Keep the first row within one row-spacing of the top edge; moving the
    // direction line shifts the scanline phase exactly like a fill origin.
    phaseShift = normalized > density / 2 ? normalized - density : normalized;
  }
  const startY = rotatedBounds.minY + density * 0.5 + phaseShift;
  const rowCount = Math.max(1, Math.ceil(height / density) + 2);
  let firstRow = true;
  let previousEnd: Vec2 | null = null;
  for (let row = 0; row < rowCount; row += 1) {
    const y = startY + density * row;
    if (y > rotatedBounds.maxY) break;
    if (y < rotatedBounds.minY) continue;
    const spans = spansAt(rotated, y);
    if (spans.length === 0) continue;
    const reverse = row % 2 !== 0;
    if (reverse) spans.reverse();
    let firstSpan = true;
    for (const [rawStart, rawEnd] of spans) {
      const spanLength = rawEnd - rawStart;
      if (spanLength < 1e-6) continue;
      const count = Math.max(1, Math.ceil(spanLength / stitchLength));
      const at = (step: number) => {
        const t = (reverse ? count - step : step) / count;
        return unrotate({ x: rawStart + spanLength * t, y }, angle, center);
      };
      const first = at(0);
      if (firstRow) {
        builder.jumpTo(first.x, first.y);
        firstRow = false;
      } else if (previousEnd) {
        const gap = distance(previousEnd, first);
        // Separate spans on the same scanline are split by a hole or notch.
        if (gap < 0.01 || (firstSpan && gap <= Math.max(1.5, density * 3))) {
          // Long row-to-row turns honour maxStitchLengthMm like any normal stitch.
          stitchLimited(builder, first, maxStitch);
        } else {
          builder.trim();
          builder.jumpTo(first.x, first.y);
        }
      }
      firstSpan = false;
      for (let i = 1; i <= count; i++) {
        previousEnd = at(i);
        stitchLimited(builder, previousEnd, maxStitch);
      }
    }
  }
}

/**
 * Satin: stations across the principal axis, zig-zagging between the two
 * boundary crossings of each cross-section. Designed for columns and tapered
 * shapes; very wide shapes produce a warning upstream.
 */
type SatinSpan = { x: number; y0: number; y1: number };
type SatinBand = { spans: SatinSpan[] };

function spanOverlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.min(a1, b1) - Math.max(a0, b0);
}

function orientedSatinSpan(
  rotated: RingSet,
  x: number,
  raw: [number, number],
  tanLean: number,
): SatinSpan {
  let y0 = raw[0];
  let y1 = raw[1];
  if (Math.abs(tanLean) > 1e-6) {
    const width = raw[1] - raw[0];
    const shift = (width / 2) * tanLean;
    const topCandidates = verticalSpans(rotated, x - shift);
    const bottomCandidates = verticalSpans(rotated, x + shift);
    const mid = (raw[0] + raw[1]) / 2;
    let top = topCandidates[0];
    let bestTop = Number.POSITIVE_INFINITY;
    for (const candidate of topCandidates) {
      const distanceToRaw = Math.abs((candidate[0] + candidate[1]) / 2 - mid);
      if (distanceToRaw < bestTop) {
        bestTop = distanceToRaw;
        top = candidate;
      }
    }
    let bottom = bottomCandidates[bottomCandidates.length - 1];
    let bestBottom = Number.POSITIVE_INFINITY;
    for (const candidate of bottomCandidates) {
      const distanceToRaw = Math.abs((candidate[0] + candidate[1]) / 2 - mid);
      if (distanceToRaw < bestBottom) {
        bestBottom = distanceToRaw;
        bottom = candidate;
      }
    }
    if (top && bottom) {
      y0 = top[0];
      y1 = bottom[1];
    }
  }
  return { x, y0, y1 };
}

/**
 * Satin: stations across the shape, every cross-section span is paired into a
 * distinct band (even-odd rule). Each band is zig-zagged independently, so
 * holes, U-shapes and concave outlines are fully covered and no stitch ever
 * crosses a hole. Bands are separated by a trim + jump.
 */
export function satinRings(
  builder: StitchBuilder,
  rings: RingSet,
  parameters: EmbroideryParameters,
  addWarnings: (message: string) => void,
): void {
  const outer = rings[0];
  if (!outer || outer.length < 3) return;
  const axis = principalAxis(outer);
  const angle = parameters.angleDeg;
  const center = axis.center;
  const rotated = rotateRings(rings, angle, center);
  const bounds = boundsOfRings(rotated);
  const spacing = clamp(parameters.satinSpacingMm, 0.25, 1.2);
  const maxStitch = effectiveMaxStitch(parameters);
  const length = bounds.maxX - bounds.minX;
  if (length <= 0) return;
  const leanRad = ((parameters.satinLeanDeg ?? 0) * Math.PI) / 180;
  const tanLean = Math.tan(leanRad);
  const stationCount = Math.max(2, Math.ceil(length / spacing));
  const stations: Array<{ x: number; spans: Array<[number, number]> }> = [];
  for (let i = 0; i <= stationCount; i += 1) {
    const x = bounds.minX + (length * i) / stationCount;
    const spans = verticalSpans(rotated, x);
    if (spans.length > 0) stations.push({ x, spans });
  }
  if (stations.length < 2) return;

  const bands: SatinBand[] = [];
  let active: SatinBand[] = [];
  for (const station of stations) {
    const used = new Set<number>();
    const nextActive: SatinBand[] = [];
    // Match every previously-active band to the span with the greatest overlap.
    // Unmatched spans start new bands (hole opening / split), and a band with no
    // match ends here. This keeps every band topologically continuous.
    for (const band of active) {
      const previous = band.spans[band.spans.length - 1]!;
      let bestIndex = -1;
      let bestOverlap = 0;
      for (let index = 0; index < station.spans.length; index += 1) {
        if (used.has(index)) continue;
        const span = station.spans[index]!;
        const overlap = spanOverlap(previous.y0, previous.y1, span[0], span[1]);
        if (overlap > bestOverlap + 1e-9) {
          bestOverlap = overlap;
          bestIndex = index;
        }
      }
      if (bestIndex >= 0) {
        used.add(bestIndex);
        band.spans.push(orientedSatinSpan(rotated, station.x, station.spans[bestIndex]!, tanLean));
        nextActive.push(band);
      }
    }
    for (let index = 0; index < station.spans.length; index += 1) {
      if (used.has(index)) continue;
      const band: SatinBand = {
        spans: [orientedSatinSpan(rotated, station.x, station.spans[index]!, tanLean)],
      };
      bands.push(band);
      nextActive.push(band);
    }
    active = nextActive;
  }

  const finishedBands = bands.filter((band) => band.spans.length >= 2);
  if (finishedBands.length === 0) return;
  let maxWidth = 0;
  for (const band of finishedBands) {
    for (const span of band.spans) maxWidth = Math.max(maxWidth, span.y1 - span.y0);
  }
  if (maxWidth > 12) {
    addWarnings(
      `Satin column width ${maxWidth.toFixed(1)} mm exceeds 12 mm; consider tatami fill for a more stable result.`,
    );
  }
  finishedBands.forEach((band, bandIndex) => {
    const first = band.spans[0]!;
    const firstPoint = unrotate({ x: first.x, y: first.y0 }, angle, center);
    if (bandIndex > 0) builder.trim();
    builder.jumpTo(firstPoint.x, firstPoint.y);
    let top = true;
    for (const span of band.spans) {
      const local = { x: span.x, y: top ? span.y0 : span.y1 };
      const point = unrotate(local, angle, center);
      stitchLimited(builder, point, maxStitch);
      top = !top;
    }
  });
}

/** Cross-section spans along a vertical line x = constant, even-odd. */
function verticalSpans(rings: RingSet, x: number): Array<[number, number]> {
  const ys: number[] = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      if ((a.x <= x && b.x > x) || (b.x <= x && a.x > x)) {
        const t = (x - a.x) / (b.x - a.x);
        ys.push(a.y + (b.y - a.y) * t);
      }
    }
  }
  ys.sort((left, right) => left - right);
  const spans: Array<[number, number]> = [];
  for (let i = 0; i + 1 < ys.length; i += 2) {
    if ((ys[i + 1] as number) - (ys[i] as number) > 1e-6) spans.push([ys[i] as number, ys[i + 1] as number]);
  }
  return spans;
}

function zigzagUnderlay(
  builder: StitchBuilder,
  rings: RingSet,
  angleDeg: number,
  spacingMm = 0.8,
  maxStitchLengthMm = 7,
): void {
  if (rings.length === 0) return;
  const bounds = boundsOfRings(rings);
  const center = { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
  const rotated = rotateRings(rings, angleDeg, center);
  const rotatedBounds = boundsOfRings(rotated);
  const height = rotatedBounds.maxY - rotatedBounds.minY;
  if (height <= 0) return;
  const spacing = clamp(spacingMm, 0.4, 1.2);
  const rowCount = Math.max(2, Math.ceil(height / spacing));
  let started = false;
  for (let row = 0; row <= rowCount; row += 1) {
    const y = rotatedBounds.minY + (height * row) / rowCount;
    const spans = spansAt(rotated, y);
    if (spans.length === 0) continue;
    let widest = spans[0]!;
    for (const span of spans) {
      if (span[1] - span[0] > widest[1] - widest[0]) widest = span;
    }
    const local = { x: row % 2 === 0 ? widest[0] : widest[1], y };
    const point = unrotate(local, angleDeg, center);
    if (!started) {
      builder.jumpTo(point.x, point.y);
      started = true;
    } else {
      stitchLimited(builder, point, maxStitchLengthMm);
    }
  }
}

function withUnderlay(
  builder: StitchBuilder,
  rings: RingSet,
  parameters: EmbroideryParameters,
  stitchType: StitchType,
  addWarning: (message: string) => void,
): void {
  const maxStitch = effectiveMaxStitch(parameters);
  if (!isOutlineStitch(stitchType) && parameters.underlay !== 'none') {
    builder.setRole('underlay');
    if (parameters.underlay === 'edge') {
      edgeUnderlay(builder, rings[0]!, Math.min(0.8, parameters.densityMm * 2), maxStitch);
    }
    if (parameters.underlay === 'center') {
      centerUnderlay(builder, rings, parameters.angleDeg, parameters.runningStitchLengthMm, maxStitch);
    }
    if (parameters.underlay === 'zigzag') {
      zigzagUnderlay(builder, rings, parameters.angleDeg, Math.min(1, parameters.densityMm * 2), maxStitch);
    }
    if (stitchType === 'satin' && parameters.underlay === 'edge') {
      // Satin columns typically need a center underlay; add one in addition to the edge run.
      centerUnderlay(builder, rings, parameters.angleDeg, parameters.runningStitchLengthMm, maxStitch);
    }
  }
  builder.setRole('top');
  void addWarning;
}

function generateObject(
  builder: StitchBuilder,
  object: PathObject,
  embroidery: EmbroideryObject,
  addWarning: (message: string) => void,
): void {
  const minimumRingPoints = object.openContours ? 2 : 3;
  if (object.rings.length === 0 || object.rings[0]!.length < minimumRingPoints) {
    addWarning(`Object "${object.name}" has no usable outline and was skipped.`);
    return;
  }
  // Legacy built-in running plans include compensation even for open paths.
  const rings = object.openContours && embroidery.stitchType !== 'running'
    ? object.rings : compensationRings(object.rings, embroidery.parameters.pullCompensationMm);
  builder.setSourceObject(object.id);
  withUnderlay(builder, rings, embroidery.parameters, embroidery.stitchType, addWarning);
  switch (embroidery.stitchType) {
    case 'satin':
      satinRings(builder, rings, embroidery.parameters, addWarning);
      break;
    case 'running':
      runningPass(
        builder,
        rings,
        embroidery.parameters.runningStitchLengthMm,
        !object.openContours,
        effectiveMaxStitch(embroidery.parameters),
      );
      break;
    case 'bean':
    case 'doubleRun':
    case 'sculpture':
    case 'zigzag':
    case 'blanket':
    case 'stem':
      decorativePass(builder, rings, embroidery.stitchType, embroidery.parameters, !object.openContours);
      break;
    case 'fill':
    case 'tatami':
      fillRings(builder, rings, embroidery.parameters);
      break;
  }
}

type LocalRun = { key: string; stitches: Stitch[]; warnings: string[] };

/** Instance-local, one successful full job deep. No global stitches or edit-layer data. */
export class DigitizeObjectCache {
  private entries = new Map<string, LocalRun>();
  reused = 0;

  get(id: string, key: string) {
    const entry = this.entries.get(id);
    return entry?.key === key ? entry : undefined;
  }

  publish(entries: Map<string, LocalRun>, reused: number) {
    this.entries = entries;
    this.reused = reused;
  }
}

export type DigitizeOptions = {
  objectCache?: DigitizeObjectCache;
  engineId?: string;
  engineVersion?: string;
  /** Cooperative cancellation checked between objects by synchronous callers. */
  signal?: AbortSignal;
  /** Progress callback for async wrappers/workers. */
  onProgress?: (value: number) => void;
};

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  const error = new Error('Digitizing cancelled');
  error.name = 'AbortError';
  throw error;
}

/**
 * Deterministic full or partial stitch generation. The same design, parameters
 * and object order always produce the same stitch coordinates (timestamps aside).
 */
export function digitize(
  request: DigitizeRequest,
  options: DigitizeOptions = {},
): DigitizeResult {
  const started = Date.now();
  const warnings: string[] = [];
  const addWarning = (message: string): void => {
    if (!warnings.includes(message)) warnings.push(message);
  };
  const designById = new Map(
    request.design.objects.filter((object): object is PathObject => object.type === 'path').map((object) => [object.id, object]),
  );
  const selected = request.objectIds ? new Set(request.objectIds) : null;
  const embroideryObjects = [...request.embroidery.objects]
    .filter((object) => !selected || selected.has(object.id))
    .sort((a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id));

  const engine = {
    id: options.engineId ?? BUILTIN_ENGINE_ID,
    version: options.engineVersion ?? BUILTIN_ENGINE_VERSION,
  };
  const parameterSnapshot: StitchInputSnapshot = normalizeStitchInput(
    { design: request.design, embroidery: request.embroidery, engine },
    CURRENT_HASH_VERSION,
  );
  const inputDigest = computeStitchInputDigestFromSnapshot(parameterSnapshot);
  const fingerprint = inputDigest;
  const paramsHash = fnv1a64(
    canonicalJson(
      embroideryObjects.map((object) => ({ id: object.id, stitchType: object.stitchType, parameters: object.parameters })),
    ),
  );
  for (const object of embroideryObjects) {
    for (const issue of validateParameterSupport(object.parameters)) {
      addWarning(`Object "${object.designObjectId}" · ${issue.field}: ${issue.message}`);
    }
  }

  const builder = new StitchBuilder({
    engineId: engine.id,
    engineVersion: engine.version,
    inputFingerprint: fingerprint,
    parameterSnapshot: parameterSnapshot as unknown as Record<string, unknown>,
  });

  const cache = selected ? undefined : options.objectCache;
  const nextRuns = new Map<string, LocalRun>();
  let remaining = 250_000;
  let reused = 0;
  let previousThread: string | null = null;
  let isFirstObject = true;
  options.onProgress?.(0.1);
  let processed = 0;

  for (const embroideryObject of embroideryObjects) {
    throwIfAborted(options.signal);
    const path = designById.get(embroideryObject.designObjectId);
    if (!path || path.type !== 'path') {
      addWarning(`Embroidery object ${embroideryObject.id} has no matching path design object.`);
      continue;
    }
    const thread = getThread(request.embroidery, embroideryObject.threadColorId);
    if (previousThread !== null && previousThread !== thread.id) {
      // A thread change always cuts; trimBefore only controls same-thread joins.
      builder.trim();
    } else if (!isFirstObject && previousThread === thread.id && embroideryObject.trimBefore !== false) {
      builder.trim();
    }
    builder.setThread(thread.id);
    if (embroideryObject.startPoint) {
      builder.setRole('top');
      builder.jumpTo(embroideryObject.startPoint.x, embroideryObject.startPoint.y);
    }
    // The builtin builder suppresses near-zero moves. Include the incoming
    // point so a change of predecessor cannot suppress or introduce a jump.
    const parts = pathParts(path);
    const key = cache && JSON.stringify([engine, builder.currentPoint, path.id, path.name,
      parts, path.openContours, embroideryObject.stitchType, embroideryObject.parameters]);
    const prior = key && cache?.get(embroideryObject.id, key);
    const start = builder.stitchCount;
    const localWarnings: string[] = [];
    if (prior) {
      builder.setSourceObject(path.id);
      for (const stitch of prior.stitches) {
        builder.setRole(stitch.role);
        if (stitch.kind === 'trim') builder.trim();
        else if (stitch.kind === 'jump') builder.jumpTo(stitch.x, stitch.y);
        else builder.stitchTo(stitch.x, stitch.y);
      }
      builder.setRole('top');
      prior.warnings.forEach(addWarning);
      reused++;
    } else {
      const warn = (warning: string) => {
        localWarnings.push(warning);
        addWarning(warning);
      };
      for (const [index, rings] of parts.entries()) {
        throwIfAborted(options.signal);
        if (index > 0) builder.trim();
        generateObject(builder, rings === path.rings ? path : { ...path, rings }, embroideryObject, warn);
      }
    }
    const count = builder.stitchCount - start;
    if (key && count > 0) {
      const cost = count + path.rings.reduce((sum, ring) => sum + ring.length, 0);
      if (cost <= remaining) {
        remaining -= cost;
        nextRuns.set(embroideryObject.id, prior || { key, stitches: builder.copySince(start), warnings: localWarnings });
      }
    }
    if (embroideryObject.endPoint) {
      builder.setRole('top');
      builder.jumpTo(embroideryObject.endPoint.x, embroideryObject.endPoint.y);
    }
    if (embroideryObject.trimAfter) builder.trim();
    if (embroideryObject.stopAfter) builder.stop();
    previousThread = thread.id;
    isFirstObject = false;
    processed += 1;
    options.onProgress?.(0.1 + 0.8 * (processed / Math.max(1, embroideryObjects.length)));
    if (!embroideryObject.provenance) {
      embroideryObject.provenance = {
        engineId: engine.id,
        engineVersion: engine.version,
        generatedAt: new Date().toISOString(),
        parameterSnapshot: { ...embroideryObject.parameters },
        warnings: validateParameterSupport(embroideryObject.parameters).map((issue) => issue.message),
      };
    } else {
      embroideryObject.provenance.generatedAt = new Date().toISOString();
      embroideryObject.provenance.parameterSnapshot = { ...embroideryObject.parameters };
      embroideryObject.provenance.warnings = validateParameterSupport(embroideryObject.parameters).map((issue) => issue.message);
    }
  }

  throwIfAborted(options.signal);
  builder.end();
  const stitchDocument = builder.finish(Date.now() - started);
  cache?.publish(nextRuns, reused);
  const totalStitches = stitchDocument.statistics.total;
  if (totalStitches > 250_000) {
    addWarning(`Stitch count ${totalStitches} exceeds the soft limit of 250000; consider simplifying the design.`);
  }
  stitchDocument.engine.warnings = [...stitchDocument.engine.warnings, ...warnings];
  return {
    stitchDocument,
    stitches: stitchDocument.stitches,
    colorBlocks: stitchDocument.colorBlocks,
    stats: stitchDocument.statistics,
    warnings,
    meta: { inputDigest, fingerprint, paramsHash },
  };
}

export type { EmbroideryObject, EmbroideryParameters, StitchType };
export type { Rect };
