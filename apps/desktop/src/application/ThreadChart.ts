import { hexToRgb, labDistanceSq, labToRgb, rgbToHex, rgbToLab, validMeasurement, type ThreadMeasurement } from '@aemb/core';

export type Spool = { brand: string; code: string; name: string; hex: string; inStock: boolean; measured?: ThreadMeasurement };
type Column = Exclude<keyof Spool, 'measured'> | keyof ThreadMeasurement;

const MAX_SPOOLS = 5000;
const MAX_CHARS = 2_000_000;
const columns: Record<Column, string[]> = {
  l: ['实测l(d65/2°)', 'ld65/2'], a: ['实测a(d65/2°)', 'ad65/2'], b: ['实测b(d65/2°)', 'bd65/2'],
  lot: ['实测批号', 'measuredlot'],
  brand: ['品牌', '线品牌', '厂牌', '厂商', 'brand', 'manufacturer'],
  code: ['线号', '色号', '编号', 'code', 'number', 'threadcode', 'threadnumber', 'threadno', 'colorcode'],
  name: ['名称', '色名', '颜色名称', '线色名称', 'name', 'colorname', 'colourname', 'threadname'],
  hex: ['hex', '色值', '颜色', '颜色值', '颜色代码', '十六进制', 'color', 'colour', 'hexcolor', 'colorhex'],
  inStock: ['库存', '有货', '是否有货', '是否有库存', 'instock', 'stock', 'available', 'inventory'],
};

function invalid(line: number, message: string): never {
  throw new Error(`线卡第 ${line} 行：${message}`);
}

export function spoolKey({ brand, code }: Pick<Spool, 'brand' | 'code'>): string {
  return JSON.stringify([brand, code].map(value => value.trim().normalize('NFC').toLowerCase()));
}

// Keep physical line numbers for diagnostics, including newlines inside quoted fields.
function* records(text: string) {
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const directive = /^sep=([,;\t])\n/i.exec(source);
  const header = source.match(/^[ \n]*([^\n]*)/)?.[1] ?? '';
  const delimiter = directive?.[1] ?? (header.includes('\t') ? '\t' : header.includes(';') ? ';' : ',');
  let line = directive ? 2 : 1;
  let start = line;
  let cells: string[] = [];
  let value = '';
  let quoted = false;
  let closed = false;
  for (let i = directive?.[0].length ?? 0; i <= source.length; i++) {
    const ch = source[i] ?? '\n';
    if (value.length > 512) invalid(start, '单元格过长。');
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') { value += '"'; i++; }
        else { quoted = false; closed = true; }
      } else {
        if (ch === '\n') line++;
        value += ch;
      }
    } else if (ch === delimiter || ch === '\n') {
      cells.push(value.trim());
      if (cells.length > 32) invalid(start, '最多支持 32 列。');
      value = '';
      closed = false;
      if (ch === '\n') {
        if (cells.some(Boolean)) yield { line: start, cells };
        cells = [];
        start = ++line;
      }
    } else if (closed) {
      if (ch !== ' ') invalid(line, '结束引号后应为分隔符或换行。');
    } else if (ch === '"') {
      if (value.trim()) invalid(line, '字段中的双引号需要成对转义。');
      quoted = true;
      value = '';
    } else value += ch;
  }
  if (quoted) invalid(start, '双引号未闭合。');
}

function readColumns(cells: string[], line: number) {
  const indices = new Map<Column, number>();
  const keys = Object.keys(columns) as Column[];
  cells.forEach((value, i) => {
    const label = value.toLowerCase().replace(/[\s_#.-]/g, '');
    const column = keys.find(key => columns[key].includes(label));
    if (!column) return; // Extra spreadsheet columns are not part of a spool.
    if (indices.has(column)) invalid(line, `“${columns[column][0]}”列重复。`);
    indices.set(column, i);
  });
  for (const key of ['brand', 'code', 'hex'] as const) {
    if (!indices.has(key)) invalid(line, `表头缺少“${columns[key][0]}”列。请提供品牌、线号和 HEX。`);
  }
  return indices;
}

function stock(value: string, line: number): boolean {
  if (!value || /^(有|有货|有库存|是|在库|true|yes|y|1)$/i.test(value)) return true;
  if (/^(无|无货|无库存|否|缺货|false|no|n|0)$/i.test(value)) return false;
  return invalid(line, '库存请填“有”或“无”。');
}

function checked(spool: Spool, line: number, seen: Map<string, number>): Spool {
  if (seen.size >= MAX_SPOOLS) invalid(line, `最多支持 ${MAX_SPOOLS} 条线色。`);
  const brand = spool.brand.trim(), code = spool.code.trim(), name = spool.name.trim();
  if (!brand || brand.length > 40) invalid(line, '品牌须为 1 至 40 个字符。');
  if (!code || code.length > 40) invalid(line, '线号须为 1 至 40 个字符。');
  if (name.length > 80) invalid(line, '名称最多 80 个字符。');
  if ([brand, code, name].some(value => /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value))) invalid(line, '存在无效控制字符。');
  const hex = spool.hex.trim().replace(/^#/, '').toUpperCase();
  if (!/^[0-9A-F]{6}$/.test(hex)) invalid(line, 'HEX 请填写 6 位十六进制色值，例如 #C03236。');
  if (typeof spool.inStock !== 'boolean') invalid(line, '库存状态无效。');
  const key = spoolKey({ brand, code });
  const first = seen.get(key);
  if (first) invalid(line, `品牌和线号与第 ${first} 行重复。`);
  seen.set(key, line);
  const { measured } = spool;
  if (measured !== undefined && !validMeasurement(measured)) {
    invalid(line, '请填写实测批号及完整 D65/2° 数值，L 在 0–100 之间，a、b 在 −160 至 160 之间。');
  }
  return { brand, code, name, hex: '#' + hex, inStock: spool.inStock, ...(measured ? { measured } : {}) };
}

// Excel can interpret quoted CSV as formulas or numbers. Use a reversible text
// prefix for these cells, escaping a literal leading apostrophe as well.
function needsPrefix(value: string, isCode: boolean): boolean {
  return /^['=+@\-＝＋＠－]/.test(value) || (isCode && /^0\d+$/.test(value));
}

export function parseThreadChart(text: string): Spool[] {
  if (text.length > MAX_CHARS) throw new Error('线卡内容过长，最多支持 200 万个字符。');
  const spools: Spool[] = [];
  const seen = new Map<string, number>();
  let indices: Map<Column, number> | undefined;
  let width = 0;
  for (const { line, cells } of records(text)) {
    if (!indices) {
      indices = readColumns(cells, line);
      width = cells.length;
      continue;
    }
    if (cells.length > width) invalid(line, '列数超过表头，请检查分隔符和双引号。');
    const read = (key: Column) => {
      const value = cells[indices!.get(key) ?? -1] ?? '';
      return value.startsWith("'") && needsPrefix(value.slice(1), key === 'code' || key === 'lot') ? value.slice(1) : value;
    };
    const number = (s: string) => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s) ? Number(s) : NaN;
    const measured = [read('lot'), read('l'), read('a'), read('b')].some(Boolean)
      ? { lot: read('lot'), l: number(read('l')), a: number(read('a')), b: number(read('b')) } : undefined;
    spools.push(checked({
      measured,
      brand: read('brand'), code: read('code'), name: read('name'), hex: read('hex'),
      inStock: stock(read('inStock'), line),
    }, line, seen));
  }
  if (!spools.length) throw new Error('线卡为空，请提供表头和至少一条线色。');
  return spools;
}

export function serializeThreadChart(spools: Spool[], measurements = spools.some(s => s.measured !== undefined)): string {
  const seen = new Map<string, number>();
  const lines = ['\uFEFF品牌,线号,名称,HEX,库存' +
    (measurements ? ',实测批号,实测L(D65/2°),实测a(D65/2°),实测b(D65/2°)' : '')];
  for (const spool of spools) {
    const row = checked(spool, lines.length + 1, seen);
    const cells = [row.brand, row.code, row.name, row.hex, row.inStock ? '有' : '无'];
    const m = row.measured;
    if (measurements) cells.push(...(m ? [m.lot, String(m.l), String(m.a), String(m.b)] : ['', '', '', '']));
    lines.push(cells.map((value, index) => {
      const safe = index < 6 && needsPrefix(value, index === 1 || index === 5) ? "'" + value : value;
      return '"' + safe.replace(/"/g, '""') + '"';
    }).join(','));
  }
  return lines.join('\r\n');
}

// Match the design importer's CIELAB distance. Cache for repeated palette lookups.
const colors = new WeakMap<Spool, { hex: string; lab: ReturnType<typeof rgbToLab> }>();

export function measuredHex(spool: Pick<Spool, 'hex' | 'measured'>) {
  return spool.measured ? rgbToHex(labToRgb(spool.measured)).toUpperCase() : spool.hex;
}

export function sameMeasurement(a?: ThreadMeasurement, b?: ThreadMeasurement) {
  return a === b || (!!a && !!b && a.l === b.l && a.a === b.a && a.b === b.b && a.lot === b.lot);
}

export function deltaE76(hex: string, spool: Pick<Spool, 'hex' | 'measured'>) {
  return Math.sqrt(labDistanceSq(rgbToLab(hexToRgb(hex)), spool.measured ?? rgbToLab(hexToRgb(spool.hex))));
}

export function nearestSpools(hex: string, spools: Spool[], limit = 3): Spool[] {
  if (!Number.isFinite(limit) || limit < 1) return [];
  const target = rgbToLab(hexToRgb(hex));
  return spools.map(spool => {
    let color = colors.get(spool);
    if (color?.hex !== spool.hex) {
      color = { hex: spool.hex, lab: rgbToLab(hexToRgb(spool.hex)) };
      colors.set(spool, color);
    }
    return { spool, distance: labDistanceSq(target, spool.measured ?? color.lab) };
  }).sort((a, b) => a.distance - b.distance).slice(0, Math.floor(limit)).map(entry => entry.spool);
}
