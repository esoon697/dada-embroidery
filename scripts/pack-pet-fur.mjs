// Bundle only the reviewed trials. Never copy transient runs, logs or
// third-party reference images from the surrounding sample folders.
import { readFileSync, writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { zipSync,unzipSync,strToU8 } from 'fflate';
import assert from 'node:assert/strict';
import { api } from './production-api.mjs';

assert.ok(process.argv[2],'node scripts/pack-pet-fur.mjs <trial directory>');
const dir=resolve(process.argv[2]);
const files={};
const include=name=>files[name]=readFileSync(join(dir,name));
const cases=JSON.parse(include('verification.json'));
const notes=[
  'DaDaStitch 宠物刺绣试样',
  '请先打开 pet-fur-review.html 查看照片、仿真、毛向、逐色针迹和落点热图。',
  'comparison.png 对比原照、旧版和新版。controls/overview.png 对比五种制版方式。',
  '标记版在各动物目录，无标记版在 controls 下对应的动物目录。',
  '每个版本包含可编辑工程 .aemb、机绣文件 .dst、换线单 .txt 和针迹仿真 .png。',
  'DST 不保存实际线色。请按同名换线单核对线材、颜色顺序和绣框。',
  '尚未实物试绣。两版均有频繁剪线和单针段，请先在目标面料试绣局部并检查线头固定。',
  '',
];
for (const name of ['comparison.png','verification.md','pet-fur-review.html','controls/overview.png',
  'controls/metrics.json','controls/comparison.md']) include(name);
assert.deepEqual(cases.map(p=>p.id),['pug','cat','poodle']);
for (const {id,label,after} of cases) {
  assert.ok(after.passed && !after.outside.length && !after.dstOutside.length);
  notes.push(id+'  '+label+'     标记版 '+after.normal+' 针，剪线 '+after.trims+' 次，换色 '+after.changes+' 次');
  include(id+'-details.png');
  include('controls/'+id+'/panels.png');
  for (const prefix of [id+'/guided','controls/'+id+'/coat']) {
    const {project,warnings}=api.decodeProject(include(prefix+'.aemb'));
    assert.deepEqual(warnings,[]);
    assert.ok(api.StitchPlanService.isFresh(project) && project.runtime.quality.passed);
    const dst=include(prefix+'.dst');
    assert.ok(api.verifyDstRoundTrip(dst,project.stitches).ok);
    assert.deepEqual(api.verifyDstPath(dst,project.stitches),[]);
    assert.ok(include(prefix+'.txt').toString('utf8').includes(api.buildThreadSheet(project).reference));
    include(prefix+'.png');
  }
}
files['README.txt']=strToU8('\ufeff'+notes.join('\r\n')+'\r\n');
const path=join(dir,'pet-fur-samples.zip');
const bytes=zipSync(files,{level:4});
const checked=unzipSync(bytes);
for (const [name,data] of Object.entries(files)) assert.ok(Buffer.from(checked[name]).equals(data),name);
writeFileSync(path,bytes,{flag:'wx'});
assert.ok(readFileSync(path).equals(bytes));
console.log(path,Object.keys(files).length,'files verified',bytes.length,'bytes');
