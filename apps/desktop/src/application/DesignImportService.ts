import {
  createAsset,
  createImageObject,
  importSvg,
  nearestPecThreadHex,
  nextZOrder,
  objectBounds,
  rasterToObjects,
  rgbToHex,
  type AiDesignProvider,
  type AiDesignRequest,
  type Asset,
  type DesignDocument,
  type EmbroideryDocument,
  type PathObject,
  type ProjectSnapshot,
  type RgbaImage,
} from '@aemb/core';
import type {
  AiGenerateResult,
  ImportImageResult,
  ImportSvgPayload,
  ImportSvgResult,
  ImageCrop,
  ImageTraceOptions,
  ImageSourcePayload,
  TraceImagePayload,
} from '../shared/contracts';
import { embroideryForObjects } from '../lib/starter';
import { clearRawMachinePlanForVectorDesign } from './RawMachineService';

export const IMAGE_LIMITS = {
  maxBase64Length: 60_000_000,
  maxDimensionPx: 10_000,
  maxBytes: 45_000_000,
} as const;

export function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function validateImageSource(source: Pick<ImageSourcePayload, 'mime' | 'dataBase64'>): void {
  if (!source || typeof source !== 'object') throw new Error('图片来源缺失，请重新选择图片。');
  if (typeof source.dataBase64 !== 'string' || source.dataBase64.length === 0) {
    throw new Error('图片数据为空，请重新选择图片。');
  }
  if (source.dataBase64.length > IMAGE_LIMITS.maxBase64Length) {
    throw new Error('图片文件过大（上限约 45 MB），请先缩小图片。');
  }
  if (!/^image\/(png|jpe?g|webp|bmp)$/i.test(source.mime ?? '')) {
    throw new Error(`不支持的图片类型：${source.mime || 'unknown'}（支持 PNG/JPEG/WebP/BMP）。`);
  }
}

export function normalizeTraceOptions(raw: Partial<ImageTraceOptions> | undefined): ImageTraceOptions {
  const source = raw ?? {};
  const crop = (source.crop ?? { x: 0, y: 0, width: 1, height: 1 }) as Partial<ImageCrop>;
  return {
    maxColors: Math.round(clampNumber(source.maxColors, 8, 2, 16)),
    removeBackground: source.removeBackground !== false,
    backgroundTolerance: clampNumber(source.backgroundTolerance, 18, 0, 120),
    marginMm: clampNumber(source.marginMm, 5, 0, 30),
    scalePercent: clampNumber(source.scalePercent, 100, 10, 100),
    detail: clampNumber(source.detail, 80, 0, 100),
    ignoreSpecksMm: clampNumber(source.ignoreSpecksMm, 1, 0, 20),
    useBrotherColors: source.useBrotherColors === true,
    thinLinesToStitches: source.thinLinesToStitches === true,
    crop: {
      x: clampNumber(crop.x, 0, 0, 1),
      y: clampNumber(crop.y, 0, 0, 1),
      width: clampNumber(crop.width, 1, 0.02, 1),
      height: clampNumber(crop.height, 1, 0.02, 1),
    },
  };
}

export function importSvgDesign(payload: ImportSvgPayload): ImportSvgResult {
  if (typeof payload?.text !== 'string') throw new Error('SVG payload is missing.');
  const imported = importSvg(payload.text, {
    canvasWidthMm: Math.max(20, Number(payload.canvasWidthMm) || 120),
    canvasHeightMm: Math.max(20, Number(payload.canvasHeightMm) || 120),
    fileName: payload.fileName,
  });
  return { objects: imported.objects, warnings: imported.warnings };
}

/** Pure raster-trace composition shared by Electron and browser hosts. */
export function traceRasterImage(input: {
  payload: TraceImagePayload;
  raster: RgbaImage;
  widthPx: number;
  heightPx: number;
}): ImportImageResult {
  const { payload, raster, widthPx, heightPx } = input;
  const source = payload?.source;
  validateImageSource(source);
  if ((source.widthPx && source.widthPx !== widthPx) || (source.heightPx && source.heightPx !== heightPx)) {
    throw new Error('图片源尺寸与解码结果不一致，请重新选择图片。');
  }
  if (widthPx > IMAGE_LIMITS.maxDimensionPx || heightPx > IMAGE_LIMITS.maxDimensionPx) {
    throw new Error(`图片尺寸 ${widthPx}×${heightPx} 超过 10000 像素上限，请先缩小图片。`);
  }
  const options = normalizeTraceOptions(payload.options);
  const asset = createAsset({
    kind: 'import-image',
    mime: source.mime,
    dataBase64: source.dataBase64,
    widthPx,
    heightPx,
    fileName: source.fileName,
  });
  const ignoreSpecks = options.ignoreSpecksMm ?? 1;
  let filteredSpecks = 0;
  const traced = rasterToObjects(raster, {
    minSpanMm: ignoreSpecks,
    onSmallSpan: () => { filteredSpecks++; },
    assetId: asset.id,
    canvasWidthMm: Math.max(20, Number(payload.canvasWidthMm) || 120),
    canvasHeightMm: Math.max(20, Number(payload.canvasHeightMm) || 120),
    maxColors: options.maxColors,
    colorNames: index => '区域 ' + (index + 1),
    marginMm: options.marginMm,
    scalePercent: options.scalePercent,
    crop: options.crop,
    ...(options.thinLinesToStitches ? { minAreaPx: 1 } : {}),
    simplifyTolerancePx: 0.15 + ((100 - (options.detail ?? 80)) / 100) * 2.1,
    quantize: {
      removeBackground: options.removeBackground,
      backgroundTolerance: options.backgroundTolerance,
    },
  });
  const warnings = traced.warnings.flatMap(message => {
    if (message.startsWith('Crop applied') || message.startsWith('Palette reduced')) return [];
    if (message.startsWith('No opaque pixels')) return ['去除背景后没有剩余色块。'];
    if (message.startsWith('Quantization produced')) return filteredSpecks ? [] : ['所有分区都小于最小面积。'];
    return [message];
  });
  let objects = traced.objects;
  if (ignoreSpecks > 0) {
    // Simplification can shrink a bounding box below the cutoff.
    const kept = objects.filter((object) => {
      const bounds = objectBounds(object);
      return Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) >= ignoreSpecks;
    });
    filteredSpecks += objects.length - kept.length;
    if (filteredSpecks > 0) {
      warnings.push(`已过滤 ${filteredSpecks} 个小于 ${ignoreSpecks} mm 的杂点。`);
    }
    objects = kept;
  }
  if (options.useBrotherColors) {
    objects = objects.map((object) => ({ ...object, fillColor: nearestPecThreadHex(object.fillColor) }));
  }
  return {
    objects,
    warnings,
    assetId: asset.id,
    widthPx,
    heightPx,
    asset,
    palette: traced.quantized.palette.map((color) => rgbToHex(color)),
    croppedWidthPx: traced.quantized.width,
    croppedHeightPx: traced.quantized.height,
    options,
  };
}

export type DesignImportStrategy = 'replace' | 'append';

export type ApplyDesignInputOptions = {
  strategy?: DesignImportStrategy;
  asset?: Asset;
  /** When true, a hidden reference image layer is attached using the imported asset. */
  referenceImage?: boolean;
};

export type AppliedDesignInput = {
  project: ProjectSnapshot;
  placedIds: string[];
  strategy: DesignImportStrategy;
};

/**
 * Apply imported objects into the project (replace or append). Both "replace"
 * and "append" go through the same command so the UI, title bar and services
 * always agree on resulting z-order, sequence and asset references.
 */
export function applyDesignObjects(
  project: ProjectSnapshot,
  objects: readonly PathObject[],
  options: ApplyDesignInputOptions = {},
): AppliedDesignInput {
  const strategy = options.strategy ?? 'replace';
  const draft: ProjectSnapshot = {
    ...project,
    manifest: { ...project.manifest },
    design: {
      ...project.design,
      revision: (project.design.revision ?? 0) + 1,
      canvas: { ...project.design.canvas },
      metadata: { ...project.design.metadata },
      objects: strategy === 'replace' ? [] : structuredClone(project.design.objects),
      assets: { ...project.design.assets },
    },
    embroidery: strategy === 'replace'
      ? { ...project.embroidery, objects: [] }
      : structuredClone(project.embroidery),
    stitches: strategy === 'replace' ? [] : project.stitches,
    colorBlocks: strategy === 'replace' ? [] : project.colorBlocks,
    reports: strategy === 'replace' ? [] : project.reports,
    runtime: strategy === 'replace'
      ? {
          schemaVersion: 2,
          run: null,
          quality: null,
          validation: [],
          warnings: [],
          plan: null,
          // Audit export history and project setting selections survive design replacement.
          exports: project.runtime?.exports ?? [],
          ...(project.runtime?.selectedHoopId !== undefined ? { selectedHoopId: project.runtime.selectedHoopId } : {}),
          ...(project.runtime?.machineName !== undefined ? { machineName: project.runtime.machineName } : {}),
        }
      : project.runtime
        ? { ...project.runtime }
        : undefined,
  };
  if (strategy === 'replace') {
    // Replacing the design invalidates both the base plan and any manual stitch layer.
    delete draft.stitchEditing;
  }
  if (options.asset) {
    const existing = draft.design.assets[options.asset.id];
    draft.design.assets[options.asset.id] = existing ?? options.asset;
  }
  const placed: PathObject[] = [];
  let zOrder = nextZOrder(draft.design);
  for (const object of objects) {
    const copy: PathObject = {
      ...structuredClone(object),
      zOrder,
      visible: true,
      locked: false,
    };
    draft.design.objects.push(copy);
    placed.push(copy);
    zOrder += 1;
  }
  const nextSequence = draft.embroidery.objects.reduce((max, item) => Math.max(max, item.sequence + 1), 0);
  const palette = draft.embroidery.threadPalette;
  const created = embroideryForObjects(placed, draft.embroidery.objects, palette, nextSequence);
  draft.embroidery.objects.push(...created);
  if (options.referenceImage && options.asset) {
    const reference = createImageObject({
      name: `参考图 ${options.asset.fileName ?? ''}`.trim(),
      assetId: options.asset.id,
      x: 0,
      y: 0,
      widthMm: draft.design.canvas.widthMm,
      heightMm: draft.design.canvas.heightMm,
      sourceRef: {
        kind: 'raster-trace',
        assetId: options.asset.id,
        paletteIndex: 0,
        clusterColor: '#ffffff',
      },
      zOrder: nextZOrder(draft.design),
      opacity: 0.35,
    });
    reference.visible = false;
    reference.locked = true;
    draft.design.objects.push(reference);
  }
  draft.design.metadata.modifiedAt = new Date().toISOString();
  clearRawMachinePlanForVectorDesign(draft);
  return { project: draft, placedIds: placed.map((object) => object.id), strategy };
}

/** Used by tests to confirm snapshots are not mutated by import operations. */
export function designObjectSummary(design: DesignDocument, embroidery: EmbroideryDocument): string {
  return `${design.objects.length}/${embroidery.objects.length}`;
}

function abortError(message: string): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

/**
 * Generate AI candidates and convert each SVG into editable objects. Shared by
 * Electron's HTTP/offline provider and the browser preview synthetic provider.
 */
export async function generateAiCandidates(input: {
  provider: AiDesignProvider;
  request: AiDesignRequest;
  count: number;
  signal?: AbortSignal;
  yieldBetween?: boolean;
}): Promise<AiGenerateResult[]> {
  const { provider, request, signal } = input;
  if (!request || typeof request.prompt !== 'string' || !request.prompt.trim()) {
    throw new Error('请先描述想要的设计。');
  }
  const count = Math.round(clampNumber(input.count, 3, 1, 4));
  const candidates: AiGenerateResult[] = [];
  for (let variation = 0; variation < count; variation += 1) {
    if (signal?.aborted) throw abortError('AI generation cancelled');
    if (input.yieldBetween) await new Promise((resolve) => setTimeout(resolve, 0));
    if (signal?.aborted) throw abortError('AI generation cancelled');
    const result = await provider.generate({ ...request, variation }, signal);
    if (signal?.aborted) throw abortError('AI generation cancelled');
    const imported = importSvg(result.svg, {
      canvasWidthMm: Math.max(20, Number(request.canvas?.widthMm) || 120),
      canvasHeightMm: Math.max(20, Number(request.canvas?.heightMm) || 120),
      fallbackColors: result.palette.length > 0 ? result.palette : undefined,
    });
    candidates.push({ result, objects: imported.objects, warnings: imported.warnings, variation });
  }
  return candidates;
}
