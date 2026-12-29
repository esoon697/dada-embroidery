import { strToU8, zipSync } from 'fflate';
import { decodeDstRecord, DST_HEADER_SIZE, DST_HEADER_TEMPLATE, parseDstHeader } from './dst.js';

export type NameBatchEntry = { name: string; bytes: Uint8Array; warnings: string[]; reference?: string };

const maxEntries = 100;
const MiB = 1024 * 1024;
const unsafeText = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u;

/** The ordinal also disambiguates repeated names and Windows device names. */
export function batchFileName(index: number, name: string): string {
  if (!Number.isInteger(index) || index < 0 || index >= maxEntries) {
    throw new Error('批量绣字序号应在 1 至 100 之间。');
  }
  if (typeof name !== 'string' || name.length > 64 || !name.trim() ||
      Array.from(name).length > 32 || unsafeText.test(name)) {
    throw new Error('第 ' + (index + 1) + ' 个姓名应为 1 至 32 个字，不能包含控制字符。');
  }
  const safe = name.trim().normalize('NFC').replace(/[\\/:*?"<>|]+|\.{2,}/g, '_').replace(/^[. ]+|[. ]+$/g, '');
  return String(index + 1).padStart(3, '0') + '-' + (safe || '_') + '.dst';
}

// parseDstHeader tolerates missing or garbled fields in imported files by
// returning zero. Batch members are produced by our encoder and have all fields.
function completeHeader(raw: string): boolean {
  const lines = raw.split('\r');
  if (raw.length >= DST_HEADER_SIZE || lines.pop() !== '' || lines.length !== DST_HEADER_TEMPLATE.length) return false;
  return DST_HEADER_TEMPLATE.every((key, index) => {
    const line = lines[index]!;
    if (!line.startsWith(key + ':')) return false;
    const value = line.slice(3);
    if (key === 'LA') return /^[\x20-\x7e]{16}$/.test(value) && !!value.trim();
    if (key === 'PD') return value === '******';
    if (key === 'MX' || key === 'MY') return /^\+ *0$/.test(value);
    return key === 'AX' || key === 'AY' ? /^[+-] *\d+$/.test(value) : /^ *\d+$/.test(value);
  });
}

// The batch contains application-generated DSTs. Decode records one at a time
// so checking a large file does not allocate another complete stitch document.
function checkDst(bytes: Uint8Array, file: string): number {
  const header = parseDstHeader(bytes);
  if (!header || !completeHeader(header.raw) ||
      bytes.length < DST_HEADER_SIZE + 6 || (bytes.length - DST_HEADER_SIZE) % 3 !== 0 ||
      bytes[bytes.length - 1] !== 0xf3) {
    throw new Error(file + ' 的 DST 文件头、记录或结束指令不完整。');
  }
  if (/^NAME-\d{3}$/.test(header.name) && header.name !== 'NAME-' + file.slice(0, 3)) {
    throw new Error(file + ' 的 DST 序号与名单不符，请重新制版。');
  }
  let normal = 0, changes = 0;
  let x = 0, y = 0, minX = 0, minY = 0, maxX = 0, maxY = 0;
  for (let i = DST_HEADER_SIZE; i < bytes.length; i += 3) {
    const a = bytes[i]!, b = bytes[i + 1]!, flag = bytes[i + 2]!;
    if (flag === 0 || flag === 0xc3 || flag === 0xf3) {
      if (a || b || (flag === 0xf3 && i + 3 !== bytes.length)) {
        throw new Error(file + ' 含无效的停机、换色或结束指令。');
      }
      if (flag === 0xc3) changes++;
      continue;
    }
    // Exclude reserved control bits and contradictory displacement signs.
    if ((flag & 0x43) !== 3 || (a & (a >> 1) & 0x55) || (b & (b >> 1) & 0x55) ||
        (flag & (flag >> 1) & 0x14)) {
      throw new Error(file + ' 含无效的 DST 移动指令。');
    }
    const record = decodeDstRecord(bytes.subarray(i, i + 3));
    if (record.flags === 'stitch') normal++;
    x += record.x;
    y += record.y;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  if (!normal || normal !== header.stitchCount || changes !== header.colorChanges ||
      header.endPoint.x !== x || header.endPoint.y !== y ||
      header.bounds.minX !== minX || header.bounds.maxX !== maxX ||
      header.bounds.minY !== minY || header.bounds.maxY !== maxY) {
    throw new Error(file + ' 没有普通针，或针数、换色、终点、移动范围与 DST 文件头不符。');
  }
  return normal;
}

export function buildNameBatchZip(entries: NameBatchEntry[]): Uint8Array {
  if (!Array.isArray(entries) || !entries.length || entries.length > maxEntries) {
    throw new Error('每批应包含 1 至 100 个姓名。');
  }
  // Reject oversized IPC payloads before decoding or compressing any member.
  let size = 0;
  for (const [index, entry] of entries.entries()) {
    if (!(entry?.bytes instanceof Uint8Array) || entry.bytes.length > 4 * MiB) {
      throw new Error('第 ' + (index + 1) + ' 份需要有效的 DST 文件，单个文件不能超过 4 MiB。');
    }
    size += entry.bytes.length;
    if (size > 32 * MiB) throw new Error('整批 DST 文件不能超过 32 MiB，请分批导出。');
  }
  const files: Record<string, Uint8Array> = {};
  const manifest = ['批量姓名贴生产清单', '共 ' + entries.length + ' 份 DST 文件，针数按普通针统计。'];
  for (const [index, { name, bytes, warnings, reference }] of entries.entries()) {
    const file = batchFileName(index, name);
    const count = checkDst(bytes, file);
    files[file] = bytes;
    manifest.push('', file, '姓名　' + name, '针数　' + count);
    if (reference !== undefined) {
      if (typeof reference !== 'string' || !/^[0-9A-F]{4}(-[0-9A-F]{4}){2}$/.test(reference)) {
        throw new Error(file + ' 的绣版号无效，请重新制版。');
      }
      manifest.push('绣版号　' + reference);
    }
    if (!Array.isArray(warnings) || warnings.length > 100) throw new Error(file + ' 的警告列表无效或过长。');
    let length = 0;
    for (const warning of warnings) {
      if (typeof warning !== 'string' || warning.length > 1024 || length + warning.length > 8192) {
        throw new Error(file + ' 的警告内容无效或过长。');
      }
      length += warning.length;
      manifest.push('警告　' + warning.replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]+/gu, ' ').trim());
    }
  }
  files['生产清单.txt'] = strToU8(manifest.join('\r\n') + '\r\n');
  return zipSync(files, { level: 1 });
}
