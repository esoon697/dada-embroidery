import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadStock, mergeStock, readStockFile, saveStock } from '../LocalStock';
import { serializeThreadChart, type Spool } from '../ThreadChart';

const key = 'aemb.thread-stock.v1';
const red: Spool = { brand: 'Demo', code: '001', name: '红', hex: '#C03236', inStock: true };
const blue: Spool = { brand: 'Demo', code: '002', name: '蓝', hex: '#2345BC', inStock: false };

describe('local thread stock', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, value: string) => store.set(k, value),
      removeItem: (k: string) => store.delete(k),
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('saves normalized CSV and removes the key after deleting the last color', () => {
    expect(loadStock()).toEqual([]);
    expect(saveStock([{ ...red, brand: ' Demo ', hex: 'c03236' }, blue])).toEqual([red, blue]);
    expect(store.get(key)).toEqual(serializeThreadChart([red, blue]));
    expect(loadStock()).toEqual([red, blue]);
    expect(saveStock([])).toEqual([]);
    expect(store.has(key)).toBe(false);
    expect(loadStock()).toEqual([]);
  });

  it('does not silently clear corrupt storage or swallow access errors', () => {
    store.set(key, 'invalid');
    expect(loadStock).toThrow(/表头/);
    expect(store.get(key)).toBe('invalid');
    vi.stubGlobal('localStorage', { getItem() { throw new Error('denied'); } });
    expect(loadStock).toThrow('denied');
  });

  it('propagates quota errors and leaves existing stock untouched on invalid writes', () => {
    saveStock([red]);
    expect(() => saveStock([red, { ...blue, hex: 'bad' }])).toThrow(/HEX/);
    expect(() => saveStock([red, red])).toThrow(/重复/);
    localStorage.setItem = () => { throw new Error('quota exceeded'); };
    expect(() => saveStock([blue])).toThrow('quota exceeded');
    expect(loadStock()).toEqual([red]);
  });

  it('detects all replacements by brand and code before persisting, preserving order', () => {
    const stock = saveStock([red, blue]);
    const updated = { ...blue, brand: 'demo', inStock: true };
    const other = { ...red, brand: 'Other' };
    const another = { ...red, code: '1' };
    const { rows, conflicts } = mergeStock(stock, [other, updated, another, red]);
    expect(conflicts).toEqual([blue, red]);
    expect(rows).toEqual([red, updated, other, another]);
    expect(stock).toEqual([red, blue]);
    expect(loadStock()).toEqual(stock);
  });

  it('rejects oversize merges as a whole', () => {
    saveStock([red]);
    const incoming = Array.from({ length: 5000 }, (_, i) => ({ ...blue, code: String(i) }));
    expect(() => saveStock(mergeStock(loadStock(), incoming).rows)).toThrow(/5000/);
    expect(loadStock()).toEqual([red]);
  });
});

describe('thread stock files', () => {
  it('accepts UTF-8 TSV and exported backups', async () => {
    const tsv = new Blob(['品牌\t线号\t名称\tHEX\t库存\nDemo\t002\t蓝\t2345bc\t缺货']);
    await expect(readStockFile(tsv)).resolves.toEqual([blue]);
    await expect(readStockFile(new Blob([serializeThreadChart([red, blue])]))).resolves.toEqual([red, blue]);
  });

  it('rejects invalid UTF-8 and oversized files before parsing', async () => {
    await expect(readStockFile(new Blob([new Uint8Array([0xff])]))).rejects.toThrow(/UTF-8/);
    const oversized = new Blob([new Uint8Array(6_000_001)]);
    const read = vi.spyOn(oversized, 'arrayBuffer');
    await expect(readStockFile(oversized)).rejects.toThrow(/6 MB/);
    expect(read).not.toHaveBeenCalled();
  });
});
