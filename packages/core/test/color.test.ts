import { describe, expect, it } from 'vitest';
import {
  hexToRgb,
  colorDistance,
  detectBorderBackground,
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

  it('remaps labels after palette entries are sorted by coverage', () => {
    // Regression: when every k-means center is used, labels were left pointing
    // at pre-sort center indices while the palette was sorted by coverage, so a
    // white background could be rendered with the blue palette entry.
    const image = paint(60, 40, { r: 255, g: 255, b: 255 }, [
      { x: 2, y: 2, w: 15, h: 15, color: { r: 220, g: 30, b: 30 } },
      { x: 25, y: 5, w: 25, h: 25, color: { r: 30, g: 60, b: 220 } },
      { x: 5, y: 25, w: 10, h: 10, color: { r: 30, g: 180, b: 80 } },
    ]);
    const quantized = quantizeImage(image, {
      maxColors: 4,
      removeBackground: false,
      sampleStride: 1,
      seed: 3,
    });
    expect(quantized.palette).toHaveLength(4);
    const background = quantized.palette[quantized.labels[0]!]!;
    expect(background.r).toBeGreaterThan(240);
    expect(background.g).toBeGreaterThan(240);
    expect(background.b).toBeGreaterThan(240);
    const blue = quantized.palette[quantized.labels[10 * 60 + 35]!]!;
    expect(blue.b).toBeGreaterThan(180);
    expect(blue.r).toBeLessThan(80);
    const red = quantized.palette[quantized.labels[5 * 60 + 5]!]!;
    expect(red.r).toBeGreaterThan(180);
    expect(red.b).toBeLessThan(80);
  });

  it('removes only border-connected background while preserving same-colour interior regions', () => {
    const image = paint(60, 60, { r: 255, g: 255, b: 255 }, [
      // Inner white region is painted first, then the blue ring around it.
      { x: 20, y: 20, w: 20, h: 20, color: { r: 255, g: 255, b: 255 } },
      { x: 15, y: 15, w: 30, h: 30, color: { r: 30, g: 90, b: 220 } },
    ]);
    const quantized = quantizeImage(image, { maxColors: 3, removeBackground: true, sampleStride: 1 });
    expect(quantized.labels[0]).toBe(-1);
    expect(quantized.labels[16 * 60 + 16]).toBeGreaterThanOrEqual(0);
    const centerLabel = quantized.labels[30 * 60 + 30]!;
    expect(centerLabel).toBeGreaterThanOrEqual(0);
    const centerColor = quantized.palette[centerLabel]!;
    expect(centerColor.r).toBeGreaterThan(240);
    expect(centerColor.g).toBeGreaterThan(240);
    expect(centerColor.b).toBeGreaterThan(240);
  });

  it('detects a dominant solid border colour even when artwork touches part of the frame', () => {
    // Bottom half is blue and touches the bottom/right/left border; the white
    // background still owns the majority of border samples.
    const image = paint(60, 40, { r: 255, g: 255, b: 255 }, [
      { x: 0, y: 20, w: 60, h: 20, color: { r: 20, g: 100, b: 220 } },
    ]);
    const background = detectBorderBackground(image, 8, 18);
    expect(background).not.toBeNull();
    expect(background!.r).toBeGreaterThan(240);
    expect(background!.g).toBeGreaterThan(240);
    expect(background!.b).toBeGreaterThan(240);
    const quantized = quantizeImage(image, { maxColors: 3, removeBackground: true, sampleStride: 1 });
    expect(quantized.labels[0]).toBe(-1);
    expect(quantized.labels[30 * 60 + 30]).toBeGreaterThanOrEqual(0);
  });

  it('keeps the background when background removal is disabled', () => {
    const image = paint(20, 20, { r: 255, g: 255, b: 255 }, []);
    const quantized = quantizeImage(image, { maxColors: 2, removeBackground: false, sampleStride: 1 });
    expect(quantized.labels[0]).toBeGreaterThanOrEqual(0);
    expect(quantized.skippedPixels).toBe(0);
    expect(quantized.palette.length).toBe(1);
  });

  it('treats fully transparent pixels as background', () => {
    const image = paint(10, 10, { r: 0, g: 0, b: 0 }, []);
    for (let i = 0; i < image.data.length; i += 4) image.data[i + 3] = 0;
    const quantized = quantizeImage(image, { maxColors: 3 });
    expect(quantized.palette.length).toBe(0);
    expect(quantized.skippedPixels).toBe(100);
  });
});
