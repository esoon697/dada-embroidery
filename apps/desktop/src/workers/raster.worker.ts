import { bytesToBase64, decodeBase64ToBytes, removeConnectedBackground } from '@aemb/core';
import { IMAGE_LIMITS, traceFrame, traceRasterImage, validateImageSource } from '../application/DesignImportService';
import { imageHeader } from './imageHeader';
import type { RasterReply, RasterRequest } from './RasterQueue';

async function processImage(request: RasterRequest): Promise<RasterReply> {
  const source = request.kind === 'trace' ? request.payload.source : request.payload;
  validateImageSource(source);
  const started = performance.now();
  const bytes = decodeBase64ToBytes(source.dataBase64);
  const header = imageHeader(bytes);
  if (header && Math.max(header.width,header.height)>IMAGE_LIMITS.maxDimensionPx) {
    throw new Error('图片尺寸超过 10000 像素上限，请先缩小图片。');
  }
  if (header && header.width*header.height>64_000_000) {
    throw new Error('解码需要超过 256 MB 像素内存，请先裁剪或缩小到 6400 万像素以内。');
  }
  const bitmap = await createImageBitmap(new Blob([bytes.buffer as ArrayBuffer], { type: source.mime }))
    .catch(() => { throw new Error('图片解码失败，请选择有效的 PNG/JPEG/WebP/BMP 图片。'); });
  const { width: widthPx, height: heightPx } = bitmap;
  try {
    if (widthPx > IMAGE_LIMITS.maxDimensionPx || heightPx > IMAGE_LIMITS.maxDimensionPx) {
      throw new Error(`图片尺寸 ${widthPx}×${heightPx} 超过 10000 像素上限，请先缩小图片。`);
    }
    if (widthPx*heightPx>64_000_000) throw new Error('请先裁剪或缩小到 6400 万像素以内。');
    if (request.kind === 'inspect') return { result: { widthPx, heightPx } };

    if (request.kind === 'cutout' && widthPx * heightPx > 24_000_000) {
      throw new Error('原尺寸去背景需要过多内存，请先缩小到 2400 万像素以内，或使用照片制版的蒙版。');
    }
    const frame = request.kind === 'trace' ? traceFrame(request.payload, widthPx, heightPx) : undefined;
    const canvas = new OffscreenCanvas(frame?.workWidth ?? widthPx, frame?.workHeight ?? heightPx);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法创建离屏画布，请缩小图片后重试。');
    if (frame) {
      ctx.imageSmoothingQuality='high';
      ctx.drawImage(bitmap, frame.x, frame.y, frame.width, frame.height, 0, 0, canvas.width, canvas.height);
    } else ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const raster = { width: canvas.width, height: canvas.height, data: pixels.data };
    if (request.kind === 'trace') {
      const decode = Math.round(performance.now()-started);
      const result = traceRasterImage({ payload: request.payload, raster, widthPx, heightPx, workingCrop:true });
      if (result.analysis) result.analysis.timings.decode = decode;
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
