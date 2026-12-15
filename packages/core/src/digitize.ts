import type { Rect, Vec2 } from './units.js';
import { clamp } from './units.js';
import type { DesignDocument, PathObject } from './design.js';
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
import { getThread } from './embroidery.js';
import type { ColorBlock, Stitch, StitchDocument, StitchStatistics } from './stitch.js';
import { StitchBuilder } from './stitch.js';
import { fnv1a64 } from './ids.js';

export const BUILTIN_ENGINE_ID = 'builtin-digitizer';
export const BUILTIN_ENGINE_VERSION = '0.1.0';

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

function runningPass(builder: StitchBuilder, rings: RingSet, stitchLengthMm: number, close: boolean): void {
  for (const ring of rings) {
    if (ring.length < 2) continue;
    const points = resamplePolyline(close ? [...ring, ring[0]!] : ring, stitchLengthMm);
    if (points.length === 0) continue;
    const first = points[0]!;
    builder.jumpTo(first.x, first.y);
    for (let i = 1; i < points.length; i += 1) {
      const point = points[i]!;
      builder.stitchTo(point.x, point.y);
    }
  }
}

function edgeUnderlay(builder: StitchBuilder, outerRing: ReadonlyArray<Vec2>, insetMm = 0.8): void {
  if (outerRing.length < 3) return;
  const ring = insetRing(outerRing, insetMm);
  runningPass(builder, [ring], 2.2, true);
}

function centerUnderlay(
  builder: StitchBuilder,
  rings: RingSet,
  angleDeg: number,
  stitchLengthMm: number,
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
  const points = resamplePolyline([start, end], stitchLengthMm);
  if (points.length < 2) return;
  builder.jumpTo(points[0]!.x, points[0]!.y);
  for (let i = 1; i < points.length; i += 1) builder.stitchTo(points[i]!.x, points[i]!.y);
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
  const stitchLength = clamp(density * 8, 2, 4);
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
    const ordered = row % 2 === 0 ? spans : [...spans].reverse();
    for (const span of ordered) {
      const [rawStart, rawEnd] = span;
      const startLocal = { x: rawStart, y };
      const endLocal = { x: rawEnd, y };
      const direction = row % 2 === 0 ? 1 : -1;
      const points: Vec2[] = [];
      const spanLength = rawEnd - rawStart;
      if (spanLength < 1e-6) continue;
      const count = Math.max(1, Math.ceil(spanLength / stitchLength));
      for (let i = 0; i <= count; i += 1) {
        const t = i / count;
        const x = rawStart + spanLength * t;
        points.push(unrotate({ x, y }, angle, center));
      }
      if (direction === -1) points.reverse();
      const first = points[0]!;
      if (firstRow) {
        builder.jumpTo(first.x, first.y);
        firstRow = false;
      } else if (previousEnd) {
        const gap = distance(previousEnd, first);
        if (gap <= Math.max(1.5, density * 3)) {
          builder.stitchTo(first.x, first.y);
        } else if (gap <= 6) {
          builder.trim();
          builder.jumpTo(first.x, first.y);
        } else {
          builder.trim();
          builder.jumpTo(first.x, first.y);
        }
      }
      for (let i = 1; i < points.length; i += 1) {
        const point = points[i]!;
        builder.stitchTo(point.x, point.y);
      }
      previousEnd = points[points.length - 1]!;
    }
  }
}

/**
 * Satin: stations across the principal axis, zig-zagging between the two
 * boundary crossings of each cross-section. Designed for columns and tapered
 * shapes; very wide shapes produce a warning upstream.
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
  const length = bounds.maxX - bounds.minX;
  if (length <= 0) return;
  const leanRad = ((parameters.satinLeanDeg ?? 0) * Math.PI) / 180;
  const tanLean = Math.tan(leanRad);
  const stationCount = Math.max(2, Math.ceil(length / spacing));
  const stations: Array<{ x: number; y0: number; y1: number }> = [];
  for (let i = 0; i <= stationCount; i += 1) {
    const x = bounds.minX + (length * i) / stationCount;
    const spans = verticalSpans(rotated, x);
    if (spans.length === 0) continue;
    let widest = spans[0]!;
    for (const span of spans) {
      if (span[1] - span[0] > widest[1] - widest[0]) widest = span;
    }
    let y0 = widest[0];
    let y1 = widest[1];
    if (Math.abs(tanLean) > 1e-6) {
      const width = widest[1] - widest[0];
      const shift = (width / 2) * tanLean;
      const topSpans = verticalSpans(rotated, x - shift);
      const bottomSpans = verticalSpans(rotated, x + shift);
      const top = topSpans[0];
      const bottom = bottomSpans[bottomSpans.length - 1];
      if (top && bottom) {
        y0 = top[0];
        y1 = bottom[1];
      }
    }
    stations.push({ x, y0, y1 });
  }
  if (stations.length < 2) return;
  let maxWidth = 0;
  for (const station of stations) maxWidth = Math.max(maxWidth, station.y1 - station.y0);
  if (maxWidth > 12) {
    addWarnings(
      `Satin column width ${maxWidth.toFixed(1)} mm exceeds 12 mm; consider tatami fill for a more stable result.`,
    );
  }
  const first = stations[0]!;
  const firstPoint = unrotate({ x: first.x, y: first.y0 }, angle, center);
  builder.jumpTo(firstPoint.x, firstPoint.y);
  let top = true;
  for (const station of stations) {
    const local = { x: station.x, y: top ? station.y0 : station.y1 };
    const point = unrotate(local, angle, center);
    builder.stitchTo(point.x, point.y);
    top = !top;
  }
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
      builder.stitchTo(point.x, point.y);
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
  if (stitchType !== 'running' && parameters.underlay !== 'none') {
    builder.setRole('underlay');
    if (parameters.underlay === 'edge') {
      edgeUnderlay(builder, rings[0]!, Math.min(0.8, parameters.densityMm * 2));
    }
    if (parameters.underlay === 'center') {
      centerUnderlay(builder, rings, parameters.angleDeg, parameters.runningStitchLengthMm);
    }
    if (parameters.underlay === 'zigzag') {
      zigzagUnderlay(builder, rings, parameters.angleDeg, Math.min(1, parameters.densityMm * 2));
    }
    if (stitchType === 'satin' && parameters.underlay === 'edge') {
      // Satin columns typically need a center underlay; add one in addition to the edge run.
      centerUnderlay(builder, rings, parameters.angleDeg, parameters.runningStitchLengthMm);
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
  if (object.rings.length === 0 || object.rings[0]!.length < 3) {
    addWarning(`Object "${object.name}" has no usable outline and was skipped.`);
    return;
  }
  const rings = compensationRings(object.rings, embroidery.parameters.pullCompensationMm);
  builder.setSourceObject(object.id);
  withUnderlay(builder, rings, embroidery.parameters, embroidery.stitchType, addWarning);
  switch (embroidery.stitchType) {
    case 'satin':
      satinRings(builder, rings, embroidery.parameters, addWarning);
      break;
    case 'running':
      runningPass(builder, rings, embroidery.parameters.runningStitchLengthMm, true);
      break;
    case 'fill':
    case 'tatami':
    default:
      fillRings(builder, rings, embroidery.parameters);
      break;
  }
}

export type DigitizeOptions = {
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
    .sort((a, b) => a.sequence - b.sequence);

  const fingerprintSource = {
    objects: embroideryObjects.map((object) => ({
      designObjectId: object.designObjectId,
      stitchType: object.stitchType,
      threadColorId: object.threadColorId,
      parameters: object.parameters,
      rings: designById.get(object.designObjectId)?.rings ?? [],
    })),
    fabric: request.embroidery.fabric.id,
  };
  const inputDigest = fnv1a64(
    JSON.stringify({
      canvas: request.design.canvas,
      objects: request.design.objects.map((object) =>
        object.type === 'path' ? { id: object.id, rings: object.rings } : { id: object.id, assetId: object.assetId },
      ),
    }),
  );
  const fingerprint = request.options?.sourceFingerprint ?? fnv1a64(JSON.stringify(fingerprintSource));
  const paramsHash = fnv1a64(
    JSON.stringify(
      embroideryObjects.map((object) => ({ id: object.id, stitchType: object.stitchType, parameters: object.parameters })),
    ),
  );

  const builder = new StitchBuilder({
    engineId: options.engineId ?? BUILTIN_ENGINE_ID,
    engineVersion: options.engineVersion ?? BUILTIN_ENGINE_VERSION,
    inputFingerprint: fingerprint,
    parameterSnapshot: {
      fabric: request.embroidery.fabric.id,
      objects: embroideryObjects.map((object) => ({
        embroideryObjectId: object.id,
        designObjectId: object.designObjectId,
        stitchType: object.stitchType,
        threadColorId: object.threadColorId,
        parameters: { ...object.parameters },
      })),
    },
  });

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
    generateObject(builder, path, embroideryObject, addWarning);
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
        engineId: options.engineId ?? BUILTIN_ENGINE_ID,
        engineVersion: options.engineVersion ?? BUILTIN_ENGINE_VERSION,
        generatedAt: new Date().toISOString(),
        parameterSnapshot: { ...embroideryObject.parameters },
        warnings: [],
      };
    } else {
      embroideryObject.provenance.generatedAt = new Date().toISOString();
      embroideryObject.provenance.parameterSnapshot = { ...embroideryObject.parameters };
    }
  }

  throwIfAborted(options.signal);
  builder.end();
  const stitchDocument = builder.finish(Date.now() - started);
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
