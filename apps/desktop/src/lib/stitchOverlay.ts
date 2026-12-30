import type { ProjectSnapshot } from '@aemb/core';
import { threadHex } from './format';

export type StitchVisualStyle = 'thread' | 'lines';

export type StitchOverlayBlock = {
  key: string;
  color: string;
  shadow: string;
  highlight: string;
  contrast: string;
  /** Shortened per-stitch thread segments (mm coordinates). */
  threadPath: string;
  /** Extents of actual segments, before lighting and stroke width. */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** True when the current 1,024-record range has completely played. */
  complete: boolean;
  /** Connected thin polylines for the structural Stitch Lines view. */
  linePath: string;
};

export type StitchOverlayModel = {
  style: StitchVisualStyle;
  blocks: StitchOverlayBlock[];
  jumpsPath: string;
  underlayPath: string;
  needlePoints: Array<{ x: number; y: number }>;
  needleRadiusMm: number;
  /** 0-based stitch index of the current needle, when the player asks for one. */
  needleIndex: number | null;
  drawnStitches: number;
};

const THREAD_WIDTH_MM = 0.42;
const BACKGROUND = '#ede7db';

function parseHex(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace(/^#/, '');
  const full = clean.length === 3 ? clean.split('').map((char) => char + char).join('') : clean;
  if (!/^[0-9a-f]{6}$/i.test(full)) return { r: 50, g: 50, b: 50 };
  const value = Number.parseInt(full, 16);
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
}

function toHex({ r, g, b }: { r: number; g: number; b: number }): string {
  const part = (value: number): string => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

export function mixHex(a: string, b: string, amount: number): string {
  const ca = parseHex(a);
  const cb = parseHex(b);
  const t = Math.max(0, Math.min(1, amount));
  return toHex({
    r: ca.r + (cb.r - ca.r) * t,
    g: ca.g + (cb.g - ca.g) * t,
    b: ca.b + (cb.b - ca.b) * t,
  });
}

function luminance(hex: string): number {
  const { r, g, b } = parseHex(hex);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/** Structural-line colour: dark enough to read against the studio's light fabric, with a hint of the thread hue. */
export function lineContrastColor(threadColor: string, background = BACKGROUND): string {
  const dark = luminance(background) > 0.55 ? '#211912' : '#f2eadf';
  return mixHex(threadColor, dark, 0.76);
}

function fmt(value: number): string {
  return (Math.round(value * 1000) / 1000).toString();
}

/**
 * Build the stitch-plan visuals used by the Thread (shaded physical thread) and
 * Stitch Lines (thin structural needle path + needle points) views. Mirrors
 * ZigZag's `StitchView::Thread` / `StitchView::Lines`: thread strokes are drawn
 * as shadow/body/highlight with inset rounded ends; lines are thin contrasting
 * polylines with sparse needle points.
 */
export function buildStitchOverlay(
  project: ProjectSnapshot,
  style: StitchVisualStyle,
  options: { limit?: number; zoom?: number; showNeedle?: boolean; threadWidthMm?: number } = {},
): StitchOverlayModel {
  return createOverlayRenderer(project, style, options.threadWidthMm)(options);
}

const CHUNK = 1024;

/** Cache completed ranges for this plan and style. Only the cursor range changes on playback. */
export function createOverlayRenderer(project: ProjectSnapshot, style: StitchVisualStyle, width = THREAD_WIDTH_MM) {
  const stitches = project.stitches;
  const total = stitches.length;
  const threadWidth = Math.max(0.12, width);
  const blockByStitch = new Int32Array(total);
  blockByStitch.fill(-1);
  for (let blockIndex = 0; blockIndex < project.colorBlocks.length; blockIndex += 1) {
    const block = project.colorBlocks[blockIndex]!;
    const start = Math.max(0, block.startStitch);
    const end = Math.min(total - 1, block.endStitch);
    for (let index = start; index <= end; index += 1) blockByStitch[index] = blockIndex;
  }
  const palette = project.embroidery.threadPalette;
  const colors = project.colorBlocks.map(block => threadHex(palette, block.threadColorId));
  const fallbackColor = palette[0]?.hex ?? '#222222';
  let previousBlock = 0;
  for (let i = 0; i < total; i++) {
    if (blockByStitch[i]! < 0) blockByStitch[i] = previousBlock;
    else previousBlock = blockByStitch[i]!;
  }
  function range(start: number, end: number) {
    const blocks: StitchOverlayBlock[] = [];
    let jumps = '', underlay = '', lastNormal = -2, lastBlock = -1;
    const points: number[] = [];
    for (let i = Math.max(start, 1); i < end; i++) {
      const from = stitches[i - 1]!, to = stitches[i]!;
      if (to.kind === 'jump') {
        jumps += `M${fmt(from.x)} ${fmt(from.y)}L${fmt(to.x)} ${fmt(to.y)}`;
        continue;
      }
      if (to.kind !== 'normal') continue;
      if (to.role === 'underlay') {
        if (style === 'lines') underlay += `M${fmt(from.x)} ${fmt(from.y)}L${fmt(to.x)} ${fmt(to.y)}`;
        continue;
      }
      const dx = to.x - from.x, dy = to.y - from.y;
      const length = Math.hypot(dx, dy);
      if (length <= 0.02) continue;
      const index = blockByStitch[i]!;
      // A trim can create thousands of same-thread blocks on a photograph.
      // Batch their disconnected M/L pairs for drawing only. The line view,
      // timeline boundaries, machine commands and spool changes stay intact.
      const color = colors[index] ?? fallbackColor;
      if (lastBlock !== index && (style !== 'thread' || blocks.at(-1)?.color !== color)) {
        blocks.push({ minX: from.x, minY: from.y, maxX: from.x, maxY: from.y,
          complete: end === total || end === start + CHUNK, key: 'stitch-' + start + '-' + i, color,
          shadow: mixHex(color, '#1e1810', 0.52), highlight: mixHex(color, '#ffffff', 0.32 + (1 - luminance(color)) * 0.12),
          contrast: lineContrastColor(color), threadPath: '', linePath: '' });
      }
      const block = blocks[blocks.length - 1]!;
      if (style === 'thread') {
        block.minX = Math.min(block.minX, from.x, to.x);
        block.minY = Math.min(block.minY, from.y, to.y);
        block.maxX = Math.max(block.maxX, from.x, to.x);
        block.maxY = Math.max(block.maxY, from.y, to.y);
        const ratio = Math.min(threadWidth * 0.28 / length, 0.18);
        block.threadPath += `M${fmt(from.x + dx * ratio)} ${fmt(from.y + dy * ratio)}L${fmt(to.x - dx * ratio)} ${fmt(to.y - dy * ratio)}`;
      } else {
        if (lastNormal !== i - 1 || lastBlock !== index) block.linePath += `M${fmt(from.x)} ${fmt(from.y)}`;
        block.linePath += `L${fmt(to.x)} ${fmt(to.y)}`;
        points.push(i);
      }
      lastNormal = i;
      lastBlock = index;
    }
    return { blocks, jumps, underlay, points };
  }
  const cache = new Map<number, ReturnType<typeof range>>();
  return (options: { zoom?: number; limit?: number; showNeedle?: boolean; points?: boolean } = {}): StitchOverlayModel => {
    const limit = Math.max(0, Math.min(total, Math.round(options.limit ?? total)));
    const zoom = Math.max(0.25, options.zoom ?? 1);
    const stride = Math.max(1, Math.ceil(limit / (zoom >= 2 ? 3600 : zoom >= 1 ? 2200 : 650)));
    const blocks: StitchOverlayBlock[] = [];
    const needlePoints: StitchOverlayModel['needlePoints'] = [];
    let jumpsPath = '', underlayPath = '', offset = 0;
    for (let start = 0; start < limit; start += CHUNK) {
      const end = Math.min(start + CHUNK, limit);
      const full = end === total || end === start + CHUNK;
      let part = full ? cache.get(start) : undefined;
      if (!part) {
        part = range(start, end);
        if (full) cache.set(start, part);
      }
      blocks.push(...part.blocks);
      jumpsPath += part.jumps;
      underlayPath += part.underlay;
      if (options.points !== false) {
        for (let i = (stride - offset % stride) % stride; i < part.points.length; i += stride) {
          const s = stitches[part.points[i]!]!;
          needlePoints.push({ x: s.x, y: s.y });
        }
        offset += part.points.length;
      }
    }
    return { style, blocks, jumpsPath, underlayPath, needlePoints,
      needleRadiusMm: Math.max(0.09, 0.17 / Math.sqrt(Math.max(1, zoom))),
      needleIndex: options.showNeedle && limit > 0 ? limit - 1 : null,
      drawnStitches: Math.max(0, limit - 1) };
  };
}

/**
 * Where the machine would pause / change thread in sewing order: start (0),
 * each colour block boundary and explicit stop/colour-change records, and the
 * end. Used by the concise player's Previous/Next Stop buttons.
 */
export function deriveStitchStops(project: ProjectSnapshot): number[] {
  const total = project.stitches.length;
  if (total === 0) return [0];
  const stops = new Set<number>([0, total]);
  for (const block of project.colorBlocks) {
    if (block.endStitch + 1 >= 0 && block.endStitch + 1 <= total) stops.add(block.endStitch + 1);
  }
  for (let index = 0; index < total; index += 1) {
    const stitch = project.stitches[index]!;
    if (stitch.kind === 'color-change' || stitch.kind === 'stop') stops.add(Math.min(total, index + 1));
  }
  return [...stops].sort((a, b) => a - b);
}
