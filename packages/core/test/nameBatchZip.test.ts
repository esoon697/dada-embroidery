import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import {
  batchFileName, buildNameBatchZip, DST_HEADER_SIZE, encodeDst, type NameBatchEntry,
} from '../src/index.js';

function entry(name = '小明'): NameBatchEntry {
  const bytes = encodeDst([
    { kind: 'jump', x: 30, y: 25 }, { kind: 'normal', x: 31, y: 24 },
    { kind: 'trim', x: 31, y: 24 }, { kind: 'color-change', x: 31, y: 24 },
    { kind: 'normal', x: 30, y: 25 }, { kind: 'stop', x: 30, y: 25 },
  ]);
  return { name, bytes, warnings: [] };
}

describe('name batch ZIP', () => {
  it('associates the optional design reference with the right file without changing the DST', () => {
    const item = { ...entry(), reference: '1234-ABCD-EF50' };
    const files = unzipSync(buildNameBatchZip([item, entry('小张')]));
    expect(files['001-小明.dst']).toEqual(item.bytes);
    expect(strFromU8(files['生产清单.txt']!)).toContain('绣版号　1234-ABCD-EF50\r\n\r\n002-小张.dst');
    expect(() => buildNameBatchZip([{ ...item, reference: item.reference + '\n误导信息' }])).toThrow('绣版号');
  });
  it('keeps duplicates, DST bytes, decoded needle counts and plain UTF-8 warnings in list order', () => {
    const first = entry();
    const second = { ...entry(), warnings: ['请先试绣', '过细\r\n=1+1\u202e'] };
    const third = { ...entry('=1+1'), bytes: encodeDst([{ kind: 'normal', x: 1, y: 1 }]) };
    const files = unzipSync(buildNameBatchZip([first, second, third]));
    expect(Object.keys(files)).toEqual(['001-小明.dst', '002-小明.dst', '003-=1+1.dst', '生产清单.txt']);
    expect(files['001-小明.dst']).toEqual(first.bytes);
    expect(files['002-小明.dst']).toEqual(second.bytes);
    expect(files['003-=1+1.dst']).toEqual(third.bytes);
    const text = strFromU8(files['生产清单.txt']!);
    expect(text).toContain('002-小明.dst\r\n姓名　小明\r\n针数　2\r\n警告　请先试绣\r\n警告　过细 =1+1');
    expect(text).toContain('003-=1+1.dst\r\n姓名　=1+1\r\n针数　1');
    expect(text).not.toMatch(/^=|\u202e/m);
  });

  it('creates only safe, flat, numbered filenames through the hundredth item', () => {
    const names = ['../A', '..\\C:\\foo', '/root', 'a:stream', 'CON', 'NUL.', '*?"<>|', ' . ', '𠮷'.repeat(32)];
    for (const [i, name] of names.entries()) {
      const file = batchFileName(i, name);
      expect(file).toMatch(/^\d{3}-[^\\/:*?"<>|]+\.dst$/);
      expect(file).not.toContain('..');
    }
    const files = unzipSync(buildNameBatchZip(Array.from({ length: 100 }, () => entry())));
    expect(Object.keys(files)).toHaveLength(101);
    expect(files['100-小明.dst']).toEqual(entry().bytes);
  });

  it('rejects invalid counts, names, warning payloads and oversized files', () => {
    for (const bad of ['', ' ', '分\n行', '\0', '\u202eabc', '\u2066abc', '\ud800', '甲'.repeat(33)]) {
      expect(() => buildNameBatchZip([entry(bad)])).toThrow('姓名');
    }
    for (const index of [-1, 0.1, 100, NaN]) expect(() => batchFileName(index, 'A')).toThrow();
    expect(() => buildNameBatchZip([])).toThrow('100');
    expect(() => buildNameBatchZip(Array(101).fill(entry()))).toThrow('100');
    expect(() => buildNameBatchZip([{ ...entry(), warnings: ['a'.repeat(1025)] }])).toThrow('警告');
    expect(() => buildNameBatchZip([{ ...entry(), bytes: new Uint8Array(4 * 1024 * 1024 + 1) }])).toThrow('4 MiB');
    const large = { ...entry(), bytes: new Uint8Array(4 * 1024 * 1024) };
    expect(() => buildNameBatchZip(Array(9).fill(large))).toThrow('32 MiB');
  });

  it('rejects the entire archive on a corrupt or empty member and identifies the failing filename', () => {
    const damaged = [
      encodeDst([]), entry().bytes.slice(0, -1), entry().bytes.slice(0, -3),
      new Uint8Array([...entry().bytes, 0, 0, 0xf3]),
    ];
    for (const offset of [0, DST_HEADER_SIZE, DST_HEADER_SIZE + 1, DST_HEADER_SIZE + 2]) {
      const { bytes } = entry();
      bytes[offset] ^= 1;
      damaged.push(bytes);
    }
    const { bytes } = entry();
    bytes.set([0, 0, 0xf3], DST_HEADER_SIZE);
    damaged.push(bytes);
    for (const bad of damaged) {
      expect(() => buildNameBatchZip([entry(), { ...entry('第二份'), bytes: bad }])).toThrow('002-第二份.dst');
    }
  });

  it('rejects swapped generated names and missing zero-valued header fields', () => {
    const numbered = (n: number) => ({
      ...entry(), bytes: encodeDst([{ x: 1, y: 1, kind: 'normal' }], { name: 'NAME-00' + n }),
    });
    expect(() => buildNameBatchZip([numbered(1), numbered(2)])).not.toThrow();
    expect(() => buildNameBatchZip([numbered(2), numbered(1)])).toThrow('序号');
    expect(() => buildNameBatchZip([numbered(1), numbered(1)])).toThrow('002-小明.dst');
    for (const key of ['-X:', '+Y:', 'MX:', 'PD:', '\x1a']) {
      const item = numbered(1);
      const offset = new TextDecoder().decode(item.bytes.slice(0, DST_HEADER_SIZE)).indexOf(key);
      expect(offset).toBeGreaterThan(0);
      item.bytes[offset] = 0x21;
      expect(() => buildNameBatchZip([item])).toThrow('文件头');
    }
  });
});
