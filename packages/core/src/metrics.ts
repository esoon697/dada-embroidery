import type { ColorBlock, Stitch } from './stitch.js';

/**
 * Shared machine rhythm constants. StitchMetrics, quality reports, export
 * summaries and the machine simulator all derive time from this single model.
 */
export const MACHINE_RHYTHM = {
  normalStitchesPerSecond: 14,
  jumpSpeedMmPerSecond: 40,
  trimSeconds: 0.4,
  colorChangeSeconds: 3,
  stopSeconds: 2,
  minJumpMs: 10,
  threadWasteFactor: 1.6,
} as const;

export type StitchMetrics = {
  total: number;
  normal: number;
  jump: number;
  jumpCount: number;
  trim: number;
  trimCount: number;
  stopCount: number;
  colorChanges: number;
  colorChangeCount: number;
  colorBlocks: number;
  normalPathMm: number;
  jumpTravelMm: number;
  estimatedThreadMm: number;
  estimatedSeconds: number;
  totalMs: number;
  normalLength: { min: number; max: number; average: number };
};

/** A cost indication using the simulator's timing, never a machine limit. */
export function trimsOutlastSewing(metrics: Pick<StitchMetrics, 'trimCount' | 'normal'>): boolean {
  return metrics.normal > 0 &&
    metrics.trimCount * MACHINE_RHYTHM.trimSeconds > metrics.normal / MACHINE_RHYTHM.normalStitchesPerSecond;
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Duration of one stitch record at 1x using the shared machine rhythm model. */
export function stitchDurationMs(
  stitch: Stitch,
  previous: { x: number; y: number } | undefined,
): number {
  switch (stitch.kind) {
    case 'normal':
      return 1000 / MACHINE_RHYTHM.normalStitchesPerSecond;
    case 'jump': {
      const from = previous ?? { x: 0, y: 0 };
      const distance = Math.hypot(stitch.x - from.x, stitch.y - from.y);
      return Math.max(MACHINE_RHYTHM.minJumpMs, (distance / MACHINE_RHYTHM.jumpSpeedMmPerSecond) * 1000);
    }
    case 'trim':
      return MACHINE_RHYTHM.trimSeconds * 1000;
    case 'color-change':
      return MACHINE_RHYTHM.colorChangeSeconds * 1000;
    case 'stop':
      return MACHINE_RHYTHM.stopSeconds * 1000;
    case 'end':
    default:
      return 0;
  }
}

/** Build per-stitch and cumulative machine durations (the simulator's timing plan). */
export function buildMachineTimings(stitches: readonly Stitch[]): {
  durationsMs: number[];
  cumulativeMs: number[];
  totalMs: number;
} {
  const durationsMs = new Array<number>(stitches.length);
  const cumulativeMs = new Array<number>(stitches.length + 1).fill(0);
  for (let i = 0; i < stitches.length; i += 1) {
    const stitch = stitches[i]!;
    const duration = stitchDurationMs(stitch, i > 0 ? stitches[i - 1]! : undefined);
    durationsMs[i] = duration;
    cumulativeMs[i + 1] = (cumulativeMs[i] ?? 0) + duration;
  }
  return { durationsMs, cumulativeMs, totalMs: cumulativeMs[stitches.length] ?? 0 };
}

/**
 * Unified stitch metrics. normalPathMm only counts movement between normal
 * stitches (never jump/trim travel and never doubled); jumpTravelMm is the
 * travel of jump records; estimatedSeconds is exactly the shared machine
 * rhythm total so quality, export, simplify and simulation agree.
 */
export function computeStitchMetrics(
  stitches: readonly Stitch[],
  colorBlocks: readonly ColorBlock[] = [],
): StitchMetrics {
  let normal = 0;
  let jump = 0;
  let trim = 0;
  let stop = 0;
  let colorChanges = 0;
  let normalPath = 0;
  let jumpTravel = 0;
  let minLength = Number.POSITIVE_INFINITY;
  let maxLength = 0;
  let lengthSum = 0;
  let normalLengthCount = 0;
  for (let i = 0; i < stitches.length; i += 1) {
    const stitch = stitches[i]!;
    const previous = i > 0 ? stitches[i - 1] : undefined;
    if (stitch.kind === 'normal') {
      normal += 1;
      if (previous && previous.kind === 'normal') {
        const length = Math.hypot(stitch.x - previous.x, stitch.y - previous.y);
        if (length > 0) {
          normalPath += length;
          lengthSum += length;
          normalLengthCount += 1;
          minLength = Math.min(minLength, length);
          maxLength = Math.max(maxLength, length);
        }
      }
    } else if (stitch.kind === 'jump') {
      jump += 1;
      const from = previous ?? { x: 0, y: 0 };
      jumpTravel += Math.hypot(stitch.x - from.x, stitch.y - from.y);
    } else if (stitch.kind === 'trim') {
      trim += 1;
    } else if (stitch.kind === 'color-change') {
      colorChanges += 1;
    } else if (stitch.kind === 'stop') {
      stop += 1;
    }
  }
  const timings = buildMachineTimings(stitches);
  const normalPathMm = round(normalPath, 2);
  return {
    total: stitches.length,
    normal,
    jump,
    jumpCount: jump,
    trim,
    trimCount: trim,
    stopCount: stop,
    colorChanges,
    colorChangeCount: colorChanges,
    colorBlocks: colorBlocks.length,
    normalPathMm,
    jumpTravelMm: round(jumpTravel, 2),
    estimatedThreadMm: round(normalPath * MACHINE_RHYTHM.threadWasteFactor, 2),
    estimatedSeconds: round(timings.totalMs / 1000, 3),
    totalMs: timings.totalMs,
    normalLength: {
      min: Number.isFinite(minLength) ? round(minLength, 2) : 0,
      max: round(maxLength, 2),
      average: normalLengthCount > 0 ? round(lengthSum / normalLengthCount, 2) : 0,
    },
  };
}

export const stitchMetrics = computeStitchMetrics;
