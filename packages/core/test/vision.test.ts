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

describe('shared trace topology',()=>{
  it('pairs every internal edge with exactly one reversed edge, including T junctions, counters and diagonal contacts',()=>{
    for (let seed=1;seed<=75;seed++) {
      const width=14,height=12;
      const image=mask(Array.from({length:height},()=>'#'.repeat(width)));
      image.palette.push({r:255,g:0,b:0},{r:0,g:100,b:0});
      let state=seed;
      for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
        state=(Math.imul(state,1664525)+1013904223)>>>0;
        image.labels[y*width+x]=seed===1 ? (x>y/2+2?1:y<5?2:0) :
          seed===2 ? (x>2 && x<10 && y>2 && y<10?1:0) :
          (state%5<2 ? state%3 : x>y*0.8 ? 0 : y>6?1:2);
      }
      const regions=traceRegions(image,{...opts,simplifyTolerancePx:1.15,sharedBoundaries:true});
      const edges=new Map<string,number>();
      let sum=0;
      for(const {ringsMm,topology} of regions) {
        for(const other of topology!.neighbors) {
          expect(regions.find(r=>r.topology!.face===other)?.topology!.neighbors).toContain(topology!.face);
        }
        for(const loop of ringsMm) {
          sum+=ringSignedArea(loop);
          loop.forEach((a,i)=>{
            const b=loop[(i+1)%loop.length]!;
            if (a.x===b.x && (a.x===0 || a.x===width) || a.y===b.y && (a.y===0 || a.y===height)) return;
            const key=[a.x,a.y,b.x,b.y].join(',');
            const reverse=[b.x,b.y,a.x,a.y].join(',');
            if (edges.has(reverse)) edges.delete(reverse);
            else { expect(edges.has(key)).toBe(false); edges.set(key,seed); }
          });
        }
      }
      expect([...edges]).toEqual([]);
      expect(sum).toBe(width*height);
    }
  });
});
