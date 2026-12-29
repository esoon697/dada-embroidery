import { describe, expect, it } from 'vitest';
import { DST_HEADER_SIZE, encodeDst, encodeDstRecord, verifyDstRoundTrip, type Stitch } from '@aemb/core';
import { cropTrial } from '../TrialCrop';
import { verifyTrialPath } from '../TrialVerification';

const jump = (x: number, y = 0): Stitch => ({ kind: 'jump', x, y });
const sew = (x: number, y = 0): Stitch => ({ kind: 'normal', x, y });
const trim: Stitch = { kind: 'trim', x: 0, y: 0 };
const change: Stitch = { kind: 'color-change', x: 0, y: 0 };
const stop: Stitch = { kind: 'stop', x: 0, y: 0 };
const end: Stitch = { kind: 'end', x: 0, y: 0 };

describe('trial DST path verification', () => {
  it('accepts a cropped stream re-entering after a removed run with a trim, stop and travel', () => {
    const rows = [sew(6, 8), sew(8, 10), sew(3, 10), stop, sew(26, 13), sew(27, 13), end];
    const blocks = [{ index: 0, startStitch: 0, endStitch: 6, stitchCount: 5, threadColorId: 'red' }];
    const trial = cropTrial(rows, blocks, { x: 5, y: 7, width: 25, height: 15 });
    expect(trial.cuts).toBe(1);
    expect(verifyTrialPath(encodeDst(trial.stitches), trial.stitches)).toEqual([]);
  });

  it('accepts quantized moves, split travel, zero-distance jumps, trim signatures and operator commands', () => {
    const source = [
      stop, jump(0), jump(27.15, 42.65), sew(27.15, 42.65), sew(27.24, 42.79),
      trim, change, stop, jump(27.24, 42.79), sew(27.24, 42.79), sew(27, 38),
      trim, jump(1.05, 0.05), jump(0), sew(0), sew(12.1, 12.1), stop, trim, end,
    ];
    const bytes = encodeDst(source);
    expect(verifyDstRoundTrip(bytes, source).ok).toBe(true);
    expect(verifyTrialPath(bytes, source)).toEqual([]);
  });

  it('allows only one explicit END at the end of both streams', () => {
    const source = [jump(0), sew(0), end];
    const bytes = encodeDst(source);
    expect(verifyTrialPath(bytes, source.slice(0, -1))).not.toEqual([]);
    expect(verifyTrialPath(bytes, [...source, sew(1), end])).not.toEqual([]);
    expect(verifyTrialPath(new Uint8Array([...bytes, 0, 0, 0xf3]), source)).not.toEqual([]);
    expect(verifyTrialPath(bytes.slice(0, -3), source)).not.toEqual([]);
    expect(verifyTrialPath(bytes.slice(0, -1), source)).not.toEqual([]);
    expect(verifyTrialPath(new Uint8Array(), source)).not.toEqual([]);
    expect(verifyTrialPath(encodeDst([jump(0), end]), [jump(0), end])).not.toEqual([]);
  });

  it('rejects a changed landing or event order even when all counters, bounds and end position agree', () => {
    const source = [jump(0), sew(0), sew(2, 1), sew(4, 3), trim, change, stop, jump(8, 8), sew(8, 8), end];
    for (const altered of [
      source.map((row, i) => i === 2 ? sew(2.1, 1) : row),
      source.map((row, i) => i === 5 ? stop : i === 6 ? change : row),
      source.map((row, i) => i === 4 ? stop : i === 6 ? trim : row),
    ]) {
      const bytes = encodeDst(altered);
      expect(verifyDstRoundTrip(bytes, source).ok).toBe(true);
      expect(verifyTrialPath(bytes, source)).not.toEqual([]);
    }
  });

  it('rejects overlong normal stitches converted to jumps plus a stationary landing', () => {
    const source = [jump(0), sew(0), sew(0, 12.16), end];
    const bytes = encodeDst(source);
    expect(verifyDstRoundTrip(bytes, source).ok).toBe(true);
    expect(verifyTrialPath(bytes, source)[0]).toContain('普通针超出');
  });

  it('rejects a missing first or re-entry jump, including when both runs land at the same point', () => {
    for (const source of [
      [sew(0), end],
      [jump(0), sew(0), trim, sew(0), end],
      [jump(0), sew(0), change, jump(3), sew(4), end],
      [jump(0), sew(0), stop, sew(1), end],
    ]) expect(verifyTrialPath(encodeDst(source), source)[0]).toContain('跳针');
    const source = [jump(0), sew(0), trim, jump(0), sew(0), end];
    const missing = encodeDst(source.filter((_, index) => index !== 3));
    expect(verifyDstRoundTrip(missing, source).ok).toBe(true);
    expect(verifyTrialPath(missing, source)[0]).toContain('跳针');
  });

  it('checks intermediate jump positions even when the path returns to the right destination', () => {
    const source = [jump(30), sew(30), end];
    const bytes = encodeDst(source);
    bytes.set(encodeDstRecord(101, 0, 'jump'), DST_HEADER_SIZE);
    bytes.set(encodeDstRecord(99, 0, 'jump'), DST_HEADER_SIZE + 3);
    expect(verifyDstRoundTrip(bytes, source).ok).toBe(true);
    expect(verifyTrialPath(bytes, source)[0]).toContain('跳针');
  });

  it('rejects ambiguous records even when their opposing displacement bits cancel out', () => {
    const source = [jump(0), sew(0), end];
    const bytes = encodeDst(source);
    bytes[DST_HEADER_SIZE] = 3;
    expect(verifyDstRoundTrip(bytes, source).ok).toBe(true);
    expect(verifyTrialPath(bytes, source)[0]).toContain('跳针');
  });

  it('checks machine endpoint and travel bounds in addition to the ordinary header numbers', () => {
    const source = [jump(10, 4), sew(10, 4), trim, end];
    for (const field of ['AX:', '-Y:']) {
      const bytes = encodeDst(source);
      const at = new TextDecoder().decode(bytes.subarray(0, DST_HEADER_SIZE)).indexOf(field);
      bytes[at + field.length + (field === 'AX:' ? 5 : 4)] = '9'.charCodeAt(0);
      expect(verifyDstRoundTrip(bytes, source).ok).toBe(true);
      expect(verifyTrialPath(bytes, source)[0]).toContain('文件头');
    }
  });
});
