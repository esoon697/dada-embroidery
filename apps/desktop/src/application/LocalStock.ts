import { parseThreadChart, serializeThreadChart, spoolKey, type Spool } from './ThreadChart';

const KEY = 'aemb.thread-stock.v1';

export function loadStock(): Spool[] {
  const csv = localStorage.getItem(KEY);
  return csv === null ? [] : parseThreadChart(csv);
}

export function saveStock(stock: Spool[]): Spool[] {
  if (!stock.length) {
    localStorage.removeItem(KEY);
    return [];
  }
  // Verify a complete round trip before replacing the previous backup.
  const csv = serializeThreadChart(stock);
  const normalized = parseThreadChart(csv);
  localStorage.setItem(KEY, csv);
  return normalized;
}

// Keep existing positions, append new colors in file order, and leave the
// current list intact until the caller has confirmed all replacements.
export function mergeStock(stock: Spool[], incoming: Spool[]) {
  const merged = new Map(stock.map(row => [spoolKey(row), row]));
  const conflicts: Spool[] = [];
  for (const row of incoming) {
    const key = spoolKey(row);
    const existing = merged.get(key);
    if (existing) conflicts.push(existing);
    merged.set(key, row);
  }
  return { rows: [...merged.values()], conflicts };
}

export async function readStockFile(file: Blob): Promise<Spool[]> {
  // A chart can contain 2 million UTF-16 code units, up to 3 UTF-8 bytes each.
  if (file.size > 6_000_000) throw new Error('文件过大，请选择 6 MB 以内的 CSV 或 TSV。');
  const bytes = await file.arrayBuffer();
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('无法识别文件编码，请另存为 UTF-8 格式的 CSV 或 TSV。');
  }
  return parseThreadChart(text);
}
