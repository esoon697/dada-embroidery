import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../../state/projectSlice';
import { buildThreadSheet, threadSheetText } from '../ThreadSheet';

function sample() {
  const project = createBlankProject('小花');
  project.embroidery.threadPalette = [
    { id: 'rose', name: '红', hex: '#b02020', catalog: '' },
    { id: 'leaf', name: '绿', hex: '#20b020', catalog: '' },
  ];
  project.stitches = [
    { kind: 'jump', x: -80, y: -30 },
    { kind: 'normal', x: 10, y: 10 },
    { kind: 'trim', x: 10, y: 10 },
    { kind: 'normal', x: 21, y: 15 },
    { kind: 'stop', x: 21, y: 15 },
    { kind: 'normal', x: 11, y: 12 },
    { kind: 'color-change', x: 11, y: 12 },
    { kind: 'normal', x: 12, y: 10 },
    { kind: 'color-change', x: 12, y: 10 },
    { kind: 'normal', x: 14, y: 12 },
    { kind: 'end', x: 100, y: 100 },
  ];
  project.colorBlocks = [
    { index: 0, threadColorId: 'rose', startStitch: 0, endStitch: 2, stitchCount: 1 },
    { index: 1, threadColorId: 'rose', startStitch: 3, endStitch: 6, stitchCount: 2 },
    { index: 2, threadColorId: 'leaf', startStitch: 7, endStitch: 8, stitchCount: 1 },
    { index: 3, threadColorId: 'rose', startStitch: 9, endStitch: 10, stitchCount: 1 },
  ];
  return project;
}

describe('operator thread sheet', () => {
  const spool = { brand: '绣线', code: '0012', hex: '#BE1313', name: '红', inStock: true };
  const assignment = { brand: spool.brand, code: spool.code, hex: spool.hex, name: spool.name, designHex: '#B02020' };

  it('preserves actual machine steps but combines each confirmed spool for preparation', () => {
    const project = sample();
    project.embroidery.threadPalette[0].assignment = assignment;
    const sheet = buildThreadSheet(project, [spool]);
    expect(sheet.supplies).toMatchObject([
      { steps: [1, 2, 4], count: 4, assignment }, { steps: [3], count: 1, stockNote: '待配线' },
    ]);
    expect(threadSheetText(sheet, '样例', '检查')).toContain('绣线 0012 红 #BE1313');
    project.embroidery.threadPalette[1].assignment = { ...assignment, designHex: '#20b020' };
    const combined = buildThreadSheet(project, [spool]);
    expect(combined.supplies).toMatchObject([{ steps: [1, 2, 3, 4], count: 5 }]);
    expect(combined.steps).toHaveLength(4);
  });

  it('flags local changes without substituting a spool and drops stale or malformed references', () => {
    const project = sample();
    const thread = project.embroidery.threadPalette[0];
    thread.assignment = assignment;
    expect(buildThreadSheet(project).steps[0]).toMatchObject({ assignment, stockNote: '本机未收录' });
    expect(buildThreadSheet(project, null).steps[0]).toMatchObject({ assignment, stockNote: '库存读取失败，请核对' });
    const changed = buildThreadSheet(project, [{ ...spool, hex: '#EEEEEE', inStock: false }]);
    expect(changed.steps[0].assignment).toEqual(assignment);
    expect(changed.steps[0].stockNote).toMatch(/缺货.*已更新/);
    thread.hex = '#FAFAFA';
    const text = threadSheetText(buildThreadSheet(project, [spool]), '样例', '检查');
    expect(text).toContain('设计色已变');
    expect(text).not.toContain('0012');
    thread.assignment = { ...assignment, code: null as unknown as string };
    expect(buildThreadSheet(project).steps[0].stockNote).toContain('信息无效');
  });

  it('escapes spreadsheet formula prefixes and tab separators in copied custom labels', () => {
    const project = sample();
    project.embroidery.threadPalette[0].assignment = { ...assignment, brand: '=a\t+b' };
    expect(threadSheetText(buildThreadSheet(project), '@A', '待检')).toContain("'=a +b 0012");
  });

  it('uses the sewing extent, separates stops from changes and preserves returning colors', () => {
    const project = sample();
    const sheet = buildThreadSheet(project);
    expect(sheet).toMatchObject({ footprint: '11 × 5 mm', normal: 5, review: false });
    expect(sheet.target).toContain('画布');
    expect(sheet.steps.map(row => [row.action, row.thread?.name, row.count])).toEqual([
      ['起绣', '红', 2], ['停机', '红', 1], ['换色', '绿', 1], ['换色', '红', 1],
    ]);
    const text = threadSheetText(sheet, '小花', '待质检');
    expect(text).toContain('3\t换色\t绿 #20b020\t1');
    expect(text).toContain('待质检');
    expect(text).toContain('实物线卡');
  });

  it('preserves consecutive commands and flags unidentified thread instead of inventing a color', () => {
    const project = sample();
    project.stitches[5].kind = 'color-change';
    project.embroidery.threadPalette.pop();
    const sheet = buildThreadSheet(project);
    expect(sheet.steps.map(row => row.count)).toEqual([2, 0, 0, 1, 1]);
    expect(sheet.review).toBe(true);
    expect(threadSheetText(sheet, '小花', '可导出')).toContain('线色待确认');
  });

  it('flags missing commands without changing the actual machine change count', () => {
    const project = sample();
    project.stitches[6].kind = 'trim';
    const sheet = buildThreadSheet(project);
    expect(sheet.steps.filter(row => row.action === '换色')).toHaveLength(1);
    expect(sheet.steps[2].action).toBe('核对线色');
    expect(sheet.review).toBe(true);
  });

  it('uses the selected hoop and does not invent an extent on an empty canvas', () => {
    const project = createBlankProject();
    project.runtime = { schemaVersion: 2, run: null, quality: null, validation: [], warnings: [], plan: null, selectedHoopId: 'hoop_100x100' };
    expect(buildThreadSheet(project)).toMatchObject({ target: '绣框 100 × 100 mm', footprint: '—', steps: [] });
  });
});
