import type { PathObject, StitchStatistics, StitchType, ThreadColor, Vec2 } from '@aemb/core';

export const STITCH_LABELS: Record<StitchType, string> = {
  tatami: '榻榻米',
  fill: '填充',
  satin: '缎面',
  running: '平针',
  bean: '豆针',
  doubleRun: '双程平针',
  sculpture: '雕刻针',
  zigzag: '之字针',
  blanket: '锁边针',
  stem: '茎针',
};

/** Build an SVG path string for a set of rings (outer first, holes after). */
export function ringsToPathD(rings: Vec2[][]): string {
  return rings
    .filter((ring) => ring.length >= 3)
    .map((ring) => {
      const [first, ...rest] = ring;
      if (!first) return '';
      const head = `M ${round(first.x)} ${round(first.y)}`;
      const body = rest.map((point) => `L ${round(point.x)} ${round(point.y)}`).join(' ');
      return `${head} ${body} Z`;
    })
    .join(' ');
}

/** Open polylines (imported machine stitch runs): no closing Z. */
export function openRingsToPathD(rings: Vec2[][]): string {
  return rings
    .filter((ring) => ring.length >= 2)
    .map((ring) => {
      const [first, ...rest] = ring;
      if (!first) return '';
      const head = `M ${round(first.x)} ${round(first.y)}`;
      const body = rest.map((point) => `L ${round(point.x)} ${round(point.y)}`).join(' ');
      return `${head} ${body}`;
    })
    .join(' ');
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

export function formatMm(value: number, digits = 1): string {
  return `${value.toFixed(digits)} mm`;
}

export function formatNumber(value: number, digits = 0): string {
  return value.toLocaleString('zh-CN', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return minutes > 0 ? `${minutes} 分 ${rest} 秒` : `${rest} 秒`;
}

export function cn(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ');
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const value = hex.replace('#', '');
  const expanded = value.length === 3 ? value.split('').map((char) => char + char).join('') : value;
  const num = Number.parseInt(expanded, 16);
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

export function nearestThread(hex: string, palette: ThreadColor[]): ThreadColor | null {
  const target = hexToRgb(hex);
  let best: ThreadColor | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const thread of palette) {
    const rgb = hexToRgb(thread.hex);
    const distance = (rgb.r - target.r) ** 2 + (rgb.g - target.g) ** 2 + (rgb.b - target.b) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = thread;
    }
  }
  return best;
}

export function threadHex(palette: ThreadColor[], id: string): string {
  return palette.find((thread) => thread.id === id)?.hex ?? '#8b98a8';
}

export function threadLabel({ name, hex }: { name?: string; hex: string }): string {
  if (!name) return hex;
  return name.toLowerCase().includes(hex.toLowerCase()) ? name : `${name} · ${hex.toUpperCase()}`;
}

export function objectLabel(object: PathObject): string {
  return object.name || object.id;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/**
 * Legacy statistics-only fallback for the shared machine rhythm model. Prefer
 * `computeStitchMetrics(stitches).estimatedSeconds` whenever stitches are
 * available; both use the same normal/trim/color-change/stop constants.
 */
export function estimateSewSeconds(stats: StitchStatistics): number {
  return (
    stats.normal / 14 +
    stats.trim * 0.4 +
    stats.colorChanges * 3 +
    stats.stops * 2
  );
}

/** Sewn thread length estimate using the shared 1.6x upper-thread factor. */
export function estimateThreadMm(stats: StitchStatistics): number {
  return stats.normal * stats.normalLength.average * 1.6;
}
