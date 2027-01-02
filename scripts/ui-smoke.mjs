/**
 * Headless Chrome UI smoke for the refactored editor:
 * home (project hub) → AI image generation → multi-turn edit → local remove background →
 * join canvas → embedded import → back/return → save/recent cards → copy/density checks.
 *
 * Usage: node scripts/ui-smoke.mjs [url | --built]
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Only servers that this process starts on loopback accept a local photo.
const built = process.argv[2] === '--built';
const bind = { host: '127.0.0.1', port: 5195, strictPort: false };
const server = built
  ? await (await import('vite')).preview({ root: 'apps/desktop', mode: 'web', preview: bind })
  : process.argv[2] ? null : await (await import('vite')).createServer({ root: 'apps/desktop', server: bind });
if (!built) await server?.listen();
const URL_TARGET = server ? server.resolvedUrls.local[0] : process.argv[2];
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
      if (hit === el || (el.matches('svg.design-canvas,svg.trace-brush-canvas') && el.contains(hit)) || (el.classList.contains('stitch-edit-point') && hit?.closest('.design-canvas'))) return { x, y };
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
  const systemTheme = value => send('Emulation.setEmulatedMedia', {
    features: value ? [{ name:'prefers-color-scheme', value }] : []
  }, sessionId);
  const theme = async value => {
    await evalInPage(sessionId, `(() => {
      const el = document.querySelector('[data-testid=theme-picker]');
      el.value = '${value}';
      el.dispatchEvent(new Event('change', {bubbles:true}));
    })()`);
    await waitFor(sessionId, "document.documentElement.dataset.appearance === '"+value+"'");
  };
  await step('theme follows the system live, respects overrides and persists on reload', async () => {
    const resolved = value => waitFor(sessionId, "getComputedStyle(document.documentElement).colorScheme === '"+value+"'");
    try {
      await systemTheme('dark');
      await resolved('dark');
      await shot(sessionId, 'dark-home');
      await theme('light');
      await resolved('light');
      await theme('dark');
      await systemTheme('light');
      await resolved('dark');
      await send('Page.reload', {}, sessionId);
      await sleep(350);
      await waitFor(sessionId, "document.querySelector('[data-testid=theme-picker]')?.value === 'dark'", 8000, 'saved theme');
      await resolved('dark');
      await theme('system');
      await resolved('light');
    } finally { await systemTheme(null); }
  });
  await evalInPage(sessionId, `(() => {
    window.rasterRuns = [];
    window.sequenceRuns = [];
    window.Worker = class extends Worker {
      postMessage(data, ...args) {
        if (Array.isArray(data?.rows) && data.paths instanceof Map) {
          this.sequence = { size:data.rows.length, terminated:false };
          window.sequenceRuns.push(this.sequence);
          if (window.holdSequence) return;
        }
        if (['inspect', 'trace', 'cutout'].includes(data?.kind)) {
          const run = this.run = { kind: data.kind, start: performance.now(), ticks: 0 };
          window.rasterRuns.push(run);
          this.timer = setInterval(() => run.ticks++, 16);
          // Production traces can finish before the next 200 ms poll.
          if (data.kind === 'trace') window.traceStarted?.();
          this.addEventListener('message', ({ data }) => {
            run.elapsed = Math.round(performance.now() - run.start);
            run.width = data.result?.widthPx;
            run.analysis = data.result?.analysis;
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
  const pointerOn = async (selector, click = true) => {
    const point = await evalInPage(sessionId, `(() => {
      const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      if (!r.width || !r.height) throw Error('control not visible');
      return {x:r.left+r.width/2, y:r.top+r.height/2};
    })()`);
    for (const type of click ? ['mouseMoved','mousePressed','mouseReleased'] : ['mouseMoved']) {
      await send('Input.dispatchMouseEvent',{type, ...point, button:'left', clickCount:1},sessionId);
    }
  };
  const checkOptionGutters = async () => {
    await waitFor(sessionId,"!!document.querySelector('.select-popup [aria-selected=true]')",2000,'popup');
    await settleMotion(sessionId);
    const gutters = await evalInPage(sessionId,`(() => {
      const popup=document.querySelector('.select-popup');
      const list=popup.getBoundingClientRect();
      const option=popup.querySelector('[aria-selected=true]').getBoundingClientRect();
      return [option.left-list.left, list.right-option.right, list.left, innerWidth-list.right];
    })()`);
    if (Math.abs(gutters[0]-gutters[1])>1 || Math.min(...gutters)<0) throw Error('option gutters '+gutters);
  };
  const checkIconCenter = async selector => {
    const offset = await evalInPage(sessionId, `(() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      const rect = button.getBoundingClientRect();
      const icon = button.querySelector('svg').getBoundingClientRect();
      return Math.max(Math.abs(icon.left + icon.right - rect.left - rect.right),
        Math.abs(icon.top + icon.bottom - rect.top - rect.bottom)) / 2;
    })()`);
    if (offset > 0.5) throw Error(selector + ' icon off center by ' + offset + 'px');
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
  await step('home menu, appearance dropdown and image tooltip', async () => {
    await pointerOn('[data-testid=ai-add-image]',false);
    await waitFor(sessionId,"document.querySelector('.action-hint')?.innerText === '添加图片'",2500,'image tooltip');
    await shot(sessionId,'home-image-tip');
    await pointerOn('[data-testid=home-menu]');
    await waitFor(sessionId,"document.querySelector('#home-options')?.offsetWidth > 0",2000,'opened menu');
    await shot(sessionId,'home-options');
    await pointerOn('[data-testid=theme-picker]');
    await checkOptionGutters();
    await shot(sessionId,'home-appearance');
    await pointerOn('.select-popup [role=option]:first-child');
    await settleMotion(sessionId);
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},sessionId);
    await waitFor(sessionId,"document.activeElement?.matches('[data-testid=home-menu][aria-expanded=false]')",2000,'closed menu');
  });
  await step('dialogs fade both ways and release focus immediately on dismissal', async () => {
    try {
      await motionPreference('no-preference');
      await go('home-menu');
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
    if (!await evalInPage(sessionId, "document.querySelector('[data-testid=home-prompt]').value.startsWith('保留草稿') && document.querySelector('[data-testid=home-prompt]').value.includes('雏菊')")) throw Error('example lost the draft');
    await setValue(sessionId, '[data-testid=home-prompt]', '');
    if (!await evalInPage(sessionId, "document.querySelector('[data-testid=home-start-ai]').disabled")) throw Error('empty submit enabled');
    await go('home-start-blank');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=open-creation]')", 5000, 'blank canvas');
    await go('open-creation');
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

  const originalVisible = `document.querySelector('[data-testid=ai-original]')?.naturalWidth > 0 &&
    document.querySelector('[aria-label=图案预览] [aria-selected=true]')?.innerText === '原图' &&
    !document.querySelector('.creation-canvas .sample-progress, [data-testid=sample-surface]')`;
  const backgroundReady = `(${originalVisible}) && document.querySelector('[data-testid=ai-join]')?.disabled === false`;
  const showStitches = async () => {
    await clickSelector(sessionId, '[aria-label=图案预览] button:nth-child(2)');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=sample-surface]')", 4000, 'prepared stitch preview');
  };
  await step('generated PNG stays visible while stitches are prepared in the background', async () => {
    await setValue(sessionId, '[data-testid="ai-composer-input"]', '一朵红玫瑰花和两片绿叶，花瓣简洁。');
    await waitFor(sessionId, `!document.querySelector('[data-testid="ai-primary-action"]')?.disabled`, 3000, 'generate enabled');
    await evalInPage(sessionId, `(() => {
      const host = window.aemb.engine;
      window.normalTrial = host.digitize;
      host.digitize = (...args) => new Promise(resolve => { window.resumeTrial = () => resolve(window.normalTrial(...args)); });
    })()`);
    try {
      await clickSelector(sessionId, '[data-testid="ai-primary-action"]');
      await waitFor(sessionId, `!!window.resumeTrial && ${originalVisible} && document.querySelector('[data-testid=ai-join]').disabled &&
        document.querySelector('[data-testid=ai-preview-state]').innerText.includes('正在试算') &&
        document.querySelector('[data-testid=ai-original]').src.startsWith('data:image/png')`, 14000, 'original during paused digitization');
    } finally {
      await evalInPage(sessionId, 'window.aemb.engine.digitize=window.normalTrial; window.resumeTrial?.(); delete window.resumeTrial; true');
    }
    await waitFor(sessionId, `${backgroundReady} && document.querySelectorAll('[data-testid=ai-version-thumb]').length === 1 &&
      document.querySelector('[data-testid=ai-preview-state]').innerText.includes('针 · ')`, 8000, 'original after background digitization');
    await shot(sessionId, '03-ai-first-version');
    await showStitches();
    await go('creation-tab-import');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=sample-surface]')", 3000, 'selected AI output offered');
    await go('creation-tab-ai');
    await waitFor(sessionId, backgroundReady, 5000, 'original when reopening AI version');
    await showStitches();
    return 'PNG version rendered';
  });

  await step('multi-turn instruction edit creates a child version', async () => {
    const before = await evalInPage(sessionId, `document.querySelectorAll('[data-testid="ai-version-thumb"]').length`);
    // Keep the deterministic fixture geometry used by downstream stitch and retrace checks.
    await setValue(sessionId, '[data-testid="ai-composer-input"]', '把背景改为浅蓝色，保留花朵。');
    await waitFor(sessionId, `document.querySelector('[data-testid="ai-primary-action"]')?.innerText.includes('修改图片')`, 4000, 'apply edit primary');
    await clickSelector(sessionId, '[data-testid="ai-primary-action"]');
    await waitFor(sessionId, `document.querySelectorAll('[data-testid="ai-version-thumb"]').length > ${before}`, 20000, 'child version');
    await waitFor(sessionId, `document.querySelector('[data-testid=ai-original]')?.alt === '第 2 版' && ${backgroundReady}`, 12000, 'edit reopens original after viewing stitches');
    const turns = await evalInPage(sessionId, `document.querySelectorAll('[data-testid="ai-turn"]').length`);
    if (turns < 2) throw new Error(`turns = ${turns}`);
    await shot(sessionId, '04-ai-multi-turn');
    await showStitches();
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
    await waitFor(sessionId, `document.querySelector('[data-testid=ai-adjust]')?.disabled === false`, 8000, 'join primary');
    await go('ai-adjust');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="sample-surface"]')`, 15000, 'AI trace preview');
    await atStage('creation-tab-ai');
    await shot(sessionId, 'adjustment-panel');
    await clickSelector(sessionId,'.trace-sections > details:first-child > summary');
    await waitFor(sessionId,"document.querySelector('[data-testid=trace-mode]')?.offsetWidth > 0",2000,'region settings');
    const alreadyCut = await evalInPage(sessionId, `(() => {
      const field = [...document.querySelectorAll('.creation-form .toggle')].find(t=>t.innerText.includes('忽略纯色背景'))?.querySelector('input');
      if (!field || field.checked) return false;
      field.click();
      return true;
    })()`);
    if (!alreadyCut) throw Error('repeated automatic background removal');
    await waitFor(sessionId, `!!document.querySelector('.creation-form input[max="120"]')`, 2000, 'background options');
    await setValue(sessionId, '.creation-form input[max="120"]', '27');
    await clickSelector(sessionId,'.preset-picker summary');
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

  const changeMode = async mode => {
    await evalInPage(sessionId, `(() => {
      const select = document.querySelector('[data-testid=trace-mode]');
      select.value = '${mode}';
      select.dispatchEvent(new Event('change', {bubbles:true}));
    })()`);
    await waitFor(sessionId, `document.querySelector('[data-testid=trace-mode]')?.value==='${mode}' &&
      document.querySelector('.sample-stats')?.innerText.includes('剪线') &&
      !!document.querySelector('[data-testid=sample-surface]')`, 15000, mode+' stitches');
  };

  await step('thin line switch keeps the scrolled layout panel and viewport in place', async () => {
    await changeMode('portrait');
    const details = '.creation-form .creation-advanced';
    await clickSelector(sessionId, details + ' summary');
    await waitFor(sessionId, `!!document.querySelector('${details}[open]:not([data-collapsing])')`, 3000, 'expanded trace settings');
    await evalInPage(sessionId, "document.querySelector('.creation-panel-scroll').scrollTop = 10000");
    const measure = () => evalInPage(sessionId, `(() => {
      const row = [...document.querySelectorAll('${details} .toggle')].find(t => t.innerText.includes('保留更多细线'));
      const field = row.querySelector('input');
      const rect = row.getBoundingClientRect();
      const panel = row.closest('.creation-panel-scroll');
      const y = selector => document.querySelector(selector).getBoundingClientRect().top;
      return {
        checked: field.checked, focused: field === document.activeElement,
        x: rect.left + 12, track: row.querySelector('.toggle-track').getBoundingClientRect().left + 12, y: rect.top + rect.height / 2,
        scroll: panel.scrollTop, page: document.scrollingElement.scrollTop,
        header: y('.studio-topbar'), preview: y('.creation-preview'), footer: y('[data-testid=import-primary-action]')
      };
    })()`);
    const before = await measure();
    if (!before.scroll || before.page) throw Error('expected only the settings panel to be scrolled');
    const verify = async checked => {
      const current = await measure();
      if (current.checked !== checked || !current.focused ||
          ['x','y','scroll','page','header','preview','footer'].some(key => Math.abs(current[key] - before[key]) > 1)) {
        throw Error('switch moved or lost focus ' + JSON.stringify({before, current}));
      }
    };
    // Only real pointer input exercises the browser's focus scrolling on label activation.
    for (const target of ['track','x']) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', {type, x: before[target], y: before.y, button:'left', clickCount:1}, sessionId);
      }
      const checked = target === 'track' ? !before.checked : before.checked;
      await verify(checked);
      await waitFor(sessionId, "document.querySelector('[data-testid=import-primary-action]')?.disabled === false", 15000, 'updated thin lines');
      await verify(checked);
    }
    await shot(sessionId, '16-thin-lines');
    await clickSelector(sessionId, details + ' summary');
    await evalInPage(sessionId, "document.querySelector('.creation-panel-scroll').scrollTop = 0");
  });

  await step('photo methods, mask brush and cancellable Rust preview share a draft', async () => {
    await clickSelector(sessionId,'.trace-sections > details:has([data-testid=mask-protect]) > summary');
    await go('mask-protect');
    await waitFor(sessionId, "!!document.querySelector('.trace-brush-canvas')", 4000, 'brush overlay');
    await drag(sessionId, '.trace-brush-canvas', 35, 10);
    await waitFor(sessionId, "!!document.querySelector('.trace-brush-canvas polyline')", 4000, 'painted mark');
    await clickByText(sessionId, '撤销一笔');
    await waitFor(sessionId, "!document.querySelector('.trace-brush-canvas polyline')", 4000, 'undo brush');
    await go('photo-tone');
    await waitFor(sessionId, `document.querySelector('[data-testid=trace-mode]')?.value==='tone' &&
      document.querySelector('[data-testid=trace-colors]')?.value==='16' &&
      !!document.querySelector('[data-testid=sample-surface]')`, 15000, '16 colour photo shortcut');
    await shot(sessionId, '16a-tone');
    const texture='[data-testid=photo-texture]';
    const checkTexture=async enabled=>waitFor(sessionId,
      `document.querySelector('${texture} input')?.checked===${enabled} &&
       !!document.querySelector('[data-testid=mask-texture]')===${enabled} &&
       !!document.querySelector('[data-testid=sample-surface]')`,15000,'texture switch '+enabled);
    await checkTexture(false);
    await clickSelector(sessionId,texture+' label');
    await checkTexture(true);
    await go('mask-texture');
    await waitFor(sessionId, "!!document.querySelector('.trace-brush-canvas')", 4000, 'texture selection');
    await drag(sessionId, '.trace-brush-canvas', 45, 15);
    await waitFor(sessionId, "!!document.querySelector('.trace-brush-canvas polyline')", 4000, 'texture stroke');
    await go('mask-guide');
    await drag(sessionId,'.trace-brush-canvas',40,-15);
    await waitFor(sessionId,"document.querySelectorAll('.trace-brush-canvas polyline').length===3",4000,'draw guide');
    await shot(sessionId,'16a-texture');
    await clickByText(sessionId,'撤销一笔');
    await waitFor(sessionId,"document.querySelectorAll('.trace-brush-canvas polyline').length===1",4000,'undo guide');
    await clickByText(sessionId,'撤销一笔');
    await waitFor(sessionId,"!document.querySelector('.trace-brush-canvas polyline')",4000,'undo texture stroke');
    await clickSelector(sessionId,texture+' label');
    await checkTexture(false);
    await changeMode('fur');
    await evalInPage(sessionId, `(() => {
      const style=document.querySelector('[data-testid=fur-style]');
      style.value='curly';
      style.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await setValue(sessionId,'[data-testid=fur-density]','90');
    await waitFor(sessionId,`document.querySelector('[data-testid=fur-style]')?.value==='curly' &&
      document.querySelector('[data-testid=fur-density]')?.value==='90' &&
      !!document.querySelector('[data-testid=sample-surface]')`,15000,'curly fur preview');
    for (const tool of ['eye','nose','growth']) {
      await go('mask-'+tool);
      await waitFor(sessionId, "!!document.querySelector('.trace-brush-canvas')", 4000, 'fur marking');
      await drag(sessionId,'.trace-brush-canvas',tool==='growth'?45:18,10);
      const mark=tool==='growth' ? 'path' : '[data-feature='+tool+']';
      await waitFor(sessionId,"!!document.querySelector('.trace-brush-canvas "+mark+"')",4000,tool+' stroke');
      await clickByText(sessionId,'撤销一笔');
      await waitFor(sessionId,"!document.querySelector('.trace-brush-canvas "+mark+"')",4000,tool+' undo');
    }
    await go('mask-whisker');
    await drag(sessionId,'.trace-brush-canvas',55,-10);
    await waitFor(sessionId,"!!document.querySelector('.trace-brush-canvas polyline')",4000,'whisker stroke');
    await shot(sessionId,'16a-fur');
    await clickByText(sessionId,'撤销一笔');
    await changeMode('tone');
    if (await evalInPage(sessionId,"!!document.querySelector('[data-testid=mask-whisker],[data-testid=mask-eye],[data-testid=mask-nose],[data-testid=mask-growth]')")) throw Error('fur tool leaked into tone');
    await clickByText(sessionId, '细节对照');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=trace-comparison] img')", 3000, 'aligned source');
    await clickByText(sessionId, '4×');
    await setValue(sessionId, '[aria-label="原图显示比例"]', 35);
    await waitFor(sessionId, `(() => {
      const board=document.querySelector('[data-testid=trace-comparison]');
      return board?.viewBox.baseVal.width===30 && board.querySelector('clipPath rect')?.getAttribute('width')==='55.5'
        && !!board.querySelector('path');
    })()`, 3000, 'zoomed original and stitches');
    await shot(sessionId, '16b-detail');
    await go('photo-portrait');
    await waitFor(sessionId, `document.querySelector('[data-testid=trace-mode]')?.value==='portrait' &&
      document.querySelector('[data-testid=trace-colors]')?.value==='8' &&
      !!document.querySelector('[data-testid=sample-surface]')`, 15000, '8 colour photo shortcut');
    await changeMode('auto');
    const engine = await evalInPage(sessionId, 'window.aemb.engine.capabilities()');
    if (engine.id!=='aemb-engine') throw Error('browser is not using Rust');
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
    await waitFor(sessionId, "document.querySelector('[data-testid=ai-adjust]')?.disabled === false", 5000, 'AI reopen');
    await go('ai-adjust');
    await waitFor(sessionId, `!!document.querySelector('[data-testid="sample-surface"]')`, 15000, 'AI retrace');
    if (!await evalInPage(sessionId, `document.querySelector('[data-testid="trace-colors"]').value === '6' && document.querySelector('[data-testid="import-primary-action"]').innerText.includes('更新此图案')`)) throw new Error('missing update or saved options');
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
    await waitFor(sessionId, `document.querySelector('.creation-import-item.is-active')?.innerText.includes('smoke-image.png') &&
      !!document.querySelector('[data-testid="sample-surface"]')`, 15000, 'new bitmap trace preview');
    await clickSelector(sessionId,'.trace-sections > details:first-child > summary');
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
    await go('restart-trace');
    await waitFor(sessionId,"!!document.querySelector('[data-testid=sample-surface]')",12000,'reload adopted image for rework');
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
    await step('density map counts normal stitches and locates a cell and the peak without editing', async () => {
      await go('density-toggle');
      try {
        await waitFor(sessionId, "document.querySelector('[data-testid=density-map]')?.offsetWidth > 0", 3000, 'density map');
        const info = await evalInPage(sessionId, `(() => {
          const map = document.querySelector('[data-testid=density-map]');
          const total = document.querySelector('.studio-summary').textContent.split('普通针 ')[1]?.split(' ')[0];
          const peak = Number(document.querySelector('[data-testid=density-peak]').dataset.stitchIndex);
          if (!total || !document.querySelector('.density-body').textContent.includes('共 ' + total + ' 针') ||
              !document.querySelector('[data-testid=density-legend]').textContent.includes('相对密度') ||
              !Number.isInteger(peak) || peak < 0) throw Error('incorrect density summary');
          map.parentElement.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' }));
          return {total, peak};
        })()`);
        await settleMotion(sessionId);
        const first = await evalInPage(sessionId, `(() => {
          const map = document.querySelector('[data-testid=density-map]');
          const marker = document.querySelector('.density-plot i').getBoundingClientRect();
          const first = Number(document.querySelector('.density-readout').textContent.split('#')[1].replaceAll(',', ''));
          const clientX = Math.round(marker.x + marker.width / 2), clientY = Math.round(marker.y + marker.height / 2);
          const rect = map.getBoundingClientRect();
          const pixel = map.getContext('2d').getImageData((clientX - rect.x) * map.width / rect.width,
            (clientY - rect.y) * map.height / rect.height, 1, 1);
          if (!pixel.data[3] || !first) throw Error('density cursor missed occupied cell');
          map.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX, clientY }));
          return first;
        })()`);
        if (first === info.peak + 1) throw Error('keyboard did not advance to the next occupied cell');
        const located = number => waitFor(sessionId, `!!document.querySelector('.stitch-overlay-highlight') &&
          document.querySelector('.stitch-issue-action span')?.innerText.replaceAll(',', '') === '已定位第 ${number} 条'`, 3000, 'density location ' + number);
        await located(first);
        await go('density-peak');
        await located(info.peak + 1);
        await evalInPage(sessionId, "document.querySelector('.density-panel').scrollIntoView({block:'nearest'})");
        await shot(sessionId, '17b-density-map');
        await step('select, inspect, cancel and retry an independent trial DST', async () => {
          const ready = "document.querySelector('[data-testid=trial-export]')?.disabled === false";
          const count = "Number(document.querySelector('[data-testid=trial-count]')?.dataset.count)";
          const field = async (id, value) => {
            const selector = '[data-testid=trial-' + id + ']';
            await evalInPage(sessionId, "document.querySelector('" + selector + "').focus()");
            await setValue(sessionId, selector, String(value));
            await evalInPage(sessionId, "document.querySelector('" + selector + "').blur()");
          };
          await go('trial-open');
          await waitFor(sessionId, ready, 5000, 'trial at selected stitch');
          const initial = await evalInPage(sessionId, count);
          if (!initial || initial >= Number(info.total.replaceAll(',', ''))) throw Error('expected partial sample');
          await go('trial-breaks');
          await waitFor(sessionId, `(() => {
            const map = document.querySelector('[data-testid=trial-break-map]');
            return map?.getContext('2d').getImageData(0, 0, map.width, map.height).data.some((v,i,p) =>
              i % 4 === 0 && p[i+3] === 255 && Math.abs(v - p[i+1]) > 50);
          })()`, 2000, 'segment markers on trial map');
          await shot(sessionId, '17e-trial-breaks');
          await go('trial-breaks');
          await drag(sessionId, '[data-testid=trial-map]', 70, 44);
          await waitFor(sessionId, "document.querySelector('[data-testid=trial-width]').value !== '30'", 2000, 'dragged trial rectangle');
          await field('x', -1000);
          await waitFor(sessionId, "document.querySelector('[data-testid=trial-preview]').innerText.includes('没有落针') && document.querySelector('[data-testid=trial-export]').disabled", 3000, 'empty selection blocks stale export');
          await go('trial-reset');
          await waitFor(sessionId, ready + ' && ' + count + ' === ' + initial, 3500, 'restore initial preview');
          await field('width', 24);
          await waitFor(sessionId, ready + " && document.querySelector('[data-testid=trial-region]').textContent.includes('24 × 30')", 4000, 'resized preview');
          const normal = await evalInPage(sessionId, count);
          await evalInPage(sessionId, `(() => {
            const dst = window.aemb.exporter.dst, click = HTMLAnchorElement.prototype.click;
            let cancelled = false;
            window.aemb.exporter.dst = async payload => {
              if (!cancelled) { cancelled = true; return { saved: false }; }
              const output = await dst(payload);
              window.trialCheck = { count: output.stitchCount, verified: output.verified,
                path: output.verification.some(line => line.includes('逐针位置')), engine: payload.plan.engine.id };
              return output;
            };
            HTMLAnchorElement.prototype.click = function() {
              if (!this.download.endsWith('.dst')) return click.call(this);
              window.trialName = this.download;
            };
            window.restoreTrial = () => { window.aemb.exporter.dst = dst; HTMLAnchorElement.prototype.click = click; };
          })()`);
          try {
            await go('trial-export');
            await waitFor(sessionId, "document.querySelector('[data-testid=trial-status]')?.innerText.includes('已取消')", 3000, 'trial cancellation');
            await go('trial-export');
            await waitFor(sessionId, "!!document.querySelector('[data-testid=trial-saved]')", 5000, 'trial verified');
            const check = await evalInPage(sessionId, 'window.trialCheck');
            if (!check?.verified || !check.path || check.engine !== 'trial-crop' || check.count !== normal ||
                !await evalInPage(sessionId, "window.trialName?.endsWith('-试绣.dst')")) throw Error('wrong trial payload');
            await shot(sessionId, '17c-trial');
            await clickSelector(sessionId, '.trial-dialog .thread-sheet summary');
            await waitFor(sessionId, "!!document.querySelector('.trial-dialog .thread-sheet tbody tr')", 2000, 'trial thread sheet');
            await shot(sessionId, '17d-trial-sheet');
          } finally {
            await evalInPage(sessionId, 'window.restoreTrial()');
            await go('trial-close');
          }
          await located(info.peak + 1);
          if (!await evalInPage(sessionId, "document.querySelector('.studio-summary').innerText.includes('" + info.total + "')")) throw Error('trial changed original count');
          return initial + ' initial, ' + normal + ' resized, original ' + info.total;
        });
        return info.total + ' normal stitches, peak starts at record ' + (info.peak + 1);
      } finally {
        await go('density-toggle');
        await clickSelector(sessionId, '[aria-label="适合窗口"]');
        await go('plan-status-chip');
        await waitFor(sessionId, "!document.querySelector('[data-testid=density-map], .stitch-overlay-highlight') && !!document.querySelector('.studio-issues-panel')", 3000, 'quality view restored');
      }
    });
    await go('open-export-modal');
    await waitFor(sessionId, "document.querySelector('[data-testid=export-dst-button]')?.disabled === false", 4000, 'DST enabled');
    if (await evalInPage(sessionId, "document.querySelector('.export-modal').innerText.includes('inputDigest')")) throw Error('internal fields on export summary');
    await shot(sessionId, '18-export');
    await step('thread sheet follows machine commands and can be copied without modifying the project', async () => {
      await clickSelector(sessionId, '.thread-sheet summary');
      await waitFor(sessionId, "document.querySelector('.thread-sheet table')?.offsetHeight > 0", 3000, 'thread sequence');
      const sheet = await evalInPage(sessionId, `(() => {
        const modal = document.querySelector('.export-modal');
        const stats = [...modal.querySelectorAll('.stat-value')].map(e => parseInt(e.innerText.replaceAll(',','')));
        const rows = [...modal.querySelectorAll('.thread-sheet tbody tr')];
        const normal = rows.reduce((sum, tr) => sum + Number(tr.lastElementChild.innerText.replaceAll(',','')), 0);
        const changes = rows.filter(tr => tr.children[1].innerText==='换色').length;
        if (!modal.innerText.includes('实际绣幅') || !normal || normal !== stats[2] || changes !== stats[3])
          throw Error('thread sheet mismatch ' + JSON.stringify({ normal, changes, stats }));
        Object.defineProperty(navigator, 'clipboard', { configurable:true, value:{ writeText:async text => {window.copiedSheet = text;} } });
        return {normal, changes};
      })()`);
      try {
        await go('copy-thread-sheet');
        await waitFor(sessionId, "window.copiedSheet?.includes('普通针 '+" + sheet.normal + ") && window.copiedSheet.includes('上机换线单') && window.copiedSheet.includes(document.querySelector('[data-testid=export-reference]').innerText)", 2000, 'copied all steps and design reference');
        await waitFor(sessionId, "!document.querySelector('.toast')", 5500, 'unobstructed worksheet');
        await shot(sessionId, '18-thread-sheet');
        await evalInPage(sessionId, "navigator.clipboard.writeText = async () => { throw Error('clipboard unavailable'); }; true");
        await go('copy-thread-sheet');
        await waitFor(sessionId, "document.querySelector('.thread-sheet textarea')?.value === window.copiedSheet", 2000, 'manual copy fallback');
      } finally {
        await evalInPage(sessionId, 'delete navigator.clipboard; delete window.copiedSheet; true');
      }
      await clickSelector(sessionId, '.thread-sheet summary');
      await waitFor(sessionId, "!document.querySelector('.thread-sheet details').open", 2000, 'close thread sheet');
      return JSON.stringify(sheet);
    });
    await step('import a thread chart, confirm one spool, review shortages and print the production order', async () => {
      await go('export-match');
      await go('match-start');
      await evalInPage(sessionId, `(() => {
        const picker = document.querySelector('[data-testid=stock-import-file]');
        const dt = new DataTransfer();
        dt.items.add(new File(['品牌,线号,名称,HEX,库存,实测批号,实测L(D65/2°),实测a(D65/2°),实测b(D65/2°)\\n测试绣线,0012,石榴红,#C03236,有,LAB-TEST,46.5,53.1,34.2\\n测试绣线,0013,湖蓝,#32819A,无'], 'chart.csv'));
        picker.files = dt.files;
        picker.dispatchEvent(new Event('change', {bubbles:true}));
      })()`);
      await waitFor(sessionId, "document.querySelectorAll('[data-testid=stock-toggle]').length === 2", 3000, 'chart imported');
      for (const [field, value] of [['brand','测试绣线'],['code','0033'],['hex','#56994E']]) {
        await setValue(sessionId, '[data-testid=stock-' + field + ']', value);
      }
      await go('stock-save');
      await waitFor(sessionId, "document.querySelectorAll('[data-testid=stock-toggle]').length === 3", 3000, 'manual spool');
      await shot(sessionId, '18a-stock');
      await go('match-tab');
      if (await evalInPage(sessionId, "document.querySelectorAll('[data-testid=match-assign]').length") !== 2)
        throw Error('out of stock suggested');
      await setValue(sessionId, '[data-testid=match-search]', '0012');
      await waitFor(sessionId, "document.querySelector('.match-choice')?.innerText.includes('LAB-TEST') && document.querySelector('.match-choice')?.innerText.includes('ΔE76')", 2000, 'measured match');
      await go('match-assign');
      await waitFor(sessionId, "document.querySelector('[data-testid=match-current]')?.innerText.includes('LAB-TEST')", 2000, 'project spool');
      await setValue(sessionId, '[data-testid=match-search]', '');
      await shot(sessionId, '18b-matching');
      await go('stock-tab');
      await go('stock-toggle');
      await go('match-tab');
      await waitFor(sessionId, "document.querySelector('[data-testid=match-current]')?.innerText.includes('缺货')", 2000, 'shortage');
      await go('match-back');
      await waitFor(sessionId, "document.querySelector('[data-testid=export-dst-button]')?.disabled === false", 3000, 'unchanged export gate');
      await clickSelector(sessionId, '.thread-sheet summary');
      await waitFor(sessionId, "document.querySelector('.thread-sheet table')?.innerText.includes('0012') && document.querySelector('.thread-sheet table').innerText.includes('缺货')", 2000, 'updated sheet');
      await go('preview-order');
      await waitFor(sessionId, "document.querySelector('[data-testid=production-order]')?.innerText.includes('0012') && document.querySelector('[data-testid=production-order]').innerText.includes('缺货')", 3000, 'order spool and shortage');
      if (!await setValue(sessionId, '[data-testid=production-order] textarea', '先试绣，再检查底线。')) throw Error('missing notes');
      await shot(sessionId, '18c-production');
      await evalInPage(sessionId, "window.originalPrint = window.print; window.print = () => { window.printCalled = true; }; true");
      try {
        await go('print-order');
        await waitFor(sessionId, 'window.printCalled', 3000, 'print command');
        const {data} = await send('Page.printToPDF', {preferCSSPageSize:true, printBackground:true}, sessionId);
        const pdf = Buffer.from(data, 'base64');
        if (pdf.length < 5000 || pdf.toString('ascii', 0, 5) !== '%PDF-') throw Error('invalid production PDF');
        writeFileSync(join(OUT_DIR, 'production.pdf'), pdf);
        await go('back-to-export');
        await go('preview-order');
        await waitFor(sessionId, "document.querySelector('[data-testid=production-order] textarea')?.value.includes('先试绣')", 2000, 'notes preserved');
        await go('back-to-export');
        return '3 spools, shortage reflected on both sheets, ' + pdf.length + ' PDF bytes';
      } finally {
        await evalInPage(sessionId, 'window.print = window.originalPrint; delete window.originalPrint; delete window.printCalled; true');
      }
    });
    await step('synthetic sew-out data stays separate from the software gate and customer proof', async () => {
      await go('sew-open');
      await waitFor(sessionId, "document.querySelector('[data-testid=sew-status]')?.innerText.includes('暂无试绣记录')", 3000, 'pending sample');
      await shot(sessionId, 'sew-out-empty');
      for (const [field, value] of Object.entries({
        machine:'TEST-DEVICE', material:'模拟面料', backing:'测试衬', thread:'LAB-TEST', width:55.5,
        height:60, speed:700, seconds:450, breaks:1, notes:'仅用于界面回归',
      })) {
        if (!await setValue(sessionId, '.sew-dialog [name=' + field + ']', String(value))) throw Error('missing ' + field);
      }
      await clickSelector(sessionId,'.sew-dialog [name=defect]');
      await clickSelector(sessionId,'.sew-dialog [value=accept]');
      await go('sew-submit');
      await waitFor(sessionId, "document.querySelector('.sew-dialog form')?.innerText.includes('已标记缺陷')", 2000, 'reject contradictory verdict');
      await clickSelector(sessionId,'.sew-dialog [value=rework]');
      await go('sew-submit');
      await waitFor(sessionId, "document.querySelector('[data-testid=sew-status]')?.innerText.includes('耗时偏差')", 3000, 'actual time compared with speed');
      await shot(sessionId, 'sew-out-synthetic');
      await go('sew-back');
      await waitFor(sessionId, "document.querySelector('[data-testid=sew-open]')?.innerText.includes('需返工') && document.querySelector('[data-testid=export-dst-button]')?.disabled === false", 3000, 'gate independent');
      await go('preview-order');
      await waitFor(sessionId, "document.querySelector('[data-testid=production-order]')?.innerText.includes('TEST-DEVICE') && document.querySelector('[data-testid=production-order] small')?.innerText.includes('LAB-TEST')", 2000, 'production measurements');
      await go('back-to-export');
      return 'UI fixture only, rework visible to production';
    });
    await step('customer approval PDF keeps customer fields separate from stock and production notes', async () => {
      const code = await evalInPage(sessionId, "document.querySelector('[data-testid=export-reference]').textContent.split(' ').pop()");
      if (!/^[0-9A-F]{4}(-[0-9A-F]{4}){2}$/.test(code)) throw Error('missing design reference');
      await go('preview-proof');
      await waitFor(sessionId, "!!document.querySelector('[data-testid=proof-page]')", 4000, 'customer page');
      await setValue(sessionId, '[data-testid=proof-quantity]', '0');
      await waitFor(sessionId, "!!document.querySelector('[data-testid=proof-error]') && document.querySelector('[data-testid=print-proof]').disabled && !document.querySelector('[data-testid=proof-page]')", 3000, 'invalid quantity blocks printing');
      for (const [field, value] of Object.entries({title:'花卉胸标', placement:'左胸', quantity:'12', notes:'请核对图案方向与绣幅。'})) {
        await setValue(sessionId, '[data-testid=proof-' + field + ']', value);
      }
      const printed = await evalInPage(sessionId, "document.querySelector('[data-testid=proof-page]')?.innerText");
      if (!printed?.includes('12 件') || !printed.includes('花卉胸标') || !printed.includes('客户签名') || !printed.includes(code) ||
        /先试绣|缺货|生产工单|0012|针数|库存|TEST-DEVICE|LAB-TEST/.test(printed.replace(code, ''))) throw Error('incorrect customer content ' + printed);
      await shot(sessionId, 'customer-proof');
      const {data} = await send('Page.printToPDF', {preferCSSPageSize:true, printBackground:true}, sessionId);
      const pdf = Buffer.from(data, 'base64');
      if (pdf.length < 5000 || pdf.toString('ascii', 0, 5) !== '%PDF-') throw Error('invalid customer PDF');
      writeFileSync(join(OUT_DIR, 'customer-proof.pdf'), pdf);
      await go('proof-back');
      await go('preview-order');
      await waitFor(sessionId, "document.querySelector('[data-testid=production-order] textarea')?.value.includes('先试绣')", 3000, 'production notes unchanged');
      if (await evalInPage(sessionId, "document.querySelector('[data-testid=order-reference] b').textContent") !== code) throw Error('order and proof differ');
      await clickSelector(sessionId, '[data-testid=check-reference]');
      for (const [value, expected] of [['123','完整'], [code.slice(0, -1) + (code.endsWith('0') ? '1' : '0'),'不一致'], [code.toLowerCase().replaceAll('-', ''),'绣版号一致']]) {
        await setValue(sessionId, '[data-testid=reference-input]', value);
        await waitFor(sessionId, "document.querySelector('[data-testid=reference-result]')?.innerText.includes('" + expected + "')", 2000, 'check ' + expected);
      }
      await shot(sessionId, 'order-reference');
      await go('back-to-export');
      await go('preview-proof');
      await waitFor(sessionId, "document.querySelector('[data-testid=proof-title]')?.value === '花卉胸标'", 3000, 'customer draft retained');
      await go('proof-back');
    });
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
    await clickSelector(sessionId, '[aria-label="跳针路径"]');
    await waitFor(sessionId, "!!document.querySelector('.stitch-overlay-jumps')", 2000, 'travel on');
    await clickSelector(sessionId, '[aria-label="跳针路径"]');
    await evalInPage(sessionId, "document.querySelector('.stitch-swatch').scrollIntoView({block:'center'})");
    await sleep(220);
    await shot(sessionId, '12-thread-swatch');
    return 'thread, toggle and parameter sample';
  });

  await step('locate a quality issue, step through records and edit precise position with one undo', async () => {
    // Produce a real, reversible length violation instead of relying on
    // the default artwork to happen to contain defects in a given engine.
    await clickSelector(sessionId, '[data-testid="view-stitch"]');
    await waitFor(sessionId, "!!document.querySelector('.stitch-locator input')", 3000, 'precision controls');
    await setValue(sessionId, '.stitch-locator input', 501);
    await clickSelector(sessionId, '.stitch-locator [type=submit]');
    await clickSelector(sessionId, '[aria-label="下一条针迹"]');
    await waitFor(sessionId, "document.querySelector('.stitch-locator input')?.value === '502'", 3000, 'step forward');
    const xField = '[aria-label="针迹 X 坐标"]';
    const getX = () => evalInPage(sessionId, "Number(document.querySelector('.stitch-precision input')?.value)");
    const x = await getX();
    const yField = '[aria-label="针迹 Y 坐标"]';
    const neighbor = await evalInPage(sessionId, `(() => {
      const current = document.querySelector('.stitch-edit-point.is-selected.is-normal');
      const line = document.querySelector('[data-testid=selected-segments] line');
      if (!current || !line) throw Error('expected a connected sewing segment at record 502');
      const i = current.getAttribute('cx') === line.getAttribute('x1') &&
        current.getAttribute('cy') === line.getAttribute('y1') ? 2 : 1;
      return { x:Number(line.getAttribute('x'+i)), y:Number(line.getAttribute('y'+i)) };
    })()`);
    await setValue(sessionId, xField, +(neighbor.x + 0.1).toFixed(2));
    await setValue(sessionId, yField, neighbor.y);
    await waitFor(sessionId, "document.body.innerText.includes('预计针长') && !!document.querySelector('.stitch-precision .length-short')", 2500, 'live short stitch warning');
    await shot(sessionId, '14-precision');
    const next = +(neighbor.x + (neighbor.x > 60 ? -14 : 14)).toFixed(2);
    await setValue(sessionId, xField, next);
    await waitFor(sessionId, "!!document.querySelector('.stitch-precision .length-long')", 2500, 'live long stitch warning');
    if (!await evalInPage(sessionId, "Number(document.querySelector('.stitch-edit-point.is-selected')?.getAttribute('cx')) === " + x)) throw Error('position committed before apply');
    await clickSelector(sessionId, '[data-testid="apply-stitch-position"]');
    await waitFor(sessionId, "Number(document.querySelector('.stitch-edit-point.is-selected')?.getAttribute('cx')) === " + next, 2000, 'position update');
    const count = await evalInPage(sessionId, "document.querySelectorAll('.stitch-edit-point').length");
    if (count > 1100) throw Error('unbounded points');
    await drag(sessionId, '.stitch-edit-point.is-selected', 16, 8, true);
    if (await getX() !== next) throw Error('Escape did not cancel drag');
    await clickSelector(sessionId, '.studio-rail--right .studio-rail-tab:nth-child(4)');
    await waitFor(sessionId, "!!document.querySelector('.studio-issues-panel')", 2000, 'quality panel');
    if (await evalInPage(sessionId, "document.querySelector('.studio-issues-panel').innerText.includes('运行质检')")) {
      await clickByText(sessionId, '运行质检');
    }
    const selector = '.studio-issue-btn[data-stitch-index]';
    const issue = await waitFor(sessionId, "document.querySelector('.studio-issue-btn[data-stitch-index]')?.dataset.stitchIndex", 5000, 'quality location');
    await clickSelector(sessionId, selector);
    await waitFor(sessionId, "!!document.querySelector('.stitch-overlay-highlight') && document.querySelector('.studio-zoom-label').textContent === '400%'", 3000, 'focused issue');
    await sleep(250);
    if (!await evalInPage(sessionId, "document.querySelector('.stitch-issue-action').getBoundingClientRect().top >= 80")) throw Error('issue action scrolled away');
    await shot(sessionId, '13-quality-location');
    await clickSelector(sessionId, '[data-testid="edit-issue-stitch"]');
    await waitFor(sessionId, "Number(document.querySelector('.stitch-locator input')?.value) === " + (Number(issue)+1), 3000, 'correct record');
    await clickSelector(sessionId, 'button[aria-label="撤销"]');
    await waitFor(sessionId, "!document.querySelector('.stitch-edit-op-list li')", 3000, 'single undo');
    await clickSelector(sessionId, 'button[aria-label="适合窗口"]');
    await sleep(250);
    return 'issue #' + (Number(issue)+1) + ', record #502, short and long stitch checks, ' + count + ' visible handles, Escape and undo';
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
      if (!await evalInPage(sessionId, "document.querySelector('[data-testid=export-dst-button]').disabled && !document.querySelector('[data-testid=preview-order]')")) throw Error('stale export or order enabled');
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
    await waitFor(sessionId, `document.querySelector('[data-testid="import-primary-action"]')?.innerText.includes('核对变化') && !!document.querySelector('[data-testid="sample-surface"]')`, 6000, 'local reimport');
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
    await pointerOn('.pattern-inspector [aria-label="锁定对象"]');
    await waitFor(sessionId, "!!document.querySelector('.pattern-inspector [aria-label=解锁对象]')", 2000, 'region locked');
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
    await waitFor(sessionId, "!!document.querySelector('[data-testid=save-project-name]')", 3000, 'name first save');
    await setValue(sessionId, '[data-testid=save-project-name]', '   ');
    if (!await evalInPage(sessionId, "document.querySelector('[data-testid=confirm-save-name]').disabled")) throw Error('blank project name accepted');
    await setValue(sessionId, '[data-testid=save-project-name]', '  山茶花刺绣  ');
    await shot(sessionId, 'save-name');
    await go('confirm-save-name');
    await waitFor(sessionId, "document.querySelector('.project-switch-copy strong')?.innerText === '山茶花刺绣'", 3000, 'saved project name');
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
    await waitFor(sessionId, "document.querySelector('.home-gallery .home-thumb-img')?.naturalWidth > 0", 3000, 'decoded recent thumbnail');
    const card = await evalInPage(
      sessionId,
      `(() => {
        const hero = document.querySelector('.home-gallery article');
        return {
          text: hero?.innerText ?? '',
          gold: document.querySelectorAll('.home .btn-gold').length,
          emptyBlocked: document.querySelector('[data-testid=home-start-ai]')?.disabled,
        };
      })()`,
    );
    if (!await evalInPage(sessionId, "document.querySelector('.home-gallery article').offsetHeight < 160")) throw Error('recent card overflow');
    if (card.text.includes('mm') || card.text.includes('×')) throw new Error('recent card includes dimensions');
    if (!card.text.includes('山茶花刺绣')) throw Error('recent project lost the chosen name');
    if (card.gold !== 1 || !card.emptyBlocked) throw new Error(`home gold primary after recent = ${card.gold}`);
    await shot(sessionId, '09-home-with-recent');
    await clickSelector(sessionId, '.gallery-mode [aria-label="列表视图"]');
    await waitFor(sessionId, "!!document.querySelector('.home-gallery.is-list')", 2000, 'recent list');
    if (!await evalInPage(sessionId, `(() => {
      const row = document.querySelector('.home-gallery.is-list article');
      const center = selector => {
        const rect = row.querySelector(selector).getBoundingClientRect();
        return rect.top + rect.height / 2;
      };
      return row.offsetHeight <= 50 && Math.abs(center('strong') - center('small')) < 1;
    })()`)) throw Error('recent list should fit one compact line');
    await shot(sessionId, '09-home-list');
    await evalInPage(sessionId, "document.querySelector('.home-thumb-img').src = 'data:image/png;base64,YnJva2Vu'");
    await waitFor(sessionId, "!!document.querySelector('.home-gallery .home-thumb-placeholder')", 2000, 'broken thumbnail fallback');
    await clickSelector(sessionId, '.gallery-mode [aria-label="网格视图"]');
    await clickSelector(sessionId, '.home-gallery article button');
    await waitFor(sessionId, `!!document.querySelector('.studio-workspace--unified')`, 8000, 'editor reopened from recent');
    await waitFor(sessionId, `document.body.innerText.includes('自动更新已暂停')`, 3000, 'manual stitch protection restored on reopen');
    await rail(4);
    await go('rail-match');
    await waitFor(sessionId, "document.querySelector('[data-testid=stock-tab]')?.innerText.includes('3') && [...document.querySelectorAll('[data-testid=match-thread]')].some(item => item.innerText.includes('0012') && item.innerText.includes('缺货'))", 3000, 'spool restored with local shortage');
    await go('match-back');
    await waitFor(sessionId, "!document.querySelector('[data-testid=thread-matching]')", 2000, 'matching closed');
    return 'saved with stitch edits, recent card with thumbnail, reopened with confirmed spool and local shortage';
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
      window.nextTrace = new Promise(resolve => { window.traceStarted = resolve; });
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
    await evalInPage(sessionId, "Promise.race([window.nextTrace, new Promise((_,reject)=>setTimeout(reject,8000))])");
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
    await evalInPage(sessionId, 'window.nextTrace = new Promise(resolve => { window.traceStarted = resolve; }); true');
    await setValue(sessionId, '[data-testid="trace-colors"]', '7');
    await evalInPage(sessionId, "Promise.race([window.nextTrace, new Promise((_,reject)=>setTimeout(reject,5000))])");
    if (!await clickSelector(sessionId, '[data-testid="trace-cancel"]')) throw Error('cancel action unavailable during trace');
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

  if (server) await step('24MP JPEG decodes and traces in a worker and reaches stitch preview', async () => {
    await evalInPage(sessionId, '(() => {' +
      'const c=document.createElement("canvas"); c.width=6000; c.height=4000;' +
      'const ctx=c.getContext("2d"); const gradient=ctx.createLinearGradient(0,0,6000,4000);' +
      '["#fe9090","#ffe0af","#3a9290","#201030"].forEach((color,i)=>gradient.addColorStop(i/3,color));' +
      'ctx.fillStyle=gradient;ctx.fillRect(0,0,6000,4000);ctx.fillStyle="#2a3a77";' +
      'for(let i=0;i<130;i++){ctx.beginPath();ctx.arc(300+i*41,2000+1300*Math.sin(i/9),24+i%11,0,2*Math.PI);ctx.fill();}' +
      'const dataBase64=c.toDataURL("image/jpeg",.92).split(",")[1]; c.width=1;' +
      'window.aemb.design.pickDesignFile=async()=>({kind:"image",fileName:"24MP.jpg",mime:"image/jpeg",dataBase64});' +
      'window.bigStart=performance.now();})()');
    await go('import-pick');
    await waitFor(sessionId, "window.rasterRuns.at(-1)?.width === 6000 && window.rasterRuns.at(-1)?.count > 0 && !document.querySelector('[data-testid=import-primary-action]').disabled", 45000, '24MP ready');
    const run = await evalInPage(sessionId, '({...window.rasterRuns.at(-1),wall:Math.round(performance.now()-window.bigStart)})');
    if (!run.terminated || run.sentOriginal || !run.analysis || run.analysis.width*run.analysis.height>1500000 ||
        run.ticks < 3 || run.wall >= 45000) throw Error(JSON.stringify(run));
    return '6000 × 4000 JPEG, preview ready in ' + run.wall + ' ms, worker ' + run.elapsed + ' ms, decode ' +
      run.analysis.timings.decode + ' ms, ' + run.ticks + ' UI ticks';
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
    await waitFor(sessionId,"!!document.querySelector('.studio-manual-warning, [data-testid=batch-inspector]')",6000,'prior edits or new regions');
    if (await evalInPage(sessionId,"!!document.querySelector('.studio-manual-warning')")) {
      await clickSelector(sessionId,'.studio-manual-warning input[type=checkbox]');
      await clickSelector(sessionId,'.studio-adopt-foot .btn-gold');
    }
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
    await waitFor(sessionId,"document.querySelector('.studio-adopt-foot .btn-gold')?.disabled===false && document.body.innerText.includes('调整后合计')",8000,'paired stitch preview');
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
    const rawAvailable = "document.querySelector('[data-testid=open-export-modal]')?.dataset.originalAvailable === 'true'";
    await waitFor(sessionId, rawAvailable, 12000, 'raw import');
    if (!await evalInPage(sessionId, "document.querySelector('[data-testid=tool-lettering]')?.disabled")) throw Error('raw stitches allowed lettering');
    await atStage('workflow-stitches');
    await go('rail-threads');
    await waitFor(sessionId, "document.querySelector('.studio-thread-panel')?.innerText.includes('个针迹段')", 5000, 'machine thread usage');
    await go('rail-threads');
    await go('open-export-modal');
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
    if (!await evalInPage(sessionId, rawAvailable)) throw Error('preview replaced raw plan');
    await go('convert-machine-preview');
    await waitFor(sessionId, "!!document.querySelector('.studio-adopt-foot .btn-gold')", 3000, 'adoptable');
    await clickSelector(sessionId, '.studio-adopt-foot .btn-gold');
    await waitFor(sessionId, "!document.querySelector('.studio-adopt-modal') && !(" + rawAvailable + ") && !!document.querySelector('.studio-object-row.is-active')", 6000, 'editable objects');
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
  await step('home keeps the current project and its undo history until explicit close', async () => {
    const dialogs = () => events.filter(event => event.method === 'Page.javascriptDialogOpening').length;
    const before = dialogs();
    await closeToHome();
    await waitFor(sessionId, "document.querySelector('[data-testid=home-resume]')?.innerText.includes('未保存')", 3000, 'resume control');
    await settleMotion(sessionId);
    if (!await evalInPage(sessionId, `(() => {
      const resume = document.querySelector('.home-header .home-resume');
      if (!resume) return false;
      const home = document.querySelector('.home');
      const height = home.scrollHeight;
      resume.style.display = 'none';
      const withoutResume = home.scrollHeight;
      resume.style.removeProperty('display');
      return height === withoutResume && resume.offsetWidth > 0;
    })()`)) throw Error('resume changed page height');
    if (dialogs() !== before) throw Error('returning home prompted to discard');
    await evalInPage(sessionId, "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }))");
    await go('home-resume');
    await waitFor(sessionId, "document.querySelector('button[aria-label=撤销]')?.disabled === false && document.querySelector('[data-testid=workflow-quality]')?.disabled === false", 6000, 'retained design and undo');
  });
  await step('home shows three recent projects and filters all records in a left drawer', async () => {
    const resize = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
    const check = async names => {
      await waitFor(sessionId, `(() => {
        const home = document.querySelector('.home');
        const items = [...document.querySelectorAll('.home-recent article')];
        return items.map(item => item.querySelector('strong').innerText).join(',') === '${names}' &&
          home.scrollHeight === home.clientHeight && items.at(-1).getBoundingClientRect().bottom <= home.clientHeight;
      })()`, 3000, 'three visible recent projects: ' + names);
    };
    const search = async (value, count) => {
      await setValue(sessionId, '.recent-search input', value);
      await waitFor(sessionId, `document.querySelectorAll('.recent-results article').length === ${count}`, 2000, 'filtered recent projects: ' + value);
    };
    try {
      await evalInPage(sessionId, `(async () => {
        const host = window.aemb.project;
        window.originalRecent = { recent: host.recent, removeRecent: host.removeRecent };
        const sample = (await host.recent()).find(item => item.thumbnailDataUrl);
        const names = ['春日花束', '亚麻手袋', '荷花', '小熊胸针', 'Daisy 雏菊', '书签', '枫叶', '猫咪', '姓名贴', '海棠花'];
        let items = names.map((name, i) => ({
          ...sample, filePath: 'preview://test-' + i, name,
          thumbnailDataUrl: i === 1 ? undefined : sample?.thumbnailDataUrl, missing: i === 2,
        }));
        host.recent = async () => items;
        host.removeRecent = async path => items = items.filter(item => item.filePath !== path);
      })()`);
      await resize(1180, 760);
      await closeToHome();
      await settleMotion(sessionId);
      const firstThree = '春日花束,亚麻手袋,荷花';
      await check(firstThree);
      if (!await evalInPage(sessionId, `document.querySelectorAll('.home-thumb-placeholder').length === 2 &&
          document.querySelector('.home-gallery article:last-child > button').disabled`)) throw Error('missing preview or project fallback');
      await shot(sessionId, 'home-recent-grid');
      await clickSelector(sessionId, '.gallery-mode [aria-label="列表视图"]');
      await waitFor(sessionId, "!!document.querySelector('.home-gallery.is-list')");
      await check(firstThree);
      await shot(sessionId, 'home-recent-list');
      for (const [width, height] of [[1280,720], [1366,768], [1440,940], [1920,1080], [1180,760]]) {
        await resize(width, height);
        await check(firstThree);
      }
      await evalInPage(sessionId, "document.querySelector('.gallery-all').focus()");
      await clickSelector(sessionId, '.gallery-all');
      await waitFor(sessionId, "document.activeElement.matches('.recent-search input') && document.querySelectorAll('.recent-results article').length === 10");
      await shot(sessionId, 'home-recent-drawer');
      if (!await evalInPage(sessionId, `(() => {
        const results = document.querySelector('.recent-results');
        return document.querySelector('.recent-drawer').getBoundingClientRect().left === 0 && results.scrollHeight > results.clientHeight;
      })()`)) throw Error('drawer placement or scroll');
      await search('  dAiSy ', 1);
      await search('没有这个作品', 0);
      await clickSelector(sessionId, '.recent-empty button');
      await waitFor(sessionId, "document.querySelectorAll('.recent-results article').length === 10");
      await search('花', 3);
      await shot(sessionId, 'home-recent-filter');
      await checkIconCenter('.recent-drawer header .icon-btn');
      await checkIconCenter('.recent-search .icon-btn');
      await checkIconCenter('.recent-results .home-remove');
      await clickSelector(sessionId, '.recent-results .home-remove');
      await check('亚麻手袋,荷花,小熊胸针');
      await waitFor(sessionId, "document.querySelectorAll('.recent-results article').length === 2");
      await send('Input.dispatchKeyEvent', { type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27 }, sessionId);
      await waitFor(sessionId, "document.activeElement.matches('.gallery-all') && !document.querySelector('.recent-drawer')", 2000, 'close and restore focus');
    } finally {
      await evalInPage(sessionId, 'Object.assign(window.aemb.project, window.originalRecent); delete window.originalRecent; true');
      await resize(1440, 940);
      await clickSelector(sessionId, '.home-resume');
      await waitFor(sessionId, "!!document.querySelector('[data-testid=project-menu-button]')", 5000, 'return to editor');
    }
  });
  await step('a failed simplify refresh cannot apply an older preview or change the recovery draft', async () => {
    await go('project-menu-button');
    await clickByText(sessionId, '简化设计');
    try {
      await waitFor(sessionId, "document.querySelector('.simplify-drawer-foot .btn-gold')?.disabled === false", 6000, 'initial simplification');
      await evalInPage(sessionId, `(() => {
        window.beforeSimplify = localStorage.getItem('aemb.preview.recovery.v1');
        window.realSimplify = window.aemb.engine.simplifyPreview;
        window.aemb.engine.simplifyPreview = async () => { throw Error('模拟试算失败'); };
        document.querySelector('.simplify-option-card input[type=checkbox]').click();
      })()`);
      await waitFor(sessionId, "!!document.querySelector('.simplify-live-bar.is-error') && document.querySelector('.simplify-drawer-foot .btn-gold')?.disabled", 4000, 'failed preview is blocked');
      await sleep(1000);
      if (!await evalInPage(sessionId, "window.beforeSimplify === localStorage.getItem('aemb.preview.recovery.v1')")) throw Error('unapproved preview reached recovery');
    } finally {
      await evalInPage(sessionId, "if (window.realSimplify) window.aemb.engine.simplifyPreview = window.realSimplify; true");
      await clickSelector(sessionId, 'button[aria-label="关闭简化设计抽屉"]');
    }
    await waitFor(sessionId, "!document.querySelector('.simplify-drawer') && document.querySelector('[data-testid=workflow-quality]')?.disabled === false", 5000, 'original restored');
  });
  await step('single-line lettering validates IME, glyphs and dimensions before adding one object', async () => {
    await closeToHome();
    await go('home-start-blank');
    await waitFor(sessionId, "document.querySelector('[data-testid=tool-lettering]')?.disabled === false", 5000, 'blank canvas lettering');
    await go('project-menu-button');
    await go('workbench-help');
    await waitFor(sessionId, "document.querySelector('[data-testid=help-dialog]')?.innerText.includes('绣一个名字')", 3000, 'help from editor');
    await shot(sessionId, 'workbench-help');
    await clickSelector(sessionId, '[data-testid=help-dialog] [aria-label=关闭]');
    await waitFor(sessionId, "!document.querySelector('[data-testid=help-dialog]')", 3000, 'help dismissed');
    await shot(sessionId, 'blank-actions');
    await go('empty-lettering-start');
    const disabled = "document.querySelector('[data-testid=lettering-apply]')?.disabled";
    await waitFor(sessionId, disabled + " && document.activeElement?.matches('[data-testid=lettering-text]')", 3000, 'empty input focus');
    const type = value => setValue(sessionId, '[data-testid=lettering-text]', value);
    for (const [value, message] of [['\u0378', '缺少'], ['A'.repeat(33), '32'], ['田'.repeat(31), '超出']]) {
      await type(value);
      await waitFor(sessionId, disabled + " && document.querySelector('[data-testid=lettering-error]')?.innerText.includes('" + message + "')", 5000, message);
    }
    await type('田小A8');
    await waitFor(sessionId, disabled + ' === false', 5000, 'mixed glyphs');
    await evalInPage(sessionId, `(() => {
      const el = document.querySelector('[data-testid=lettering-text]');
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, isComposing: true, key: 'Enter' }));
    })()`);
    await waitFor(sessionId, disabled, 2000, 'composition blocks submission');
    await evalInPage(sessionId, "document.querySelector('[data-testid=lettering-text]').dispatchEvent(new CompositionEvent('compositionend', { bubbles:true }))");
    await waitFor(sessionId, disabled + ' === false', 4000, 'IME committed');
    const rings = await evalInPage(sessionId, "Array.from(document.querySelectorAll('[data-testid=lettering-preview] path'), p => p.getAttribute('d').split('M').length - 1)");
    if (rings[0] !== 5 || rings.length < 6 || rings.slice(-2).join() !== '2,3') throw Error('lost holes or strokes ' + rings);
    await shot(sessionId, 'lettering-preview');
    await go('lettering-cancel');
    await waitFor(sessionId, "!document.querySelector('[data-testid=lettering-dialog], .studio-object-row')", 3000, 'cancel unchanged');
    await go('tool-lettering');
    await type('田小A8');
    await waitFor(sessionId, disabled + ' === false', 4000, 'ready to add');
    await go('lettering-apply');
    await waitFor(sessionId, "document.querySelectorAll('.studio-object-row').length === 1 && document.querySelector('[data-testid=lettering-content]')?.innerText === '田小A8' && document.querySelector('[data-testid=workflow-quality]')?.disabled === false", 12000, 'one editable line');
    await shot(sessionId, 'lettering-workspace');
    return '田小A8 rings ' + rings.join();
  });
  await step('batch checks names, stops on request and downloads a single archive without changing the original', async () => {
    const run = "document.querySelector('[data-testid=batch-run]')?.disabled === false";
    await go('lettering-batch');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=batch-list]')", 3000, 'roster input');
    await setValue(sessionId, '[data-testid=batch-list]', '小明\n\n' + '田'.repeat(30) + '\n' + 'A'.repeat(33));
    await waitFor(sessionId, "document.querySelector('[data-testid=batch-error]')?.innerText.includes('超出') && document.querySelector('[data-testid=batch-run]').disabled", 4000, 'oversize name blocked');
    await go('batch-next-error');
    await waitFor(sessionId, "document.querySelector('[data-testid=batch-correct]')?.innerText.includes('第 4 行')", 3000, 'skip blank lines');
    await go('batch-correct');
    await waitFor(sessionId, "document.activeElement?.id === 'batch-list' && document.activeElement.selectionEnd - document.activeElement.selectionStart === 33", 2000, 'select incorrect name');
    await setValue(sessionId, '[data-testid=batch-list]', '  小明\n\n田小A8\n小明');
    await waitFor(sessionId, run + " && document.querySelectorAll('[data-testid=batch-item]').length === 3", 4000, 'name previews');
    await evalInPage(sessionId, `(() => {
      const engine = window.aemb.engine;
      window.originalDigitize = engine.digitize;
      engine.digitize = async () => { await new Promise(resolve => setTimeout(resolve, 200)); throw Error('cancel test'); };
    })()`);
    try {
      await go('batch-run');
      await waitFor(sessionId, "document.querySelector('[data-testid=batch-close]')?.innerText.includes('停止')", 2000, 'stop available');
      await go('batch-close');
      await waitFor(sessionId, run + " && !document.querySelector('[data-testid=batch-save]')", 3000, 'cancel leaves no ZIP');
    } finally {
      await evalInPage(sessionId, 'window.aemb.engine.digitize = window.originalDigitize; delete window.originalDigitize');
    }
    await go('batch-run');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=batch-save], [data-testid=batch-error]')", 16000, 'batch finished');
    if (!await evalInPage(sessionId, "!!document.querySelector('[data-testid=batch-save]')")) throw Error(await evalInPage(sessionId, "document.querySelector('[data-testid=name-batch]').innerText"));
    const batchRef = () => evalInPage(sessionId, "document.querySelector('[data-testid=batch-reference]')?.textContent");
    const first = await batchRef();
    await waitFor(sessionId, "document.querySelector('[data-testid=batch-sewn]')?.getContext('2d').getImageData(0,0,1200,680).data.some(n => n)", 3000, 'decoded DST drawn');
    await shot(sessionId, 'batch-names');
    await go('batch-switch');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=batch-preview]')", 2500, 'outline view');
    await go('batch-switch');
    await evalInPage(sessionId, "document.querySelectorAll('[data-testid=batch-item]')[1].click()");
    const second = await batchRef();
    if (!first || !second || first === second) throw Error('different designs share number');
    await evalInPage(sessionId, "document.querySelectorAll('[data-testid=batch-item]')[2].click()");
    if (await batchRef() !== first) throw Error('repeated design number differs');
    await evalInPage(sessionId, `(() => {
      const click = HTMLAnchorElement.prototype.click;
      window.zipOutput = [];
      const create = URL.createObjectURL;
      const blobs = new Map();
      URL.createObjectURL = blob => {
        const url = create.call(URL, blob);
        blobs.set(url, blob);
        return url;
      };
      window.endZipTest = () => { HTMLAnchorElement.prototype.click = click; URL.createObjectURL = create; };
      HTMLAnchorElement.prototype.click = function() {
        if (!this.download.endsWith('.zip')) return click.call(this);
        window.zipOutput.push(blobs.get(this.href).arrayBuffer().then(b => Array.from(new Uint8Array(b))));
      };
    })()`);
    try {
      await go('batch-save');
      await waitFor(sessionId, "window.zipOutput.length === 1", 5000, 'one ZIP');
      const { unzipSync, strFromU8 } = await import('fflate');
      const files = unzipSync(Uint8Array.from(await evalInPage(sessionId, 'window.zipOutput[0]')));
      if (Object.keys(files).length !== 4 || !files['001-小明.dst'] || !files['002-田小A8.dst'] || !files['003-小明.dst'] ||
          !strFromU8(files['生产清单.txt']).includes('003-小明.dst')) throw Error('incorrect roster files');
      const refs = strFromU8(files['生产清单.txt']).match(/[A-F0-9]{4}(-[A-F0-9]{4}){2}/g);
      if (refs?.join() !== [first, second, first].join()) throw Error('wrong manifest references');
    } finally {
      await evalInPage(sessionId, 'window.endZipTest(); delete window.endZipTest; delete window.zipOutput');
    }
    await go('batch-close');
    await waitFor(sessionId, "document.querySelector('[data-testid=lettering-content]')?.innerText === '田小A8' && document.querySelectorAll('.studio-object-row').length === 1", 3000, 'source intact');
  });
  await step('lettering copies edit independently and outline conversion is explicit and undoable', async () => {
    const button = async label => {
      if (!await clickSelector(sessionId, 'button[aria-label="' + label + '"]')) throw Error('unavailable ' + label);
    };
    const checkLine = text => waitFor(sessionId, "document.querySelector('[data-testid=lettering-content]')?.innerText === '" + text + "'", 4000, 'editable ' + text);
    await button('锁定或解锁对象');
    await waitFor(sessionId, "document.querySelector('[data-testid=lettering-edit]')?.disabled && document.querySelector('[data-testid=lettering-outline]')?.disabled", 3000, 'locked');
    await button('锁定或解锁对象');
    await button('复制对象');
    await waitFor(sessionId, "document.querySelectorAll('.studio-object-row').length === 2", 3000, 'duplicate');
    await go('lettering-edit');
    await setValue(sessionId, '[data-testid=lettering-text]', '小明');
    await waitFor(sessionId, "document.querySelector('[data-testid=lettering-apply]')?.disabled === false", 5000, 'edit preview');
    const parts = await evalInPage(sessionId, "document.querySelectorAll('[data-testid=lettering-preview] path').length");
    await go('lettering-apply');
    await checkLine('小明');
    if (!await evalInPage(sessionId, "Array.from(document.querySelectorAll('.studio-object-main')).some(el => el.textContent.includes('田小A8'))")) throw Error('duplicate changed original');
    await button('撤销');
    await checkLine('田小A8');
    await button('重做');
    await checkLine('小明');
    await go('lettering-outline');
    await checkLine('小明');
    await go('lettering-confirm-outline');
    await waitFor(sessionId, "document.querySelectorAll('.studio-object-row').length === " + (parts + 1) + " && !document.querySelector('[data-testid=lettering-edit]')", 3000, 'released contours');
    await button('撤销');
    await checkLine('小明');
    return 'one copy released into ' + parts + ' outlines, then restored';
  });
  await step('a missing lettering font preserves the saved outlines until a replacement is selected', async () => {
    const disabled = "document.querySelector('[data-testid=lettering-apply]')?.disabled";
    await go('lettering-edit');
    await waitFor(sessionId, disabled + ' === false', 4000, 'original outlines');
    const ink = () => evalInPage(sessionId, "Array.from(document.querySelectorAll('[data-testid=lettering-preview] path'), p => p.getAttribute('d')).join(' ')");
    const original = await ink();
    await go('lettering-cancel');
    // Simulate a device without any of the preset fonts. Only the availability probe is affected.
    await evalInPage(sessionId, `(() => {
      const proto = CanvasRenderingContext2D.prototype;
      window.measureBeforeTest = proto.measureText;
      proto.measureText = function(text) {
        return text === 'Wim 090 i.lll ABC' ? {width: this.font.endsWith('monospace') ? 100 : 150} :
          window.measureBeforeTest.call(this, text);
      };
    })()`);
    try {
      await go('lettering-edit');
      await waitFor(sessionId, disabled + " === false && document.querySelector('[data-testid=lettering-warning]')?.innerText.includes('未安装')", 4000, 'missing font notice');
      await evalInPage(sessionId, `(() => {
        const el = document.querySelector('[data-testid=lettering-thread]');
        el.selectedIndex = 1;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      if (await ink() !== original) throw Error('recoloring redrew missing font');
      await setValue(sessionId, '[data-testid=lettering-text]', 'A8');
      await waitFor(sessionId, disabled + " && document.querySelector('[data-testid=lettering-error]')?.innerText.includes('另选字体')", 4000, 'no silent font substitution');
      await evalInPage(sessionId, `(() => {
        const el = document.querySelector('[data-testid=lettering-font]');
        el.value = 'sans-serif';
        el.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await waitFor(sessionId, disabled + " === false && document.querySelector('[data-testid=lettering-warning]')?.innerText.includes('系统默认字体')", 4000, 'explicit replacement');
    } finally {
      await evalInPage(sessionId, 'CanvasRenderingContext2D.prototype.measureText = window.measureBeforeTest; delete window.measureBeforeTest');
      await clickSelector(sessionId, '[data-testid=lettering-cancel]');
    }
    await waitFor(sessionId, "document.querySelector('[data-testid=lettering-content]')?.innerText === '小明'", 3000, 'cancel preserves saved text');
  });
  await step('help and model settings support keyboard focus and dismissal', async () => {
    await closeToHome();
    for (const [label, id] of [['帮助','help-dialog'],['AI 设置','model-setup-dialog']]) {
      await go('home-menu');
      await evalInPage(sessionId, `(() => {
        const trigger = [...document.querySelectorAll('.home-links button')].find(el => el.innerText.trim() === '${label}');
        trigger.focus(); trigger.click(); return true;
      })()`);
      await waitFor(sessionId, "document.activeElement?.closest('[data-testid=" + id + "]') != null", 3000, 'dialog has focus');
      await settleMotion(sessionId);
      const close = '[data-testid=' + id + '] .icon-btn';
      const point = await evalInPage(sessionId, `(() => {
        const r = document.querySelector('${close}').getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point }, sessionId);
      await waitFor(sessionId, "!!document.querySelector('" + close + ":hover')", 2000, 'hover dialog close');
      await checkIconCenter(close);
      await shot(sessionId, '21-' + id);
      await evalInPage(sessionId, "document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {bubbles:true,key:'Tab',shiftKey:true}))");
      if (!await evalInPage(sessionId, "document.activeElement.closest('[role=dialog]') != null && document.activeElement.getAttribute('aria-label') !== '关闭'")) throw Error('Shift Tab did not wrap');
      await evalInPage(sessionId, "document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {bubbles:true,key:'Escape'}))");
      await waitFor(sessionId, "!document.querySelector('[role=dialog]') && document.activeElement?.matches('[data-testid=home-menu][aria-expanded=false]')", 3000, 'dialog returns focus');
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
      await waitFor(sessionId, "window.sentHomeReference && document.querySelector('[data-testid=ai-picture]')?.innerText.includes('第 1 版') && document.querySelector('[data-testid=ai-join]')?.disabled === false", 16000, 'reference image-edit preview');
      await go('ai-join');
      await waitFor(sessionId, "document.querySelector('[data-testid=workflow-quality]')?.disabled === false", 12000, 'reference ready');
    } finally { await evalInPage(sessionId, 'window.aemb.ai.generate = window.testOriginalGenerate;true'); }
  });
  await step('home prompt starts generation, isolated adoption undoes in one action', async () => {
    await closeToHome();
    await setValue(sessionId, '[data-testid=home-prompt]', '春日花园里的红色小花');
    await go('home-start-ai');
    await waitFor(sessionId, backgroundReady, 16000, 'original with stitches ready');
    await go('ai-join');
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
    await waitFor(sessionId, backgroundReady, 12000, 'retried trial');
    return 'failed fixture, editable original, recovered preview';
  });
  await step('trace and trial failures recover on the original without resubmitting to AI', async () => {
    await closeToHome();
    await evalInPage(sessionId, `(() => {
      window.savedPost=Worker.prototype.postMessage;
      window.savedTrial=window.aemb.engine.digitize;
      window.savedImage=window.aemb.ai.generate;
      window.imageCalls=0;
      window.aemb.ai.generate = x => {window.imageCalls++;return window.savedImage(x)};
      Worker.prototype.postMessage=function(payload,...rest){
        if(payload.kind!=='trace')return window.savedPost.call(this,payload,...rest);
        Worker.prototype.postMessage=window.savedPost;
        this.dispatchEvent(new MessageEvent('message',{data:{error:'本地分区失败'}}));
      };
      window.aemb.engine.digitize=async()=>{throw Error('本地试算失败')};
    })()`);
    const retry = '[data-testid=ai-preview-state] button';
    try {
      await setValue(sessionId, '[data-testid=home-prompt]', '保持原图');
      await go('home-start-ai');
      for (const reason of ['本地分区失败', '本地试算失败']) {
        await waitFor(sessionId, `${originalVisible} && document.querySelector('[data-testid=ai-join]').disabled &&
          document.querySelector('[data-testid=ai-preview-state]')?.innerText.includes('${reason}')`, 9000, reason);
        if (reason === '本地试算失败') await evalInPage(sessionId, 'window.aemb.engine.digitize=window.savedTrial;true');
        await clickSelector(sessionId, retry);
      }
      await waitFor(sessionId, backgroundReady, 9000, 'successful local trial');
      if (await evalInPage(sessionId, 'window.imageCalls!==1')) throw Error('local retry resubmitted the image');
    } finally {
      await evalInPage(sessionId, 'Worker.prototype.postMessage=window.savedPost;window.aemb.engine.digitize=window.savedTrial;window.aemb.ai.generate=window.savedImage;true');
    }
  });

  await step('cancelling the remainder of a batch keeps successes and ignores late replies', async () => {
    await evalInPage(sessionId, `(() => {
      const count = document.querySelector('.creation-advanced select');
      count.value='4';
      count.dispatchEvent(new Event('change',{bubbles:true}));
      window.originalGenerate=window.aemb.ai.generate;
      window.heldImages=[];
      window.sentImages=0;
      window.aemb.ai.generate=x=>++window.sentImages===1 ? window.originalGenerate(x)
        : new Promise(resolve=>window.heldImages.push(async()=>resolve(await window.originalGenerate(x))));
    })()`);
    try {
      await setValue(sessionId, '[data-testid=ai-composer-input]', '四种配色');
      await go('ai-primary-action');
      await waitFor(sessionId, `window.sentImages===3 && document.querySelector('[data-testid=ai-batch-progress]')?.innerText.includes('1 / 4')
        && document.querySelector('[data-testid=ai-original]')?.alt === '第 2 版'`, 12000, 'first of four');
      await setValue(sessionId, '[data-testid=ai-composer-input]', '保留第二版');
      await go('ai-primary-action');
      await waitFor(sessionId, "document.querySelectorAll('[data-testid=ai-version-error]').length===3", 4000, 'remaining three cancelled');
      await evalInPage(sessionId, 'Promise.all(window.heldImages.map(finish=>finish()))');
      await waitFor(sessionId, backgroundReady, 12000, 'kept original trial');
      if (!await evalInPage(sessionId, `window.sentImages===3 && document.querySelectorAll('[data-testid=ai-version-thumb] img').length===2 &&
        document.querySelector('[data-testid=ai-composer-input]').value==='保留第二版' &&
        document.querySelector('[data-testid=ai-original]').alt==='第 2 版'`)) throw Error('queued request sent or late result accepted');
      await shot(sessionId, '21b-ai-batch');
    } finally { await evalInPage(sessionId, 'window.aemb.ai.generate=window.originalGenerate;delete window.heldImages;true'); }
  });

  const sendPicture = (name, paste = false, copies = 1) => evalInPage(sessionId, `(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 144;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0,0,144,144);
    ctx.fillStyle = '${paste ? '#318442' : '#c12231'}';
    ctx.fillRect(24,18,96,108);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const data = new DataTransfer();
    for(let i=0;i<${copies};i++)data.items.add(new File([blob], '${name}', {type:'image/png'}));
    const target = document.querySelector('.ai-composer textarea, .home-composer textarea');
    target.dispatchEvent(${paste ? "new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data})" :
      "new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data})"});
    return true;
  })()`);
  const checkPicture = name => waitFor(sessionId,
    "document.querySelector('[data-testid=ai-picture]')?.innerText.includes('" + name + "')", 6000, 'attached ' + name);
  const checkCanvasReady = () => waitFor(sessionId, "document.querySelector('[data-testid=ai-join]')?.disabled === false", 12000, 'local stitch trial');

  await step('blank canvas accepts a batch drop, switches drafts and appends only the chosen artwork', async () => {
    await closeToHome();
    await go('home-start-blank');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=empty-import-start]')");
    await go('empty-import-start');
    await waitFor(sessionId, "!!document.querySelector('.import-dropzone')");
    await shot(sessionId, 'import-empty');
    await evalInPage(sessionId, `(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 144;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#d43249';
      ctx.fillRect(56,56,32,32);
      const data = new DataTransfer();
      data.items.add(new File([await new Promise(r=>canvas.toBlob(r))], '花.png', {type:'image/png'}));
      data.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><path d="M20 20L40 20L40 40L20 40Z" fill="#40865e"/></svg>'], '叶.svg', {type:'image/svg+xml'}));
      const target = document.querySelector('.import-dropzone');
      for (const type of ['dragover','drop']) {
        if (target.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:data}))) throw Error(type + ' not handled');
      }
    })()`);
    const ready = "document.querySelector('[data-testid=import-primary-action]')?.disabled === false";
    await waitFor(sessionId, ready + " && document.querySelectorAll('.creation-import-item').length===2 && !!document.querySelector('[data-testid=open-craft]') && !document.querySelector('.home-drop')", 12000, 'two drafts, first bitmap active');
    await clickByText(sessionId, '花.png');
    await waitFor(sessionId, ready + " && !!document.querySelector('[data-testid=open-craft]')", 12000, 'bitmap trial');
    const position = selector => evalInPage(sessionId, `(() => {
      const {x,y,width,height} = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return [x,y,width,height].map(Math.round).join(',');
    })()`);
    const slider = '[data-testid=trace-scale]';
    await theme('dark');
    await shot(sessionId, 'dark-preview');
    const point = await evalInPage(sessionId, `(() => {
      const r = document.querySelector('.transform-actions [aria-label="左转 90°"]').getBoundingClientRect();
      return { x:r.left + r.width/2, y:r.top + r.height/2 };
    })()`);
    await send('Input.dispatchMouseEvent', {type:'mouseMoved', ...point}, sessionId);
    await waitFor(sessionId, "document.querySelector('.action-hint')?.innerText === '左转 90°' && getComputedStyle(document.querySelector('.action-hint')).opacity === '1'", 2500, 'rotation hover hint');
    await shot(sessionId, 'rotation-tip');
    await send('Input.dispatchMouseEvent', {type:'mouseMoved', x:30, y:30}, sessionId);
    await evalInPage(sessionId, "document.querySelector('.transform-actions [aria-label=居中]').focus()");
    await send('Input.dispatchKeyEvent', {type:'keyDown', key:'Tab', code:'Tab', windowsVirtualKeyCode:9}, sessionId);
    await send('Input.dispatchKeyEvent', {type:'keyUp', key:'Tab', code:'Tab', windowsVirtualKeyCode:9}, sessionId);
    await waitFor(sessionId, "document.activeElement?.ariaLabel === '左转 90°' && document.querySelector('.action-hint')?.innerText === '左转 90°'", 2500, 'keyboard hint');
    await evalInPage(sessionId, "document.activeElement.blur()");
    await clickSelector(sessionId,'.trace-sections > details:first-child > summary');
    await waitFor(sessionId,"document.querySelector('[data-testid=trace-scale]')?.offsetWidth > 0",2000,'scale visible');
    const before = await position(slider);
    await setValue(sessionId,slider,'82');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=previous-surface]') && document.querySelector('[data-testid=import-primary-action]').disabled", 1500, 'pending trial');
    if (await position(slider) !== before) throw Error('slider moved during trace');
    await waitFor(sessionId, ready, 12000, 'updated trial');
    if (await position(slider) !== before) throw Error('slider moved after trace');
    const surface = '.creation-canvas .sample-surface';
    const size = await position(surface);
    for (const label of ['原图','分区','绣效']) {
      await clickByText(sessionId,label);
      await waitFor(sessionId, `document.querySelector('.creation-preview-toolbar .segmented .is-active')?.innerText === '${label}'`);
      if (await position(surface) !== size) throw Error('preview bounds changed on '+label);
    }
    await go('open-craft');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=craft-studio]')");
    await clickByText(sessionId, '收起试调');
    await go('import-primary-action');
    const planned = "document.querySelector('[data-testid=workflow-quality]')?.disabled === false";
    await waitFor(sessionId, planned + " && document.querySelectorAll('.studio-object-row').length===1", 14000, 'only bitmap adopted');
    await sleep(350);
    const canvasBounds = await position('.design-canvas');
    await shot(sessionId,'dark-editor');
    await theme('system');
    for (const mode of ['shape','stitch','thread']) {
      await go('view-'+mode);
      await sleep(350);
      if (await position('.design-canvas') !== canvasBounds) throw Error('canvas bounds changed on '+mode);
    }
    for (let i=0;i<4;i++) await clickSelector(sessionId, '[aria-label="放大"]');
    await sleep(200);
    const zoomed = await position('.design-canvas');
    if (zoomed === canvasBounds) throw Error('zoom did not apply');
    await go('view-shape');
    await sleep(350);
    if (await position('.design-canvas') !== zoomed) throw Error('lost zoom or pan above 300%');
    await evalInPage(sessionId, "window.dispatchEvent(new KeyboardEvent('keydown',{ctrlKey:true,key:'0'}))");
    await go('view-thread');
    await sleep(350);
    if (await position('.design-canvas') !== canvasBounds) throw Error('Ctrl+0 did not reset zoom');
    await go('tool-import');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=edit-on-canvas]') && !document.querySelector('[data-testid=open-craft]')");
    await go('creation-back');
    await waitFor(sessionId,"!!document.querySelector('[data-testid=continue-import]')",5000,'pending list after return');
    await go('continue-import');
    await waitFor(sessionId, ready + " && document.querySelector('.sample-stats')?.innerText.includes('追加后合计') && document.querySelector('[data-testid=import-primary-action]').innerText.includes('追加到画布')", 12000, 'combined trial');
    if (!await evalInPage(sessionId, "document.querySelector('.hoop-control').innerText.includes('圆框') && !!document.querySelector('.sample-hoop')")) throw Error('missing round hoop for centered stitches');
    await clickSelector(sessionId, '.fabric-toggle');
    await waitFor(sessionId, "document.querySelector('.hoop-control').innerText.includes('全幅') && !document.querySelector('.sample-hoop')", 3000, 'flat fabric');
    await clickSelector(sessionId, '.fabric-toggle');
    await go('hoop-control');
    await waitFor(sessionId,"!document.querySelector('.sample-hoop') && document.querySelector('.hoop-control').innerText.includes('始终全幅')");
    await go('hoop-control');
    await clickByText(sessionId,'仅看此图');
    await waitFor(sessionId,ready+" && document.querySelector('.sample-stats')?.innerText.includes('仅此图') && document.querySelector('[data-testid=import-primary-action]').innerText.includes('查看组合预览')",10000,'single trial');
    await go('import-primary-action');
    await waitFor(sessionId,ready+" && document.querySelector('.sample-stats')?.innerText.includes('追加后合计')",10000,'return to combined');
    const xField='.motif-placement .field-inline:nth-child(3) input';
    await evalInPage(sessionId,"document.querySelector('"+xField+"').focus()");
    await setValue(sessionId,xField,'72');
    await evalInPage(sessionId,"document.querySelector('"+xField+"').blur()");
    await waitFor(sessionId,ready+" && document.querySelector('"+xField+"').value==='72'",10000,'moved candidate');
    await shot(sessionId, 'import-append');
    await go('import-primary-action');
    await waitFor(sessionId, planned + " && document.querySelectorAll('.studio-object-row').length===2", 14000, 'two objects after append');
    await clickSelector(sessionId, 'button[aria-label="撤销"]');
    await waitFor(sessionId, "document.querySelectorAll('.studio-object-row').length===1", 5000, 'undo only the appended motif');
    await clickSelector(sessionId,'button[aria-label="重做"]');
    await waitFor(sessionId,planned+" && document.querySelectorAll('.studio-object-row').length===2");
    await go('rail-objects');
    await clickByText(sessionId,'叶.svg');
    await waitFor(sessionId,"document.querySelector('"+xField+"')?.value==='72'",5000,'redo restores exact placement');
    await go('copy-motif');
    await waitFor(sessionId,"document.querySelectorAll('.studio-object-row').length===3 && document.querySelector('"+xField+"')?.value==='76'",5000,'independent copy');
    await clickSelector(sessionId,'button[aria-label="撤销"]');
    await waitFor(sessionId,"document.querySelectorAll('.studio-object-row').length===2",5000,'undo only the copy');
  });

  await step('drag directly to canvas, move a two-color motif, edit one region and undo the copy', async () => {
    await closeToHome();
    await go('home-start-blank');
    await waitFor(sessionId,"!!document.querySelector('[data-testid=empty-editor]')");
    if (await evalInPage(sessionId,"!!document.querySelector('[data-testid=canvas-pick]')")) throw Error('Standalone upload panel still present');
    await shot(sessionId, 'blank-canvas');
    await evalInPage(sessionId,`(() => {
      const dt=new DataTransfer();
      const svg='<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><path d="M25 35H45V55H25Z" fill="#287761"/><path d="M55 35H75V55H55Z" fill="#bd2929"/></svg>';
      dt.items.add(new File([svg],'双叶.svg',{type:'image/svg+xml'}));
      dt.items.add(new File(['broken'],'损坏.png',{type:'image/png'}));
      dt.items.add(new File(['dst'],'单独打开.dst',{type:'application/octet-stream'}));
      const canvas=document.querySelector('[data-testid=empty-editor]');
      for (const type of ['dragover','drop']) {
        const event=new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:dt});
        canvas.dispatchEvent(event);
        if (!event.defaultPrevented) throw Error('Canvas did not handle '+type);
      }
    })()`);
    const ready="document.querySelector('[data-testid=import-primary-action]')?.disabled===false && !!document.querySelector('[data-testid=placement-handle]')";
    await waitFor(sessionId,ready,10000,'direct drop preview');
    await waitFor(sessionId,"document.querySelector('.import-failures')?.innerText.includes('损坏.png') && document.querySelector('.import-failures')?.innerText.includes('单独打开.dst')",3000,'each skipped file named');
    const x="Number(document.querySelector('.motif-placement .field-inline:nth-child(3) input')?.value)";
    const start=await evalInPage(sessionId,x);
    await drag(sessionId,'[data-testid=placement-handle]',30,0,true);
    if(await evalInPage(sessionId,x)!==start) throw Error('Escape changed preview');
    await drag(sessionId,'[data-testid=placement-handle]',30,0);
    await waitFor(sessionId,ready+' && '+x+'>'+start,10000,'preview moved');
    const placed=await evalInPage(sessionId,x);
    await go('import-primary-action');
    await waitFor(sessionId,"document.querySelectorAll('.studio-object-row.is-active').length===2 && document.querySelector('[data-testid=workflow-quality]')?.disabled===false",14000,'joined two regions');
    if(await evalInPage(sessionId,x)!==placed) throw Error('placed position differs from trial');
    await go('view-shape');
    await settleMotion(sessionId);
    const points="Array.from(document.querySelectorAll('path.design-object'),o=>o.getBBox().x)";
    const before=await evalInPage(sessionId,points);
    await drag(sessionId,'path.design-object',-30,10);
    const after=await evalInPage(sessionId,points);
    if(after.length!==2 || !(after[0]<before[0]) || Math.abs((after[0]-before[0])-(after[1]-before[1]))>0.01) throw Error('group drag '+before+' -> '+after);
    await go('edit-region');
    await waitFor(sessionId,"document.querySelectorAll('.studio-object-row.is-active').length===1",3000,'one region');
    await waitFor(sessionId,"document.querySelectorAll('.pattern-inspector .transform-actions button').length===6 && !document.querySelector('.motif-inspector')",3000,'single region controls');
    await shot(sessionId,'region-properties');
    await pointerOn('.panel-thread select');
    await checkOptionGutters();
    await shot(sessionId,'region-thread-list');
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},sessionId);
    await evalInPage(sessionId,"document.activeElement.blur()");
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},sessionId);
    await waitFor(sessionId,"document.querySelectorAll('.studio-object-row.is-active').length===2",3000,'back to group');
    const viewport = (width, height) => send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: 1, mobile: false,
    }, sessionId);
    try {
      await viewport(1024, 700);
      await settleMotion(sessionId);
      await go('edit-region');
      await waitFor(sessionId, "!!document.querySelector('.pattern-inspector')", 3000, 'narrow region');
      await settleMotion(sessionId);
      if (!await evalInPage(sessionId, `(() => {
        const panel = document.querySelector('.pattern-inspector');
        const rect = panel.getBoundingClientRect();
        return getComputedStyle(panel).visibility === 'visible' && rect.right <= innerWidth && rect.width > 0;
      })()`)) throw Error('Region inspector hidden behind the layer drawer');
      await shot(sessionId, 'narrow-region');
      await pointerOn('.pattern-inspector .panel-parent');
      await waitFor(sessionId, "!!document.querySelector('[data-testid=copy-motif]')", 3000, 'return to whole motif');
    } finally {
      await viewport(1440, 940);
    }
    await go('copy-motif');
    await waitFor(sessionId,"document.querySelectorAll('.studio-object-row').length===4 && document.querySelectorAll('.studio-object-row.is-active').length===2",5000,'copy selection');
    await shot(sessionId,'combined-groups');
    await undo();
    await waitFor(sessionId,"document.querySelectorAll('.studio-object-row').length===2",3000,'one undo');
  });

  // Only for the locally started test server and an explicitly supplied PNG.
  // Never send a personal image to a user-provided site or a generation API.
  if (server && process.env.AEMB_SMOKE_PHOTO) await step('local photograph, detail comparison and editable tone layers', async () => {
    await closeToHome();
    const bytes = readFileSync(process.env.AEMB_SMOKE_PHOTO);
    if (bytes.readUInt32BE(0) !== 0x89504e47 || bytes.length > 10_000_000) throw Error('Expected PNG up to 10 MB');
    if (!await evalInPage(sessionId, "location.origin === " + JSON.stringify(new URL(URL_TARGET).origin))) throw Error('unexpected origin');
    await evalInPage(sessionId, `(() => {
      window.baseGenerate=window.aemb.ai.generate;
      window.remoteCalls=0;
      window.aemb.ai.generate=()=>{window.remoteCalls++;throw Error('offline test')};
      const data = new DataTransfer();
      const bytes = Uint8Array.from(atob('${bytes.toString('base64')}'), ch=>ch.charCodeAt(0));
      data.items.add(new File([bytes], 'portrait.png', {type:'image/png'}));
      document.querySelector('.home-composer textarea').dispatchEvent(
        new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data}));
    })()`);
    try {
      await checkPicture('portrait.png');
      await go('home-start-ai');
      await checkCanvasReady();
      const stats = () => evalInPage(sessionId, "document.querySelector('.sample-stats').innerText");
      const initial = await stats();
      await shot(sessionId, 'photo-auto');
      await go('photo-portrait');
      await waitFor(sessionId,"document.querySelector('[data-testid=trace-mode]')?.value==='portrait'",4000,'structural mode');
      await checkCanvasReady();
      const original = await stats();
      await go('open-craft');
      const proofReady = () => waitFor(sessionId,
        "document.querySelector('[data-testid=craft-join]')?.disabled===false && !!document.querySelector('[data-testid=craft-coverage]')",15000,'fabric proof');
      await proofReady();
      await go('craft-pin');
      await clickByText(sessionId,'区域编辑');
      await waitFor(sessionId,"!!document.querySelector('[data-testid=craft-map] path[data-kind=face]')",4000,'region editor');
      await evalInPage(sessionId, "document.querySelector('[data-testid=craft-map] path[data-kind=face]').dispatchEvent(new MouseEvent('click',{bubbles:true}));true");
      await waitFor(sessionId,"!!document.querySelector('[aria-label=选区线色]')",4000,'selected face');
      await shot(sessionId,'craft-region');
      await setValue(sessionId,'[data-testid=craft-command]','选区改成榻榻米，针向 35 度，弯曲 20 度');
      await go('craft-parse');
      await go('craft-apply');
      await proofReady();
      await go('craft-undo');
      await proofReady();
      if (await stats()!==original) throw Error('undo changed initial stitches');
      await go('craft-redo');
      await proofReady();
      await go('photo-tone');
      await proofReady();
      await shot(sessionId,'craft-simulation');
      await clickByText(sessionId,'版本对照');
      await waitFor(sessionId,"document.querySelectorAll('[data-testid=craft-coverage]').length===2",15000,'both A and B previews');
      await shot(sessionId,'craft-versions');
      await go('craft-restore');
      await proofReady();
      if (await stats()!==original) throw Error('version restore changed initial stitches');
      await clickByText(sessionId,'收起试调');
      await checkCanvasReady();
      await go('photo-tone');
      await waitFor(sessionId, "document.querySelector('[data-testid=trace-mode]')?.value==='tone'", 4000, 'photo shortcut');
      await checkCanvasReady();
      const trial = await stats();
      await shot(sessionId, 'photo-tone');
      await clickByText(sessionId, '细节对照');
      await waitFor(sessionId, "!!document.querySelector('[data-testid=trace-comparison] img')", 4000, 'comparison with original');
      await shot(sessionId, 'photo-comparison');
      await go('ai-join');
      await waitFor(sessionId, "document.querySelector('[data-testid=workflow-quality]')?.disabled===false", 18000, 'photo quality');
      if (await evalInPage(sessionId, "window.remoteCalls !== 0")) throw Error('unexpected service request');
      return initial + ' → ' + original + ' → ' + trial;
    } finally { await evalInPage(sessionId, 'window.aemb.ai.generate=window.baseGenerate;true'); }
  });

  await step('one composer supports file-only preview and adoption with zero image service requests', async () => {
    await closeToHome();
    await evalInPage(sessionId, "window.baseGenerate=window.aemb.ai.generate;window.remoteCalls=0;window.aemb.ai.generate=x=>{window.remoteCalls++;return window.baseGenerate(x)};true");
    try {
      await sendPicture('local.png');
      await checkPicture('local.png');
      if (!await evalInPage(sessionId, "document.querySelector('[data-testid=home-start-ai]').innerText.includes('查看图片')")) throw Error('incorrect upload action');
      await go('home-start-ai');
      await checkPicture('local.png');
      await checkCanvasReady();
      await go('ai-quick-cutout');
      if (!await evalInPage(sessionId, "document.querySelector('[data-testid=ai-composer-input]').value.includes('移除背景')")) throw Error('no cutout suggestion');
      await go('ai-join');
      await waitFor(sessionId, "document.querySelector('[data-testid=workflow-quality]')?.disabled === false", 15000, 'local adoption');
      if (await evalInPage(sessionId, "window.remoteCalls !== 0")) throw Error('unexpected service request');
    } finally { await evalInPage(sessionId, 'window.aemb.ai.generate=window.baseGenerate;true'); }
  });

  await step('text first, replace, paste, remove, preview history and branch in the same conversation', async () => {
    await closeToHome();
    await evalInPage(sessionId, `(() => {
      window.baseGenerate=window.aemb.ai.generate;
      window.requests=[];
      window.aemb.ai.generate = x => {
        const {prompt,instruction,intent,baseImage,referenceAssets,sessionId}=x.request;
        window.requests.push({prompt,instruction,intent,base:baseImage?.assetId,refs:referenceAssets?.length,sessionId});
        if(instruction==='延迟返回')return new Promise(resolve=>{window.finishHeld=()=>resolve(window.baseGenerate(x))});
        return window.baseGenerate(x);
      };
    })()`);
    const field = '[data-testid=ai-composer-input]';
    const submitText = async text => {await setValue(sessionId, field, text);await go('ai-primary-action')};
    try {
      await setValue(sessionId, '[data-testid=home-prompt]', '小花');
      await go('home-start-ai');
      await checkPicture('第 1 版');
      await checkCanvasReady();
      await go('ai-quick-style');
      if (!await evalInPage(sessionId, `(() => {
        const draft = document.querySelector('[data-testid=ai-composer-input]').value;
        return draft.includes('平涂插画') && draft.includes('大色块') && !draft.includes('刺绣') && window.requests.length===1;
      })()`)) throw Error('style suggestion must only fill a flat-artwork instruction');
      await setValue(sessionId, field, '保留草稿');
      await sendPicture('replace.png');
      await checkPicture('replace.png');
      await sendPicture('invalid-many.png', false, 2);
      await checkPicture('replace.png');
      await sendPicture('pasted.png', true);
      await checkPicture('pasted.png');
      await clickSelector(sessionId, '[aria-label^="第 1 版"][data-testid=ai-version-thumb]');
      await go('ai-preview-picture');
      await waitFor(sessionId, "document.querySelector('.ai-preview-footer')?.innerText.includes('pasted.png')", 4000, 'return to attached image');
      if (!await evalInPage(sessionId, "window.requests.length === 1 && document.querySelector('[data-testid=ai-composer-input]').value==='保留草稿'")) throw Error('upload submitted or lost the draft');
      await go('ai-primary-action');
      await checkPicture('第 2 版');
      await clickSelector(sessionId, '[aria-label^="第 1 版"][data-testid=ai-version-thumb]');
      await checkPicture('第 2 版');
      await go('ai-use-preview');
      await checkPicture('第 1 版');
      await submitText('调整颜色');
      await checkPicture('第 3 版');
      await setValue(sessionId, field, '从头开始');
      await go('ai-remove-image');
      if (!await evalInPage(sessionId, "document.querySelector('[data-testid=ai-primary-action]').innerText==='生成图片' && document.querySelector('[data-testid=ai-composer-input]').value==='从头开始' && !!document.querySelector('[data-testid=ai-use-preview]')")) throw Error('removing the picture lost preview or prompt');
      await go('ai-primary-action');
      await checkPicture('第 4 版');
      await submitText('延迟返回');
      await waitFor(sessionId, "!!window.finishHeld", 4000, 'pending generate');
      await sendPicture('new-draft.png');
      await checkPicture('new-draft.png');
      await setValue(sessionId, field, '用户新输入');
      await evalInPage(sessionId, 'window.finishHeld();true');
      await waitFor(sessionId, "document.querySelectorAll('[data-testid=ai-version-thumb] img').length === 5", 8000, 'late result in history');
      await checkPicture('new-draft.png');
      await checkCanvasReady();
      if (!await evalInPage(sessionId, `(() => {
        const r=window.requests;
        return r.length===5 && new Set(r.map(i=>i.sessionId)).size===1 &&
          !r[0].base && r[0].intent==='text-to-image' && r[1].base && r[1].intent==='image-edit' &&
          r[1].instruction==='保留草稿' && r[2].base && r[1].base!==r[2].base && r[2].instruction==='调整颜色' &&
          r.every(i=>i.prompt.startsWith(i.instruction) && !/平涂|3 至 6|避免渐变/.test(i.prompt)) &&
          r[1].prompt.includes('保留原图构图') && !document.querySelector('.creation-turns').innerText.includes('保留原图构图') &&
          !r[3].base && r[3].intent==='text-to-image' && r.every(i=>!i.refs) &&
          document.querySelector('[data-testid=ai-composer-input]').value==='用户新输入' &&
          document.querySelector('.ai-preview-footer').innerText.includes('new-draft.png') &&
          document.querySelectorAll('.creation-session').length===1
      })()`)) throw Error('wrong request, branch or late update');
      for(const [width,height] of [[1180,760],[1366,768]]){
        await sendViewport(width,height);
        await waitFor(sessionId, `['ai-join','ai-primary-action','ai-replace-image','ai-remove-image','ai-open-model-setup'].every(id=>{
          const el=document.querySelector('[data-testid='+id+']');
          const r=el?.getBoundingClientRect();
          return r && r.width>0 && r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight && el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        })`, 3000, 'AI controls at '+width);
        await shot(sessionId, 'ai-composer-'+width);
      }
    } finally {
      await sendViewport(1440,940);
      await evalInPage(sessionId, 'window.aemb.ai.generate=window.baseGenerate;delete window.finishHeld;true');
    }
    async function sendViewport(width,height){
      await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false},sessionId);
      await sleep(200);
    }
  });

  await step('import can edit, cancel a delayed request, replace the picture and resume the import', async () => {
    await closeToHome();
    await go('home-local-example');
    await waitFor(sessionId, "!!document.querySelector('.creation-color-strip input') && document.querySelector('[data-testid=import-primary-action]')?.disabled === false", 16000, 'ready import with editable colors');
    await setValue(sessionId, '.creation-color-strip input', '#143f62');
    await waitFor(sessionId, "document.querySelector('.creation-color-strip input')?.value==='#143f62' && document.querySelector('[data-testid=import-primary-action]')?.disabled === false", 16000, 'recolored import');
    await go('import-use-ai');
    await checkPicture('.png');
    await checkCanvasReady();
    await evalInPage(sessionId, `(() => {
      window.baseGenerate=window.aemb.ai.generate;
      window.sentBases=[];
      window.aemb.ai.generate = x => {
        window.sentBases.push(x.request.baseImage?.assetId);
        if(window.sentBases.length===1)return new Promise(resolve=>{window.finishCancelled=async()=>resolve(await window.baseGenerate(x))});
        if(window.sentBases.length===2)return Promise.reject(Error('[image-edit-unavailable] 当前服务无法修改图片。'));
        return window.baseGenerate(x);
      };
    })()`);
    try {
      await setValue(sessionId, '[data-testid=ai-composer-input]', '保留主体');
      await go('ai-primary-action');
      await waitFor(sessionId, "!!window.finishCancelled && document.querySelector('[data-testid=ai-primary-action]').innerText==='取消生成'", 5000, 'cancel action');
      await go('ai-primary-action');
      await waitFor(sessionId, "document.querySelector('.creation-error')?.innerText.includes('已取消')", 4000, 'immediate cancellation');
      await evalInPage(sessionId, 'window.finishCancelled()');
      await go('ai-primary-action');
      await waitFor(sessionId, "document.querySelector('.creation-error')?.innerText.includes('无法修改图片')", 5000, 'no silent fallback');
      if (!await evalInPage(sessionId, "window.sentBases.length===2 && window.sentBases[0] && window.sentBases[0]===window.sentBases[1] && !document.querySelector('[data-testid=ai-version-thumb] img')")) throw Error('cancelled output or incorrect retry');
      await go('creation-tab-import');
      await waitFor(sessionId, "document.querySelector('.creation-color-strip input')?.value==='#143f62'", 5000, 'preserved import');
      await go('creation-tab-ai');
      await checkPicture('.png');
      await sendPicture('replacement.png');
      await checkPicture('replacement.png');
      if (!await evalInPage(sessionId, "document.querySelector('[data-testid=ai-composer-input]').value==='保留主体' && document.querySelector('[data-testid=ai-primary-action]').innerText==='修改图片'")) throw Error('failed edit overwrote the new draft');
      await go('ai-primary-action');
      await checkPicture('第 3 版');
      if (!await evalInPage(sessionId, "window.sentBases.length===3 && window.sentBases[2] && window.sentBases[2]!==window.sentBases[0]")) throw Error('new image did not replace failed request');
    } finally { await evalInPage(sessionId, 'window.aemb.ai.generate=window.baseGenerate;delete window.finishCancelled;true'); }
  });

  await step('a cancelled canvas-only save preserves the pending preview and a direct path back from export', async () => {
    await closeToHome();
    await go('home-local-example');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=sample-surface]')", 16000, 'preview before save');
    await setValue(sessionId, '.creation-color-strip input', '#143f62');
    await waitFor(sessionId, "document.querySelector('[data-testid=import-primary-action]')?.disabled === false", 16000, 'preview before returning');
    const before = events.length;
    acceptDialog = false;
    try {
      await clickSelector(sessionId, '[aria-label="保存项目"]');
      if (!events.slice(before).some(event => event.method === 'Page.javascriptDialogOpening' &&
        event.params.message.includes('当前画布为空'))) throw Error('missing blank project warning');
    } finally { acceptDialog = true; }
    await go('creation-back');
    await waitFor(sessionId, "document.querySelector('[data-testid=empty-import-start]')?.innerText.includes('继续处理')", 5000, 'resume import from empty canvas');
    await go('open-export-modal');
    await waitFor(sessionId, "document.querySelector('[data-testid=export-fix]')?.innerText.includes('继续处理')", 3000, 'empty canvas export leads back to preview');
    await go('export-fix');
    await waitFor(sessionId, "document.querySelector('.creation-color-strip input')?.value === '#143f62' && !!document.querySelector('[data-testid=sample-surface]')", 10000, 'draft restored');
  });
  await step('draft dimensions and colors survive recalculation, undo restores the original canvas', async () => {
    await closeToHome();
    await go('home-local-example');
    const ready = () => waitFor(sessionId, "!!document.querySelector('[data-testid=sample-surface]') && !document.querySelector('[data-testid=import-primary-action]').disabled", 16000, 'trial');
    await ready();
    await setValue(sessionId, '.creation-color-strip input', '#143f62');
    await ready();
    await clickSelector(sessionId,'.canvas-size summary');
    const width = '.canvas-size .studio-geometry input';
    await evalInPage(sessionId, "document.querySelector('" + width + "').focus()");
    await setValue(sessionId, width, '96');
    await evalInPage(sessionId, "document.querySelector('" + width + "').blur()");
    await ready();
    await waitFor(sessionId, "document.querySelector('[data-testid=sample-surface]')?.getAttribute('viewBox') === '0 0 96 120' && document.querySelector('.creation-color-strip input').value === '#143f62'",5000,'resized preview and original color mapping');
    if (!await evalInPage(sessionId, "document.querySelector('.hoop-control').innerText.includes('全幅') && !document.querySelector('.sample-hoop')")) throw Error('rectangular preview must show full fabric');
    await go('import-primary-action');
    await waitFor(sessionId, "document.querySelector('.studio-summary')?.innerText.includes('96 × 120') && document.querySelector('[data-testid=workflow-quality]')?.disabled === false", 14000, 'adopt dimensions');
    await go('tool-import');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=sample-surface]') && document.querySelector('.sample-stats')?.innerText.includes('当前画布') && !!document.querySelector('[data-testid=edit-on-canvas]')", 5000, 'adopted thread view, no duplicate adoption');
    await go('creation-back');
    await waitFor(sessionId, "!!document.querySelector('[data-testid=empty-editor]') || !!document.querySelector('.studio-summary')", 5000, 'return from adoption');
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
    await rail(2);
    await clickSelector(sessionId,'.studio-source-main');
    await waitFor(sessionId,"!!document.querySelector('[data-testid=edit-on-canvas]')",6000,'saved SVG linked to canvas');
    await go('import-primary-action');
    await waitFor(sessionId,"document.querySelectorAll('.studio-object-row.is-active').length===1",5000,'original SVG selected');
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
    await go('workflow-quality');
    await atStage('workflow-quality');
    const densityMs = await frame(() => go('density-toggle'));
    await waitFor(sessionId, "document.querySelector('.density-body')?.textContent.includes('共 100,000 针')", 4000, '100k landings');
    const trialMs = await frame(async () => {
      await go('trial-open');
      await waitFor(sessionId, "document.querySelector('[data-testid=trial-export]')?.disabled === false", 6000, '100k raw trial crop');
    });
    const trialCount = await evalInPage(sessionId, "Number(document.querySelector('[data-testid=trial-count]').dataset.count)");
    if (!(trialCount > 0 && trialCount < 100000)) throw Error('unexpected 100k trial count');
    await go('trial-close');
    await go('density-toggle');
    await go('open-export-modal');
    await waitFor(sessionId, "document.querySelector('[data-testid=preview-order]')?.disabled === false", 5000, '100k order available');
    await go('preview-order');
    await waitFor(sessionId, "!!document.querySelector('.order-thumbnail canvas') && document.querySelector('.order-totals')?.innerText.includes('100,000')", 4000, '100k production order');
    await go('back-to-export');
    await clickSelector(sessionId, 'button[aria-label="关闭导出弹窗"]');
    await waitFor(sessionId, "!document.querySelector('.export-modal')", 2000, '100k export closed');
    return JSON.stringify({importMs,zoomMs,selectMs,switchMs,scrubMs,replayMs,densityMs,trialMs,trialCount});
  });

  await step('large preview recovery restores the complete machine sequence and respects clear', async () => {
    await waitFor(sessionId, `(async () => {
      const { recovery } = window.aemb;
      const entry = await recovery.load();
      if (!entry || entry.project.stitches.length !== 100001) return false;
      const pending = recovery.save(entry);
      await recovery.clear();
      await pending;
      if (await recovery.load()) throw Error('stale draft written after clear');
      return true;
    })()`, 12000, 'large draft with all 100001 records');
  });

  await step('multi-page production order retains every color change on a long machine file', async () => {
    await closeToHome();
    const { build } = await import('esbuild');
    const bundle = await build({entryPoints:['packages/core/src/dst.ts'], bundle:true, write:false, platform:'node', format:'esm'});
    const {encodeDst} = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
    const stitches = Array.from({length:72}, (_, i) => [
      {kind:'normal', x:i, y:0}, {kind:'normal', x:i, y:1},
      ...(i < 71 ? [{kind:'color-change', x:i, y:1}] : []),
    ]).flat();
    const data = Buffer.from(encodeDst(stitches)).toString('base64');
    await evalInPage(sessionId, "window.aemb.design.pickDesignFile = async () => ({kind:'embroidery',fileName:'sequence.dst',format:'dst',dataBase64:'" + data + "'});true");
    await go('home-start-import');
    await waitFor(sessionId, "document.querySelector('[data-testid=open-export-modal]')?.dataset.originalAvailable === 'true'", 10000, 'raw sequence');
    await go('open-export-modal');
    await waitFor(sessionId, "document.querySelector('[data-testid=preview-order]')?.disabled === false", 5000, 'long order enabled');
    await go('preview-order');
    await waitFor(sessionId, "document.querySelectorAll('.order-steps tbody tr').length === 72", 3000, 'all 72 steps, beyond screen limit');
    const result = await send('Page.printToPDF', {preferCSSPageSize:true, printBackground:true}, sessionId);
    const pdf = Buffer.from(result.data, 'base64');
    writeFileSync(join(OUT_DIR, 'production-long.pdf'), pdf);
    const pages = pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length || 0;
    if (pages < 2 || pages > 4) throw Error('unexpected pagination for 72 steps: ' + pages);
    await go('back-to-export');
    await clickSelector(sessionId, 'button[aria-label="关闭导出弹窗"]');
    await waitFor(sessionId, "!document.querySelector('.export-modal')", 2000, 'long order closed');
    return pages + ' pages, 72 machine steps';
  });

  await step('an image model rejection can be fixed in the single settings form without losing the prompt', async () => {
    await closeToHome();
    await evalInPage(sessionId, `(async () => {
      const ai = window.aemb.ai;
      const status = await ai.config();
      window.originalAi = {configure: ai.configure, generate: ai.generate, listModels: ai.listModels};
      ai.listModels = async () => ['gpt-yyq', 'gpt-image-1'];
      ai.configure = async ({providerId, endpoint, model}) => {
        Object.assign(status.providers.find(p => p.id === providerId), {configured: true, modelId: model, endpoint});
        return {...status, defaultProviderId: providerId, defaultModelId: model};
      };
      ai.generate = async ({requestId, request}) => {
        if (request.providerId !== 'openai-image' || request.mode !== 'text-to-image' || request.baseImage)
          throw Error('Incorrect image request');
        if (request.modelId === 'gpt-yyq')
          throw Error("Error invoking remote method 'ai:generate': Error: [image-model-required] 服务不接受该图像模型。");
        if (request.modelId !== 'gpt-image-1') throw Error('Incorrect image model');
        return window.originalAi.generate({requestId, request: {...request, providerId: 'fixture-image', modelId: 'fixture-v1'}});
      };
    })()`);
    try {
      await go('home-menu');
      await clickByText(sessionId, 'AI 设置');
      await waitFor(sessionId, "!!document.querySelector('#ai-model-name')", 4000, 'model form');
      await clickByText(sessionId, '获取模型');
      await waitFor(sessionId, "document.querySelector('[aria-label=服务模型列表]')?.options[1].value === 'gpt-image-1'", 3000, 'image choices');
      await setValue(sessionId, '#ai-model-name', 'gpt-yyq');
      await clickByText(sessionId, '保存配置');
      await waitFor(sessionId, "!document.querySelector('#ai-model-name')", 3000, 'image config saved');
      await setValue(sessionId, '[data-testid=home-prompt]', '一朵玫瑰');
      await go('home-start-ai');
      await waitFor(sessionId, "document.querySelector('.creation-error')?.innerText === '生成失败：服务不接受该图像模型。'", 5000, 'readable model error');
      await waitFor(sessionId, "document.querySelector('[data-testid=ai-primary-action]')?.innerText === '更换模型'", 3000, 'model correction action');
      await go('ai-primary-action');
      await waitFor(sessionId, "document.querySelector('#ai-model-name')?.value === 'gpt-yyq' && !document.querySelector('[aria-label=生成方式]')", 4000, 'single settings');
      await setValue(sessionId, '#ai-model-name', 'gpt-image-1');
      await shot(sessionId, '23-image-settings');
      await clickByText(sessionId, '保存配置');
      await waitFor(sessionId, "!document.querySelector('[role=dialog]') && document.querySelector('[data-testid=ai-composer-input]')?.value === '一朵玫瑰' && document.querySelector('[data-testid=ai-primary-action]')?.innerText === '生成图片'", 4000, 'corrected request');
      await go('ai-primary-action');
      await waitFor(sessionId, "document.querySelector('[data-testid=ai-join]')?.disabled === false && !document.querySelector('.creation-edit-tabs')", 12000, 'image preview');
      await go('ai-join');
      await waitFor(sessionId, "document.querySelector('[data-testid=workflow-quality]')?.disabled === false", 12000, 'image on canvas');
    } finally { await evalInPage(sessionId, 'Object.assign(window.aemb.ai, window.originalAi); delete window.originalAi; true'); }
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
  if (built) server.httpServer.close();
  else await server?.close();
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
