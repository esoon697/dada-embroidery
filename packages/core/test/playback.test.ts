import { describe, expect, it } from 'vitest';
import {
  PLAYBACK_BASE_DURATION_MS,
  advancePlaybackCursor,
  buildPlaybackIndex,
  findColorBlockAt,
  findNextColorBlock,
  findObjectSpanAt,
  lastEventAtOrBefore,
  normalCountInRange,
  visualElapsedMs,
  type ColorBlock,
  type Stitch,
} from '../src/index.js';

const stitches: Stitch[] = [
  { x: 0, y: 0, kind: 'normal', sourceObjectId: 'obj_a', role: 'top' },
  { x: 5, y: 0, kind: 'normal', sourceObjectId: 'obj_a', role: 'top' },
  { x: 10, y: 0, kind: 'normal', sourceObjectId: 'obj_a', role: 'top' },
  { x: 12, y: 2, kind: 'jump', sourceObjectId: 'obj_a', role: 'top' },
  { x: 14, y: 4, kind: 'jump', sourceObjectId: 'obj_a', role: 'top' },
  { x: 14, y: 4, kind: 'trim', sourceObjectId: 'obj_a', role: 'top' },
  { x: 14, y: 4, kind: 'color-change', sourceObjectId: 'obj_b', role: 'top' },
  { x: 20, y: 10, kind: 'normal', sourceObjectId: 'obj_b', role: 'underlay' },
  { x: 25, y: 10, kind: 'normal', sourceObjectId: 'obj_b', role: 'top' },
  { x: 30, y: 10, kind: 'normal', sourceObjectId: 'obj_b', role: 'top' },
  { x: 30, y: 10, kind: 'stop', sourceObjectId: 'obj_b', role: 'top' },
  { x: 30, y: 10, kind: 'end', sourceObjectId: 'obj_b', role: 'top' },
];

const blocks: ColorBlock[] = [
  { index: 0, threadColorId: 'thread_red', startStitch: 0, endStitch: 5, stitchCount: 3 },
  { index: 1, threadColorId: 'thread_blue', startStitch: 6, endStitch: 11, stitchCount: 3 },
];

describe('playback index', () => {
  it('builds object spans and machine events from real stitches only', () => {
    const index = buildPlaybackIndex(stitches, blocks);
    expect(index.total).toBe(12);
    expect(index.objectSpans).toEqual([
      { objectId: 'obj_a', startStitch: 0, endStitch: 5, stitchCount: 6, normalCount: 3 },
      { objectId: 'obj_b', startStitch: 6, endStitch: 11, stitchCount: 6, normalCount: 3 },
    ]);
    const types = index.events.map((event) => event.type);
    expect(types).toContain('objectStart');
    expect(types).toContain('objectEnd');
    expect(types).toContain('jump');
    expect(types).toContain('trim');
    expect(types).toContain('colorChange');
    expect(types).toContain('stop');
    const jump = index.events.find((event) => event.type === 'jump')!;
    expect(jump.count).toBe(2);
    expect(jump.index).toBe(3);
  });

  it('maps stitch indices to colour blocks, next blocks and object spans', () => {
    const index = buildPlaybackIndex(stitches, blocks);
    expect(findColorBlockAt(2, blocks)?.threadColorId).toBe('thread_red');
    expect(findColorBlockAt(8, blocks)?.threadColorId).toBe('thread_blue');
    expect(findColorBlockAt(0, blocks)?.index).toBe(0);
    expect(findNextColorBlock(2, blocks)?.threadColorId).toBe('thread_blue');
    expect(findNextColorBlock(9, blocks)).toBeNull();
    expect(findObjectSpanAt(2, index.objectSpans)?.objectId).toBe('obj_a');
    expect(findObjectSpanAt(8, index.objectSpans)?.objectId).toBe('obj_b');
    expect(normalCountInRange(index.normalPrefix, 6, 12)).toBe(3);
    expect(lastEventAtOrBefore(7, index.events)?.type).toBe('colorChange');
  });

  it('derives a stitch-index clock from elapsed wall time and speed without skipping', () => {
    const clock = { baseDurationMs: PLAYBACK_BASE_DURATION_MS, speed: 1, totalStitches: 100 };
    // Half the base duration at 1x → half the stitches at 1x.
    expect(advancePlaybackCursor(0, PLAYBACK_BASE_DURATION_MS / 2, clock, 100)).toBeCloseTo(50, 6);
    // 2x speed reaches the same cursor in half the wall time.
    expect(advancePlaybackCursor(0, PLAYBACK_BASE_DURATION_MS / 4, { ...clock, speed: 2 }, 100)).toBeCloseTo(50, 6);
    // Cursor is clamped to the requested end (range playback).
    expect(advancePlaybackCursor(40, 10000, clock, 55)).toBe(55);
    expect(visualElapsedMs(50, clock)).toBeCloseTo(PLAYBACK_BASE_DURATION_MS / 2, 6);
    expect(visualElapsedMs(50, { ...clock, speed: 2 })).toBeCloseTo(PLAYBACK_BASE_DURATION_MS / 4, 6);
  });
});
