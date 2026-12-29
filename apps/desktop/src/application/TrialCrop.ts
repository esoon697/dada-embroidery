import { isStitchKind, type ColorBlock, type Stitch } from '@aemb/core';

export type TrialRect = { x: number; y: number; width: number; height: number };

// Match the editable stitch document's coordinate range. A huge finite
// displacement could otherwise generate an unbounded sequence of DST jumps.
function coordinate(value: number) {
  return Number.isFinite(value) && Math.abs(value) <= 100_000;
}

function validateBlocks(stitches: readonly Stitch[], blocks: readonly ColorBlock[]) {
  let end = -1;
  for (const [i, block] of blocks.entries()) {
    if (!block || block.index !== i || typeof block.threadColorId !== 'string' || !block.threadColorId.trim() ||
        !Number.isInteger(block.startStitch) || !Number.isInteger(block.endStitch) ||
        block.startStitch <= end || block.endStitch < block.startStitch || block.endStitch >= stitches.length) {
      throw new Error(`第 ${i + 1} 个色块的范围、顺序或线色无效，请检查原针迹。`);
    }
    end = block.endStitch;
    let count = 0;
    for (let j = block.startStitch; j <= end; j++) if (stitches[j]?.kind === 'normal') count++;
    if (count !== block.stitchCount) throw new Error(`第 ${i + 1} 个色块的普通针数与原针迹不符。`);
  }
}

/** Clip landings from the final machine stream, without redigitizing or interpolating. */
export function cropTrial(stitches: readonly Stitch[], blocks: readonly ColorBlock[], rect: TrialRect) {
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(coordinate) || rect.width <= 0 || rect.height <= 0) {
    throw new Error('试绣框位置或尺寸无效，请选择宽高大于零的区域。');
  }
  validateBlocks(stitches, blocks);
  const rows: Stitch[] = [];
  const colorBlocks: ColorBlock[] = [];
  let normal = 0, cuts = 0, isolated = 0, omittedChanges = 0;
  let blockIndex = 0;
  let previousThread: string | undefined;
  let lastKept = -1, lastNormal = -1, lastChange = -1, lastStop = -1;
  let outside = false;
  let ended = false;
  let run = 0;

  // A marker has no independent machine movement, even when its stored
  // coordinates are stale after a manual edit. Anchor it to the current point.
  function marker(kind: 'trim' | 'stop' | 'color-change' | 'end') {
    const point = rows[rows.length - 1];
    rows.push({ kind, x: point?.x ?? 0, y: point?.y ?? 0 });
  }

  // Each gap is scanned only once. An excursion outside the frame invalidates
  // its travel path, but must never erase the operator's pause commands.
  function startRun(index: number, x: number, y: number) {
    const reentry = outside && lastKept >= 0;
    if (reentry) {
      cuts++;
      marker('trim');
    }
    let trimmed = reentry;
    let beforeFirst = lastKept < 0;
    for (let i = lastKept + 1; i < index; i++) {
      const row = stitches[i];
      if (row.kind === 'normal') beforeFirst = false;
      if (row.kind === 'stop' && (lastKept >= 0 || beforeFirst || i > lastNormal)) marker('stop');
      if (row.kind === 'color-change' && lastKept >= 0 && i === lastChange) {
        marker('color-change');
        omittedChanges--;
      }
      if (!outside && row.kind === 'trim' && lastKept >= 0 && !trimmed) {
        marker('trim');
        trimmed = true;
      }
      if (!outside && row.kind === 'jump') rows.push(local(row));
    }
    const previous = rows[rows.length - 1];
    if (previous?.kind !== 'jump' || previous.x !== x || previous.y !== y) rows.push({ kind: 'jump', x, y });
    if (run === 1) isolated++;
    run = 0;
  }

  // Tolerate only floating-point noise at shared frame boundaries.
  function local(row: Stitch): Stitch {
    return { ...row, x: Math.max(0, Math.min(rect.width, row.x - rect.x)),
      y: Math.max(0, Math.min(rect.height, row.y - rect.y)) };
  }

  for (const [index, row] of stitches.entries()) {
    if (!row || !coordinate(row.x) || !coordinate(row.y)) throw new Error(`第 ${index + 1} 条针迹坐标无效。`);
    if (!isStitchKind(row.kind)) throw new Error(`第 ${index + 1} 条针迹指令无效。`);
    if (row.kind === 'end') { ended = true; continue; }
    if (ended) throw new Error('结束指令后还有针迹，请检查原针迹顺序。');
    if (row.kind === 'color-change') { lastChange = index; omittedChanges++; continue; }
    if (row.kind === 'stop') { lastStop = index; continue; }
    if (row.kind === 'trim') continue;
    const inside = row.x >= rect.x - 1e-9 && row.y >= rect.y - 1e-9 &&
      row.x <= rect.x + rect.width + 1e-9 && row.y <= rect.y + rect.height + 1e-9;
    if (!inside) outside = true;
    if (row.kind === 'jump') continue;

    // Both imported and generated plans use inclusive ranges, but commands
    // may belong to either neighboring block. Use the actual normal's index.
    while (blockIndex < blocks.length && blocks[blockIndex].endStitch < index) blockIndex++;
    const block = blocks[blockIndex];
    if (!block || block.startStitch > index) throw new Error(`第 ${index + 1} 条普通针缺少对应色块。`);
    const thread = block.threadColorId;
    if (previousThread && previousThread !== thread && Math.max(lastStop, lastChange) < lastNormal) {
      throw new Error(`第 ${index + 1} 条普通针变更了线色，但缺少换色或停机指令。`);
    }
    previousThread = thread;
    if (!inside) { lastNormal = index; continue; }

    const point = local(row);
    if (lastKept < 0 || index !== lastKept + 1) startRun(index, point.x, point.y);
    if (!colorBlocks.length || lastChange > lastKept || lastStop > lastKept) {
      const start = colorBlocks.length ? rows.length - 1 : 0;
      if (colorBlocks.length) colorBlocks[colorBlocks.length - 1].endStitch = start - 1;
      colorBlocks.push({ index: colorBlocks.length, threadColorId: thread, startStitch: start, endStitch: start, stitchCount: 0 });
    }
    rows.push(point);
    colorBlocks[colorBlocks.length - 1].stitchCount++;
    normal++;
    run++;
    lastNormal = lastKept = index;
    outside = false;
  }

  if (normal) {
    if (run === 1) isolated++;
    let trimmed = false;
    for (let i = lastNormal + 1; i < stitches.length; i++) {
      const kind = stitches[i].kind;
      if (kind === 'stop') marker('stop');
      if (kind === 'trim' && !trimmed) { marker('trim'); trimmed = true; }
    }
    marker('end');
    colorBlocks[colorBlocks.length - 1].endStitch = rows.length - 1;
  }
  return { stitches: rows, colorBlocks, normal, cuts, isolated, omittedChanges };
}
