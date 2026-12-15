import type { ColorBlock, Stitch } from './stitch.js';

export type PlaybackObjectSpan = {
  objectId: string;
  startStitch: number;
  endStitch: number;
  stitchCount: number;
  normalCount: number;
};

export type PlaybackEventType =
  | 'jump'
  | 'trim'
  | 'stop'
  | 'colorChange'
  | 'objectStart'
  | 'objectEnd';

export type PlaybackEvent = {
  index: number;
  type: PlaybackEventType;
  label: string;
  objectId?: string;
  threadColorId?: string;
  count?: number;
};

export type PlaybackIndex = {
  total: number;
  stitches: readonly Stitch[];
  colorBlocks: readonly ColorBlock[];
  objectSpans: PlaybackObjectSpan[];
  events: PlaybackEvent[];
  /** normalPrefix[i] = number of normal stitches in stitches[0..i-1]. */
  normalPrefix: number[];
};

/**
 * Build immutable playback indexes from the real stitch plan. All positions are
 * stitch indices (the authoritative playback unit); no synthetic events are
 * fabricated: object start/end come from sourceObjectId transitions and machine
 * events come directly from stitch kinds.
 */
export function buildPlaybackIndex(stitches: readonly Stitch[], colorBlocks: readonly ColorBlock[]): PlaybackIndex {
  const total = stitches.length;
  const normalPrefix = new Array<number>(total + 1).fill(0);
  for (let i = 0; i < total; i += 1) {
    normalPrefix[i + 1] = normalPrefix[i]! + (stitches[i]!.kind === 'normal' ? 1 : 0);
  }

  const objectSpans: PlaybackObjectSpan[] = [];
  const events: PlaybackEvent[] = [];
  let runStart = 0;
  while (runStart < total) {
    const objectId = stitches[runStart]!.sourceObjectId;
    if (!objectId) {
      runStart += 1;
      continue;
    }
    let runEnd = runStart;
    while (runEnd + 1 < total && stitches[runEnd + 1]!.sourceObjectId === objectId) runEnd += 1;
    const span: PlaybackObjectSpan = {
      objectId,
      startStitch: runStart,
      endStitch: runEnd,
      stitchCount: runEnd - runStart + 1,
      normalCount: normalPrefix[runEnd + 1]! - normalPrefix[runStart]!,
    };
    objectSpans.push(span);
    events.push({ index: span.startStitch, type: 'objectStart', label: '对象开始', objectId });
    events.push({ index: span.endStitch, type: 'objectEnd', label: '对象结束', objectId });
    runStart = runEnd + 1;
  }

  let i = 0;
  while (i < total) {
    const stitch = stitches[i]!;
    if (stitch.kind === 'jump') {
      let count = 1;
      while (i + count < total && stitches[i + count]!.kind === 'jump') count += 1;
      events.push({
        index: i,
        type: 'jump',
        label: count > 1 ? `跳针 ×${count}` : '跳针',
        objectId: stitch.sourceObjectId,
        count,
      });
      i += count;
      continue;
    }
    if (stitch.kind === 'trim') {
      events.push({ index: i, type: 'trim', label: '剪线', objectId: stitch.sourceObjectId });
    } else if (stitch.kind === 'stop') {
      events.push({ index: i, type: 'stop', label: '停机', objectId: stitch.sourceObjectId });
    } else if (stitch.kind === 'color-change') {
      events.push({ index: i, type: 'colorChange', label: '换色', objectId: stitch.sourceObjectId });
    }
    i += 1;
  }

  const priority: Record<PlaybackEventType, number> = {
    objectStart: 0,
    jump: 1,
    trim: 2,
    colorChange: 3,
    stop: 4,
    objectEnd: 5,
  };
  events.sort((a, b) => a.index - b.index || priority[a.type] - priority[b.type]);
  return { total, stitches, colorBlocks, objectSpans, events, normalPrefix };
}

/** Find the colour block covering a stitch index; falls back to the nearest previous/first block. */
export function findColorBlockAt(index: number, blocks: readonly ColorBlock[]): ColorBlock | null {
  if (blocks.length === 0) return null;
  const clamped = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, index));
  let previous: ColorBlock | null = null;
  for (const block of blocks) {
    if (clamped >= block.startStitch && clamped <= block.endStitch) return block;
    if (clamped > block.endStitch) previous = block;
    if (clamped < block.startStitch) break;
  }
  return previous ?? blocks[0] ?? null;
}

export function findNextColorBlock(index: number, blocks: readonly ColorBlock[]): ColorBlock | null {
  if (blocks.length === 0) return null;
  for (const block of blocks) {
    if (block.startStitch > index) return block;
  }
  return null;
}

export function findObjectSpanAt(index: number, spans: readonly PlaybackObjectSpan[]): PlaybackObjectSpan | null {
  if (spans.length === 0) return null;
  let previous: PlaybackObjectSpan | null = null;
  for (const span of spans) {
    if (index >= span.startStitch && index <= span.endStitch) return span;
    if (index > span.endStitch) previous = span;
    if (index < span.startStitch) break;
  }
  return previous ?? spans[0] ?? null;
}

/** Last event at or before a stitch index, useful for the player's event readout. */
export function lastEventAtOrBefore(index: number, events: readonly PlaybackEvent[]): PlaybackEvent | null {
  let result: PlaybackEvent | null = null;
  for (const event of events) {
    if (event.index > index) break;
    result = event;
  }
  return result;
}

export function normalCountInRange(prefix: readonly number[], startInclusive: number, endExclusive: number): number {
  const start = Math.max(0, Math.min(prefix.length - 1, startInclusive));
  const end = Math.max(start, Math.min(prefix.length - 1, endExclusive));
  return (prefix[end] ?? 0) - (prefix[start] ?? 0);
}

export type PlaybackStatus = 'idle' | 'playing' | 'paused' | 'stopped' | 'completed';

export type PlaybackClock = {
  /** Base visual duration of the complete design at 1x, in milliseconds. */
  baseDurationMs: number;
  speed: number;
  totalStitches: number;
};

export const PLAYBACK_BASE_DURATION_MS = 8000;

/**
 * Convert a visual playback clock into a stitch index delta. Speed scales the
 * clock; every stitch up to the resulting index is still rendered, so speed
 * never skips stitches or randomly samples them.
 */
export function advancePlaybackCursor(
  cursor: number,
  deltaMs: number,
  clock: PlaybackClock,
  endIndex: number,
): number {
  if (clock.totalStitches <= 0) return 0;
  const speed = Math.max(0.05, Math.min(32, clock.speed));
  const stitchesPerMs = (clock.totalStitches / Math.max(1, clock.baseDurationMs)) * speed;
  return Math.min(endIndex, cursor + Math.max(0, deltaMs) * stitchesPerMs);
}

export function visualElapsedMs(cursor: number, clock: PlaybackClock): number {
  if (clock.totalStitches <= 0) return 0;
  const speed = Math.max(0.05, Math.min(32, clock.speed));
  return (Math.max(0, cursor) / clock.totalStitches) * (clock.baseDurationMs / speed);
}
