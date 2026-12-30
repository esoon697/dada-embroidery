// node scripts/run-electron.mjs scripts/production-electron-smoke.cjs <verified-kit-directory>
// Isolated test copies only. Never open a source fixture as a writable project.
const { app, dialog } = require('electron');
const { mkdtempSync, copyFileSync, readFileSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');
const { unzipSync, strFromU8 } = require('fflate');

const kit = resolve(process.argv[2]);
const profile = mkdtempSync(join(tmpdir(), 'aemb-production-'));
app.setPath('userData',profile);
delete process.env.AEMB_DEV_URL;
delete process.env.AEMB_SMOKE_DIR;
delete process.env.AEMB_MODE;
let input, output, suggested;
dialog.showOpenDialog = async () => ({ canceled:false, filePaths:[input] });
dialog.showSaveDialog = async options => {
  suggested = options.defaultPath;
  return { canceled:false, filePath:output };
};

app.once('browser-window-created', (_,win) => {
  win.show = () => {};
  const run = script => win.webContents.executeJavaScript(script);
  const wait = async condition => {
    for(let i=0;i<120;i++) {
      if(await run(condition)) return;
      await sleep(100);
    }
    throw Error('Timed out: '+condition+' '+ await run('document.body.innerText.slice(-400)'));
  };
  const button = async selector => {
    const control='document.querySelector('+JSON.stringify(selector)+')';
    await wait(control+'?.disabled === false');
    await run(control+'.click()');
  };
  const open = async path => {
    input = path;
    await wait("!!document.querySelector('[data-testid=home-start-blank]')");
    await run("[...document.querySelectorAll('button')].find(el=>el.innerText.trim()==='打开项目').click()");
    await wait("!!document.querySelector('[data-testid=project-menu-button]')");
  };
  const save = async path => {
    output=path;
    suggested=null;
    await button('button[aria-label="保存项目"]');
    for(let i=0;i<100 && !existsSync(path);i++) await sleep(100);
    assert.ok(existsSync(path),'file did not reach new destination');
    await wait("document.querySelector('.project-switch-copy')?.innerText.includes('已保存')");
    return unzipSync(readFileSync(path));
  };
  const close = async () => {
    await button('[data-testid=project-menu-button]');
    await wait("!!document.querySelector('.project-menu')");
    await run("[...document.querySelectorAll('.project-menu button')].find(el=>el.textContent.trim()==='关闭项目').click()");
    await wait("!!document.querySelector('[data-testid=home-start-blank]')");
  };
  win.webContents.once('did-finish-load',async () => {
    try {
      for(const version of [1,2]) {
        const name = 'v'+version+'.aemb';
        const temp=join(profile,name);
        copyFileSync(join(__dirname,'..','golden','compatibility',name),temp);
        const original=readFileSync(temp);
        await open(temp);
        await wait("document.querySelectorAll('.studio-object-row').length===2");
        await sleep(1200);
        const files=await save(join(profile,'migrated-'+name));
        assert.match(suggested,/-v3\.aemb$/);
        assert.equal(JSON.parse(strFromU8(files['manifest.json'])).schemaVersion,3);
        assert.deepEqual(readFileSync(temp),original);
        await close();
        console.log('[ok] Electron save as v3, original untouched',name);
      }
      const temp=join(profile,'test-coupon.aemb');
      copyFileSync(join(kit,'cotton_woven.aemb'),temp);
      await open(temp);
      const show = async () => {
        await button('[data-testid=open-export-modal]');
        await button('[data-testid=sew-open]');
        await wait("!!document.querySelector('[data-testid=sew-status]')");
      };
      await show();
      await wait("document.querySelector('[data-testid=sew-status]').innerText.includes('暂无试绣记录')");
      const values = {machine:'TEST ONLY',material:'模拟布',backing:'测试衬',thread:'模拟批号',
        speed:700,seconds:360,breaks:1,width:79.4,height:80.1,notes:'合成测试，非实测'};
      await run('for(const [key,value] of Object.entries('+JSON.stringify(values)+')){'+
        'const el=document.querySelector(".sew-dialog [name="+key+"]");el.value=String(value);el.dispatchEvent(new Event("input",{bubbles:true}));}true');
      await button('.sew-dialog [name=defect]');
      await button('.sew-dialog [value=rework]');
      await button('[data-testid=sew-submit]');
      await wait("document.querySelector('[data-testid=sew-status]').innerText.includes('TEST ONLY')");
      await button('[data-testid=sew-back]');
      await button('button[aria-label="关闭导出弹窗"]');
      await button('button[aria-label="保存项目"]');
      await wait("document.querySelector('.project-switch-copy')?.innerText.includes('已保存')");
      await close();
      await open(temp);
      await show();
      await wait("document.querySelector('[data-testid=sew-status]').innerText.includes('TEST ONLY') && document.querySelector('[data-testid=sew-status]').innerText.includes('需返工')");
      console.log('[ok] Synthetic sew-out record on a copy of the coupon persisted across Electron save/reopen');
      app.exit(0);
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  });
});
setTimeout(()=>{ console.error('Production smoke timed out'); app.exit(1); },75000);
require('../apps/desktop/dist-electron/main.js');
