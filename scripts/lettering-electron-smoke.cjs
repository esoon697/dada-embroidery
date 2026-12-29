// After npm run build, run node scripts/run-electron.mjs scripts/lettering-electron-smoke.cjs
// Only the OS file chooser is stubbed. Exercise the installed fonts, React, IPC,
// Rust sidecar and files on disk in a fresh profile.
const assert = require('node:assert/strict');
const { app, dialog } = require('electron');
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { unzipSync, strFromU8 } = require('fflate');

const profile = mkdtempSync(join(tmpdir(), 'aemb-lettering-'));
const base = join(__dirname, '..', '.smoke', 'electron');
mkdirSync(base, { recursive: true });
const output = mkdtempSync(join(base, 'lettering-'));
const savedProject = join(output, '绣字.aemb');
const savedDst = join(output, '小明.dst');
const archive = join(output, '批量姓名贴.zip');
const proof = join(output, '客户签样单.pdf');
const order = join(output, '生产工单.pdf');
const cancelled = new Set();
app.setPath('userData', profile);
delete process.env.AEMB_DEV_URL;
delete process.env.AEMB_SMOKE_DIR;
delete process.env.AEMB_MODE;
dialog.showSaveDialog = async (...args) => {
  const options = args.at(-1);
  const extension = options.filters[0].extensions[0];
  if (extension === 'pdf' && options.defaultPath.endsWith('-生产工单.pdf')) {
    return { canceled: false, filePath: order };
  }
  if (extension === 'pdf' || extension === 'zip') {
    if (extension === 'pdf') assert.equal(options.defaultPath, '客户签样单.pdf');
    if (!cancelled.has(extension)) {
      cancelled.add(extension);
      return { canceled: true };
    }
    return { canceled: false, filePath: extension === 'pdf' ? proof : archive };
  }
  assert.ok(['aemb', 'dst'].includes(extension));
  return { canceled: false, filePath: extension === 'dst' ? savedDst : savedProject };
};

app.once('browser-window-created', (_, win) => {
  win.show = () => {};
  const page = win.webContents;
  const evaluate = expression => page.executeJavaScript(expression);
  const waitFor = async expression => {
    const deadline = Date.now() + 15000;
    do {
      if (await evaluate(expression)) return;
      await sleep(100);
    } while (Date.now() < deadline);
    throw Error('Timed out waiting for ' + expression + '\n' + await evaluate('document.body.innerText.slice(-800)'));
  };
  const click = async id => {
    const button = `document.querySelector('[data-testid="${id}"]')`;
    await waitFor(button + '?.disabled === false');
    await evaluate(button + '.click()');
  };
  const fieldValue = (id, value) => evaluate(`(() => {
    const el = document.querySelector('[data-testid="${id}"]');
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const input = (field, value) => fieldValue('lettering-' + field, value);
  const preview = async text => {
    await waitFor(`document.querySelector('[data-testid=lettering-preview]')?.getAttribute('aria-label') === '绣字轮廓 ${text}'
      && document.querySelector('[data-testid=lettering-apply]')?.disabled === false`);
    return evaluate(`Array.from(document.querySelectorAll('[data-testid=lettering-preview] path'),
      path => path.getAttribute('d').split('M').length - 1)`);
  };
  const applyAndSave = async (core, text, counts) => {
    await click('lettering-apply');
    await waitFor(`!document.querySelector('[data-testid=lettering-dialog]')
      && document.querySelector('.project-switch-copy small')?.innerText === '未保存'
      && document.querySelector('[data-testid=workflow-quality]')?.disabled === false`);
    await evaluate(`document.querySelector('button[aria-label="保存项目"]').click()`);
    await waitFor(`document.querySelector('.project-switch-copy small')?.innerText === '已保存'`);
    const { project } = core.decodeProject(readFileSync(savedProject));
    const [line] = project.design.objects;
    assert.equal(project.design.objects.length, 1);
    assert.equal(project.embroidery.objects.length, 1);
    assert.equal(project.embroidery.objects[0].designObjectId, line.id);
    assert.ok(core.validLettering(line));
    assert.equal(line.lettering.text, text);
    assert.equal(line.lettering.heightMm, 16);
    assert.equal(line.lettering.spacingMm, 1.5);
    assert.deepEqual(line.lettering.ringCounts, counts);
    assert.equal(project.runtime.plan.engine.id, core.AEMB_ENGINE_ID);
    assert.ok(core.fresh(project.runtime.plan, project), 'Saved an outdated plan');
    const normal = project.stitches.filter(stitch => stitch.kind === 'normal');
    assert.ok(normal.length > 0);
    for (const [i, part] of core.pathParts(line).entries()) {
      assert.ok(normal.some(stitch => core.pointInRings(stitch, part)), 'Missing stitches in part ' + i);
    }
    return project;
  };

  page.once('did-finish-load', async () => {
    try {
      const core = await import('../packages/core/dist/index.js');
      await click('home-start-blank');
      await click('tool-lettering');
      await waitFor(`document.querySelector('[data-testid=lettering-apply]')?.disabled === true`);
      await input('text', '\u0378');
      await waitFor(`document.querySelector('[data-testid=lettering-error]')?.innerText.includes('缺少')
        && document.querySelector('[data-testid=lettering-apply]').disabled`);
      await input('height', '16');
      await input('spacing', '1.5');
      await input('text', '田小A8');
      const counts = await preview('田小A8');
      assert.equal(counts[0], 5, '田 should contain four holes');
      assert.ok(counts.length >= 6, '小 should contain separate strokes');
      assert.deepEqual(counts.slice(-2), [2, 3], 'A and 8 should retain their holes');
      const original = await applyAndSave(core, '田小A8', counts);
      copyFileSync(savedProject, join(output, '田小A8.aemb'));
      const line = original.design.objects[0];

      await click('project-menu-button');
      await waitFor(`!!document.querySelector('.project-menu')`);
      await evaluate(`[...document.querySelectorAll('.project-menu button')].find(el => el.textContent.trim() === '关闭项目').click()`);
      await waitFor(`!!document.querySelector('.home-gallery .home-thumb-img')`);
      await evaluate(`document.querySelector('.home-gallery .home-thumb-img').closest('button').click()`);
      await waitFor(`document.querySelector('[data-testid=workflow-quality]')?.disabled === false`);
      await click('rail-objects');
      await waitFor(`document.querySelectorAll('#studio-drawer[aria-hidden=false] .studio-object-main').length === 1`);
      await evaluate(`document.querySelector('.studio-object-main').click()`);
      await waitFor(`!!document.querySelector('.studio-object-row.is-active .studio-object-main[aria-pressed=true]')`);
      await click('rail-objects');
      await click('lettering-edit');
      assert.deepEqual(await preview('田小A8'), counts);
      assert.equal(await evaluate(`document.querySelector('[data-testid=lettering-font]').value`), line.lettering.font);
      await input('text', '小明');
      const edited = await applyAndSave(core, '小明', await preview('小明'));
      assert.equal(edited.design.objects[0].id, line.id);
      assert.notEqual(edited.runtime.plan.inputDigest, original.runtime.plan.inputDigest);

      const before = readFileSync(savedProject);
      await click('lettering-batch');
      await fieldValue('batch-list', '小明\n田小A8\n小明');
      await click('batch-run');
      await waitFor("!!document.querySelector('[data-testid=batch-save], [data-testid=batch-error]')");
      const issue = await evaluate("document.querySelector('[data-testid=batch-error]')?.innerText");
      assert.ok(!issue, issue);
      await click('batch-save');
      await waitFor("document.querySelector('[data-testid=batch-notice]')?.innerText.includes('取消')");
      await click('batch-save');
      await waitFor("document.querySelector('[data-testid=batch-notice]')?.innerText.includes('已保存')");
      const files = unzipSync(readFileSync(archive));
      const names = ['001-小明.dst', '002-田小A8.dst', '003-小明.dst'];
      assert.deepEqual(Object.keys(files).sort(), [...names, '生产清单.txt']);
      const manifest = strFromU8(files['生产清单.txt']);
      const references = manifest.match(/[0-9A-F]{4}(-[0-9A-F]{4}){2}/g);
      assert.equal(references?.length, 3);
      assert.equal(references[0], references[2]);
      assert.notEqual(references[0], references[1]);
      assert.equal(await evaluate("document.querySelector('[data-testid=batch-reference]').textContent"), references[0]);
      for (const [i, file] of names.entries()) {
        const source = i === 1 ? original : edited;
        const dst = core.decodeDst(files[file]);
        assert.equal(dst.header.name, 'NAME-00' + (i + 1));
        assert.deepEqual(dst.warnings, []);
        assert.ok(manifest.includes(file));
        const report = core.verifyDstRoundTrip(files[file], source.stitches);
        assert.ok(report.ok, report.problems.join('\n'));
        const points = source.stitches.filter(s => s.kind === 'normal');
        assert.ok(dst.stitches.filter(s => s.kind === 'normal').every((s, j) =>
          Math.abs(s.x - points[j].x) <= 0.051 && Math.abs(s.y - points[j].y) <= 0.051));
      }
      await click('batch-close');
      await waitFor("document.querySelector('[data-testid=lettering-content]')?.innerText === '小明' && document.querySelector('.project-switch-copy small')?.innerText === '已保存'");
      assert.deepEqual(readFileSync(savedProject), before);
      console.log('[ok] native roster ZIP, retry, duplicate names, three coordinate checks and unchanged project');
      await click('open-export-modal');
      await click('preview-order');
      assert.equal(await evaluate("document.querySelector('[data-testid=order-reference] b').textContent"), references[0]);
      await evaluate("document.querySelector('[data-testid=check-reference]').click()");
      await fieldValue('reference-input', references[1]);
      await waitFor("document.querySelector('[data-testid=reference-result]')?.innerText.includes('不一致')");
      await fieldValue('reference-input', references[0]);
      await waitFor("document.querySelector('[data-testid=reference-result]')?.innerText.includes('绣版号一致')");
      await click('save-order');
      await waitFor("!!document.querySelector('[data-testid=order-saved]')");
      assert.equal(readFileSync(order).subarray(0,5).toString(), '%PDF-');
      await evaluate(`(() => {
        const el = document.querySelector('[data-testid=production-order] textarea');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el, 'Internal-73921');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await click('back-to-export');
      await click('preview-proof');
      assert.equal(await evaluate("document.querySelector('[data-testid=proof-reference] b').textContent"), references[0]);
      await fieldValue('proof-title', '姓名贴 · 小明');
      await fieldValue('proof-placement', '左胸');
      await fieldValue('proof-quantity', '12');
      await fieldValue('proof-notes', '请核对姓名及刺绣位置。');
      await click('save-proof');
      await waitFor("!!document.querySelector('[data-testid=proof-cancelled]')");
      await click('save-proof');
      await waitFor("!!document.querySelector('[data-testid=proof-saved]')");
      assert.equal(readFileSync(proof).subarray(0,5).toString(), '%PDF-');
      assert.equal(await evaluate("document.querySelector('[data-testid=proof-page]').innerText.includes('Internal-73921')"), false);
      await click('proof-back');
      await click('preview-order');
      assert.equal(await evaluate("document.querySelector('[data-testid=production-order] textarea').value"), 'Internal-73921');
      await click('back-to-export');
      console.log('[ok] native customer proof PDF, retry and isolation of production notes');
      await click('export-dst-button');
      await waitFor(`!!document.querySelector('.export-result-card.is-ok')`);
      const bytes = readFileSync(savedDst);
      const report = core.verifyDstRoundTrip(bytes, edited.stitches);
      assert.ok(report.ok, report.problems.join('\n'));
      const normal = stitches => stitches.filter(stitch => stitch.kind === 'normal');
      const actual = normal(core.decodeDst(bytes).stitches);
      const expected = normal(edited.stitches);
      assert.ok(actual.every(({ x, y }, i) => Math.abs(x - expected[i].x) <= 0.051 && Math.abs(y - expected[i].y) <= 0.051),
        'DST coordinates differ from the edited stitch plan');
      console.log('[ok] Electron lettering: 田小A8 → 小明,', line.lettering.font, counts, edited.runtime.plan.engine.id, actual.length, 'DST stitches');
      console.log('Lettering samples', output);
      app.exit(0);
    } catch (error) {
      console.error(error, profile);
      app.exit(1);
    }
  });
});
setTimeout(() => {
  console.error('Electron lettering smoke timed out', profile);
  app.exit(1);
}, 60000);
require('../apps/desktop/dist-electron/main.js');
