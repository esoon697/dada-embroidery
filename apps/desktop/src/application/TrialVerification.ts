import {
  DST_HEADER_SIZE, DST_MAX_DELTA, decodeDstRecord, mmToDst, parseDstHeader,
  type Stitch,
} from '@aemb/core';

/**
 * Additional trial-only check after verifyDstRoundTrip. Compare actual machine
 * movements, before decodeDst folds three jump records into a single trim.
 * The first divergence invalidates all later absolute positions.
 */
export function verifyTrialPath(bytes: Uint8Array, stitches: readonly Stitch[]): string[] {
  const header = parseDstHeader(bytes);
  if (!header || bytes.length < DST_HEADER_SIZE + 3 || (bytes.length - DST_HEADER_SIZE) % 3) {
    return ['试绣 DST 文件头或记录不完整。'];
  }
  if (stitches.at(-1)?.kind !== 'end') return ['试绣针迹缺少末尾结束指令。'];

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
    const at = `试绣第 ${index + 1} 条`;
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
    if (stitch.kind === 'normal') {
      if (distance > DST_MAX_DELTA) return [`${at}普通针超出 DST 单步范围，会变成跳针。`];
      const previous = stitches[index - 1]?.kind;
      if (previous !== 'normal' && (previous !== 'jump' || distance !== 0)) {
        return [`${at}起针前缺少到达落针位置的跳针。`];
      }
      if (!move('stitch', tx, ty)) return [`${at}普通针位置或指令与回读不符。`];
      normal++;
    } else if (stitch.kind === 'jump') {
      // The local encoder interpolates from the original start of a long jump.
      // A zero-distance jump is still a real record and must survive the cut.
      const steps = Math.max(1, Math.ceil(distance / DST_MAX_DELTA));
      const startX = x, startY = y;
      for (let step = 1; step <= steps; step++) {
        const px = step === steps ? tx : startX + Math.round(dx * step / steps);
        const py = step === steps ? ty : startY + Math.round(dy * step / steps);
        if (!move('jump', px, py)) return [`${at}跳针路径与回读不符。`];
      }
    } else return [`${at}指令不受支持。`];
  }
  if (offset !== bytes.length) return ['试绣 DST 结束指令之后仍有记录。'];
  if (!normal) return ['试绣区域没有普通针。'];
  if (header.stitchCount !== normal || header.colorChanges !== changes ||
      header.endPoint.x !== x || header.endPoint.y !== y ||
      header.bounds.minX !== minX || header.bounds.minY !== minY ||
      header.bounds.maxX !== maxX || header.bounds.maxY !== maxY) {
    return ['试绣 DST 文件头的针数、换色、终点或移动范围与回读不符。'];
  }
  return [];
}
