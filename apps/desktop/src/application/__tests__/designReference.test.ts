import { describe, expect, it } from 'vitest';
import { decodeProject, encodeDst, encodeProject, type Stitch } from '@aemb/core';
import { createBlankProject } from '../../state/projectSlice';
import { compareReference, designReference } from '../DesignReference';
import { buildThreadSheet, threadSheetText } from '../ThreadSheet';
import { readBatchPreview, rosterLines } from '../BatchPreview';

function sample() {
  const project = createBlankProject('私有文件名');
  project.stitches = [
    { x: 42, y: 25, kind: 'jump' },
    { x: 43.1212, y: 25, kind: 'normal', role: 'underlay' },
    { x: 45, y: 27, kind: 'normal' },
    { x: 45, y: 27, kind: 'stop' },
    { x: 45, y: 27, kind: 'end' },
  ];
  project.embroidery.threadPalette = [{ id: 'a', name: '红', hex: '#b00', catalog: '' }];
  project.colorBlocks = [{ index: 0, threadColorId: 'a', startStitch: 0, endStitch: 4, stitchCount: 2 }];
  return project;
}

describe('design reference', () => {
  it('survives save, rename, ID churn and stock change and is included in copied instructions', () => {
    const source = sample();
    const ref = designReference(source);
    expect(ref).toMatch(/^[0-9A-F]{4}(-[0-9A-F]{4}){2}$/);
    const copy = decodeProject(encodeProject(source)).project;
    expect(designReference(copy)).toBe(ref);
    copy.manifest.name = '新名字';
    copy.stitches.forEach((s,i) => { s.id = 'other-' + i; s.sourceObjectId = 'object-B'; });
    copy.embroidery.threadPalette[0] = { id: 'b', name: '另一种红', hex: '#BB0000', catalog: '库存',
      assignment: { brand: 'A', code: '003', name: '红色', hex: '#CC0000', designHex: '#BB0000' } };
    copy.colorBlocks[0]!.threadColorId = 'b';
    const sheet = buildThreadSheet(copy);
    expect(sheet.reference).toBe(ref);
    expect(threadSheetText(sheet, '测试', '已核对')).toContain('绣版号 ' + ref);
  });

  it('separates coordinates, underlay, control events, palette and changes beyond the first page', () => {
    const project = sample();
    const ref = designReference(project);
    for (const change of [{ x: 45.1 }, { role: 'underlay' }, { kind: 'jump' }] satisfies Partial<Stitch>[]) {
      const copy = structuredClone(project);
      Object.assign(copy.stitches[2]!, change);
      expect(designReference(copy)).not.toBe(ref);
    }
    project.embroidery.threadPalette[0]!.hex = '#A00';
    expect(designReference(project)).not.toBe(ref);
    project.stitches = Array.from({ length: 4097 }, () => ({ x: 2, y: 2, kind: 'normal' }));
    const first = designReference(project);
    project.stitches[4096]!.x++;
    expect(designReference(project)).not.toBe(first);
  });

  it('accepts a pasted heading and full-width values, rejects incomplete codes', () => {
    const ref = 'ABCD-1234-EF56';
    expect(compareReference(' 绣版号：ａｂｃｄ 1234 ef56 ', ref)).toBe('match');
    expect(compareReference('abcd-1234-ef57', ref)).toBe('different');
    expect(compareReference('abcd－1234', ref)).toBe('invalid');
    expect(compareReference('   ', ref)).toBe('empty');
  });
});

describe('roster review', () => {
  it('selects the exact row of a repeated name after blank lines and leading spaces', () => {
    const text = '   阿青  \r\n\n  𠮷祥\n\n  阿青\n';
    const rows = rosterLines(text);
    expect(rows.map(r => r.line)).toEqual([1, 3, 5]);
    expect(rows.map(r => text.slice(r.offset, r.offset + r.name.length))).toEqual(['阿青', '𠮷祥', '阿青']);
  });

  it('draws face stitches in DST coordinates without drawing trims, long jumps or underlay', () => {
    const bytes = encodeDst([
      { x: 40, y: 20, kind: 'jump' }, { x: 41, y: 22, kind: 'normal' },
      { x: 43.22, y: 23, kind: 'normal' }, { x: 43.22, y: 23, kind: 'trim' },
      { x: 43.22, y: 23, kind: 'color-change' }, { x: 88, y: 42, kind: 'jump' },
      { x: 87, y: 41, kind: 'normal' }, { x: 90, y: 60, kind: 'jump' },
    ]);
    const draw: unknown[] = [];
    const size = readBatchPreview({ bytes, count: 3, reference: '', warnings: [], previewColors: [
      { start: 0, threadColorId: 'blue', underlay: true },
      { start: 1, threadColorId: 'blue', underlay: false },
      { start: 2, threadColorId: 'red', underlay: false },
    ] }, (...args) => draw.push(args));
    expect(draw).toEqual([['blue', 41, 22, 43.2, 23], ['red', 88, 42, 87, 41]]);
    expect(size).toEqual({ left: 41, top: 22, width: 46, height: 19 });
  });
});
