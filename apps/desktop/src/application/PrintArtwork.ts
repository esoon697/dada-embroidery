import type { ProjectSnapshot } from '@aemb/core';
import { StitchPlanService } from './StitchPlanService';
import { designHex } from './DesignReference';

// Frame the final stitch-out independently of canvas size and machine origin.
// Only design colors with actual landings belong in the customer palette.
export function printArtwork(project: ProjectSnapshot) {
  const stitches = StitchPlanService.effectiveStitches(project);
  const colorBlocks = StitchPlanService.effectiveColorBlocks(project);
  const palette = new Map(project.embroidery.threadPalette.map(thread => [thread.id, designHex(thread.hex)]));
  const colors = new Set<string>();
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  let block = 0, visible = false, missingColor = false;
  for (const [i, point] of stitches.entries()) {
    if (point.kind !== 'normal') continue;
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
    while (block < colorBlocks.length && colorBlocks[block].endStitch < i) block++;
    const row = colorBlocks[block];
    const hex = row && row.startStitch <= i ? palette.get(row.threadColorId) : undefined;
    if (hex) colors.add(hex);
    else missingColor = true;
    // SampleSurface omits underlay, zero-length stitches and isolated first points.
    const prev = stitches[i - 1];
    if (prev && point.role !== 'underlay' && Math.hypot(point.x - prev.x, point.y - prev.y) > 0.02) visible = true;
  }
  const width = right - left, height = bottom - top;
  if (!visible || !Number.isFinite(width + height)) return null;
  const pad = Math.max(0.6, Math.max(width, height) * 0.035);
  const framed: ProjectSnapshot = {
    ...project,
    stitchEditing: undefined,
    embroidery: { ...project.embroidery, threadPalette: Array.from(palette, ([id, hex]) =>
      ({ id, hex: hex ?? '#8b98a8', name: '', catalog: '' })) },
    design: { ...project.design, canvas: { widthMm: width + 2 * pad, heightMm: height + 2 * pad } },
    stitches: stitches.map(({ x, y, kind, role }) => ({ x: x - left + pad, y: y - top + pad, kind, role })),
    colorBlocks,
  };
  return {
    framed, colors: [...colors], missingColor,
    footprint: `${Number(width.toFixed(1))} × ${Number(height.toFixed(1))} mm`,
  };
}
