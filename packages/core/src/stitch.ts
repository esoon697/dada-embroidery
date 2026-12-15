import type { Rect } from './units.js';
import { roundMm } from './units.js';
import type { Vec2 } from './units.js';

export const STITCH_SCHEMA_VERSION = 1;

export type StitchKind = 'normal' | 'jump' | 'trim' | 'color-change' | 'stop' | 'end';

export const STITCH_KIND_CODE: Record<StitchKind, number> = {
  normal: 0,
  jump: 1,
  trim: 2,
  'color-change': 3,
  stop: 4,
  end: 5,
};

export const CODE_STITCH_KIND: StitchKind[] = ['normal', 'jump', 'trim', 'color-change', 'stop', 'end'];

export type StitchRole = 'underlay' | 'top';

export type Stitch = {
  x: number;
  y: number;
  kind: StitchKind;
  sourceObjectId?: string;
  /** Underlay stitches are tagged so the editor/preview can hide or style them separately. */
  role?: StitchRole;
};

export type ColorBlock = {
  index: number;
  threadColorId: string;
  startStitch: number;
  endStitch: number;
  stitchCount: number;
};

export type StitchStatistics = {
  total: number;
  normal: number;
  jump: number;
  trim: number;
  colorChanges: number;
  stops: number;
  colorBlocks: number;
  normalLength: { min: number; max: number; average: number };
  travelMm: number;
  bounds: Rect;
};

export type StitchDocument = {
  schemaVersion: typeof STITCH_SCHEMA_VERSION;
  units: 'mm';
  stitches: Stitch[];
  colorBlocks: ColorBlock[];
  statistics: StitchStatistics;
  engine: {
    engineId: string;
    engineVersion: string;
    inputFingerprint: string;
    generatedAt: string;
    durationMs: number;
    warnings: string[];
  };
  /** Parameters snapshot used for this generation (for reproducibility/reporting). */
  parameterSnapshot?: Record<string, unknown>;
};

export type SerializedStitchDocument = {
  v: number;
  units: 'mm';
  engine: StitchDocument['engine'];
  blocks: ColorBlock[];
  stitches: Array<[number, number, number, string?, StitchRole?]>;
  parameterSnapshot?: Record<string, unknown>;
};

export function emptyBounds(): Rect {
  return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
}

export function computeStatistics(stitches: readonly Stitch[], colorBlocks: readonly ColorBlock[]): StitchStatistics {
  let normal = 0;
  let jump = 0;
  let trim = 0;
  let colorChanges = 0;
  let stops = 0;
  let minLength = Infinity;
  let maxLength = 0;
  let lengthSum = 0;
  let travel = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let previous: Vec2 | null = null;
  for (const stitch of stitches) {
    if (stitch.x < minX) minX = stitch.x;
    if (stitch.y < minY) minY = stitch.y;
    if (stitch.x > maxX) maxX = stitch.x;
    if (stitch.y > maxY) maxY = stitch.y;
    switch (stitch.kind) {
      case 'normal': {
        normal += 1;
        if (previous) {
          const length = Math.hypot(stitch.x - previous.x, stitch.y - previous.y);
          if (length > 0) {
            minLength = Math.min(minLength, length);
            maxLength = Math.max(maxLength, length);
            lengthSum += length;
            travel += length;
          }
        }
        break;
      }
      case 'jump':
        jump += 1;
        break;
      case 'trim':
        trim += 1;
        break;
      case 'color-change':
        colorChanges += 1;
        break;
      case 'stop':
        stops += 1;
        break;
      case 'end':
        break;
    }
    previous = { x: stitch.x, y: stitch.y };
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 0;
    maxY = 0;
  }
  return {
    total: stitches.length,
    normal,
    jump,
    trim,
    colorChanges,
    stops,
    colorBlocks: colorBlocks.length,
    normalLength: {
      min: normal > 0 && Number.isFinite(minLength) ? roundMm(minLength) : 0,
      max: roundMm(maxLength),
      average: normal > 0 ? roundMm(lengthSum / normal) : 0,
    },
    travelMm: roundMm(travel),
    bounds: { minX: roundMm(minX), minY: roundMm(minY), maxX: roundMm(maxX), maxY: roundMm(maxY) },
  };
}

export type StitchBuilderOptions = {
  engineId: string;
  engineVersion: string;
  inputFingerprint: string;
  parameterSnapshot?: Record<string, unknown>;
  /** Emit an initial jump to the first stitch position. Default true. */
  startWithJump?: boolean;
};

/**
 * Deterministic stitch accumulator. All coordinates are millimetres and are
 * rounded to 0.01 mm so that output is reproducible before machine conversion.
 */
export class StitchBuilder {
  private readonly stitches: Stitch[] = [];
  private readonly colorBlocks: ColorBlock[] = [];
  private currentThread: string | null = null;
  private currentSource: string | undefined;
  private currentRole: StitchRole | undefined;
  private point: Vec2 = { x: 0, y: 0 };
  private started = false;
  private blockStart = 0;
  private blockCount = 0;
  private readonly warnings: string[] = [];
  private readonly options: StitchBuilderOptions;

  constructor(options: StitchBuilderOptions) {
    this.options = options;
  }

  setSourceObject(id: string | undefined): void {
    this.currentSource = id;
  }

  setRole(role: StitchRole | undefined): void {
    this.currentRole = role;
  }

  setThread(threadColorId: string): void {
    if (this.currentThread === threadColorId) return;
    if (this.currentThread !== null) {
      this.push(this.point.x, this.point.y, 'color-change');
      this.closeBlock();
    }
    this.currentThread = threadColorId;
    this.blockStart = this.stitches.length;
    this.blockCount = 0;
  }

  private closeBlock(): void {
    if (this.currentThread === null) return;
    if (this.blockCount === 0) return;
    this.colorBlocks.push({
      index: this.colorBlocks.length,
      threadColorId: this.currentThread,
      startStitch: this.blockStart,
      endStitch: this.stitches.length - 1,
      stitchCount: this.blockCount,
    });
  }

  private push(x: number, y: number, kind: StitchKind): void {
    const rx = roundMm(x, 2);
    const ry = roundMm(y, 2);
    const stitch: Stitch = { x: rx, y: ry, kind, sourceObjectId: this.currentSource };
    if (this.currentRole) stitch.role = this.currentRole;
    this.stitches.push(stitch);
    if (kind === 'normal') this.blockCount += 1;
  }

  jumpTo(x: number, y: number): void {
    const rx = roundMm(x, 2);
    const ry = roundMm(y, 2);
    const dist = Math.hypot(rx - this.point.x, ry - this.point.y);
    if (dist < 0.01) return;
    this.push(rx, ry, 'jump');
    this.point = { x: rx, y: ry };
    this.started = true;
  }

  stitchTo(x: number, y: number): void {
    const rx = roundMm(x, 2);
    const ry = roundMm(y, 2);
    const dist = Math.hypot(rx - this.point.x, ry - this.point.y);
    if (dist < 0.01) return;
    this.push(rx, ry, 'normal');
    this.point = { x: rx, y: ry };
    this.started = true;
  }

  moveTo(x: number, y: number): void {
    if (!this.started) {
      this.jumpTo(x, y);
      return;
    }
    this.jumpTo(x, y);
  }

  trim(): void {
    this.push(this.point.x, this.point.y, 'trim');
    this.closeBlock();
    this.blockStart = this.stitches.length;
    this.blockCount = 0;
  }

  stop(): void {
    this.push(this.point.x, this.point.y, 'stop');
  }

  end(): void {
    this.push(this.point.x, this.point.y, 'end');
    this.closeBlock();
  }

  get currentPoint(): Vec2 {
    return { ...this.point };
  }

  get isStarted(): boolean {
    return this.started;
  }

  addWarning(message: string): void {
    this.warnings.push(message);
  }

  finish(durationMs: number): StitchDocument {
    if (!this.started) this.push(0, 0, 'end');
    const stitches = this.stitches;
    const stats = computeStatistics(stitches, this.colorBlocks);
    return {
      schemaVersion: STITCH_SCHEMA_VERSION,
      units: 'mm',
      stitches,
      colorBlocks: this.colorBlocks,
      statistics: stats,
      engine: {
        engineId: this.options.engineId,
        engineVersion: this.options.engineVersion,
        inputFingerprint: this.options.inputFingerprint,
        generatedAt: new Date().toISOString(),
        durationMs,
        warnings: this.warnings,
      },
      parameterSnapshot: this.options.parameterSnapshot,
    };
  }
}

export function serializeStitches(document: StitchDocument): SerializedStitchDocument {
  return {
    v: STITCH_SCHEMA_VERSION,
    units: 'mm',
    engine: document.engine,
    blocks: document.colorBlocks,
    stitches: document.stitches.map((stitch) => {
      const tuple: [number, number, number, string?, StitchRole?] = [stitch.x, stitch.y, STITCH_KIND_CODE[stitch.kind]];
      if (stitch.sourceObjectId || stitch.role) tuple.push(stitch.sourceObjectId ?? '');
      if (stitch.role) tuple.push(stitch.role);
      return tuple;
    }),
    parameterSnapshot: document.parameterSnapshot,
  };
}

export function deserializeStitches(serialized: SerializedStitchDocument): StitchDocument {
  if (serialized.v !== STITCH_SCHEMA_VERSION) {
    throw new Error(`Unsupported stitch schema version: ${String(serialized.v)}`);
  }
  const stitches: Stitch[] = serialized.stitches.map(([x, y, code, sourceObjectId, role]) => {
    const kind = CODE_STITCH_KIND[code];
    if (!kind) throw new Error(`Unknown stitch kind code: ${String(code)}`);
    const stitch: Stitch = { x, y, kind };
    if (sourceObjectId) stitch.sourceObjectId = sourceObjectId;
    if (role === 'underlay' || role === 'top') stitch.role = role;
    return stitch;
  });
  return {
    schemaVersion: STITCH_SCHEMA_VERSION,
    units: 'mm',
    stitches,
    colorBlocks: serialized.blocks,
    statistics: computeStatistics(stitches, serialized.blocks),
    engine: serialized.engine,
    parameterSnapshot: serialized.parameterSnapshot,
  };
}

export function findStitchIndexAt(document: StitchDocument, point: Vec2, maxDistanceMm: number): number {
  let best = -1;
  let bestDistance = maxDistanceMm;
  document.stitches.forEach((stitch, index) => {
    const distance = Math.hypot(stitch.x - point.x, stitch.y - point.y);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  });
  return best;
}

export function colorBlockForIndex(document: StitchDocument, index: number): ColorBlock | null {
  for (const block of document.colorBlocks) {
    if (index >= block.startStitch && index <= block.endStitch) return block;
  }
  return null;
}

export function stitchCountBySource(document: StitchDocument): Map<string, number> {
  const map = new Map<string, number>();
  for (const stitch of document.stitches) {
    if (!stitch.sourceObjectId || stitch.kind !== 'normal') continue;
    map.set(stitch.sourceObjectId, (map.get(stitch.sourceObjectId) ?? 0) + 1);
  }
  return map;
}
