import type { RgbaImage, QuantizeOptions, QuantizedImage } from './color.js';
import { quantizeImage } from './color.js';
import type { PathObject } from './design.js';
import type { Vec2 } from './units.js';
import { traceRegions, tracedRegionsToObjects } from './vision.js';
import type { TracedRegion } from './vision.js';

export type RasterImportOptions = {
  /** Identifier the traced objects point back to (asset id). */
  assetId: string;
  /** Output canvas size used to fit the artwork. */
  canvasWidthMm: number;
  canvasHeightMm: number;
  /** Kept-free margin around the traced artwork. */
  marginMm?: number;
  /** Maximum palette entries (2–32 sensible). */
  maxColors?: number;
  /** Components smaller than this many pixels are dropped. */
  minAreaPx?: number;
  /** Explicit millimetres-per-pixel override; otherwise the image is fitted to the canvas. */
  mmPerPixel?: number;
  /** Offset override used with an explicit mmPerPixel. */
  offsetMm?: Vec2;
  /** Polygon simplification tolerance in source pixels. */
  simplifyTolerancePx?: number;
  ignorePaletteIndices?: number[];
  startZOrder?: number;
  colorNames?: (index: number) => string;
  quantize?: Omit<QuantizeOptions, 'maxColors'>;
};

export type RasterImportResult = {
  objects: PathObject[];
  regions: TracedRegion[];
  quantized: QuantizedImage;
  mmPerPixel: number;
  offsetMm: Vec2;
  warnings: string[];
};

/** Fit an image into a canvas, preserving aspect ratio and centring it. */
export function fitImageToCanvas(
  widthPx: number,
  heightPx: number,
  canvasWidthMm: number,
  canvasHeightMm: number,
  marginMm = 5,
): { mmPerPixel: number; offsetMm: Vec2 } {
  if (!(widthPx > 0) || !(heightPx > 0)) throw new Error('fitImageToCanvas: image has no pixels');
  const availableWidth = Math.max(1, canvasWidthMm - marginMm * 2);
  const availableHeight = Math.max(1, canvasHeightMm - marginMm * 2);
  const mmPerPixel = Math.min(availableWidth / widthPx, availableHeight / heightPx);
  return {
    mmPerPixel,
    offsetMm: {
      x: (canvasWidthMm - widthPx * mmPerPixel) / 2,
      y: (canvasHeightMm - heightPx * mmPerPixel) / 2,
    },
  };
}

/**
 * Quantize a raster image, trace connected colour regions and convert them to
 * editable path objects. Every step is deterministic for a given input.
 */
export function rasterToObjects(image: RgbaImage, options: RasterImportOptions): RasterImportResult {
  const warnings: string[] = [];
  const marginMm = options.marginMm ?? 5;
  const fitted =
    options.mmPerPixel !== undefined
      ? { mmPerPixel: options.mmPerPixel, offsetMm: options.offsetMm ?? { x: 0, y: 0 } }
      : fitImageToCanvas(image.width, image.height, options.canvasWidthMm, options.canvasHeightMm, marginMm);
  const maxColors = Math.max(2, Math.min(32, options.maxColors ?? 12));
  const quantized = quantizeImage(image, { ...(options.quantize ?? {}), maxColors });
  if (quantized.palette.length === 0) {
    warnings.push('No opaque pixels were found; the raster produced no regions.');
    return { objects: [], regions: [], quantized, ...fitted, warnings };
  }
  if (quantized.palette.length < maxColors) {
    warnings.push(
      `Palette reduced to ${quantized.palette.length} colours (requested at most ${maxColors}) because fewer distinct colours were present.`,
    );
  }
  const minAreaPx = Math.max(1, options.minAreaPx ?? Math.round(image.width * image.height * 0.0004));
  const regions = traceRegions(quantized, {
    mmPerPixel: fitted.mmPerPixel,
    offsetMm: fitted.offsetMm,
    minAreaPx,
    simplifyTolerancePx: options.simplifyTolerancePx,
    ignorePaletteIndices: options.ignorePaletteIndices,
  });
  if (regions.length === 0) {
    warnings.push('Quantization produced no region above the minimum area threshold.');
  }
  const objects = tracedRegionsToObjects(regions, {
    assetId: options.assetId,
    startZOrder: options.startZOrder ?? 0,
    colorNames: options.colorNames,
  });
  return { objects, regions, quantized, ...fitted, warnings };
}
