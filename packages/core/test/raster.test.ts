import { describe, expect, it } from 'vitest';
import { boundsOfRings, fitImageToCanvas, rasterToObjects, type RgbaImage } from '../src/index.js';

function blank(width: number, height: number): RgbaImage {
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
}

function fillRect(image: RgbaImage, x0: number, y0: number, w: number, h: number, rgb: [number, number, number]): void {
  for (let y = y0; y < y0 + h; y += 1) {
    for (let x = x0; x < x0 + w; x += 1) {
      const index = (y * image.width + x) * 4;
      image.data[index] = rgb[0];
      image.data[index + 1] = rgb[1];
      image.data[index + 2] = rgb[2];
      image.data[index + 3] = 255;
    }
  }
}

describe('raster trace', () => {
  it('fits an image preserving aspect ratio and centring it', () => {
    const fit = fitImageToCanvas(200, 100, 120, 120, 5);
    expect(fit.mmPerPixel).toBeCloseTo(110 / 200, 6);
    expect(fit.offsetMm.x).toBeCloseTo(5, 6);
    expect(fit.offsetMm.y).toBeCloseTo(32.5, 6);
  });

  it('converts distinct colour regions into path objects in mm', () => {
    const image = blank(60, 60);
    fillRect(image, 10, 10, 15, 15, [220, 30, 30]);
    fillRect(image, 35, 30, 18, 12, [30, 60, 220]);

    const result = rasterToObjects(image, {
      assetId: 'ast_test',
      canvasWidthMm: 120,
      canvasHeightMm: 120,
      maxColors: 4,
      minAreaPx: 20,
    });

    expect(result.objects.length).toBeGreaterThanOrEqual(2);
    expect(result.mmPerPixel).toBeGreaterThan(0);
    expect(result.quantized.palette.length).toBeLessThanOrEqual(4);

    for (const object of result.objects) {
      const bounds = boundsOfRings(object.rings);
      expect(bounds.minX).toBeGreaterThanOrEqual(0);
      expect(bounds.maxX).toBeLessThanOrEqual(120);
      expect(bounds.minY).toBeGreaterThanOrEqual(0);
      expect(bounds.maxY).toBeLessThanOrEqual(120);
      expect(object.sourceRef.kind === 'raster-trace' ? object.sourceRef.assetId : undefined).toBe('ast_test');
    }
  });

  it('is deterministic for the same pixels', () => {
    const image = blank(40, 40);
    fillRect(image, 5, 5, 20, 20, [10, 160, 90]);
    const options = { assetId: 'ast_a', canvasWidthMm: 100, canvasHeightMm: 100, maxColors: 3, minAreaPx: 30 };
    const first = rasterToObjects(image, options);
    const second = rasterToObjects(image, options);
    expect(second.objects.map((object) => object.rings)).toEqual(first.objects.map((object) => object.rings));
  });

  it('applies a normalised crop before tracing', () => {
    const image = blank(40, 40);
    fillRect(image, 0, 0, 20, 40, [220, 30, 30]);
    fillRect(image, 20, 0, 20, 40, [30, 60, 220]);
    const full = rasterToObjects(image, {
      assetId: 'ast_full',
      canvasWidthMm: 100,
      canvasHeightMm: 100,
      maxColors: 3,
      minAreaPx: 20,
      quantize: { removeBackground: false },
    });
    const cropped = rasterToObjects(image, {
      assetId: 'ast_crop',
      canvasWidthMm: 100,
      canvasHeightMm: 100,
      maxColors: 3,
      minAreaPx: 20,
      crop: { x: 0.5, y: 0, width: 0.5, height: 1 },
      quantize: { removeBackground: false },
    });
    expect(full.objects.length).toBeGreaterThanOrEqual(2);
    expect(cropped.quantized.width).toBe(20);
    expect(cropped.quantized.height).toBe(40);
    expect(cropped.objects.length).toBeGreaterThanOrEqual(1);
    for (const object of cropped.objects) {
      expect(object.fillColor).toBe('#1e3cdc');
    }
  });

  it('rejects an image without pixels', () => {
    expect(() => fitImageToCanvas(0, 10, 100, 100)).toThrow(/no pixels/);
  });
});
