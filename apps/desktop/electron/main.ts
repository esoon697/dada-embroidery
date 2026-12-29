import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import {
  AiProviderError,
  createEmptyProject,
  decodeProject,
  detectDesignFile,
  encodeProject,
  newId,
  PROJECT_SCHEMA_VERSION,
  redactAiSecrets,
  refreshManifest,
  summarizeProject,
  validateAiProviderRequest,
  type AiGenerationRequest,
  type AiGenerationResult,
  type ColorBlock,
  type NameBatchEntry,
  type ProjectSnapshot,
  type Stitch,
} from '@aemb/core';
import {
  ExportService,
  StitchPlanService,
  VerificationService,
  importSvgDesign,
  metricsFromPlan,
  type ExportFilePort,
} from '../src/application/index';
import { buildSimplifyPreview } from '../src/application/SimplifyService';
import { saveNameBatch } from '../src/application/SaveNameBatch';
import { imageServiceId } from '../src/application/ai/openAiEndpoints';
import {
  buildAiProviderStatuses,
  createAiProviderById,
  type AiProviderCredentials,
} from '../src/application/ai/providerFactory';
import {
  loadStoredAiCredentials,
  mergeEnvCredentials,
  saveStoredAiCredentials,
  type StoredAiCredentials,
} from './ai-provider/credentials';
import { listAiModels, resolveAiKey } from './ai-provider/modelList';
import {
  EngineSidecarScheduler,
  buildDigitizeResponse,
  engineCapabilitiesFromDescriptor,
  normalizeSidecarGeneratePayload,
  registerEngineSidecarIpc,
  resolveEngineSidecarLaunch,
  toHostEngineError,
  unavailableEngineCapabilities,
} from './engine-sidecar/index';
import type {
  AiCancelResult,
  AiConfigurePayload,
  AiGeneratePayload,
  AiModelListPayload,
  AiProviderConfigStatus,
  AppInfo,
  DigitizePayload,
  DigitizeResponse,
  ExportDstPayload,
  ExportReportPayload,
  ExportResultDto,
  RawMachineExportPayload,
  EncodedImage,
  ImportSvgPayload,
  ImportSvgResult,
  NewProjectOptions,
  OpenProjectResult,
  PickedFile,
  RecentEntry,
  RecoveryEntry,
  SaveProjectResult,
  SaveReportResult,
  SimplifyPreviewPayload,
  SimplifyPreviewResult,
} from '../src/shared/contracts';

const isDev = Boolean(process.env.AEMB_DEV_URL);
const smokeDir = process.env.AEMB_SMOKE_DIR;
let aiCredentials: AiProviderCredentials = {};
let storedAiCredentials: StoredAiCredentials = {};
const activeAiJobs = new Map<string, { controller: AbortController; supportsCancellation: boolean }>();
let mainWindow: BrowserWindow | null = null;
let forceClose = false;

/**
 * Single production engine host: one Rust sidecar, no engine selection and no
 * Builtin fallback. All digitize/quality/simplify requests share this scheduler.
 */
const engineSidecar = new EngineSidecarScheduler({
  launch: () =>
    resolveEngineSidecarLaunch({
      appPath: app.getAppPath(),
      resourcesPath: process.resourcesPath,
      isPackaged: app.isPackaged,
      bundledDir: __dirname,
      cwd: process.cwd(),
    }),
  onProgress: (event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.webContents.isDestroyed()) continue;
      win.webContents.send('engine:sidecar:progress', event);
      win.webContents.send('engine:progress', event.progress);
    }
  },
  onLog: (line) => {
    if (isDev) console.warn(`[aemb-engine] ${line}`);
  },
});

const simplifyMeasureCache = new Map<string, ReturnType<typeof metricsFromPlan>>();

async function engineCapabilitiesForUi() {
  try {
    const health = await engineSidecar.health();
    return engineCapabilitiesFromDescriptor(health.capabilities);
  } catch (error) {
    return unavailableEngineCapabilities(error instanceof Error ? error.message : String(error));
  }
}

async function measureSimplifyWithSidecar(input: {
  design: DigitizePayload['design'];
  embroidery: DigitizePayload['embroidery'];
}): Promise<ReturnType<typeof metricsFromPlan>> {
  const normalized = normalizeSidecarGeneratePayload(input);
  const key = `${normalized.inputDigest}:${input.design.objects.length}:${input.embroidery.threadPalette.length}`;
  const cached = simplifyMeasureCache.get(key);
  if (cached) return cached;
  const generated = await engineSidecar.generate(normalized);
  const metrics = metricsFromPlan(
    generated.plan,
    input.design.objects.length,
    input.embroidery.threadPalette.length,
  );
  simplifyMeasureCache.set(key, metrics);
  if (simplifyMeasureCache.size > 16) {
    const oldest = simplifyMeasureCache.keys().next().value;
    if (oldest !== undefined) simplifyMeasureCache.delete(oldest);
  }
  return metrics;
}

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
    const entries = parsed
      .filter(
        (entry): entry is RecentEntry =>
          Boolean(entry) &&
          typeof entry === 'object' &&
          typeof (entry as RecentEntry).filePath === 'string' &&
          typeof (entry as RecentEntry).name === 'string' &&
          typeof (entry as RecentEntry).modifiedAt === 'string',
      )
      .slice(0, 12);
    return Promise.all(
      entries.map(async (entry) => {
        try {
          await fsp.access(entry.filePath);
          return { ...entry, missing: false };
        } catch {
          return { ...entry, missing: true };
        }
      }),
    );
  } catch {
    return [];
  }
}

async function pushRecent(filePath: string, project: ProjectSnapshot): Promise<void> {
  // The project has already been decoded or written successfully at this point.
  try {
    const existing = await readRecent();
    const entry: RecentEntry = {
      filePath,
      name: project.manifest.name,
      modifiedAt: new Date().toISOString(),
      ...summarizeProject(project),
    };
    const next = [entry, ...existing.filter((item) => item.filePath !== filePath)].slice(0, 12);
    await fsp.mkdir(path.dirname(recentFilePath()), { recursive: true });
    await fsp.writeFile(recentFilePath(), JSON.stringify(next, null, 2), 'utf8');
  } catch {
    console.warn('无法更新最近项目列表。');
  }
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

function aiConfigStatus(): AiProviderConfigStatus {
  return buildAiProviderStatuses(aiCredentials);
}

function aiConfigured(): boolean {
  return aiConfigStatus().providers.some((provider) => !provider.synthetic && provider.configured);
}

const nodeExportFiles: ExportFilePort = {
  chooseSavePath: async (suggestedName: string): Promise<string | null> => {
    const extension = suggestedName.includes('.') ? suggestedName.split('.').pop()!.toLowerCase() : '';
    const isDst = extension === 'dst';
    const result = await dialog.showSaveDialog({
      title: extension === 'zip' ? '导出批量姓名贴' : isDst ? '导出 Tajima DST' : '导出原始机器文件',
      defaultPath: suggestedName,
      filters: extension
        ? [{ name: extension === 'zip' ? 'ZIP 压缩包' : isDst ? 'Tajima DST' : `${extension.toUpperCase()} 原始机器文件`, extensions: [extension] }]
        : [{ name: '所有文件', extensions: ['*'] }],
    });
    return result.canceled || !result.filePath ? null : result.filePath;
  },
  readBytes: async (target: string) => new Uint8Array(await fsp.readFile(target)),
  writeFile: async (target: string, data: Uint8Array | string) => {
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, data);
  },
  exists: async (target: string) => {
    try {
      await fsp.access(target);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  },
  copyFile: async (source: string, target: string) => {
    await fsp.copyFile(source, target);
  },
  rename: async (from: string, to: string) => {
    await fsp.rename(from, to);
  },
  remove: async (target: string) => {
    await fsp.rm(target, { force: true });
  },
};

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
  ipcMain.handle('app:info', async (): Promise<AppInfo> => ({
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node ?? '',
    platform: process.platform,
    aiConfigured: aiConfigured(),
    aiModel: aiConfigStatus().defaultModelId ?? null,
    engine: await engineCapabilitiesForUi(),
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
      filters: [{ name: 'DaDaStitch 项目', extensions: ['aemb'] }],
      properties: ['openFile'],
    });
    const filePath = result.filePaths[0];
    if (result.canceled || !filePath) return null;
    const bytes = await fsp.readFile(filePath);
    const loaded = decodeProject(new Uint8Array(bytes));
    await pushRecent(filePath, loaded.project);
    return { project: loaded.project, filePath, warnings: loaded.warnings };
  });

  ipcMain.handle('project:openPath', async (_event, filePath: string): Promise<OpenProjectResult> => {
    if (typeof filePath !== 'string' || !filePath.toLowerCase().endsWith('.aemb')) {
      throw new Error('Only .aemb project files can be opened.');
    }
    const bytes = await fsp.readFile(filePath);
    const loaded = decodeProject(new Uint8Array(bytes));
    await pushRecent(filePath, loaded.project);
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
          filters: [{ name: 'DaDaStitch 项目', extensions: ['aemb'] }],
        });
        if (result.canceled || !result.filePath) return { saved: false, filePath: null, warnings: [] };
        target = result.filePath.toLowerCase().endsWith('.aemb') ? result.filePath : `${result.filePath}.aemb`;
      }
      const bytes = encodeProject(project);
      await atomicWrite(target, bytes);
      await pushRecent(target, project);
      return { saved: true, filePath: target, warnings: [] };
    },
  );

  ipcMain.handle('project:recent', async (): Promise<RecentEntry[]> => readRecent());

  ipcMain.handle('project:removeRecent', async (_event, filePath: string): Promise<RecentEntry[]> => {
    const next = (await readRecent()).filter((entry) => entry.filePath !== filePath);
    await fsp.writeFile(recentFilePath(), JSON.stringify(next, null, 2), 'utf8');
    return next;
  });

  ipcMain.handle('design:pickDesignFile', async (): Promise<PickedFile | null> => {
    const result = await dialog.showOpenDialog({
      title: '导入文件',
      filters: [
        { name: '设计文件（图片 / SVG / 刺绣文件）', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'svg', 'dst', 'pes', 'pec', 'exp', 'jef'] },
      ],
      properties: ['openFile'],
    });
    const filePath = result.filePaths[0];
    if (result.canceled || !filePath) return null;
    const bytes = await fsp.readFile(filePath);
    if (bytes.length > 90_000_000) throw new Error('文件过大（上限约 90 MB），请先缩小文件。');
    const fileName = path.basename(filePath);
    const detection = detectDesignFile(fileName, new Uint8Array(bytes));
    if (detection.kind === 'image') {
      if (bytes.length > 45_000_000) throw new Error('图片文件过大（上限约 45 MB），请先缩小图片。');
      return {
        kind: 'image',
        fileName,
        mime: detection.mime,
        dataBase64: bytes.toString('base64'),
      };
    }
    if (detection.kind === 'svg') {
      return { kind: 'svg', fileName, text: bytes.toString('utf8') };
    }
    if (detection.kind === 'embroidery') {
      return { kind: 'embroidery', fileName, format: detection.format, dataBase64: bytes.toString('base64') };
    }
    throw new Error('未识别的文件格式。支持 PNG/JPEG/WebP/BMP、SVG、DST、PES、PEC、EXP、JEF。');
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
    return importSvgDesign(payload);
  });

  ipcMain.handle('design:pickImageSource', async (): Promise<EncodedImage | null> => {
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
    return {
      fileName: path.basename(filePath),
      mime,
      dataBase64: bytes.toString('base64'),
    };
  });

  ipcMain.handle('ai:config', async (): Promise<AiProviderConfigStatus> => aiConfigStatus());
  ipcMain.handle('ai:listModels', (_event, payload: AiModelListPayload) => listAiModels(payload, aiCredentials));

  ipcMain.handle('ai:configure', async (_event, payload: AiConfigurePayload): Promise<AiProviderConfigStatus> => {
    if (payload?.providerId !== 'openai-image') throw new Error('请选择图片模型。');
    const endpoint = typeof payload.endpoint === 'string' ? payload.endpoint.trim() : '';
    const model = typeof payload.model === 'string' ? payload.model.trim() : '';
    if (!endpoint || !model) throw new Error('AI Provider 配置需要 endpoint 和 model。');
    const apiKey = resolveAiKey(payload, storedAiCredentials);
    const next: StoredAiCredentials = {
      ...storedAiCredentials,
      defaultProviderId: payload.providerId,
      openaiImage: {
        endpoint,
        model,
        ...(apiKey ? { apiKey } : {}),
      },
    };
    // This writes only safeStorage-encrypted bytes; the key is never returned or logged.
    await saveStoredAiCredentials(next);
    storedAiCredentials = next;
    aiCredentials = mergeEnvCredentials(storedAiCredentials);
    return aiConfigStatus();
  });

  ipcMain.handle('ai:generate', async (_event, payload: AiGeneratePayload): Promise<AiGenerationResult> => {
    const requestId = payload?.requestId;
    const request = payload?.request as AiGenerationRequest;
    if (!requestId || !request || typeof request.prompt !== 'string' || !request.prompt.trim()) {
      throw new Error('AI 生成请求缺少 requestId 或 prompt。');
    }
    let provider;
    try {
      provider = createAiProviderById(request.providerId, aiCredentials);
      if (request.modelId !== aiCredentials.openaiImage?.model) throw new Error('图片模型已更改，请重新提交。');
      const expected = request.providerParameters?.serviceId;
      if (expected && expected !== imageServiceId(aiCredentials.openaiImage!.endpoint)) {
        throw new Error('[service-changed:final] 图片服务地址已更改，请检查设置后重新提交。');
      }
    } catch (error) {
      throw new Error(redactAiSecrets(error instanceof Error ? error.message : String(error)));
    }
    const validation = validateAiProviderRequest(provider, request);
    if (!validation.ok) {
      throw new Error(validation.issues.map((issue) => `[${issue.code}] ${issue.message}`).join('；'));
    }
    activeAiJobs.get(requestId)?.controller.abort(new Error('AI generation superseded'));
    const controller = new AbortController();
    activeAiJobs.set(requestId, { controller, supportsCancellation: provider.capabilities.supportsCancellation });
    try {
      return await provider.generate(request, { signal: controller.signal, timeoutMs: 120_000 });
    } catch (error) {
      if (error instanceof AiProviderError) {
        // Electron serializes only the message of an error thrown by an IPC handler.
        throw new Error(`[${error.code}:${error.retryable ? 'retry' : 'final'}] ${redactAiSecrets(error.message)}`);
      }
      if (controller.signal.aborted) throw abortError('AI generation cancelled');
      throw new Error(redactAiSecrets(error instanceof Error ? error.message : String(error)));
    } finally {
      if (activeAiJobs.get(requestId)?.controller === controller) activeAiJobs.delete(requestId);
    }
  });

  ipcMain.handle('ai:cancel', async (_event, requestId?: string): Promise<AiCancelResult> => {
    if (requestId) {
      const job = activeAiJobs.get(requestId);
      if (!job) return { cancelled: false, reason: '任务已经结束或不存在。' };
      if (!job.supportsCancellation) {
        return { cancelled: false, reason: '当前 Provider 不支持取消，远端任务可能继续执行。' };
      }
      job.controller.abort(new Error('AI generation cancelled'));
      activeAiJobs.delete(requestId);
      return { cancelled: true };
    }
    let cancelled = false;
    for (const [id, job] of activeAiJobs) {
      if (!job.supportsCancellation) continue;
      job.controller.abort(new Error('AI generation cancelled'));
      activeAiJobs.delete(id);
      cancelled = true;
    }
    return cancelled ? { cancelled: true } : { cancelled: false, reason: '没有可取消的任务。' };
  });

  ipcMain.handle('engine:capabilities', async () => engineCapabilitiesForUi());
  registerEngineSidecarIpc(ipcMain, engineSidecar, normalizeSidecarGeneratePayload);

  ipcMain.handle('engine:digitize', async (event, payload: DigitizePayload): Promise<DigitizeResponse> => {
    if (payload?.objectIds && payload.objectIds.length > 0) {
      throw new Error('当前单引擎仅支持完整制版，不支持 objectIds 局部对象生成。');
    }
    try {
      const normalized = normalizeSidecarGeneratePayload(payload);
      const generated = await engineSidecar.generate(normalized);
      const response = buildDigitizeResponse(payload, normalized, generated.plan, generated.run);
      if (!event.sender.isDestroyed()) event.sender.send('engine:progress', 1);
      return response;
    } catch (error) {
      throw toHostEngineError(error);
    }
  });

  ipcMain.handle('engine:simplifyPreview', async (_event, payload: SimplifyPreviewPayload): Promise<SimplifyPreviewResult> => {
    try {
      return await buildSimplifyPreview(payload, measureSimplifyWithSidecar);
    } catch (error) {
      throw toHostEngineError(error);
    }
  });

  ipcMain.handle('engine:cancel', async (): Promise<void> => {
    await engineSidecar.cancelActive();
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
        engine?: { id: string; version: string };
        checkDeterminism: boolean;
        determinismRerun?: import('@aemb/core').QualityDeterminismRerun;
        expectedFingerprint?: string;
        machineAreaMm?: { width: number; height: number };
        hoop?: { id: string; name: string; widthMm: number; heightMm: number };
        planId?: string;
        inputDigest?: string;
      },
    ) => {
      let determinismRerun = input.determinismRerun;
      const rawMachinePlan = input.engine?.id === 'machine-import';
      if (input.checkDeterminism && !rawMachinePlan && input.embroidery.objects.length > 0 && !determinismRerun) {
        try {
          const normalized = normalizeSidecarGeneratePayload({
            design: input.design,
            embroidery: input.embroidery,
          });
          const generated = await engineSidecar.generate(normalized);
          determinismRerun = {
            stitches: generated.plan.stitches,
            fingerprint: generated.plan.inputDigest,
            engine: generated.plan.engine,
          };
        } catch (error) {
          throw toHostEngineError(error);
        }
      }
      return VerificationService.check({ ...input, ...(determinismRerun ? { determinismRerun } : {}) });
    },
  );

  ipcMain.handle('export:dst', async (_event, payload: ExportDstPayload): Promise<ExportResultDto> => {
    const finalDocument = StitchPlanService.finalDocument(payload.project) ?? payload.finalDocument;
    if (!finalDocument) throw new Error('导出需要 FinalStitchDocument（基础计划 + 针迹编辑层重放结果）。');
    const service = new ExportService({ files: nodeExportFiles });
    const outcome = await service.exportDstFile({
      project: payload.project,
      plan: payload.plan,
      quality: payload.quality,
      finalDocument,
      suggestedName: assertName(payload.name, 'embroidery'),
      savePath: smokeDir && process.env.AEMB_SMOKE_FLOW === 'full'
        ? path.join(smokeDir, (payload.plan?.engine.id === 'trial-crop' ? 'trial-' : 'sample-') + Date.now() + '.dst')
        : payload.savePath,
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
  });

  ipcMain.handle('export:rawMachine', async (_event, payload: RawMachineExportPayload): Promise<ExportResultDto> => {
    const finalDocument = StitchPlanService.finalDocument(payload.project);
    if (!finalDocument) throw new Error('导出原始机器文件需要 FinalStitchDocument。');
    const service = new ExportService({ files: nodeExportFiles });
    const outcome = await service.exportRawMachineFile({
      project: payload.project,
      plan: payload.plan,
      finalDocument,
      suggestedName: assertName(payload.name, 'embroidery'),
      savePath: payload.savePath,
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
  });

  ipcMain.handle('export:name-batch', async (event, entries: NameBatchEntry[]): Promise<SaveReportResult> => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('请从批量姓名贴窗口导出。');
    }
    return saveNameBatch(entries, nodeExportFiles);
  });

  async function savePrintedPage(event: Electron.IpcMainInvokeEvent, kind: 'order' | 'proof', name?: string): Promise<SaveReportResult> {
    const owner = mainWindow;
    const proof = kind === 'proof';
    const label = proof ? '客户签样单' : '生产工单';
    if (!owner || event.sender !== owner.webContents || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('请从' + label + '窗口保存 PDF。');
    }
    const suggested = proof ? '客户签样单.pdf' : assertName(name, '刺绣').replace(/[\\/:*?"<>|]/g, '_') + '-生产工单.pdf';
    const result = smokeDir && process.env.AEMB_SMOKE_FLOW === 'full'
      ? { canceled: false, filePath: path.join(smokeDir, kind + '.pdf') }
      : await dialog.showSaveDialog(owner, {
        title: '保存' + label, defaultPath: suggested, filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
    if (result.canceled || !result.filePath) return { saved: false, filePath: null };
    if (path.extname(result.filePath).toLowerCase() !== '.pdf') throw new Error('请选择 PDF 文件名。');
    const visible = () => event.sender.executeJavaScript(proof
      ? '!!document.querySelector("[data-testid=customer-proof]:not([inert] *) [data-testid=proof-page]")'
      : '!!document.querySelector("[data-testid=production-order]:not([inert] *)")');
    if (!await visible()) throw new Error('请重新打开' + label + '。');
    const order = await event.sender.printToPDF({ printBackground: false, preferCSSPageSize: true, pageSize: 'A4' });
    if (!await visible()) throw new Error('预览已关闭，请重新打开' + label + '。');
    await atomicWrite(result.filePath, order);
    return { saved: true, filePath: result.filePath };
  }
  ipcMain.handle('export:order-pdf', (event, name: string) => savePrintedPage(event, 'order', name));
  ipcMain.handle('export:proof-pdf', event => savePrintedPage(event, 'proof'));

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
          label: '使用帮助',
          click: () => send('help'),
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
    backgroundColor: '#FBF7EF',
    show: false,
    autoHideMenuBar: true,
    title: 'DaDaStitch（哒哒）',
    icon: app.isPackaged ? undefined : path.join(__dirname, '..', 'build', 'icon-256.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: !smokeDir,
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

  const query = process.env.AEMB_MODE ? `?mode=${encodeURIComponent(process.env.AEMB_MODE)}` : '';
  if (isDev) {
    await win.loadURL(`${process.env.AEMB_DEV_URL}${query}`);
  } else {
    await win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { search: query.replace(/^\?/, '') });
  }

  if (smokeDir) {
    const shoot = async (name: string) => {
      // Wait until Chromium has painted the new view, even when the test window is covered.
      await win.webContents.executeJavaScript(`new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`);
      const image = await win.webContents.capturePage();
      await fsp.mkdir(smokeDir, { recursive: true });
      const target = path.join(smokeDir, `${name}-${Date.now()}.png`);
      await fsp.writeFile(target, image.toPNG());
      console.log(`SMOKE_SCREENSHOT=${target}`);
    };
    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    const find = async (selector: string, click = false) => {
      const deadline = Date.now() + 30000;
      do {
        const ready = await win.webContents.executeJavaScript(`(() => {
          const element = document.querySelector(${JSON.stringify(selector)});
          if (!element || element.disabled) return false;
          if (${click}) element.click();
          return true;
        })()`);
        if (ready) { await wait(300); return; }
        await wait(120);
      } while (Date.now() < deadline);
      throw new Error('Timed out waiting for ' + selector);
    };
    try {
      await wait(1200);
      await shoot(process.env.AEMB_MODE ?? 'home');
      if (process.env.AEMB_SMOKE_FLOW === 'full') {
        await find('[data-testid=home-local-example]', true);
        await find('[data-testid=sample-surface]');
        await shoot('trial');
        await find('[data-testid=import-primary-action]', true);
        await find('[data-testid=workflow-quality]');
        await find('[data-testid=view-thread][aria-selected=true]');
        const layout = await win.webContents.executeJavaScript(`({
          width: innerWidth, height: innerHeight, scale: devicePixelRatio,
          center: document.querySelector('.studio-center').clientWidth
        })`);
        if (layout.center < layout.width * .6) throw new Error('Insufficient canvas width');
        await shoot('editor');
        await find('[data-testid=workflow-quality]', true);
        await find('[data-testid=density-toggle]', true);
        await find('[data-testid=trial-open]', true);
        await find('[data-testid=trial-export]', true);
        await find('[data-testid=trial-saved]');
        await shoot('swatch');
        await find('[data-testid=trial-close]', true);
        await find('[data-testid=open-export-modal]', true);
        await find('[data-testid=export-dst-button]', true);
        await find('.export-result-card.is-ok');
        await shoot('export');
        await find('[data-testid=preview-order]', true);
        await find('[data-testid=production-order]');
        await shoot('order');
        await find('[data-testid=save-order]', true);
        await find('[data-testid=order-saved]');
        await fsp.writeFile(path.join(smokeDir, 'layout.json'), JSON.stringify(layout));
        console.log('SMOKE_READY=1');
      }
    } catch (error) {
      await shoot('failure');
      console.error(error);
      forceClose = true;
      app.exit(1);
      return;
    }
    forceClose = true;
    app.quit();
  }
}

app.whenReady().then(async () => {
  storedAiCredentials = await loadStoredAiCredentials();
  aiCredentials = mergeEnvCredentials(storedAiCredentials);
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
  for (const job of activeAiJobs.values()) job.controller.abort();
  engineSidecar.disposeNow();
});
