import { describe, expect, it } from 'vitest';
import { nearestSpools, parseThreadChart, serializeThreadChart, spoolKey, type Spool } from '../ThreadChart';

const head = '品牌,线号,名称,HEX,库存';
const red: Spool = { brand: '示例线', code: '0012', name: '石榴红', hex: '#C03236', inStock: true };

describe('thread chart import', () => {
  it('handles BOM, Excel line endings, leading zeros, quoted commas and escaped quotes', () => {
    const text = '\uFEFF' + head + '\r\n示例线,0012,石榴红,c03236,有\r\n"A,B","0002","冷""蓝",#1234ab,无\r\n';
    expect(parseThreadChart(text)).toEqual([
      red, { brand: 'A,B', code: '0002', name: '冷"蓝', hex: '#1234AB', inStock: false },
    ]);
  });

  it('matches reordered English columns, ignores extra columns and defaults absent values', () => {
    const text = 'HEX\tThread Number\tBrand\tIn_Stock\tNotes\n' +
      '#c03236\t0012\t示例线\tTRUE\t"first\tlot"\n' +
      'fefefe\tAB-001\tDemo\tfalse\n' +
      '333333\t1000\tDemo';
    expect(parseThreadChart(text)).toEqual([
      { ...red, name: '' },
      { brand: 'Demo', code: 'AB-001', name: '', hex: '#FEFEFE', inStock: false },
      { brand: 'Demo', code: '1000', name: '', hex: '#333333', inStock: true },
    ]);
    expect(parseThreadChart('sep=;\r\n品牌;色号;色值\r\n示例线;0012;C03236')).toEqual([{ ...red, name: '' }]);
  });

  it('tracks the first physical line for duplicates even after quoted line breaks and blanks', () => {
    const text = head + '\nFoo,Ab,"line 1\nline 2",#223344,1\n\n foo ,aB,duplicate,#abcdef,0';
    expect(() => parseThreadChart(text)).toThrow(/第 5 行.*第 2 行重复/);
    expect(spoolKey({ brand: 'A:B', code: 'x' })).not.toBe(spoolKey({ brand: 'A', code: 'b:x' }));
    expect(spoolKey(red)).not.toBe(spoolKey({ ...red, code: '12' }));
    expect(parseThreadChart(head + '\na,12,,123456,1\nb,12,,ff00ff,0').map(row => row.inStock)).toEqual([true, false]);
  });

  it.each([
    ['brand,code,name\nX,1,blue', /第 1 行.*表头缺少/],
    ['brand,code,hex,色号\nX,1,blue,1', /第 1 行.*重复/],
    [head + '\n,12,Blue,123456,有', /第 2 行.*品牌/],
    [head + '\nFoo,,Blue,123456,有', /第 2 行.*线号/],
    [head + '\nFoo,12,Blue,#ggff00,有', /第 2 行.*HEX/],
    [head + '\nFoo,12,Blue,#0000ff,2', /第 2 行.*库存/],
    [head + '\nFoo,12,"Blue,#0000ff,无', /第 2 行.*引号/],
    [head + '\nFoo,12,"Blue"x,#0000ff,无', /第 2 行.*引号/],
    [head + '\nFoo,12,Blue,#0000ff,无,extra', /第 2 行.*列数/],
    [head + '\nFoo,12,' + 'A'.repeat(81) + ',123456,有', /第 2 行.*名称/],
    [head + '\n\n', /线卡为空/],
  ] as const)('rejects invalid charts with a useful diagnostic (%#)', (text, error) => {
    expect(() => parseThreadChart(text)).toThrow(error);
  });

  it('bounds total characters, field count and chart size', () => {
    expect(() => parseThreadChart('a'.repeat(2_000_001))).toThrow(/200 万/);
    expect(() => parseThreadChart(head + '\n' + ','.repeat(32))).toThrow(/第 2 行.*32 列/);
    const lines = Array.from({ length: 5001 }, (_, index) => `Brand,${index},,123456,有`);
    expect(() => parseThreadChart([head, ...lines].join('\n'))).toThrow(/第 5002 行.*5000/);
  });
});

describe('thread chart export', () => {
  it('emits UTF-8 BOM CSV with reversible text guards for Excel and safe quote escaping', () => {
    const rows = [
      red, { ...red, brand: '=SUM(1,2)', code: '+01', name: '@demo', inStock: false },
      { ...red, brand: '-12', code: "'001", name: '海"蓝\n二号' },
    ];
    const csv = serializeThreadChart(rows);
    expect(csv.startsWith('\uFEFF' + head + '\r\n')).toBe(true);
    expect(csv).toContain(`"'0012"`);
    expect(csv).toContain(`"'=SUM(1,2)","'+01","'@demo"`);
    expect(csv).toContain(`"'-12","''001","海""蓝\n二号"`);
    expect(parseThreadChart(csv)).toEqual(rows);
  });

  it('validates manually entered spools before export', () => {
    expect(() => serializeThreadChart([red, red])).toThrow(/第 3 行.*重复/);
    expect(() => serializeThreadChart([{ ...red, hex: 'bad' }])).toThrow(/第 2 行.*HEX/);
  });
});

describe('thread color matching', () => {
  it('uses perceptual distance, stable ties and explicit stock filtering without changing input order', () => {
    // In raw RGB the blue is closer to black than gray, but farther in CIELAB.
    const rows = ['#0000FF', '#A0A0A0', '#000000', '#000000'].map((hex, id) => ({
      ...red, code: String(id), hex, inStock: id !== 2,
    }));
    expect(nearestSpools('#000000', rows).map(row => row.code)).toEqual(['2', '3', '1']);
    expect(nearestSpools('#000000', rows.filter(row => row.inStock), 2)).toEqual([rows[3], rows[1]]);
    expect(rows.map(row => row.code)).toEqual(['0', '1', '2', '3']);
    rows[0]!.hex = '#000000';
    expect(nearestSpools('#000000', rows, 1)).toEqual([rows[0]]);
    expect(nearestSpools('#000000', rows, 0)).toEqual([]);
    expect(nearestSpools('#000000', [])).toEqual([]);
  });
});
