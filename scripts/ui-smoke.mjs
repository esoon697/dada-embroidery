/**
 * Headless Chrome UI smoke for the refactored editor:
 * home (project hub) → AI image generation → multi-turn edit → local remove background →
 * join canvas → embedded import → back/return → save/recent cards → copy/density checks.
 *
 * Usage: node scripts/ui-smoke.mjs [url]
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Start the local renderer for standalone runs. An explicit URL reuses a development server.
const server = process.argv[2] ? null : await (await import('vite')).createServer({
  root: 'apps/desktop', server: { host: '127.0.0.1', port: 5195, strictPort: false }
});
await server?.listen();
const URL_TARGET = process.argv[2] ?? server.resolvedUrls.local[0];
const OUT_DIR = resolve('.smoke');
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
mkdirSync(OUT_DIR, { recursive: true });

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

const toChrome = chrome.stdio[3];
const fromChrome = chrome.stdio[4];
let nextId = 1;
let acceptDialog = true;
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
        send('Page.handleJavaScriptDialog', { accept: acceptDialog }, message.sessionId).catch(() => undefined);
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

async function evalInPage(sessionId, expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (result.exceptionDetails) throw new Error(`page eval failed: ${result.exceptionDetails.text ?? 'unknown'}`);
  return result.result?.value;
}

// Capture the settled UI without waiting for spinners or long-running tasks.
async function settleMotion(sessionId) {
  await evalInPage(sessionId, `Promise.allSettled(document.getAnimations()
    .filter(a => a.playState === 'running' && a.effect.getComputedTiming().endTime <= 1000)
    .map(a => a.finished))`);
}

async function shot(sessionId, name) {
  await settleMotion(sessionId);
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, sessionId);
  writeFileSync(join(OUT_DIR, `${name}.png`), Buffer.from(data, 'base64'));
  console.log(`[shot] ${name}.png`);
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

async function clickSelector(sessionId, selector) {
  // startViewTransition commits on the next paint. Wait only for that commit,
  // so the next action can still exercise controls during the transition.
  return evalInPage(sessionId, `(async () => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el || el.disabled) return false;
    el.click();
    const start = performance.now();
    while (document.documentElement.matches('[data-switching]:not([data-live])')) {
      if (performance.now() - start > 4000) throw Error('tab update did not commit');
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    return true;
  })()`);
}

async function clickByText(sessionId, text) {
  return evalInPage(
    sessionId,
    `(() => { const b = [...document.querySelectorAll('button')].find(el => el.textContent.replace(/\\s+/g, ' ').trim().includes(${JSON.stringify(text)})); if (!b || b.disabled) return false; b.click(); return true; })()`,
  );
}

async function setValue(sessionId, selector, value) {
  return evalInPage(
    sessionId,
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`,
  );
}

async function drag(sessionId, selector, dx, dy, escape = false) {
  const pos = await evalInPage(sessionId, `(() => {
    const candidates = [...document.querySelectorAll(${JSON.stringify(selector)})].reverse();
    for (const el of candidates) {
      const r = el.getBoundingClientRect();
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      if (hit === el || (el.matches('svg.design-canvas') && el.contains(hit)) || (el.classList.contains('stitch-edit-point') && hit?.closest('.design-canvas'))) return { x, y };
    }
    return null;
  })()`);
  if (!pos) throw new Error('No visible target ' + selector);
  const mouse = (type, x, y) => send('Input.dispatchMouseEvent', {
    type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1,
  }, sessionId);
  await mouse('mousePressed', pos.x, pos.y);
  for (let i = 1; i <= 4; i++) await mouse('mouseMoved', pos.x + dx * i / 4, pos.y + dy * i / 4);
  await sleep(60);
  if (escape) await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, sessionId);
  await mouse('mouseReleased', pos.x + dx, pos.y + dy);
  await sleep(100);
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
  await send('Page.navigate', { url: URL_TARGET }, sessionId);

  const report = { steps: [] };
  async function step(name, fn) {
    try {
      const detail = await fn();
      report.steps.push({ name, ok: true, detail });
      console.log(`[ok] ${name}${detail ? ` — ${String(detail).slice(0, 160)}` : ''}`);
    } catch (error) {
      await shot(sessionId, 'fail-' + report.steps.length);
      report.steps.push({ name, ok: false, error: String(error?.message ?? error) });
      console.log(`[fail] ${name} — ${error?.message ?? error}`);
    }
  }

  await waitFor(sessionId, `!!document.querySelector('[data-testid="launcher"]')`, 15000, 'home');
  await waitFor(sessionId, `document.querySelectorAll('[data-testid="home-start-ai"]').length === 1`, 8000, 'home ready');
  await shot(sessionId, '01-home');
  await evalInPage(sessionId, `(() => {
    window.rasterRuns = [];
    window.sequenceRuns = [];
    window.Worker = class extends Worker {
      postMessage(data, ...args) {
        if (Array.isArray(data.rows) && data.paths instanceof Map) {
          this.sequence = { size:data.rows.length, terminated:false };
          window.sequenceRuns.push(this.sequence);
          if (window.holdSequence) return;
        }
        if (['inspect', 'trace', 'cutout'].includes(data.kind)) {
          const run = this.run = { kind: data.kind, start: performance.now(), ticks: 0 };
          window.rasterRuns.push(run);
          this.timer = setInterval(() => run.ticks++, 16);
          this.addEventListener('message', ({ data }) => {
            run.elapsed = Math.round(performance.now() - run.start);
            run.width = data.result?.widthPx;
            run.count = data.result?.objects?.length;
            run.colors = data.result?.options?.maxColors;
            run.sentOriginal = !!data.result?.asset?.dataBase64;
          }, { once: true });
        }
        super.postMessage(data, ...args);
      }
      terminate() {
        if (this.sequence) this.sequence.terminated = true;
        clearInterval(this.timer);
        if (this.run) this.run.terminated = true;
        super.terminate();
      }
    };
  })()`);

  const go = async id => {
    if (id === 'creation-tab-import' && await evalInPage(sessionId, "!!document.querySelector('[data-testid=tool-import]')")) id = 'tool-import';
    if (id === 'workflow-objects') id = 'view-shape';
    if (id === 'workflow-stitches') {
      await clickSelector(sessionId, '[data-testid=creation-back]');
      await waitFor(sessionId, "!!document.querySelector('[data-testid=view-stitch]')", 4000, 'canvas');
      await clickSelector(sessionId, '[data-testid=rail-sequence]');
      id = 'view-stitch';
    }
    if (!await clickSelector(sessionId, '[data-testid="' + id + '"]')) throw Error('unavailable action ' + id);
  };
  const atStage = id => waitFor(sessionId, {
    'workflow-quality': "!!document.querySelector('.studio-issues-panel')",
    'workflow-objects': "!!document.querySelector('[data-testid=view-shape][aria-selected=true]')",
    'workflow-stitches': "!!document.querySelector('[data-testid=view-stitch][aria-selected=true], [data-testid=view-thread][aria-selected=true]')"
  }[id] ?? "!!document.querySelector('[data-testid=" + id + "][aria-pressed=true]')", 4000, id);

  const motionPreference = value => send('Emulation.setEmulatedMedia', {
    features: value ? [{ name: 'prefers-reduced-motion', value }] : [],
  }, sessionId);
  const checkFade = async (selector, leaving = false) => {
    const result = await evalInPage(sessionId, `(async () => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const fade = el?.getAnimations().find(a => a.transitionProperty === 'opacity');
      if (!fade || fade.effect.getTiming().duration !== 300) return 'missing 300ms fade';
      if (!!el.closest('[inert]') !== ${leaving}) return 'wrong interaction state';
      fade.currentTime = 150;
      if (Math.abs(Number(getComputedStyle(el).opacity) - .5) > .02) return 'incorrect midpoint';
      await fade.finished;
      // React may commit the unmount just after this frame's animation callbacks.
      for (let frame = 0; frame < 5 && el.isConnected === ${leaving}; frame++)
        await new Promise(resolve => requestAnimationFrame(resolve));
      if (el.isConnected === ${leaving}) return 'unexpected mount state';
      return 'ok';
    })()`);
    if (result !== 'ok') throw Error(selector + ': ' + result);
  };
  await step('home sections converge from the left, right and bottom together', async () => {
    try {
      await motionPreference('reduce');
      await evalInPage(sessionId, 'document.getAnimations().length');
      await motionPreference('no-preference');
      const gathered = await evalInPage(sessionId, `(() => {
        const parts = ['.home-intro', '.home-examples', '.home-recent'].map(s => document.querySelector(s));
        const moves = parts.map(el => el.getAnimations().find(a => a.animationName === 'home-gather'));
        if (moves.some(a => !a)) return false;
        const ends = moves.map(a => a.effect.getComputedTiming().endTime);
        const at = ms => {
          for (const move of moves) move.currentTime = ms;
          return parts.map(el => el.getBoundingClientRect());
        };
        const start = at(0), mid = at(200), end = at(ends[0]);
        return Math.max(...ends) - Math.min(...ends) < 0.01 &&
          start[0].x < mid[0].x && mid[0].x < end[0].x &&
          start[1].x > mid[1].x && mid[1].x > end[1].x &&
          start[2].y > mid[2].y && mid[2].y > end[2].y &&
          start[0].y === end[0].y && start[1].y === end[1].y && start[2].x === end[2].x;
      })()`);
      if (!gathered) throw Error('home sections did not converge');
    } finally { await motionPreference(null); }
  });
  await step('dialogs fade both ways and release focus immediately on dismissal', async () => {
    try {
      await motionPreference('no-preference');
      await clickByText(sessionId, '帮助');
      await checkFade('.modal-backdrop');
      await clickSelector(sessionId, '[data-testid=help-dialog] [aria-label=关闭]');
      if (await evalInPage(sessionId, "!!document.activeElement?.closest('[role=dialog]')")) throw Error('focus trapped while closing');
      await checkFade('.modal-backdrop', true);
    } finally { await motionPreference(null); }
  });
  await step('rapid motif changes settle on one design and honor reduced motion', async () => {
    const visibleArt = () => evalInPage(sessionId, `[...document.querySelectorAll('.sample-art')]
      .filter(el => Number(getComputedStyle(el).opacity) > 0).map(el => el.className)`);
    try {
      await motionPreference('no-preference');
      await settleMotion(sessionId);
      if (!await evalInPage(sessionId, `parseFloat(getComputedStyle(document.querySelector('.sample-art')).transitionDuration) >= 0.5`))
        throw Error('motif transition missing');
      await clickSelector(sessionId, '[aria-label="下一个示例"]');
      await evalInPage(sessionId, 'new Promise(resolve => requestAnimationFrame(resolve))');
      await clickSelector(sessionId, '[aria-label="下一个示例"]');
      await settleMotion(sessionId);
      const art = await visibleArt();
      if (art.length !== 1 || !art[0].includes('sample-peaks')) throw Error('stale artwork: ' + art);

      await motionPreference('reduce');
      await clickSelector(sessionId, '[aria-label="下一个示例"]');
      const reduced = await visibleArt();
      if (reduced.length !== 1 || !reduced[0].includes('sample-flowers') ||
          await evalInPage(sessionId, "document.querySelector('.home').getAnimations({subtree:true}).length"))
        throw Error('reduced motion should show the new motif immediately');
    } finally {
      await motionPreference(null);
    }
  });

  await step('home prompt, local examples and single primary action', async () => {
    const branded = await evalInPage(sessionId, `(async () => {
      const logo = document.querySelector('.home-brand');
      const icon = document.querySelector('link[rel="icon"]');
      if (logo?.alt !== 'DaDaStitch' || !icon?.href || document.querySelector('.home-header').textContent.includes('哒哒')) return false;
      const favicon = new Image();
      favicon.src = icon.href;
      await Promise.all([logo.decode(), favicon.decode()]);
      return document.title === 'DaDaStitch（哒哒）' && logo.clientWidth > logo.clientHeight;
    })()`);
    if (!branded) throw Error('home logo, favicon or window title mismatch');
    if (!await evalInPage(sessionId, "document.querySelectorAll('.home .btn-gold').length === 1 && !!document.querySelector('[data-testid=home-local-example]')")) throw Error('missing home actions');
    await setValue(sessionId, '[data-testid=home-prompt]', '保留草稿');
    await clickSelector(sessionId, '[aria-label="下一个示例"]');
    await waitFor(sessionId, "document.querySelector('.home-hoop')?.dataset.testid === 'example-moon'", 2000, 'next sample');
    if (!await evalInPage(sessionId, "document.querySelector('[data-testid=home-prompt]').value === '保留草稿'")) throw Error('browsing samples replaced the draft');
    await clickSelector(sessionId, '[aria-label="上一个示例"]');
    await go('example-flowers');
    if (!await evalInPage(sessionId, "document.querySelector('[data-testid=home-prompt]').value.includes('雏菊')")) throw Error('example not editable');
    await setValue(sessionId, '[data-testid=home-prompt]', '');
    await go('home-start-ai');
    await atStage('creation-tab-ai');
    await shot(sessionId, '02-creation-ai');
  });

  await step('project menu fades both ways and can reopen during dismissal', async () => {
    const toggle = () => go('project-menu-button');
    try {
      await motionPreference('no-preference');
      await toggle();
      await checkFade('.project-menu');
      await toggle();
      await toggle();
      await settleMotion(sessionId);
      if (!await evalInPage(sessionId, "document.querySelectorAll('.project-menu:not([inert] *)').length === 1"))
        throw Error('reopening left stale menu');
      await toggle();
      await checkFade('.project-menu', true);
    } finally { await motionPreference(null); }
  });

  await step('advanced settings and dropdown support animated pointer and keyboard selection', async () => {
    const field = '.creation-advanced select';
    const pointer = async selector => {
      const point = await evalInPage(sessionId, `(() => {
        const el = document.querySelector('${selector}');
        el.scrollIntoView({block:'nearest'});
        const r = el.getBoundingClientRect();
        return {x:r.x+r.width/2, y:r.y+r.height/2};
      })()`);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 }, sessionId);
      }
    };
    const key = key => send('Input.dispatchKeyEvent', {type:'keyDown', key, code:key}, sessionId);
    const toggle = async open => {
      await clickSelector(sessionId, '.creation-advanced summary');
      if (!await evalInPage(sessionId, "document.querySelector('.creation-advanced').getAnimations().length > 0"))
        throw Error('missing disclosure transition');
      await settleMotion(sessionId);
      if (await evalInPage(sessionId, "document.querySelector('.creation-advanced').open") !== open)
        throw Error('wrong disclosure state');
    };
    try {
      await motionPreference('no-preference');
      await toggle(true);
      await pointer(field);
      await checkFade('.select-popup');
      await pointer('.select-popup [role=option]:nth-child(2)');
      await checkFade('.select-popup', true);
      if (!await evalInPage(sessionId, "document.activeElement.matches('.creation-advanced select') && document.activeElement.value === '2'"))
        throw Error('pointer selection lost value or focus');
      await key('Enter');
      await key('ArrowUp');
      await key('Escape');
      if (!await evalInPage(sessionId, "document.activeElement.value === '2' && !document.querySelector('select[aria-expanded=true]')"))
        throw Error('Escape did not cancel');
      await key('Enter');
      await key('Home');
      await key('Enter');
      if (!await evalInPage(sessionId, "document.activeElement.value === '1'")) throw Error('keyboard selection failed');
      await toggle(false);
    } finally { await motionPreference(null); }
  });

  await step('workflow guards, editable example prompts and an empty export return path', async () => {
    await atStage('creation-tab-ai');
    if (!await evalInPage(sessionId, "!document.querySelector('.workflow-step,.studio-export-btn')")) throw Error('missing guards');
    await go('example-flowers');
    const prompt = await evalInPage(sessionId, "document.querySelector('[data-testid=ai-composer-input]').value");
    if (!prompt.includes('雏菊') || await evalInPage(sessionId, "!!document.querySelector('[data-testid=ai-turn]')")) throw Error('example submitted a generation');
    await go('creation-tab-import');
    await atStage('creation-tab-import');
    await go('creation-back');
    await go('open-export-modal');
    await waitFor(sessionId, "document.querySelector('[data-testid=export-dst-button]')?.disabled", 2000, 'empty export guard');
    await go('export-fix');
    await atStage('creation-tab-import');
    await go('creation-tab-ai');
    if (await evalInPage(sessionId, "document.querySelector('[data-testid=ai-composer-input]').value") !== prompt) throw Error('prompt lost');
    await setValue(sessionId, '[data-testid=ai-composer-input]', '保留我的描述');
    await go('example-moon');
    if (!await evalInPage(sessionId, "document.querySelector('[data-testid=ai-composer-input]').value.startsWith('保留我的描述')")) throw Error('prompt overwritten');
    return 'no production controls in draft, explicit generation only, draft survives navigation';
  });

  await step('text-to-image produces a real PNG version', async () => {
    await setValue(sessionId, '[data-testid="ai-composer-input"]', '一朵玫瑰徽章，扁平刺绣风格');
    await waitFor(sessionId, `!document.querySelector('[data-testid="ai-primary-action"]')?.disabled`, 3000, 'generate enabled');
    await clickSelector(sessionId, '[data-testid="ai-primary-action"]');
    await waitFor(sessionId, `[...document.querySelectorAll('[data-testid="ai-version-thumb"] img')].some(img => img.src.startsWith('data:image/png'))`, 20000, 'PNG version thumb');
    await waitFor(sessionId, `[...document.querySelectorAll('[data-testid="ai-primary-action"]')].some(el => el.innerText.includes('采用绣版'))`, 8000, 'join primary after generation');
    await shot(sessionId, '03-ai-first-version');
    await go('creation-tab-import');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=sample-surface]')", 3000, 'selected AI output offered');
    await go('creation-tab-ai');
    return 'PNG version rendered';
  });

  await step('multi-turn instruction edit creates a child version', async () => {
    const before = await evalInPage(sessionId, `document.querySelectorAll('[data-testid="ai-version-thumb"]').length`);
    await setValue(sessionId, '[data-testid="ai-composer-input"]', '改成蓝色背景，保留玫瑰');
    await waitFor(sessionId, `document.querySelector('[data-testid="ai-primary-action"]')?.innerText.includes('应用修改')`, 4000, 'apply edit primary');
    await clickSelector(sessionId, '[data-testid="ai-primary-action"]');
    await waitFor(sessionId, `document.querySelectorAll('[data-testid="ai-version-thumb"]').length > ${before}`, 20000, 'child version');
    const turns = await evalInPage(sessionId, `document.querySelectorAll('[data-testid="ai-turn"]').length`);
    if (turns < 2) throw new Error(`turns = ${turns}`);
    await shot(sessionId, '04-ai-multi-turn');
    return `versions ${before} -> ${await evalInPage(sessionId, `document.querySelectorAll('[data-testid="ai-version-thumb"]').length`)}`;
  });

  await step('local remove background previews and applies as a new version', async () => {
    const before = await evalInPage(sessionId, `document.querySelectorAll('[data-testid="ai-version-thumb"]').length`);
    await clickSelector(sessionId, '[data-testid="ai-quick-remove-bg"]');
    await waitFor(sessionId, `!!document.querySelector('.creation-preview img[alt="去背景预览"]')`, 8000, 'remove-bg preview');
    await waitFor(sessionId, `document.querySelector('[data-testid="ai-primary-action"]')?.innerText.includes('应用为新版本')`, 4000, 'apply local primary');
    await clickSelector(sessionId, '[data-testid="ai-primary-action"]');
    await waitFor(sessionId, `document.querySelectorAll('[data-testid="ai-version-thumb"]').length > ${before}`, 8000, 'local version');
    const turns = await evalInPage(sessionId, `document.querySelectorAll('[data-testid="ai-turn"]').length`);
    await shot(sessionId, '05-ai-remove-background');
    return `local version added, turns=${turns}`;
  });

  await step('AI bitmap previews switch presets without replacing the background tolerance', async () => {
    await waitFor(sessionId, `!!document.querySelector('[data-testid=ai-adjust]')`, 8000, 'join primary');
    await go('ai-adjust');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="sample-surface"]')`, 15000, 'AI trace preview');
    await atStage('creation-tab-import');
    await setValue(sessionId, '.creation-form input[max="120"]', '27');
    await go('trace-preset-simple');
    if (!await evalInPage(sessionId, "document.querySelector('[data-testid=import-primary-action]').disabled && !document.querySelector('[data-testid=sample-surface]')")) throw Error('obsolete preview on preset change');
    await waitFor(sessionId, "document.querySelector('[data-testid=trace-colors]')?.value === '4' && !!document.querySelector('[data-testid=sample-surface]')", 12000, 'simple preset ready');
    await go('trace-preset-fine');
    await waitFor(sessionId, "document.querySelector('[data-testid=trace-colors]')?.value === '12' && !!document.querySelector('[data-testid=sample-surface]')", 12000, 'fine preset ready');
    if (!await evalInPage(sessionId, "document.querySelector('.creation-form input[max=\"120\"]').value === '27'")) throw Error('tolerance reset');
    await setValue(sessionId, '.creation-form input[max="120"]', '18');
    await go('trace-preset-balanced');
    await waitFor(sessionId, "document.querySelector('[data-testid=trace-colors]')?.value === '8' && !!document.querySelector('[data-testid=sample-surface]')", 12000, 'balanced preset ready');
    await shot(sessionId, '16-presets');
    return 'simple 4, fine 12 and balanced 8, preserved background tolerance';
  });

  await step('AI bitmap uses the shared preview and invalidates results on change', async () => {
    await setValue(sessionId, '[data-testid="trace-colors"]', '6');
    const invalidated = await evalInPage(sessionId, `!document.querySelector('[data-testid="sample-surface"]') && document.querySelector('[data-testid="import-primary-action"]').disabled`);
    if (!invalidated) throw new Error('old AI preview was still joinable during debounce');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="sample-surface"]') && !document.querySelector('[data-testid="import-primary-action"]').disabled`, 15000, 'updated preview');
    await clickByText(sessionId, '原图');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="import-original-preview"]')`, 3000, 'original visible');
    await clickByText(sessionId, '绣效');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="sample-surface"]')`, 3000, 'trace visible');
    await shot(sessionId, '05b-ai-regions');
    return await evalInPage(sessionId, `document.querySelector('.creation-preview-caption').innerText`);
  });

  await step('join canvas exits creation flow with new objects selected', async () => {
    await evalInPage(sessionId, `(() => {const button = document.querySelector('[data-testid="import-primary-action"]'); button.click(); button.click();})()`);
    await waitFor(sessionId, `!document.querySelector('[data-testid="creation-workspace"]') && !!document.querySelector('.studio-workspace--unified')`, 15000, 'editor after join');
    await waitFor(sessionId, `document.querySelectorAll('.studio-object-row').length > 0`, 8000, 'objects in editor');
    const state = await evalInPage(
      sessionId,
      `(() => ({
        objects: document.querySelectorAll('.studio-object-row').length,
        active: document.querySelectorAll('.studio-object-row.is-active').length,
        modal: !!document.querySelector('.studio-adopt-modal'),
      }))()`,
    );
    if (state.modal) throw new Error('unexpected adopt modal');
    await shot(sessionId, '06-editor-after-join');
    return `objects=${state.objects}, selected=${state.active}`;
  });

  await step('repeat AI handoff retains parameters and updates instead of duplicating', async () => {
    const before = await evalInPage(sessionId, `document.querySelectorAll('.studio-object-row').length`);
    await clickSelector(sessionId, '[data-testid="open-creation"]');
    await clickSelector(sessionId, '[data-testid="creation-tab-ai"]');
    await waitFor(sessionId, `document.querySelector('[data-testid="ai-primary-action"]')?.innerText.includes('调整绣版')`, 5000, 'AI reopen');
    await clickSelector(sessionId, '[data-testid="ai-primary-action"]');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="sample-surface"]')`, 15000, 'AI retrace');
    if (!await evalInPage(sessionId, `document.querySelector('[data-testid="trace-colors"]').value === '6' && document.querySelector('[data-testid="import-primary-action"]').innerText.includes('更新画布')`)) throw new Error('missing update or saved options');
    await clickSelector(sessionId, '[data-testid="import-primary-action"]');
    await waitFor(sessionId, `!document.querySelector('[data-testid="creation-workspace"]')`, 5000, 'AI updated');
    const after = await evalInPage(sessionId, `document.querySelectorAll('.studio-object-row').length`);
    if (after !== before) throw new Error('objects duplicated');
    return 'same object count: ' + after;
  });

  await step('embedded import previews and joins without a trace modal', async () => {
    const before = await evalInPage(sessionId, `document.querySelectorAll('.studio-object-row').length`);
    await clickSelector(sessionId, '[data-testid="open-creation"]');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="creation-workspace"]')`, 5000, 'creation reopened');
    await clickSelector(sessionId, '[data-testid="creation-tab-import"]');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="import-pick"]')`, 4000, 'import module');
    await evalInPage(
      sessionId,
      `(() => {
        const c = document.createElement('canvas');
        c.width = 32; c.height = 32;
        const g = c.getContext('2d');
        g.fillStyle = '#cc2222'; g.fillRect(0, 0, 32, 32);
        g.fillStyle = '#1565c0'; g.fillRect(16, 16, 16, 16);
        window.aemb.design.pickDesignFile = async () => ({
          kind: 'image', fileName: 'smoke-image.png', mime: 'image/png',
          dataBase64: c.toDataURL('image/png').split(',')[1],
        });
        return true;
      })()`,
    );
    await clickSelector(sessionId, '[data-testid="import-pick"]');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="sample-surface"]')`, 15000, 'trace preview');
    await waitFor(sessionId, `document.querySelector('[data-testid="import-primary-action"]') && !document.querySelector('[data-testid="import-primary-action"]').disabled`, 5000, 'import join enabled');
    if (await evalInPage(sessionId, `!!document.querySelector('[data-testid="image-trace-modal"]')`)) throw new Error('trace modal present');
    await setValue(sessionId, '[data-testid="trace-colors"]', '5');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="sample-surface"]') && !document.querySelector('[data-testid="import-primary-action"]').disabled`, 15000, 'updated local preview');
    await shot(sessionId, '07-import-embedded');
    await clickSelector(sessionId, '[data-testid="import-primary-action"]');
    await waitFor(sessionId, `!document.querySelector('[data-testid="creation-workspace"]')`, 10000, 'editor after import');
    await waitFor(sessionId, `document.querySelectorAll('.studio-object-row').length > ${before}`, 8000, 'imported objects');
    await shot(sessionId, '08-editor-after-import');
    return `objects ${before} -> ${await evalInPage(sessionId, `document.querySelectorAll('.studio-object-row').length`)}`;
  });


  await step('stage navigation from a draft to stitch editing, quality and production DST', async () => {
    await atStage('workflow-stitches');
    await waitFor(sessionId, "document.querySelector('[data-testid=workflow-quality]')?.disabled === false", 12000, 'plan ready');
    const before = await evalInPage(sessionId, "document.querySelectorAll('.studio-object-row').length");
    await go('creation-tab-import');
    await go('trace-preset-fine');
    for (const key of ['e', 'z', 'g']) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: 'Key' + key.toUpperCase(), modifiers: 2 }, sessionId);
    }
    if (await evalInPage(sessionId, "!!document.querySelector('.export-modal') || !document.querySelector('[data-testid=creation-workspace]')")) throw Error('canvas shortcut leaked into draft');
    await go('workflow-stitches');
    await atStage('workflow-stitches');
    await waitFor(sessionId, "!!document.querySelector('.studio-seq-row') && !!document.querySelector('.stitch-edit-point')", 3000, 'stitch editing and sequence');
    await shot(sessionId, '17-studio');
    await go('canvas-to-quality');
    await atStage('workflow-quality');
    await waitFor(sessionId, "!!document.querySelector('.studio-issues-panel')", 2000, 'quality panel');
    await go('open-export-modal');
    await waitFor(sessionId, "document.querySelector('[data-testid=export-dst-button]')?.disabled === false", 4000, 'DST enabled');
    if (await evalInPage(sessionId, "document.querySelector('.export-modal').innerText.includes('inputDigest')")) throw Error('internal fields on export summary');
    await shot(sessionId, '18-export');
    // Keep the real encoder, readback and history. Capture the blob before the browser download.
    await evalInPage(sessionId, `(() => {
      const click = HTMLAnchorElement.prototype.click;
      const createURL = URL.createObjectURL;
      const outputs = new Map();
      URL.createObjectURL = (blob) => {
        const url = createURL.call(URL, blob);
        outputs.set(url, blob);
        return url;
      };
      window.restoreDownload = () => {
        HTMLAnchorElement.prototype.click = click;
        URL.createObjectURL = createURL;
        outputs.clear();
      };
      HTMLAnchorElement.prototype.click = function() {
        if (!this.download.toLowerCase().endsWith('.dst')) return click.call(this);
        window.producedDst = outputs.get(this.href);
        window.testDst = window.producedDst.arrayBuffer().then(buf => ({
          bytes: buf.byteLength, header: new TextDecoder().decode(buf.slice(0, 512)),
        }));
      };
    })()`);
    try {
      await go('export-dst-button');
      await waitFor(sessionId, "!!document.querySelector('.export-result-card.is-ok') && !!window.testDst", 8000, 'verified export');
      const dst = await evalInPage(sessionId, 'window.testDst');
      const normal = Number(dst.header.match(/ST:\s*(\d+)/)?.[1]);
      if (dst.bytes <= 512 || !dst.header.startsWith('LA:') || !normal) throw Error('invalid DST bytes');
      await shot(sessionId, '19-dst-verified');
      await clickSelector(sessionId, '.export-result-card .link-btn');
      await waitFor(sessionId, "!!document.querySelector('details[open] .export-verification-list')", 2000, 'readback details');
      const readback = await evalInPage(sessionId, "document.querySelector('.export-verification-list').innerText");
      for (const field of ['回读普通针迹：' + normal, '回读剪线', '回读换色', '回读停机', '文件字节：' + dst.bytes]) {
        if (!readback.includes(field)) throw Error('missing DST check ' + field);
      }
      await motionPreference('no-preference');
      await clickSelector(sessionId, 'button[aria-label="关闭导出弹窗"]');
      await checkFade('.studio-target-copy .toast');
      await clickSelector(sessionId, '.toast-close');
      await checkFade('.studio-target-copy .toast', true);
      await atStage('workflow-quality');
      await go('workflow-objects');
      await atStage('workflow-objects');
      await go('rail-objects');
      if (await evalInPage(sessionId, "document.querySelectorAll('.studio-object-row').length") !== before) throw Error('uncommitted draft changed canvas');
      await go('rail-objects');
      await go('workflow-quality');
      await atStage('workflow-quality');
      await go('workflow-objects');
      await atStage('workflow-objects');
      return before + ' objects preserved, verified ' + dst.bytes + ' DST bytes and ' + normal + ' normal stitches';
    } finally {
      await motionPreference(null);
      await evalInPage(sessionId, 'window.restoreDownload()');
      await clickSelector(sessionId, 'button[aria-label="关闭导出弹窗"]');
      await clickSelector(sessionId, '[data-testid=view-shape]');
    }
  });

  const canvasGeometry = () => evalInPage(sessionId, `(async () => {
    // Let ResizeObserver and the resulting fit-to-window render both complete.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const scroll = document.querySelector('.canvas-scroll');
    const {x, y, width, height} = document.querySelector('svg.design-canvas').getBoundingClientRect();
    return [scroll.clientWidth, scroll.clientHeight, scroll.scrollLeft, scroll.scrollTop, x, y, width, height];
  })()`);
  const checkCanvas = async (before, action) => {
    const after = await canvasGeometry();
    if (String(before) !== String(after)) throw Error(`canvas moved on ${action}: ${before} -> ${after}`);
  };
  const clearSelection = () => evalInPage(sessionId, `document.querySelector('.canvas-fabric')
    .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))`);

  await step('drawer slides behind a fixed dock, reverses and returns focus', async () => {
    const checkSlide = async opening => {
      const result = await evalInPage(sessionId, `(() => {
        const rail = document.querySelector('.studio-rail--left');
        const dock = document.querySelector('.studio-dock');
        const center = document.querySelector('.studio-center');
        const motion = rail.getAnimations().find(a => a.transitionProperty === '--rail-hidden');
        if (!motion || motion.effect.getTiming().duration !== 300 || rail.inert === ${opening}) return false;
        const width = rail.offsetWidth;
        const edge = dock.getBoundingClientRect().right;
        return [40, 130, 240].every(ms => {
          motion.currentTime = ms;
          const box = rail.getBoundingClientRect();
          return box.width === width && box.left < edge && box.right > edge &&
            dock.getBoundingClientRect().right === edge && getComputedStyle(rail).visibility === 'visible' &&
            Math.abs(center.getBoundingClientRect().left - box.right) < 1;
        });
      })()`);
      if (!result) throw Error('incorrect drawer movement on ' + (opening ? 'open' : 'close'));
      await settleMotion(sessionId);
    };
    try {
      await motionPreference('no-preference');
      await settleMotion(sessionId);
      const before = await canvasGeometry();
      await go('rail-threads');
      await checkSlide(true);
      await clickSelector(sessionId, '.rail-heading button');
      await checkSlide(false);
      if (!await evalInPage(sessionId, "document.activeElement.matches('[data-testid=rail-threads]')"))
        throw Error('focus did not return to the dock');
      await checkCanvas(before, 'closing threads');
      await go('rail-sources');
      await evalInPage(sessionId, "document.querySelector('.studio-rail--left').getAnimations()[0].currentTime = 120");
      await go('rail-sources');
      await go('rail-objects');
      await settleMotion(sessionId);
      if (!await evalInPage(sessionId, "!!document.querySelector('[aria-hidden=false] .studio-object-main')"))
        throw Error('interrupted drawer ended on the wrong tab');
      await motionPreference('reduce');
      await go('rail-objects');
      if (!await evalInPage(sessionId, `getComputedStyle(document.querySelector('.studio-rail--left')).visibility === 'hidden'
        && !document.querySelector('.studio-rail--left').getAnimations().length`))
        throw Error('drawer did not close immediately with reduced motion');
      await checkCanvas(before, 'reversing drawer');
    } finally {
      await clickSelector(sessionId, '.studio-dock [aria-expanded=true]');
      await motionPreference(null);
    }
  });

  await step('toolbar, timeline and inspector stay accessible on compact desktops', async () => {
    const resize = (width, height, deviceScaleFactor = 1) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false }, sessionId);
    try {
      for (const [width,height,scale] of [[1180,760,1],[1366,768,1.25],[1440,900,1.5],[1920,1080,1],[1280,768,1],[1100,768,1],[1024,768,1]]) {
        await resize(width, height, scale);
        await sleep(250);
        await clearSelection();
        await waitFor(sessionId, "!document.querySelector('[data-testid=object-quickbar]')", 2000, 'deselect');
        const cleared = await canvasGeometry();
        await clickSelector(sessionId, '.studio-object-main');
        await waitFor(sessionId, "!!document.querySelector('[data-testid=object-quickbar]')", 2000, 'select');
        await checkCanvas(cleared, 'selection at ' + width);
        await clickSelector(sessionId, '[aria-label="节点"]');
        await checkCanvas(cleared, 'node hint at ' + width);
        await clickSelector(sessionId, '[aria-label="选择"]');
        await shot(sessionId, 'compact-' + width);
        const hidden = await evalInPage(sessionId, `(() => {
          if (document.querySelector('.studio-center').clientWidth < innerWidth * .6) return ['canvas narrower than 60%'];
          const targets = document.querySelectorAll('.studio-dock button, .studio-history-actions button, .studio-export-btn, .studio-tool-btn, .studio-target-bar button, .studio-quick-select, .studio-view-tab, .studio-footer-play, .studio-rail--right .studio-rail-tab');
          return [...targets].filter(el => {
            const r = el.getBoundingClientRect();
            const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return !r.width || r.right > innerWidth || r.bottom > innerHeight || !el.contains(top);
          }).map(el => el.innerText || el.title || el.getAttribute('aria-label') || el.className);
        })()`);
        if (hidden.length) throw Error('clipped or covered at ' + width + ': ' + JSON.stringify(hidden));
      }
      await resize(1100, 768);
      await go('rail-objects');
      try {
        await go('view-thread');
        await settleMotion(sessionId);
        const compact = await canvasGeometry();
        await clickSelector(sessionId, '.studio-object-row:nth-child(2) .studio-object-main');
        await checkCanvas(compact, 'switch layers with both sidebars open');
        await shot(sessionId, 'compact-both-panels');
        const overflow = await evalInPage(sessionId, `[...document.querySelectorAll('.studio-target-bar, .studio-quickbar, .studio-canvas-footer, .studio-footer-player')]
          .filter(row => row.scrollWidth > row.clientWidth || row.scrollHeight > row.clientHeight).map(row => row.className)`);
        if (overflow.length) throw Error('overflow with both sidebars open: ' + overflow);
      } finally {
        await go('rail-objects');
        await go('view-shape');
      }
    } finally { await resize(1440, 940); }
    return '7 viewport and density combinations';
  });

  await step('inspector marker follows the active tab without moving the canvas', async () => {
    const selectTab = index => clickSelector(sessionId, '.studio-rail-tabs--right > :nth-child(' + index + ')');
    const marker = () => evalInPage(sessionId, `getComputedStyle(document.querySelector('.studio-rail-tabs--right'), '::before').translate`);
    try {
      await motionPreference('no-preference');
      await selectTab(1);
      await settleMotion(sessionId);
      const before = await canvasGeometry();
      const initial = await marker();
      await selectTab(3);
      const layers = await evalInPage(sessionId, `document.getAnimations()
        .filter(a => a.animationName === 'pane-in' && a.effect.getTiming().duration === 300)
        .map(a => a.effect.pseudoElement || a.effect.target.className)`);
      if (!layers.includes('::view-transition-old(tab-pane)') || !layers.includes('studio-rail-scroll'))
        throw Error('missing crossfade layers: ' + layers);
      await settleMotion(sessionId);
      if (await marker() === initial) throw Error('inspector marker did not move');
      await checkCanvas(before, 'opening craft settings');
      await motionPreference('reduce');
      await selectTab(1);
      if (await marker() !== initial ||
          await evalInPage(sessionId, "document.querySelector('.studio-rail--right').getAnimations({subtree:true}).length"))
        throw Error('inspector should switch immediately with reduced motion');
      await checkCanvas(before, 'returning to properties');
    } finally {
      await selectTab(1);
      await motionPreference(null);
    }
  });

  await step('thread preview, travel toggle and parameter swatch reflect the current plan', async () => {
    await clickSelector(sessionId, '[data-testid="view-thread"]');
    await waitFor(sessionId, "!!document.querySelector('.stitch-overlay--thread path')", 12000, 'thread paths');
    await clickSelector(sessionId, '.studio-rail--right .studio-rail-tab:nth-child(2)');
    await waitFor(sessionId, "!!document.querySelector('.stitch-swatch svg')", 3000, 'parameter sample');
    if (!await evalInPage(sessionId, "!!document.querySelector('.studio-thread-picker .swatch[aria-pressed=true]')")) throw Error('missing active spool');
    await clickSelector(sessionId, '[aria-label="放大"]');
    await clickSelector(sessionId, '[aria-label="平移画布"]');
    const scrollY = () => evalInPage(sessionId, "document.querySelector('.canvas-scroll').scrollTop");
    const before = await scrollY();
    await drag(sessionId, 'svg.design-canvas', 0, -40);
    if (await scrollY() <= before) throw Error('canvas did not pan');
    await clickSelector(sessionId, '[aria-label="选择对象"]');
    const panned = await canvasGeometry();
    await clearSelection();
    await checkCanvas(panned, 'deselect after pan');
    await clickSelector(sessionId, '.studio-object-main');
    await clickSelector(sessionId, '.studio-rail--right .studio-rail-tab:nth-child(2)');
    await checkCanvas(panned, 'reselect and inspect after pan');
    await clickSelector(sessionId, '[aria-label="适合窗口"]');
    if (await evalInPage(sessionId, "!!document.querySelector('.stitch-overlay-jumps')")) throw Error('travel initially visible');
    await clickByText(sessionId, '跳针路径');
    await waitFor(sessionId, "!!document.querySelector('.stitch-overlay-jumps')", 2000, 'travel on');
    await clickByText(sessionId, '跳针路径');
    await evalInPage(sessionId, "document.querySelector('.stitch-swatch').scrollIntoView({block:'center'})");
    await sleep(220);
    await shot(sessionId, '12-thread-swatch');
    return 'thread, toggle and parameter sample';
  });

  await step('locate a quality issue, step through records and edit precise position with one undo', async () => {
    await clickSelector(sessionId, '.studio-rail--right .studio-rail-tab:nth-child(4)');
    const selector = '.studio-issue-btn[data-stitch-index]';
    const issue = await waitFor(sessionId, "document.querySelector('.studio-issue-btn[data-stitch-index]')?.dataset.stitchIndex", 5000, 'quality location');
    await clickSelector(sessionId, selector);
    await waitFor(sessionId, "!!document.querySelector('.stitch-overlay-highlight') && document.querySelector('.studio-zoom-label').textContent === '400%'", 3000, 'focused issue');
    await sleep(250);
    if (!await evalInPage(sessionId, "document.querySelector('.stitch-issue-action').getBoundingClientRect().top >= 80")) throw Error('issue action scrolled away');
    await shot(sessionId, '13-quality-location');
    await clickSelector(sessionId, '[data-testid="edit-issue-stitch"]');
    await waitFor(sessionId, "Number(document.querySelector('.stitch-locator input')?.value) === " + (Number(issue)+1), 3000, 'correct record');
    await setValue(sessionId, '.stitch-locator input', 501);
    await clickSelector(sessionId, '.stitch-locator [type=submit]');
    await clickSelector(sessionId, '[aria-label="下一条针迹"]');
    await waitFor(sessionId, "document.querySelector('.stitch-locator input')?.value === '502'", 3000, 'step forward');
    const xField = '[aria-label="针迹 X 坐标"]';
    const getX = () => evalInPage(sessionId, "Number(document.querySelector('.stitch-precision input')?.value)");
    const x = await getX();
    const next = +(x + 0.13).toFixed(2);
    await setValue(sessionId, xField, next);
    await waitFor(sessionId, "document.body.innerText.includes('预计针长')", 2000, 'live distances');
    if (!await evalInPage(sessionId, "Number(document.querySelector('.stitch-edit-point.is-selected')?.getAttribute('cx')) === " + x)) throw Error('position committed before apply');
    await clickSelector(sessionId, '[data-testid="apply-stitch-position"]');
    await waitFor(sessionId, "Number(document.querySelector('.stitch-edit-point.is-selected')?.getAttribute('cx')) === " + next, 2000, 'position update');
    const count = await evalInPage(sessionId, "document.querySelectorAll('.stitch-edit-point').length");
    if (count > 1100) throw Error('unbounded points');
    await drag(sessionId, '.stitch-edit-point.is-selected', 16, 8, true);
    if (await getX() !== next) throw Error('Escape did not cancel drag');
    await waitFor(sessionId, "!!document.querySelector('.stitch-precision .length-short') && !!document.querySelector('[data-testid=selected-segments]')", 2500, 'short stitch warning');
    await shot(sessionId, '14-precision');
    await clickSelector(sessionId, 'button[aria-label="撤销"]');
    await waitFor(sessionId, "!document.querySelector('.stitch-edit-op-list li')", 3000, 'single undo');
    await clickSelector(sessionId, 'button[aria-label="适合窗口"]');
    await sleep(250);
    return 'issue #' + (Number(issue)+1) + ', record #502, X +0.13 mm, ' + count + ' visible handles, Escape and undo';
  });

  await step('scrubbing through cached ranges locks edits and restores the complete plan', async () => {
    const initial = await canvasGeometry();
    await clickSelector(sessionId, '[data-testid="view-stitch"]');
    const paths = () => evalInPage(sessionId, "[...document.querySelectorAll('.stitch-overlay--lines path')].map(e=>e.getAttribute('d')).join('|')");
    const complete = await paths();
    await setValue(sessionId, '.studio-timeline-range', 2049);
    await waitFor(sessionId, "!!document.querySelector('.stitch-overlay-needle') && !document.querySelector('.stitch-edit-point') && document.querySelector('.stitch-locator input')?.matches(':disabled')", 3000, 'editing locked');
    const middle = await paths();
    await checkCanvas(initial, 'playback notice');
    await setValue(sessionId, '.studio-timeline-range', 1023);
    await sleep(140);
    if ((await paths()).length >= middle.length || middle.length >= complete.length) throw Error('wrong playback prefix');
    await clickByText(sessionId, '返回完整针迹');
    await waitFor(sessionId, "!!document.querySelector('.stitch-edit-point')", 3000, 'restored handles');
    await checkCanvas(initial, 'dismiss playback notice');
    if ((await paths()) !== complete) throw Error('incomplete path after scrub');
    return 'full → 2049 → 1023 → full, same paths';
  });

  await step('protected rework migrates a moved stitch, checks final output and rejects a conflicting refresh', async () => {
    await clickSelector(sessionId, '[data-testid="view-stitch"]');
    await waitFor(sessionId, `!!document.querySelector('.stitch-edit-point.is-normal')`, 10000, 'first stitch plan');
    await drag(sessionId, '.stitch-edit-point.is-normal', 5, 4);
    const target = await waitFor(sessionId, `(() => {
      const row = document.querySelector('.stitch-edit-point.is-selected.is-normal');
      return row?.dataset.objectId && { id:row.dataset.stitchId, object:row.dataset.objectId,
        x:Number(row.getAttribute('cx')), y:Number(row.getAttribute('cy')) };
    })()`, 3000, 'moved stitch and owner');
    await evalInPage(sessionId, `(() => {
      const host = window.aemb.engine;
      window.observedRework = [];
      window.priorQuality = host.quality;
      host.quality = async input => {
        const match = input.stitches.find(s => s.id === '${target.id}');
        window.observedRework.push(match && {x:match.x, y:match.y, object:match.sourceObjectId});
        return window.priorQuality(input);
      };
    })()`);
    const changeColor = async same => {
      await clickSelector(sessionId, '[data-testid="view-shape"]');
      await evalInPage(sessionId, `[...document.querySelectorAll('.studio-object-row')].find(row =>
        (row.dataset.objectId === '${target.object}') === ${same}).querySelector('.studio-object-main').click()`);
      const selected = await canvasGeometry();
      await evalInPage(sessionId, `(() => {
        const field = document.querySelector('[data-testid="object-quickbar"] select');
        field.value = field.value === 'th_red' ? 'th_blue' : 'th_red';
        field.dispatchEvent(new Event('change', {bubbles:true}));
      })()`);
      await waitFor(sessionId, `!!document.querySelector('[data-testid="discard-stitch-edits"]')`, 3000, 'rework choices');
      await checkCanvas(selected, 'manual stitch protection notice');
    };
    try {
      await changeColor(false);
      await shot(sessionId, '08f-protect-refresh');
      await clickSelector(sessionId, '[data-testid="embroidery-primary-cta"]');
      await waitFor(sessionId, `window.observedRework.length > 0 && !document.body.innerText.includes('自动更新已暂停')`, 9000, 'verified update');
      const observed = await evalInPage(sessionId, 'window.observedRework[0]');
      if (!observed || observed.object !== target.object || observed.x !== target.x || observed.y !== target.y) {
        throw new Error('quality did not inspect the moved stitch');
      }
      await clickSelector(sessionId, '[data-testid="view-stitch"]');
      await waitFor(sessionId, `!!document.querySelector('.stitch-edit-op-list li')`, 4000, 'migrated edit history');
      await shot(sessionId, '08g-retained-stitch');
      await changeColor(true);
      await clickSelector(sessionId, '[data-testid="embroidery-primary-cta"]');
      await waitFor(sessionId, `document.body.innerText.includes('无法对应') && !!document.querySelector('[data-testid="discard-stitch-edits"]')`, 5000, 'conflicting edit was protected');
      await shot(sessionId, '08h-stitch-conflict');
      acceptDialog = false;
      await clickSelector(sessionId, '[data-testid="discard-stitch-edits"]');
      await sleep(220);
      if (!await evalInPage(sessionId, `window.observedRework.length === 1 && document.body.innerText.includes('自动更新已暂停')`)) throw new Error('discard cancellation failed');
      // Restore shape change, successful protected update, original color, and manual move.
      for (let i = 0; i < 4; i++) {
        if (!await clickSelector(sessionId, 'button[aria-label="撤销"]')) throw new Error('rework history missing');
        await sleep(120);
      }
      return 'same stitch ID and moved coordinates reached quality, conflicting refresh and discard cancelled';
    } finally {
      acceptDialog = true;
      await evalInPage(sessionId, 'window.aemb.engine.quality = window.priorQuality; true');
    }
  });

  await step('manual stitch edit survives drag, Escape, undo, redo and cancelled regeneration', async () => {
    await clickSelector(sessionId, '[data-testid="view-stitch"]');
    await waitFor(sessionId, `!!document.querySelector('.stitch-edit-point.is-normal')`, 10000, 'editable stitches');
    const dialogs = () => events.filter(event => event.method === 'Page.javascriptDialogOpening').length;
    const beforeDialogs = dialogs();
    acceptDialog = false;
    try {
      await drag(sessionId, '.stitch-edit-point.is-normal', 4, 3);
      await waitFor(sessionId, `!!document.querySelector('.stitch-edit-point.is-selected')`, 3000, 'selected stitch');
      await clickSelector(sessionId, '[data-testid="view-shape"]');
      const geometry = () => evalInPage(sessionId, `[...document.querySelectorAll('path.design-object')].map(p => p.getAttribute('d')).join('|')`);
      await sleep(180);
      const original = await geometry();
      await drag(sessionId, 'path.design-object', 20, -8, true);
      if (await geometry() !== original) throw new Error('Escape committed a drag');
      await drag(sessionId, 'path.design-object', 20, -8);
      const moved = await geometry();
      if (moved === original) throw new Error('object did not move');
      await waitFor(sessionId, `document.body.innerText.includes('自动更新已暂停')`, 3000, 'manual stitch protection');
      await sleep(800);
      if (dialogs() !== beforeDialogs) throw new Error('auto refresh opened a confirmation');
      await clickSelector(sessionId, 'button[aria-label="撤销"]');
      await sleep(150);
      if (await geometry() !== original) throw new Error('one undo did not restore geometry');
      await clickSelector(sessionId, 'button[aria-label="重做"]');
      await sleep(150);
      if (await geometry() !== moved) throw new Error('redo mismatch');
      await clickSelector(sessionId, 'button[aria-label="节点"]');
      await waitFor(sessionId, `!!document.querySelector('.node-dot')`, 2000, 'nodes');
      await drag(sessionId, '.node-dot', 8, 8);
      if (await geometry() === moved) throw new Error('node did not move');
      await sleep(650);
      if (dialogs() !== beforeDialogs) throw new Error('node drag triggered automatic refresh');
      await shot(sessionId, '08b-safe-rework');
      if (!await evalInPage(sessionId, "document.querySelector('[data-testid=workflow-quality]').disabled && document.querySelector('[data-testid=plan-status-chip]').innerText.includes('手修')")) throw Error('incorrect stale navigation');
      await go('open-export-modal');
      if (!await evalInPage(sessionId, "document.querySelector('[data-testid=export-dst-button]').disabled")) throw Error('stale export enabled');
      await go('export-fix');
      await atStage('workflow-stitches');
      if (dialogs() !== beforeDialogs || !await evalInPage(sessionId, "document.querySelector('[data-testid=embroidery-primary-cta]').innerText.includes('保留手修')")) throw Error('navigation triggered rework');
      await go('workflow-objects');
      await atStage('workflow-objects');
      if (!await clickSelector(sessionId, '[data-testid="embroidery-primary-cta"]')) throw new Error('no regenerate button');
      await sleep(350);
      if (dialogs() !== beforeDialogs + 1 || !await evalInPage(sessionId, `document.body.innerText.includes('自动更新已暂停')`)) throw new Error('manual cancel protection failed');
      return 'one explicit confirmation, no automatic prompts';
    } finally {
      acceptDialog = true;
    }
  });

  await step('retrace review protects hand-picked thread, stitch type and edited stitches', async () => {
    const countObjects = () => evalInPage(sessionId, "parseInt(document.querySelector('.studio-target-stats').textContent, 10)");
    const priorCount = await countObjects();
    if (priorCount !== 15) throw new Error('unexpected object count before retrace ' + priorCount);
    const quick = '[data-testid="object-quickbar"] select';
    const values = () => evalInPage(sessionId, `[...document.querySelectorAll('${quick}')].map(s => s.value).join('|')`);
    for (const index of [0, 1]) {
      const changed = await evalInPage(sessionId, `(() => {
        const input = document.querySelectorAll('${quick}')[${index}];
        if (!input) return false;
        const option = [...input.options].find(o => !o.disabled && o.value !== input.value);
        if (!option) return false;
        input.value = option.value;
        input.dispatchEvent(new Event('change', {bubbles:true}));
        return true;
      })()`);
      if (!changed) throw new Error('thread or stitch choice unavailable');
    }
    const expected = await values();
    await clickSelector(sessionId, '[data-testid="open-creation"]');
    await clickSelector(sessionId, '[data-testid="creation-tab-import"]');
    await clickSelector(sessionId, '[data-testid="import-pick"]');
    await waitFor(sessionId, `document.querySelector('[data-testid="import-primary-action"]')?.innerText.includes('更新画布') && !!document.querySelector('[data-testid="sample-surface"]')`, 6000, 'local reimport');
    if (!await evalInPage(sessionId, `document.querySelectorAll('.creation-import-item.is-active').length === 1`)) throw new Error('duplicate local source');
    await setValue(sessionId, '[data-testid="trace-colors"]', '4');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="sample-surface"]') && !document.querySelector('[data-testid="import-primary-action"]').disabled`, 8000, 'fresh retrace');
    const review = async () => {
      await clickSelector(sessionId, '[data-testid="import-primary-action"]');
      await waitFor(sessionId, `!!document.querySelector('.studio-manual-warning')`, 3000, 'review manual settings');
      if (!await evalInPage(sessionId, `document.querySelector('.studio-adopt-foot .btn-gold').disabled`)) throw new Error('manual update unlocked early');
    };
    await review();
    await clickSelector(sessionId, '.studio-adopt-modal [aria-label="关闭采用面板"]');
    await waitFor(sessionId, `!document.querySelector('.studio-adopt-modal') && !!document.querySelector('[data-testid="sample-surface"]')`, 2000, 'review cancelled');
    await review();
    await shot(sessionId, '08c-manual-review');
    await clickSelector(sessionId, '.studio-manual-warning input[type=checkbox]');
    await clickSelector(sessionId, '.studio-adopt-foot .btn-gold');
    await waitFor(sessionId, `!document.querySelector('[data-testid="creation-workspace"]') && !!document.querySelector('[data-testid="object-quickbar"]')`, 4000, 'confirmed rework');
    if (await values() !== expected) throw new Error('thread or stitch lost');
    await waitFor(sessionId, "document.body.innerText.includes('自动更新已暂停')", 2000, 'retained manual changes');
    if (await countObjects() !== priorCount) throw new Error('retrace duplicated regions');
    return 'retained ' + expected;
  });

  await step('back to edit keeps the editor and copy stays clean', async () => {
    await clickSelector(sessionId, '[data-testid="open-creation"]');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="creation-workspace"]')`, 4000, 'creation reopened 2');
    await clickSelector(sessionId, '[data-testid="creation-back"]');
    await waitFor(sessionId, `!document.querySelector('[data-testid="creation-workspace"]') && !!document.querySelector('.studio-workspace--unified')`, 4000, 'back to editor');
    await clickSelector(sessionId, '[data-testid="open-creation"]');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="creation-workspace"]')`, 4000, 'creation reopened 3');
    const text = await evalInPage(sessionId, `document.querySelector('[data-testid="creation-workspace"]').innerText`);
    for (const banned of ['Candidate', 'Artwork Source', 'Provider', '请求快照', 'Mock 演示', '每轮生成都会保存']) {
      if (text.includes(banned)) throw new Error(`banned creation copy: ${banned}`);
    }
    const gold = await evalInPage(sessionId, `[...document.querySelectorAll('[data-testid="creation-workspace"] .btn-gold')].filter(el => !el.disabled).length`);
    if (gold > 1) throw new Error(`creation primary gold buttons = ${gold}`);
    await clickSelector(sessionId, '[data-testid="creation-back"]');
    return 'return/back works, copy clean';
  });

  const rail = async index => {
    const id = 'rail-' + ['objects','sources','sequence','threads'][index-1];
    if (!await evalInPage(sessionId, "!!document.querySelector('[data-testid=" + id + "][aria-pressed=true]')")) await go(id);
  };
  const readIds = selector => evalInPage(sessionId, `[...document.querySelectorAll('${selector}')].map(el => el.dataset.objectId)`);
  const chooseRow = (selector, index, modifier = 'ctrlKey', enabled = false) => evalInPage(sessionId,
    `document.querySelectorAll('${selector}')[${index}].dispatchEvent(new MouseEvent('click', { bubbles:true, ${modifier}:${enabled} }))`);
  const undo = async () => {
    if (!await clickSelector(sessionId, 'button[aria-label="撤销"]')) throw new Error('undo unavailable');
    await sleep(120);
  };
  await step('shared selection across thread, canvas, layers and sequence, batch style and undo', async () => {
    await rail(4);
    const usage = await evalInPage(sessionId, `(() => {
      const count = el => parseInt(el.querySelector('small').innerText.split('·')[1]);
      const row = [...document.querySelectorAll('.studio-thread-main:enabled')].sort((a,b) => count(b)-count(a))[0];
      row.click(); return count(row);
    })()`);
    if (usage < 2 || (await readIds('path.design-object.is-selected')).length !== usage) throw new Error('thread selection mismatch');
    await rail(1);
    if ((await readIds('.studio-object-row.is-active')).length !== usage) throw new Error('thread to layer mismatch');
    await chooseRow('.studio-object-main', 0);
    await chooseRow('.studio-object-main', 2, 'shiftKey', true);
    if ((await readIds('.studio-object-row.is-active')).length !== 3) throw new Error('shift range mismatch');
    await chooseRow('.studio-object-main', 1, 'ctrlKey', true);
    const selected = (await readIds('.studio-object-row.is-active')).sort().join();
    if (selected.split(',').length !== 2 || (await readIds('path.design-object.is-selected')).sort().join() !== selected) throw new Error('canvas selection mismatch');
    await rail(3);
    if ((await readIds('.studio-seq-row.is-active')).sort().join() !== selected) throw new Error('sequence selection mismatch');
    const styles = () => evalInPage(sessionId, `[...document.querySelectorAll('.studio-seq-row')].map(el => el.querySelector('small').textContent)`);
    const before = await styles();
    for (const [field, value] of [['thread','th_blue'], ['stitch','running']]) {
      if (!await evalInPage(sessionId, `(() => {
        const input = document.querySelector('[data-testid="batch-${field}"]');
        if (!input) return false;
        input.value = '${value}'; input.dispatchEvent(new Event('change', { bubbles:true })); return input.value === '${value}';
      })()`)) throw new Error('batch option unavailable ' + field);
    }
    await shot(sessionId, '08d-batch');
    if (!await clickSelector(sessionId, '[data-testid="batch-apply"]')) throw new Error('batch apply unavailable');
    const after = await styles();
    const changed = after.filter((v, i) => v !== before[i]);
    if (changed.length !== 2 || new Set(changed).size !== 1 || !changed[0].includes('Royal Blue') ||
      !await evalInPage(sessionId, `document.querySelectorAll('path.design-object.is-selected[stroke="#1565c0"]').length === 2`)) throw new Error('batch changes ' + changed);
    await undo();
    if (String(await styles()) !== String(before)) throw new Error('batch undo failed');
    return usage + ' same-thread objects, 3 via Shift, 2 after Ctrl, ' + changed[0] + ', one undo';
  });

  await step('locked group is protected, canvas toggle and filtering work, stale proposal closes', async () => {
    await rail(1);
    await chooseRow('.studio-object-main', 0);
    if (!await clickByText(sessionId, '未锁定')) throw new Error('lock control unavailable');
    const locked = await readIds('.studio-object-row.is-active');
    const addPath = `document.querySelector('path.design-object:not(.is-selected)').dispatchEvent(new PointerEvent('pointerdown', { bubbles:true, ctrlKey:true, button:0 }))`;
    await evalInPage(sessionId, addPath);
    await waitFor(sessionId, `document.querySelector('[data-testid="batch-inspector"]')?.innerText.includes('选区含锁定对象')`, 2000, 'lock warning');
    if (await evalInPage(sessionId, `!!document.querySelector('[data-testid="batch-apply"]')`)) throw new Error('locked group can be applied');
    if (!await clickByText(sessionId, '只选可编辑对象')) throw new Error('filter unavailable');
    const filtered = await readIds('.studio-object-row.is-active');
    if (filtered.length !== 1 || filtered[0] === locked[0]) throw new Error('filtered the wrong row');
    await rail(3);
    if (!await evalInPage(sessionId, `(() => {
      const lock = [...document.querySelectorAll('.studio-seq-row')].find(el => el.dataset.objectId === '${locked[0]}');
      return !lock.draggable && [...lock.querySelectorAll('.studio-icon-only')].every(b => b.disabled);
    })()`)) throw new Error('locked sequence row is enabled');
    await clickSelector(sessionId, '[data-testid="sequence-optimize"]');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="sequence-preview"]')`, 2000, 'proposal before undo');
    await undo();
    if (await evalInPage(sessionId, `!!document.querySelector('[data-testid="sequence-preview"]') || !!document.querySelector('.studio-seq-row[draggable=false]')`)) throw new Error('stale preview or lock persisted');
    return 'locked object excluded, undo invalidated the pending proposal';
  });

  await step('cancelling the background planner keeps the existing order and allows retry', async () => {
    await rail(3);
    const before = await readIds('.studio-seq-row');
    await evalInPage(sessionId, 'window.holdSequence = true');
    try {
      await clickSelector(sessionId, '[data-testid="sequence-optimize"]');
      await waitFor(sessionId, 'window.sequenceRuns.at(-1)?.size === 15 && !window.sequenceRuns.at(-1).terminated', 3000, 'pending sequence job');
      await clickSelector(sessionId, '[data-testid="sequence-cancel"]');
      await waitFor(sessionId, `window.sequenceRuns.at(-1).terminated && !!document.querySelector('[data-testid="sequence-optimize"]')`, 3000, 'planner terminated');
      if (String(await readIds('.studio-seq-row')) !== String(before)) throw new Error('cancel changed sequence');
    } finally {
      await evalInPage(sessionId, 'window.holdSequence = false');
    }
    return 'pending worker terminated, 15 positions unchanged';
  });

  await step('multi-row drop, preview, optimization and undo preserve layer order and manual stitches', async () => {
    await rail(1);
    const layers = await readIds('.studio-object-row');
    await rail(3);
    const order = () => readIds('.studio-seq-row');
    const before = await order();
    await chooseRow('.studio-seq-main', 0);
    await chooseRow('.studio-seq-main', 2, 'ctrlKey', true);
    const { x, from, to } = await evalInPage(sessionId, `(() => {
      const rows = document.querySelectorAll('.studio-seq-row');
      rows[0].scrollIntoView({block:'start'});
      const start = rows[0].getBoundingClientRect();
      const target = rows[3].getBoundingClientRect();
      return { x:start.x + 47, from:start.top + start.height / 2, to:target.bottom - 10 };
    })()`);
    const mouse = (type, y) => send('Input.dispatchMouseEvent', {
      type, x, y, button:'left', buttons:type === 'mouseReleased' ? 0 : 1, clickCount:1,
    }, sessionId);
    await mouse('mousePressed', from);
    for (let i = 1; i <= 12; i++) await mouse('mouseMoved', from + (to - from) * i / 12);
    await mouse('mouseMoved', to);
    await mouse('mouseReleased', to);
    await sleep(120);
    const moved = await order();
    if (String(moved) !== String([before[1],before[3],before[0],before[2],...before.slice(4)])) throw new Error('drop order mismatch');
    await clickSelector(sessionId, '[data-testid="sequence-optimize"]');
    const estimate = await waitFor(sessionId, `document.querySelector('[data-testid="sequence-preview"]')?.innerText`, 2000, 'optimization preview');
    if (String(await order()) !== String(moved)) throw new Error('preview mutated original');
    await shot(sessionId, '08e-sequence');
    if (!await clickSelector(sessionId, '[data-testid="sequence-apply"]')) throw new Error('no improvement on mixed sequence');
    if (String(await order()) === String(moved)) throw new Error('apply did not update order');
    await rail(1);
    if (String(await readIds('.studio-object-row')) !== String(layers)) throw new Error('layer order changed');
    await rail(3);
    await undo();
    if (String(await order()) !== String(moved)) throw new Error('optimization undo failed');
    await undo();
    if (String(await order()) !== String(before)) throw new Error('drop undo failed');
    await rail(1);
    if (!await evalInPage(sessionId, `document.body.innerText.includes('自动更新已暂停')`)) throw new Error('manual stitches unprotected');
    return estimate.split('\n').slice(0,5).join(' ');
  });

  await step('save, close and recent project card with thumbnail', async () => {
    await evalInPage(sessionId, `document.querySelector('[data-testid="project-menu-button"]')?.click()`);
    await waitFor(sessionId, `!!document.querySelector('.project-menu')`, 3000, 'project menu');
    const clickedSave = await evalInPage(
      sessionId,
      `(() => { const b = [...document.querySelectorAll('.project-menu button')].find(el => el.textContent.trim() === '保存'); if (!b) return false; b.click(); return true; })()`,
    );
    if (!clickedSave) throw new Error('save menu item missing');
    await sleep(800);
    const saveError = await evalInPage(sessionId, `document.body.innerText.split('\\n').find(line => line.includes('保存失败'))`);
    if (saveError) throw new Error(saveError);
    await evalInPage(sessionId, `document.querySelector('[data-testid="project-menu-button"]')?.click()`);
    await waitFor(sessionId, `!!document.querySelector('.project-menu')`, 3000, 'project menu 2');
    const clickedClose = await evalInPage(
      sessionId,
      `(() => { const b = [...document.querySelectorAll('.project-menu button')].find(el => el.textContent.trim() === '关闭项目'); if (!b) return false; b.click(); return true; })()`,
    );
    if (!clickedClose) throw new Error('close project menu item missing');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="launcher"]')`, 8000, 'launcher after close');
    await waitFor(sessionId, `!!document.querySelector('.home-gallery article')`, 5000, 'recent hero card');
    const card = await evalInPage(
      sessionId,
      `(() => {
        const hero = document.querySelector('.home-gallery article');
        return {
          text: hero?.innerText ?? '',
          thumb: !!hero?.querySelector('.home-thumb-img'),
          gold: [...document.querySelectorAll('.btn-gold')].filter(el => !el.disabled).length,
        };
      })()`,
    );
    if (!card.thumb) throw new Error('recent card thumbnail missing');
    if (!await evalInPage(sessionId, "document.querySelector('.home-gallery article').offsetHeight < 160")) throw Error('recent card overflow');
    if (!card.text.includes('mm')) throw new Error('recent continue button missing');
    if (card.gold !== 1) throw new Error(`home gold primary after recent = ${card.gold}`);
    await shot(sessionId, '09-home-with-recent');
    await clickSelector(sessionId, '.home-gallery article button');
    await waitFor(sessionId, `!!document.querySelector('.studio-workspace--unified')`, 8000, 'editor reopened from recent');
    await waitFor(sessionId, `document.body.innerText.includes('自动更新已暂停')`, 3000, 'manual stitch protection restored on reopen');
    return 'saved with stitch edits, recent card with thumbnail, reopened';
  });

  await step('saved local bitmap restores its original and preprocessing settings', async () => {
    await rail(2);
    const opened = await evalInPage(sessionId, `(() => {
      const local = [...document.querySelectorAll('.studio-source-main')].find(el => el.innerText.includes('smoke-image.png'));
      local?.click();
      return !!local;
    })()`);
    if (!opened) throw new Error('local source missing');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="sample-surface"]')`, 10000, 'reopened local bitmaps');
    const colors = await evalInPage(sessionId, `document.querySelector('[data-testid="trace-colors"]').value`);
    if (colors !== '4') throw new Error('lost preprocessing settings');
    return 'max colors=' + colors;
  });

  await step('2048px trace remains responsive and aborts superseded work', async () => {
    const kinds = await evalInPage(sessionId, 'window.rasterRuns.map(run => run.kind)');
    if (!['inspect', 'trace', 'cutout'].every(kind => kinds.includes(kind))) throw new Error('missing raster worker ' + kinds);
    await evalInPage(sessionId, `(() => {
      window.rasterRuns.length = 0;
      const c = document.createElement('canvas');
      c.width = c.height = 2048;
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
      ['#1c635f','#d75351','#e9b63f','#7d3f65','#3671b3','#4e9f6e'].forEach((color, i) => {
        g.fillStyle = color;
        g.fillRect(256 + (i % 3) * 512, 256 + Math.floor(i / 3) * 768, 512, 768);
      });
      window.aemb.design.pickDesignFile = async () => ({
        kind: 'image', fileName: 'large.png', mime: 'image/png', dataBase64: c.toDataURL().split(',')[1],
      });
    })()`);
    await clickSelector(sessionId, '[data-testid="import-pick"]');
    await waitFor(sessionId, "window.rasterRuns.at(-1)?.kind === 'trace'", 8000, 'large trace started');
    await setValue(sessionId, '[data-testid="trace-colors"]', '6');
    await waitFor(sessionId, "window.rasterRuns.at(-1)?.colors === 6", 20000, 'replacement trace');
    const runs = await evalInPage(sessionId, 'window.rasterRuns');
    const [inspect, interrupted, latest] = runs;
    if (runs.length !== 3 || inspect.width !== 2048 || !interrupted.terminated || interrupted.elapsed !== undefined ||
        !latest.terminated || latest.count !== 6 || latest.width !== 2048 || latest.sentOriginal || latest.ticks < 3) {
      throw new Error(JSON.stringify(runs));
    }
    await waitFor(sessionId, `document.querySelector('.creation-preview-caption')?.innerText.includes('6 个对象') &&
      !document.querySelector('[data-testid="import-primary-action"]').disabled`, 5000, 'six full-resolution regions');
    return '2048px, 6 regions, previous worker terminated, ' + latest.ticks + ' UI ticks in ' + latest.elapsed + ' ms';
  });

  await step('stop keeps the original and parameters available for retry', async () => {
    const count = await evalInPage(sessionId, 'window.rasterRuns.length');
    await setValue(sessionId, '[data-testid="trace-colors"]', '7');
    await waitFor(sessionId, `window.rasterRuns.length > ${count}`, 5000, 'next worker started');
    await clickSelector(sessionId, '[data-testid="trace-cancel"]');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="trace-resume"]')`, 3000, 'stopped');
    const stopped = await evalInPage(sessionId, `window.rasterRuns.at(-1).terminated &&
      !window.rasterRuns.at(-1).elapsed && document.querySelector('[data-testid="import-primary-action"]').disabled`);
    if (!stopped) throw new Error('cancel did not stop the job or disable join');
    await waitFor(sessionId, `document.querySelector('.creation-trace-pending img')?.naturalWidth === 2048`, 3000, 'stopped original visible');
    await evalInPage(sessionId, `document.querySelector('.creation-trace-pending img').decode().then(() =>
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))`);
    await waitFor(sessionId, `(() => {
      const el = document.querySelector('[data-testid="trace-resume"]');
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    })()`, 3000, 'retry is clickable');
    await shot(sessionId, '10-stopped-trace');
    await clickByText(sessionId, '原图');
    await waitFor(sessionId, `document.querySelector('[data-testid="import-original-preview"]')?.naturalWidth === 2048`, 3000, 'original retained');
    await clickByText(sessionId, '分区预览');
    await clickSelector(sessionId, '[data-testid="trace-resume"]');
    await waitFor(sessionId, `window.rasterRuns.at(-1)?.colors === 7 &&
      !document.querySelector('[data-testid="import-primary-action"]').disabled`, 20000, 'retry with retained settings');
    return '2048px original preserved, max colors=7, retry ready';
  });

  await step('split a traced region and choose which child inherits its thread and stitch', async () => {
    await evalInPage(sessionId, `(() => {
      const c = document.createElement('canvas');
      c.width = c.height = 120;
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0,0,120,120);
      ['#b52e32','#ef4545','#124aaf'].forEach((color, i) => {
        g.fillStyle = color; g.fillRect(10 + 30*i,18,30,72);
      });
      window.aemb.design.pickDesignFile = async () => ({
        kind: 'image', fileName:'split.png', mime:'image/png', dataBase64:c.toDataURL().split(',')[1],
      });
    })()`);
    const pick = async count => {
      await clickSelector(sessionId, '[data-testid="import-pick"]');
      await waitFor(sessionId, `document.querySelector('.creation-preview-caption')?.innerText.includes('split.png') ||
        (window.rasterRuns.at(-1)?.width === 120 && !!document.querySelector('[data-testid="sample-surface"]'))`, 8000, 'split image');
      await setValue(sessionId, '[data-testid="trace-colors"]', String(count));
      await waitFor(sessionId, `window.rasterRuns.at(-1)?.colors === ${count} &&
        document.querySelector('.creation-preview-caption')?.innerText.includes('${count} 个对象') &&
        !document.querySelector('[data-testid="import-primary-action"]').disabled`, 8000, 'split preview ' + count);
      await clickSelector(sessionId, '[data-testid="import-primary-action"]');
    };
    await pick(2);
    await waitFor(sessionId, `!!document.querySelector('[data-testid="batch-inspector"]')`, 5000, 'two new regions');
    await rail(1);
    const old = await readIds('.studio-object-row.is-active');
    if (old.length !== 2) throw new Error('expected two joined regions');
    const select = (field, value) => evalInPage(sessionId, `(() => {
      const el = document.querySelector('[data-testid="${field}"]');
      el.value = '${value}'; el.dispatchEvent(new Event('change', { bubbles:true }));
    })()`);
    await select('batch-thread','th_black');
    await select('batch-stitch','running');
    await clickSelector(sessionId, '[data-testid="batch-apply"]');
    await clickSelector(sessionId, '[data-testid="open-creation"]');
    await clickSelector(sessionId, '[data-testid="creation-tab-import"]');
    await pick(3);
    await waitFor(sessionId, `!!document.querySelector('[data-testid="region-pairing"]')`, 4000, 'unmatched pair controls');
    const link = await evalInPage(sessionId, `(() => {
      const prior = document.querySelector('[data-testid="region-prior"]');
      const incoming = document.querySelector('[data-testid="region-target"]');
      return {id:prior.value, choices:incoming.options.length, next:incoming.options[2]?.value};
    })()`);
    if (link.choices !== 3 || !old.includes(link.id)) throw new Error('unmatched regions ' + JSON.stringify(link));
    await clickSelector(sessionId, '.studio-manual-warning input[type=checkbox]');
    await select('region-target', link.next);
    if (!await evalInPage(sessionId, `document.querySelector('.studio-adopt-foot .btn-gold').disabled &&
      [...document.querySelectorAll('.studio-impact-cell strong')].map(e=>e.innerText).join() === '1,1,1,0'`)) throw new Error('pairing failed to refresh impact or clear confirmation');
    await clickSelector(sessionId, '.studio-manual-warning input[type=checkbox]');
    await evalInPage(sessionId, `document.querySelector('[data-testid="region-pairing"]').scrollIntoView({block:'center'})`);
    await shot(sessionId, '11-region-link');
    await clickSelector(sessionId, '.studio-adopt-foot .btn-gold');
    await waitFor(sessionId, `!document.querySelector('[data-testid="creation-workspace"]')`, 5000, 'split committed');
    const active = await readIds('.studio-object-row.is-active');
    if (active.length !== 3 || !old.every(id => active.includes(id))) throw new Error('split did not retain both existing IDs');
    await clickSelector(sessionId, `.studio-object-row[data-object-id="${link.id}"] .studio-object-main`);
    const attrs = await evalInPage(sessionId, `[...document.querySelectorAll('[data-testid="object-quickbar"] select')].map(s=>s.value).join('|')`);
    if (attrs !== 'th_black|running') throw new Error('linked child lost manual setup');
    return '2 regions to 3, chosen child inherited original ID, ' + attrs;
  });

  await step('import the verified DST, preserve the original on cancel and explicitly convert to objects', async () => {
    await evalInPage(sessionId, `(async () => {
      const bytes = new Uint8Array(await window.producedDst.arrayBuffer());
      const dataBase64 = btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
      window.aemb.design.pickDesignFile = async () => ({
        kind: 'embroidery', fileName: 'roundtrip.dst', format: 'dst', dataBase64,
      });
    })()`);
    await go('creation-tab-import');
    await go('import-pick');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=machine-raw-export-cta]')", 12000, 'raw import');
    await atStage('workflow-stitches');
    await go('machine-raw-export-cta');
    await waitFor(sessionId, "document.querySelector('[data-testid=export-raw-machine-button]')?.disabled === false && document.querySelector('[data-testid=export-dst-button]')?.disabled === true", 3000, 'independent export paths');
    await evalInPage(sessionId, `(() => {
      const click = HTMLAnchorElement.prototype.click;
      const createURL = URL.createObjectURL;
      let original;
      URL.createObjectURL = (blob) => {
        if (blob.type === 'application/octet-stream') original = blob;
        return createURL.call(URL, blob);
      };
      HTMLAnchorElement.prototype.click = function() {
        if (!this.download.toLowerCase().endsWith('.dst')) return click.call(this);
        window.sameDst = Promise.all([window.producedDst.arrayBuffer(), original.arrayBuffer()]).then(([a,b]) => {
          const copy = new Uint8Array(b);
          return a.byteLength === b.byteLength && new Uint8Array(a).every((v,i) => v === copy[i]);
        });
      };
      window.restoreDownload = () => {
        HTMLAnchorElement.prototype.click = click;
        URL.createObjectURL = createURL;
      };
    })()`);
    try {
      await go('export-raw-machine-button');
      await waitFor(sessionId, "!!document.querySelector('.export-result-card.is-ok') && !!window.sameDst", 5000, 'verified original');
      if (!await evalInPage(sessionId, 'window.sameDst')) throw Error('different raw bytes');
    } finally { await evalInPage(sessionId, 'window.restoreDownload()'); }
    await clickSelector(sessionId, 'button[aria-label="关闭导出弹窗"]');
    await go('convert-machine-preview');
    await waitFor(sessionId, "document.querySelector('.machine-conversion-preview')?.naturalWidth > 0", 4000, 'converted paths');
    await shot(sessionId, '20-conversion');
    await clickSelector(sessionId, 'button[aria-label="关闭采用面板"]');
    if (!await evalInPage(sessionId, "!!document.querySelector('[data-testid=machine-raw-export-cta]')")) throw Error('preview replaced raw plan');
    await go('convert-machine-preview');
    await waitFor(sessionId, "!!document.querySelector('.studio-adopt-foot .btn-gold')", 3000, 'adoptable');
    await clickSelector(sessionId, '.studio-adopt-foot .btn-gold');
    await waitFor(sessionId, "!document.querySelector('.studio-adopt-modal') && !document.querySelector('[data-testid=machine-raw-export-cta]') && !!document.querySelector('.studio-object-row.is-active')", 6000, 'editable objects');
    await atStage('workflow-stitches');
    return 'original DST byte-identical, preview cancelled, confirmed open paths=' + await evalInPage(sessionId, "document.querySelectorAll('.studio-object-row.is-active').length");
  });

  await step('blank canvas supports direct drawing followed by automatic stitch planning', async () => {
    await waitFor(sessionId, "document.querySelector('[data-testid=workflow-quality]')?.disabled === false", 15000, 'converted plan ready');
    await go('project-menu-button');
    await clickByText(sessionId, '关闭项目');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=home-start-blank]')", 5000, 'return to launcher');
    await go('home-start-blank');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=empty-draw-start]')", 5000, 'drawing entry');
    await shot(sessionId, '21-blank');
    await go('empty-draw-start');
    await waitFor(sessionId, "!!document.querySelector('svg.design-canvas.is-drawing-tool')", 3000, 'blank drawing tool');
    await clickSelector(sessionId, 'button[aria-label="椭圆"]');
    await drag(sessionId, 'svg.design-canvas', 108, 75);
    await go('rail-objects');
    await waitFor(sessionId, "document.querySelectorAll('.studio-object-row').length === 1 && document.querySelector('.studio-object-main')?.innerText.includes('椭圆')", 3000, 'first object');
    await go('workflow-objects');
    await atStage('workflow-objects');
    await waitFor(sessionId, "document.querySelector('[data-testid=workflow-quality]')?.disabled === false && !document.querySelector('[data-testid=player-play]')?.disabled", 10000, 'automatic plan');
    return 'ellipse drawn with pointer, one selected object, quality available';
  });

  const closeToHome = async () => {
    await go('go-home');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=home-start-blank]')", 5000, 'return to launcher');
  };
  await step('help and model settings support keyboard focus and dismissal', async () => {
    await closeToHome();
    for (const [label, id] of [['帮助','help-dialog'],['设置','model-setup-dialog']]) {
      await evalInPage(sessionId, `(() => {
        const trigger = [...document.querySelectorAll('.home-links button')].find(el => el.innerText.trim() === '${label}');
        trigger.focus(); trigger.click(); return true;
      })()`);
      await waitFor(sessionId, "document.activeElement?.closest('[data-testid=" + id + "]') != null", 3000, 'dialog has focus');
      await shot(sessionId, '21-' + id);
      await evalInPage(sessionId, "document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {bubbles:true,key:'Tab',shiftKey:true}))");
      if (!await evalInPage(sessionId, "document.activeElement.closest('[role=dialog]') != null && document.activeElement.getAttribute('aria-label') !== '关闭'")) throw Error('Shift Tab did not wrap');
      await evalInPage(sessionId, "document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {bubbles:true,key:'Escape'}))");
      await waitFor(sessionId, "!document.querySelector('[role=dialog]') && document.activeElement?.innerText.trim() === '" + label + "'", 3000, 'dialog returns focus');
    }
  });
  await step('home reference image and keyboard submission reach a stitch preview', async () => {
    await evalInPage(sessionId, `(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 256;
      const paint = canvas.getContext('2d');
      paint.fillStyle = '#527762';
      paint.fillRect(40,40,160,160);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      const reference = new DataTransfer();
      reference.items.add(new File([blob], 'leaf.png',{type:'image/png'}));
      const input = document.querySelector('.home-composer input[type=file]');
      input.files = reference.files;
      input.dispatchEvent(new Event('change', {bubbles:true}));
      window.testOriginalGenerate = window.aemb.ai.generate;
      window.aemb.ai.generate = options => {
        window.sentHomeReference = !!options.request.baseImage;
        return window.testOriginalGenerate(options);
      };
      return true;
    })()`);
    try {
      await waitFor(sessionId, "document.querySelector('.home-reference')?.innerText.includes('leaf.png')", 5000, 'attached reference');
      await setValue(sessionId, '[data-testid=home-prompt]', '把叶片变成两片');
      await evalInPage(sessionId, "document.querySelector('[data-testid=home-prompt]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}))");
      await waitFor(sessionId, "window.sentHomeReference && !!document.querySelector('[data-testid=sample-surface]')", 16000, 'reference image-edit preview');
      await go('ai-primary-action');
      await waitFor(sessionId, "document.querySelector('[data-testid=workflow-quality]')?.disabled === false", 12000, 'reference ready');
    } finally { await evalInPage(sessionId, 'window.aemb.ai.generate = window.testOriginalGenerate;true'); }
  });
  await step('home prompt starts generation, isolated adoption undoes in one action', async () => {
    await closeToHome();
    await setValue(sessionId, '[data-testid=home-prompt]', '春日花园里的红色小花');
    await go('home-start-ai');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=sample-surface]')", 16000, 'hands-free preview');
    await go('ai-primary-action');
    await waitFor(sessionId, "document.querySelector('[data-testid=workflow-quality]')?.disabled === false", 12000, 'automatic quality');
    await clickSelector(sessionId, 'button[aria-label="撤销"]');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=empty-draw-start]')", 5000, 'one undo');
    await clickSelector(sessionId, 'button[aria-label="重做"]');
    await waitFor(sessionId, "document.querySelector('[data-testid=workflow-quality]')?.disabled === false", 12000, 'redo');
    await go('project-menu-button');
    await setValue(sessionId, '[data-testid=project-name]', '花园');
    await evalInPage(sessionId, "document.querySelector('[data-testid=project-name]').focus();document.querySelector('[data-testid=project-name]').blur()");
    await go('project-menu-button');
    await waitFor(sessionId, "document.querySelector('.project-switch-copy strong')?.textContent === '花园'", 3000, 'rename');
    return 'one click -> stitched preview, adoption, undo, redo and rename';
  });
  await step('failed model requests retain their input and can be retried', async () => {
    await closeToHome();
    await evalInPage(sessionId, "window.generateImage = window.aemb.ai.generate; window.aemb.ai.generate = async () => { throw Error('服务暂时不可用'); }; true");
    try {
      await setValue(sessionId, '[data-testid=home-prompt]', '花瓶里的康乃馨');
      await go('home-start-ai');
      await waitFor(sessionId, "document.querySelector('[data-testid=ai-primary-action]')?.innerText.includes('重试') && document.querySelector('[data-testid=ai-composer-input]')?.value === '花瓶里的康乃馨'", 8000, 'restored prompt and retry');
      await shot(sessionId, '21a-retry');
    } finally { await evalInPage(sessionId, 'window.aemb.ai.generate = window.generateImage; true'); }
    await go('ai-primary-action');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=sample-surface]')", 12000, 'retried trial');
    return 'failed fixture, editable original, recovered preview';
  });
  await step('draft dimensions and colors survive recalculation, undo restores the original canvas', async () => {
    await closeToHome();
    await go('home-local-example');
    const ready = () => waitFor(sessionId, "!!document.querySelector('[data-testid=sample-surface]') && !document.querySelector('[data-testid=import-primary-action]').disabled", 16000, 'trial');
    await ready();
    await setValue(sessionId, '.creation-color-strip input', '#143f62');
    await ready();
    const width = '.creation-form .studio-geometry input';
    await evalInPage(sessionId, "document.querySelector('" + width + "').focus()");
    await setValue(sessionId, width, '96');
    await evalInPage(sessionId, "document.querySelector('" + width + "').blur()");
    await ready();
    await waitFor(sessionId, "document.querySelector('[data-testid=sample-surface]')?.getAttribute('viewBox') === '0 0 96 120' && document.querySelector('.creation-color-strip input').value === '#143f62'",5000,'resized preview and original color mapping');
    await go('import-primary-action');
    await waitFor(sessionId, "document.querySelector('.studio-summary')?.innerText.includes('96 × 120') && document.querySelector('[data-testid=workflow-quality]')?.disabled === false", 14000, 'adopt dimensions');
    await clickSelector(sessionId, 'button[aria-label="撤销"]');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=empty-draw-start]') && document.body.innerText.includes('120 × 120')", 5000, 'atomic canvas undo');
    return '120 -> 96 -> 120, one undo';
  });
  await step('SVG drop can stop a pending trial, retry and restore the adopted project', async () => {
    await closeToHome();
    await evalInPage(sessionId, `(() => {
      const host = window.aemb.engine;
      window.digitizeNormally = host.digitize;
      host.digitize = () => new Promise(resolve => { window.completeOldTrial = resolve; });
      const items = new DataTransfer();
      items.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><path d="M20 20L70 20L70 80L20 80Z" fill="#40865e"/></svg>'], '茶叶.svg', {type:'image/svg+xml'}));
      document.querySelector('.home').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:items}));
    })()`);
    try {
      await waitFor(sessionId, "!!window.completeOldTrial && !!document.querySelector('[data-testid=cancel-trial]')", 8000, 'pending trial');
      await go('cancel-trial');
      await waitFor(sessionId, "document.querySelector('[data-testid=import-primary-action]')?.disabled && document.body.innerText.includes('已停止试算')",3000,'cancel blocks adoption');
    } finally { await evalInPage(sessionId, 'window.aemb.engine.digitize = window.digitizeNormally; window.completeOldTrial?.(null); true'); }
    await clickByText(sessionId, '重新试算');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=sample-surface]')", 8000, 'retried SVG');
    await go('import-primary-action');
    await waitFor(sessionId, "document.querySelector('[data-testid=workflow-quality]')?.disabled === false && !!window.localStorage.getItem('aemb.preview.recovery.v1')", 16000, 'auto recovery');
    await send('Page.reload', {}, sessionId);
    await waitFor(sessionId, "document.querySelector('[role=dialog]')?.innerText.includes('茶叶')", 12000, 'recovery dialog');
    await shot(sessionId, '21b-recovery');
    await clickByText(sessionId, '恢复草稿');
    await waitFor(sessionId, "document.querySelector('.project-switch-copy strong')?.innerText.includes('茶叶') && document.querySelectorAll('.studio-object-row').length === 1", 7000, 'restored SVG');
    return 'SVG -> cancel -> retry -> adoption -> reload and restore';
  });
  await step('100k stitches in the live canvas support zoom, lookup and playback', async () => {
    await closeToHome();
    const { build } = await import('esbuild');
    const bundle = await build({entryPoints:['packages/core/src/dst.ts'], bundle:true, write:false, platform:'node', format:'esm'});
    const {encodeDst} = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
    const bytes = encodeDst(Array.from({length:100000}, (_,i) => ({
      kind:'normal', x: (Math.floor(i / 100) % 2 ? 99 - i % 100 : i % 100) + 1,
      y: 1 + Math.floor(i / 100) / 10,
    })));
    await evalInPage(sessionId, "window.aemb.design.pickDesignFile = async () => ({kind:'embroidery',fileName:'performance.dst',format:'dst',dataBase64:'" + Buffer.from(bytes).toString('base64') + "'});true");
    const importStart = Date.now();
    await go('home-start-import');
    await waitFor(sessionId, "Number(document.querySelector('.studio-timeline-range')?.max) >= 100000", 30000, 'full 100k file');
    const frame = async fn => {
      const start = Date.now();
      await fn();
      await evalInPage(sessionId, "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
      return Date.now() - start;
    };
    await evalInPage(sessionId, "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    const importMs = Date.now() - importStart;
    const zoomMs = await frame(() => clickSelector(sessionId, 'button[aria-label="放大"]'));
    if (await evalInPage(sessionId, "document.querySelector('.studio-zoom-label').textContent === '100%'")) throw Error('zoom did not change');
    await go('view-stitch');
    await waitFor(sessionId, "!!document.querySelector('.stitch-locator input')", 6000, 'record locator');
    await setValue(sessionId, '.stitch-locator input', 80000);
    const selectMs = await frame(() => clickSelector(sessionId, '.stitch-locator [type=submit]'));
    await waitFor(sessionId, "!!document.querySelector('.stitch-edit-point.is-selected')", 5000, 'point selected');
    await shot(sessionId, '22-large-file');
    const switchMs = await frame(() => go('view-thread'));
    await waitFor(sessionId, "!!document.querySelector('.stitch-overlay canvas')", 5000, 'completed thread bitmap');
    await shot(sessionId, '22b-large-thread');
    const inkSample = () => evalInPage(sessionId, `(() => {
      const canvas = document.querySelector('.stitch-overlay canvas');
      const data = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      let total = 0;
      for(let i = 3; i < data.length; i += 512) total += data[i];
      return total;
    })()`);
    const allInk = await inkSample();
    const scrubMs = await frame(() => setValue(sessionId, '.studio-timeline-range', 91023));
    await go('player-play');
    await waitFor(sessionId, "Number(document.querySelector('.studio-timeline-range').value) > 91023", 5000, 'animated prefix');
    await go('player-play');
    const replayMs = await frame(() => setValue(sessionId, '.studio-timeline-range', 93000));
    const partialInk = await inkSample();
    if (!(partialInk > 0 && partialInk < allInk)) throw Error('Large thread bitmap did not rewind');
    const end = await evalInPage(sessionId, "Number(document.querySelector('.studio-timeline-range').max)");
    await frame(() => setValue(sessionId, '.studio-timeline-range', end));
    if (await inkSample() !== allInk) throw Error('Incomplete restoration after seeking');
    return JSON.stringify({importMs,zoomMs,selectMs,switchMs,scrubMs,replayMs});
  });

  const binary = resolve('engines/target/release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine');
  if (server && existsSync(binary)) await step('local example passes Rust trial, production check and verified DST', async () => {
    await closeToHome();
    const {checkLocalDesign} = await import('./studio-rust-smoke.mjs');
    return checkLocalDesign({binary, evaluate:expr => evalInPage(sessionId,expr), click:go, capture:name => shot(sessionId,name)});
  });

  await step('no console errors', async () => {
    const errors = events
      .filter((event) => event.method === 'Runtime.exceptionThrown')
      .map((event) => event.params?.exceptionDetails?.text ?? 'exception');
    const logErrors = events
      .filter((event) => event.method === 'Log.entryAdded' && event.params?.entry?.level === 'error')
      .map((event) => event.params.entry.text);
    if (errors.length > 0 || logErrors.length > 0) {
      throw new Error(`exceptions=${JSON.stringify(errors.slice(0, 3))} logErrors=${JSON.stringify(logErrors.slice(0, 3))}`);
    }
    return 'none';
  });

  writeFileSync(join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
  console.log('---');
  for (const entry of report.steps) {
    console.log(`${entry.ok ? 'PASS' : 'FAIL'} ${entry.name}${entry.ok ? '' : ` :: ${entry.error}`}`);
  }
  const failed = report.steps.filter((entry) => !entry.ok);
  await server?.close();
  await send('Browser.close').catch(() => undefined);
  await sleep(400);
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
