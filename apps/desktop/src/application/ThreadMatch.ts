import { validMeasurement, type ThreadAssignment, type ThreadColor } from '@aemb/core';
import { sameMeasurement, spoolKey, type Spool } from './ThreadChart';

export type ThreadMatch = { assignment?: ThreadAssignment; stockNote?: string };

export function stockIndex(stock: Spool[]) {
  return new Map(stock.map(item => [spoolKey(item), item]));
}

export function matchStatus(thread: ThreadColor, stock: Map<string, Spool> | null): ThreadMatch {
  const item = thread.assignment;
  if (!item) return { stockNote: '待配线' };
  const isHex = (value: string) => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
  if (typeof item.brand !== 'string' || !item.brand.trim() || item.brand.length > 40 ||
      typeof item.code !== 'string' || !item.code.trim() || item.code.length > 40 ||
      typeof item.name !== 'string' || item.name.length > 80 || !isHex(item.hex) || !isHex(item.designHex) ||
      (item.measured !== undefined && !validMeasurement(item.measured))) {
    return { stockNote: '配线信息无效，请重新配线' };
  }
  if (thread.hex.toLowerCase() !== item.designHex.toLowerCase()) {
    return { stockNote: '设计色已变，请重新配线' };
  }
  if (!stock) return { assignment: item, stockNote: '库存读取失败，请核对' };
  const local = stock.get(spoolKey(item));
  const warnings: string[] = [];
  if (!local) warnings.push('本机未收录');
  else {
    if (!local.inStock) warnings.push('缺货');
    if (local.hex.toLowerCase() !== item.hex.toLowerCase() || local.name !== item.name || !sameMeasurement(local.measured, item.measured)) warnings.push('线卡已更新，请核对');
  }
  return { assignment: item, stockNote: warnings.join(' · ') || undefined };
}
