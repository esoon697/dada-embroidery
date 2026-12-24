// After npm run build, run node scripts/run-electron.mjs scripts/raster-electron-smoke.cjs
// Exercise the real sandboxed preload, file IPC, file:// worker bundle and React import flow.
const { app, dialog, nativeImage } = require('electron');
const { mkdtempSync, writeFileSync, statSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

const profile = mkdtempSync(join(tmpdir(), 'aemb-raster-'));
app.setPath('userData', profile);
delete process.env.AEMB_DEV_URL;
delete process.env.AEMB_SMOKE_DIR;
delete process.env.AEMB_MODE;

dialog.showOpenDialog = async () => {
  const file = join(profile, 'regions.png');
  const pixels = Buffer.alloc(512 * 512 * 4, 255);
  for (let y = 100; y < 400; y++) {
    for (let x = 56; x < 456; x++) {
      pixels.writeUInt32LE(x < 256 ? 0xffcc2222 : 0xff1565c0, (512 * y + x) * 4);
    }
  }
  writeFileSync(file, nativeImage.createFromBitmap(pixels, { width: 512, height: 512 }).toPNG());
  return { canceled: false, filePaths: [file] };
};

const savedProject = join(profile, 'regions.aemb');
dialog.showSaveDialog = async () => ({ canceled: false, filePath: savedProject });

app.once('browser-window-created', (_, win) => {
  win.show = () => {};
  const page = win.webContents;
  const evaluate = expression => page.executeJavaScript(expression);
  const waitFor = async expression => {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(expression)) return;
      await sleep(100);
    }
    throw new Error('Timed out waiting for ' + expression + '\n' + await evaluate('document.body.innerText.slice(-450)'));
  };
  page.once('did-finish-load', async () => {
    try {
      await waitFor(`!!document.querySelector('[data-testid="home-start-import"]')`);
      await evaluate(`document.querySelector('[data-testid="home-start-import"]').click()`);
      await waitFor(`document.querySelector('.creation-preview-caption')?.innerText === '2 个对象 · 2 色'`);
      await waitFor(`!!document.querySelector('[data-testid=sample-surface]') && document.querySelector('[data-testid=import-primary-action]')?.disabled === false`);
      await evaluate(`document.querySelector('[data-testid="import-primary-action"]').click()`);
      await waitFor(`document.querySelectorAll('.studio-object-row').length === 2`);
      await waitFor(`document.querySelector('[data-testid=workflow-quality]')?.disabled === false`);
      await evaluate(`document.querySelector('button[aria-label="保存项目"]').click()`);
      await waitFor(`document.querySelector('.project-switch-copy')?.innerText.includes('已保存')`);
      if (!statSync(savedProject).size) throw Error('Empty project');
      await evaluate(`document.querySelector('[data-testid=project-menu-button]').click()`);
      await waitFor(`!!document.querySelector('.project-menu')`);
      await evaluate(`[...document.querySelectorAll('.project-menu button')].find(el => el.textContent.trim() === '关闭项目').click()`);
      await waitFor(`!!document.querySelector('.home-gallery .home-thumb-img')`);
      await evaluate(`document.querySelector('.home-gallery .home-thumb-img').closest('button').click()`);
      await waitFor(`document.querySelectorAll('.studio-object-row').length === 2 && document.querySelector('[data-testid=workflow-quality]')?.disabled === false`);
      console.log('[ok] Electron PNG import, worker preview, automatic production plan, project save and reopen');
      app.exit(0);
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  });
});
setTimeout(() => {
  console.error('Electron raster smoke timed out');
  app.exit(1);
}, 35000);
require('../apps/desktop/dist-electron/main.js');
