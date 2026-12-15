/**
 * Browser preview host.
 *
 * The desktop product runs inside Electron and talks to the main process through
 * `window.aemb`. This module provides the same contract for `vite dev` / `vite preview`
 * in a plain browser so the UI can be exercised without a packaged Electron shell.
 *
 * It is only installed when `window.aemb` is missing and is never part of the
 * production Electron path. Engine, raster tracing, AI synthesis, quality checks and
 * DST encoding are the real deterministic core implementations — not fixtures.
 * Persistence is limited to browser local storage (with explicit quota errors).
 */
import type {
  AembApi,
  AiCandidatesPayload,
  AiGenerateResult,
  AppInfo,
  DigitizeResponse,
  ExportResultDto,
  ImageSourcePayload,
  ImportImageResult,
  ImportSvgPayload,
  ImportSvgResult,
  MenuAction,
  OpenProjectResult,
  RecentEntry,
  RecoveryEntry,
  SaveProjectResult,
  SaveReportResult,
  SimplifyMetrics,
  SimplifyPreviewPayload,
  SimplifyPreviewResult,
  TraceImagePayload,
} from '../shared/contracts';
import {
  BuiltinDigitizerAdapter,
  applySimplify,
  createAsset,
  createEmptyProject,
  createSyntheticDesignProvider,
  digitize,
  formatDstVerificationLines,
  importSvg,
  newId,
  PROJECT_SCHEMA_VERSION,
  rasterToObjects,
  refreshManifest,
  rgbToHex,
  runQualityChecks,
  verifyDstRoundTrip,
  type AiDesignRequest,
  type ColorBlock,
  type DesignDocument,
  type DigitizeRequest,
  type EmbroideryDocument,
  type ProjectSnapshot,
  type RgbaImage,
  type Stitch,
} from '@aemb/core';

const STORAGE_KEY = 'aemb.preview.projects.v1';
const RECOVERY_KEY = 'aemb.preview.recovery.v1';
const engine = new BuiltinDigitizerAdapter();
const progressListeners = new Set<(value: number) => void>();
let activeController: AbortController | null = null;
let activeAiController: AbortController | null = null;

type StoredProject = {
  filePath: string;
  name: string;
  modifiedAt: string;
  snapshot: ProjectSnapshot;
};

function emitProgress(value: number): void {
  for (const listener of progressListeners) listener(value);
}

function readStore(): Record<string, StoredProject> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, StoredProject>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeStore(store: Record<string, StoredProject>): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch (error) {
    throw new Error(`浏览器本地存储写入失败（可能是配额不足）：${(error as Error).message}`);
  }
}

function recentEntries(): RecentEntry[] {
  return Object.values(readStore())
    .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
    .map(({ filePath, name, modifiedAt }) => ({ filePath, name, modifiedAt }));
}

function fileFromPicker(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.addEventListener('change', () => {
      resolve(input.files && input.files.length > 0 ? input.files[0] : null);
      input.remove();
    });
    input.addEventListener('cancel', () => {
      resolve(null);
      input.remove();
    });
    document.body.appendChild(input);
    input.click();
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('无法读取图片文件'));
    reader.readAsDataURL(file);
  });
}

async function dataUrlToRgba(dataUrl: string): Promise<{ raster: RgbaImage; widthPx: number; heightPx: number }> {
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('图片解码失败'));
    image.src = dataUrl;
  });
  const widthPx = image.naturalWidth;
  const heightPx = image.naturalHeight;
  if (!(widthPx > 0) || !(heightPx > 0)) throw new Error('图片尺寸无效。');
  if (widthPx > 10_000 || heightPx > 10_000) {
    throw new Error(`图片尺寸 ${widthPx}×${heightPx} 超过 10000 像素上限，请先缩小图片。`);
  }
  const canvas = document.createElement('canvas');
  canvas.width = widthPx;
  canvas.height = heightPx;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持 2D 画布');
  ctx.drawImage(image, 0, 0);
  const data = ctx.getImageData(0, 0, widthPx, heightPx).data;
  return { raster: { width: widthPx, height: heightPx, data }, widthPx, heightPx };
}

function validateSource(source: ImageSourcePayload): void {
  if (!source || typeof source !== 'object') throw new Error('图片来源缺失，请重新选择图片。');
  if (typeof source.dataBase64 !== 'string' || source.dataBase64.length === 0) {
    throw new Error('图片数据为空，请重新选择图片。');
  }
  if (source.dataBase64.length > 60_000_000) throw new Error('图片文件过大（上限约 45 MB），请先缩小图片。');
  if (!/^image\/(png|jpe?g|webp)$/i.test(source.mime ?? '')) {
    throw new Error(`不支持的图片类型：${source.mime || 'unknown'}（支持 PNG/JPEG/WebP）。`);
  }
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function download(name: string, mime: string, bytes: BlobPart): void {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function assertName(value: unknown, fallback: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length > 0 ? text.slice(0, 120) : fallback;
}

function abortError(message: string): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

const provider = createSyntheticDesignProvider();

const api: AembApi = {
  app: {
    info: async (): Promise<AppInfo> => ({
      version: '0.1.0 · 浏览器预览',
      electron: 'n/a',
      chrome: navigator.userAgent,
      node: 'n/a',
      platform: 'browser',
      aiConfigured: false,
      aiModel: null,
      engine: engine.getCapabilities(),
    }),
    closeWindow: async () => {
      window.close();
    },
  },
  recovery: {
    load: async (): Promise<RecoveryEntry | null> => {
      try {
        const raw = window.localStorage.getItem(RECOVERY_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as RecoveryEntry;
        const schema = parsed?.project?.manifest?.schemaVersion;
        const compatible =
          parsed?.project?.manifest?.format === 'aemb-project' &&
          typeof schema === 'number' &&
          Number.isInteger(schema) &&
          schema >= 1 &&
          schema <= PROJECT_SCHEMA_VERSION;
        return compatible ? parsed : null;
      } catch {
        return null;
      }
    },
    save: async (entry: RecoveryEntry): Promise<void> => {
      if (!entry?.project || entry.project.manifest?.format !== 'aemb-project') {
        throw new Error('Recovery payload is not a project snapshot.');
      }
      window.localStorage.setItem(RECOVERY_KEY, JSON.stringify(entry));
    },
    clear: async (): Promise<void> => {
      window.localStorage.removeItem(RECOVERY_KEY);
    },
  },
  project: {
    create: async (options) =>
      createEmptyProject({
        id: newId('prj'),
        name: assertName(options?.name, '未命名设计'),
        appVersion: '0.1.0',
        widthMm: Math.max(20, Math.min(600, Number(options?.widthMm) || 120)),
        heightMm: Math.max(20, Math.min(600, Number(options?.heightMm) || 120)),
      }),
    open: async (): Promise<OpenProjectResult | null> => {
      const latest = recentEntries()[0];
      return latest ? api.project.openPath(latest.filePath) : null;
    },
    openPath: async (filePath): Promise<OpenProjectResult> => {
      const stored = readStore()[filePath];
      if (!stored) throw new Error('浏览器预览中找不到该项目的本地缓存。');
      return { project: stored.snapshot, filePath, warnings: [] };
    },
    save: async (project, saveAs, filePath): Promise<SaveProjectResult> => {
      const store = readStore();
      const target =
        !saveAs && filePath ? filePath : `preview://${project.design.metadata.name}-${Date.now()}`;
      store[target] = {
        filePath: target,
        name: project.design.metadata.name,
        modifiedAt: new Date().toISOString(),
        snapshot: JSON.parse(JSON.stringify(refreshManifest(project))) as ProjectSnapshot,
      };
      writeStore(store);
      return { saved: true, filePath: target, warnings: [] };
    },
    recent: async () => recentEntries(),
    removeRecent: async (filePath) => {
      const store = readStore();
      delete store[filePath];
      writeStore(store);
      return recentEntries();
    },
  },
  design: {
    pickSvg: async (): Promise<ImportSvgPayload | null> => {
      const file = await fileFromPicker('.svg,image/svg+xml');
      if (!file) return null;
      return {
        canvasWidthMm: 120,
        canvasHeightMm: 120,
        fileName: file.name,
        text: await file.text(),
      };
    },
    importSvg: async (payload): Promise<ImportSvgResult> => {
      const result = importSvg(payload.text, {
        canvasWidthMm: payload.canvasWidthMm,
        canvasHeightMm: payload.canvasHeightMm,
      });
      return { objects: result.objects, warnings: result.warnings };
    },
    pickImageSource: async (): Promise<ImageSourcePayload | null> => {
      const file = await fileFromPicker('image/png,image/jpeg,image/webp');
      if (!file) return null;
      const dataUrl = await readFileAsDataUrl(file);
      const { widthPx, heightPx } = await dataUrlToRgba(dataUrl);
      const dataBase64 = dataUrl.split(',')[1] ?? '';
      if (dataBase64.length > 60_000_000) throw new Error('图片文件过大（上限约 45 MB），请先缩小图片。');
      const mime = file.type || (file.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg');
      return { fileName: file.name, mime, dataBase64, widthPx, heightPx };
    },
    traceImage: async (payload: TraceImagePayload): Promise<ImportImageResult> => {
      const source = payload?.source;
      validateSource(source);
      const decoded = await dataUrlToRgba(`data:${source.mime};base64,${source.dataBase64}`);
      if (decoded.widthPx !== source.widthPx || decoded.heightPx !== source.heightPx) {
        throw new Error('图片源尺寸与解码结果不一致，请重新选择图片。');
      }
      const rawOptions = payload.options ?? ({} as TraceImagePayload['options']);
      const crop = rawOptions.crop ?? { x: 0, y: 0, width: 1, height: 1 };
      const options = {
        maxColors: Math.round(clampNumber(rawOptions.maxColors, 8, 2, 16)),
        removeBackground: rawOptions.removeBackground !== false,
        backgroundTolerance: clampNumber(rawOptions.backgroundTolerance, 18, 0, 120),
        marginMm: clampNumber(rawOptions.marginMm, 5, 0, 30),
        scalePercent: clampNumber(rawOptions.scalePercent, 100, 10, 100),
        crop: {
          x: clampNumber(crop.x, 0, 0, 1),
          y: clampNumber(crop.y, 0, 0, 1),
          width: clampNumber(crop.width, 1, 0.02, 1),
          height: clampNumber(crop.height, 1, 0.02, 1),
        },
      };
      const asset = createAsset({
        kind: 'import-image',
        mime: source.mime,
        dataBase64: source.dataBase64,
        widthPx: decoded.widthPx,
        heightPx: decoded.heightPx,
        fileName: source.fileName,
      });
      const traced = rasterToObjects(decoded.raster, {
        assetId: asset.id,
        canvasWidthMm: Math.max(20, Number(payload.canvasWidthMm) || 120),
        canvasHeightMm: Math.max(20, Number(payload.canvasHeightMm) || 120),
        maxColors: options.maxColors,
        marginMm: options.marginMm,
        scalePercent: options.scalePercent,
        crop: options.crop,
        quantize: {
          removeBackground: options.removeBackground,
          backgroundTolerance: options.backgroundTolerance,
        },
      });
      return {
        objects: traced.objects,
        warnings: traced.warnings,
        assetId: asset.id,
        widthPx: decoded.widthPx,
        heightPx: decoded.heightPx,
        asset,
        palette: traced.quantized.palette.map((color) => rgbToHex(color)),
        croppedWidthPx: traced.quantized.width,
        croppedHeightPx: traced.quantized.height,
        options,
      };
    },
  },
  ai: {
    generateCandidates: async (payload: AiCandidatesPayload): Promise<AiGenerateResult[]> => {
      const request = payload?.request as AiDesignRequest;
      if (!request || typeof request.prompt !== 'string' || !request.prompt.trim()) {
        throw new Error('请先描述想要的设计。');
      }
      const count = Math.round(clampNumber(payload?.count, 3, 1, 4));
      activeAiController?.abort(new Error('AI generation superseded'));
      const controller = new AbortController();
      activeAiController = controller;
      try {
        const candidates: AiGenerateResult[] = [];
        for (let variation = 0; variation < count; variation += 1) {
          if (controller.signal.aborted) throw abortError('AI generation cancelled');
          // Yield so a cancel click can be processed between candidates.
          await new Promise((resolve) => setTimeout(resolve, 0));
          if (controller.signal.aborted) throw abortError('AI generation cancelled');
          const result = await provider.generate({ ...request, variation }, controller.signal);
          const imported = importSvg(result.svg, {
            canvasWidthMm: Math.max(20, Number(request.canvas?.widthMm) || 120),
            canvasHeightMm: Math.max(20, Number(request.canvas?.heightMm) || 120),
            fallbackColors: result.palette.length > 0 ? result.palette : undefined,
          });
          candidates.push({ result, objects: imported.objects, warnings: imported.warnings, variation });
        }
        return candidates;
      } catch (error) {
        if (controller.signal.aborted) throw abortError('AI generation cancelled');
        throw error;
      } finally {
        if (activeAiController === controller) activeAiController = null;
      }
    },
    cancel: async () => {
      activeAiController?.abort(new Error('AI generation cancelled'));
      activeAiController = null;
    },
  },
  engine: {
    capabilities: async () => engine.getCapabilities(),
    digitize: async (payload): Promise<DigitizeResponse> => {
      const request: DigitizeRequest = {
        design: payload.design,
        embroidery: payload.embroidery,
        objectIds: payload.objectIds,
      };
      const validation = engine.validateInput(request);
      if (!validation.ok) {
        const message = validation.issues
          .filter((issue) => issue.severity === 'error')
          .map((issue) => issue.message)
          .join(' ');
        throw new Error(`输入校验失败：${message}`);
      }
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;
      try {
        const run = await engine.generate(request, {
          signal: controller.signal,
          onProgress: emitProgress,
        });
        return {
          embroidery: request.embroidery,
          stitches: run.stitches,
          colorBlocks: run.colorBlocks,
          stats: run.stats,
          run: run.run,
          warnings: run.run.warnings,
          validation,
        };
      } finally {
        if (activeController === controller) activeController = null;
      }
    },
    simplifyPreview: async (payload: SimplifyPreviewPayload): Promise<SimplifyPreviewResult> => {
      if (!payload?.design || !payload?.embroidery) throw new Error('简化预览缺少设计或刺绣数据。');
      const simplified = applySimplify(payload.design, payload.embroidery, payload.options);
      const beforeRun = digitize({ design: payload.design, embroidery: payload.embroidery });
      const afterRun = digitize({ design: simplified.design, embroidery: simplified.embroidery });
      const toMetrics = (
        stats: typeof beforeRun.stats,
        warnings: string[],
        objectCount: number,
        threadCount: number,
      ): SimplifyMetrics => ({
        stitchCount: stats.total,
        normalStitches: stats.normal,
        trimCount: stats.trim,
        colorChanges: stats.colorChanges,
        colorBlocks: stats.colorBlocks,
        estimatedSeconds: Math.round((stats.total / 14 + stats.stops * 2 + stats.travelMm / 40) * 10) / 10,
        objectCount,
        threadCount,
        warnings,
      });
      return {
        design: simplified.design,
        embroidery: simplified.embroidery,
        summary: simplified.summary,
        before: toMetrics(beforeRun.stats, beforeRun.warnings, payload.design.objects.length, payload.embroidery.threadPalette.length),
        after: toMetrics(afterRun.stats, afterRun.warnings, simplified.design.objects.length, simplified.embroidery.threadPalette.length),
      };
    },
    cancel: async () => {
      engine.cancel();
      activeController?.abort();
      activeController = null;
    },
    quality: async (input) =>
      runQualityChecks({
        design: input.design as DesignDocument,
        embroidery: input.embroidery as EmbroideryDocument,
        stitches: input.stitches as Stitch[],
        colorBlocks: input.colorBlocks as ColorBlock[],
        checkDeterminism: input.checkDeterminism,
        expectedFingerprint: input.expectedFingerprint,
        machineAreaMm: input.machineAreaMm,
      }),
  },
  exporter: {
    dst: async (payload): Promise<ExportResultDto> => {
      const stitches = payload.stitches ?? [];
      if (stitches.length === 0) throw new Error('没有针迹可导出，请先生成针迹。');
      const exported = engine.export(stitches, 'dst');
      const name = `${assertName(payload.name, 'embroidery').replace(/[\\/:*?"<>|]/g, '_')}.dst`;
      download(name, 'application/octet-stream', new Uint8Array(exported.bytes).buffer);
      const report = verifyDstRoundTrip(exported.bytes, stitches);
      return {
        saved: true,
        filePath: `浏览器下载/${name}`,
        bytes: exported.bytes.length,
        stitchCount: exported.stitchCount,
        verified: report.ok,
        verification: formatDstVerificationLines(report),
        warnings: [...exported.warnings, ...report.problems],
      };
    },
    report: async (payload): Promise<SaveReportResult> => {
      const name = `${assertName(payload.suggestedName, 'quality-report').replace(/[\\/:*?"<>|]/g, '_')}.json`;
      download(name, 'application/json', payload.json);
      return { saved: true, filePath: `浏览器下载/${name}` };
    },
  },
  events: {
    onProgress: (listener) => {
      progressListeners.add(listener);
      return () => progressListeners.delete(listener);
    },
    onMenu: (listener: (action: MenuAction) => void) => {
      void listener;
      return () => undefined;
    },
    onCloseRequest: (_listener) => () => undefined,
  },
};

export function installBrowserHost(): void {
  if (window.aemb) return;
  window.aemb = api;
}
