import type { Stitch, StitchKind } from './stitch.js';
import { mmToDst } from './units.js';
import { DST_UNITS_PER_MM } from './units.js';

export const DST_HEADER_SIZE = 512;
/** Largest single DST displacement: 121 units (12.1 mm). */
export const DST_MAX_DELTA = 121;

export const DST_HEADER_TEMPLATE = ['LA', 'ST', 'CO', '+X', '-X', '+Y', '-Y', 'AX', 'AY', 'MX', 'MY', 'PD'] as const;

export type DstHeader = {
  name: string;
  stitchCount: number;
  colorChanges: number;
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
  endPoint: { x: number; y: number };
  raw: string;
};

export type DstRecordFlags = 'stitch' | 'jump' | 'color-change' | 'stop' | 'end' | 'sequin-mode';

export type DstRecord = {
  x: number;
  y: number;
  flags: DstRecordFlags;
  /** Absolute machine position in 0.1 mm after applying this record. */
  position: { x: number; y: number };
};

export type DstEncodeOptions = {
  /** Header name, max 16 ASCII characters. */
  name?: string;
  /** Emit a color change record for every thread change, defaults true. */
  emitColorChanges?: boolean;
};

export type DstDecodeResult = {
  header: DstHeader | null;
  stitches: Stitch[];
  records: DstRecord[];
  warnings: string[];
};

class BitWriter {
  private b0 = 0;
  private b1 = 0;
  private b2 = 0;

  constructor(private readonly flags: DstRecordFlags) {}

  bit(index: 0 | 1 | 2, bitIndex: number): void {
    if (index === 0) this.b0 += 1 << bitIndex;
    else if (index === 1) this.b1 += 1 << bitIndex;
    else this.b2 += 1 << bitIndex;
  }

  bytes(): [number, number, number] {
    if (this.flags === 'color-change') return [0, 0, 0xc3];
    if (this.flags === 'stop') return [0, 0, 0];
    if (this.flags === 'end') return [0, 0, 0xf3];
    if (this.flags === 'sequin-mode') return [0, 0, 0x43];
    if (this.flags === 'jump') this.bit(2, 7);
    this.bit(2, 0);
    this.bit(2, 1);
    return [this.b0, this.b1, this.b2];
  }
}

/**
 * Encode one DST record. `x`/`y` are displacements in 0.1 mm with Y pointing up
 * (the caller is responsible for the Y flip from the internal top-left system).
 */
export function encodeDstRecord(x: number, y: number, flags: DstRecordFlags): Uint8Array {
  if (flags === 'color-change' || flags === 'stop' || flags === 'end' || flags === 'sequin-mode') {
    return new Uint8Array(new BitWriter(flags).bytes());
  }
  let dx = Math.round(x);
  let dy = Math.round(y);
  if (Math.abs(dx) > 121 || Math.abs(dy) > 121) {
    throw new Error(`DST delta out of range: dx=${dx}, dy=${dy} (max ±121 units)`);
  }
  const writer = new BitWriter(flags);
  if (dx > 40) {
    writer.bit(2, 2);
    dx -= 81;
  }
  if (dx < -40) {
    writer.bit(2, 3);
    dx += 81;
  }
  if (dx > 13) {
    writer.bit(1, 2);
    dx -= 27;
  }
  if (dx < -13) {
    writer.bit(1, 3);
    dx += 27;
  }
  if (dx > 4) {
    writer.bit(0, 2);
    dx -= 9;
  }
  if (dx < -4) {
    writer.bit(0, 3);
    dx += 9;
  }
  if (dx > 1) {
    writer.bit(1, 0);
    dx -= 3;
  }
  if (dx < -1) {
    writer.bit(1, 1);
    dx += 3;
  }
  if (dx > 0) {
    writer.bit(0, 0);
    dx -= 1;
  }
  if (dx < 0) {
    writer.bit(0, 1);
    dx += 1;
  }
  if (dx !== 0) throw new Error(`DST x decomposition failed: ${dx}`);
  if (dy > 40) {
    writer.bit(2, 5);
    dy -= 81;
  }
  if (dy < -40) {
    writer.bit(2, 4);
    dy += 81;
  }
  if (dy > 13) {
    writer.bit(1, 5);
    dy -= 27;
  }
  if (dy < -13) {
    writer.bit(1, 4);
    dy += 27;
  }
  if (dy > 4) {
    writer.bit(0, 5);
    dy -= 9;
  }
  if (dy < -4) {
    writer.bit(0, 4);
    dy += 9;
  }
  if (dy > 1) {
    writer.bit(1, 7);
    dy -= 3;
  }
  if (dy < -1) {
    writer.bit(1, 6);
    dy += 3;
  }
  if (dy > 0) {
    writer.bit(0, 7);
    dy -= 1;
  }
  if (dy < 0) {
    writer.bit(0, 6);
    dy += 1;
  }
  if (dy !== 0) throw new Error(`DST y decomposition failed: ${dy}`);
  return new Uint8Array(writer.bytes());
}

export function decodeDstRecord(bytes: Uint8Array): { x: number; y: number; flags: DstRecordFlags } {
  const b0 = bytes[0] ?? 0;
  const b1 = bytes[1] ?? 0;
  const b2 = bytes[2] ?? 0;
  if (b2 === 0xf3) return { x: 0, y: 0, flags: 'end' };
  if (b2 === 0xc3) return { x: 0, y: 0, flags: 'color-change' };
  if (b2 === 0x43) return { x: 0, y: 0, flags: 'sequin-mode' };
  const jump = (b2 & 0x80) !== 0;
  const stitchFlag = (b2 & 0x03) === 0x03;
  if (!jump && !stitchFlag) return { x: 0, y: 0, flags: 'stop' };
  let x = 0;
  let y = 0;
  if (b2 & 0x04) x += 81;
  if (b2 & 0x08) x -= 81;
  if (b1 & 0x04) x += 27;
  if (b1 & 0x08) x -= 27;
  if (b0 & 0x04) x += 9;
  if (b0 & 0x08) x -= 9;
  if (b1 & 0x01) x += 3;
  if (b1 & 0x02) x -= 3;
  if (b0 & 0x01) x += 1;
  if (b0 & 0x02) x -= 1;
  if (b2 & 0x20) y += 81;
  if (b2 & 0x10) y -= 81;
  if (b1 & 0x20) y += 27;
  if (b1 & 0x10) y -= 27;
  if (b0 & 0x20) y += 9;
  if (b0 & 0x10) y -= 9;
  if (b1 & 0x80) y += 3;
  if (b1 & 0x40) y -= 3;
  if (b0 & 0x80) y += 1;
  if (b0 & 0x40) y -= 1;
  return { x, y, flags: jump ? 'jump' : 'stitch' };
}

function sanitizeHeaderName(name: string): string {
  const ascii = name
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '')
    .trim();
  return (ascii || 'EMBROIDERY').slice(0, 16);
}

function padNumber(value: number, width: number): string {
  const rounded = Math.round(value);
  const negative = rounded < 0;
  const digits = Math.abs(rounded).toString().padStart(width, ' ');
  return negative ? `-${digits}` : digits;
}

/**
 * Serialize stitches to Tajima DST bytes (header + 3-byte records).
 * Internal coordinates are millimetres with Y down; DST stores Y up.
 */
export function encodeDst(stitches: readonly Stitch[], options: DstEncodeOptions = {}): Uint8Array {
  const emitColorChanges = options.emitColorChanges ?? true;
  const name = sanitizeHeaderName(options.name ?? 'DaDaStitch');
  const records: Uint8Array[] = [];
  let machineX = 0;
  let machineY = 0;
  let minX = 0;
  let maxX = 0;
  let minY = 0;
  let maxY = 0;
  let stitchCount = 0;
  let colorChanges = 0;
  let ended = false;

  const push = (bytes: Uint8Array, absolute: { x: number; y: number }): void => {
    records.push(bytes);
    minX = Math.min(minX, absolute.x);
    maxX = Math.max(maxX, absolute.x);
    minY = Math.min(minY, absolute.y);
    maxY = Math.max(maxY, absolute.y);
  };

  for (const stitch of stitches) {
    if (ended) break;
    if (stitch.kind === 'trim') {
      const deltas: [number, number][] = [
        [2, 2],
        [-4, -4],
        [2, 2],
      ];
      for (const [dx, dy] of deltas) {
        machineX += dx;
        machineY += dy;
        push(encodeDstRecord(dx, dy, 'jump'), { x: machineX, y: machineY });
      }
      continue;
    }
    if (stitch.kind === 'color-change') {
      colorChanges += 1;
      if (emitColorChanges) push(encodeDstRecord(0, 0, 'color-change'), { x: machineX, y: machineY });
      continue;
    }
    if (stitch.kind === 'stop') {
      push(encodeDstRecord(0, 0, 'stop'), { x: machineX, y: machineY });
      continue;
    }
    if (stitch.kind === 'end') {
      push(encodeDstRecord(0, 0, 'end'), { x: machineX, y: machineY });
      ended = true;
      continue;
    }
    const targetX = mmToDst(stitch.x);
    const targetY = -mmToDst(stitch.y);
    let dx = targetX - machineX;
    let dy = targetY - machineY;
    if (Math.abs(dx) > DST_MAX_DELTA || Math.abs(dy) > DST_MAX_DELTA) {
      // Break an over-long move into legal chunks of jumps so no record is invalid.
      // Offsets are interpolated from the position at loop entry: using the
      // mutating machine position as the base would compound each step.
      const startX = machineX;
      const startY = machineY;
      const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / DST_MAX_DELTA);
      for (let step = 1; step <= steps; step += 1) {
        const nextX = step === steps ? targetX : startX + Math.round((dx * step) / steps);
        const nextY = step === steps ? targetY : startY + Math.round((dy * step) / steps);
        const stepDx = nextX - machineX;
        const stepDy = nextY - machineY;
        machineX = nextX;
        machineY = nextY;
        push(encodeDstRecord(stepDx, stepDy, 'jump'), { x: machineX, y: machineY });
      }
      if (stitch.kind !== 'jump') {
        // Keep the destination as a real stitch so splitting never drops a point.
        stitchCount += 1;
        push(encodeDstRecord(0, 0, 'stitch'), { x: machineX, y: machineY });
      }
      continue;
    }
    machineX = targetX;
    machineY = targetY;
    const flags: DstRecordFlags = stitch.kind === 'jump' ? 'jump' : 'stitch';
    if (flags === 'stitch') stitchCount += 1;
    push(encodeDstRecord(dx, dy, flags), { x: machineX, y: machineY });
  }

  if (!ended) {
    push(encodeDstRecord(0, 0, 'end'), { x: machineX, y: machineY });
  }

  const headerLines: string[] = [];
  headerLines.push(`LA:${name.padEnd(16, ' ')}\r`);
  headerLines.push(`ST:${padNumber(stitchCount, 7)}\r`);
  headerLines.push(`CO:${padNumber(colorChanges, 3)}\r`);
  headerLines.push(`+X:${padNumber(maxX, 5)}\r`);
  headerLines.push(`-X:${padNumber(Math.abs(minX), 5)}\r`);
  headerLines.push(`+Y:${padNumber(maxY, 5)}\r`);
  headerLines.push(`-Y:${padNumber(Math.abs(minY), 5)}\r`);
  headerLines.push(`AX:${machineX >= 0 ? '+' : '-'}${padNumber(Math.abs(machineX), 5)}\r`);
  headerLines.push(`AY:${machineY >= 0 ? '+' : '-'}${padNumber(Math.abs(machineY), 5)}\r`);
  headerLines.push(`MX:+${padNumber(0, 5)}\r`);
  headerLines.push(`MY:+${padNumber(0, 5)}\r`);
  headerLines.push(`PD:${'*'.repeat(6)}\r`);
  let headerText = headerLines.join('');
  if (headerText.length > DST_HEADER_SIZE - 1) {
    throw new Error(`DST header overflow: ${headerText.length} bytes`);
  }
  headerText += '\x1a';
  headerText = headerText.padEnd(DST_HEADER_SIZE, ' ');

  const total = DST_HEADER_SIZE + records.length * 3;
  const out = new Uint8Array(total);
  for (let i = 0; i < DST_HEADER_SIZE; i += 1) out[i] = headerText.charCodeAt(i) & 0xff;
  let offset = DST_HEADER_SIZE;
  for (const record of records) {
    out.set(record, offset);
    offset += 3;
  }
  return out;
}

export function parseDstHeader(bytes: Uint8Array): DstHeader | null {
  if (bytes.length < DST_HEADER_SIZE) return null;
  let text = '';
  for (let i = 0; i < DST_HEADER_SIZE; i += 1) {
    const code = bytes[i] ?? 0;
    if (code === 0x1a) break;
    text += String.fromCharCode(code);
  }
  const fields = new Map<string, string>();
  for (const line of text.split('\r')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const index = trimmed.indexOf(':');
    if (index <= 0) continue;
    fields.set(trimmed.slice(0, index).toUpperCase(), trimmed.slice(index + 1).trim());
  }
  const number = (key: string): number => {
    const value = fields.get(key);
    if (!value) return 0;
    const parsed = Number.parseInt(value.replace(/[+\s]/g, ''), 10);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return {
    name: fields.get('LA') ?? '',
    stitchCount: number('ST'),
    colorChanges: number('CO'),
    bounds: {
      minX: -Math.abs(number('-X')),
      maxX: Math.abs(number('+X')),
      minY: -Math.abs(number('-Y')),
      maxY: Math.abs(number('+Y')),
    },
    endPoint: { x: number('AX'), y: number('AY') },
    raw: text,
  };
}

const TRIM_SEQUENCE: [number, number][] = [
  [2, 2],
  [-4, -4],
  [2, 2],
];

/**
 * Decode a DST file back into internal stitches (millimetres, Y down).
 * Detects the 3-jump trim convention used by common writers.
 */
export function decodeDst(bytes: Uint8Array): DstDecodeResult {
  const warnings: string[] = [];
  if (bytes.length < DST_HEADER_SIZE) {
    throw new Error(`DST file too short: ${bytes.length} bytes (header is 512)`);
  }
  const header = parseDstHeader(bytes);
  const records: DstRecord[] = [];
  const stitches: Stitch[] = [];
  let x = 0;
  let y = 0;
  let pendingJumps: DstRecord[] = [];
  let ended = false;
  const bodyBytes = bytes.length - DST_HEADER_SIZE;
  if (bodyBytes % 3 !== 0) warnings.push(`DST body length ${bodyBytes} is not a multiple of 3; trailing bytes ignored.`);
  const forwardTrim = TRIM_SEQUENCE.map(([dx, dy]) => `${dx},${dy}`).join(' ');
  const backwardTrim = TRIM_SEQUENCE.map(([dx, dy]) => `${-dx},${-dy}`).join(' ');

  const matchesTrim = (seq: DstRecord[]): boolean => {
    if (seq.length !== 3) return false;
    if (!seq.every((record) => Math.abs(record.x) <= 4 && Math.abs(record.y) <= 4)) return false;
    const netX = seq.reduce((sum, record) => sum + record.x, 0);
    const netY = seq.reduce((sum, record) => sum + record.y, 0);
    if (Math.abs(netX) > 1 || Math.abs(netY) > 1) return false;
    const signature = seq.map((record) => `${record.x},${record.y}`).join(' ');
    return signature === forwardTrim || signature === backwardTrim;
  };

  const flushJumps = (): void => {
    // A trim is encoded as a fixed three-jump signature with zero net move.
    // It can be preceded or followed by ordinary jumps (entry/exit connection
    // travel), so scan the whole pending jump run instead of only its head.
    let index = 0;
    while (index < pendingJumps.length) {
      if (index + 3 <= pendingJumps.length && matchesTrim(pendingJumps.slice(index, index + 3))) {
        const seq = pendingJumps.slice(index, index + 3);
        stitches.push({
          x: seq[0]!.position.x / DST_UNITS_PER_MM,
          y: -seq[0]!.position.y / DST_UNITS_PER_MM,
          kind: 'trim',
        });
        index += 3;
      } else {
        const record = pendingJumps[index]!;
        stitches.push({ x: record.position.x / DST_UNITS_PER_MM, y: -record.position.y / DST_UNITS_PER_MM, kind: 'jump' });
        index += 1;
      }
    }
    pendingJumps = [];
  };

  for (let offset = DST_HEADER_SIZE; offset + 2 < bytes.length; offset += 3) {
    const decoded = decodeDstRecord(bytes.subarray(offset, offset + 3));
    if (decoded.flags === 'end') {
      ended = true;
      break;
    }
    if (decoded.flags === 'color-change' || decoded.flags === 'stop') {
      flushJumps();
      stitches.push({
        x: x / DST_UNITS_PER_MM,
        y: -y / DST_UNITS_PER_MM,
        kind: decoded.flags === 'stop' ? 'stop' : 'color-change',
      });
      continue;
    }
    x += decoded.x;
    y += decoded.y;
    const record: DstRecord = { x: decoded.x, y: decoded.y, flags: decoded.flags, position: { x, y } };
    records.push(record);
    if (decoded.flags === 'jump') {
      pendingJumps.push(record);
    } else {
      flushJumps();
      stitches.push({ x: x / DST_UNITS_PER_MM, y: -y / DST_UNITS_PER_MM, kind: 'normal' });
    }
  }
  flushJumps();
  if (!ended) warnings.push('DST ended without an explicit END record (0xF3).');
  stitches.push({ x: x / DST_UNITS_PER_MM, y: -y / DST_UNITS_PER_MM, kind: 'end' });
  return { header, stitches, records, warnings };
}

export type DstRoundTripReport = {
  ok: boolean;
  bytes: number;
  header: DstHeader | null;
  warnings: string[];
  problems: string[];
  source: { normal: number; trim: number; colorChanges: number; stops: number; markerEvents: number };
  decoded: { normal: number; trim: number; colorChanges: number; stops: number };
};

/**
 * Strict read-back verification for an exported DST byte stream.
 *
 * The encoder/decoder pair is lossy on purpose (0.01 mm -> 0.1 mm and trim
 * commands are encoded as jump signatures), so the check focuses on machine
 * events and counts instead of raw coordinates: normal stitches, trims,
 * colour-change/stop markers and header counters must all agree exactly.
 */
export function verifyDstRoundTrip(
  bytes: Uint8Array,
  sourceStitches: readonly Stitch[],
): DstRoundTripReport {
  const problems: string[] = [];
  let header: DstHeader | null = null;
  let decoded: DstDecodeResult;
  try {
    decoded = decodeDst(bytes);
    header = decoded.header;
  } catch (error) {
      return {
        ok: false,
        bytes: bytes.length,
        header: null,
        warnings: [],
        problems: [`DST 解码失败：${(error as Error).message}`],
        source: { normal: 0, trim: 0, colorChanges: 0, stops: 0, markerEvents: 0 },
        decoded: { normal: 0, trim: 0, colorChanges: 0, stops: 0 },
      };
  }

  // Stitches after an explicit END record are ignored by the encoder.
  const endIndex = sourceStitches.findIndex((stitch) => stitch.kind === 'end');
  const effective = endIndex >= 0 ? sourceStitches.slice(0, endIndex + 1) : sourceStitches;
  const source = {
    normal: effective.filter((stitch) => stitch.kind === 'normal').length,
    trim: effective.filter((stitch) => stitch.kind === 'trim').length,
    colorChanges: effective.filter((stitch) => stitch.kind === 'color-change').length,
    stops: effective.filter((stitch) => stitch.kind === 'stop').length,
    markerEvents:
      effective.filter((stitch) => stitch.kind === 'color-change' || stitch.kind === 'stop').length,
  };
  const decodedCounts = {
    normal: decoded.stitches.filter((stitch) => stitch.kind === 'normal').length,
    trim: decoded.stitches.filter((stitch) => stitch.kind === 'trim').length,
    colorChanges: decoded.stitches.filter((stitch) => stitch.kind === 'color-change').length,
    stops: decoded.stitches.filter((stitch) => stitch.kind === 'stop').length,
  };

  if (!header) problems.push('DST 文件缺少可解析的 512 字节文件头');
  if (bytes.length < DST_HEADER_SIZE || (bytes.length - DST_HEADER_SIZE) % 3 !== 0) {
    problems.push('DST 记录区长度不是 3 字节记录的整数倍');
  }
  for (const warning of decoded.warnings) problems.push(warning);
  if (header && header.stitchCount !== decodedCounts.normal) {
    problems.push(`文件头针数 ${header.stitchCount} 与回读普通针迹 ${decodedCounts.normal} 不一致`);
  }
  if (header && header.colorChanges !== source.colorChanges) {
    problems.push(`文件头换色数 ${header.colorChanges} 与源换色数 ${source.colorChanges} 不一致`);
  }
  if (decodedCounts.normal !== source.normal) {
    problems.push(`回读普通针迹 ${decodedCounts.normal} 与源 ${source.normal} 不一致`);
  }
  if (decodedCounts.trim !== source.trim) {
    problems.push(`回读剪线事件 ${decodedCounts.trim} 与源 ${source.trim} 不一致`);
  }
  if (decodedCounts.colorChanges !== source.colorChanges) {
    problems.push(`回读换色事件 ${decodedCounts.colorChanges} 与源 ${source.colorChanges} 不一致`);
  }
  if (decodedCounts.stops !== source.stops) {
    problems.push(`回读停机事件 ${decodedCounts.stops} 与源 ${source.stops} 不一致`);
  }

  return {
    ok: problems.length === 0,
    bytes: bytes.length,
    header,
    warnings: decoded.warnings,
    problems,
    source,
    decoded: decodedCounts,
  };
}

export function formatDstVerificationLines(report: DstRoundTripReport): string[] {
  const lines = [
    `文件头名称：${report.header?.name || '(empty)'}`,
    `文件头针数：${report.header?.stitchCount ?? 'n/a'}；回读普通针迹：${report.decoded.normal}（源 ${report.source.normal}）`,
    `回读剪线：${report.decoded.trim}（源 ${report.source.trim}）；回读换色：${report.decoded.colorChanges}（源 ${report.source.colorChanges}）；回读停机：${report.decoded.stops}（源 ${report.source.stops}）`,
    `文件头换色：${report.header?.colorChanges ?? 'n/a'}（源换色 ${report.source.colorChanges}）`,
    `文件字节：${report.bytes}`,
  ];
  for (const problem of report.problems) lines.push(`校验差异：${problem}`);
  return lines;
}

export function dstStitchCount(bytes: Uint8Array): number {
  const header = parseDstHeader(bytes);
  return header ? header.stitchCount : 0;
}

export function kindIsStitch(kind: StitchKind): boolean {
  return kind === 'normal';
}

/**
 * Additional coordinate and command check after verifyDstRoundTrip. Compare actual machine
 * movements, before decodeDst folds three jump records into a single trim.
 * The first divergence invalidates all later absolute positions.
 */
export function verifyDstPath(bytes: Uint8Array, stitches: readonly Stitch[], cropped = false): string[] {
  const header = parseDstHeader(bytes);
  if (!header || bytes.length < DST_HEADER_SIZE + 3 || (bytes.length - DST_HEADER_SIZE) % 3) {
    return ['DST 文件头或记录不完整。'];
  }
  if (cropped && stitches.at(-1)?.kind !== 'end') return ['针迹缺少末尾结束指令。'];

  let offset = DST_HEADER_SIZE;
  let x = 0, y = 0, minX = 0, minY = 0, maxX = 0, maxY = 0;
  let normal = 0, changes = 0;

  // Positions here are integer tenths of a millimetre in DST's Y-up system.
  function move(kind: 'stitch' | 'jump', targetX: number, targetY: number): boolean {
    if (offset >= bytes.length) return false;
    // The general decoder tolerates reserved marker bits and opposing signs
    // for the same displacement. Neither occurs in locally encoded movements.
    const flags = bytes[offset + 2]!;
    if ((flags & 0x43) !== 3) return false;
    for (let i = 0; i < 3; i++) {
      const mask = i === 2 ? 0x14 : 0x55;
      const value = bytes[offset + i]!;
      if (value & (value >> 1) & mask) return false;
    }
    const record = decodeDstRecord(bytes.subarray(offset, offset + 3));
    if (record.flags !== kind || x + record.x !== targetX || y + record.y !== targetY) return false;
    offset += 3;
    x = targetX;
    y = targetY;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    return true;
  }

  for (const [index, stitch] of stitches.entries()) {
    const at = `第 ${index + 1} 条`;
    if (stitch.kind === 'trim') {
      const startX = x, startY = y;
      if (!move('jump', startX + 2, startY + 2) || !move('jump', startX - 2, startY - 2) ||
          !move('jump', startX, startY)) return [`${at}剪线指令与回读不符。`];
      continue;
    }
    if (stitch.kind === 'stop' || stitch.kind === 'color-change' || stitch.kind === 'end') {
      if (stitch.kind === 'end' && index !== stitches.length - 1) return [`${at}提前结束，后续针迹将丢失。`];
      const flag = stitch.kind === 'end' ? 0xf3 : stitch.kind === 'color-change' ? 0xc3 : 0;
      if (bytes[offset] !== 0 || bytes[offset + 1] !== 0 || bytes[offset + 2] !== flag) {
        return [`${at}换色、停机或结束指令与回读不符。`];
      }
      if (stitch.kind === 'color-change') changes++;
      offset += 3;
      continue;
    }
    const tx = mmToDst(stitch.x), ty = -mmToDst(stitch.y);
    if (!Number.isSafeInteger(tx) || !Number.isSafeInteger(ty)) return [`${at}坐标无效。`];
    const dx = tx - x, dy = ty - y;
    const distance = Math.max(Math.abs(dx), Math.abs(dy));
    if (stitch.kind === 'normal' && (cropped || distance <= DST_MAX_DELTA)) {
      if (distance > DST_MAX_DELTA) return [`${at}普通针超出 DST 单步范围，会变成跳针。`];
      const previous = stitches[index - 1]?.kind;
      if (cropped && previous !== 'normal' && (previous !== 'jump' || distance !== 0)) {
        return [`${at}起针前缺少到达落针位置的跳针。`];
      }
      if (!move('stitch', tx, ty)) return [`${at}普通针位置或指令与回读不符。`];
      normal++;
    } else if (stitch.kind === 'jump' || stitch.kind === 'normal') {
      // The local encoder interpolates from the original start of a long jump.
      // A zero-distance jump is still a real record and must survive the cut.
      const steps = Math.max(1, Math.ceil(distance / DST_MAX_DELTA));
      const startX = x, startY = y;
      for (let step = 1; step <= steps; step++) {
        const px = step === steps ? tx : startX + Math.round(dx * step / steps);
        const py = step === steps ? ty : startY + Math.round(dy * step / steps);
        if (!move('jump', px, py)) return [`${at}跳针路径与回读不符。`];
      }
      // Re-encoded imports may start with a distant landing. The writer emits
      // split travel and then one zero-length stitch at that landing.
      if (stitch.kind === 'normal') {
        if (!move('stitch', tx, ty)) return [at + '跳针后落针与回读不符。'];
        normal++;
      }
    } else return [`${at}指令不受支持。`];
  }
  if (!cropped && stitches.at(-1)?.kind !== 'end') {
    if (bytes[offset] !== 0 || bytes[offset + 1] !== 0 || bytes[offset + 2] !== 0xf3) return ['缺少补入的结束指令。'];
    offset += 3;
  }
  if (offset !== bytes.length) return ['DST 结束指令之后仍有记录。'];
  if (!normal) return ['没有普通针。'];
  if (header.stitchCount !== normal || header.colorChanges !== changes ||
      header.endPoint.x !== x || header.endPoint.y !== y ||
      header.bounds.minX !== minX || header.bounds.minY !== minY ||
      header.bounds.maxX !== maxX || header.bounds.maxY !== maxY) {
    return ['DST 文件头的针数、换色、终点或移动范围与回读不符。'];
  }
  return [];
}
