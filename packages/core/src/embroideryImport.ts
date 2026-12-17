import { createPathObject, type PathObject } from './design.js';
import { decodeDst } from './dst.js';
import type { Vec2 } from './units.js';
import type {
  EmbroideryFileFormat,
  ImportedMachineDocument,
  MachineColorSegment,
  MachineConversionInfo,
  MachineConversionLoss,
  MachineStitch,
  ParsedEmbroideryFile,
} from './machineTypes.js';
import {
  buildMachineColorSegments,
  machineBlockColor,
  machineBounds,
} from './machineDocument.js';

export type ImportedFileKind = 'image' | 'svg' | 'embroidery' | 'unknown';

export type DesignImportDetection =
  | { kind: 'image'; mime: string }
  | { kind: 'svg' }
  | { kind: 'embroidery'; format: EmbroideryFileFormat }
  | { kind: 'unknown' };

export const MACHINE_CONVERSION_METHOD = 'color-segments-to-open-running-paths' as const;
export const MACHINE_CONVERSION_TOOL_VERSION = 'machine-converter@0.4.0';

export type EmbroideryImportResult = {
  objects: PathObject[];
  warnings: string[];
  colorBlocks: number;
  colorChanges: number;
  normalStitches: number;
  jumpCount: number;
  trimCount: number;
  widthMm: number;
  heightMm: number;
  palette: string[];
  previewSvg?: string;
  /** Loss/provenance summary when converting an ImportedMachineDocument. */
  conversion?: {
    method: typeof MACHINE_CONVERSION_METHOD;
    toolVersion: string;
    lossInfo: MachineConversionLoss[];
  };
};

/** Brother PEC palette (index 0 unused; 1..64 from public format references). */
export const PEC_PALETTE: readonly string[] = [
  '#000000',
  '#0e1f7c', '#0a55a3', '#008777', '#4b6baf', '#ed171f', '#d15c00', '#913697', '#e49acb',
  '#915fac', '#9ed67d', '#e8a900', '#feba35', '#ffff00', '#70bc1f', '#ba9800', '#a8a8a8',
  '#7d6f00', '#ffffb3', '#4f5556', '#000000', '#0b3d91', '#770176', '#293133', '#2a1301',
  '#f64a8a', '#b27624', '#fcbbc5', '#fe370f', '#f0f0f0', '#6a1c8a', '#a8ddc4', '#2584bb',
  '#feb343', '#fff36b', '#d0a660', '#d15400', '#66ba49', '#134a46', '#878787', '#d8ccc6',
  '#435607', '#fdd9de', '#f993bc', '#003822', '#b2afd4', '#686ab0', '#efe3b9', '#f73866',
  '#b54b64', '#132b1a', '#c70156', '#fe9e32', '#a8deeb', '#00673e', '#4e2990', '#2f7e20',
  '#ffcccc', '#ffd911', '#095ba6', '#f0f970', '#e3f35b', '#ff9900', '#fff08d', '#ffc8c8',
];

/** Janome JEF palette (index 0 unused; 1..78 from public format references). */
export const JEF_PALETTE: readonly string[] = [
  '#000000',
  '#000000', '#ffffff', '#ffff17', '#ff6600', '#2f5933', '#237336', '#65c2c8', '#ab5a96',
  '#f669a0', '#ff0000', '#b1704e', '#0b2f84', '#e4c35d', '#481a05', '#ac9cc7', '#fcf294',
  '#f999b7', '#fab381', '#c9a480', '#970533', '#a0b8cc', '#7fc21c', '#e5e5e5', '#889b9b',
  '#98d6bd', '#b2e1e3', '#368ba0', '#4f83ab', '#386a91', '#071650', '#f999a2', '#f9676b',
  '#e3311f', '#e2a188', '#b59474', '#e4cf99', '#ffcb00', '#e1add4', '#c3007e', '#80004b',
  '#540571', '#b10525', '#cae0c0', '#899856', '#5c941a', '#003114', '#5dae94', '#4cbf8f',
  '#007772', '#595b61', '#fffff2', '#b15818', '#cb8a07', '#986c80', '#98692d', '#4d3419',
  '#4c330b', '#33200a', '#523a97', '#0d217e', '#1e77ac', '#b2dd53', '#f33689', '#de649e',
  '#984161', '#4c5612', '#4c881f', '#e4de79', '#cb8a1a', '#cba21c', '#ff9805', '#fcb257',
  '#ffe505', '#f0331f', '#1a842d', '#386cae', '#e3c4b4', '#e3ac81',
];

/** Nearest Brother PEC palette colour, used by image tracing's Brother-thread option. */
export function nearestPecThreadHex(hex: string): string {
  const target = parseHex(hex);
  if (!target) return hex;
  let best = '#000000';
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 1; index < PEC_PALETTE.length; index += 1) {
    const candidate = parseHex(PEC_PALETTE[index]!);
    if (!candidate) continue;
    const distance = (candidate.r - target.r) ** 2 + (candidate.g - target.g) ** 2 + (candidate.b - target.b) ** 2;
    if (distance < bestDistance) {
      best = PEC_PALETTE[index]!;
      bestDistance = distance;
    }
  }
  return best;
}

function parseHex(hex: string): { r: number; g: number; b: number } | null {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return null;
  const num = Number.parseInt(clean, 16);
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

function bytesAscii(bytes: Uint8Array, start: number, length: number): string {
  let value = '';
  const end = Math.min(bytes.length, start + length);
  for (let index = start; index < end; index += 1) {
    const byte = bytes[index]!;
    value += byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : ' ';
  }
  return value.trim();
}

function u16le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function u24le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8) | ((bytes[offset + 2] ?? 0) << 16);
}

function u32le(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>> 0
  );
}

function signed8(value: number): number {
  return value > 127 ? value - 256 : value;
}

function signed7(value: number): number {
  return value > 63 ? value - 128 : value;
}

function signed12(value: number): number {
  const masked = value & 0xfff;
  return masked > 0x7ff ? masked - 0x1000 : masked;
}

/**
 * Sniff the real content first (signatures / SVG text), then fall back to the
 * extension for headerless formats such as EXP and JEF.
 */
export function detectDesignFile(fileName: string, bytes: Uint8Array): DesignImportDetection {
  const ext = (fileName.split('.').pop() ?? '').toLowerCase();
  const ascii8 = String.fromCharCode(...bytes.subarray(0, 8));
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { kind: 'image', mime: 'image/png' };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { kind: 'image', mime: 'image/jpeg' };
  }
  if (bytes.length >= 12 && bytesAscii(bytes, 0, 4) === 'RIFF' && bytesAscii(bytes, 8, 4) === 'WEBP') {
    return { kind: 'image', mime: 'image/webp' };
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return { kind: 'image', mime: 'image/bmp' };
  }
  if (ascii8.startsWith('#PES')) return { kind: 'embroidery', format: 'pes' };
  if (ascii8.startsWith('#PEC')) return { kind: 'embroidery', format: 'pec' };
  const head = bytesAscii(bytes, 0, Math.min(1024, bytes.length)).replace(/^\uFEFF/, '').trimStart().toLowerCase();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return { kind: 'svg' };
  if (ext === 'svg') return { kind: 'svg' };
  if (ext === 'dst' || ext === 'exp' || ext === 'jef' || ext === 'pes' || ext === 'pec') {
    return { kind: 'embroidery', format: ext };
  }
  if (ext === 'png') return { kind: 'image', mime: 'image/png' };
  if (ext === 'jpg' || ext === 'jpeg') return { kind: 'image', mime: 'image/jpeg' };
  if (ext === 'webp') return { kind: 'image', mime: 'image/webp' };
  if (ext === 'bmp') return { kind: 'image', mime: 'image/bmp' };
  return { kind: 'unknown' };
}

export function parseEmbroideryFile(format: EmbroideryFileFormat, bytes: Uint8Array): ParsedEmbroideryFile {
  switch (format) {
    case 'dst':
      return parseDstImport(bytes);
    case 'pes':
      return parsePesImport(bytes);
    case 'pec':
      return parsePecImport(bytes);
    case 'exp':
      return parseExpImport(bytes);
    case 'jef':
      return parseJefImport(bytes);
    default:
      throw new Error(`不支持的刺绣文件格式：${String(format)}`);
  }
}

// ---------- DST ----------

function parseDstImport(bytes: Uint8Array): ParsedEmbroideryFile {
  const decoded = decodeDst(bytes);
  const normalizeZero = (value: number): number => (Object.is(value, -0) ? 0 : value);
  const stitches: MachineStitch[] = decoded.stitches.map((stitch) => ({
    x: normalizeZero(stitch.x),
    y: normalizeZero(stitch.y),
    kind: stitch.kind === 'normal' ? 'stitch'
      : stitch.kind === 'jump' ? 'jump'
        : stitch.kind === 'trim' ? 'trim'
          : stitch.kind === 'color-change' ? 'color-change'
            : stitch.kind === 'stop' ? 'stop' : 'end',
  }));
  const bounds = machineBounds(stitches);
  const colorChanges = stitches.filter((stitch) => stitch.kind === 'color-change' || stitch.kind === 'stop').length;
  return {
    format: 'dst',
    label: decoded.header?.name || '',
    stitches,
    palette: [],
    colorBlockCount: colorChanges + 1,
    stitchCount: stitches.filter((stitch) => stitch.kind === 'stitch').length,
    widthMm: bounds.width,
    heightMm: bounds.height,
    warnings: [...decoded.warnings],
  };
}

// ---------- PEC / PES ----------

type PecDecoded = {
  stitches: MachineStitch[];
  colorChanges: number;
  colorIndices: number[];
  label: string;
};

function parsePecStitches(bytes: Uint8Array, start: number, end: number): { stitches: MachineStitch[]; colorChanges: number; normalCount: number } {
  const stitches: MachineStitch[] = [];
  let x = 0;
  let y = 0;
  let colorChanges = 0;
  let normalCount = 0;
  let index = start;
  let steps = 0;
  const maxSteps = 2_000_000;
  while (index + 1 < end && steps < maxSteps) {
    steps += 1;
    const val1 = bytes[index]!;
    const val2 = bytes[index + 1]!;
    if (val1 === 0xff && (index + 2 >= end || val2 === 0x00)) break;
    if (val1 === 0xfe && val2 === 0xb0) {
      colorChanges += 1;
      index += 3;
      stitches.push({ x: x / 10, y: y / 10, kind: 'color-change' });
      continue;
    }
    let cursor = index;
    let dx = 0;
    let dy = 0;
    let jump = false;
    let trim = false;
    const first = bytes[cursor++]!;
    const second = bytes[cursor++]!;
    if (first & 0x80) {
      trim = (first & 0x20) !== 0;
      jump = (first & 0x10) !== 0;
      dx = signed12((first << 8) | second);
      const third = bytes[cursor++];
      if (third === undefined) break;
      dy = signed12((second << 8) | third);
    } else {
      dx = signed7(first);
      if (second & 0x80) {
        trim = (second & 0x20) !== 0;
        jump = (second & 0x10) !== 0;
        const third = bytes[cursor++];
        if (third === undefined) break;
        dy = signed12((second << 8) | third);
      } else {
        dy = signed7(second);
      }
    }
    index = cursor;
    if (jump) {
      x += dx;
      y += dy;
      stitches.push({ x: x / 10, y: y / 10, kind: 'jump' });
    } else if (trim) {
      stitches.push({ x: x / 10, y: y / 10, kind: 'trim' });
      x += dx;
      y += dy;
      stitches.push({ x: x / 10, y: y / 10, kind: 'jump' });
    } else {
      x += dx;
      y += dy;
      normalCount += 1;
      stitches.push({ x: x / 10, y: y / 10, kind: 'stitch' });
    }
  }
  return { stitches, colorChanges, normalCount };
}

function decodePecAt(bytes: Uint8Array, start: number, name = ''): PecDecoded {
  if (start < 0 || start + 512 > bytes.length) throw new Error('PEC 数据不完整：缺少 512 字节头。');
  const colorCountByte = bytes[start + 48] ?? 0;
  const countColors = colorCountByte === 0xff ? 1 : Math.min(256, colorCountByte + 1);
  const colorIndices: number[] = [];
  for (let index = 0; index < countColors; index += 1) {
    const raw = bytes[start + 49 + index];
    if (raw !== undefined) colorIndices.push(raw);
  }
  const section = start + 512;
  if (section + 16 > bytes.length) throw new Error('PEC 数据不完整：缺少针迹段。');
  const graphicsOffset = u24le(bytes, section + 2);
  const headerWidth = u16le(bytes, section + 8) / 10;
  const headerHeight = u16le(bytes, section + 10) / 10;
  const label = bytesAscii(bytes, start, 19).replace(/^LA:/, '').trim() || name;
  const streamEnd = graphicsOffset > 0 && section + graphicsOffset <= bytes.length ? section + graphicsOffset : bytes.length;
  let best: { stitches: MachineStitch[]; colorChanges: number; score: number } | null = null;
  for (const prelude of [16, 20]) {
    const stitchStart = section + prelude;
    if (stitchStart >= streamEnd) continue;
    const decoded = parsePecStitches(bytes, stitchStart, streamEnd);
    if (decoded.normalCount === 0) continue;
    const bounds = machineBounds(decoded.stitches);
    let score = Math.abs(bounds.width - headerWidth) + Math.abs(bounds.height - headerHeight);
    if (bounds.width > 1000 || bounds.height > 1000) score += 5000;
    score += Math.max(0, Math.abs(decoded.stitches.length - 1)) * 0; // keep 0 for valid streams
    if (!best || score < best.score) best = { ...decoded, score };
  }
  if (!best) throw new Error('PEC/PES 文件里没有可解码的针迹。');
  return { stitches: best.stitches, colorChanges: best.colorChanges, colorIndices, label };
}

function parsePecImport(bytes: Uint8Array): ParsedEmbroideryFile {
  let start = 0;
  if (bytesAscii(bytes, 0, 8) === '#PEC0001') start = 8;
  const decoded = decodePecAt(bytes, start);
  return pecToParsed(decoded, 'pec', []);
}

function parsePesImport(bytes: Uint8Array): ParsedEmbroideryFile {
  const signature = bytesAscii(bytes, 0, 8);
  if (!signature.startsWith('#PES')) throw new Error('不是有效的 PES 文件（缺少 #PES 签名）。');
  const pecOffset = u32le(bytes, 8);
  if (pecOffset >= bytes.length || bytesAscii(bytes, pecOffset, 3) !== 'LA:') {
    throw new Error('PES 文件里找不到可读的 PEC 针迹段。');
  }
  const decoded = decodePecAt(bytes, pecOffset);
  return pecToParsed(decoded, 'pes', [`已读取 ${signature} 的内嵌 PEC 针迹段；PES 对象级元数据未解析。`]);
}

function pecToParsed(decoded: PecDecoded, format: 'pes' | 'pec', prefixWarnings: string[]): ParsedEmbroideryFile {
  const palette = decoded.colorIndices.length > 0
    ? decoded.colorIndices.map((raw) => {
        const index = raw === 0 ? 20 : ((raw - 1) % 64) + 1;
        return PEC_PALETTE[index] ?? '#000000';
      })
    : [machineBlockColor([], 0)];
  const bounds = machineBounds(decoded.stitches);
  const warnings = [...prefixWarnings];
  if (decoded.colorChanges + 1 !== palette.length) {
    warnings.push(`文件中颜色表有 ${palette.length} 项，针迹段有 ${decoded.colorChanges + 1} 个颜色段；超出部分将循环使用颜色表。`);
  }
  return {
    format,
    label: decoded.label,
    stitches: decoded.stitches,
    palette,
    colorBlockCount: decoded.colorChanges + 1,
    stitchCount: decoded.stitches.filter((stitch) => stitch.kind === 'stitch').length,
    widthMm: bounds.width,
    heightMm: bounds.height,
    warnings,
  };
}

// ---------- EXP ----------

function parseExpImport(bytes: Uint8Array): ParsedEmbroideryFile {
  const stitches: MachineStitch[] = [];
  const warnings: string[] = [];
  let x = 0;
  let y = 0;
  let index = 0;
  let colorChanges = 0;
  while (index < bytes.length) {
    if (index + 1 >= bytes.length) {
      warnings.push('EXP 文件末尾存在不完整的针迹记录，已忽略。');
      break;
    }
    const b0 = bytes[index]!;
    if (b0 !== 0x80) {
      const b1 = bytes[index + 1]!;
      x += signed8(b0);
      y -= signed8(b1);
      index += 2;
      stitches.push({ x: x / 10, y: y / 10, kind: 'stitch' });
      continue;
    }
    if (index + 3 >= bytes.length) {
      warnings.push('EXP 文件末尾存在不完整的命令记录，已忽略。');
      break;
    }
    const command = bytes[index + 1]!;
    const px = signed8(bytes[index + 2]!);
    const py = signed8(bytes[index + 3]!);
    if (command === 0x80) {
      // 80 80 07 00 — trim; parameters are not a move.
      stitches.push({ x: x / 10, y: y / 10, kind: 'trim' });
    } else if (command === 0x01) {
      colorChanges += 1;
      stitches.push({ x: x / 10, y: y / 10, kind: 'color-change' });
    } else if (command === 0x02 || command === 0x04) {
      x += px;
      y -= py;
      stitches.push({ x: x / 10, y: y / 10, kind: 'jump' });
    } else {
      warnings.push(`EXP 未知命令 0x${command.toString(16)}，已按跳针处理。`);
      x += px;
      y -= py;
      stitches.push({ x: x / 10, y: y / 10, kind: 'jump' });
    }
    index += 4;
  }
  stitches.push({ x: x / 10, y: y / 10, kind: 'end' });
  const bounds = machineBounds(stitches);
  return {
    format: 'exp',
    label: '',
    stitches,
    palette: [],
    colorBlockCount: colorChanges + 1,
    stitchCount: stitches.filter((stitch) => stitch.kind === 'stitch').length,
    widthMm: bounds.width,
    heightMm: bounds.height,
    warnings,
  };
}

// ---------- JEF ----------

function parseJefImport(bytes: Uint8Array): ParsedEmbroideryFile {
  if (bytes.length < 116) throw new Error('JEF 文件过短，缺少 116 字节文件头。');
  const stitchOffset = u32le(bytes, 0);
  const colorCount = Math.min(512, u32le(bytes, 24));
  const warnings: string[] = [];
  if (stitchOffset < 116 || stitchOffset >= bytes.length) throw new Error('JEF 文件头里的针迹偏移无效。');
  const colorIndices: number[] = [];
  for (let index = 0; index < colorCount; index += 1) {
    const value = u32le(bytes, 116 + index * 4);
    colorIndices.push(value === 0 ? 0 : Math.abs(value | 0));
  }
  const palette = colorIndices.length > 0
    ? colorIndices.map((raw) => {
        if (raw === 0) return machineBlockColor([], 0);
        const index = ((raw - 1) % (JEF_PALETTE.length - 1)) + 1;
        return JEF_PALETTE[index] ?? '#000000';
      })
    : [machineBlockColor([], 0)];
  const stitches: MachineStitch[] = [];
  let x = 0;
  let y = 0;
  let index = stitchOffset;
  let colorChanges = 0;
  while (index + 1 < bytes.length) {
    const b0 = bytes[index]!;
    if (b0 !== 0x80) {
      const b1 = bytes[index + 1]!;
      x += signed8(b0);
      y -= signed8(b1);
      index += 2;
      stitches.push({ x: x / 10, y: y / 10, kind: 'stitch' });
      continue;
    }
    const command = bytes[index + 1]!;
    if (command === 0x10) {
      stitches.push({ x: x / 10, y: y / 10, kind: 'end' });
      break;
    }
    if (index + 3 >= bytes.length) {
      warnings.push('JEF 针迹流末尾存在不完整的命令记录，已忽略。');
      break;
    }
    const dx = signed8(bytes[index + 2]!);
    const dy = signed8(bytes[index + 3]!);
    index += 4;
    if (command === 0x02) {
      x += dx;
      y -= dy;
      stitches.push({ x: x / 10, y: y / 10, kind: 'jump' });
    } else if (command === 0x01) {
      x += dx;
      y -= dy;
      colorChanges += 1;
      stitches.push({ x: x / 10, y: y / 10, kind: 'color-change' });
    } else {
      warnings.push(`JEF 未知控制命令 0x${command.toString(16)}，已忽略。`);
    }
  }
  const bounds = machineBounds(stitches);
  return {
    format: 'jef',
    label: '',
    stitches,
    palette,
    colorBlockCount: colorChanges + 1,
    stitchCount: stitches.filter((stitch) => stitch.kind === 'stitch').length,
    widthMm: bounds.width,
    heightMm: bounds.height,
    warnings,
  };
}

// ---------- conversion to editable run objects ----------

export type MachineObjectConversionOptions = {
  canvasWidthMm: number;
  canvasHeightMm: number;
  marginMm?: number;
  sourceName?: string;
  startZOrder?: number;
};

type MachineStreamConversionInput = {
  format: EmbroideryFileFormat;
  label: string;
  stitches: readonly MachineStitch[];
  palette: readonly string[];
  warnings: readonly string[];
  colorBlockCount: number;
  widthMm: number;
  heightMm: number;
  documentId?: string;
  sourceAssetId?: string;
  sourceFileName?: string;
};

function buildConversionLossInfo(counts: {
  normalStitches: number;
  jumpCount: number;
  trimCount: number;
  colorChangeCount: number;
  stopCount: number;
}): MachineConversionLoss[] {
  const eventCount = counts.jumpCount + counts.trimCount + counts.colorChangeCount + counts.stopCount;
  return [
    {
      code: 'original-stitch-type-not-preserved',
      message: '原始机器针法类型（填充/缎面/平针等）统一转换为可编辑的开放平针路径。',
    },
    {
      code: 'machine-events-not-editable',
      message: `原始跳针 ${counts.jumpCount}、剪线 ${counts.trimCount}、换色 ${counts.colorChangeCount}、停机 ${counts.stopCount} 仅作为路径分段边界，不保留为可编辑机器事件。`,
      count: eventCount,
    },
    {
      code: 'coordinates-fit-and-rounded',
      message: '原始坐标被等比缩放并居中到画布，输出节点坐标四舍五入到 0.001 mm。',
      count: counts.normalStitches,
    },
    {
      code: 'stitch-density-resampled',
      message: '重新制版时按当前平针针长重新采样；精确针长与逐针坐标仅保存在原始机器文档中。',
      count: counts.normalStitches,
    },
  ];
}

function convertMachineStream(
  input: MachineStreamConversionInput,
  options: MachineObjectConversionOptions,
): EmbroideryImportResult {
  const canvasWidth = Math.max(20, options.canvasWidthMm);
  const canvasHeight = Math.max(20, options.canvasHeightMm);
  const margin = Math.max(0, options.marginMm ?? 4);
  const warnings = [...input.warnings];
  const segments: MachineColorSegment[] = buildMachineColorSegments(input.stitches, input.palette);
  type Block = { colorIndex: number; segmentIndex: number; runs: Vec2[][] };
  const blocks: Block[] = [];
  let currentRuns: Vec2[][] = [];
  let currentRun: Vec2[] = [];
  let blockIndex = 0;
  let last: Vec2 = { x: 0, y: 0 };
  let normalStitches = 0;
  let jumpCount = 0;
  let trimCount = 0;
  let colorChanges = 0;
  let colorChangeCount = 0;
  let stopCount = 0;

  const flushRun = (): void => {
    if (currentRun.length >= 2) {
      // Drop repeated consecutive points so the SVG/engine path stays compact.
      const cleaned: Vec2[] = [currentRun[0]!];
      for (let index = 1; index < currentRun.length; index += 1) {
        const point = currentRun[index]!;
        const previous = cleaned[cleaned.length - 1]!;
        if (Math.abs(point.x - previous.x) > 1e-6 || Math.abs(point.y - previous.y) > 1e-6) cleaned.push(point);
      }
      if (cleaned.length >= 2) currentRuns.push(cleaned);
    }
    currentRun = [];
  };
  const flushBlock = (): void => {
    flushRun();
    if (currentRuns.length > 0) blocks.push({ colorIndex: blockIndex, segmentIndex: blockIndex, runs: currentRuns });
    currentRuns = [];
  };
  for (const stitch of input.stitches) {
    if (stitch.kind === 'stitch') {
      normalStitches += 1;
      if (currentRun.length === 0) currentRun.push({ x: last.x, y: last.y });
      const point = { x: stitch.x, y: stitch.y };
      currentRun.push(point);
      last = point;
    } else if (stitch.kind === 'jump') {
      jumpCount += 1;
      flushRun();
      last = { x: stitch.x, y: stitch.y };
    } else if (stitch.kind === 'trim') {
      trimCount += 1;
      flushRun();
    } else if (stitch.kind === 'color-change' || stitch.kind === 'stop') {
      colorChanges += 1;
      if (stitch.kind === 'color-change') colorChangeCount += 1;
      else stopCount += 1;
      flushBlock();
      blockIndex += 1;
    } else if (stitch.kind === 'end') {
      flushBlock();
    }
  }
  flushBlock();
  if (blocks.length === 0) {
    return {
      objects: [],
      warnings: [...warnings, '文件中没有可转换的针迹运行。'],
      colorBlocks: 0,
      colorChanges,
      normalStitches,
      jumpCount,
      trimCount,
      widthMm: input.widthMm,
      heightMm: input.heightMm,
      palette: [...input.palette],
    };
  }
  const bounds = machineBounds(blocks.flatMap((block) => block.runs.flatMap((run) => run.map((point) => ({ x: point.x, y: point.y, kind: 'stitch' as const })))));
  const scale = Math.min(
    1,
    Math.max(0.01, Math.min((canvasWidth - margin * 2) / Math.max(0.01, bounds.width), (canvasHeight - margin * 2) / Math.max(0.01, bounds.height))),
  );
  const offsetX = (canvasWidth - bounds.width * scale) / 2 - bounds.minX * scale;
  const offsetY = (canvasHeight - bounds.height * scale) / 2 - bounds.minY * scale;
  const lossInfo = buildConversionLossInfo({ normalStitches, jumpCount, trimCount, colorChangeCount, stopCount });
  const convertedAt = new Date().toISOString();
  const machineProvenance =
    input.documentId && input.sourceAssetId && input.sourceFileName
      ? {
          documentId: input.documentId,
          sourceAssetId: input.sourceAssetId,
          sourceFileName: input.sourceFileName,
          sourceFormat: input.format,
        }
      : null;
  const objects: PathObject[] = [];
  const baseName = (options.sourceName ?? input.label ?? input.format.toUpperCase()).trim() || input.format.toUpperCase();
  blocks.forEach((block, index) => {
    const color = machineBlockColor(input.palette, block.colorIndex);
    const rings = block.runs.map((run) => run.map((point) => ({
      x: Math.round((point.x * scale + offsetX) * 1000) / 1000,
      y: Math.round((point.y * scale + offsetY) * 1000) / 1000,
    })));
    const object = createPathObject({
      name: `${baseName} · 色 ${index + 1}`,
      rings,
      fillColor: color,
      sourceRef: machineProvenance
        ? {
            kind: 'machine-embroidery',
            assetId: machineProvenance.sourceAssetId,
            machineDocumentId: machineProvenance.documentId,
            format: machineProvenance.sourceFormat,
            fileName: machineProvenance.sourceFileName,
            colorSegmentIndex: block.segmentIndex,
          }
        : { kind: 'manual', tool: `import-${input.format}` },
      zOrder: (options.startZOrder ?? 0) + index,
    });
    object.openContours = true;
    if (machineProvenance) {
      const segment = segments[block.segmentIndex];
      const conversion: MachineConversionInfo = {
        documentId: machineProvenance.documentId,
        sourceAssetId: machineProvenance.sourceAssetId,
        sourceFileName: machineProvenance.sourceFileName,
        sourceFormat: machineProvenance.sourceFormat,
        method: MACHINE_CONVERSION_METHOD,
        toolVersion: MACHINE_CONVERSION_TOOL_VERSION,
        convertedAt,
        colorSegmentIndex: block.segmentIndex,
        sourceStitchRange: segment
          ? { startStitch: segment.startStitch, endStitch: segment.endStitch }
          : { startStitch: 0, endStitch: input.stitches.length },
        sourceNormalStitches: segment?.normalStitches ?? normalStitches,
        outputPointCount: rings.reduce((sum, ring) => sum + ring.length, 0),
        lossInfo: lossInfo.map((item) => ({ ...item })),
      };
      object.machineConversion = conversion;
    }
    objects.push(object);
  });
  if (objects.length === 0) warnings.push('转换后没有得到可编辑的连续针迹对象。');
  return {
    objects,
    warnings,
    colorBlocks: input.colorBlockCount,
    colorChanges,
    normalStitches,
    jumpCount,
    trimCount,
    widthMm: bounds.width * scale,
    heightMm: bounds.height * scale,
    palette: input.palette.length > 0 ? [...input.palette] : objects.map((object) => object.fillColor),
    previewSvg: embroideryPreviewSvg(objects, canvasWidth, canvasHeight),
    ...(machineProvenance
      ? {
          conversion: {
            method: MACHINE_CONVERSION_METHOD,
            toolVersion: MACHINE_CONVERSION_TOOL_VERSION,
            lossInfo,
          },
        }
      : {}),
  };
}

/**
 * Convert a parsed machine stitch stream into editable vector paths. Each
 * colour block becomes one path object whose rings are open stitch runs.
 * This legacy entry point keeps its original sourceRef shape; use
 * convertMachineDocumentToObjects for full raw-file provenance.
 */
export function convertEmbroideryToObjects(
  parsed: ParsedEmbroideryFile,
  options: MachineObjectConversionOptions,
): EmbroideryImportResult {
  return convertMachineStream(
    {
      format: parsed.format,
      label: parsed.label,
      stitches: parsed.stitches,
      palette: parsed.palette,
      warnings: parsed.warnings,
      colorBlockCount: parsed.colorBlockCount,
      widthMm: parsed.widthMm,
      heightMm: parsed.heightMm,
    },
    options,
  );
}

/**
 * Explicit conversion step: turns a stored ImportedMachineDocument into
 * editable open-running PathObjects. The raw document is never mutated and
 * the preview of raw stitches is a separate operation.
 */
export function convertMachineDocumentToObjects(
  document: ImportedMachineDocument,
  options: MachineObjectConversionOptions,
): EmbroideryImportResult {
  return convertMachineStream(
    {
      format: document.format,
      label: document.label,
      stitches: document.stitches,
      palette: document.palette,
      warnings: document.warnings,
      colorBlockCount: document.statistics.colorBlockCount,
      widthMm: document.statistics.widthMm,
      heightMm: document.statistics.heightMm,
      documentId: document.id,
      sourceAssetId: document.sourceAssetId,
      sourceFileName: document.sourceFileName,
    },
    options,
  );
}

/** Small self-contained preview for the source thumb/list (stroke-only runs). */
export function embroideryPreviewSvg(objects: readonly PathObject[], widthMm: number, heightMm: number): string {
  const escapes = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const paths = objects.map((object) => {
    const d = object.rings.map((ring) => {
      if (ring.length === 0) return '';
      const head = `M${ring[0]!.x.toFixed(2)} ${ring[0]!.y.toFixed(2)}`;
      return `${head} ${ring.slice(1).map((point) => `L${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(' ')}`;
    }).join(' ');
    const color = object.fillColor || '#111111';
    return `<path d="${escapes(d)}" fill="none" stroke="${escapes(color)}" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${widthMm} ${heightMm}"><rect width="${widthMm}" height="${heightMm}" fill="#f3eee5"/>${paths}</svg>`;
}

/** Decode base64 (shared by renderer import paths). */
export function decodeBase64ToBytes(base64: string): Uint8Array {
  const clean = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const binary = typeof atob === 'function' ? atob(clean) : Buffer.from(clean, 'base64').toString('binary');
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
