import type { RgbaImage, QuantizeOptions, QuantizedImage } from './color.js';
import { quantizeImage } from './color.js';
import type { PathObject } from './design.js';
import type { Vec2 } from './units.js';
import { traceRegions, tracedRegionsToObjects } from './vision.js';
import type { TracedRegion } from './vision.js';

export type RasterCrop = {
  /** Normalised crop rectangle in the source image (0..1, top-left origin). */
  x: number;
  y: number;
  width: number;
  height: number;
};

export type RasterImportOptions = {
  /** Identifier the traced objects point back to (asset id). */
  assetId: string;
  /** Output canvas size used to fit the artwork. */
  canvasWidthMm: number;
  canvasHeightMm: number;
  /** Optional crop applied before quantisation and tracing. */
  crop?: RasterCrop;
  /** Kept-free margin around the traced artwork. */
  marginMm?: number;
  /** Scale the fitted artwork down to 10–100% of the available canvas, still centred. */
  scalePercent?: number;
  /** Maximum palette entries (2–32 sensible). */
  maxColors?: number;
  /** Components smaller than this many pixels are dropped. */
  minAreaPx?: number;
  maxComponents?: number;
  /** Skip components below this maximum side length before tracing them. */
  minSpanMm?: number;
  onSmallSpan?: () => void;
  /** Explicit millimetres-per-pixel override; otherwise the image is fitted to the canvas. */
  mmPerPixel?: number;
  /** Offset override used with an explicit mmPerPixel. */
  offsetMm?: Vec2;
  /** Polygon simplification tolerance in source pixels. */
  simplifyTolerancePx?: number;
  sharedBoundaries?: boolean;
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
export function cropRgbaImage(image: RgbaImage, crop: RasterCrop): RgbaImage {
  const clampUnit = (value: number, fallback: number): number =>
    Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
  const x = Math.round(clampUnit(crop.x, 0) * image.width);
  const y = Math.round(clampUnit(crop.y, 0) * image.height);
  const width = Math.max(1, Math.round(clampUnit(crop.width, 1) * image.width));
  const height = Math.max(1, Math.round(clampUnit(crop.height, 1) * image.height));
  const left = Math.min(image.width - 1, Math.max(0, x));
  const top = Math.min(image.height - 1, Math.max(0, y));
  const right = Math.min(image.width, Math.max(left + 1, left + width));
  const bottom = Math.min(image.height, Math.max(top + 1, top + height));
  const outWidth = right - left;
  const outHeight = bottom - top;
  const data = new Uint8ClampedArray(outWidth * outHeight * 4);
  for (let row = 0; row < outHeight; row += 1) {
    const sourceStart = ((top + row) * image.width + left) * 4;
    data.set(image.data.subarray(sourceStart, sourceStart + outWidth * 4), row * outWidth * 4);
  }
  return { width: outWidth, height: outHeight, data };
}

export function rasterToObjects(image: RgbaImage, options: RasterImportOptions): RasterImportResult {
  const warnings: string[] = [];
  const marginMm = options.marginMm ?? 5;
  const source = options.crop ? cropRgbaImage(image, options.crop) : image;
  let fitted =
    options.mmPerPixel !== undefined
      ? { mmPerPixel: options.mmPerPixel, offsetMm: options.offsetMm ?? { x: 0, y: 0 } }
      : fitImageToCanvas(source.width, source.height, options.canvasWidthMm, options.canvasHeightMm, marginMm);
  if (options.mmPerPixel === undefined && options.scalePercent !== undefined) {
    const factor = Math.min(1, Math.max(0.1, options.scalePercent / 100));
    const mmPerPixel = fitted.mmPerPixel * factor;
    fitted = {
      mmPerPixel,
      offsetMm: {
        x: (options.canvasWidthMm - source.width * mmPerPixel) / 2,
        y: (options.canvasHeightMm - source.height * mmPerPixel) / 2,
      },
    };
  }
  const maxColors = Math.max(2, Math.min(32, options.maxColors ?? 12));
  const quantized = quantizeImage(source, { ...(options.quantize ?? {}), maxColors });
  if (quantized.palette.length === 0) {
    warnings.push('No opaque pixels were found; the raster produced no regions.');
    return { objects: [], regions: [], quantized, ...fitted, warnings };
  }
  if (options.crop) {
    warnings.push('Crop applied before tracing; the original image remains stored as a reference asset.');
  }
  if (quantized.palette.length < maxColors) {
    warnings.push(
      `Palette reduced to ${quantized.palette.length} colours (requested at most ${maxColors}) because fewer distinct colours were present.`,
    );
  }
  const minAreaPx = Math.max(1, options.minAreaPx ?? Math.round(source.width * source.height * 0.0004));
  const regions = traceRegions(quantized, {
    mmPerPixel: fitted.mmPerPixel,
    offsetMm: fitted.offsetMm,
    minAreaPx,
    maxComponents: options.maxComponents,
    minSpanMm: options.minSpanMm,
    onSmallSpan: options.onSmallSpan,
    simplifyTolerancePx: options.simplifyTolerancePx,
    sharedBoundaries: options.sharedBoundaries,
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
