import { describe, expect, it } from 'vitest';
import {
  hexToRgb,
  colorDistance,
  mixRgb,
  nearestPaletteIndex,
  quantizeImage,
  rgbToHex,
  rgbToLab,
  labToRgb,
  type RgbaImage,
} from '../src/index.js';

function paint(
  width: number,
  height: number,
  fill: { r: number; g: number; b: number },
  rects: Array<{ x: number; y: number; w: number; h: number; color: { r: number; g: number; b: number } }>,
): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const rect = rects.find((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
      const color = rect?.color ?? fill;
      data[offset] = color.r;
      data[offset + 1] = color.g;
      data[offset + 2] = color.b;
      data[offset + 3] = 255;
    }
  }
  return { width, height, data };
}

describe('color', () => {
  it('round-trips hex values', () => {
    expect(rgbToHex({ r: 198, g: 40, b: 40 })).toBe('#c62828');
    expect(hexToRgb('#c62828')).toEqual({ r: 198, g: 40, b: 40 });
    expect(() => hexToRgb('nope')).toThrow();
  });

  it('measures perceptual and euclidean distance', () => {
    const red = hexToRgb('#c62828');
    const nearRed = hexToRgb('#cc3333');
    const blue = hexToRgb('#1565c0');
    expect(colorDistance(red, nearRed)).toBeLessThan(colorDistance(red, blue));
    expect(nearestPaletteIndex(nearRed, [blue, red])).toBe(1);
    const lab = rgbToLab(red);
    const back = labToRgb(lab);
    expect(Math.abs(back.r - red.r)).toBeLessThanOrEqual(2);
    expect(Math.abs(back.g - red.g)).toBeLessThanOrEqual(2);
    expect(Math.abs(back.b - red.b)).toBeLessThanOrEqual(2);
  });

  it('mixes colours linearly', () => {
    expect(mixRgb({ r: 0, g: 0, b: 0 }, { r: 100, g: 200, b: 50 }, 0.5)).toEqual({ r: 50, g: 100, b: 25 });
  });

  it('quantizes deterministically and removes the white background', () => {
    const image = paint(60, 40, { r: 255, g: 255, b: 255 }, [
      { x: 5, y: 5, w: 20, h: 20, color: { r: 200, g: 30, b: 30 } },
      { x: 35, y: 10, w: 15, h: 15, color: { r: 20, g: 60, b: 200 } },
    ]);
    const first = quantizeImage(image, { maxColors: 4, removeBackground: true, sampleStride: 1 });
    const second = quantizeImage(image, { maxColors: 4, removeBackground: true, sampleStride: 1 });
    expect(first.palette.length).toBeGreaterThanOrEqual(2);
    expect(first.palette.length).toBeLessThanOrEqual(4);
    expect(Array.from(second.labels)).toEqual(Array.from(first.labels));
    // White corner is background.
    expect(first.labels[0]).toBe(-1);
    // Both red pixels share one label, distinct from the blue region.
    const redLabel = first.labels[10 * 60 + 10]!;
    const blueLabel = first.labels[15 * 60 + 40]!;
    expect(redLabel).toBeGreaterThanOrEqual(0);
    expect(blueLabel).toBeGreaterThanOrEqual(0);
    expect(redLabel).not.toBe(blueLabel);
    expect(first.labels[6 * 60 + 6]).toBe(redLabel);
  });

  it('treats fully transparent pixels as background', () => {
    const image = paint(10, 10, { r: 0, g: 0, b: 0 }, []);
    for (let i = 0; i < image.data.length; i += 4) image.data[i + 3] = 0;
    const quantized = quantizeImage(image, { maxColors: 3 });
    expect(quantized.palette.length).toBe(0);
    expect(quantized.skippedPixels).toBe(100);
  });
});
