import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, shell } from 'electron';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import {
  BuiltinDigitizerAdapter,
  createAsset,
  createEmptyProject,
  createHttpDesignProvider,
  createSyntheticDesignProvider,
  decodeDst,
  decodeProject,
  encodeProject,
  importSvg,
  newId,
  parseDstHeader,
  rasterToObjects,
  refreshManifest,
  rgbToHex,
  runQualityChecks,
  type AiDesignRequest,
  type ColorBlock,
  type DigitizeRequest,
  type ProjectSnapshot,
  type RgbaImage,
  type Stitch,
} from '@aemb/core';
import type {
  AiGenerateResult,
  AppInfo,
  ExportDstPayload,
  ExportReportPayload,
  ImportImageResult,
  ImportSvgPayload,
  ImportSvgResult,
  NewProjectOptions,
  OpenProjectResult,
  RecentEntry,
  SaveProjectResult,
  SaveReportResult,
  DigitizePayload,
  DigitizeResponse,
  ExportResultDto,
} from '../src/shared/contracts';

const isDev = Boolean(process.env.AEMB_DEV_URL);
const smokeDir = process.env.AEMB_SMOKE_DIR;
const engine = new BuiltinDigitizerAdapter();
let activeController: AbortController | null = null;
let mainWindow: BrowserWindow | null = null;

function recentFilePath(): string {
  return path.join(app.getPath('userData'), 'recent-projects.json');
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
  const temp = path.join(directory, `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
  const handle = await fsp.open(temp, 'w');
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await fsp.copyFile(target, `${target}.bak`);
  } catch {
    // First save: nothing to back up.
  }
  await fsp.rename(temp, target);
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

  ipcMain.handle(
    'design:pickImage',
    async (_event, canvasWidthMm: number, canvasHeightMm: number): Promise<ImportImageResult | null> => {
      const result = await dialog.showOpenDialog({
        title: '导入位图并转矢量',
        filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }],
        properties: ['openFile'],
      });
      const filePath = result.filePaths[0];
      if (result.canceled || !filePath) return null;
      const image = nativeImage.createFromPath(filePath);
      if (image.isEmpty()) throw new Error('无法读取图片，请选择 PNG 或 JPEG 文件。');
      const size = image.getSize();
      const bitmap = image.toBitmap();
      const raster: RgbaImage = {
        width: size.width,
        height: size.height,
        data: bgraToRgba(bitmap),
      };
      const bytes = await fsp.readFile(filePath);
      const mime = filePath.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
      const asset = createAsset({
        kind: 'import-image',
        mime,
        dataBase64: bytes.toString('base64'),
        widthPx: size.width,
        heightPx: size.height,
        fileName: path.basename(filePath),
      });
      const traced = rasterToObjects(raster, {
        assetId: asset.id,
        canvasWidthMm: Math.max(20, Number(canvasWidthMm) || 120),
        canvasHeightMm: Math.max(20, Number(canvasHeightMm) || 120),
        maxColors: 8,
      });
      return {
        objects: traced.objects,
        warnings: traced.warnings,
        assetId: asset.id,
        widthPx: size.width,
        heightPx: size.height,
        asset,
        palette: traced.quantized.palette.map((color) => rgbToHex(color)),
      };
    },
  );

  ipcMain.handle('ai:generate', async (_event, request: AiDesignRequest): Promise<AiGenerateResult> => {
    const provider = createAiProvider();
    if (typeof request?.prompt !== 'string' || !request.prompt.trim()) {
      throw new Error('请先描述想要的设计。');
    }
    const result = await provider.generate(request);
    const imported = importSvg(result.svg, {
      canvasWidthMm: Math.max(20, Number(request.canvas?.widthMm) || 120),
      canvasHeightMm: Math.max(20, Number(request.canvas?.heightMm) || 120),
      fallbackColors: result.palette.length > 0 ? result.palette : undefined,
    });
    return { result, objects: imported.objects, warnings: imported.warnings };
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
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    try {
      const run = await engine.generate(request, {
        signal: controller.signal,
        onProgress: (value) => {
          if (!event.sender.isDestroyed()) event.sender.send('engine:progress', value);
        },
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
  });

  ipcMain.handle('engine:cancel', async (): Promise<void> => {
    engine.cancel();
    activeController?.abort();
    activeController = null;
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
        machineAreaMm?: { width: number; height: number };
      },
    ) =>
      runQualityChecks({
        design: input.design,
        embroidery: input.embroidery,
        stitches: input.stitches,
        colorBlocks: input.colorBlocks,
        checkDeterminism: input.checkDeterminism,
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
    const decoded = decodeDst(readBack);
    const header = decoded.header ?? parseDstHeader(readBack);
    const decodedNormals = decoded.stitches.filter((stitch) => stitch.kind === 'normal').length;
    const verification = [
      `文件头名称：${header?.name || '(empty)'}`,
      `文件头针数：${header?.stitchCount ?? 'n/a'}`,
      `回读针迹：${decodedNormals}（导出 ${exported.stitchCount}）`,
      `回读色块换色：${header?.colorChanges ?? 'n/a'}`,
      `文件字节：${readBack.length}`,
    ];
    return {
      saved: true,
      filePath: target,
      bytes: readBack.length,
      stitchCount: exported.stitchCount,
      verified: decodedNormals === exported.stitchCount || decodedNormals === exported.stitchCount - 1,
      verification,
      warnings: exported.warnings,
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
});
