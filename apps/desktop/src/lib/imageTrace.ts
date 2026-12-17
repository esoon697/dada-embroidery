import type { ImageSourcePayload, ImageTraceOptions } from '../shared/contracts';

/**
 * Stable preview cache key/dirty marker (LC-12). Any change to source, crop,
 * trace options or canvas dimensions produces a new key, so an older preview
 * can never be applied after parameters change.
 */
export function imageTracePreviewKey(input: {
  source: ImageSourcePayload | null;
  options: ImageTraceOptions;
  canvasWidthMm: number;
  canvasHeightMm: number;
}): string | null {
  const { source, options, canvasWidthMm, canvasHeightMm } = input;
  if (!source) return null;
  return [
    source.fileName,
    source.mime,
    source.dataBase64.length,
    `${source.widthPx}x${source.heightPx}`,
    `${canvasWidthMm}x${canvasHeightMm}`,
    JSON.stringify(options),
  ].join('|');
}

export function isPreviewFresh(previewKey: string | null, currentKey: string | null, busy: boolean): boolean {
  return Boolean(previewKey && currentKey && previewKey === currentKey && !busy);
}
