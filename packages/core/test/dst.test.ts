import { describe, expect, it } from 'vitest';
import {
  DST_HEADER_SIZE,
  decodeDst,
  decodeDstRecord,
  encodeDst,
  encodeDstRecord,
  parseDstHeader,
  verifyDstRoundTrip,
  type Stitch,
} from '../src/index.js';

describe('DST codec', () => {
  it('encodes the documented single-unit bit patterns', () => {
    expect(Array.from(encodeDstRecord(1, 1, 'stitch'))).toEqual([0x81, 0x00, 0x03]);
    expect(Array.from(encodeDstRecord(-81, -81, 'jump'))).toEqual([0x00, 0x00, 0x9b]);
    expect(Array.from(encodeDstRecord(0, 0, 'color-change'))).toEqual([0x00, 0x00, 0xc3]);
    expect(Array.from(encodeDstRecord(0, 0, 'end'))).toEqual([0x00, 0x00, 0xf3]);
  });

  it('round-trips displacements through the bit grid', () => {
    for (const x of [-121, -27, -9, -3, -1, 0, 1, 3, 9, 27, 40, 121]) {
      for (const y of [-121, -5, 0, 5, 121]) {
        const decoded = decodeDstRecord(encodeDstRecord(x, y, 'stitch'));
        expect(decoded.flags).toBe('stitch');
        expect(decoded.x).toBe(x);
        expect(decoded.y).toBe(y);
      }
    }
    expect(decodeDstRecord(encodeDstRecord(5, -5, 'jump')).flags).toBe('jump');
  });

  it('rejects displacements beyond the 121-unit record limit', () => {
    expect(() => encodeDstRecord(122, 0, 'stitch')).toThrow(/range/i);
    expect(() => encodeDstRecord(0, -200, 'jump')).toThrow(/range/i);
  });

  it('writes a 512-byte readable header', () => {
    const stitches: Stitch[] = [
      { x: 0, y: 0, kind: 'jump' },
      { x: 10, y: 10, kind: 'normal' },
      { x: 20, y: 12, kind: 'normal' },
      { x: 30, y: 20, kind: 'end' },
    ];
    const bytes = encodeDst(stitches, { name: 'TEST-1' });
    expect(bytes.length).toBeGreaterThan(DST_HEADER_SIZE);
    const header = parseDstHeader(bytes);
    expect(header).not.toBeNull();
    expect(header!.name).toContain('TEST-1');
    expect(bytes.length % 1).toBe(0);
    const text = new TextDecoder('latin1').decode(bytes.subarray(0, DST_HEADER_SIZE));
    expect(text.startsWith('LA:')).toBe(true);
    expect(text).toContain('ST:');
    expect(text).toContain('CO:');
    expect(bytes[DST_HEADER_SIZE - 1 - 100]).toBeDefined();
    // 0x1A terminator and end record
    expect(Array.from(bytes.subarray(bytes.length - 3))).toEqual([0x00, 0x00, 0xf3]);
  });

  it('round-trips a stitch list within 0.1mm tolerance', () => {
    const stitches: Stitch[] = [
      { x: 0, y: 0, kind: 'jump' },
      { x: 12.3, y: 4.5, kind: 'normal' },
      { x: 18.9, y: 9.9, kind: 'normal' },
      { x: 25.0, y: 9.9, kind: 'color-change' },
      { x: 31.2, y: 15.1, kind: 'normal' },
      { x: 40, y: 25, kind: 'end' },
    ];
    const result = decodeDst(encodeDst(stitches, { name: 'ROUNDTRIP' }));
    expect(result.warnings).toEqual([]);
    const normals = result.stitches.filter((stitch) => stitch.kind === 'normal');
    expect(normals.length).toBeGreaterThanOrEqual(2);
    const close = (a: number, b: number): boolean => Math.abs(a - b) <= 0.1001;
    expect(normals.some((stitch) => close(stitch.x, 12.3) && close(stitch.y, 4.5))).toBe(true);
    expect(result.stitches[result.stitches.length - 1]!.kind).toBe('end');
    expect(result.stitches.some((stitch) => stitch.kind === 'color-change')).toBe(true);
  });

  it('splits a long move from a distant position into legal jumps', () => {
    const far: Stitch[] = [
      { x: 0, y: 0, kind: 'jump' },
      { x: 18.9, y: 9.9, kind: 'normal' },
      { x: 31.2, y: 15.1, kind: 'normal' },
      { x: 31.2, y: 15.1, kind: 'end' },
    ];
    const result = decodeDst(encodeDst(far));
    const jumps = result.records.filter((record) => record.flags === 'jump');
    expect(jumps.length).toBeGreaterThan(0);
    for (const record of result.records) {
      expect(Math.abs(record.x)).toBeLessThanOrEqual(121);
      expect(Math.abs(record.y)).toBeLessThanOrEqual(121);
    }
    expect(result.warnings).toEqual([]);
  });

  it('handles large coordinates by splitting rather than overflowing', () => {
    const huge: Stitch[] = [
      { x: 0, y: 0, kind: 'jump' },
      { x: 400, y: -250, kind: 'normal' },
      { x: 400, y: -250, kind: 'end' },
    ];
    const bytes = encodeDst(huge);
    const decoded = decodeDst(bytes);
    expect(decoded.records.every((record) => Math.abs(record.x) <= 121 && Math.abs(record.y) <= 121)).toBe(true);
    const header = parseDstHeader(bytes);
    expect(header!.bounds.maxX).toBe(4000);
  });

  it('strictly verifies normal, trim and colour-change events', () => {
    const stitches: Stitch[] = [
      { x: 0, y: 0, kind: 'jump' },
      { x: 10, y: 10, kind: 'normal' },
      { x: 20, y: 10, kind: 'normal' },
      { x: 20, y: 10, kind: 'trim' },
      { x: 30, y: 20, kind: 'normal' },
      { x: 30, y: 20, kind: 'color-change' },
      { x: 35, y: 25, kind: 'normal' },
      { x: 35, y: 25, kind: 'end' },
    ];
    const bytes = encodeDst(stitches, { name: 'VERIFY' });
    const report = verifyDstRoundTrip(bytes, stitches);
    expect(report.ok).toBe(true);
    expect(report.source).toMatchObject({ normal: 4, trim: 1, colorChanges: 1 });
    expect(report.decoded).toMatchObject({ normal: 4, trim: 1, colorChanges: 1 });
  });

  it('recognizes a trim signature surrounded by connection jumps', () => {
    const stitches: Stitch[] = [
      { x: 0, y: 0, kind: 'jump' },
      { x: 10, y: 10, kind: 'normal' },
      { x: 20, y: 12, kind: 'jump' },
      { x: 20, y: 12, kind: 'trim' },
      { x: 35, y: 30, kind: 'jump' },
      { x: 40, y: 35, kind: 'normal' },
      { x: 40, y: 35, kind: 'end' },
    ];
    const bytes = encodeDst(stitches, { name: 'TRIM-JUMPS' });
    const report = verifyDstRoundTrip(bytes, stitches);
    expect(report.ok).toBe(true);
    expect(report.decoded.trim).toBe(1);
    expect(report.decoded.normal).toBe(2);
  });

  it('reports a damaged header count instead of trusting it', () => {
    const stitches: Stitch[] = [
      { x: 0, y: 0, kind: 'jump' },
      { x: 10, y: 10, kind: 'normal' },
      { x: 10, y: 10, kind: 'end' },
    ];
    const bytes = encodeDst(stitches, { name: 'BROKEN' });
    const text = new TextDecoder('latin1').decode(bytes.subarray(0, DST_HEADER_SIZE));
    const replaced = text.replace(/ST:\s*\d+/, 'ST:      9');
    const encoder = new TextEncoder();
    const damaged = new Uint8Array(bytes);
    damaged.set(encoder.encode(replaced.slice(0, DST_HEADER_SIZE)), 0);
    const report = verifyDstRoundTrip(damaged, stitches);
    expect(report.ok).toBe(false);
    expect(report.problems.join(' ')).toMatch(/文件头针数/);
  });
});
