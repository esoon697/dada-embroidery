import { describe, expect, it } from 'vitest';
import { createEmptyProject, type ColorBlock, type Stitch } from '@aemb/core';
import { buildStitchOverlay, deriveStitchStops, lineContrastColor, mixHex } from '../../lib/stitchOverlay';

function makeProject() {
  const project = createEmptyProject({ id: 'proj_overlay', name: 'Overlay', appVersion: '0.2.0', widthMm: 120, heightMm: 120 });
  const stitches: Stitch[] = [
    { x: 10, y: 10, kind: 'normal', role: 'top' },
    { x: 12, y: 10, kind: 'normal', role: 'top' },
    { x: 12, y: 12, kind: 'normal', role: 'top' },
    { x: 12, y: 12, kind: 'color-change' },
    { x: 15, y: 12, kind: 'normal', role: 'top' },
    { x: 15, y: 15, kind: 'normal', role: 'top' },
    { x: 20, y: 15, kind: 'jump' },
    { x: 22, y: 20, kind: 'normal', role: 'top' },
    { x: 24, y: 20, kind: 'stop' },
    { x: 24, y: 20, kind: 'end' },
  ];
  const blocks: ColorBlock[] = [
    { index: 0, threadColorId: 'th_black', startStitch: 0, endStitch: 2, stitchCount: 3 },
    { index: 1, threadColorId: 'th_red', startStitch: 4, endStitch: 7, stitchCount: 4 },
  ];
  project.stitches = stitches;
  project.colorBlocks = blocks;
  return project;
}

describe('ZigZag-style stitch overlay', () => {
  it('builds shaded thread paths and thin structural lines from the same plan', () => {
    const project = makeProject();
    const thread = buildStitchOverlay(project, 'thread', { zoom: 1, showNeedle: true });
    const lines = buildStitchOverlay(project, 'lines', { zoom: 1 });
    expect(thread.style).toBe('thread');
    expect(thread.blocks.length).toBe(2);
    expect(thread.blocks.every((block) => block.threadPath.length > 0)).toBe(true);
    expect(thread.blocks[0]!.color).toBe('#111111');
    expect(thread.blocks[1]!.color).toBe('#c62828');
    expect(thread.needleIndex).toBe(project.stitches.length - 1);
    // A jump segment is not a normal thread stitch.
    expect(thread.jumpsPath).toContain('M15 15L20 15');
    expect(thread.drawnStitches).toBe(project.stitches.length - 1);

    expect(lines.style).toBe('lines');
    expect(lines.blocks.every((block) => block.linePath.length > 0)).toBe(true);
    expect(lines.needlePoints.length).toBeGreaterThan(0);
    expect(lines.blocks[0]!.contrast).toBe(lineContrastColor('#111111'));
    // Shortened thread strokes retain both endpoints with a visible inset.
    expect(thread.blocks[0]!.threadPath).not.toContain('M10 10L12 10');
    expect(lines.blocks[0]!.linePath).toContain('M10 10L12 10');
  });

  it('renders a partial prefix for playback and derives colour/stop boundaries', () => {
    const project = makeProject();
    const partial = buildStitchOverlay(project, 'thread', { limit: 4, zoom: 1 });
    expect(partial.blocks).toHaveLength(1);
    expect(partial.blocks[0]!.threadPath).not.toContain('M12 12'); // only stitches up to index 3
    expect(partial.drawnStitches).toBe(3);
    const none = buildStitchOverlay(project, 'lines', { limit: 0 });
    expect(none.blocks).toHaveLength(0);
    expect(none.needlePoints).toHaveLength(0);

    const stops = deriveStitchStops(project);
    expect(stops[0]).toBe(0);
    expect(stops).toContain(3); // end of first colour block
    expect(stops).toContain(8); // colour-change record + first block boundary around index 8
    expect(stops[stops.length - 1]).toBe(project.stitches.length);
    expect(new Set(stops).size).toBe(stops.length);
  });

  it('batches disconnected thread runs without drawing across a trim or losing stops', () => {
    const project = makeProject();
    project.stitches[3]!.kind = 'trim';
    project.stitches[4]!.kind = 'jump';
    project.colorBlocks[1]!.threadColorId = 'th_black';
    const before = structuredClone(project);
    const overlay = buildStitchOverlay(project, 'thread');
    expect(overlay.blocks).toHaveLength(1);
    expect(overlay.blocks[0]!.threadPath.match(/M/g)).toHaveLength(4);
    expect(overlay.jumpsPath).toContain('M12 12L15 12');
    expect(deriveStitchStops(project)).toContain(3);
    expect(project).toEqual(before);
  });

  it('mixes readable contrast colours on the light fabric', () => {
    const contrast = lineContrastColor('#f7f7f2');
    const numeric = Number.parseInt(contrast.slice(1), 16);
    const luminance = (((numeric >> 16) & 255) * 0.2126 + ((numeric >> 8) & 255) * 0.7152 + (numeric & 255) * 0.0722) / 255;
    expect(luminance).toBeLessThan(0.35);
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080');
  });
});
