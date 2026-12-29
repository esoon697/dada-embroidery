import { objectBounds } from './design.js';
import { rectHeight, rectWidth, unionRect } from './geometry.js';
import type { ProjectSnapshot } from './project.js';
import type { Rect } from './units.js';

export type ProjectSourceLabel = 'ai' | 'import' | 'blank';

export type ProjectCardSummary = {
  widthMm: number;
  heightMm: number;
  objectCount: number;
  sourceLabel: ProjectSourceLabel;
  hasPlan: boolean;
  thumbnailDataUrl?: string;
};

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function pathData(rings: readonly { x: number; y: number }[][], open: boolean): string {
  return rings
    .filter(ring => ring.length >= (open ? 2 : 3))
    .map((ring) =>
      ring
        .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)} ${point.y.toFixed(2)}`)
        .join(' ') + (open ? '' : ' Z'),
    )
    .join(' ');
}

function latestAiOutputDataUrl(project: ProjectSnapshot): string | undefined {
  const candidates = [...(project.aiWorkspace?.candidates ?? [])].reverse();
  for (const candidate of candidates) {
    const assetId = candidate.outputAssetIds[0];
    const asset = assetId ? project.design.assets[assetId] : undefined;
    if (asset?.dataBase64 && /^image\/(png|jpe?g|webp|gif)$/i.test(asset.mime)) {
      return `data:${asset.mime};base64,${asset.dataBase64}`;
    }
  }
  return undefined;
}

/**
 * Frame the visible design, falling back to an AI output when available.
 * Leave the placeholder to the gallery when there is nothing to show.
 */
export function buildProjectThumbnailSvg(project: ProjectSnapshot, maxSize = 320): string {
  const objects = project.design.objects
    .filter((object) => object.visible)
    .slice()
    .sort((a, b) => a.zOrder - b.zOrder);
  const parts: string[] = [];
  let bounds: Rect | null = null;
  for (const object of objects) {
    if (object.type === 'path') {
      const d = pathData(object.rings, !!object.openContours);
      if (!d) continue;
      const paint = object.openContours
        ? `fill="none" stroke="${escapeAttr(object.fillColor)}" stroke-width="0.4"`
        : `fill="${escapeAttr(object.fillColor)}" fill-rule="evenodd"`;
      parts.push(`<path d="${d}" ${paint}/>`);
      bounds = unionRect(bounds, objectBounds(object));
    } else if (object.opacity > 0) {
      const asset = project.design.assets[object.assetId];
      if (asset?.dataBase64 && /^image\/(png|jpe?g|webp|gif)$/i.test(asset.mime)) {
        parts.push(
          `<image x="${object.x.toFixed(2)}" y="${object.y.toFixed(2)}" width="${object.widthMm.toFixed(2)}" height="${object.heightMm.toFixed(2)}" opacity="${object.opacity.toFixed(2)}" href="data:${asset.mime};base64,${asset.dataBase64}"/>`,
        );
        bounds = unionRect(bounds, objectBounds(object));
      }
    }
  }
  if (!bounds) {
    const fallback = latestAiOutputDataUrl(project);
    if (!fallback) return '';
    bounds = { minX: 0, minY: 0, maxX: maxSize, maxY: maxSize };
    parts.push(`<image width="${maxSize}" height="${maxSize}" preserveAspectRatio="xMidYMid meet" href="${escapeAttr(fallback)}"/>`);
  }
  const width = rectWidth(bounds);
  const height = rectHeight(bounds);
  const pad = Math.max(0.25, Math.max(width, height) * 0.08);
  const viewBox = [bounds.minX - pad, bounds.minY - pad, width + pad * 2, height + pad * 2].join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${maxSize}" height="${maxSize}" viewBox="${viewBox}">${parts.join('')}</svg>`;
}

export function summarizeProject(project: ProjectSnapshot): ProjectCardSummary {
  const sources = project.design.artworkCatalog?.sources ?? [];
  const hasAi = (project.aiWorkspace?.sessions?.length ?? 0) > 0 || sources.some((source) => source.kind === 'ai');
  const hasImport = sources.some((source) => source.kind === 'image' || source.kind === 'svg' || source.kind === 'embroidery' || source.kind === 'reference');
  const summary: ProjectCardSummary = {
    widthMm: project.design.canvas.widthMm,
    heightMm: project.design.canvas.heightMm,
    objectCount: project.design.objects.length,
    sourceLabel: hasAi ? 'ai' : hasImport ? 'import' : 'blank',
    hasPlan: Boolean(project.runtime?.plan),
  };
  try {
    const svg = buildProjectThumbnailSvg(project, 320);
    if (!svg || svg.length > 140_000) return summary;
    const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    if (dataUrl.length <= 140_000) summary.thumbnailDataUrl = dataUrl;
  } catch {
    // Thumbnail generation is best-effort and never blocks project save/open.
  }
  return summary;
}
