import { bytesToBase64, detectDesignFile } from '@aemb/core';
import type { PickedDesignFile } from '../shared/contracts';
import { RasterQueue } from '../workers/RasterQueue';

export async function readArtwork(file: File): Promise<PickedDesignFile> {
  if (file.size > 90_000_000) throw new Error('文件超过 90 MB，请先缩小文件。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const detected = detectDesignFile(file.name, bytes);
  const fileName = file.name;
  if (detected.kind === 'svg') return { kind: 'svg', fileName, text: await file.text() };
  if (detected.kind === 'image') {
    if (file.size > 45_000_000) throw new Error('图片超过 45 MB，请先缩小图片。');
    const source = { fileName, mime: detected.mime, dataBase64: bytesToBase64(bytes) };
    return { kind: 'image', ...source, ...await new RasterQueue().run('inspect', source) };
  }
  if (detected.kind === 'embroidery') {
    return { kind: 'embroidery', fileName, format: detected.format, dataBase64: bytesToBase64(bytes) };
  }
  throw new Error('请选择图片、SVG、刺绣文件或 .aemb 项目。');
}

export async function badgeArtwork(svg: SVGSVGElement, name: string) {
  const clean = svg.cloneNode(true) as SVGSVGElement;
  clean.setAttribute('width', '640');
  clean.setAttribute('height', '640');
  // Fine screen-only stitches would create many small disconnected regions.
  clean.querySelector('circle[fill^="url"]')?.remove();
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clean));
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 640;
  canvas.getContext('2d')!.drawImage(img, 0, 0);
  return { kind: 'image' as const, fileName: name + '.png', mime: 'image/png',
    widthPx: 640, heightPx: 640, dataBase64: canvas.toDataURL().split(',')[1]! };
}
