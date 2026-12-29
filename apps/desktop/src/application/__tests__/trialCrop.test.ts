import { decodeDst, encodeDst, verifyDstRoundTrip, type ColorBlock, type Stitch } from '@aemb/core';
import { describe, expect, it } from 'vitest';
import { cropTrial } from '../TrialCrop';

const rect = { x: 10, y: -4, width: 10, height: 8 };
const normal = (x: number, y = 0): Stitch => ({ x, y, kind: 'normal' });
const event = (kind: Exclude<Stitch['kind'], 'normal'>, x = 12, y = 0): Stitch => ({ kind, x, y });
function blocks(rows: Stitch[], ...starts: [number, string][]): ColorBlock[] {
  if (!starts.length) starts.push([0, 'blue']);
  return starts.map(([startStitch, threadColorId], index) => {
    const endStitch = (starts[index + 1]?.[0] ?? rows.length) - 1;
    const stitchCount = rows.slice(startStitch, endStitch + 1).filter(row => row.kind === 'normal').length;
    return { index, threadColorId, startStitch, endStitch, stitchCount };
  });
}

describe('local trial crop', () => {
  it('uses frame coordinates, including edges, preserving edited IDs, underlay, precision and repeated landings', () => {
    const point: Stitch = { ...normal(11.2345, -1.875), role: 'underlay', sourceObjectId: 'petal', id: 'moved' };
    const rows = [normal(10, -4), point, { ...point, id: 'inserted', role: 'top' as const }, normal(20, 4), event('end', 30)];
    const source = structuredClone(rows);
    const result = cropTrial(rows, blocks(rows), rect);
    expect(result).toMatchObject({ normal: 4, isolated: 0, cuts: 0, omittedChanges: 0 });
    expect(result.stitches[0]).toEqual(event('jump', 0, 0));
    expect(result.stitches[1]).toEqual(normal(0, 0));
    expect(result.stitches[2]).toEqual({ ...point, x: point.x - 10, y: 2.125 });
    expect(result.stitches[3]).toEqual({ ...result.stitches[2], role: 'top', id: 'inserted' });
    expect(result.stitches.slice(-2)).toEqual([normal(10, 8), event('end', 10, 8)]);
    expect(rows).toEqual(source);
    expect(result.colorBlocks).toEqual(blocks(result.stitches));
  });

  it('preserves placement within a larger selection rather than recentering on the occupied extent', () => {
    const rows = [normal(12), normal(13)];
    const result = cropTrial(rows, blocks(rows), { x: 0, y: -5, width: 100, height: 100 });
    expect(result.stitches).toEqual([event('jump', 12, 5), normal(12, 5), normal(13, 5), event('end', 13, 5)]);
  });

  it('trims once on each reentry, even when returning to the same point or after an outside jump', () => {
    const rows = [normal(9), normal(11), normal(9), normal(8), event('trim', 8), normal(11), normal(12),
      event('jump', 30), normal(19), normal(30), event('end', 30)];
    const result = cropTrial(rows, blocks(rows), rect);
    expect(result).toMatchObject({ normal: 4, cuts: 2, isolated: 2 });
    expect(result.stitches).toEqual([
      event('jump', 1, 4), normal(1, 4), event('trim', 1, 4), event('jump', 1, 4),
      normal(1, 4), normal(2, 4), event('trim', 2, 4), event('jump', 9, 4), normal(9, 4), event('end', 9, 4),
    ]);
  });

  it('retains existing in-frame jumps and trims without double counting them as crop cuts', () => {
    const rows = [event('jump', 11), normal(11), event('trim', 90), event('jump', 13), normal(14), normal(15),
      event('trim', 15), event('end', 15), event('end', 15)];
    const result = cropTrial(rows, blocks(rows), rect);
    expect(result).toMatchObject({ normal: 3, cuts: 0, isolated: 1 });
    expect(result.stitches).toEqual([
      event('jump', 1, 4), normal(1, 4), event('trim', 1, 4), event('jump', 3, 4), event('jump', 4, 4),
      normal(4, 4), normal(5, 4), event('trim', 5, 4), event('end', 5, 4),
    ]);
  });

  it('removes empty color runs and compresses multiple changes between remaining colors to one', () => {
    const rows = [normal(7), event('color-change'), normal(11), normal(12), event('color-change'),
      normal(26), event('color-change'), normal(14), normal(15), event('color-change'), normal(40), event('stop', 40)];
    const colors = blocks(rows, [0, 'omitted'], [2, 'blue'], [5, 'omitted2'], [7, 'red'], [10, 'omitted3']);
    const result = cropTrial(rows, colors, rect);
    expect(result).toMatchObject({ normal: 4, cuts: 1, isolated: 0, omittedChanges: 3 });
    expect(result.stitches.map(s => s.kind)).toEqual([
      'jump', 'normal', 'normal', 'trim', 'color-change', 'jump', 'normal', 'normal', 'stop', 'end',
    ]);
    expect(result.colorBlocks).toEqual(blocks(result.stitches, [0, 'blue'], [5, 'red']));
  });

  it('keeps explicit pauses, including repeated pauses and a terminal pause, in order across DST encoding', () => {
    const rows = [event('stop'), normal(10), normal(11.11), event('stop', 200), event('stop'),
      normal(13.13), normal(14), event('color-change'), normal(15), event('stop'), event('end')];
    // Machine color segments can begin at a stop and generated segments can end in a color change.
    const result = cropTrial(rows, blocks(rows, [0, 'a'], [3, 'b'], [8, 'c']), rect);
    expect(result).toMatchObject({ normal: 5, cuts: 0, isolated: 1, omittedChanges: 0 });
    expect(result.colorBlocks.map(b => [b.threadColorId, b.stitchCount])).toEqual([['a', 2], ['b', 2], ['c', 1]]);
    const bytes = encodeDst(result.stitches);
    expect(verifyDstRoundTrip(bytes, result.stitches).ok).toBe(true);
    const decoded = decodeDst(bytes).stitches;
    expect(decoded.map(s => s.kind)).toEqual([
      'stop', 'jump', 'normal', 'normal', 'stop', 'stop', 'jump', 'normal', 'normal',
      'color-change', 'jump', 'normal', 'stop', 'end',
    ]);
    expect(decoded.filter(s => s.kind === 'normal').map(s => [s.x, s.y])).toEqual([
      [0, 4], [1.1, 4], [3.1, 4], [4, 4], [5, 4],
    ]);
  });

  it('keeps pause commands within a clipped excursion and correctly counts isolated same-color segments', () => {
    const rows = [normal(12), normal(22), event('stop', 22), normal(12), event('stop'), normal(13), event('end')];
    const result = cropTrial(rows, blocks(rows), rect);
    expect(result).toMatchObject({ isolated: 3, cuts: 1, normal: 3 });
    expect(result.stitches.map(s => s.kind)).toEqual([
      'jump', 'normal', 'trim', 'stop', 'jump', 'normal', 'stop', 'jump', 'normal', 'end',
    ]);
    expect(result.stitches.every(s => s.x >= 0 && s.x <= rect.width && s.y >= 0 && s.y <= rect.height)).toBe(true);
  });

  it('produces no artificial stitches or events if there are no selected landings', () => {
    const rows = [normal(5), event('color-change'), normal(30), event('stop')];
    expect(cropTrial(rows, blocks(rows), rect)).toEqual({
      stitches: [], colorBlocks: [], normal: 0, cuts: 0, isolated: 0, omittedChanges: 1,
    });
    expect(cropTrial([], [], rect).stitches).toEqual([]);
  });

  it('rejects malformed, overlapping, missing, and unsignaled color blocks', () => {
    const rows = [normal(11), normal(12)];
    const [a, b] = blocks(rows, [0, 'a'], [1, 'b']);
    expect(() => cropTrial(rows, [a, b], rect)).toThrow(/缺少换色或停机/);
    expect(() => cropTrial(rows, [b, a], rect)).toThrow(/色块/);
    expect(() => cropTrial(rows, [a], rect)).toThrow(/缺少对应色块/);
    expect(() => cropTrial(rows, [a, { ...b, startStitch: 0 }], rect)).toThrow(/范围/);
    expect(() => cropTrial(rows, [{ ...a, endStitch: 2 }], rect)).toThrow(/范围/);
    expect(() => cropTrial(rows, [{ ...a, stitchCount: 0 }], rect)).toThrow(/普通针数/);
    expect(() => cropTrial(rows, [{ ...a, threadColorId: ' ' }], rect)).toThrow(/线色/);
  });

  it('rejects invalid coordinates even outside the crop, invalid rectangles and premature ends', () => {
    for (const point of [normal(NaN), normal(-Infinity), event('trim', 100001)]) {
      expect(() => cropTrial([point], blocks([point]), rect)).toThrow(/坐标/);
    }
    for (const invalid of [{ x: NaN }, { width: Infinity }, { height: 0 }, { width: -1 }]) {
      expect(() => cropTrial([], [], { ...rect, ...invalid })).toThrow(/试绣框/);
    }
    const rows = [normal(11), event('end'), normal(12)];
    expect(() => cropTrial(rows, blocks(rows), rect)).toThrow(/结束指令/);
  });
});
