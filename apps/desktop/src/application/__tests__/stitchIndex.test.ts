import { describe, expect, it } from 'vitest';
import { neighborSewingIndex, classifyStitchLength, createEmptyProject, type IdentifiedStitch } from '@aemb/core';
import { buildStitchIndex, stitchIndex } from '../../lib/stitchIndex';
import { createOverlayRenderer } from '../../lib/stitchOverlay';

function row(id: number, x: number, y: number, kind: IdentifiedStitch['kind'] = 'normal'): IdentifiedStitch {
  return { id: String(id), x, y, kind, sourceObjectId: 'obj' };
}
const empty = new Set<string>();

describe('stitch inspection', () => {
  it('previews sewing distances with the quality thresholds and travel boundaries', () => {
    const rows = [row(0, 0, 0), row(1, 0, 0, 'stop'), row(2, 1, 0), row(3, 5, 6, 'jump'), row(4, 6, 6)];
    expect(neighborSewingIndex(rows, 0, 1)).toBe(2);
    expect(neighborSewingIndex(rows, 2, -1)).toBe(0);
    expect(neighborSewingIndex(rows, 2, 1)).toBe(-1);
    expect(neighborSewingIndex(rows, 4, -1)).toBe(-1);
    expect([0.3, 0.4, 7.05, 7.06].map(n => classifyStitchLength(n, 0.4, 7))).toEqual(['short', 'ok', 'ok', 'long']);
  });

  it('resolves overlapping records to the selected one, then the most recent normal stitch', () => {
    const rows = [row(0, -4, 0), row(1, -4, 0), row(2, -4, 0, 'trim')];
    const index = stitchIndex(rows);
    expect(stitchIndex(rows)).toBe(index);
    expect(stitchIndex([...rows])).not.toBe(index);
    expect(index.nearest({ x: -3.9, y: 0 }, 0.3, empty)).toBe(rows[1]);
    expect(index.nearest({ x: -3.9, y: 0 }, 0.3, new Set(['2']))).toBe(rows[2]);
    expect(index.nearest({ x: -3.9, y: 0 }, 0.05, empty)).toBeUndefined();
  });

  it('recovers all records in sewing order even if only a few handles are visible', () => {
    const rows = Array.from({ length: 12000 }, (_, i) => row(i, i % 100, Math.floor(i / 100)));
    const index = buildStitchIndex(rows);
    const rect = { minX: 0, minY: 0, maxX: 99, maxY: 119 };
    expect(index.box(rect)).toEqual(rows.map(s => s.id));
    const visible = index.visible(rect, new Set(['631']), 20);
    expect(visible).toHaveLength(20);
    expect(visible.at(-1)).toBe(rows[631]);
    expect(index.visible(rect, new Set(rows.map(s => s.id)), 20)).toHaveLength(20);
    expect(index.visible({ ...rect, maxX: 1, maxY: 1 }, empty)).toHaveLength(4);
    expect(index.nearest({ x: 65.2, y: 35 }, 0.4, empty)).toBe(rows[3565]);
  });

  it('projects insertion onto the closest same-object segment across bucket boundaries', () => {
    const rows = [row(0, -8, 2), row(1, 8, 2), row(2, 8, 8, 'jump'), row(3, 10, 10)];
    const index = buildStitchIndex(rows);
    expect(index.segment({ x: 0.512, y: 2.2 }, 0.3)).toEqual({ afterStitchId: '0', x: 0.51, y: 2 });
    expect(index.segment({ x: 8, y: 6 }, 0.3)).toBeUndefined();
    const underlay = buildStitchIndex([rows[0]!, { ...rows[1]!, role: 'underlay' }]);
    expect(underlay.segment({ x: 1, y: 2 }, 0.2, false)).toBeUndefined();
    expect(underlay.segment({ x: 1, y: 2 }, 0.2, true)?.afterStitchId).toBe('0');
    expect(index.segment({ x: 7.999, y: 2 }, 0.3)).toBeUndefined();
    expect(buildStitchIndex([rows[0]!, { ...rows[1]!, sourceObjectId: 'other' }])
      .segment({ x: 4, y: 2 }, 0.2)).toBeUndefined();
  });

  it('matches a full scan on negative, fractional and boundary coordinates', () => {
    const rows = Array.from({ length: 1000 }, (_, i) => row(i, (i * 13 % 133) / 4 - 15, (i * 79 % 131) / 3 - 25));
    const index = buildStitchIndex(rows);
    for (let i = 0; i < 50; i++) {
      const p = { x: i * 0.33 - 10, y: 10 - i * 0.72 };
      const d = (s: IdentifiedStitch) => (s.x - p.x) ** 2 + (s.y - p.y) ** 2;
      const expected = [...rows].reverse().filter(s => d(s) <= 1).sort((a, b) => d(a) - d(b))[0];
      expect(index.nearest(p, 1, empty)).toBe(expected);
      expect(index.box({ minX: p.x, minY: p.y, maxX: p.x + 3, maxY: p.y + 2 }))
        .toEqual(rows.filter(s => s.x >= p.x && s.x <= p.x + 3 && s.y >= p.y && s.y <= p.y + 2).map(s => s.id));
    }
  });
});

describe('stitch playback ranges', () => {
  const project = createEmptyProject({ id: 'frames', name: 'frames', appVersion: '1', widthMm: 120, heightMm: 120 });
  project.stitches = Array.from({ length: 2600 }, (_, i) => row(i, i, 0));
  project.stitches[1025]!.role = 'underlay';
  project.stitches[1026]!.kind = 'jump';
  project.colorBlocks = [{ index: 0, threadColorId: 'th_red', startStitch: 0, endStitch: 1023, stitchCount: 1024 },
    { index: 1, threadColorId: 'th_black', startStitch: 1024, endStitch: 2599, stitchCount: 1576 }];

  it('preserves the segment at a chunk and color boundary and separates underlay and travel', () => {
    const render = createOverlayRenderer(project, 'lines');
    const before = render({ limit: 1024 });
    const after = render({ limit: 1028, points: false });
    expect(before.blocks).toHaveLength(1);
    expect(after.blocks[0]).toBe(before.blocks[0]);
    expect(after.blocks[1]).toMatchObject({ color: '#111111', linePath: 'M1023 0L1024 0M1026 0L1027 0' });
    expect(after.underlayPath).toBe('M1024 0L1025 0');
    expect(after.jumpsPath).toBe('M1025 0L1026 0');
    expect(after.needlePoints).toHaveLength(0);
  });

  it.each(['thread', 'lines'] as const)('supports seeking backwards and forwards in %s', style => {
    const render = createOverlayRenderer(project, style);
    for (const limit of [2600, 0, 1, 1024, 1025, 2047, 2048, 2050, 300]) {
      const frame = render({ limit, showNeedle: true });
      expect(frame).toEqual(createOverlayRenderer(project, style)({ limit, showNeedle: true }));
      expect(frame.needleIndex).toBe(limit ? limit - 1 : null);
      expect(frame.blocks.reduce((n, b) => n + (b.threadPath + b.linePath).split('L').length - 1, 0))
        .toBe(Math.max(0, limit - 1) - Number(limit > 1025) - Number(limit > 1026));
    }
  });
});
