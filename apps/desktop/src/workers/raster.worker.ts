import { bytesToBase64, decodeBase64ToBytes, removeConnectedBackground } from '@aemb/core';
import { IMAGE_LIMITS, traceRasterImage, validateImageSource } from '../application/DesignImportService';
import type { RasterReply, RasterRequest } from './RasterQueue';

async function processImage(request: RasterRequest): Promise<RasterReply> {
  const source = request.kind === 'trace' ? request.payload.source : request.payload;
  validateImageSource(source);
  const bytes = decodeBase64ToBytes(source.dataBase64);
  const bitmap = await createImageBitmap(new Blob([bytes.buffer as ArrayBuffer], { type: source.mime }))
    .catch(() => { throw new Error('图片解码失败，请选择有效的 PNG/JPEG/WebP/BMP 图片。'); });
  const { width: widthPx, height: heightPx } = bitmap;
  try {
    if (widthPx > IMAGE_LIMITS.maxDimensionPx || heightPx > IMAGE_LIMITS.maxDimensionPx) {
      throw new Error(`图片尺寸 ${widthPx}×${heightPx} 超过 10000 像素上限，请先缩小图片。`);
    }
    if (request.kind === 'inspect') return { result: { widthPx, heightPx } };

    const canvas = new OffscreenCanvas(widthPx, heightPx);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法创建离屏画布，请缩小图片后重试。');
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const pixels = ctx.getImageData(0, 0, widthPx, heightPx);
    const raster = { width: widthPx, height: heightPx, data: pixels.data };
    if (request.kind === 'trace') {
      const result = traceRasterImage({ payload: request.payload, raster, widthPx, heightPx });
      // The caller already owns the original. Avoid sending it back over the worker boundary.
      delete result.asset.dataBase64;
      return { result };
    }

    const removed = removeConnectedBackground(raster, { tolerance: request.payload.tolerance });
    pixels.data.set(removed.image.data);
    ctx.putImageData(pixels, 0, 0);
    const png = await canvas.convertToBlob({ type: 'image/png' });
    return { result: {
      mime: 'image/png', dataBase64: bytesToBase64(new Uint8Array(await png.arrayBuffer())),
      widthPx, heightPx, stats: removed.stats,
    } };
  } finally {
    bitmap.close();
  }
}

self.onmessage = async (event: MessageEvent<RasterRequest>) => {
  try {
    self.postMessage(await processImage(event.data));
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : '图片处理失败，请重试。' });
  }
};
