/**
 * Headless Chrome UI smoke test for the browser-preview host.
 *
 * Drives Chrome through `--remote-debugging-pipe` (no extra npm dependencies),
 * exercises the real bundled engines through the UI, and stores screenshots in
 * `.smoke/` for manual review.
 *
 * Usage: node scripts/ui-smoke.mjs [url]
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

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
  const result = await send(
    'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise: true },
    sessionId,
  );
  if (result.exceptionDetails) {
    throw new Error(`page eval failed: ${result.exceptionDetails.text ?? 'unknown'}`);
  }
  return result.result?.value;
}

async function shot(sessionId, name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, sessionId);
  const file = join(OUT_DIR, `${name}.png`);
  writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`[shot] ${name}.png`);
}

async function clickByText(sessionId, text) {
  return evalInPage(
    sessionId,
    `(() => { const b = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(text)} || el.textContent.includes(${JSON.stringify(text)})); if (!b) return false; b.click(); return true; })()`,
  );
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

  // Wait for app boot.
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const text = await evalInPage(sessionId, 'document.body ? document.body.innerText : ""');
    if (typeof text === 'string' && text.includes('AI Embroidery')) break;
    await sleep(300);
  }

  let bodyText = await evalInPage(sessionId, 'document.body.innerText');
  console.log('[boot] body includes AI Embroidery:', bodyText.includes('AI Embroidery'));
  console.log('[boot] title:', await evalInPage(sessionId, 'document.title'));
  await shot(sessionId, '01-home');

  const report = { steps: [] };

  async function step(name, fn) {
    try {
      const detail = await fn();
      report.steps.push({ name, ok: true, detail });
      console.log(`[ok] ${name}${detail ? ` — ${String(detail).slice(0, 140)}` : ''}`);
    } catch (error) {
      report.steps.push({ name, ok: false, error: String(error?.message ?? error) });
      console.log(`[fail] ${name} — ${error?.message ?? error}`);
    }
  }

  await step('sidebar navigation', async () => {
    const labels = ['设计', '制版', '编辑', '模拟', '导出'];
    const found = [];
    for (const label of labels) {
      const clicked = await evalInPage(
        sessionId,
        `(() => { const b = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true; })()`,
      );
      found.push(`${label}:${clicked ? 'y' : 'n'}`);
      await sleep(350);
    }
    return found.join(' ');
  });

  await evalInPage(sessionId, `(() => { const b = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === '工作台'); if (b) b.click(); return !!b; })()`);
  await sleep(400);

  await step('home: 新建示例项目', async () => {
    const clicked = await clickByText(sessionId, '新建示例项目');
    if (!clicked) throw new Error('button 新建示例项目 not found');
    await sleep(900);
    const text = await evalInPage(sessionId, `document.body.innerText`);
    if (!text.includes('一键制版')) throw new Error('未进入设计视图');
    await shot(sessionId, '02-design-starter');
    return 'design view with starter';
  });

  await step('design: 一键制版', async () => {
    const clicked = await clickByText(sessionId, '一键制版');
    if (!clicked) throw new Error('button 一键制版 not found');
    let status = '';
    let navigated = false;
    for (let i = 0; i < 60; i += 1) {
      await sleep(300);
      const text = await evalInPage(sessionId, `document.body.innerText`);
      navigated = text.includes('制版任务');
      const busy = text.includes('制版中');
      const match = text.match(/([\d,]+)\s*针/);
      status = match ? match[1] : '';
      if (!busy && navigated && status && i > 2) break;
    }
    if (!navigated) throw new Error('制版完成后未进入制版视图');
    if (!status || status === '0') throw new Error('制版后未显示针数');
    await shot(sessionId, '03-digitize-after-run');
    return `stitches=${status}`;
  });

  await step('open 制版 view', async () => {
    const clicked = await evalInPage(
      sessionId,
      `(() => { const b = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === '制版'); if (!b) return false; b.click(); return true; })()`,
    );
    if (!clicked) throw new Error('nav 制版 not found');
    await sleep(600);
    await shot(sessionId, '04-digitize');
    const text = await evalInPage(sessionId, `document.body.innerText`);
    return text.slice(0, 120).replace(/\s+/g, ' ');
  });

  await step('open 模拟 view and play', async () => {
    const clicked = await evalInPage(
      sessionId,
      `(() => { const b = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === '模拟'); if (!b) return false; b.click(); return true; })()`,
    );
    if (!clicked) throw new Error('nav 模拟 not found');
    await sleep(500);
    await shot(sessionId, '04-simulate-idle');
    const play = await evalInPage(
      sessionId,
      `(() => { const b = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === '播放' || el.textContent.includes('播放')); if (!b) return false; b.click(); return true; })()`,
    );
    await sleep(900);
    const frameText = await evalInPage(sessionId, `document.querySelector('.stitch-stage, .simulate-stage, main')?.innerText?.slice(0, 160) ?? ''`);
    await shot(sessionId, '05-simulate-playing');
    const pause = await evalInPage(
      sessionId,
      `(() => { const b = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === '暂停'); if (!b) return false; b.click(); return true; })()`,
    );
    return `play:${play} pause:${pause} text:${String(frameText).slice(0, 80).replace(/\s+/g, ' ')}`;
  });

  await step('open 编辑 view', async () => {
    const clicked = await evalInPage(
      sessionId,
      `(() => { const b = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === '编辑'); if (!b) return false; b.click(); return true; })()`,
    );
    if (!clicked) throw new Error('nav 编辑 not found');
    await sleep(600);
    await shot(sessionId, '06-editor');
    return 'editor';
  });

  await step('open 导出 view and export DST', async () => {
    const clicked = await evalInPage(
      sessionId,
      `(() => { const b = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === '导出'); if (!b) return false; b.click(); return true; })()`,
    );
    if (!clicked) throw new Error('nav 导出 not found');
    await sleep(600);
    await shot(sessionId, '07-export-idle');
    const exported = await evalInPage(
      sessionId,
      `(() => { const b = [...document.querySelectorAll('button')].find(el => el.textContent.includes('导出 .DST 文件') || el.textContent.includes('导出 .DST')); if (!b) return false; b.click(); return true; })()`,
    );
    await sleep(1500);
    const text = await evalInPage(sessionId, `document.body.innerText`);
    await shot(sessionId, '09-export-result');
    if (!exported) throw new Error('未找到导出按钮');
    const verified = text.includes('已回读一致') || text.includes('已验证');
    return `clicked:${exported} verified:${verified} hasVerify:${text.includes('回读')}`;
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
