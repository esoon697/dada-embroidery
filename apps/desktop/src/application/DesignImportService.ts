import {
  createAsset,
  createImageObject,
  importSvg,
  nearestPecThreadHex,
  nextZOrder,
  objectBounds,
  ringsArea, ringsPerimeter, suggestStitchType,
  rasterToObjects,
  tracePhoto,
  RegionLimitError,
  looksPhotographic,
  fitImageToCanvas,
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
  const fur = source.mode === 'fur';
  return {
    mode: source.mode === 'portrait' || source.mode === 'tone' || fur || source.mode === 'flat' || source.mode === 'legacy'
      ? source.mode : 'auto',
    ...(fur ? {
      furStyle: source.furStyle === 'short' || source.furStyle === 'curly' || source.furStyle === 'plush'
        ? source.furStyle : 'long',
      furDensity: Math.round(clampNumber(source.furDensity, 100, 75, 115)),
    } : source.angleDeg !== undefined ? { angleDeg: clampNumber(source.angleDeg, 0, 0, 179) }
      : source.followTexture === true ? { followTexture: true } : {}),
    ...(Array.isArray(source.strokes) && source.strokes.length ? {
      strokes: source.strokes.slice(-128).filter(s => s && ['protect','restore','erase','texture','guide','growth','eye','nose','whisker'].includes(s.tool) && Array.isArray(s.points))
        .map(s => ({ tool: s.tool, radius: clampNumber(s.radius, 0.02, 0.001, 0.3),
          points: s.points.slice(0, 1024).filter(p => p && Number.isFinite(p.x) && Number.isFinite(p.y))
            .map(p => ({x: clampNumber(p.x, 0, 0, 1), y: clampNumber(p.y, 0, 0, 1)})) })),
    } : {}),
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

// Size the working crop in millimetres before requesting a CPU pixel buffer.
// Retain the native asset and the original crop dimensions for future edits.
export function traceFrame(payload: TraceImagePayload, sourceWidth: number, sourceHeight: number) {
  const options = normalizeTraceOptions(payload.options);
  const {crop} = options;
  const x = Math.min(sourceWidth-1, Math.round(crop.x*sourceWidth));
  const y = Math.min(sourceHeight-1, Math.round(crop.y*sourceHeight));
  const width = Math.min(sourceWidth-x, Math.max(1,Math.round(crop.width*sourceWidth)));
  const height = Math.min(sourceHeight-y, Math.max(1,Math.round(crop.height*sourceHeight)));
  const {mmPerPixel} = fitImageToCanvas(width,height,payload.canvasWidthMm,payload.canvasHeightMm,options.marginMm);
  // Discrete levels avoid retraining a different palette for tiny size edits.
  const longest = Math.max(width,height);
  // The first automatic photo preset and a later explicit replay must
  // decode exactly the same working pixels, including at a size boundary.
  const detail=options.detail??80;
  const targetPx = longest * mmPerPixel * options.scalePercent/100 * (4 + (detail>=80 ? 100 : detail)*0.025);
  const requested = Math.ceil(targetPx/256)*256/longest;
  const factor = Math.min(1, Math.sqrt(1_500_000/(width*height)), 2400/Math.max(width,height),
    options.mode==='legacy' ? 1 : requested);
  return {x,y,width,height,sourceWidth,sourceHeight,
    workWidth:Math.max(1,Math.floor(width*factor)),workHeight:Math.max(1,Math.floor(height*factor))};
}

function sampleCrop(source:RgbaImage, frame:ReturnType<typeof traceFrame>):RgbaImage {
  const {workWidth:width,workHeight:height} = frame;
  if (width===source.width && height===source.height) return source;
  const data = new Uint8ClampedArray(width*height*4);
  for (let y=0;y<height;y++) {
    const row=(frame.y+Math.floor((y+0.5)*frame.height/height))*source.width;
    for (let x=0;x<width;x++) {
      const i=4*(row+frame.x+Math.floor((x+0.5)*frame.width/width));
      data.set(source.data.subarray(i,i+4),4*(y*width+x));
    }
  }
  return {width,height,data};
}

export const PHOTO_DETAIL_PRESET = {mode:'tone',maxColors:16,detail:95,ignoreSpecksMm:0.5,thinLinesToStitches:true} as const;

// Allow automatic tonal layering only on sufficiently large, richly shaded
// images. A screentone, sparse logo or pure noise should stay on its own path.
function richContinuousPhoto({width,height,data}:RgbaImage) {
  if (Math.min(width,height)<224) return false;
  const bins=new Set<number>();
  let total=0, soft=0, hard=0;
  const stride=Math.max(1,Math.floor(Math.sqrt(width*height/16000)));
  for (let y=1;y<height;y+=stride) for (let x=1;x<width;x+=stride) {
    const p=(y*width+x)*4;
    if (data[p+3]!<128 || data[p-1]!<128) continue;
    const r=data[p]!,g=data[p+1]!,b=data[p+2]!;
    bins.add((r>>3)*1024+(g>>3)*32+(b>>3));
    const diff=(i:number)=>data[i+3]!<128 ? 0 : Math.abs(r-data[i]!)+Math.abs(g-data[i+1]!)+Math.abs(b-data[i+2]!);
    const delta=Math.max(diff(p-4),diff(p-4*width));
    if (delta>=2 && delta<65) soft++;
    if (delta>=100) hard++;
    total++;
  }
  return bins.size>=135 && soft>total*0.25 && hard<total*0.18;
}

/** Pure raster-trace composition shared by Electron and browser hosts. */
export function traceRasterImage(input: {
  payload: TraceImagePayload;
  raster: RgbaImage;
  workingCrop?: boolean;
  widthPx: number;
  heightPx: number;
}): ImportImageResult {
  const started = performance.now();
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
  const frame = traceFrame(payload,widthPx,heightPx);
  const work = input.workingCrop ? raster : sampleCrop(raster,frame);
  if (work.width !== frame.workWidth || work.height !== frame.workHeight) throw new Error('工作图尺寸与裁剪设置不匹配。');
  const hasBrush=options.strokes?.some(s=>['protect','restore','erase'].includes(s.tool) ||
    (options.followTexture && (s.tool==='texture' || s.tool==='guide')));
  let mode = !options.mode || options.mode==='auto'
    ? (hasBrush || looksPhotographic(work) ? 'portrait' : 'flat') : options.mode;
  const croppedWidthPx=frame.width, croppedHeightPx=frame.height;
  const physicalSpan=fitImageToCanvas(work.width,work.height,payload.canvasWidthMm,payload.canvasHeightMm,
    options.marginMm).mmPerPixel*Math.max(work.width,work.height)*options.scalePercent/100;
  const photoPreset=payload.autoSetup===true && options.mode==='auto' && mode==='portrait' &&
    options.maxColors===8 && options.detail===80 && options.ignoreSpecksMm===1 && !options.thinLinesToStitches &&
    !hasBrush && options.angleDeg===undefined && physicalSpan>=85 && physicalSpan<=200 && richContinuousPhoto(work);
  if (photoPreset) {
    mode='tone';
    Object.assign(options,PHOTO_DETAIL_PRESET);
  }
  const report = (timings: Record<string,number>, merged=0) => ({
    ...(photoPreset ? {photoPreset:true}:{}),
    mode, merged, width:work.width, height:work.height,
    timings: {...timings, total:Math.round(performance.now()-started)},
  });
  const canvasWidthMm=Math.max(20, Number(payload.canvasWidthMm)||120);
  const canvasHeightMm=Math.max(20, Number(payload.canvasHeightMm)||120);
  if (mode==='portrait' || mode==='tone' || mode==='fur') {
    const input = {frame, source:work, options, assetId:asset.id, canvasWidthMm, canvasHeightMm};
    let photo;
    try {
      photo = tracePhoto({...input, mode});
    } catch (error) {
      // Only automatic selection can change technique. A manual selection
      // must either produce that technique or explain why it could not.
      if (!(error instanceof RegionLimitError) || options.mode !== 'auto' || mode !== 'portrait') throw error;
      mode = 'tone';
      photo = tracePhoto({...input, mode});
      photo.warnings.unshift('图像纹理复杂，自动改用连续色调（实验）。请核对细节和剪线次数。');
    }
    const {objects,warnings}=photo;
    if (photoPreset) warnings.unshift('识别到丰富明暗，首次试算使用 16 色连续色调。需要逐区编辑或减少剪线，可切换结构照片。');
    if (options.useBrotherColors) for (const o of objects) o.fillColor=nearestPecThreadHex(o.fillColor);
    return {objects,warnings,assetId:asset.id,widthPx,heightPx,asset,options,croppedWidthPx,croppedHeightPx,
      palette:[...new Set(objects.map(o=>o.fillColor))], analysis:{...report(photo.timings,photo.merged),
        ...('furAnalysis' in photo && photo.furAnalysis ? {fur:photo.furAnalysis} : {})}};
  }
  const ignoreSpecks = options.ignoreSpecksMm ?? 1;
  let filteredSpecks = 0;
  const traced = rasterToObjects(work, {
    maxComponents: 12000,
    sharedBoundaries:mode==='flat',
    minSpanMm: ignoreSpecks,
    onSmallSpan: () => { filteredSpecks++; },
    assetId: asset.id,
    canvasWidthMm: Math.max(20, Number(payload.canvasWidthMm) || 120),
    canvasHeightMm: Math.max(20, Number(payload.canvasHeightMm) || 120),
    maxColors: options.maxColors,
    colorNames: index => '区域 ' + (index + 1),
    marginMm: options.marginMm,
    scalePercent: options.scalePercent,
    ...(options.thinLinesToStitches ? { minAreaPx: 1 } : {}),
    simplifyTolerancePx: 0.15 + ((100 - (options.detail ?? 80)) / 100) * 2.1,
    quantize: {
      sampleBudget: 96000,
      stratified: mode === 'flat',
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
  if (mode==='flat') {
    objects.forEach((o,i)=>{
      const bounds=objectBounds(o);
      const widthMm=bounds.maxX-bounds.minX, heightMm=bounds.maxY-bounds.minY;
      const {stitchType}=suggestStitchType({widthMm,heightMm,areaMm2:ringsArea(o.rings),perimeterMm:ringsPerimeter(o.rings)});
      const technique=stitchType==='running'||stitchType==='satin'?stitchType:'tatami';
      o.sourceRef.rasterRecipe={mode,angleDeg:options.angleDeg ?? (technique==='satin'?(heightMm>widthMm?90:0):45),
        technique,version:2,topology:traced.regions[i]?.topology};
    });
  }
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
    croppedWidthPx, croppedHeightPx,
    analysis: report({}),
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
