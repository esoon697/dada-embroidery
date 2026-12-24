/**
 * Isolated Electron entry proving renderer -> preload IPC -> main scheduler ->
 * Rust NDJSON sidecar -> canonical plan -> renderer roundtrip.
 *
 * The production UI now uses the same sidecar scheduler through
 * `engine:digitize`; this entry remains an isolated smoke harness.
 */
import { app, BrowserWindow, ipcMain } from 'electron';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  EngineSidecarScheduler,
  ENGINE_SIDECAR_CHANNELS,
  normalizeSidecarGeneratePayload,
  registerEngineSidecarIpc,
  resolveEngineSidecarLaunch,
} from './engine-sidecar/index';

let scheduler: EngineSidecarScheduler | null = null;
let mainWindow: BrowserWindow | null = null;

function createScheduler(): EngineSidecarScheduler {
  return new EngineSidecarScheduler({
    launch: () =>
      resolveEngineSidecarLaunch({
        appPath: app.getAppPath(),
        resourcesPath: process.resourcesPath,
        isPackaged: app.isPackaged,
        bundledDir: __dirname,
        cwd: process.cwd(),
      }),
    onProgress: (event) => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send(ENGINE_SIDECAR_CHANNELS.progress, event);
      }
    },
    onLog: (line) => console.warn(`[aemb-engine] ${line}`),
  });
}

async function runSmoke(win: BrowserWindow, engineHost: EngineSidecarScheduler): Promise<void> {
  const fixturePath = process.env.AEMB_ENGINE_POC_FIXTURE;
  const demoFixturePath = process.env.AEMB_ENGINE_POC_DEMO_FIXTURE;
  if (!fixturePath) throw new Error('AEMB_ENGINE_POC_FIXTURE is required in smoke mode.');
  if (!demoFixturePath) throw new Error('AEMB_ENGINE_POC_DEMO_FIXTURE is required in smoke mode.');
  const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as {
    input?: { design?: unknown; embroidery?: unknown };
  };
  const demoFixture = JSON.parse(readFileSync(demoFixturePath, 'utf8')) as {
    input?: { design?: unknown; embroidery?: unknown };
  };
  if (!fixture.input?.design || !fixture.input?.embroidery) {
    throw new Error('PoC fixture must contain input.design and input.embroidery.');
  }
  if (!demoFixture.input?.design || !demoFixture.input?.embroidery) {
    throw new Error('Demo fixture must contain input.design and input.embroidery.');
  }
  const payload = {
    design: fixture.input.design,
    embroidery: fixture.input.embroidery,
    requestId: 'poc_f1_roundtrip',
  };
  const demoPayload = {
    design: demoFixture.input.design,
    embroidery: demoFixture.input.embroidery,
    requestId: 'poc_demo_roundtrip',
  };
  const expression = `(async () => {
    const api = window.aemb && window.aemb.engine && window.aemb.engine.sidecar;
    if (!api) return { ok: false, reason: 'sidecar API missing from preload' };
    const progress = [];
    const off = api.onProgress((event) => progress.push(event));
    const health = await api.health();
    const generated = await api.generate(${JSON.stringify(payload)});
    const demo = await api.demo(${JSON.stringify(demoPayload)});
    const unsupported = await api.demo(${JSON.stringify(payload)});
    const invalid = await api.generate({ design: {}, embroidery: {} });
    const cancel = await api.cancel();
    off();
    const ok = Boolean(
      health.ok &&
      health.data && health.data.implementation === 'production' &&
      Array.isArray(health.data.capabilities.stitchTypes) &&
      ['fill','tatami','satin','running','bean'].every((type) => health.data.capabilities.stitchTypes.includes(type)) &&
      generated.ok &&
      generated.plan.partial === false &&
      generated.plan.stitches.length > 0 &&
      generated.plan.statistics.normal > 0 &&
      generated.plan.diagnostics.every((item) => item.code !== 'engine-stub-no-stitches') &&
      generated.run.requestId === 'poc_f1_roundtrip' &&
      demo.ok &&
      demo.plan.partial === false &&
      demo.plan.stitches.length > 0 &&
      demo.plan.statistics.normal > 0 &&
      demo.plan.diagnostics.some((item) => item.code === 'demo-only-running-polyline') &&
      demo.run.requestId === 'poc_demo_roundtrip' &&
      unsupported && unsupported.ok === false && unsupported.error && unsupported.error.code === 'unsupported-feature' &&
      invalid && invalid.ok === false && invalid.error && invalid.error.code === 'invalid-input' &&
      progress.some((event) => event.requestId === 'poc_f1_roundtrip') &&
      progress.some((event) => event.requestId === 'poc_demo_roundtrip')
    );
    return { ok, health, generated, demo, unsupported, invalid, cancel, progressCount: progress.length };
  })()`;
  const result = (await win.webContents.executeJavaScript(expression, true)) as { ok?: boolean };
  console.log(`AEMB_ENGINE_POC_RESULT=${JSON.stringify(result)}`);
  await engineHost.shutdown().catch(() => undefined);
  app.exit(result.ok ? 0 : 1);
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 860,
    height: 520,
    show: false,
    title: 'AI Embroidery · Engine Sidecar PoC',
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
  return win;
}

app.whenReady().then(async () => {
  scheduler = createScheduler();
  registerEngineSidecarIpc(ipcMain, scheduler, normalizeSidecarGeneratePayload);
  const win = createWindow();

  const smoke = process.env.AEMB_ENGINE_POC_SMOKE === '1';
  if (smoke) {
    const timeout = setTimeout(() => {
      console.error('AEMB_ENGINE_POC_RESULT={"ok":false,"reason":"timeout"}');
      app.exit(2);
    }, 30_000);
    try {
      const html =
        '<!doctype html><html><head><meta charset="utf-8"><title>Engine Sidecar PoC</title></head><body><pre id="out">AI Embroidery · aemb-engine sidecar PoC</pre></body></html>';
      await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      await runSmoke(win, scheduler);
      clearTimeout(timeout);
    } catch (error) {
      clearTimeout(timeout);
      console.error(`AEMB_ENGINE_POC_RESULT=${JSON.stringify({ ok: false, reason: (error as Error).message })}`);
      app.exit(1);
    }
    return;
  }

  win.once('ready-to-show', () => win.show());
  const html =
    '<!doctype html><html><head><meta charset="utf-8"><title>Engine Sidecar PoC</title></head><body style="font-family:sans-serif;padding:24px"><h1>AI Embroidery · aemb-engine</h1><p>P5.6 production basic stitch engine (running / fill / tatami / satin / bean + underlay) with the explicit running demo endpoint. Use <code>npm run test:engine-poc</code> for the automated IPC roundtrip.</p></body></html>';
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  scheduler?.disposeNow();
});
