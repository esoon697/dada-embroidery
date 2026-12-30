import { describe, expect, it } from 'vitest';
import { labelRegions, ringSignedArea, traceRegions, type QuantizedImage } from '../src/index.js';

function mask(rows: string[]): QuantizedImage {
  const labels = Int16Array.from(rows.join('').split('').map(v => v === '#' ? 0 : -1));
  const count = labels.filter(v => v === 0).length;
  return { width: rows[0]!.length, height: rows.length, labels, palette: [{ r: 0, g: 0, b: 0 }],
    counts: [count], coverage: [1], skippedPixels: labels.length - count };
}
const opts = { mmPerPixel: 1, offsetMm: { x: 0, y: 0 }, minAreaPx: 1 };

describe('raster boundaries', () => {
  it('keeps discarded labels separate when reusing the next component id', () => {
    const result = labelRegions(mask(['#.#.##', '....##', '#.#...']), { minAreaPx: 2 });
    expect(result.components.map(c => c.pixelCount)).toEqual([4]);
    expect(Array.from(result.componentIds.slice(0, 6))).toEqual([-2, -1, -2, -1, 0, 0]);
  });

  it('separates diagonally touching holes, preserving small counters and dots', () => {
    const regions = traceRegions(mask(['#####..', '#.###..', '##.##..', '###.#..', '#####.#']),
      { ...opts, simplifyTolerancePx: 2.25 });
    expect(regions.map(r => r.ringsMm.map(ringSignedArea))).toEqual([[25, -1, -1, -1], [1]]);
  });

  it('conserves signed pixel area and closes each face exactly once on every 3×3 mask', () => {
    for (let bits = 1; bits < 512; bits++) {
      const rows = bits.toString(2).padStart(9, '0').replaceAll('1', '#').match(/.../g)!;
      const image = mask(rows);
      const regions = traceRegions(image, { ...opts, simplifyTolerancePx: 0 });
      expect(regions.reduce((sum, r) => sum + r.areaPx, 0)).toEqual(image.counts[0]);
      for (const { ringsMm, areaPx } of regions) {
        expect(ringsMm.reduce((sum, ring) => sum + ringSignedArea(ring), 0)).toEqual(areaPx);
        ringsMm.forEach((ring, i) => {
          expect(ring.length).toBeGreaterThanOrEqual(4);
          expect(new Set(ring.map(p => p.x + 4 * p.y)).size).toEqual(ring.length);
          expect(Math.sign(ringSignedArea(ring))).toEqual(i ? -1 : 1);
        });
      }
    }
  });
});
