/**
 * Core units and coordinate conventions.
 *
 * ADR-0003: project coordinates are millimetres, origin at the top-left of the
 * design canvas, X to the right, Y downward, clockwise-positive rotation.
 * Machine formats (DST) are converted at the codec boundary only.
 */

export type Vec2 = { x: number; y: number };

export type Rect = { minX: number; minY: number; maxX: number; maxY: number };

export const MM_PER_INCH = 25.4;

/** Machine units used by Tajima DST: 1/10 mm. */
export const DST_UNITS_PER_MM = 10;

export function mmToDst(mm: number): number {
  return Math.round(mm * DST_UNITS_PER_MM);
}

export function dstToMm(units: number): number {
  return units / DST_UNITS_PER_MM;
}

export function roundMm(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function approxEqual(a: number, b: number, eps = 1e-9): boolean {
  return Math.abs(a - b) <= eps;
}

export function assertFiniteNumber(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${name} must be a finite number`);
  }
  return value;
}
