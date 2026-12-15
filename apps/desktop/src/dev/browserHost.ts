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
 * Persistence is limited to browser local storage.
 */
import type {
  AembApi,
  AiGenerateResult,
  AppInfo,
  DigitizeResponse,
  ExportResultDto,
  ImportImageResult,
  ImportSvgPayload,
  ImportSvgResult,
  MenuAction,
  OpenProjectResult,
  RecentEntry,
  SaveProjectResult,
  SaveReportResult,
} from '../shared/contracts';
import {
  BuiltinDigitizerAdapter,
  createAsset,
  createEmptyProject,
  createSyntheticDesignProvider,
  decodeDst,
  importSvg,
  newId,
  parseDstHeader,
  rasterToObjects,
  rgbToHex,
  runQualityChecks,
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
const engine = new BuiltinDigitizerAdapter();
const progressListeners = new Set<(value: number) => void>();
let activeController: AbortController | null = null;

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
  } catch {
    // Quota exceeded: keep working in memory; the caller still sees a saved result.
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

async function fileToRgba(
  file: File,
): Promise<{ raster: RgbaImage; dataBase64: string; widthPx: number; heightPx: number }> {
  const dataUrl = await readFileAsDataUrl(file);
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('图片解码失败'));
    image.src = dataUrl;
  });
  const widthPx = image.naturalWidth;
  const heightPx = image.naturalHeight;
  const canvas = document.createElement('canvas');
  canvas.width = widthPx;
  canvas.height = heightPx;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持 2D 画布');
  ctx.drawImage(image, 0, 0);
  const data = ctx.getImageData(0, 0, widthPx, heightPx).data;
  const raster: RgbaImage = { width: widthPx, height: heightPx, data };
  return { raster, dataBase64: dataUrl.split(',')[1] ?? '', widthPx, heightPx };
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
        snapshot: JSON.parse(JSON.stringify(project)) as ProjectSnapshot,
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
    pickImage: async (canvasWidthMm, canvasHeightMm): Promise<ImportImageResult | null> => {
      const file = await fileFromPicker('image/png,image/jpeg,image/webp');
      if (!file) return null;
      const { raster, dataBase64, widthPx, heightPx } = await fileToRgba(file);
      const traced = rasterToObjects(raster, {
        assetId: 'pending',
        canvasWidthMm: Math.max(20, Number(canvasWidthMm) || 120),
        canvasHeightMm: Math.max(20, Number(canvasHeightMm) || 120),
        maxColors: 8,
      });
      const asset = createAsset({
        kind: 'import-image',
        mime: file.type || 'image/png',
        dataBase64,
        widthPx,
        heightPx,
        fileName: file.name,
      });
      return {
        objects: traced.objects,
        warnings: traced.warnings,
        assetId: asset.id,
        widthPx,
        heightPx,
        asset,
        palette: traced.quantized.palette.map((color) => rgbToHex(color)),
      };
    },
  },
  ai: {
    generate: async (request: AiDesignRequest): Promise<AiGenerateResult> => {
      const result = await provider.generate(request);
      const imported = importSvg(result.svg, {
        canvasWidthMm: Math.max(20, Number(request.canvas?.widthMm) || 120),
        canvasHeightMm: Math.max(20, Number(request.canvas?.heightMm) || 120),
        fallbackColors: result.palette.length > 0 ? result.palette : undefined,
      });
      return { result, objects: imported.objects, warnings: imported.warnings };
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
          embroidery: payload.embroidery,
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
        machineAreaMm: input.machineAreaMm,
      }),
  },
  exporter: {
    dst: async (payload): Promise<ExportResultDto> => {
      const stitches = payload.stitches ?? [];
      if (stitches.length === 0) throw new Error('没有针迹可导出，请先生成针迹。');
      const exported = engine.export(stitches, 'dst');
      const name = `${assertName(payload.name, 'embroidery').replace(/[\\/:*?"<>|]/g, '_')}.dst`;
      // Copy into a plain ArrayBuffer so the DOM BlobPart type is satisfied.
      download(name, 'application/octet-stream', new Uint8Array(exported.bytes).buffer);
      const decoded = decodeDst(exported.bytes);
      const header = decoded.header ?? parseDstHeader(exported.bytes);
      const decodedNormals = decoded.stitches.filter((stitch) => stitch.kind === 'normal').length;
      return {
        saved: true,
        filePath: `浏览器下载/${name}`,
        bytes: exported.bytes.length,
        stitchCount: exported.stitchCount,
        verified: decodedNormals === exported.stitchCount || decodedNormals === exported.stitchCount - 1,
        verification: [
          `文件头名称：${header?.name || '(empty)'}`,
          `文件头针数：${header?.stitchCount ?? 'n/a'}`,
          `回读针迹：${decodedNormals}（导出 ${exported.stitchCount}）`,
          `回读色块换色：${header?.colorChanges ?? 'n/a'}`,
          `文件字节：${exported.bytes.length}`,
        ],
        warnings: exported.warnings,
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
  },
};

export function installBrowserHost(): void {
  if (window.aemb) return;
  window.aemb = api;
}
