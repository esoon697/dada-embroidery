import { describe, expect, it } from 'vitest';
import type { Stitch } from '@aemb/core';
import { buildStitchDensity, densityLayout } from '../../lib/stitchDensity';

const row = (x: number, y: number, kind: Stitch['kind'] = 'normal'): Stitch => ({ x, y, kind });

describe('physical stitch density', () => {
  it('counts overlapping objects and underlay together and locates the first actual landing in playback order', () => {
    const stitches = [
      row(6, 6, 'jump'), row(6, 6), row(2.5, 2.5, 'trim'),
      { ...row(2.5, 2.5), role: 'underlay', sourceObjectId: 'base' } as const,
      row(2.5, 2.5, 'color-change'), { ...row(2.5, 2.5), sourceObjectId: 'top' },
      row(2.5, 2.5, 'stop'), row(2.5, 2.5, 'end'),
    ];
    const original = structuredClone(stitches);
    const grid = buildStitchDensity(stitches)!;
    expect(grid).toMatchObject({ cellMm: 2, total: 3, columns: 3, rows: 3 });
    expect(grid.counts[grid.peak]).toBe(2);
    expect(grid.first[grid.peak]).toBe(3);
    expect(grid.cellOf(stitches[5]!)).toBe(grid.peak);
    expect(stitches).toEqual(original);
  });

  it('uses physical grid boundaries across zero and after changes to the stitch extent', () => {
    const points = [row(-2, -2), row(-0.1, -0.1), row(0, 0), row(1.999, 1.999), row(2, 2)];
    for (const stitches of [points, [...points, row(-7, 23)]]) {
      const grid = buildStitchDensity(stitches)!;
      expect(points.map(point => grid.counts[grid.cellOf(point)])).toEqual([2, 2, 2, 2, 1]);
      expect(grid.first[grid.peak]).toBe(0);
    }
  });

  it('matches drawing and hit testing and never locates empty space or padding', () => {
    const grid = buildStitchDensity([row(0, 0), row(6, 2)])!;
    const { x, y, size, hit } = densityLayout(grid);
    expect(hit(x(0), y(0))).toBe(0);
    expect(hit(x(7) + size / 2, y(7) + size / 2)).toBe(7);
    expect(hit(x(2), y(2))).toBeNull();
    expect(hit(x(0) - 1, y(0))).toBeNull();
    expect(hit(x(7) + size, y(7))).toBeNull();
    expect(hit(x(0), y(0) - 1)).toBeNull();
    expect(hit(x(7), y(7) + size)).toBeNull();
  });

  it('handles a single occupied cell and does not wrap counts above 65535', () => {
    const grid = buildStitchDensity(Array<Stitch>(100_000).fill(row(3, 5)))!;
    expect([...grid.counts]).toEqual([100_000]);
    expect(grid.first[grid.peak]).toBe(0);
    const { width, height, hit } = densityLayout(grid);
    expect(hit(width / 2, height / 2)).toBe(0);
  });

  it('keeps large machine coordinate spans bounded without clipping remote stitches', () => {
    const grid = buildStitchDensity([row(-100_001, -200_005), row(100_000, 199_999)])!;
    expect(grid.cellMm).toBeGreaterThan(2);
    expect(grid.counts.length).toBeLessThanOrEqual(320 * 320);
    expect(grid.counts[0]).toBe(1);
    expect(grid.counts.at(-1)).toBe(1);
    expect(densityLayout(grid).size).toBeGreaterThanOrEqual(1);
  });

  it('skips invalid coordinates and empty or motion-only documents', () => {
    expect(buildStitchDensity([])).toBeNull();
    expect(buildStitchDensity([row(1, 2, 'jump'), row(NaN, 0), row(1, Infinity)])).toBeNull();
    const grid = buildStitchDensity([row(Infinity, 0), row(1, 2)])!;
    expect(grid.first[grid.peak]).toBe(1);
  });
});
