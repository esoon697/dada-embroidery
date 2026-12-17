import { encodeDst, type Stitch } from '../src/index.js';

export function ascii(text: string): Uint8Array {
  return Uint8Array.from(text, (char) => char.charCodeAt(0));
}

export function concatBytes(...parts: Array<Uint8Array | number[]>): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function writeU16le(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >> 8) & 0xff;
}

export function writeU24le(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >> 8) & 0xff;
  bytes[offset + 2] = (value >> 16) & 0xff;
}

export function writeU32le(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >> 8) & 0xff;
  bytes[offset + 2] = (value >> 16) & 0xff;
  bytes[offset + 3] = (value >> 24) & 0xff;
}

export function shortMove(value: number): number {
  return value < 0 ? 128 + value : value;
}

export function buildDstBytes(): Uint8Array {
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

/** DST stream exercising jump, trim, colour-change, stop and end events. */
export function buildDstWithEvents(): Uint8Array {
  const stitches: Stitch[] = [
    { x: 0, y: 0, kind: 'jump' },
    { x: 10, y: 10, kind: 'normal' },
    { x: 20, y: 10, kind: 'normal' },
    { x: 20, y: 10, kind: 'trim' },
    { x: 30, y: 10, kind: 'normal' },
    { x: 30, y: 10, kind: 'color-change' },
    { x: 35, y: 15, kind: 'normal' },
    { x: 35, y: 15, kind: 'stop' },
    { x: 40, y: 20, kind: 'normal' },
    { x: 40, y: 20, kind: 'end' },
  ];
  return encodeDst(stitches, { name: 'EVENTS' });
}

/** Minimal PEC block with the 20-byte external-origin prelude. */
export function buildPecBlock(): Uint8Array {
  const header = new Uint8Array(512).fill(0x20);
  header.set(ascii('LA:PACKED FIXTURE    '), 0);
  header[19] = 0x0d;
  header[32] = 0xff;
  header[33] = 0x00;
  header[34] = 6;
  header[35] = 0x26;
  header[48] = 1;
  header[49] = 20;
  header[50] = 5;

  const stream = Uint8Array.from([
    10, 10,
    20, 0,
    0, 20,
    0xfe, 0xb0, 0x02,
    10, 0,
    0, 10,
    shortMove(-10), 0,
    0xff, 0x00,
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
  return concatBytes(header, prelude, stream, new Uint8Array(64));
}

export function buildPes(): Uint8Array {
  const signature = ascii('#PES0001');
  const offset = new Uint8Array(4);
  writeU32le(offset, 0, 12);
  return concatBytes(signature, offset, buildPecBlock());
}

export function buildPecStandalone(): Uint8Array {
  return concatBytes(ascii('#PEC0001'), buildPecBlock());
}

export function buildExp(): Uint8Array {
  return Uint8Array.from([
    10, 0xf6,
    20, 0,
    0x80, 0x02, 10, 0,
    10, 0,
    0x80, 0x01, 0, 0,
    0x80, 0x80, 0x07, 0x00,
    15, 0xf6,
    0x80, 0x04, 0, 10,
    5, 5,
  ]);
}

export function buildJef(): Uint8Array {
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
    10, 246,
    20, 0,
    0x80, 0x01, 0, 0,
    0, 246,
    10, 0,
    shortMove(-10), 246,
    0x80, 0x10,
  ]);
  return concatBytes(header, colorTable, threadTypes, stream);
}

export const MACHINE_FIXTURES = [
  { format: 'dst' as const, fileName: 'fixture.dst', bytes: buildDstWithEvents() },
  { format: 'pes' as const, fileName: 'fixture.pes', bytes: buildPes() },
  { format: 'pec' as const, fileName: 'fixture.pec', bytes: buildPecStandalone() },
  { format: 'exp' as const, fileName: 'fixture.exp', bytes: buildExp() },
  { format: 'jef' as const, fileName: 'fixture.jef', bytes: buildJef() },
];
