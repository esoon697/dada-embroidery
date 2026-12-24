import { fnv1a64, newId } from './ids.js';
import type { ColorBlock, Stitch } from './stitch.js';
import type {
  ImportedMachineDocument,
  MachineColorSegment,
  MachineColorSegmentStart,
  MachineDocumentPreviewOptions,
  MachineImportStatistics,
  MachineStitch,
  ParsedEmbroideryFile,
} from './machineTypes.js';
import {
  MACHINE_DOCUMENT_SCHEMA_VERSION,
  MACHINE_PARSER_ID,
  MACHINE_PARSER_VERSION,
} from './machineTypes.js';

/** Fallback palette used when a machine format carries no colour information (DST/EXP). */
export const DEFAULT_MACHINE_BLOCK_PALETTE: readonly string[] = [
  '#111111', '#ed171f', '#0a55a3', '#feba35', '#00673e', '#6a1c8a', '#e8a900', '#008777',
];

export function machineBlockColor(palette: readonly string[], index: number): string {
  if (palette.length === 0) {
    return DEFAULT_MACHINE_BLOCK_PALETTE[Math.abs(index) % DEFAULT_MACHINE_BLOCK_PALETTE.length]!;
  }
  const picked = palette[Math.abs(index) % palette.length];
  return picked ?? DEFAULT_MACHINE_BLOCK_PALETTE[Math.abs(index) % DEFAULT_MACHINE_BLOCK_PALETTE.length]!;
}

/** Stable thread id for one raw machine color segment (matches machineDocumentToStitchData). */
export function machineDocumentThreadColorId(documentId: string, segmentIndex: number): string {
  return `machine:${documentId}:${segmentIndex}`;
}

/**
 * Project a raw imported machine document directly into the existing shared
 * stitch model. This is a representation mapping only: it preserves every
 * record, coordinate and event in original order and never resamples stitches
 * or runs a digitizing engine.
 */
export function machineDocumentToStitchData(
  document: ImportedMachineDocument,
  options: { offsetX?: number; offsetY?: number } = {},
): {
  stitches: Stitch[];
  colorBlocks: ColorBlock[];
} {
  const offsetX = options.offsetX ?? 0;
  const offsetY = options.offsetY ?? 0;
  const stitches: Stitch[] = document.stitches.map((stitch) => ({
    x: stitch.x + offsetX,
    y: stitch.y + offsetY,
    kind: stitch.kind === 'stitch' ? 'normal' : stitch.kind,
  }));
  const colorBlocks: ColorBlock[] = [];
  for (const segment of document.colorSegments) {
    const endStitch = segment.endStitch - 1;
    if (segment.startStitch < 0 || endStitch < segment.startStitch || endStitch >= stitches.length) continue;
    colorBlocks.push({
      index: colorBlocks.length,
      threadColorId: machineDocumentThreadColorId(document.id, segment.index),
      startStitch: segment.startStitch,
      endStitch,
      stitchCount: segment.normalStitches,
    });
  }
  return { stitches, colorBlocks };
}

export type MachineBounds = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
};

/**
 * Bounds of normal stitches (falling back to every record when there are no
 * normal stitches). This matches the coordinate frame used by conversion.
 */
export function machineBounds(stitches: readonly MachineStitch[]): MachineBounds {
  const normal = stitches.filter((stitch) => stitch.kind === 'stitch');
  const source = normal.length > 0 ? normal : stitches;
  if (source.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const stitch of source) {
    if (stitch.x < minX) minX = stitch.x;
    if (stitch.x > maxX) maxX = stitch.x;
    if (stitch.y < minY) minY = stitch.y;
    if (stitch.y > maxY) maxY = stitch.y;
  }
  return { minX, minY, maxX, maxY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
}

/**
 * Partition the raw machine stream into colour segments without dropping any
 * record. Color-change and stop records open the next segment, so they remain
 * the first record of that segment and every index is covered exactly once.
 */
export function buildMachineColorSegments(
  stitches: readonly MachineStitch[],
  palette: readonly string[],
): MachineColorSegment[] {
  const segments: MachineColorSegment[] = [];
  let segmentStart = 0;
  let paletteIndex = 0;
  let startedBy: MachineColorSegmentStart = 'start';

  const pushSegment = (endExclusive: number): void => {
    if (endExclusive <= segmentStart) return;
    let normalStitches = 0;
    let jumpCount = 0;
    let trimCount = 0;
    for (let index = segmentStart; index < endExclusive; index += 1) {
      const kind = stitches[index]!.kind;
      if (kind === 'stitch') normalStitches += 1;
      else if (kind === 'jump') jumpCount += 1;
      else if (kind === 'trim') trimCount += 1;
    }
    segments.push({
      index: segments.length,
      startStitch: segmentStart,
      endStitch: endExclusive,
      startedBy,
      paletteIndex,
      colorHex: machineBlockColor(palette, paletteIndex),
      normalStitches,
      jumpCount,
      trimCount,
      recordCount: endExclusive - segmentStart,
    });
  };

  for (let index = 0; index < stitches.length; index += 1) {
    const kind = stitches[index]!.kind;
    if (kind === 'color-change' || kind === 'stop') {
      pushSegment(index);
      segmentStart = index;
      paletteIndex += 1;
      startedBy = kind;
    }
  }
  pushSegment(stitches.length);
  return segments;
}

export function computeMachineStatistics(
  stitches: readonly MachineStitch[],
  colorSegments: readonly MachineColorSegment[],
): MachineImportStatistics {
  let normalStitches = 0;
  let jumpCount = 0;
  let trimCount = 0;
  let colorChangeCount = 0;
  let stopCount = 0;
  let endCount = 0;
  for (const stitch of stitches) {
    if (stitch.kind === 'stitch') normalStitches += 1;
    else if (stitch.kind === 'jump') jumpCount += 1;
    else if (stitch.kind === 'trim') trimCount += 1;
    else if (stitch.kind === 'color-change') colorChangeCount += 1;
    else if (stitch.kind === 'stop') stopCount += 1;
    else if (stitch.kind === 'end') endCount += 1;
  }
  const bounds = machineBounds(stitches);
  return {
    totalStitches: stitches.length,
    normalStitches,
    jumpCount,
    trimCount,
    colorChangeCount,
    stopCount,
    endCount,
    colorBlockCount: colorSegments.length,
    widthMm: bounds.width,
    heightMm: bounds.height,
  };
}

export function createImportedMachineDocument(input: {
  parsed: ParsedEmbroideryFile;
  bytes: Uint8Array;
  fileName: string;
  assetId: string;
  name?: string;
  now?: string;
  id?: string;
  parser?: { id: string; version: string };
}): ImportedMachineDocument {
  const normalizeZero = (value: number): number => (Object.is(value, -0) ? 0 : value);
  const stitches = input.parsed.stitches.map((stitch) => ({
    x: normalizeZero(stitch.x),
    y: normalizeZero(stitch.y),
    kind: stitch.kind,
  }));
  const palette = [...input.parsed.palette];
  const colorSegments = buildMachineColorSegments(stitches, palette);
  return {
    schemaVersion: MACHINE_DOCUMENT_SCHEMA_VERSION,
    id: input.id ?? newId('mdoc'),
    name: input.name ?? input.fileName,
    format: input.parsed.format,
    label: input.parsed.label,
    sourceAssetId: input.assetId,
    sourceFileName: input.fileName,
    sourceContentHash: fnv1a64(input.bytes),
    sourceByteLength: input.bytes.length,
    importedAt: input.now ?? new Date().toISOString(),
    parser: input.parser ?? { id: MACHINE_PARSER_ID, version: MACHINE_PARSER_VERSION },
    stitches,
    colorSegments,
    palette,
    statistics: computeMachineStatistics(stitches, colorSegments),
    warnings: [...input.parsed.warnings],
  };
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Pure raw-stitch preview. It reads ImportedMachineDocument.stitches directly
 * and never creates editable objects or runs conversion.
 */
export function machineDocumentPreviewSvg(
  document: ImportedMachineDocument,
  options: MachineDocumentPreviewOptions,
): string {
  const widthMm = Math.max(20, options.widthMm);
  const heightMm = Math.max(20, options.heightMm);
  const margin = Math.max(0, options.marginMm ?? 4);
  const bounds = machineBounds(document.stitches);
  const scale = Math.min(
    1,
    Math.max(
      0.01,
      Math.min(
        (widthMm - margin * 2) / Math.max(0.01, bounds.width),
        (heightMm - margin * 2) / Math.max(0.01, bounds.height),
      ),
    ),
  );
  const offsetX = (widthMm - bounds.width * scale) / 2 - bounds.minX * scale;
  const offsetY = (heightMm - bounds.height * scale) / 2 - bounds.minY * scale;
  const tx = (x: number): string => (x * scale + offsetX).toFixed(2);
  const ty = (y: number): string => (y * scale + offsetY).toFixed(2);

  type Run = { colorIndex: number; points: Array<{ x: number; y: number }> };
  const runs: Run[] = [];
  const jumps: Array<{ from: { x: number; y: number }; to: { x: number; y: number } }> = [];
  const trims: Array<{ x: number; y: number }> = [];
  const colorChanges: Array<{ x: number; y: number }> = [];
  const stops: Array<{ x: number; y: number }> = [];

  let colorIndex = 0;
  let last = { x: 0, y: 0 };
  let current: Run | null = null;
  const flushRun = (): void => {
    if (current && current.points.length >= 2) runs.push(current);
    current = null;
  };

  for (const stitch of document.stitches) {
    if (stitch.kind === 'stitch') {
      if (!current) current = { colorIndex, points: [{ x: last.x, y: last.y }] };
      const point = { x: stitch.x, y: stitch.y };
      current.points.push(point);
      last = point;
    } else if (stitch.kind === 'jump') {
      flushRun();
      const target = { x: stitch.x, y: stitch.y };
      if (Math.hypot(target.x - last.x, target.y - last.y) > 1e-6) jumps.push({ from: { ...last }, to: target });
      last = target;
    } else if (stitch.kind === 'trim') {
      flushRun();
      trims.push({ x: stitch.x, y: stitch.y });
      last = { x: stitch.x, y: stitch.y };
    } else if (stitch.kind === 'color-change' || stitch.kind === 'stop') {
      flushRun();
      if (stitch.kind === 'color-change') colorChanges.push({ x: stitch.x, y: stitch.y });
      else stops.push({ x: stitch.x, y: stitch.y });
      colorIndex += 1;
      last = { x: stitch.x, y: stitch.y };
    } else if (stitch.kind === 'end') {
      flushRun();
    }
  }
  flushRun();

  const pathElements = runs.map((run) => {
    const d = run.points.map((point, index) => `${index === 0 ? 'M' : 'L'}${tx(point.x)} ${ty(point.y)}`).join(' ');
    const color = machineBlockColor(document.palette, run.colorIndex);
    return `<path d="${d}" fill="none" stroke="${escapeXml(color)}" stroke-width="0.42" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join('');

  const jumpElements = jumps.map((jump) => (
    `<line x1="${tx(jump.from.x)}" y1="${ty(jump.from.y)}" x2="${tx(jump.to.x)}" y2="${ty(jump.to.y)}" stroke="#7a8a9a" stroke-width="0.16" stroke-dasharray="0.9 0.7"/>`
  )).join('');

  const trimElements = trims.map((trim) => (
    `<circle cx="${tx(trim.x)}" cy="${ty(trim.y)}" r="0.38" fill="none" stroke="#d97706" stroke-width="0.16" data-event="trim"/>`
  )).join('');

  const changeElements = colorChanges.map((change) => (
    `<circle cx="${tx(change.x)}" cy="${ty(change.y)}" r="0.55" fill="#f59e0b" stroke="#7c2d12" stroke-width="0.14" data-event="color-change"/>`
  )).join('');

  const stopElements = stops.map((stop) => (
    `<rect x="${(Number(tx(stop.x)) - 0.5).toFixed(2)}" y="${(Number(ty(stop.y)) - 0.5).toFixed(2)}" width="1" height="1" fill="#ef4444" stroke="#7f1d1d" stroke-width="0.14" data-event="stop"/>`
  )).join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${widthMm} ${heightMm}" data-machine-document-id="${escapeXml(document.id)}" data-machine-format="${escapeXml(document.format)}">`,
    `<rect width="${widthMm}" height="${heightMm}" fill="#f3eee5"/>`,
    jumpElements,
    pathElements,
    trimElements,
    changeElements,
    stopElements,
    '</svg>',
  ].join('');
}
