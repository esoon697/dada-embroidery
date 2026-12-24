import type { PathObject } from './design.js';
import type { ProjectSnapshot } from './project.js';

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

function pathData(rings: readonly { x: number; y: number }[][]): string {
  return rings
    .map((ring) =>
      ring
        .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)} ${point.y.toFixed(2)}`)
        .join(' ') + ' Z',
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
 * Build a compact SVG thumbnail from the current design objects. Pure and
 * deterministic; falls back to the latest AI output or a blank canvas.
 */
export function buildProjectThumbnailSvg(project: ProjectSnapshot, maxSize = 320): string {
  const widthMm = Math.max(1, project.design.canvas.widthMm);
  const heightMm = Math.max(1, project.design.canvas.heightMm);
  const scale = maxSize / Math.max(widthMm, heightMm);
  const width = Math.max(1, Math.round(widthMm * scale));
  const height = Math.max(1, Math.round(heightMm * scale));
  const objects = project.design.objects
    .filter((object) => object.visible)
    .slice()
    .sort((a, b) => a.zOrder - b.zOrder);
  const parts: string[] = [];
  let hasVisual = false;
  for (const object of objects) {
    if (object.type === 'path') {
      const path = object as PathObject;
      const d = pathData(path.rings);
      if (!d) continue;
      const paint = path.openContours
        ? `fill="none" stroke="${escapeAttr(path.fillColor)}" stroke-width="0.4"`
        : `fill="${escapeAttr(path.fillColor)}" fill-rule="evenodd"`;
      parts.push(`<path d="${d}" ${paint}/>`);
      hasVisual = true;
    } else if (object.type === 'image') {
      const asset = project.design.assets[object.assetId];
      if (asset?.dataBase64 && /^image\/(png|jpe?g|webp|gif)$/i.test(asset.mime)) {
        parts.push(
          `<image x="${object.x.toFixed(2)}" y="${object.y.toFixed(2)}" width="${object.widthMm.toFixed(2)}" height="${object.heightMm.toFixed(2)}" opacity="${object.opacity.toFixed(2)}" href="data:${asset.mime};base64,${asset.dataBase64}"/>`,
        );
        hasVisual = true;
      }
    }
  }
  if (!hasVisual) {
    const fallback = latestAiOutputDataUrl(project);
    if (fallback) {
      parts.push(`<image x="0" y="0" width="${widthMm}" height="${heightMm}" preserveAspectRatio="xMidYMid meet" href="${escapeAttr(fallback)}"/>`);
      hasVisual = true;
    }
  }
  if (!hasVisual) {
    parts.push(
      `<rect x="0" y="0" width="${widthMm}" height="${heightMm}" fill="#141a22"/>`,
      `<rect x="${(widthMm * 0.12).toFixed(2)}" y="${(heightMm * 0.12).toFixed(2)}" width="${(widthMm * 0.76).toFixed(2)}" height="${(heightMm * 0.76).toFixed(2)}" fill="none" stroke="#3b4654" stroke-width="${Math.max(0.4, widthMm * 0.008).toFixed(2)}" stroke-dasharray="${(widthMm * 0.04).toFixed(2)} ${(widthMm * 0.03).toFixed(2)}"/>`,
    );
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${widthMm} ${heightMm}"><rect width="${widthMm}" height="${heightMm}" fill="#0f1319"/>${parts.join('')}</svg>`;
  return svg;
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
    const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    if (dataUrl.length <= 140_000) summary.thumbnailDataUrl = dataUrl;
  } catch {
    // Thumbnail generation is best-effort and never blocks project save/open.
  }
  return summary;
}
