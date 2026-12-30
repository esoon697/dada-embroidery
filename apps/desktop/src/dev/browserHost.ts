/**
 * Browser preview host.
 *
 * The desktop product runs inside Electron and talks to the main process through
 * `window.aemb`. This module provides the same contract for `vite dev` / `vite preview`
 * in a plain browser so the UI can be exercised without a packaged Electron shell.
 *
 * It is only installed when `window.aemb` is missing and is never part of the
 * production Electron path. This dev-only host uses the legacy TypeScript core
 * digitizer for browser preview; the packaged product always uses the Rust
 * sidecar engine. Persistence is limited to browser local storage (with explicit
 * quota errors).
 */
import { version as appVersion } from '../../package.json';
import type {
  HostBridge,
  AiCancelResult,
  AiGeneratePayload,
  AiProviderConfigStatus,
  AppInfo,
  DigitizeResponse,
  ExportResultDto,
  EncodedImage,
  ImportSvgPayload,
  ImportSvgResult,
  MenuAction,
  OpenProjectResult,
  PickedFile,
  RecentEntry,
  RecoveryEntry,
  SaveProjectResult,
  SaveReportResult,
  SimplifyPreviewPayload,
  SimplifyPreviewResult,
} from '../shared/contracts';
import {
  BuiltinDigitizerAdapter,
  buildNameBatchZip,
  createEmptyProject,
  detectDesignFile,
  newId,
  summarizeProject,
  PROJECT_SCHEMA_VERSION,
  base64ToBytes,
  bytesToBase64,
  decodeProject,
  encodeProject,
  refreshManifest,
  requestBaseImage,
  requestIntent,
  validateAiProviderRequest,
  type AiGenerationRequest,
  type AiGenerationResult as AiProviderGenerationResult,
  type AiProvider,
  type AiProviderCapabilities,
  type AiValidationResult,
  type ColorBlock,
  type DesignDocument,
  type DigitizeRequest,
  type EmbroideryDocument,
  type ProjectSnapshot,
  type RgbaImage,
  type Stitch,
} from '@aemb/core';
import {
  ExportService,
  VerificationService,
  importSvgDesign,
} from '../application/index';
import { buildSimplifyPreview, metricsFromRun } from '../application/SimplifyService';
import { createBrowserAiSession } from './browserAi';

declare const __DESKTOP_INSTALLER__: string | undefined;
const browserAi = createBrowserAiSession();

const STORAGE_KEY = 'aemb.preview.projects.v1';
const RECOVERY_KEY = 'aemb.preview.recovery.v1';
type RecoveryTask = { cancel?: () => void };
let recoveryTask: RecoveryTask | undefined;

// Compress large drafts off the UI thread. A clear or a newer draft must
// invalidate the pending writer before it can repopulate local storage.
async function recoveryArchive(project: ProjectSnapshot, task: RecoveryTask): Promise<string | null> {
  if (project.stitches.length < 20_000 || typeof Worker === 'undefined') {
    return bytesToBase64(encodeProject(project));
  }
  let worker: Worker | undefined;
  try {
    const encoder = new Worker(new URL('./recovery.worker.ts', import.meta.url), { type: 'module' });
    worker = encoder;
    return await new Promise<string | null>((resolve, reject) => {
      task.cancel = () => resolve(null);
      encoder.onmessage = ({ data }: MessageEvent<string>) => resolve(data);
      encoder.onerror = event => { event.preventDefault(); reject(event.error); };
      encoder.onmessageerror = reject;
      encoder.postMessage(project);
    });
  } catch {
    return bytesToBase64(encodeProject(project));
  } finally {
    worker?.terminate();
  }
}
const engine = new BuiltinDigitizerAdapter();
const progressListeners = new Set<(value: number) => void>();
let activeController: AbortController | null = null;

type StoredProject = {
  filePath: string;
  name: string;
  modifiedAt: string;
  // Legacy previews stored an uncompressed snapshot. New saves use the desktop
  // archive so base/final stitches, image payloads and recovery fit the quota.
  snapshot: ProjectSnapshot | string;
  summary?: ReturnType<typeof summarizeProject>;
};

function unpackPreview(snapshot: ProjectSnapshot | string) {
  return typeof snapshot === 'string'
    ? decodeProject(base64ToBytes(snapshot))
    : { project: snapshot, warnings: [] };
}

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
    .map(({ filePath, name, modifiedAt, snapshot, summary }) => ({
      filePath,
      name,
      modifiedAt,
      ...(summary ?? summarizeProject(unpackPreview(snapshot).project)),
    }));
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

const activeAiJobs = new Map<string, AbortController>();

const FIXTURE_PROVIDER_ID = 'fixture-image';
const FIXTURE_SIZES = [
  { widthPx: 512, heightPx: 512 },
  { widthPx: 768, heightPx: 512 },
  { widthPx: 512, heightPx: 768 },
];
const fixtureCapabilities: AiProviderCapabilities = {
  textToImage: true,
  imageToImage: true,
  imageEdit: true,
  textToSvg: false,
  imageToSvg: false,
  supportsNegativePrompt: false,
  supportsSeed: false,
  supportsBatch: true,
  supportsCancellation: true,
  supportedFormats: ['png'],
  supportsReferenceImages: false,
  supportsMask: false,
  supportsTransparentBackground: false,
  supportedOutputSizes: FIXTURE_SIZES,
};

function hashPrompt(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

async function renderFixtureImage(request: AiGenerationRequest): Promise<{ dataUrl: string; widthPx: number; heightPx: number }> {
  const wanted = request.outputSize ?? { widthPx: 512, heightPx: 512 };
  const widthPx = Math.max(64, Math.min(768, Math.round(wanted.widthPx)));
  const heightPx = Math.max(64, Math.min(768, Math.round(wanted.heightPx)));
  const canvas = document.createElement('canvas');
  canvas.width = widthPx;
  canvas.height = heightPx;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持 2D 画布');
  const intent = requestIntent(request);
  const base = requestBaseImage(request);
  if (base) {
    const decoded = await dataUrlToRgba(`data:${base.mime};base64,${base.dataBase64}`);
    const temp = document.createElement('canvas');
    temp.width = decoded.widthPx;
    temp.height = decoded.heightPx;
    const tctx = temp.getContext('2d');
    if (tctx) tctx.putImageData(new ImageData(new Uint8ClampedArray(decoded.raster.data), decoded.widthPx, decoded.heightPx), 0, 0);
    if (intent === 'cutout') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, widthPx, heightPx);
    }
    ctx.drawImage(temp, 0, 0, widthPx, heightPx);
  } else {
    ctx.fillStyle = '#f4efe4';
    ctx.fillRect(0, 0, widthPx, heightPx);
  }
  if (intent !== 'cutout') {
    // Keep demo artwork stable when the application's default drawing instructions change.
    const seed = hashPrompt(request.instruction ?? request.prompt);
    const palette = ['#c8553d', '#2f6690', '#3a7d44', '#d4a373', '#7b2cbf', '#e09f3e'];
    const cx = widthPx / 2;
    const cy = heightPx / 2;
    const radius = Math.min(widthPx, heightPx) * 0.32;
    for (let i = 0; i < 8; i += 1) {
      const angle = (Math.PI * 2 * i) / 8 + (seed % 100) / 100;
      ctx.beginPath();
      ctx.ellipse(cx + Math.cos(angle) * radius * 0.55, cy + Math.sin(angle) * radius * 0.55, radius * 0.32, radius * 0.16, angle, 0, Math.PI * 2);
      ctx.fillStyle = palette[(seed + i) % palette.length]!;
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 0.26, 0, Math.PI * 2);
    ctx.fillStyle = palette[(seed + 3) % palette.length]!;
    ctx.fill();
  }
  return { dataUrl: canvas.toDataURL('image/png'), widthPx, heightPx };
}

const fixtureImageProvider: AiProvider = {
  id: FIXTURE_PROVIDER_ID,
  name: '演示图片模型',
  synthetic: true,
  capabilities: fixtureCapabilities,
  validateRequest(request: AiGenerationRequest): AiValidationResult {
    return validateAiProviderRequest(fixtureImageProvider, request);
  },
  async generate(request, context) {
    const validation = validateAiProviderRequest(fixtureImageProvider, request);
    if (!validation.ok) throw new Error(validation.issues.map((item) => item.message).join('；'));
    if (context.signal.aborted) throw abortError('AI generation cancelled');
    const image = await renderFixtureImage(request);
    if (context.signal.aborted) throw abortError('AI generation cancelled');
    context.onProgress?.(1);
    return {
      outputType: 'raster',
      providerId: fixtureImageProvider.id,
      providerName: fixtureImageProvider.name,
      modelId: 'fixture-v1',
      synthetic: true,
      notes: ['浏览器预览演示图片，由本机确定性绘制。'],
      createdAt: new Date().toISOString(),
      outputs: [
        {
          mime: 'image/png',
          dataBase64: image.dataUrl.split(',')[1] ?? '',
          widthPx: image.widthPx,
          heightPx: image.heightPx,
          fileName: `fixture-${request.candidateId}.png`,
        },
      ],
    };
  },
};

const api: HostBridge = {
  app: {
    info: async (): Promise<AppInfo> => {
      const image = browserAi.status().providers.find(provider => provider.configured);
      return {
        version: appVersion + ' · 网页版',
        electron: 'n/a',
        chrome: navigator.userAgent,
        node: 'n/a',
        platform: 'browser',
        desktopInstaller: typeof __DESKTOP_INSTALLER__ === 'string' ? __DESKTOP_INSTALLER__ : undefined,
        aiConfigured: !!image,
        aiModel: image?.modelId ?? null,
        engine: engine.getCapabilities(),
      };
    },
    closeWindow: async () => {
      window.close();
    },
  },
  recovery: {
    load: async (): Promise<RecoveryEntry | null> => {
      try {
        const raw = window.localStorage.getItem(RECOVERY_KEY);
        if (!raw) return null;
        const saved = JSON.parse(raw) as Omit<RecoveryEntry, 'project'> & { project: ProjectSnapshot | string };
        const parsed: RecoveryEntry = { ...saved, project: unpackPreview(saved.project).project };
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
      recoveryTask?.cancel?.();
      const task: RecoveryTask = {};
      recoveryTask = task;
      try {
        const project = await recoveryArchive(entry.project, task);
        if (project !== null && recoveryTask === task) {
          window.localStorage.setItem(RECOVERY_KEY, JSON.stringify({ ...entry, project }));
        }
      } finally {
        if (recoveryTask === task) recoveryTask = undefined;
      }
    },
    clear: async (): Promise<void> => {
      recoveryTask?.cancel?.();
      recoveryTask = undefined;
      window.localStorage.removeItem(RECOVERY_KEY);
    },
  },
  project: {
    create: async (options) =>
      createEmptyProject({
        id: newId('prj'),
        name: assertName(options?.name, '未命名设计'),
        appVersion,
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
      const { project, warnings } = unpackPreview(stored.snapshot);
      return { project, filePath, warnings };
    },
    save: async (project, saveAs, filePath): Promise<SaveProjectResult> => {
      const store = readStore();
      const snapshot = refreshManifest(project);
      const target =
        !saveAs && filePath ? filePath : `preview://${project.design.metadata.name}-${Date.now()}`;
      store[target] = {
        filePath: target,
        name: project.design.metadata.name,
        modifiedAt: new Date().toISOString(),
        snapshot: bytesToBase64(encodeProject(snapshot)),
        summary: summarizeProject(snapshot),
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
    pickDesignFile: async (): Promise<PickedFile | null> => {
      const file = await fileFromPicker('image/png,image/jpeg,image/webp,image/bmp,image/svg+xml,.png,.jpg,.jpeg,.webp,.bmp,.svg,.dst,.pes,.pec,.exp,.jef');
      if (!file) return null;
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length > 90_000_000) throw new Error('文件过大（上限约 90 MB），请先缩小文件。');
      const detection = detectDesignFile(file.name, bytes);
      const dataUrl = await readFileAsDataUrl(file);
      const dataBase64 = dataUrl.split(',')[1] ?? '';
      if (detection.kind === 'image') {
        if (dataBase64.length > 60_000_000) throw new Error('图片文件过大（上限约 45 MB），请先缩小图片。');
        return { kind: 'image', fileName: file.name, mime: detection.mime, dataBase64 };
      }
      if (detection.kind === 'svg') {
        return { kind: 'svg', fileName: file.name, text: await file.text() };
      }
      if (detection.kind === 'embroidery') {
        return { kind: 'embroidery', fileName: file.name, format: detection.format, dataBase64 };
      }
      throw new Error('未识别的文件格式。支持 PNG/JPEG/WebP/BMP、SVG、DST、PES、PEC、EXP、JEF。');
    },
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
    importSvg: async (payload): Promise<ImportSvgResult> => importSvgDesign(payload),
    pickImageSource: async (): Promise<EncodedImage | null> => {
      const file = await fileFromPicker('image/png,image/jpeg,image/webp');
      if (!file) return null;
      const dataUrl = await readFileAsDataUrl(file);
      const dataBase64 = dataUrl.split(',')[1] ?? '';
      if (dataBase64.length > 60_000_000) throw new Error('图片文件过大（上限约 45 MB），请先缩小图片。');
      const mime = file.type || (file.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg');
      return { fileName: file.name, mime, dataBase64 };
    },
  },
  ai: {
    config: async (): Promise<AiProviderConfigStatus> => {
      const status = browserAi.status();
      const providers = [
        ...status.providers,
        {
          id: FIXTURE_PROVIDER_ID,
          name: fixtureImageProvider.name,
          synthetic: true,
          configured: true,
          modelId: 'fixture-v1',
          capabilities: fixtureCapabilities,
        },
      ];
      const hasReal = status.providers.some((item) => item.configured && !item.synthetic);
      return {
        ...status,
        providers,
        defaultProviderId: hasReal ? status.defaultProviderId : FIXTURE_PROVIDER_ID,
        defaultModelId: hasReal ? status.defaultModelId : 'fixture-v1',
      };
    },
    listModels: browserAi.listModels,
    configure: async payload => {
      browserAi.configure(payload);
      return api.ai.config();
    },
    clearSession: async () => {
      browserAi.clear();
      return api.ai.config();
    },
    generate: async (payload: AiGeneratePayload): Promise<AiProviderGenerationResult> => {
      const request = payload?.request;
      const requestId = payload?.requestId;
      if (!requestId) throw new Error('AI 任务缺少 requestId。');
      if (!request || typeof request.prompt !== 'string' || !request.prompt.trim()) {
        throw new Error('请先描述想要的设计。');
      }
      const selectedProvider = request.providerId === FIXTURE_PROVIDER_ID ? fixtureImageProvider : browserAi.provider(request);
      const validation = selectedProvider.validateRequest(request);
      if (!validation.ok) {
        throw new Error(validation.issues.map((item) => item.message).join('；'));
      }
      activeAiJobs.get(requestId)?.abort(new Error('AI generation superseded'));
      const controller = new AbortController();
      activeAiJobs.set(requestId, controller);
      try {
        return await selectedProvider.generate(request, { signal: controller.signal, timeoutMs: 120_000 });
      } catch (error) {
        if (controller.signal.aborted) throw abortError('AI generation cancelled');
        throw error;
      } finally {
        if (activeAiJobs.get(requestId) === controller) activeAiJobs.delete(requestId);
      }
    },
    cancel: async (requestId?: string): Promise<AiCancelResult> => {
      if (requestId) {
        const controller = activeAiJobs.get(requestId);
        if (!controller) return { cancelled: false, reason: '任务已经结束或不存在。' };
        controller.abort(new Error('AI generation cancelled'));
        activeAiJobs.delete(requestId);
        return { cancelled: true };
      }
      if (activeAiJobs.size === 0) return { cancelled: false, reason: '没有可取消的任务。' };
      for (const controller of activeAiJobs.values()) controller.abort(new Error('AI generation cancelled'));
      activeAiJobs.clear();
      return { cancelled: true };
    },
  },
  engine: {
    capabilities: async () => engine.getCapabilities(),
    digitize: async (payload): Promise<DigitizeResponse> => {
      const request: DigitizeRequest = {
        design: payload.design,
        embroidery: structuredClone(payload.embroidery),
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
    simplifyPreview: async (payload: SimplifyPreviewPayload): Promise<SimplifyPreviewResult> =>
      buildSimplifyPreview(payload, async ({ design, embroidery }) => {
        const run = await engine.generate({ design, embroidery });
        return metricsFromRun(run, design.objects.length, embroidery.threadPalette.length);
      }),
    cancel: async () => {
      engine.cancel();
      activeController?.abort();
      activeController = null;
    },
    quality: async (input) => {
      let determinismRerun = input.determinismRerun;
      if (input.checkDeterminism && input.embroidery.objects.length > 0 && !determinismRerun) {
        const run = await new BuiltinDigitizerAdapter().generate({ design: input.design, embroidery: structuredClone(input.embroidery) });
        determinismRerun = {
          stitches: run.stitches,
          fingerprint: run.run.fingerprint,
          engine: { id: run.run.engineId, version: run.run.engineVersion },
        };
      }
      return VerificationService.check({
        design: input.design as DesignDocument,
        embroidery: input.embroidery as EmbroideryDocument,
        stitches: input.stitches as Stitch[],
        colorBlocks: input.colorBlocks as ColorBlock[],
        ...(input.engine ? { engine: input.engine } : {}),
        checkDeterminism: input.checkDeterminism,
        ...(determinismRerun ? { determinismRerun } : {}),
        expectedFingerprint: input.expectedFingerprint,
        machineAreaMm: input.machineAreaMm,
        hoop: input.hoop,
        planId: input.planId,
        inputDigest: input.inputDigest,
      });
    },
  },
  exporter: {
    nameBatch: async entries => {
      const archive = buildNameBatchZip(entries);
      download('批量姓名贴.zip', 'application/zip', new Uint8Array(archive).buffer);
      return { saved: true, filePath: null };
    },
    dst: async (payload): Promise<ExportResultDto> => {
      const service = new ExportService({
        download: {
          download: (fileName, mime, bytes) => {
            download(fileName, mime, new Uint8Array(bytes).buffer);
            return `浏览器下载/${fileName}`;
          },
        },
      });
      const finalDocument = payload.project.stitchEditing?.finalDocument ?? payload.finalDocument;
      if (!finalDocument) throw new Error('导出需要 FinalStitchDocument（基础计划 + 针迹编辑层重放结果）。');
      const outcome = await service.exportDstInMemory({
        project: payload.project,
        plan: payload.plan,
        quality: payload.quality,
        finalDocument,
        suggestedName: payload.name ?? 'embroidery',
      });
      return {
        saved: outcome.saved,
        filePath: outcome.filePath,
        bytes: outcome.bytes,
        stitchCount: outcome.stitchCount,
        verified: outcome.verified,
        verification: outcome.verification,
        warnings: outcome.warnings,
        record: outcome.record,
        readiness: outcome.readiness,
      };
    },
    rawMachine: async (payload): Promise<ExportResultDto> => {
      const finalDocument = payload.project.stitchEditing?.finalDocument ?? null;
      if (!finalDocument) throw new Error('导出原始机器文件需要 FinalStitchDocument。');
      const service = new ExportService({
        download: {
          download: (fileName, mime, bytes) => {
            download(fileName, mime, new Uint8Array(bytes).buffer);
            return `浏览器下载/${fileName}`;
          },
        },
      });
      const outcome = await service.exportRawMachineInMemory({
        project: payload.project,
        plan: payload.plan,
        finalDocument,
        suggestedName: payload.name ?? payload.project.manifest.name,
      });
      return {
        saved: outcome.saved,
        filePath: outcome.filePath,
        bytes: outcome.bytes,
        stitchCount: outcome.stitchCount,
        verified: outcome.verified,
        verification: outcome.verification,
        warnings: outcome.warnings,
        record: outcome.record,
        readiness: outcome.readiness,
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
