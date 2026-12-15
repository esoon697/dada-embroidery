import { describe, expect, it } from 'vitest';
import { booleanRings, flattenRingSets, ringSignedArea, ringsArea, type Vec2 } from '../src/index.js';

const square = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

describe('polygon boolean operations', () => {
  it('unites two overlapping squares into one ring', () => {
    const result = booleanRings([square(0, 0, 10, 10)], [square(5, 5, 15, 15)], 'unite');
    expect(result).toHaveLength(1);
    expect(ringsArea(result[0]!)).toBeCloseTo(175, 3);
    expect(ringSignedArea(result[0]![0]!)).toBeGreaterThan(0);
  });

  it('intersects and subtracts overlapping squares', () => {
    const intersection = booleanRings([square(0, 0, 10, 10)], [square(5, 5, 15, 15)], 'intersect');
    expect(intersection).toHaveLength(1);
    expect(ringsArea(intersection[0]!)).toBeCloseTo(25, 3);

    const difference = booleanRings([square(0, 0, 10, 10)], [square(5, 5, 15, 15)], 'subtract');
    expect(difference).toHaveLength(1);
    expect(ringsArea(difference[0]!)).toBeCloseTo(75, 3);
  });

  it('produces a hole when a smaller square is subtracted', () => {
    const result = booleanRings([square(0, 0, 10, 10)], [square(4, 4, 6, 6)], 'subtract');
    expect(result).toHaveLength(1);
    expect(result[0]).toHaveLength(2);
    expect(ringsArea(result[0]!)).toBeCloseTo(96, 3);
    expect(ringSignedArea(result[0]![1]!)).toBeLessThan(0);
  });

  it('returns two regions for disjoint union and excludes the overlap', () => {
    const disjoint = booleanRings([square(0, 0, 10, 10)], [square(20, 0, 30, 10)], 'unite');
    expect(disjoint).toHaveLength(2);
    expect(ringsArea(flattenRingSets(disjoint))).toBeCloseTo(200, 3);

    const exclusive = booleanRings([square(0, 0, 10, 10)], [square(5, 5, 15, 15)], 'exclude');
    expect(exclusive).toHaveLength(2);
    expect(ringsArea(flattenRingSets(exclusive))).toBeCloseTo(150, 3);
  });
});
