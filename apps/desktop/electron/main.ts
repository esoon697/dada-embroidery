import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, shell } from 'electron';
import { existsSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  BuiltinDigitizerAdapter,
  applySimplify,
  createAsset,
  createEmptyProject,
  createHttpDesignProvider,
  createSyntheticDesignProvider,
  decodeProject,
  digitize,
  encodeProject,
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
  type AiDesignResult,
  type ColorBlock,
  type DigitizeRequest,
  type EngineRunResult,
  type EmbroideryDocument,
  type ProjectSnapshot,
  type RgbaImage,
  type Stitch,
} from '@aemb/core';
import type {
  AiCandidatesPayload,
  AiGenerateResult,
  AppInfo,
  DigitizePayload,
  DigitizeResponse,
  ExportDstPayload,
  ExportReportPayload,
  ExportResultDto,
  ImageSourcePayload,
  ImportImageResult,
  ImportSvgPayload,
  ImportSvgResult,
  NewProjectOptions,
  OpenProjectResult,
  RecentEntry,
  RecoveryEntry,
  SaveProjectResult,
  SaveReportResult,
  SimplifyMetrics,
  SimplifyPreviewPayload,
  SimplifyPreviewResult,
  TraceImagePayload,
} from '../src/shared/contracts';

const isDev = Boolean(process.env.AEMB_DEV_URL);
const smokeDir = process.env.AEMB_SMOKE_DIR;
const engine = new BuiltinDigitizerAdapter();
let activeController: AbortController | null = null;
let activeAiController: AbortController | null = null;
let mainWindow: BrowserWindow | null = null;
let forceClose = false;

const ENGINE_TIMEOUT_MS = Math.max(5000, Number(process.env.AEMB_ENGINE_TIMEOUT_MS) || 120_000);

type ActiveEngineJob = {
  id: string;
  worker: Worker | null;
  settled: boolean;
  resolve: (value: { result: EngineRunResult; embroidery: EmbroideryDocument }) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
};

let activeEngineJob: ActiveEngineJob | null = null;
let jobSequence = 0;

function recentFilePath(): string {
  return path.join(app.getPath('userData'), 'recent-projects.json');
}

function recoveryFilePath(): string {
  return path.join(app.getPath('userData'), 'recovery', 'autosave.json');
}

function abortError(message = 'Digitizing cancelled'): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

async function readRecent(): Promise<RecentEntry[]> {
  try {
    const raw = await fsp.readFile(recentFilePath(), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is RecentEntry =>
          Boolean(entry) &&
          typeof entry === 'object' &&
          typeof (entry as RecentEntry).filePath === 'string' &&
          typeof (entry as RecentEntry).name === 'string' &&
          typeof (entry as RecentEntry).modifiedAt === 'string',
      )
      .slice(0, 12);
  } catch {
    return [];
  }
}

async function pushRecent(filePath: string, name: string): Promise<RecentEntry[]> {
  const existing = await readRecent();
  const entry: RecentEntry = { filePath, name, modifiedAt: new Date().toISOString() };
  const next = [entry, ...existing.filter((item) => item.filePath !== filePath)].slice(0, 12);
  await fsp.mkdir(path.dirname(recentFilePath()), { recursive: true });
  await fsp.writeFile(recentFilePath(), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

async function atomicWrite(target: string, data: Uint8Array | string): Promise<void> {
  const directory = path.dirname(target);
  await fsp.mkdir(directory, { recursive: true });
  const temp = path.join(directory, `.${path.basename(target)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);
  let handle: Awaited<ReturnType<typeof fsp.open>> | null = null;
  try {
    handle = await fsp.open(temp, 'w');
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = null;
    let exists = true;
    try {
      await fsp.stat(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') exists = false;
      else throw error;
    }
    if (exists) {
      // Backup failures are real errors: do not replace a valid project without its .bak copy.
      await fsp.copyFile(target, `${target}.bak`);
    }
    try {
      await fsp.rename(temp, target);
    } catch (error) {
      await fsp.rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    await fsp.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

function assertName(value: unknown, fallback = 'Untitled'): string {
  if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 120);
  return fallback;
}

function createAiProvider() {
  const endpoint = process.env.AEMB_AI_ENDPOINT;
  const model = process.env.AEMB_AI_MODEL;
  if (endpoint && model) {
    return createHttpDesignProvider({ endpoint, model, apiKey: process.env.AEMB_AI_KEY });
  }
  return createSyntheticDesignProvider();
}

function aiConfigured(): boolean {
  return Boolean(process.env.AEMB_AI_ENDPOINT && process.env.AEMB_AI_MODEL);
}

function bgraToRgba(bitmap: Buffer): Uint8ClampedArray {
  const out = new Uint8ClampedArray(bitmap.length);
  for (let i = 0; i < bitmap.length; i += 4) {
    out[i] = bitmap[i + 2] ?? 0;
    out[i + 1] = bitmap[i + 1] ?? 0;
    out[i + 2] = bitmap[i] ?? 0;
    out[i + 3] = bitmap[i + 3] ?? 255;
  }
  return out;
}

function clampedNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function validateImageSource(source: ImageSourcePayload): Buffer {
  if (!source || typeof source !== 'object') throw new Error('图片来源缺失，请重新选择图片。');
  if (typeof source.dataBase64 !== 'string' || source.dataBase64.length === 0) {
    throw new Error('图片数据为空，请重新选择图片。');
  }
  if (source.dataBase64.length > 60_000_000) throw new Error('图片文件过大（上限约 45 MB），请先缩小图片。');
  if (!/^image\/(png|jpe?g|webp)$/i.test(source.mime ?? '')) {
    throw new Error(`不支持的图片类型：${source.mime || 'unknown'}（支持 PNG/JPEG/WebP）。`);
  }
  const bytes = Buffer.from(source.dataBase64, 'base64');
  if (bytes.length === 0) throw new Error('图片解码数据为空。');
  return bytes;
}

function decodeRaster(bytes: Buffer): { raster: RgbaImage; widthPx: number; heightPx: number } {
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) throw new Error('图片解码失败，请选择有效的 PNG/JPEG/WebP 图片。');
  const size = image.getSize();
  if (size.width <= 0 || size.height <= 0) throw new Error('图片尺寸无效。');
  if (size.width > 10_000 || size.height > 10_000) {
    throw new Error(`图片尺寸 ${size.width}×${size.height} 超过 10000 像素上限，请先缩小图片。`);
  }
  const bitmap = image.toBitmap();
  return {
    raster: { width: size.width, height: size.height, data: bgraToRgba(bitmap) },
    widthPx: size.width,
    heightPx: size.height,
  };
}

async function runDigitizeInWorker(
  event: Electron.IpcMainInvokeEvent,
  request: DigitizeRequest,
): Promise<{ result: EngineRunResult; embroidery: EmbroideryDocument }> {
  if (activeEngineJob) cancelActiveEngineJob('Superseded by a newer digitizing job');

  const workerPath = path.join(__dirname, 'digitize-worker.js');
  if (!existsSync(workerPath)) {
    // Development fallback when the worker bundle has not been built yet.
    const controller = new AbortController();
    activeController = controller;
    try {
      const result = await engine.generate(request, {
        signal: controller.signal,
        onProgress: (value) => {
          if (!event.sender.isDestroyed()) event.sender.send('engine:progress', value);
        },
      });
      return { result, embroidery: request.embroidery };
    } finally {
      if (activeController === controller) activeController = null;
    }
  }

  return new Promise((resolve, reject) => {
    jobSequence += 1;
    const worker = new Worker(workerPath, {
      workerData: { request, timeoutMs: ENGINE_TIMEOUT_MS },
      resourceLimits: { maxOldGenerationSizeMb: 512 },
    });
    let mainTimer: NodeJS.Timeout | null = null;

    const job: ActiveEngineJob = {
      id: `job_${Date.now()}_${jobSequence}`,
      worker,
      settled: false,
      resolve,
      reject,
      cleanup: () => {
        if (mainTimer) clearTimeout(mainTimer);
        mainTimer = null;
        if (activeEngineJob === job) activeEngineJob = null;
        void worker.terminate().catch(() => undefined);
      },
    };
    activeEngineJob = job;

    const fail = (error: Error): void => {
      if (job.settled) return;
      job.settled = true;
      job.cleanup();
      job.reject(error);
    };
    const succeed = (value: { result: EngineRunResult; embroidery: EmbroideryDocument }): void => {
      if (job.settled) return;
      job.settled = true;
      job.cleanup();
      job.resolve(value);
    };

    mainTimer = setTimeout(() => {
      fail(abortError(`Digitizing timed out after ${ENGINE_TIMEOUT_MS} ms`));
    }, ENGINE_TIMEOUT_MS + 1000);

    worker.on('message', (message: unknown) => {
      const payload = message as {
        type?: string;
        value?: number;
        result?: EngineRunResult;
        embroidery?: EmbroideryDocument;
        name?: string;
        message?: string;
      };
      if (payload.type === 'progress') {
        const value = clampedNumber(payload.value, 0, 0, 1);
        if (!event.sender.isDestroyed()) event.sender.send('engine:progress', value);
        return;
      }
      if (payload.type === 'result' && payload.result && payload.embroidery) {
        if (!event.sender.isDestroyed()) event.sender.send('engine:progress', 1);
        succeed({ result: payload.result, embroidery: payload.embroidery });
        return;
      }
      if (payload.type === 'error') {
        if (payload.name === 'AbortError') {
          fail(abortError(payload.message || 'Digitizing cancelled'));
        } else {
          fail(new Error(`[engine-error] ${payload.message ?? 'Engine failed'}`));
        }
      }
    });
    worker.on('error', (error) => {
      fail(new Error(`[engine-crash] ${error.message}`));
    });
    worker.on('exit', (code) => {
      if (!job.settled) {
        fail(new Error(code === 0 ? '[engine-error] Engine exited without a result' : `[engine-crash] Engine exited with code ${code}`));
      }
    });
  });
}

function cancelActiveEngineJob(reason?: string): void {
  const job = activeEngineJob;
  if (!job) {
    engine.cancel();
    activeController?.abort();
    activeController = null;
    return;
  }
  if (job.settled) return;
  job.settled = true;
  if (job.worker) {
    job.worker.postMessage({ type: 'cancel' });
    void job.worker.terminate().catch(() => undefined);
  }
  job.cleanup();
  job.reject(abortError(reason ?? 'Digitizing cancelled'));
}

async function loadRecovery(): Promise<RecoveryEntry | null> {
  try {
    const raw = await fsp.readFile(recoveryFilePath(), 'utf8');
    const parsed = JSON.parse(raw) as RecoveryEntry;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.savedAt !== 'string' ||
      !parsed.project ||
      typeof parsed.project !== 'object' ||
      parsed.project.manifest?.format !== 'aemb-project' ||
      !Number.isInteger(parsed.project.manifest?.schemaVersion) ||
      parsed.project.manifest.schemaVersion < 1 ||
      parsed.project.manifest.schemaVersion > PROJECT_SCHEMA_VERSION ||
      !Array.isArray(parsed.project.design?.objects) ||
      !Array.isArray(parsed.project.embroidery?.objects) ||
      !Array.isArray(parsed.project.stitches)
    ) {
      return null;
    }
    return {
      savedAt: parsed.savedAt,
      name: typeof parsed.name === 'string' ? parsed.name : parsed.project.manifest.name,
      filePath: typeof parsed.filePath === 'string' ? parsed.filePath : null,
      project: parsed.project,
    };
  } catch {
    return null;
  }
}

function registerIpc(): void {
  ipcMain.handle('app:info', (): AppInfo => ({
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node ?? '',
    platform: process.platform,
    aiConfigured: aiConfigured(),
    aiModel: process.env.AEMB_AI_MODEL ?? null,
    engine: engine.getCapabilities(),
  }));

  ipcMain.handle('app:close-window', (): void => {
    forceClose = true;
    mainWindow?.close();
  });

  ipcMain.handle('recovery:load', (): Promise<RecoveryEntry | null> => loadRecovery());

  ipcMain.handle('recovery:save', async (_event, entry: RecoveryEntry): Promise<void> => {
    if (!entry?.project || entry.project.manifest?.format !== 'aemb-project') {
      throw new Error('Recovery payload is not a project snapshot.');
    }
    const payload: RecoveryEntry = {
      savedAt: typeof entry.savedAt === 'string' ? entry.savedAt : new Date().toISOString(),
      name: assertName(entry.name, entry.project.manifest.name),
      filePath: typeof entry.filePath === 'string' ? entry.filePath : null,
      project: entry.project,
    };
    await atomicWrite(recoveryFilePath(), JSON.stringify(payload));
  });

  ipcMain.handle('recovery:clear', async (): Promise<void> => {
    await fsp.rm(recoveryFilePath(), { force: true });
    await fsp.rm(`${recoveryFilePath()}.bak`, { force: true });
  });

  ipcMain.handle('project:new', async (_event, options: NewProjectOptions): Promise<ProjectSnapshot> => {
    const widthMm = Math.max(20, Math.min(600, Number(options?.widthMm) || 120));
    const heightMm = Math.max(20, Math.min(600, Number(options?.heightMm) || 120));
    return createEmptyProject({
      id: newId('prj'),
      name: assertName(options?.name, 'Untitled design'),
      appVersion: app.getVersion(),
      widthMm,
      heightMm,
    });
  });

  ipcMain.handle('project:open', async (): Promise<OpenProjectResult | null> => {
    const result = await dialog.showOpenDialog({
      title: '打开刺绣项目',
      filters: [{ name: 'Embroidery project', extensions: ['aemb'] }],
      properties: ['openFile'],
    });
    const filePath = result.filePaths[0];
    if (result.canceled || !filePath) return null;
    const bytes = await fsp.readFile(filePath);
    const loaded = decodeProject(new Uint8Array(bytes));
    await pushRecent(filePath, loaded.project.manifest.name);
    return { project: loaded.project, filePath, warnings: loaded.warnings };
  });

  ipcMain.handle('project:openPath', async (_event, filePath: string): Promise<OpenProjectResult> => {
    if (typeof filePath !== 'string' || !filePath.toLowerCase().endsWith('.aemb')) {
      throw new Error('Only .aemb project files can be opened.');
    }
    const bytes = await fsp.readFile(filePath);
    const loaded = decodeProject(new Uint8Array(bytes));
    await pushRecent(filePath, loaded.project.manifest.name);
    return { project: loaded.project, filePath, warnings: loaded.warnings };
  });

  ipcMain.handle(
    'project:save',
    async (
      _event,
      payload: { project: ProjectSnapshot; saveAs: boolean; filePath: string | null },
    ): Promise<SaveProjectResult> => {
      const project = refreshManifest(payload.project);
      let target: string | null = null;
      const saveAs = Boolean(payload.saveAs);
      if (!saveAs && typeof payload.filePath === 'string' && payload.filePath.toLowerCase().endsWith('.aemb')) {
        target = payload.filePath;
      }
      if (!target) {
        const suggested = `${assertName(project.manifest.name).replace(/[\\/:*?"<>|]/g, '_')}.aemb`;
        const result = await dialog.showSaveDialog({
          title: '保存刺绣项目',
          defaultPath: suggested,
          filters: [{ name: 'Embroidery project', extensions: ['aemb'] }],
        });
        if (result.canceled || !result.filePath) return { saved: false, filePath: null, warnings: [] };
        target = result.filePath.toLowerCase().endsWith('.aemb') ? result.filePath : `${result.filePath}.aemb`;
      }
      const bytes = encodeProject(project);
      await atomicWrite(target, bytes);
      await pushRecent(target, project.manifest.name);
      return { saved: true, filePath: target, warnings: [] };
    },
  );

  ipcMain.handle('project:recent', async (): Promise<RecentEntry[]> => readRecent());

  ipcMain.handle('project:removeRecent', async (_event, filePath: string): Promise<RecentEntry[]> => {
    const next = (await readRecent()).filter((entry) => entry.filePath !== filePath);
    await fsp.writeFile(recentFilePath(), JSON.stringify(next, null, 2), 'utf8');
    return next;
  });

  ipcMain.handle('design:pickSvg', async (): Promise<ImportSvgPayload | null> => {
    const result = await dialog.showOpenDialog({
      title: '导入 SVG 设计',
      filters: [{ name: 'SVG drawing', extensions: ['svg'] }],
      properties: ['openFile'],
    });
    const filePath = result.filePaths[0];
    if (result.canceled || !filePath) return null;
    const text = await fsp.readFile(filePath, 'utf8');
    return { fileName: path.basename(filePath), text, canvasWidthMm: 0, canvasHeightMm: 0 };
  });

  ipcMain.handle('design:importSvg', async (_event, payload: ImportSvgPayload): Promise<ImportSvgResult> => {
    if (typeof payload?.text !== 'string') throw new Error('SVG payload is missing.');
    const imported = importSvg(payload.text, {
      canvasWidthMm: Math.max(20, Number(payload.canvasWidthMm) || 120),
      canvasHeightMm: Math.max(20, Number(payload.canvasHeightMm) || 120),
      fileName: payload.fileName,
    });
    return { objects: imported.objects, warnings: imported.warnings };
  });

  ipcMain.handle('design:pickImageSource', async (): Promise<ImageSourcePayload | null> => {
    const result = await dialog.showOpenDialog({
      title: '选择位图源素材',
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }],
      properties: ['openFile'],
    });
    const filePath = result.filePaths[0];
    if (result.canceled || !filePath) return null;
    const bytes = await fsp.readFile(filePath);
    if (bytes.length > 45_000_000) throw new Error('图片文件过大（上限约 45 MB），请先缩小图片。');
    const lower = filePath.toLowerCase();
    const mime = lower.endsWith('.png') ? 'image/png' : 'image/jpeg';
    const decoded = decodeRaster(bytes);
    return {
      fileName: path.basename(filePath),
      mime,
      dataBase64: bytes.toString('base64'),
      widthPx: decoded.widthPx,
      heightPx: decoded.heightPx,
    };
  });

  ipcMain.handle('design:traceImage', async (_event, payload: TraceImagePayload): Promise<ImportImageResult> => {
    const source = payload?.source;
    const bytes = validateImageSource(source);
    const decoded = decodeRaster(bytes);
    if (
      (source.widthPx && source.widthPx !== decoded.widthPx) ||
      (source.heightPx && source.heightPx !== decoded.heightPx)
    ) {
      throw new Error('图片源尺寸与解码结果不一致，请重新选择图片。');
    }
    const rawOptions = payload.options ?? ({} as TraceImagePayload['options']);
    const crop = rawOptions.crop ?? { x: 0, y: 0, width: 1, height: 1 };
    const options = {
      maxColors: Math.round(clampedNumber(rawOptions.maxColors, 8, 2, 16)),
      removeBackground: rawOptions.removeBackground !== false,
      backgroundTolerance: clampedNumber(rawOptions.backgroundTolerance, 18, 0, 120),
      marginMm: clampedNumber(rawOptions.marginMm, 5, 0, 30),
      scalePercent: clampedNumber(rawOptions.scalePercent, 100, 10, 100),
      crop: {
        x: clampedNumber(crop.x, 0, 0, 1),
        y: clampedNumber(crop.y, 0, 0, 1),
        width: clampedNumber(crop.width, 1, 0.02, 1),
        height: clampedNumber(crop.height, 1, 0.02, 1),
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
  });

  ipcMain.handle('ai:generateCandidates', async (_event, payload: AiCandidatesPayload): Promise<AiGenerateResult[]> => {
    const request = payload?.request as AiDesignRequest;
    if (!request || typeof request.prompt !== 'string' || !request.prompt.trim()) {
      throw new Error('请先描述想要的设计。');
    }
    const count = Math.round(clampedNumber(payload?.count, 3, 1, 4));
    activeAiController?.abort(new Error('AI generation superseded'));
    const controller = new AbortController();
    activeAiController = controller;
    const provider = createAiProvider();
    try {
      const candidates: AiGenerateResult[] = [];
      for (let variation = 0; variation < count; variation += 1) {
        if (controller.signal.aborted) throw abortError('AI generation cancelled');
        const result: AiDesignResult = await provider.generate({ ...request, variation }, controller.signal);
        if (controller.signal.aborted) throw abortError('AI generation cancelled');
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
  });

  ipcMain.handle('ai:cancel', async (): Promise<void> => {
    activeAiController?.abort(new Error('AI generation cancelled'));
    activeAiController = null;
  });

  ipcMain.handle('engine:capabilities', () => engine.getCapabilities());

  ipcMain.handle('engine:digitize', async (event, payload: DigitizePayload): Promise<DigitizeResponse> => {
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
    const executed = await runDigitizeInWorker(event, request);
    return {
      embroidery: executed.embroidery,
      stitches: executed.result.stitches,
      colorBlocks: executed.result.colorBlocks,
      stats: executed.result.stats,
      run: executed.result.run,
      warnings: executed.result.run.warnings,
      validation,
    };
  });

  ipcMain.handle('engine:simplifyPreview', async (_event, payload: SimplifyPreviewPayload): Promise<SimplifyPreviewResult> => {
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
  });

  ipcMain.handle('engine:cancel', async (): Promise<void> => {
    cancelActiveEngineJob();
  });

  ipcMain.handle(
    'engine:quality',
    async (
      _event,
      input: {
        design: DigitizePayload['design'];
        embroidery: DigitizePayload['embroidery'];
        stitches: Stitch[];
        colorBlocks: ColorBlock[];
        checkDeterminism: boolean;
        expectedFingerprint?: string;
        machineAreaMm?: { width: number; height: number };
      },
    ) =>
      runQualityChecks({
        design: input.design,
        embroidery: input.embroidery,
        stitches: input.stitches,
        colorBlocks: input.colorBlocks,
        checkDeterminism: input.checkDeterminism,
        expectedFingerprint: input.expectedFingerprint,
        machineAreaMm: input.machineAreaMm,
      }),
  );

  ipcMain.handle('export:dst', async (_event, payload: ExportDstPayload): Promise<ExportResultDto> => {
    const stitches = payload.stitches ?? [];
    if (stitches.length === 0) throw new Error('没有针迹可导出，请先生成针迹。');
    const exported = engine.export(stitches, 'dst');
    const suggested = `${assertName(payload.name, 'embroidery').replace(/[\\/:*?"<>|]/g, '_')}.dst`;
    const result = await dialog.showSaveDialog({
      title: '导出 Tajima DST',
      defaultPath: suggested,
      filters: [{ name: 'Tajima DST', extensions: ['dst'] }],
    });
    if (result.canceled || !result.filePath) {
      return {
        saved: false,
        filePath: null,
        bytes: exported.bytes.length,
        stitchCount: exported.stitchCount,
        verified: false,
        verification: [],
        warnings: exported.warnings,
      };
    }
    const target = result.filePath.toLowerCase().endsWith('.dst') ? result.filePath : `${result.filePath}.dst`;
    await atomicWrite(target, exported.bytes);
    const readBack = new Uint8Array(await fsp.readFile(target));
    const report = verifyDstRoundTrip(readBack, stitches);
    return {
      saved: true,
      filePath: target,
      bytes: readBack.length,
      stitchCount: exported.stitchCount,
      verified: report.ok,
      verification: formatDstVerificationLines(report),
      warnings: [...exported.warnings, ...report.problems],
    };
  });

  ipcMain.handle('export:report', async (_event, payload: ExportReportPayload): Promise<SaveReportResult> => {
    const suggested = `${assertName(payload.suggestedName, 'quality-report').replace(/[\\/:*?"<>|]/g, '_')}.json`;
    const result = await dialog.showSaveDialog({
      title: '保存质检与导出报告',
      defaultPath: suggested,
      filters: [{ name: 'JSON report', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return { saved: false, filePath: null };
    await atomicWrite(result.filePath, payload.json);
    return { saved: true, filePath: result.filePath };
  });
}

function buildMenu(): void {
  const send = (action: string) => {
    mainWindow?.webContents.send('menu:action', action);
  };
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: '文件',
      submenu: [
        { label: '新建项目', accelerator: 'CmdOrCtrl+N', click: () => send('new') },
        { label: '打开项目…', accelerator: 'CmdOrCtrl+O', click: () => send('open') },
        { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { label: '另存为…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('save-as') },
        { type: 'separator' },
        { label: '关闭项目', click: () => send('close-project') },
        { type: 'separator' },
        { label: '导出 DST…', accelerator: 'CmdOrCtrl+E', click: () => send('export') },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', accelerator: 'CmdOrCtrl+Z', click: () => send('undo') },
        { label: '重做', accelerator: 'CmdOrCtrl+Shift+Z', click: () => send('redo') },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '重新生成针迹', accelerator: 'CmdOrCtrl+G', click: () => send('digitize') },
        { type: 'separator' },
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '项目文档与规范',
          click: () => {
            void shell.openPath(path.join(app.getAppPath(), '..', '..', 'embroidery-ai-agent-kit', 'docs')).catch(() => undefined);
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createWindow(): Promise<void> {
  forceClose = false;
  const win = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1180,
    minHeight: 760,
    backgroundColor: '#0e1116',
    show: false,
    autoHideMenuBar: false,
    title: 'AI Embroidery Studio',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  mainWindow = win;
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
  win.on('close', (event) => {
    if (forceClose) return;
    event.preventDefault();
    if (!win.webContents.isDestroyed()) win.webContents.send('app:close-request');
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  const query = process.env.AEMB_VIEW ? `?view=${encodeURIComponent(process.env.AEMB_VIEW)}` : '';
  if (isDev) {
    await win.loadURL(`${process.env.AEMB_DEV_URL}${query}`);
  } else {
    await win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { search: query.replace(/^\?/, '') });
  }

  if (smokeDir) {
    const shoot = async (name: string) => {
      const image = await win.webContents.capturePage();
      await fsp.mkdir(smokeDir, { recursive: true });
      const target = path.join(smokeDir, `${name}-${Date.now()}.png`);
      await fsp.writeFile(target, image.toPNG());
      console.log(`SMOKE_SCREENSHOT=${target}`);
    };
    const clickByText = async (label: string) => {
      const clicked = await win.webContents.executeJavaScript(
        `(() => {
          const buttons = Array.from(document.querySelectorAll('button'));
          const target = buttons.find((item) => (item.textContent || '').includes(${JSON.stringify(label)}));
          if (!target) return false;
          target.click();
          return true;
        })()`,
      );
      console.log(`SMOKE_CLICK ${label} ${clicked ? 'ok' : 'missing'}`);
      await new Promise((resolve) => setTimeout(resolve, 700));
      return Boolean(clicked);
    };
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    await wait(1800);
    await shoot(process.env.AEMB_VIEW ?? 'home');
    if (process.env.AEMB_SMOKE_FLOW === 'full') {
      await clickByText('一键制版');
      await wait(2600);
      await shoot('digitize');
      await clickByText('模拟');
      await wait(900);
      await shoot('simulate');
      await clickByText('编辑');
      await wait(700);
      await shoot('editor');
      await clickByText('导出');
      await wait(700);
      await shoot('export');
    }
    forceClose = true;
    app.quit();
  }
}

app.whenReady().then(async () => {
  registerIpc();
  buildMenu();
  await createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  activeController?.abort();
  activeAiController?.abort();
  cancelActiveEngineJob('Application closing');
});
