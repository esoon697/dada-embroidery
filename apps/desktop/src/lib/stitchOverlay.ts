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
  /** Connected thin polylines for the structural Stitch Lines view. */
  linePath: string;
};

export type StitchOverlayModel = {
  style: StitchVisualStyle;
  blocks: StitchOverlayBlock[];
  jumpsPath: string;
  needlePoints: Array<{ x: number; y: number }>;
  needleRadiusMm: number;
  /** 0-based stitch index of the current needle, when the player asks for one. */
  needleIndex: number | null;
  drawnStitches: number;
};

const THREAD_WIDTH_MM = 0.42;
const BACKGROUND = '#e9e2d4';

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
  const stitches = project.stitches;
  const total = stitches.length;
  const limit = Math.max(0, Math.min(total, Math.round(options.limit ?? total)));
  const zoom = Math.max(0.25, options.zoom ?? 1);
  const threadWidth = Math.max(0.12, options.threadWidthMm ?? THREAD_WIDTH_MM);
  const blocks: StitchOverlayBlock[] = [];
  const blockByStitch = new Int32Array(total);
  blockByStitch.fill(-1);
  for (let blockIndex = 0; blockIndex < project.colorBlocks.length; blockIndex += 1) {
    const block = project.colorBlocks[blockIndex]!;
    const start = Math.max(0, block.startStitch);
    const end = Math.min(total - 1, block.endStitch);
    for (let index = start; index <= end; index += 1) blockByStitch[index] = blockIndex;
  }
  const palette = project.embroidery.threadPalette;
  const getBlock = (index: number): StitchOverlayBlock => {
    const sourceBlock = project.colorBlocks[index];
    const color = sourceBlock ? threadHex(palette, sourceBlock.threadColorId) : palette[0]?.hex ?? '#222222';
    while (blocks.length <= index) {
      const nextIndex = blocks.length;
      const nextBlock = project.colorBlocks[nextIndex];
      const nextColor = nextBlock ? threadHex(palette, nextBlock.threadColorId) : palette[0]?.hex ?? '#222222';
      blocks.push({
        key: `stitch-block-${nextIndex}-${nextColor}`,
        color: nextColor,
        shadow: mixHex(nextColor, '#000000', 0.48),
        highlight: mixHex(nextColor, '#ffffff', 0.46),
        contrast: lineContrastColor(nextColor),
        threadPath: '',
        linePath: '',
      });
    }
    return blocks[index]!;
  };

  if (total > 0) getBlock(0);
  const jumps: string[] = [];
  const needleCandidates: Array<{ x: number; y: number }> = [];
  let lastNormalIndex = -2;
  let lastNormalBlock = -1;

  for (let index = 1; index < limit; index += 1) {
    const from = stitches[index - 1]!;
    const to = stitches[index]!;
    if (to.kind === 'jump') {
      jumps.push(`M${fmt(from.x)} ${fmt(from.y)}L${fmt(to.x)} ${fmt(to.y)}`);
      continue;
    }
    if (to.kind !== 'normal') continue;
    if (to.role === 'underlay') continue;
    const rawBlock = blockByStitch[index];
    const blockIndex = rawBlock >= 0 ? rawBlock : Math.max(0, blocks.length - 1);
    const block = getBlock(blockIndex);
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const length = Math.hypot(dx, dy);
    if (style === 'thread') {
      if (length > 0.02) {
        const inset = Math.min(threadWidth * 0.28, length * 0.18);
        const ux = dx / length;
        const uy = dy / length;
        block.threadPath += `M${fmt(from.x + ux * inset)} ${fmt(from.y + uy * inset)}L${fmt(to.x - ux * inset)} ${fmt(to.y - uy * inset)}`;
      }
    } else if (length > 0.02) {
      if (lastNormalIndex === index - 1 && lastNormalBlock === blockIndex) {
        block.linePath += `L${fmt(to.x)} ${fmt(to.y)}`;
      } else {
        block.linePath += `M${fmt(from.x)} ${fmt(from.y)}L${fmt(to.x)} ${fmt(to.y)}`;
      }
    }
    lastNormalIndex = index;
    lastNormalBlock = blockIndex;
    needleCandidates.push({ x: to.x, y: to.y });
  }

  const maxPoints = zoom >= 2 ? 3600 : zoom >= 1 ? 2200 : 650;
  const stride = Math.max(1, Math.ceil(needleCandidates.length / maxPoints));
  const needlePoints = needleCandidates.filter((_, index) => index % stride === 0);
  const needleIndex = options.showNeedle && limit > 0 && limit <= total ? limit - 1 : null;
  return {
    style,
    blocks: blocks.filter((block) => block.threadPath !== '' || block.linePath !== ''),
    jumpsPath: jumps.join(''),
    needlePoints,
    needleRadiusMm: Math.max(0.09, 0.17 / Math.sqrt(Math.max(1, zoom))),
    needleIndex,
    drawnStitches: Math.max(0, limit - 1),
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
