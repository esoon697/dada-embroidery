import { buildEdgeBackgroundMask, rgbToHex, type Rgb, type RgbaImage } from './color.js';

export type RemoveBackgroundOptions = {
  /** RGB tolerance 0–120; defaults to 18. */
  tolerance?: number;
  alphaThreshold?: number;
  /** Optional explicit background colour; otherwise detected from the border. */
  background?: Rgb | null;
};

export type RemoveBackgroundStats = {
  detectedBackgroundHex?: string;
  tolerance: number;
  removedPixels: number;
  opaquePixels: number;
  totalPixels: number;
  transparentPixels: number;
  removedRatio: number;
  confidence: 'high' | 'medium' | 'low';
};

export type RemoveBackgroundResult = {
  image: RgbaImage;
  mask: Uint8Array;
  stats: RemoveBackgroundStats;
};

/**
 * Remove the border-connected background from an RGBA image and return a
 * transparent-background copy. Enclosed same-coloured regions stay foreground.
 */
export function removeConnectedBackground(
  image: RgbaImage,
  options: RemoveBackgroundOptions = {},
): RemoveBackgroundResult {
  const { width, height, data } = image;
  if (!(width > 0) || !(height > 0) || data.length < width * height * 4) {
    throw new Error('removeConnectedBackground: invalid image buffer');
  }
  const tolerance = Math.max(0, Math.min(120, Math.round(options.tolerance ?? 18)));
  const alphaThreshold = options.alphaThreshold ?? 8;
  const edge = buildEdgeBackgroundMask(image, {
    alphaThreshold,
    tolerance,
    ...(options.background !== undefined ? { background: options.background } : {}),
  });
  const out = new Uint8ClampedArray(data);
  for (let pixel = 0; pixel < edge.totalPixels; pixel += 1) {
    if (edge.mask[pixel] === 1) out[pixel * 4 + 3] = 0;
  }
  const totalOpaque = edge.totalPixels - edge.transparentPixels;
  const removedRatio = totalOpaque > 0 ? edge.removedPixels / totalOpaque : 0;
  const confidence: RemoveBackgroundStats['confidence'] = totalOpaque === 0 || !edge.background
    ? 'low'
    : removedRatio >= 0.05 && removedRatio <= 0.97
      ? 'high'
      : removedRatio > 0.97
        ? 'low'
        : 'medium';
  const stats: RemoveBackgroundStats = {
    tolerance,
    removedPixels: edge.removedPixels,
    opaquePixels: edge.opaquePixels,
    totalPixels: edge.totalPixels,
    transparentPixels: edge.transparentPixels,
    removedRatio,
    confidence,
  };
  if (edge.background) stats.detectedBackgroundHex = rgbToHex(edge.background);
  return { image: { width, height, data: out }, mask: edge.mask, stats };
}
