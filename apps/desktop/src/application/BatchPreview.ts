import { decodeDstRecord, DST_HEADER_SIZE, dstToMm } from '@aemb/core';
import type { generateName } from './NameBatch';

export type BatchResult = Awaited<ReturnType<typeof generateName>>;

/** Preserve original line locations for correction, even around blank or repeated names. */
export function rosterLines(input: string) {
  const entries: { name: string; line: number; offset: number }[] = [];
  let line = 0;
  for (const match of input.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    const name = match[0].trim();
    line++;
    if (name) entries.push({ name, line, offset: match.index! + match[0].indexOf(name) });
  }
  return entries;
}

type Segment = (thread: string, fromX: number, fromY: number, toX: number, toY: number) => void;

/** Read the selected DST only. Use the template's color and role runs because
 * DST discards both. Index runs by landings, never by split jump records. */
export function readBatchPreview({ bytes, previewColors }: BatchResult, draw?: Segment) {
  let x = 0, y = 0, start = 0, normal = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let offset = DST_HEADER_SIZE; offset + 2 < bytes.length; offset += 3) {
    const record = decodeDstRecord(bytes.subarray(offset, offset + 3));
    if (record.flags === 'end') break;
    const previousX = x, previousY = y;
    x += record.x;
    y -= record.y;
    if (record.flags !== 'stitch') continue;
    while (start + 1 < previewColors.length && previewColors[start + 1]!.start <= normal) start++;
    const run = previewColors[start]!;
    if (draw && !run.underlay && (record.x || record.y)) {
      draw(run.threadColorId, dstToMm(previousX), dstToMm(previousY), dstToMm(x), dstToMm(y));
    }
    normal++;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { left: dstToMm(minX), top: dstToMm(minY), width: dstToMm(maxX - minX), height: dstToMm(maxY - minY) };
}
