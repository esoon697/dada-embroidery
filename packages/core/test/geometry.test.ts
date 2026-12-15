import { describe, expect, it } from 'vitest';
import {
  boundsOfRings,
  distance,
  insetRing,
  pointInRing,
  pointInRings,
  ringAreaAbs,
  ringPerimeter,
  ringSignedArea,
  rotatePoint,
  simplifyPolyline,
  spansAt,
} from '../src/index.js';

const square = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 10 },
  { x: 0, y: 10 },
];

describe('geometry', () => {
  it('computes signed area and winding', () => {
    expect(ringSignedArea(square)).toBeCloseTo(100, 9);
    expect(ringSignedArea([...square].reverse())).toBeCloseTo(-100, 9);
    expect(ringAreaAbs(square)).toBeCloseTo(100, 9);
    expect(ringPerimeter(square)).toBeCloseTo(40, 9);
  });

  it('tests point containment with holes', () => {
    const hole = [
      { x: 3, y: 3 },
      { x: 3, y: 7 },
      { x: 7, y: 7 },
      { x: 7, y: 3 },
    ];
    expect(pointInRing({ x: 5, y: 5 }, square)).toBe(true);
    expect(pointInRing({ x: 15, y: 5 }, square)).toBe(false);
    expect(pointInRings({ x: 5, y: 5 }, [square, hole])).toBe(false);
    expect(pointInRings({ x: 1, y: 1 }, [square, hole])).toBe(true);
  });

  it('simplifies collinear points but keeps shape corners', () => {
    const noisy = [
      { x: 0, y: 0 },
      { x: 5, y: 0.01 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ];
    const simplified = simplifyPolyline(noisy, 0.1);
    expect(simplified.length).toBe(4);
    expect(simplified.some((point) => Math.abs(point.x - 5) < 1e-6)).toBe(false);
  });

  it('computes bounds and rotates around a centre', () => {
    const bounds = boundsOfRings([square]);
    expect(bounds).toEqual({ minX: 0, minY: 0, maxX: 10, maxY: 10 });
    const rotated = rotatePoint({ x: 10, y: 0 }, { x: 5, y: 5 }, 90);
    expect(rotated.x).toBeCloseTo(10, 9);
    expect(rotated.y).toBeCloseTo(10, 9);
    expect(distance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
  });

  it('computes scanline spans and inset rings', () => {
    expect(spansAt([square], 5)).toEqual([[0, 10]]);
    const inset = insetRing(square, 1);
    expect(inset.length).toBeGreaterThanOrEqual(4);
    const insetBounds = boundsOfRings([inset]);
    expect(insetBounds.minX).toBeGreaterThan(0);
    expect(insetBounds.maxX).toBeLessThan(10);
  });
});
