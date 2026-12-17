/**
 * Headless Chrome UI smoke test for the browser-preview host (unified editor).
 *
 * Exercises: blank project + AI chat candidates → direct use; starter project;
 * direct image import (auto-trace, no adopt modal) with quick toolbar; color sync
 * shape↔thread; shape/thread/stitch views; inline generate + auto QC + playback;
 * color edit → stale plan lock → update in place; machine preview overlay; export
 * modal; Ctrl+E/Esc; legacy-surface absence and no console errors.
 *
 * Usage: node scripts/ui-smoke.mjs [url]
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const URL_TARGET = process.argv[2] ?? 'http://127.0.0.1:5173/';
const OUT_DIR = resolve('.smoke');
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
mkdirSync(join(OUT_DIR, 'downloads'), { recursive: true });

const profileDir = mkdtempSync(join(tmpdir(), 'aemb-smoke-'));
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--remote-debugging-pipe',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    '--window-size=1440,940',
    `--user-data-dir=${profileDir}`,
    'about:blank',
  ],
  { stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] },
);

let stderr = '';
chrome.stderr.on('data', (chunk) => {
  stderr += chunk.toString();
});
chrome.on('exit', (code, signal) => {
  if (code !== 0 && signal !== 'SIGTERM') {
    console.error(`[chrome exit] code=${code} signal=${signal}\n${stderr.slice(-2000)}`);
  }
});

const toChrome = chrome.stdio[3];
const fromChrome = chrome.stdio[4];
let nextId = 1;
const pending = new Map();
const events = [];
let buffer = '';

fromChrome.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  let index = buffer.indexOf('\0');
  while (index !== -1) {
    const raw = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    index = buffer.indexOf('\0');
    if (!raw) continue;
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      continue;
    }
    if (message.id && pending.has(message.id)) {
      const { resolve: done, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(`${message.error.message} (${message.error.code})`));
      else done(message.result ?? {});
    } else if (message.method) {
      events.push(message);
      if (message.method === 'Page.javascriptDialogOpening' && message.sessionId) {
        send('Page.handleJavaScriptDialog', { accept: true }, message.sessionId).catch(() => undefined);
      }
    }
  }
});

function send(method, params = {}, sessionId) {
  const id = nextId++;
  const payload = { id, method, params };
  if (sessionId) payload.sessionId = sessionId;
  return new Promise((resolvePromise, reject) => {
    pending.set(id, { resolve: resolvePromise, reject });
    toChrome.write(`${JSON.stringify(payload)}\0`);
  });
}

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const consoleErrors = [];
const exceptions = [];

async function evalInPage(sessionId, expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (result.exceptionDetails) throw new Error(`page eval failed: ${result.exceptionDetails.text ?? 'unknown'}`);
  return result.result?.value;
}

async function shot(sessionId, name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, sessionId);
  writeFileSync(join(OUT_DIR, `${name}.png`), Buffer.from(data, 'base64'));
  console.log(`[shot] ${name}.png`);
}

async function clickByText(sessionId, text) {
  return evalInPage(
    sessionId,
    `(() => { const b = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(text)} || el.textContent.includes(${JSON.stringify(text)})); if (!b || b.disabled) return false; b.click(); return true; })()`,
  );
}

async function clickRightTab(sessionId, label) {
  return evalInPage(
    sessionId,
    `(() => { const b = [...document.querySelectorAll('.studio-rail-tabs--right button')].find(el => el.textContent.includes(${JSON.stringify(label)})); if (!b) return false; b.click(); return true; })()`,
  );
}

async function clickLeftTab(sessionId, label) {
  return evalInPage(
    sessionId,
    `(() => { const b = [...document.querySelectorAll('.studio-rail--left .studio-rail-tab')].find(el => el.textContent.includes(${JSON.stringify(label)})); if (!b) return false; b.click(); return true; })()`,
  );
}

async function mouseClickAt(sessionId, x, y, clickCount = 1) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount }, sessionId);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount }, sessionId);
}

async function mouseDragBetween(sessionId, from, to) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 }, sessionId);
  for (let step = 1; step <= 4; step += 1) {
    const t = step / 4;
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
      button: 'left',
      buttons: 1,
    }, sessionId);
    await sleep(30);
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 }, sessionId);
}

async function waitFor(sessionId, expression, timeoutMs = 20000, label = expression) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await evalInPage(sessionId, expression);
    if (value) return value;
    await sleep(200);
  }
  throw new Error(`timeout waiting for ${label}`);
}

async function main() {
  const { targetInfos } = await send('Target.getTargets');
  const page = targetInfos.find((target) => target.type === 'page');
  if (!page) throw new Error('no page target');
  const { sessionId } = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true });

  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('Log.enable', {}, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 940, deviceScaleFactor: 1, mobile: false }, sessionId);
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: join(OUT_DIR, 'downloads'), eventsEnabled: true });

  await send('Page.navigate', { url: URL_TARGET }, sessionId);
  await sleep(2500);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const text = await evalInPage(sessionId, 'document.body ? document.body.innerText : ""');
    if (typeof text === 'string' && text.includes('AI Embroidery')) break;
    await sleep(300);
  }
  await shot(sessionId, '01-launcher');

  const report = { steps: [] };
  async function step(name, fn) {
    try {
      const detail = await fn();
      report.steps.push({ name, ok: true, detail });
      console.log(`[ok] ${name}${detail ? ` — ${String(detail).slice(0, 150)}` : ''}`);
    } catch (error) {
      report.steps.push({ name, ok: false, error: String(error?.message ?? error) });
      console.log(`[fail] ${name} — ${error?.message ?? error}`);
    }
  }

  await step('launcher describes one editor canvas and three views', async () => {
    const text = await evalInPage(sessionId, 'document.body.innerText');
    const nav = await evalInPage(sessionId, `document.querySelectorAll('.sidebar, nav.nav, .nav-item').length`);
    if (!text.includes('一个画布，三种视图')) throw new Error('launcher unified-editor copy missing');
    if (!text.includes('新建示例项目') || !text.includes('空白画布')) throw new Error('launcher project buttons missing');
    if (text.includes('四步流程') || text.includes('两个工作区')) throw new Error('stale multi-workspace copy present');
    if (nav !== 0) throw new Error(`legacy navigation nodes: ${nav}`);
    return 'unified copy + no module navigation';
  });

  await step('blank project: empty editor -> AI candidates -> direct use enters shape editing without adopt modal', async () => {
    await clickByText(sessionId, '空白画布');
    await waitFor(sessionId, `!!document.querySelector('.studio-workspace--unified') && !!document.querySelector('.studio-empty--artwork')`, 10000, 'blank unified editor');
    const shell = await evalInPage(
      sessionId,
      `(() => ({
        viewTabs: [...document.querySelectorAll('[data-testid^="view-"]')].map(el => el.innerText.trim()),
        leftTabs: [...document.querySelectorAll('.studio-rail--left .studio-rail-tab')].map(el => el.innerText.replace(/\\s+/g, ' ').trim()),
        workspaceSwitch: document.querySelectorAll('.studio-workspace-switch').length,
        title: document.querySelector('.studio-topbar-title')?.innerText.replace(/\\s+/g, ' ').trim() ?? '',
      }))()`,
    );
    if (JSON.stringify(shell.viewTabs) !== JSON.stringify(['形状', '绣线', '针迹线'])) throw new Error('view tabs mismatch: ' + JSON.stringify(shell.viewTabs));
    if (shell.leftTabs.length !== 4) throw new Error('expected object/source/sequence/thread left tabs: ' + JSON.stringify(shell.leftTabs));
    if (shell.workspaceSwitch !== 0) throw new Error('old pattern/digitize workspace switch still present');
    await shot(sessionId, '02a-blank-unified-editor');

    await evalInPage(sessionId, `(() => { const b = [...document.querySelectorAll('.studio-empty--artwork button')].find(el => el.innerText.includes('AI 生成图案')); if (b) b.click(); })()`);
    await waitFor(sessionId, `!!document.querySelector('.studio-ai-panel textarea')`, 4000, 'AI composer');
    await evalInPage(
      sessionId,
      `(() => {
        const ta = document.querySelector('.studio-ai-composer textarea');
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(ta, '一朵玫瑰与心形徽章，扁平矢量刺绣风格，最多 4 色');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      })()`,
    );
    await sleep(350);
    const generated = await evalInPage(
      sessionId,
      `(() => { const b = [...document.querySelectorAll('.studio-ai-actions button')].find(el => el.innerText.includes('生成候选')); if (!b || b.disabled) return false; b.click(); return true; })()`,
    );
    if (!generated) throw new Error('AI generate button missing/disabled');
    try {
      await waitFor(sessionId, `document.querySelectorAll('.studio-candidate-card').length > 0`, 30000, 'AI candidate cards');
    } catch (error) {
      const diagnostic = await evalInPage(
        sessionId,
        `(() => ({
          prompt: document.querySelector('.studio-ai-composer textarea')?.value ?? '',
          buttons: [...document.querySelectorAll('.studio-ai-actions button')].map(el => ({ text: el.innerText.trim(), disabled: el.disabled })),
          toasts: [...document.querySelectorAll('.toast')].map(el => el.innerText.replace(/\\s+/g, ' ').trim()),
          panel: document.querySelector('.studio-ai-panel')?.innerText.replace(/\\s+/g, ' ').slice(-400) ?? '',
        }))()`,
      );
      throw new Error(`${error.message} :: ${JSON.stringify(diagnostic)}`);
    }
    await waitFor(sessionId, `[...document.querySelectorAll('.studio-candidate-card img')].some(img => img.src.startsWith('data:image/svg+xml'))`, 30000, 'AI candidate thumbnails');
    const cards = await evalInPage(
      sessionId,
      `(() => ({
        cards: document.querySelectorAll('.studio-candidate-card').length,
        thumbs: [...document.querySelectorAll('.studio-candidate-card img')].filter(img => img.src.startsWith('data:image/svg+xml')).length,
      }))()`,
    );
    if (cards.cards < 1 || cards.thumbs < 1) throw new Error('AI candidates missing visual thumbnails');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="ai-candidate-adopt"]')`, 10000, 'AI candidate adopt button');
    await evalInPage(sessionId, `document.querySelector('[data-testid="ai-candidate-adopt"]')?.click()`);
    await waitFor(sessionId, `!!document.querySelector('[data-testid="artwork-adopt-button"]')`, 5000, 'artwork adopt button after AI candidate adoption');
    const cta = await evalInPage(
      sessionId,
      `(() => ({
        cta: document.querySelector('[data-testid="artwork-adopt-button"]')?.innerText ?? '',
        ctaEnabled: !!document.querySelector('[data-testid="artwork-adopt-button"]') && !document.querySelector('[data-testid="artwork-adopt-button"]').disabled,
      }))()`,
    );
    if (!cta.ctaEnabled || !cta.cta.includes('使用此方案')) throw new Error('direct-use CTA missing: ' + JSON.stringify(cta));
    await shot(sessionId, '02b-ai-candidates');

    // Phase 4: branch from the selected candidate and verify the persisted parent/child tree.
    const branchBase = await evalInPage(sessionId, `document.querySelectorAll('.studio-candidate-card').length`);
    await evalInPage(
      sessionId,
      `(() => {
        const ta = document.querySelector('.studio-ai-composer textarea');
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(ta, '在现有设计上增加一圈简洁边框，保持扁平刺绣风格');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      })()`,
    );
    await sleep(300);
    await evalInPage(sessionId, `(() => { const b = [...document.querySelectorAll('.studio-ai-actions button')].find(el => el.innerText.includes('继续生成候选')); if (b) b.click(); })()`);
    await waitFor(sessionId, `document.querySelectorAll('.studio-candidate-card').length > ${branchBase}`, 30000, 'branched AI candidates');
    await waitFor(sessionId, `[...document.querySelectorAll('.studio-candidate-card img')].filter(img => img.src.startsWith('data:image/svg+xml')).length > ${branchBase}`, 30000, 'branched AI thumbnails');
    const branch = await evalInPage(
      sessionId,
      `(() => ({
        cards: document.querySelectorAll('.studio-candidate-card').length,
        treeRows: document.querySelectorAll('.studio-ai-tree-row').length,
        parentShown: document.body.innerText.includes('父候选'),
        snapshotShown: !!document.querySelector('.studio-ai-snapshot'),
      }))()`,
    );
    if (branch.cards <= branchBase || branch.treeRows <= branchBase || !branch.parentShown) {
      throw new Error('AI branch tree missing: ' + JSON.stringify(branch));
    }
    await shot(sessionId, '02d-ai-branch');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="ai-candidate-adopt"]')`, 10000, 'branched candidate adopt button');
    await evalInPage(sessionId, `(() => { const buttons = [...document.querySelectorAll('[data-testid="ai-candidate-adopt"]')]; buttons[buttons.length - 1]?.click(); })()`);
    await sleep(400);

    await evalInPage(sessionId, `document.querySelector('[data-testid="artwork-adopt-button"]')?.click()`);
    await waitFor(
      sessionId,
      `(() => {
        const objects = document.querySelectorAll('.studio-object-row').length;
        const viewReady = !!document.querySelector('[data-testid="view-shape"]') && !document.querySelector('.studio-back-btn');
        const modal = !!document.querySelector('.studio-adopt-modal');
        const shapeSelected = document.querySelector('[data-testid="view-shape"]')?.getAttribute('aria-selected') === 'true';
        const objectsTab = [...document.querySelectorAll('.studio-rail--left .studio-rail-tab')].find(el => el.textContent.includes('对象'))?.getAttribute('aria-selected') === 'true';
        return objects > 0 && viewReady && !modal && shapeSelected && objectsTab;
      })()`,
      8000,
      'AI candidate directly added to canvas (no adopt modal, shape view, object list)',
    );
    const direct = await evalInPage(
      sessionId,
      `(() => ({
        objects: document.querySelectorAll('.studio-object-row').length,
        quickbar: !!document.querySelector('[data-testid="object-quickbar"]'),
        activeRows: document.querySelectorAll('.studio-object-row.is-active').length,
        modal: !!document.querySelector('.studio-adopt-modal'),
        propsTab: [...document.querySelectorAll('.studio-rail-tabs--right button')].some(el => el.textContent.includes('属性') && el.getAttribute('aria-selected') === 'true'),
        sourceTabs: document.querySelectorAll('.studio-rail--left .studio-rail-tab').length,
      }))()`,
    );
    if (direct.objects < 1 || direct.quickbar || direct.activeRows !== 0 || direct.modal || !direct.propsTab) {
      throw new Error('direct AI use should land in canvas with no preselection/quickbar: ' + JSON.stringify(direct));
    }
    await shot(sessionId, '02c-ai-direct-edit');
    // Close this throwaway project (confirm dialog auto-accepted) and return to the launcher.
    await evalInPage(sessionId, `document.querySelector('[data-testid="project-menu-button"]')?.click()`);
    await waitFor(sessionId, `!!document.querySelector('.project-menu')`, 2000, 'project menu');
    await clickByText(sessionId, '关闭项目并返回启动台');
    await waitFor(sessionId, `!!document.querySelector('.launcher')`, 8000, 'launcher after closing blank project');
    return `AI ${cards.cards} visual candidates -> direct use (${direct.objects} objects) -> no initial selection`;
  });

  await step('starter project opens unified editor with object/source/sequence/thread tabs and right inspector tabs', async () => {
    await clickByText(sessionId, '新建示例项目');
    await waitFor(sessionId, `!!document.querySelector('.studio-workspace--unified') && document.querySelectorAll('.studio-object-row').length > 0`, 12000, 'starter unified editor');
    const starter = await evalInPage(
      sessionId,
      `(() => ({
        views: [...document.querySelectorAll('[data-testid^="view-"]')].map(el => el.innerText.trim()),
        rightTabs: [...document.querySelectorAll('.studio-rail-tabs--right button')].map(el => el.innerText.replace(/\\s+/g, ' ').trim()),
        cta: document.querySelector('[data-testid="embroidery-primary-cta"]')?.innerText.trim() ?? '',
        quickbar: !!document.querySelector('[data-testid="object-quickbar"]'),
        activeRows: document.querySelectorAll('.studio-object-row.is-active').length,
        footer: [...document.querySelectorAll('.studio-canvas-footer .studio-view-toggle .studio-view-tab')].map(el => el.innerText.trim()),
        footerPlay: !!document.querySelector('[data-testid="player-play"]'),
        workspaceSwitch: document.querySelectorAll('.studio-workspace-switch').length,
        oldFlow: document.querySelectorAll('[data-testid^="flow-step-"]').length,
        legacy: !!document.querySelector('.editor-workbench, .verify-mode, .player-shell'),
      }))()`,
    );
    if (JSON.stringify(starter.views) !== JSON.stringify(['形状', '绣线', '针迹线'])) throw new Error('view tabs mismatch');
    const rightLabels = starter.rightTabs.map((text) => text.split(/\s+/)[0]);
    if (JSON.stringify(rightLabels) !== JSON.stringify(['属性', '针法', '工艺', '问题'])) throw new Error('right tabs mismatch: ' + JSON.stringify(starter.rightTabs));
    if (!starter.cta.includes('生成针迹')) throw new Error('missing generate CTA');
    if (starter.quickbar || starter.activeRows !== 0) throw new Error('initial project must not preselect an object or show the quick toolbar');
    if (JSON.stringify(starter.footer) !== JSON.stringify(['形状', '绣线', '针迹线'])) throw new Error('footer view tabs mismatch: ' + JSON.stringify(starter.footer));
    if (starter.footerPlay) throw new Error('play controls should wait for a plan');
    if (starter.workspaceSwitch !== 0 || starter.oldFlow !== 0 || starter.legacy) throw new Error('legacy navigation surface present');
    await shot(sessionId, '03-starter-unified-editor');
    return 'shape/thread/stitch in footer + object/source/sequence/thread + property/stitch/craft/issues; initial selection empty';
  });

  await step('quick toolbar follows the selected object position', async () => {
    const readGeometry = () =>
      evalInPage(
        sessionId,
        `(() => {
          const bar = document.querySelector('[data-testid="object-quickbar"]')?.getBoundingClientRect();
          const path = document.querySelector('svg.design-canvas path.design-object.is-selected');
          if (!bar || !path) return null;
          const bb = path.getBBox();
          const m = path.getScreenCTM();
          if (!m) return null;
          const xs = [bb.x, bb.x + bb.width].flatMap(x => [bb.y, bb.y + bb.height].map(y => m.a * x + m.c * y + m.e));
          const ys = [bb.x, bb.x + bb.width].flatMap(x => [bb.y, bb.y + bb.height].map(y => m.b * x + m.d * y + m.f));
          return {
            bar: { left: bar.left, top: bar.top, right: bar.right, bottom: bar.bottom },
            obj: { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) },
          };
        })()`,
      );
    const pickedHeart = await evalInPage(
      sessionId,
      `(() => { const b = [...document.querySelectorAll('.studio-object-main')].find(el => el.innerText.includes('心形主体')); if (!b) return false; b.click(); return true; })()`,
    );
    if (!pickedHeart) throw new Error('heart object row missing');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="object-quickbar"]')`, 3000, 'quickbar after selecting heart');
    await sleep(150);
    const first = await readGeometry();
    if (!first) throw new Error('quickbar or selected path missing for initial object');
    const clicked = await evalInPage(
      sessionId,
      `(() => { const b = [...document.querySelectorAll('.studio-object-main')].find(el => el.innerText.includes('蓝色圆点')); if (!b) return false; b.click(); return true; })()`,
    );
    if (!clicked) throw new Error('blue dot object row missing');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="object-quickbar"]')`, 3000, 'quickbar after selecting another object');
    await sleep(150);
    const second = await readGeometry();
    if (!second) throw new Error('quickbar or selected path missing after selection change');
    const proximity = (reading) => {
      const { bar, obj } = reading;
      const verticallyClear = bar.bottom <= obj.top + 2 || bar.top >= obj.bottom - 2;
      const horizontallyClear = bar.right <= obj.left + 2 || bar.left >= obj.right - 2;
      const horizontallyOverlaps = bar.right > obj.left && bar.left < obj.right;
      return (verticallyClear || horizontallyClear) && (verticallyClear ? horizontallyOverlaps || bar.right <= obj.left + 2 || bar.left >= obj.right - 2 : true);
    };
    if (!proximity(first) || !proximity(second)) throw new Error('quickbar is not anchored next to the selected object: ' + JSON.stringify({ first, second }));
    const moveX = Math.hypot(second.bar.left - first.bar.left, second.bar.top - first.bar.top);
    if (moveX < 20) throw new Error('quickbar did not move with the selected object: ' + moveX.toFixed(1));
    await shot(sessionId, '03b-quickbar-follows-object');
    return `toolbar moved ${moveX.toFixed(0)}px and stays adjacent to the selected shape`;
  });

  await step('unified import: bitmap opens the trace-preprocess dialog, then places directly into the canvas', async () => {
    const beforeRows = Number(await evalInPage(sessionId, `document.querySelectorAll('.studio-object-row').length`));
    await clickLeftTab(sessionId, '素材');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="artwork-add-source"]')`, 3000, 'source add button');
    await evalInPage(sessionId, `document.querySelector('[data-testid="artwork-add-source"]')?.click()`);
    await waitFor(sessionId, `!!document.querySelector('.studio-add-menu')`, 3000, 'add menu');
    const menu = await evalInPage(sessionId, `document.querySelector('.studio-add-menu')?.innerText ?? ''`);
    if (menu.includes('参考图')) throw new Error('redundant reference-image import entry still in menu');
    if (!menu.includes('导入文件') || !menu.includes('AI 生成图案')) throw new Error('unified import entries missing: ' + menu);
    if (menu.includes('导入图片') || menu.includes('导入 SVG')) throw new Error('old separate import entries still in menu: ' + menu);
    // Feed the unified browser picker a generated PNG; preprocessing must open BEFORE any object is added.
    await evalInPage(
      sessionId,
      `(() => {
        const c = document.createElement('canvas');
        c.width = 32;
        c.height = 32;
        const g = c.getContext('2d');
        g.fillStyle = '#cc2222';
        g.fillRect(0, 0, 32, 32);
        g.fillStyle = '#1565c0';
        g.fillRect(16, 16, 16, 16);
        window.__origPickDesignFile = window.aemb.design.pickDesignFile;
        window.aemb.design.pickDesignFile = async () => ({
          kind: 'image',
          fileName: 'smoke-image.png',
          mime: 'image/png',
          dataBase64: c.toDataURL('image/png').split(',')[1],
          widthPx: 32,
          heightPx: 32,
        });
        return true;
      })()`,
    );
    await evalInPage(sessionId, `document.querySelector('[data-testid="import-design-file-menu"]')?.click()`);
    await waitFor(sessionId, `!!document.querySelector('[data-testid="image-trace-modal"]')`, 5000, 'image trace preprocessing modal');
    await waitFor(
      sessionId,
      `(() => {
        const m = document.querySelector('[data-testid="image-trace-modal"]');
        const place = m ? [...m.querySelectorAll('button')].find(b => b.textContent.trim() === '置入') : null;
        return !!m && !!place && !place.disabled && !m.querySelector('.trace-preview-busy') && (m.querySelector('.trace-preview-counts')?.innerText.includes('个形状') ?? false);
      })()`,
      15000,
      'trace preview settled and Place enabled',
    );
    const modal = await evalInPage(
      sessionId,
      `(() => {
        const m = document.querySelector('[data-testid="image-trace-modal"]');
        const text = m?.innerText ?? '';
        return {
          role: m?.getAttribute('role'),
          hasPreview: !!m?.querySelector('.trace-preview-frame svg path'),
          hasControls: ['颜色', '宽度', '细节', '忽略杂点', '去除白色背景', '使用 Brother 绣线颜色', '细线绣成线条'].every(label => text.includes(label)),
          summary: m?.querySelector('.trace-preview-counts')?.innerText.replace(/\\s+/g, ' ').trim() ?? '',
          swatches: m?.querySelectorAll('.trace-palette-dot').length ?? 0,
          rowsBeforePlace: document.querySelectorAll('.studio-object-row').length,
        };
      })()`,
    );
    if (modal.role !== 'dialog' || !modal.hasPreview || !modal.hasControls || modal.swatches < 1) {
      throw new Error('image trace preprocessing dialog incomplete: ' + JSON.stringify(modal));
    }
    await shot(sessionId, '04a-image-trace-preprocess');
    const placed = await evalInPage(sessionId, `(() => { const m = document.querySelector('[data-testid="image-trace-modal"]'); const b = m ? [...m.querySelectorAll('button')].find(el => el.textContent.trim() === '置入') : null; if (!b || b.disabled) return false; b.click(); return true; })()`);
    if (!placed) throw new Error('Place button missing/disabled');
    try {
      await waitFor(
        sessionId,
        `(() => {
          const rows = document.querySelectorAll('.studio-object-row').length;
          const quickbar = !!document.querySelector('[data-testid="object-quickbar"]');
          const activeRows = document.querySelectorAll('.studio-object-row.is-active').length;
          const sourceMode = !!document.querySelector('.studio-back-btn');
          const modal = !!document.querySelector('.studio-adopt-modal, [data-testid="image-trace-modal"]');
          const objectsTab = [...document.querySelectorAll('.studio-rail--left .studio-rail-tab')].find(el => el.textContent.includes('对象'))?.getAttribute('aria-selected') === 'true';
          const shapeSelected = document.querySelector('[data-testid="view-shape"]')?.getAttribute('aria-selected') === 'true';
          return rows > ${beforeRows} && !quickbar && activeRows === 0 && !sourceMode && !modal && objectsTab && shapeSelected;
        })()`,
        15000,
        'image placed directly into canvas with no preselection',
      );
    } catch (error) {
      const diagnostic = await evalInPage(
        sessionId,
        `(() => ({
          rows: document.querySelectorAll('.studio-object-row').length,
          quickbar: !!document.querySelector('[data-testid="object-quickbar"]'),
          modal: !!document.querySelector('[data-testid="image-trace-modal"]'),
          sourceMode: !!document.querySelector('.studio-back-btn'),
          body: document.body.innerText.slice(0, 320),
        }))()`,
      );
      throw new Error(`${error.message} :: ${JSON.stringify(diagnostic)}`);
    }
    await evalInPage(sessionId, `document.querySelector('.studio-object-main')?.click()`);
    await waitFor(sessionId, `!!document.querySelector('[data-testid="object-quickbar"]')`, 3000, 'quickbar after user selects an object');
    const after = await evalInPage(
      sessionId,
      `(() => ({
        rows: document.querySelectorAll('.studio-object-row').length,
        colorSelect: !!document.querySelector('[aria-label="对象颜色（同步到绣线）"]'),
        stitchSelect: !!document.querySelector('[aria-label="针法类型"]'),
        modal: !!document.querySelector('.studio-adopt-modal, [data-testid="image-trace-modal"]'),
        sourceMode: !!document.querySelector('.studio-back-btn'),
        busyText: document.body.innerText.includes('正在重新计算候选'),
      }))()`,
    );
    if (after.rows <= beforeRows || !after.colorSelect || !after.stitchSelect || after.modal || after.sourceMode || after.busyText) {
      throw new Error('image place state unexpected: ' + JSON.stringify(after));
    }
    await evalInPage(sessionId, `(() => { window.aemb.design.pickDesignFile = window.__origPickDesignFile; delete window.__origPickDesignFile; })()`);
    await shot(sessionId, '04-image-direct-edit-quickbar');
    return `preprocess modal (${modal.summary}) -> objects ${beforeRows} -> ${after.rows}; quickbar visible`;
  });

  await step('quickbar color change syncs shape with embroidery thread', async () => {
    const target = await evalInPage(
      sessionId,
      `(() => {
        const sel = document.querySelector('[aria-label="对象颜色（同步到绣线）"]');
        if (!sel) return '';
        const next = sel.value === 'th_green' ? 'th_red' : 'th_green';
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, next);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return next;
      })()`,
    );
    if (!target) throw new Error('quickbar color select missing');
    await sleep(200);
    await clickRightTab(sessionId, '针法');
    await waitFor(sessionId, `!!document.querySelector('.studio-stitch-panel')`, 4000, 'stitch params panel');
    await sleep(150);
    const synced = await evalInPage(
      sessionId,
      `(() => {
        const selects = [...document.querySelectorAll('.studio-stitch-panel select')];
        const threadSelect = selects.find(s => [...s.options].some(o => o.value === ${JSON.stringify(target)}));
        return threadSelect ? threadSelect.value : '';
      })()`,
    );
    if (synced !== target) throw new Error(`shape color did not sync to embroidery thread (${target} vs ${synced})`);
    const swatch = await evalInPage(sessionId, `document.querySelector('.studio-quickbar .studio-quick-color')?.style.background ?? ''`);
    if (!swatch) throw new Error('quickbar color swatch missing');
    await shot(sessionId, '05-quickbar-color-synced');
    return `shape + thread synced to ${target}`;
  });

  await step('unified import: SVG goes straight to canvas; DST saves raw preview first, then explicit conversion adds editable paths', async () => {
    const rowsNow = () => evalInPage(sessionId, `document.querySelectorAll('.studio-object-row').length`);
    const before = await rowsNow();
    const openMenu = async () => {
      await clickLeftTab(sessionId, '素材');
      await waitFor(sessionId, `!!document.querySelector('[data-testid="artwork-add-source"]')`, 3000, 'source add button');
      await evalInPage(sessionId, `document.querySelector('[data-testid="artwork-add-source"]')?.click()`);
      await waitFor(sessionId, `!!document.querySelector('.studio-add-menu')`, 3000, 'add menu');
    };

    // SVG: recognized by its text signature and placed directly as vector objects.
    await openMenu();
    await evalInPage(
      sessionId,
      `(() => {
        window.__origPickDesignFile2 = window.aemb.design.pickDesignFile;
        window.aemb.design.pickDesignFile = async () => ({
          kind: 'svg',
          fileName: 'smoke-badge.svg',
          text: '<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="120mm" viewBox="0 0 120 120"><rect x="20" y="20" width="40" height="30" fill="#c62828"/><circle cx="80" cy="70" r="18" fill="#1565c0"/></svg>',
        });
        return true;
      })()`,
    );
    await evalInPage(sessionId, `document.querySelector('[data-testid="import-design-file-menu"]')?.click()`);
    await waitFor(
      sessionId,
      `(() => {
        const rows = document.querySelectorAll('.studio-object-row').length;
        const modal = !!document.querySelector('[data-testid="image-trace-modal"]');
        const objectsTab = [...document.querySelectorAll('.studio-rail--left .studio-rail-tab')].find(el => el.textContent.includes('对象'))?.getAttribute('aria-selected') === 'true';
        return rows >= ${before} + 2 && !modal && objectsTab;
      })()`,
      8000,
      'SVG direct import',
    );
    const afterSvg = await rowsNow();

    // DST: raw import only saves the original file + parsed stream and shows raw-stitch preview.
    await openMenu();
    const core = await import(pathToFileURL(resolve('packages/core/dist/index.js')).href);
    const dstBytes = core.encodeDst(
      [
        { x: 10, y: 10, kind: 'normal' },
        { x: 20, y: 10, kind: 'normal' },
        { x: 20, y: 20, kind: 'normal' },
        { x: 30, y: 20, kind: 'normal' },
        { x: 30, y: 20, kind: 'color-change' },
        { x: 35, y: 25, kind: 'normal' },
        { x: 45, y: 25, kind: 'normal' },
        { x: 45, y: 35, kind: 'normal' },
        { x: 45, y: 35, kind: 'end' },
      ],
      { name: 'SMOKE DST' },
    );
    const dstBase64 = Buffer.from(dstBytes).toString('base64');
    await evalInPage(
      sessionId,
      `(() => {
        window.aemb.design.pickDesignFile = async () => ({
          kind: 'embroidery',
          fileName: 'dst-smoke.dst',
          format: 'dst',
          dataBase64: ${JSON.stringify(dstBase64)},
        });
        return true;
      })()`,
    );
    await evalInPage(sessionId, `document.querySelector('[data-testid="import-design-file-menu"]')?.click()`);
    await waitFor(
      sessionId,
      `(() => {
        const modal = !!document.querySelector('[data-testid="image-trace-modal"]');
        const convert = !!document.querySelector('[data-testid="machine-convert-top-button"]');
        const rawPreview = !!document.querySelector('.studio-source-stage img[alt*="原始针迹"]');
        const activeSource = document.querySelector('.studio-target-bar--embroidery')?.innerText ?? '';
        const rawBadge = activeSource.includes('原始针迹已保存');
        return !modal && convert && rawPreview && rawBadge;
      })()`,
      10000,
      'DST raw import saved with raw-stitch preview (no auto conversion)',
    );
    await shot(sessionId, '04b-dst-raw-preview');
    // Explicit conversion is a separate operation; then adoption writes the editable paths.
    await evalInPage(sessionId, `document.querySelector('[data-testid="machine-convert-top-button"]')?.click()`);
    await waitFor(
      sessionId,
      `(() => {
        const adopt = document.querySelector('[data-testid="artwork-adopt-button"]');
        const convertedPreview = !!document.querySelector('svg[aria-label="机器文件转换对象预览"]');
        return !!adopt && !adopt.disabled && convertedPreview;
      })()`,
      10000,
      'DST explicit conversion produces editable candidate preview',
    );
    await shot(sessionId, '04c-dst-converted-candidate');
    await evalInPage(sessionId, `document.querySelector('[data-testid="artwork-adopt-button"]')?.click()`);
    await waitFor(
      sessionId,
      `(() => {
        const rows = document.querySelectorAll('.studio-object-row').length;
        const modal = !!document.querySelector('[data-testid="image-trace-modal"]');
        const openPaths = document.querySelectorAll('svg.design-canvas path.is-open-contour').length;
        const quickbar = !!document.querySelector('[data-testid="object-quickbar"]');
        const activeRows = document.querySelectorAll('.studio-object-row.is-active').length;
        const objectsTab = [...document.querySelectorAll('.studio-rail--left .studio-rail-tab')].find(el => el.textContent.includes('对象'))?.getAttribute('aria-selected') === 'true';
        return rows >= ${afterSvg} + 2 && openPaths >= 2 && !quickbar && activeRows === 0 && !modal && objectsTab;
      })()`,
      10000,
      'DST converted candidate adopted as open running paths (no preselection)',
    );
    await evalInPage(sessionId, `document.querySelector('.studio-object-main')?.click()`);
    await waitFor(sessionId, `!!document.querySelector('[data-testid="object-quickbar"]')`, 3000, 'quickbar after DST import object click');
    const afterDst = await evalInPage(
      sessionId,
      `(() => ({
        rows: document.querySelectorAll('.studio-object-row').length,
        openPaths: document.querySelectorAll('svg.design-canvas path.is-open-contour').length,
        selectedName: document.querySelector('[data-testid="object-quickbar"] .studio-quickbar-name')?.textContent ?? '',
        stitchValue: document.querySelector('[aria-label="针法类型"]')?.value ?? '',
        sourceModal: !!document.querySelector('[data-testid="image-trace-modal"]'),
      }))()`,
    );
    if (afterDst.sourceModal || afterDst.openPaths < 2 || afterDst.stitchValue !== 'running') {
      throw new Error('DST import result unexpected: ' + JSON.stringify(afterDst));
    }
    await evalInPage(sessionId, `(() => { window.aemb.design.pickDesignFile = window.__origPickDesignFile2; delete window.__origPickDesignFile2; })()`);
    await shot(sessionId, '04d-dst-adopted-open-runs');
    return `SVG +2 rows (${before} -> ${afterSvg}); DST raw preview -> explicit conversion -> +2 open running rows (-> ${afterDst.rows})`;
  });

  await step('material tab reopens source preview and returns to canvas without losing the selected object', async () => {
    await clickLeftTab(sessionId, '素材');
    await waitFor(sessionId, `!!document.querySelector('.studio-source-item')`, 3000, 'source list');
    const opened = await evalInPage(
      sessionId,
      `(() => { const b = [...document.querySelectorAll('.studio-source-item .studio-source-main')].find(el => el.innerText.includes('smoke-image.png')); if (!b) return false; b.click(); return true; })()`,
    );
    if (!opened) throw new Error('imported image source missing from materials tab');
    await waitFor(sessionId, `!!document.querySelector('.studio-back-btn') && document.body.innerText.includes('图片微调') && document.body.innerText.includes('重新描摹')`, 4000, 'source preview inspector');
    await sleep(500);
    const stable = await evalInPage(sessionId, `!!document.querySelector('.studio-back-btn') && !document.querySelector('.studio-quickbar')`);
    if (!stable) throw new Error('source preview was closed unexpectedly (panel-transition effect?)');
    await shot(sessionId, '05b-source-preview');
    await evalInPage(sessionId, `document.querySelector('.studio-back-btn')?.click()`);
    await waitFor(sessionId, `!document.querySelector('.studio-back-btn') && !!document.querySelector('[data-testid="view-shape"]') && !!document.querySelector('[data-testid="object-quickbar"]')`, 4000, 'back to shape view with selected object');
    return 'source preview stays open; back returns to shape + quickbar';
  });

  await step('one canvas: shape, woven-thread and stitch-line views keep identical canvas bounds and show clearly different content', async () => {
    await evalInPage(sessionId, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await waitFor(sessionId, `!document.querySelector('[data-testid="object-quickbar"]')`, 3000, 'no selection before view comparison');
    const readCanvas = () =>
      evalInPage(
        sessionId,
        `(() => {
          const r = document.querySelector('svg.design-canvas')?.getBoundingClientRect();
          const overlay = document.querySelector('[data-testid="stitch-overlay"]');
          const footer = document.querySelector('.studio-canvas-footer');
          return {
            rect: r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null,
            overlayStyle: overlay?.getAttribute('data-render-style') ?? null,
            hitTargets: document.querySelectorAll('svg.design-canvas path.design-object.is-hit-target').length,
            visibleShapes: [...document.querySelectorAll('svg.design-canvas path.design-object')].filter(el => !el.classList.contains('is-hit-target')).length,
            threadBodies: [...document.querySelectorAll('.stitch-overlay--thread path')].filter(el => el.getAttribute('stroke-width') === '0.43').length,
            linePaths: [...document.querySelectorAll('.stitch-overlay--lines path')].filter(el => el.getAttribute('vector-effect') === 'non-scaling-stroke' && el.getAttribute('stroke-width') === '1.1').length,
            needleDots: document.querySelectorAll('.stitch-overlay--lines circle').length,
            footer: !!footer,
            tabs: [...document.querySelectorAll('.studio-canvas-footer .studio-view-tab')].map(el => ({ label: el.innerText.trim(), active: el.getAttribute('aria-selected') === 'true' })),
            playerPlay: !!document.querySelector('[data-testid="player-play"]'),
          };
        })()`,
      );
    const sameRect = (a, b) => Boolean(a && b) && ['x', 'y', 'width', 'height'].every((key) => Math.abs(a[key] - b[key]) <= 0.6);

    const shapeState = await readCanvas();
    if (!shapeState.rect) throw new Error('shape canvas missing');
    if (shapeState.overlayStyle !== null) throw new Error('shape view should render flat shapes, not a stitch overlay');
    if (shapeState.visibleShapes < 1 || shapeState.hitTargets !== 0) throw new Error('shape view should show editable vector shapes: ' + JSON.stringify(shapeState));
    if (!shapeState.footer || shapeState.tabs.length !== 3) throw new Error('persistent view footer missing');
    if (shapeState.playerPlay) throw new Error('no plan yet: the footer should show a planning hint, not play controls');

    // First switch to Thread with no plan: planning starts automatically and the view stays Thread.
    await evalInPage(sessionId, `document.querySelector('[data-testid="view-thread"]')?.click()`);
    await waitFor(
      sessionId,
      `(document.querySelector('[data-testid="plan-status-chip"]')?.innerText ?? '').includes('针迹已同步') && document.querySelector('[data-testid="view-thread"]')?.getAttribute('aria-selected') === 'true' && !!document.querySelector('.stitch-overlay--thread')`,
      30000,
      'thread weave view after automatic planning',
    );
    await sleep(150);
    const threadState = await readCanvas();
    if (threadState.overlayStyle !== 'thread' || threadState.threadBodies < 1) throw new Error('thread view did not render woven thread overlay: ' + JSON.stringify(threadState));
    if (threadState.visibleShapes !== 0 || threadState.hitTargets < 1) throw new Error('thread view should hide flat shapes behind transparent hit targets');
    if (!sameRect(shapeState.rect, threadState.rect)) throw new Error('canvas rect changed between shape and thread views: ' + JSON.stringify({ shape: shapeState.rect, thread: threadState.rect }));
    if (!threadState.playerPlay) throw new Error('player controls missing after plan exists');
    await shot(sessionId, '05-thread-weave-view');

    // Stitch Lines: thin structural polylines + needle points, same canvas.
    await evalInPage(sessionId, `document.querySelector('[data-testid="view-stitch"]')?.click()`);
    await waitFor(sessionId, `document.querySelector('[data-testid="view-stitch"]')?.getAttribute('aria-selected') === 'true' && !!document.querySelector('.stitch-overlay--lines')`, 4000, 'stitch-lines view');
    await sleep(150);
    const linesState = await readCanvas();
    if (linesState.overlayStyle !== 'lines' || linesState.linePaths < 1 || linesState.needleDots < 1) throw new Error('stitch-lines view missing structural lines/needle dots: ' + JSON.stringify(linesState));
    if (!sameRect(shapeState.rect, linesState.rect)) throw new Error('canvas rect changed between shape and stitch-line views');
    if (linesState.threadBodies !== 0) throw new Error('stitch-lines view leaked woven-thread shading paths');
    await shot(sessionId, '06-stitch-lines-view');
    return `same canvas ${Math.round(shapeState.rect.width)}x${Math.round(shapeState.rect.height)} in shape / thread / stitch-lines; auto-planned on first Thread switch`;
  });

  await step('Lines mode edits real stitch points with stable IDs, drag, insert/delete and undo', async () => {
    await waitFor(
      sessionId,
      `!!document.querySelector('[data-testid="stitch-edit-panel"]') && !!document.querySelector('[data-testid="stitch-edit-overlay"]')`,
      5000,
      'stitch edit panel/overlay in Lines mode',
    );
    const point = await evalInPage(
      sessionId,
      `(() => {
        const candidates = [...document.querySelectorAll('[data-testid="stitch-edit-overlay"] .stitch-edit-point[data-kind="normal"]')];
        const el = candidates.find((node) => {
          const r = node.getBoundingClientRect();
          return r.width > 0 && r.x > 80 && r.y > 120 && r.x < window.innerWidth - 420 && r.y < window.innerHeight - 160;
        });
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { id: el.getAttribute('data-stitch-id'), x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })()`,
    );
    if (!point) throw new Error('no visible stitch edit point');
    await mouseClickAt(sessionId, point.x, point.y);
    await waitFor(
      sessionId,
      `!!document.querySelector('[data-testid="stitch-edit-overlay"] .stitch-edit-point.is-selected') && (document.querySelector('[data-testid="stitch-edit-panel"]')?.innerText ?? '').includes('已选针迹')`,
      3000,
      'stitch point selection',
    );
    await mouseDragBetween(sessionId, { x: point.x, y: point.y }, { x: point.x + 12, y: point.y + 8 });
    await waitFor(
      sessionId,
      `document.querySelectorAll('[data-testid="stitch-edit-panel"] .stitch-edit-op-list li').length === 1`,
      3000,
      'stitch move recorded as one operation',
    );
    await evalInPage(sessionId, `[...document.querySelectorAll('button')].find((el) => el.textContent.includes('撤销针迹编辑'))?.click()`);
    await waitFor(
      sessionId,
      `(document.querySelector('[data-testid="stitch-edit-panel"]')?.innerText ?? '').includes('尚无手工针迹编辑')`,
      3000,
      'stitch edit undo',
    );
    await evalInPage(sessionId, `document.querySelector('[data-testid="stitch-insert-after"]')?.click()`);
    await waitFor(
      sessionId,
      `document.querySelectorAll('[data-testid="stitch-edit-panel"] .stitch-edit-op-list li').length === 1 && (document.querySelector('[data-testid="stitch-edit-panel"]')?.innerText ?? '').includes('插入')`,
      3000,
      'stitch insert after selection',
    );
    await evalInPage(sessionId, `document.querySelector('[data-testid="stitch-delete-selected"]')?.click()`);
    await waitFor(
      sessionId,
      `document.querySelectorAll('[data-testid="stitch-edit-panel"] .stitch-edit-op-list li').length === 2`,
      3000,
      'inserted stitch delete',
    );
    await shot(sessionId, '06b-stitch-edit-lines');
    // Undo both operations so later export/simplify steps keep the original plan geometry.
    await evalInPage(sessionId, `[...document.querySelectorAll('button')].find((el) => el.textContent.includes('撤销针迹编辑'))?.click()`);
    await evalInPage(sessionId, `[...document.querySelectorAll('button')].find((el) => el.textContent.includes('撤销针迹编辑'))?.click()`);
    await waitFor(
      sessionId,
      `(document.querySelector('[data-testid="stitch-edit-panel"]')?.innerText ?? '').includes('尚无手工针迹编辑')`,
      3000,
      'stitch edits fully undone',
    );
    // Manual edits invalidate the bound quality report; return to the normal
    // inspector and explicitly re-run quality before later export steps.
    await evalInPage(sessionId, `document.querySelector('[data-testid="view-thread"]')?.click()`);
    await waitFor(sessionId, `!!document.querySelector('[data-testid="view-thread"][aria-selected="true"]')`, 3000, 'thread view after stitch edits');
    const qualityClicked = await clickByText(sessionId, '运行质检');
    if (qualityClicked) {
      await waitFor(
        sessionId,
        `(document.querySelector('.studio-rail-cta')?.innerText ?? '').includes('可导出 DST')`,
        20000,
        'quality re-run after stitch edits',
      );
    }
    await evalInPage(sessionId, `document.querySelector('[data-testid="view-stitch"]')?.click()`);
    await waitFor(sessionId, `!!document.querySelector('[data-testid="view-stitch"][aria-selected="true"]')`, 3000, 'stitch-lines view after quality re-run');
    return 'select stitch point -> drag move (1 op) -> undo -> insert after -> delete inserted -> undo all -> re-run quality';
  });

  await step('single stitch player: play/pause, speed and previous/next stop only; no separate machine-preview or extra controls', async () => {
    await clickRightTab(sessionId, '问题');
    await waitFor(sessionId, `!!document.querySelector('.studio-issues-panel')`, 5000, 'issues panel');
    await sleep(200);
    await shot(sessionId, '07-issues-panel');

    const ui = await evalInPage(
      sessionId,
      `(() => {
        const footer = document.querySelector('.studio-canvas-footer');
        const range = document.querySelector('[aria-label="针迹播放进度"]');
        const speed = document.querySelector('[aria-label="播放速度"]');
        const play = document.querySelector('[data-testid="player-play"]');
        const prev = document.querySelector('[data-testid="player-prev-stop"]');
        const next = document.querySelector('[data-testid="player-next-stop"]');
        return {
          footerText: footer?.innerText ?? '',
          rangeValue: range ? Number(range.value) : null,
          rangeMax: range ? Number(range.max) : null,
          playLabel: play?.getAttribute('aria-label') ?? '',
          prevDisabled: prev?.disabled ?? null,
          nextDisabled: next?.disabled ?? null,
          speedValue: speed?.value ?? '',
          speedOptions: speed ? [...speed.options].map(o => o.value) : [],
          speedCount: footer?.querySelectorAll('[aria-label="播放速度"]').length ?? 0,
          machineButtons: [...document.querySelectorAll('button')].filter(b => b.innerText.includes('机台预演')).length,
          machineDialog: !!document.querySelector('.studio-machine-dialog'),
          oldPlaybar: !!document.querySelector('.studio-playbar'),
        };
      })()`,
    );
    const forbidden = ['机台预演', '含打底', '停止', '重播', '+10', '-10', '连续段起点', '完整预览'];
    const leaked = forbidden.filter((text) => ui.footerText.includes(text));
    if (ui.machineButtons !== 0 || ui.machineDialog || ui.oldPlaybar) throw new Error('machine preview / old playbar surface still present: ' + JSON.stringify(ui));
    if (leaked.length > 0) throw new Error('extra simulation controls remain: ' + JSON.stringify({ leaked, footerText: ui.footerText }));
    if (ui.speedValue !== '1' || JSON.stringify(ui.speedOptions) !== JSON.stringify(['0.5', '1', '2', '4', '8', '16'])) throw new Error('speed selector mismatch: ' + JSON.stringify(ui));
    if (ui.playLabel !== '播放' || ui.prevDisabled !== false || ui.nextDisabled !== true) throw new Error('initial player state unexpected: ' + JSON.stringify(ui));
    const before = Number(ui.rangeValue);

    await evalInPage(sessionId, `window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }))`);
    await waitFor(sessionId, `document.querySelector('[data-testid="player-play"]')?.getAttribute('aria-label') === '暂停'`, 3000, 'Space starts playback');
    await sleep(380);
    const playingCursor = Number(await evalInPage(sessionId, `document.querySelector('[aria-label="针迹播放进度"]')?.value ?? '0'`));
    if (!(playingCursor > 0)) throw new Error(`cursor did not advance: ${before} -> ${playingCursor}`);
    await evalInPage(sessionId, `window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }))`);
    await waitFor(sessionId, `document.querySelector('[data-testid="player-play"]')?.getAttribute('aria-label') === '播放'`, 3000, 'Space pauses playback');
    const pausedAt = Number(await evalInPage(sessionId, `document.querySelector('[aria-label="针迹播放进度"]')?.value ?? '0'`));

    // Previous / Next Stop moves between colour/stop boundaries and pauses.
    await evalInPage(sessionId, `document.querySelector('[data-testid="player-next-stop"]')?.click()`);
    await waitFor(sessionId, `Number(document.querySelector('[aria-label="针迹播放进度"]')?.value ?? 0) > ${pausedAt}`, 3000, 'next stop jumps forward');
    const nextStopAt = Number(await evalInPage(sessionId, `document.querySelector('[aria-label="针迹播放进度"]')?.value ?? '0'`));
    await evalInPage(sessionId, `document.querySelector('[data-testid="player-prev-stop"]')?.click()`);
    await waitFor(sessionId, `Number(document.querySelector('[aria-label="针迹播放进度"]')?.value ?? 0) < ${nextStopAt}`, 3000, 'previous stop jumps backward');
    const prevStopAt = Number(await evalInPage(sessionId, `document.querySelector('[aria-label="针迹播放进度"]')?.value ?? '0'`));

    await evalInPage(
      sessionId,
      `(() => {
        const sel = document.querySelector('[aria-label="播放速度"]');
        if (!sel) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, '16');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`,
    );
    await waitFor(sessionId, `document.querySelector('[aria-label="播放速度"]')?.value === '16'`, 2000, 'speed changes to 16x');
    await shot(sessionId, '07b-compact-stitch-player');

    const stayed = await evalInPage(sessionId, `!!document.querySelector('.studio-workspace--unified') && document.querySelector('[data-testid="view-stitch"]')?.getAttribute('aria-selected') === 'true' && !document.querySelector('.verify-mode')`);
    if (!stayed) throw new Error('player left the unified editor');
    return `cursor ${before} -> ${playingCursor} -> paused ${pausedAt}; stops ${nextStopAt} / ${prevStopAt}; speed 16x; no machine-preview`;
  });

  await step('change color in shape view -> plan auto-refreshes in place and the thread/lines plan stays unlocked', async () => {
    const planIdExpression = `(() => { const rows = [...document.querySelectorAll('.studio-kv')]; const row = rows.find(el => el.firstElementChild?.textContent?.trim() === '计划'); return row?.querySelector('code')?.textContent?.trim() ?? ''; })()`;
    await clickRightTab(sessionId, '工艺');
    await waitFor(sessionId, `!!document.querySelector('.studio-workspace--unified') && (${planIdExpression}) !== ''`, 4000, 'craft panel with plan id');
    const beforePlanId = await evalInPage(sessionId, planIdExpression);
    await evalInPage(sessionId, `document.querySelector('[data-testid="view-shape"]')?.click()`);
    await waitFor(sessionId, `document.querySelector('[data-testid="view-shape"]')?.getAttribute('aria-selected') === 'true'`, 4000, 'shape view after stitch');
    if (!(await evalInPage(sessionId, `!!document.querySelector('[data-testid="object-quickbar"]')`))) {
      await clickLeftTab(sessionId, '对象');
      await waitFor(sessionId, `document.querySelectorAll('.studio-object-row').length > 0`, 3000, 'object rows');
      await evalInPage(sessionId, `document.querySelector('.studio-object-main')?.click()`);
      await waitFor(sessionId, `!!document.querySelector('[data-testid="object-quickbar"]')`, 3000, 'object quickbar after row click');
    }
    // Selecting an object switches the inspector to Properties; return to Craft to read the plan id.
    await clickRightTab(sessionId, '工艺');
    await waitFor(sessionId, `(${planIdExpression}) !== ''`, 3000, 'craft panel plan id after selection');
    const changed = await evalInPage(
      sessionId,
      `(() => {
        const sel = document.querySelector('[aria-label="对象颜色（同步到绣线）"]');
        if (!sel) return '';
        const current = sel.value;
        const option = [...sel.options].find(o => o.value !== current);
        if (!option) return '';
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, option.value);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return option.value;
      })()`,
    );
    if (!changed) throw new Error('quickbar color change failed');
    await waitFor(
      sessionId,
      `(() => {
        const chip = document.querySelector('[data-testid="plan-status-chip"]')?.innerText ?? '';
        const shape = document.querySelector('[data-testid="view-shape"]')?.getAttribute('aria-selected') === 'true';
        const busy = !!document.querySelector('.studio-cta-status');
        const nextPlanId = ${planIdExpression};
        return shape && !busy && chip.includes('针迹已同步') && nextPlanId !== '' && nextPlanId !== ${JSON.stringify(beforePlanId)};
      })()`,
      30000,
      'automatic plan refresh after color edit while staying in shape view',
    );
    await shot(sessionId, '08-auto-color-refresh');
    await evalInPage(sessionId, `document.querySelector('[data-testid="view-stitch"]')?.click()`);
    await waitFor(
      sessionId,
      `document.querySelector('[data-testid="view-stitch"]')?.getAttribute('aria-selected') === 'true' && !!document.querySelector('.stitch-overlay--lines') && !document.querySelector('.studio-canvas-lock-tag')`,
      5000,
      'updated stitch-lines view unlocked after automatic refresh',
    );
    const play = await evalInPage(
      sessionId,
      `(() => {
        const b = document.querySelector('[data-testid="player-play"]');
        return { disabled: b?.disabled ?? null, chip: document.querySelector('[data-testid="plan-status-chip"]')?.innerText ?? '' };
      })()`,
    );
    if (play.disabled !== false) throw new Error('playback should be unlocked after automatic refresh: ' + JSON.stringify(play));
    await shot(sessionId, '09-after-auto-color-refresh');
    return `color -> ${changed}; plan ${beforePlanId} -> refreshed automatically; player unlocked in stitch-lines view`;
  });

  await step('global export opens modal, exports current plan and closes back to stitch view', async () => {
    await evalInPage(sessionId, `document.querySelector('[data-testid="open-export-modal"]')?.click()`);
    await waitFor(sessionId, `!!document.querySelector('.export-modal')`, 4000, 'export modal');
    const modal = await evalInPage(
      sessionId,
      `(() => {
        const m = document.querySelector('.export-modal');
        const primary = m ? [...m.querySelectorAll('button')].find(el => el.textContent.trim().startsWith('导出 DST')) : null;
        return { role: m?.getAttribute('role'), aria: m?.getAttribute('aria-modal'), primaryDisabled: primary?.disabled ?? null, workspace: !!document.querySelector('.studio-workspace--unified') };
      })()`,
    );
    if (modal.role !== 'dialog' || modal.aria !== 'true') throw new Error('export modal semantics missing');
    if (!modal.workspace) throw new Error('export modal replaced editor');
    await shot(sessionId, '11-export-modal');
    if (modal.primaryDisabled === false) {
      await evalInPage(sessionId, `(() => { const m = document.querySelector('.export-modal'); const b = [...m.querySelectorAll('button')].find(el => el.textContent.trim().startsWith('导出 DST')); if (b && !b.disabled) b.click(); })()`);
      await waitFor(sessionId, `document.querySelector('.export-modal')?.innerText.includes('本次导出结果') ?? false`, 8000, 'export result card');
    }
    await shot(sessionId, '12-export-result');
    await evalInPage(sessionId, `document.querySelector('[aria-label="关闭导出弹窗"]')?.click()`);
    await waitFor(sessionId, `!document.querySelector('.export-modal')`, 4000, 'export modal closed');
    const after = await evalInPage(sessionId, `!!document.querySelector('.studio-workspace--unified') && document.querySelector('[data-testid="view-stitch"]')?.getAttribute('aria-selected') === 'true'`);
    if (!after) throw new Error('closing export did not return to stitch view');
    return `export primaryDisabled=${modal.primaryDisabled}`;
  });

  await step('Ctrl+E opens export modal; Escape closes it without view change', async () => {
    await evalInPage(sessionId, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', ctrlKey: true, bubbles: true }))`);
    await waitFor(sessionId, `!!document.querySelector('.export-modal')`, 3000, 'Ctrl+E export modal');
    await evalInPage(sessionId, `document.querySelector('.export-modal')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await waitFor(sessionId, `!document.querySelector('.export-modal')`, 3000, 'Escape closes export modal');
    return 'Ctrl+E -> modal; Esc -> closed';
  });

  await step('simplify design drawer: transparent mask, live canvas preview, atomic cancel and apply', async () => {
    await evalInPage(sessionId, `document.querySelector('[data-testid="view-shape"]')?.click()`);
    await waitFor(sessionId, `document.querySelector('[data-testid="view-shape"]')?.getAttribute('aria-selected') === 'true'`, 4000, 'shape view before simplify');
    if (!(await evalInPage(sessionId, `!!document.querySelector('[data-testid="object-quickbar"]')`))) {
      await clickLeftTab(sessionId, '对象');
      await waitFor(sessionId, `document.querySelectorAll('.studio-object-row').length > 0`, 3000, 'object rows before simplify');
      await evalInPage(sessionId, `document.querySelector('.studio-object-main')?.click()`);
      await waitFor(sessionId, `!!document.querySelector('[data-testid="object-quickbar"]')`, 3000, 'quickbar before simplify');
    }
    const colorOptionCount = () =>
      evalInPage(
        sessionId,
        `(() => {
          const sel = document.querySelector('[aria-label="对象颜色（同步到绣线）"]');
          return sel ? sel.options.length : 0;
        })()`,
      );
    const beforeThreads = await colorOptionCount();
    if (beforeThreads < 2) throw new Error(`expected multiple threads before simplify, got ${beforeThreads}`);

    const openDrawer = async () => {
      await evalInPage(sessionId, `document.querySelector('[data-testid="project-menu-button"]')?.click()`);
      await waitFor(sessionId, `!!document.querySelector('.project-menu')`, 2000, 'project menu for simplify');
      const opened = await clickByText(sessionId, '简化设计…');
      if (!opened) throw new Error('simplify menu item unavailable');
      await waitFor(sessionId, `!!document.querySelector('.simplify-drawer')`, 4000, 'simplify drawer');
    };
    const setThreshold = async (value) => {
      const setDraft = await evalInPage(
        sessionId,
        `(() => {
          const field = [...document.querySelectorAll('.simplify-drawer .field')].find(el => el.innerText.includes('RGB 距离阈值'));
          const input = field?.querySelector('input');
          if (!input) return false;
          input.focus();
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(input, ${JSON.stringify(String(value))});
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()`,
      );
      if (!setDraft) throw new Error('RGB threshold field missing');
      await sleep(140);
      await evalInPage(
        sessionId,
        `(() => {
          const field = [...document.querySelectorAll('.simplify-drawer .field')].find(el => el.innerText.includes('RGB 距离阈值'));
          field?.querySelector('input')?.blur();
        })()`,
      );
    };
    const waitLiveReady = () =>
      waitFor(
        sessionId,
        `(() => {
          const bar = document.querySelector('.simplify-live-bar');
          return !!bar && !bar.classList.contains('is-busy') && !bar.classList.contains('is-error') && bar.innerText.includes('已实时更新到画布');
        })()`,
        5000,
        'simplify live preview settled',
      );

    await openDrawer();
    await waitLiveReady();
    const layout = await evalInPage(
      sessionId,
      `(() => {
        const drawer = document.querySelector('.simplify-drawer');
        const backdrop = document.querySelector('.simplify-drawer-backdrop');
        const rect = drawer?.getBoundingClientRect();
        const style = backdrop ? getComputedStyle(backdrop) : null;
        return {
          rightAligned: !!rect && Math.abs(rect.right - window.innerWidth) < 2,
          width: rect?.width ?? 0,
          background: style?.backgroundColor ?? '',
          blur: style?.backdropFilter ?? '',
          previewButtons: [...(drawer?.querySelectorAll('button') ?? [])].filter(b => b.innerText.includes('生成预览')).length,
          hasStats: !!drawer?.querySelector('.simplify-preview--drawer .simplify-stats-table'),
          canvasVisibleBehind: !!document.querySelector('svg.design-canvas'),
        };
      })()`,
    );
    if (!layout.rightAligned || layout.width < 380) throw new Error('simplify drawer not docked right: ' + JSON.stringify(layout));
    if (layout.background !== 'rgba(0, 0, 0, 0)' || layout.blur !== 'none') throw new Error('simplify mask is not transparent: ' + JSON.stringify(layout));
    if (layout.previewButtons !== 0) throw new Error('manual preview button still present in simplify drawer');
    if (!layout.hasStats || !layout.canvasVisibleBehind) throw new Error('simplify stats or canvas behind drawer missing');

    await setThreshold(200);
    await waitLiveReady();
    await waitFor(
      sessionId,
      `(() => {
        const sel = document.querySelector('[aria-label="对象颜色（同步到绣线）"]');
        return !!sel && sel.options.length < ${beforeThreads};
      })()`,
      5000,
      'live simplification reflected on canvas project (thread options reduced)',
    );
    const liveThreads = await colorOptionCount();
    await shot(sessionId, '13-simplify-drawer-live');
    // Cancel restores the pre-drawer design and its thread palette.
    await evalInPage(sessionId, `(() => { const d = document.querySelector('.simplify-drawer'); const b = [...d.querySelectorAll('button')].find(el => el.textContent.trim() === '取消'); if (!b) return false; b.click(); return true; })()`);
    await waitFor(sessionId, `!document.querySelector('.simplify-drawer')`, 3000, 'simplify drawer cancelled');
    await waitFor(sessionId, `(() => { const sel = document.querySelector('[aria-label="对象颜色（同步到绣线）"]'); return !!sel && sel.options.length === ${beforeThreads}; })()`, 4000, 'base thread palette restored after cancel');

    // Reopen, change the same setting, and apply: one committed simplified design.
    await openDrawer();
    await waitLiveReady();
    await setThreshold(200);
    await waitLiveReady();
    await waitFor(sessionId, `(() => { const sel = document.querySelector('[aria-label="对象颜色（同步到绣线）"]'); return !!sel && sel.options.length < ${beforeThreads}; })()`, 5000, 'simplify preview ready before apply');
    const applied = await evalInPage(sessionId, `(() => { const d = document.querySelector('.simplify-drawer'); const b = [...d.querySelectorAll('button')].find(el => el.innerText.includes('应用简化并关闭')); if (!b || b.disabled) return false; b.click(); return true; })()`);
    if (!applied) throw new Error('apply simplify button missing/disabled');
    await waitFor(sessionId, `!document.querySelector('.simplify-drawer')`, 3000, 'simplify drawer applied and closed');
    await waitFor(sessionId, `(() => [...document.querySelectorAll('.toast')].some(el => el.innerText.includes('已应用设计简化')))()`, 5000, 'simplify applied toast');
    const finalThreads = await colorOptionCount();
    if (finalThreads >= beforeThreads) throw new Error(`applied simplification did not persist thread merge (${beforeThreads} -> ${finalThreads})`);
    await shot(sessionId, '14-after-simplify-apply');
    return `threads ${beforeThreads} -> live ${liveThreads} -> cancel ${beforeThreads} -> apply ${finalThreads}; drawer transparent right side, no preview button`;
  });

  await step('legacy multi-workspace / flow bar / verify mode / player shell are absent', async () => {
    const audit = await evalInPage(
      sessionId,
      `(() => ({
        workspaceSwitch: document.querySelectorAll('.studio-workspace-switch, [data-testid="workspace-artwork"], [data-testid="workspace-embroidery"]').length,
        flowSteps: document.querySelectorAll('[data-testid^="flow-step-"]').length,
        verify: !!document.querySelector('.verify-mode'),
        oldEditor: !!document.querySelector('.editor-workbench'),
        playerShell: !!document.querySelector('.player-shell'),
        oldNext: !!document.querySelector('[data-testid="next-best-action"]'),
      }))()`,
    );
    if (audit.workspaceSwitch || audit.flowSteps || audit.verify || audit.oldEditor || audit.playerShell || audit.oldNext) {
      throw new Error('legacy surface found: ' + JSON.stringify(audit));
    }
    return 'single unified editor surface';
  });

  await step('no console errors', async () => {
    const errors = events
      .filter((event) => event.method === 'Runtime.exceptionThrown')
      .map((event) => event.params?.exceptionDetails?.text ?? 'exception');
    const logErrors = events
      .filter((event) => event.method === 'Log.entryAdded' && event.params?.entry?.level === 'error')
      .map((event) => event.params.entry.text);
    consoleErrors.push(...logErrors);
    exceptions.push(...errors);
    if (errors.length > 0 || logErrors.length > 0) {
      throw new Error(`exceptions=${JSON.stringify(errors.slice(0, 3))} logErrors=${JSON.stringify(logErrors.slice(0, 3))}`);
    }
    return 'none';
  });

  writeFileSync(join(OUT_DIR, 'report.json'), JSON.stringify({ report, consoleErrors, exceptions }, null, 2));
  console.log('---');
  for (const entry of report.steps) {
    console.log(`${entry.ok ? 'PASS' : 'FAIL'} ${entry.name}${entry.ok ? '' : ` :: ${entry.error}`}`);
  }
  const failed = report.steps.filter((entry) => !entry.ok);
  await send('Browser.close').catch(() => undefined);
  await sleep(500);
  chrome.kill();
  try {
    rmSync(profileDir, { recursive: true, force: true });
  } catch {
    // ignore locked files
  }
  process.exit(failed.length > 0 ? 1 : 0);
}

main().catch(async (error) => {
  console.error('SMOKE FAILED:', error);
  console.error(stderr.slice(-1500));
  chrome.kill();
  process.exit(1);
});
