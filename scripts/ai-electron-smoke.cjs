// After building, run node scripts/run-electron.mjs scripts/ai-electron-smoke.cjs.
// Use a fresh profile and loopback-only fake Images service. Never use a user's key.
const { app, nativeImage } = require('electron');
const { createServer } = require('node:http');
const { mkdtempSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');

const profile = mkdtempSync(join(tmpdir(), 'aemb-ai-smoke-'));
app.setPath('userData', profile);
for (const name of Object.keys(process.env)) {
  if (/^AEMB_(AI_|DEV_URL|SMOKE_|MODE)/.test(name)) delete process.env[name];
}
const key = 'local-only-test-key';
const requests = [];
let failNextImage = false;
let releaseFailure;
const service = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  requests.push({ path: req.url, body, auth: req.headers.authorization === 'Bearer ' + key, type: req.headers['content-type'] });
  res.setHeader('content-type', 'application/json');
  if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'gpt-image-1' }] }));
  if (req.url === '/v1/chat/completions') return res.end(JSON.stringify({choices:[{message:{
    content:JSON.stringify({scope:'selected',patch:{angleDeg:25,flowBendDeg:20,technique:'tatami'}}),
  }}]}));
  if (failNextImage) {
    failNextImage = false;
    // Hold one response until its sibling succeeds. No timing assumptions about the renderer.
    releaseFailure = () => {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: { message: '模拟服务暂不可用' } }));
    };
    return;
  }
  const color = req.url.endsWith('edits') ? (body.includes('拼色') ? 0xff338855 : 0xff2255bb) : 0xffbb2244;
  const pixels = Buffer.alloc(256 * 256 * 4, 255);
  for (let y = 55; y < 201; y++) {
    for (let x = 55; x < 201; x++) {
      pixels.writeUInt32LE(color, (y * 256 + x) * 4);
    }
  }
  const png = nativeImage.createFromBitmap(pixels, { width: 256, height: 256 }).toPNG();
  res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
});

app.once('browser-window-created', (_, win) => {
  win.show = () => {};
  win.webContents.setBackgroundThrottling(false);
  const evaluate = expression => win.webContents.executeJavaScript(expression);
  const waitFor = async expression => {
    for (let i = 0; i < 140; i++) {
      if (await evaluate(expression)) return;
      await sleep(100);
    }
    throw Error('Timed out waiting for ' + expression);
  };
  const button = label => evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.innerText.trim() === ${JSON.stringify(label)} && !b.disabled).click()`);
  const click = async selector => {
    const target = `document.querySelector(${JSON.stringify(selector)})`;
    await waitFor(`${target} && !${target}.disabled`);
    await evaluate(`${target}.click()`);
  };
  const draft = () => evaluate(`({
    prompt: document.querySelector('[data-testid=ai-composer-input]').value,
    picture: document.querySelector('[data-testid=ai-picture] strong')?.title,
    preview: document.querySelector('[data-testid=ai-original]')?.alt,
    count: document.querySelector('.creation-advanced select').value,
  })`);
  const fill = (selector, value) => evaluate(`(() => {
    const field = document.querySelector('${selector}');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  })()`);
  win.webContents.once('did-finish-load', async () => {
    try {
      const endpoint = 'http://127.0.0.1:' + service.address().port + '/v1';
      await waitFor("!!document.querySelector('[data-testid=home-start-ai]')");
      const attachLocalImage = () => evaluate(`(async () => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 256;
        const paint = canvas.getContext('2d');
        paint.fillStyle = '#fff';
        paint.fillRect(0,0,256,256);
        paint.fillStyle = '#527762';
        paint.fillRect(40,40,160,160);
        const blob = await new Promise(resolve => canvas.toBlob(resolve));
        const files = new DataTransfer();
        files.items.add(new File([blob], 'local.png', {type:'image/png'}));
        const field = document.querySelector('.home-composer input[type=file]');
        field.files = files.files;
        field.dispatchEvent(new Event('change', {bubbles:true}));
      })()`);
      await attachLocalImage();
      await waitFor("document.querySelector('[data-testid=home-start-ai]').innerText.includes('查看图片')");
      await button('查看图片');
      await waitFor("document.querySelector('[data-testid=ai-join]')?.disabled === false");
      assert.ok(await evaluate("document.querySelector('[data-testid=ai-preview-state]')?.innerText.trim()"));
      await evaluate("window.confirm = () => true; document.querySelector('[data-testid=go-home]').click()");
      await waitFor("!!document.querySelector('[data-testid=home-start-ai]')");
      await attachLocalImage();
      await fill('[data-testid=home-prompt]', '只做本地预览');
      await waitFor("document.querySelector('[data-testid=home-start-ai]').innerText.includes('设置 AI')");
      await click('[data-testid=home-local-preview]');
      await waitFor("document.querySelector('[data-testid=ai-join]')?.disabled === false");
      assert.equal((await draft()).prompt, '只做本地预览');
      assert.equal(requests.length, 0);
      await button('本地去背景');
      await waitFor("!!document.querySelector('.creation-local')");
      await button('应用为新版本');
      await waitFor("document.querySelector('[data-testid=ai-picture]')?.innerText.includes('第 1 版') && document.querySelector('[data-testid=ai-join]')?.disabled === false");
      await button('加入画布');
      await waitFor("document.querySelector('[data-testid=workflow-quality]')?.disabled === false");
      assert.equal(requests.length, 0);
      console.log('[ok] No configuration required for file preview, background removal and adoption');
      await evaluate("window.confirm = () => true; document.querySelector('[data-testid=go-home]').click()");
      await waitFor("!!document.querySelector('[data-testid=home-start-ai]')");
      await fill('[data-testid=home-prompt]', '红色方块');
      await waitFor("document.querySelector('[data-testid=home-start-ai]').innerText.includes('设置 AI')");
      await button('设置 AI');
      await waitFor("!!document.querySelector('#ai-model-name')");
      await fill('.model-setup-form input', endpoint);
      await fill('.model-setup-form input[type=password]', key);
      assert.equal(await evaluate("document.querySelector('.model-setup-form input').value"), endpoint);
      await button('获取模型');
      await waitFor("document.querySelector('.ai-checks')?.innerText.includes('已读取模型')");
      await button('保存配置');
      await waitFor("!document.querySelector('[role=dialog]')");
      const status = await evaluate('window.aemb.ai.config()');
      assert.equal(status.providers.length, 1);
      assert.equal(status.providers[0].endpoint, endpoint);
      assert.equal(status.providers[0].modelId, 'gpt-image-1');
      assert.ok(!JSON.stringify(status).includes(key));
      assert.ok(!readFileSync(join(profile, 'ai-credentials.bin')).includes(key));
      assert.deepEqual(requests.map(r => r.path), ['/v1/models']);
      await button('生成图片');
      await waitFor("document.querySelector('[data-testid=ai-original]')?.naturalWidth > 0 && document.querySelector('[data-testid=ai-join]')?.disabled === false");
      await button('AI 设置');
      await waitFor("document.querySelector('.ai-checks')?.innerText.includes('生图已验证') && document.querySelector('.ai-checks').innerText.includes('修图待验证')");
      await button('保存配置');
      await waitFor("!document.querySelector('[role=dialog]')");
      await fill('[data-testid=ai-composer-input]', '换成蓝色');
      await button('修改图片');
      await waitFor("document.querySelector('[data-testid=ai-original]')?.alt === '第 2 版' && document.querySelector('[data-testid=ai-join]')?.disabled === false");
      await button('AI 设置');
      await waitFor("document.querySelector('.ai-checks')?.innerText.includes('修图已验证')");
      assert.deepEqual(requests.map(r => r.path), ['/v1/models', '/v1/images/generations', '/v1/images/edits']);
      assert.ok(requests.every(r => r.auth));
      const prompt = JSON.parse(requests[1].body).prompt;
      assert.ok(prompt.startsWith('红色方块') && prompt.includes('主体完整'));
      assert.doesNotMatch(prompt, /平涂|3 至 6|大块纯色|避免渐变|去掉高光/);
      assert.ok(requests[2].body.includes('name="image"') && requests[2].body.includes('换成蓝色'));
      assert.ok(requests[2].body.includes('明暗层次') && requests[2].body.includes('自然纹理'));
      assert.doesNotMatch(requests[2].body.toString(), /红色方块|平涂|3 至 6|大块纯色|避免渐变|去掉高光/);
      console.log('[ok] Electron settings, encrypted key reuse, generation, editing and stitch previews');
      await click('[data-testid=model-setup-dialog] [aria-label=关闭]');
      await waitFor("!document.querySelector('[role=dialog]')");

      const input = '[data-testid=ai-composer-input]';
      const firstVersion = '[data-testid=ai-version-thumb][aria-label^="第 1 版"]';
      await click(firstVersion);
      await click('.creation-advanced summary');
      await fill('.creation-advanced select', '2');
      await fill(input, '试两种拼色');
      const before = { prompt: '试两种拼色', picture: '第 2 版', preview: '第 1 版', count: '2' };
      assert.deepEqual(await draft(), before);
      const base = await evaluate("document.querySelector('[data-testid=ai-picture] img').src.split(',')[1]");
      await click('[data-testid=ai-new-session]');
      await waitFor("document.querySelectorAll('.creation-session').length === 2");
      assert.equal((await draft()).prompt, '');
      assert.ok(!(await draft()).picture && !(await draft()).preview);
      await fill(input, '另一份未提交的草稿');
      const switchConversation = () => click('.creation-session:not(.is-active)');
      await switchConversation();
      assert.deepEqual(await draft(), before);
      await switchConversation();
      assert.equal((await draft()).prompt, '另一份未提交的草稿');
      await switchConversation();
      assert.deepEqual(await draft(), before);
      assert.equal(requests.length, 3);
      console.log('[ok] Switching conversations restores text, count, preview and distinct input image');

      failNextImage = true;
      await click('[data-testid=ai-primary-action]');
      await waitFor("document.querySelector('[data-testid=ai-batch-progress]')?.innerText.trim() && document.querySelectorAll('[data-testid=ai-version-thumb] img').length === 3");
      assert.equal(requests.length, 5);
      releaseFailure();
      await waitFor("!document.querySelector('[data-testid=ai-batch-progress]') && document.querySelector('[data-testid=ai-version-error]')?.innerText.trim()");
      assert.equal(await evaluate("document.querySelectorAll('[data-testid=ai-retry-version]').length"), 1);
      assert.match((await draft()).picture, /^第 [34] 版$/);
      await click(firstVersion);
      await fill(input, '下一轮才提交的内容');
      const next = await draft();
      assert.equal(next.preview, '第 1 版');
      await click('[data-testid=ai-retry-version]');
      await waitFor("document.querySelectorAll('[data-testid=ai-version-thumb] img').length === 4 && !document.querySelector('[data-testid=ai-batch-progress]')");
      assert.deepEqual(await draft(), next);
      assert.equal(requests.length, 6);
      const edit = async request => {
        assert.ok(request.auth);
        assert.equal(request.path, '/v1/images/edits');
        const form = await new Response(request.body, { headers: { 'content-type': request.type } }).formData();
        return { prompt: form.get('prompt'), model: form.get('model'), size: form.get('size'), n: form.get('n'),
          image: Buffer.from(await form.get('image').arrayBuffer()) };
      };
      const failed = await edit(requests[3]);
      assert.ok(failed.prompt.startsWith('试两种拼色') && failed.n === '1');
      assert.ok(failed.image.equals(Buffer.from(base, 'base64')), 'Batch used the preview instead of the attached image');
      assert.deepEqual(await edit(requests[5]), failed);
      console.log('[ok] Partial failure retries one original edit and preserves the next draft and preview');

      // Exercise the local path with a working provider, so any accidental submission is observable.
      await click('[data-testid=go-home]');
      await waitFor("!!document.querySelector('[data-testid=home-start-ai]')");
      await attachLocalImage();
      await fill('[data-testid=home-prompt]', '暂时只在本机预览');
      await waitFor("document.querySelector('[data-testid=home-start-ai]').innerText.includes('修改图片')");
      await click('[data-testid=home-local-preview]');
      await waitFor("document.querySelector('[data-testid=ai-join]')?.disabled === false");
      assert.equal((await draft()).prompt, '暂时只在本机预览');
      assert.equal((await draft()).picture, 'local.png');
      assert.equal(await evaluate("document.querySelectorAll('[data-testid=ai-turn]').length"), 0);
      await button('本地去背景');
      await waitFor("!!document.querySelector('.creation-local')");
      await button('应用为新版本');
      await waitFor("document.querySelector('[data-testid=ai-picture]')?.innerText.includes('第 1 版') && document.querySelector('[data-testid=ai-join]')?.disabled === false");
      assert.equal((await draft()).prompt, '暂时只在本机预览');
      assert.equal(requests.length, 6);
      console.log('[ok] Local preview and background removal retain text without calling the configured provider');
      await click('[data-testid=open-craft]');
      await waitFor("!!document.querySelector('[data-testid=craft-coverage]')");
      await button('区域编辑');
      await waitFor("!!document.querySelector('[data-testid=craft-map] path[data-kind=face]')");
      await evaluate("document.querySelector('[data-testid=craft-map] path[data-kind=face]').dispatchEvent(new MouseEvent('click',{bubbles:true}));true");
      await click('.craft-section input[type=checkbox]');
      await fill('[aria-label=文本模型名]','example-text');
      await fill('[data-testid=craft-command]','让这里的针向稍微弯一点');
      await click('[data-testid=craft-parse]');
      await waitFor("document.querySelector('.craft-proposal')?.innerText.includes('弯曲 20')");
      assert.equal(requests.length,7);
      const chat=requests.at(-1);
      assert.equal(chat.path,'/v1/chat/completions');
      assert.ok(chat.auth);
      assert.doesNotMatch(chat.body.toString(), /local.png|base64|data:image|local-only-test-key/);
      assert.equal(JSON.parse(chat.body).model,'example-text');
      assert.ok(await evaluate("document.querySelector('[data-testid=craft-undo]').disabled"));
      await click('[data-testid=craft-apply]');
      await waitFor("!!document.querySelector('[data-testid=craft-coverage]') && !document.querySelector('[data-testid=craft-undo]').disabled");
      await click('[data-testid=craft-join]');
      await waitFor("document.querySelector('[data-testid=workflow-quality]')?.disabled===false");
      assert.equal(requests.length,7);
      console.log('[ok] Text-only instruction through desktop IPC, validated proposal, fabric preview and adoption');
      app.exit(0);
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  });
});
setTimeout(() => { console.error('Electron AI test timed out'); app.exit(1); }, 75000);
service.listen(0, '127.0.0.1', () => require('../apps/desktop/dist-electron/main.js'));
