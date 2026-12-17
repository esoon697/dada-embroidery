import { describe, expect, it } from 'vitest';
import {
  computeStitchInputDigest,
  convertEmbroideryToObjects,
  createDesignDocument,
  createEmbroideryDocument,
  createEmbroideryObject,
  createPathObject,
  detectDesignFile,
  digitize,
  encodeDst,
  normalizeStitchInput,
  parseEmbroideryFile,
  type Stitch,
} from '../src/index.js';

function ascii(text: string): Uint8Array {
  return Uint8Array.from(text, (char) => char.charCodeAt(0));
}

function concatBytes(...parts: Array<Uint8Array | number[]>): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function writeU16le(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >> 8) & 0xff;
}

function writeU24le(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >> 8) & 0xff;
  bytes[offset + 2] = (value >> 16) & 0xff;
}

function writeU32le(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >> 8) & 0xff;
  bytes[offset + 2] = (value >> 16) & 0xff;
  bytes[offset + 3] = (value >> 24) & 0xff;
}

function shortMove(value: number): number {
  return value < 0 ? 128 + value : value;
}

/** Minimal PEC block with the 20-byte external-origin prelude. */
function buildPecBlock(): Uint8Array {
  const header = new Uint8Array(512).fill(0x20);
  header.set(ascii('LA:PACKED FIXTURE    '), 0);
  header[19] = 0x0d;
  header[32] = 0xff;
  header[33] = 0x00;
  header[34] = 6;
  header[35] = 0x26;
  header[48] = 1; // two colour blocks
  header[49] = 20; // PEC black
  header[50] = 5; // PEC red

  const stream = Uint8Array.from([
    10, 10, // normal, start from origin
    20, 0, // normal
    0, 20, // normal
    0xfe, 0xb0, 0x02, // colour change
    10, 0, // normal
    0, 10, // normal
    shortMove(-10), 0, // normal
    0xff, 0x00, // end
  ]);
  const prelude = new Uint8Array(20);
  writeU24le(prelude, 2, 20 + stream.length);
  prelude[5] = 0x31;
  prelude[6] = 0xff;
  prelude[7] = 0xf0;
  writeU16le(prelude, 8, 30);
  writeU16le(prelude, 10, 30);
  writeU16le(prelude, 12, 0x01e0);
  writeU16le(prelude, 14, 0x01b0);
  // 4 zero external-origin bytes at 16..20
  return concatBytes(header, prelude, stream, new Uint8Array(64));
}

function buildPes(): Uint8Array {
  const signature = ascii('#PES0001');
  const offset = new Uint8Array(4);
  writeU32le(offset, 0, 12);
  return concatBytes(signature, offset, buildPecBlock());
}

function buildPecStandalone(): Uint8Array {
  return concatBytes(ascii('#PEC0001'), buildPecBlock());
}

function buildExp(): Uint8Array {
  return Uint8Array.from([
    10, 0xf6, // stitch screen (+1.0mm, +1.0mm)
    20, 0, // stitch (+2.0mm, 0)
    0x80, 0x02, 10, 0, // jump (+1.0mm, 0)
    10, 0, // stitch
    0x80, 0x01, 0, 0, // colour change
    0x80, 0x80, 0x07, 0x00, // trim
    15, 0xf6, // stitch
    0x80, 0x04, 0, 10, // jump
    5, 5, // stitch
  ]);
}

function buildJef(): Uint8Array {
  const header = new Uint8Array(116);
  const colorCount = 2;
  const colorTable = new Uint8Array(colorCount * 4);
  writeU32le(colorTable, 0, 1);
  writeU32le(colorTable, 4, 10);
  const threadTypes = new Uint8Array(colorCount * 4);
  for (let index = 0; index < colorCount; index += 1) writeU32le(threadTypes, index * 4, 0x0d);
  const stitchOffset = 116 + colorTable.length + threadTypes.length;
  writeU32le(header, 0, stitchOffset);
  writeU32le(header, 24, colorCount);
  const stream = Uint8Array.from([
    10, 246, // stitch (+1.0mm, +1.0mm)
    20, 0, // stitch
    0x80, 0x01, 0, 0, // colour change
    0, 246, // stitch
    10, 0, // stitch
    shortMove(-10), 246, // stitch with negative dx
    0x80, 0x10, // end (two bytes, as Janome writers emit)
  ]);
  return concatBytes(header, colorTable, threadTypes, stream);
}

function dstBytes(): Uint8Array {
  const stitches: Stitch[] = [
    { x: 2, y: 2, kind: 'normal' },
    { x: 5, y: 2, kind: 'normal' },
    { x: 5, y: 5, kind: 'normal' },
    { x: 5, y: 5, kind: 'color-change' },
    { x: 6, y: 5, kind: 'normal' },
    { x: 8, y: 5, kind: 'normal' },
    { x: 8, y: 8, kind: 'normal' },
    { x: 8, y: 8, kind: 'end' },
  ];
  return encodeDst(stitches, { name: 'FIXTURE' });
}

describe('unified design-file detection', () => {
  it('sniffs signatures before extension and falls back to extensions', () => {
    expect(detectDesignFile('photo.png', Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]))).toEqual({ kind: 'image', mime: 'image/png' });
    expect(detectDesignFile('photo.bin', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toEqual({ kind: 'image', mime: 'image/jpeg' });
    expect(detectDesignFile('renamed.dst', ascii('#PES0060'))).toEqual({ kind: 'embroidery', format: 'pes' });
    expect(detectDesignFile('in.svg', ascii('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toEqual({ kind: 'svg' });
    expect(detectDesignFile('in.exp', Uint8Array.from([0x80, 0x01, 0, 0]))).toEqual({ kind: 'embroidery', format: 'exp' });
    expect(detectDesignFile('in.jef', new Uint8Array(200))).toEqual({ kind: 'embroidery', format: 'jef' });
    expect(detectDesignFile('in.txt', ascii('hello'))).toEqual({ kind: 'unknown' });
  });
});

describe('machine embroidery import (DST / PES / PEC / EXP / JEF)', () => {
  it('reads DST, splits colour blocks and converts them to open running paths', () => {
    const parsed = parseEmbroideryFile('dst', dstBytes());
    expect(parsed.stitchCount).toBe(6);
    expect(parsed.colorBlockCount).toBe(2);
    const converted = convertEmbroideryToObjects(parsed, {
      canvasWidthMm: 120,
      canvasHeightMm: 120,
      marginMm: 4,
      sourceName: 'fixture',
    });
    expect(converted.objects).toHaveLength(2);
    expect(converted.objects.every((object) => object.openContours === true)).toBe(true);
    expect(converted.objects[0]!.rings.every((ring) => ring.length >= 2)).toBe(true);
    expect(converted.widthMm).toBeLessThanOrEqual(112);
    expect(converted.heightMm).toBeLessThanOrEqual(112);
    expect(converted.previewSvg).toContain('<svg');
  });

  it('reads both standalone PEC and PES via the embedded PEC payload', () => {
    const standalone = parseEmbroideryFile('pec', buildPecStandalone());
    const wrapped = parseEmbroideryFile('pes', buildPes());
    for (const parsed of [standalone, wrapped]) {
      expect(parsed.stitchCount).toBe(6);
      expect(parsed.colorBlockCount).toBe(2);
      expect(parsed.palette).toHaveLength(2);
      expect(parsed.palette).toEqual(['#000000', '#ed171f']);
      const converted = convertEmbroideryToObjects(parsed, { canvasWidthMm: 120, canvasHeightMm: 120 });
      expect(converted.objects).toHaveLength(2);
    }
    expect(wrapped.warnings.some((warning) => warning.includes('PEC'))).toBe(true);
  });

  it('reads EXP stitch/jump/colour/trim commands', () => {
    const parsed = parseEmbroideryFile('exp', buildExp());
    expect(parsed.stitchCount).toBe(5);
    expect(parsed.colorBlockCount).toBe(2);
    expect(parsed.stitches.filter((stitch) => stitch.kind === 'trim')).toHaveLength(1);
    expect(parsed.stitches.filter((stitch) => stitch.kind === 'jump').length).toBeGreaterThanOrEqual(2);
    const converted = convertEmbroideryToObjects(parsed, { canvasWidthMm: 120, canvasHeightMm: 120 });
    expect(converted.objects).toHaveLength(2);
    expect(converted.trimCount).toBe(1);
  });

  it('reads JEF colour table and control records', () => {
    const parsed = parseEmbroideryFile('jef', buildJef());
    expect(parsed.stitchCount).toBe(5);
    expect(parsed.colorBlockCount).toBe(2);
    expect(parsed.palette).toHaveLength(2);
    expect(parsed.palette).toEqual(['#000000', '#ff0000']);
    const converted = convertEmbroideryToObjects(parsed, { canvasWidthMm: 120, canvasHeightMm: 120 });
    expect(converted.objects).toHaveLength(2);
    expect(converted.objects[0]!.openContours).toBe(true);
  });
});

describe('imported open-contour paths are real editable running objects', () => {
  function scene(openContours: boolean) {
    const design = createDesignDocument({ widthMm: 120, heightMm: 120 }, 'open');
    const embroidery = createEmbroideryDocument();
    const path = createPathObject({
      name: 'Run',
      rings: [[{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 30 }, { x: 50, y: 30 }]],
      fillColor: '#111111',
      sourceRef: { kind: 'manual', tool: 'test' },
      zOrder: 0,
    });
    if (openContours) path.openContours = true;
    design.objects.push(path);
    embroidery.objects.push(createEmbroideryObject(path.id, 'th_black', 'running', 0, {
      underlay: 'none',
      pullCompensationMm: 0,
      runningStitchLengthMm: 1,
    }));
    return { design, embroidery };
  }

  it('includes openContours in the plan input digest and traverses without closing', () => {
    const closed = scene(false);
    const open = scene(true);
    expect(normalizeStitchInput(open).objects[0]!.openContours).toBe(true);
    expect(normalizeStitchInput(closed).objects[0]!.openContours).toBeUndefined();
    expect(computeStitchInputDigest(open)).not.toBe(computeStitchInputDigest(closed));

    const openRun = digitize(open);
    const closedRun = digitize(closed);
    expect(openRun.stitches.filter((stitch) => stitch.kind === 'normal').length).toBeGreaterThan(2);
    expect(openRun.stitches).not.toEqual(closedRun.stitches);
    // Open path ends at the last vertex, so the final normal point stays near (50, 30).
    const normals = openRun.stitches.filter((stitch) => stitch.kind === 'normal');
    const last = normals[normals.length - 1]!;
    expect(Math.abs(last.x - 50)).toBeLessThan(0.01);
    expect(Math.abs(last.y - 30)).toBeLessThan(0.01);
  });
});
