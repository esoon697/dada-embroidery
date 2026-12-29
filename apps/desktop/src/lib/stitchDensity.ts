import type { Stitch } from '@aemb/core';

const BASE_MM = 2;
const MAX_SIDE = 320;
export const densityColors = ['#c5e1d7', '#8cc8be', '#51a8a7', '#357c91', '#295673', '#182f51'];

function isLanding(stitch: Stitch): boolean {
  return stitch.kind === 'normal' && Math.abs(stitch.x) <= Number.MAX_SAFE_INTEGER &&
    Math.abs(stitch.y) <= Number.MAX_SAFE_INTEGER;
}

/** Grid lines stay anchored to physical zero, even for negative machine coordinates. */
export function buildStitchDensity(stitches: readonly Stitch[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let total = 0;
  for (const stitch of stitches) {
    if (!isLanding(stitch)) continue;
    minX = Math.min(minX, stitch.x);
    minY = Math.min(minY, stitch.y);
    maxX = Math.max(maxX, stitch.x);
    maxY = Math.max(maxY, stitch.y);
    total++;
  }
  if (!total) return null;

  // Two bounded passes keep even widely separated machine stitches inexpensive.
  const span = Math.max(maxX - minX, maxY - minY);
  const cellMm = BASE_MM * Math.max(1, Math.ceil(span / (BASE_MM * (MAX_SIDE - 1))));
  const left = Math.floor(minX / cellMm), top = Math.floor(minY / cellMm);
  const columns = Math.floor(maxX / cellMm) - left + 1;
  const rows = Math.floor(maxY / cellMm) - top + 1;
  const counts = new Uint32Array(columns * rows);
  const first = new Uint32Array(counts.length);
  const cellOf = (stitch: Stitch) =>
    (Math.floor(stitch.y / cellMm) - top) * columns + Math.floor(stitch.x / cellMm) - left;
  let peak = 0;
  for (let i = 0; i < stitches.length; i++) {
    const stitch = stitches[i]!;
    if (!isLanding(stitch)) continue;
    const cell = cellOf(stitch);
    if (!counts[cell]) first[cell] = i;
    counts[cell]!++;
    if (counts[cell]! > counts[peak]!) peak = cell;
  }
  return { cellMm, columns, rows, counts, first, peak, total, cellOf,
    originX: left * cellMm, originY: top * cellMm };
}

export type StitchDensity = NonNullable<ReturnType<typeof buildStitchDensity>>;

/** Drawing and hit testing use the same square grid inside a fixed aspect ratio. */
export function densityLayout(grid: StitchDensity) {
  const width = 640, height = 480;
  const size = Math.floor(Math.min((width - 32) / grid.columns, (height - 32) / grid.rows));
  const left = Math.floor((width - grid.columns * size) / 2);
  const top = Math.floor((height - grid.rows * size) / 2);
  const x = (cell: number) => left + (cell % grid.columns) * size;
  const y = (cell: number) => top + Math.floor(cell / grid.columns) * size;
  function hit(px: number, py: number) {
    const col = Math.floor((px - left) / size), row = Math.floor((py - top) / size);
    if (col < 0 || col >= grid.columns || row < 0 || row >= grid.rows) return null;
    const cell = row * grid.columns + col;
    return grid.counts[cell] ? cell : null;
  }
  return { width, height, size, x, y, hit };
}
