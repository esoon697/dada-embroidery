// After production-kit.mjs and render-photo.ps1. Whitelist the five
// synthetic samples only, never the source projects or migration folders.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { zipSync, unzipSync, strToU8 } from 'fflate';

const [source,output] = process.argv.slice(2);
assert.ok(source && output, 'Specify the validation directory and a NEW handoff directory');
const read = file => readFileSync(join(source,file));
const hash = data => createHash('sha256').update(data).digest('hex');
const rows = JSON.parse(read('validation.json')).coupons;
const expected = JSON.parse(readFileSync('golden/compatibility/coupons.json','utf8'));
const names = {cotton_woven:'梭织棉布',knit:'针织汗布',denim:'牛仔布',fleece:'摇粒绒',leather:'皮革'};
assert.deepEqual(rows.map(row=>row.stem),Object.keys(names));
const files = {'measurements.csv':read('measurements.csv')};
const articles = [];
for(const row of rows) {
  const id = row.stem;
  const name = names[id];
  for(const ext of ['png','aemb','dst','txt']) files[id+'.'+ext]=read(id+'.'+ext);
  assert.equal(hash(files[id+'.dst']),expected[id].sha256);
  assert.equal(hash(files[id+'.aemb']),row.projectSha256);
  assert.equal(row.reference,expected[id].reference);
  assert.equal(row.physicalTest,'pending');
  assert.equal(row.warnings.length,0);
  assert.ok(files[id+'.txt'].toString('utf8').includes(row.reference));
  const links = [['aemb','可编辑项目'],['dst','试绣 DST'],['txt','换线单']].map(([ext,label])=>
    '<a download href="./'+id+'.'+ext+'">'+label+' ↓</a>').join(' ');
  articles.push('<article id="'+id+'"><img alt="'+name+'针段示意" src="./'+id+'.png"><div>'+
    '<small>'+row.reference+'　·　'+id+'</small><h2>'+name+'</h2>'+
    '<b>'+row.normal.toLocaleString('zh-CN')+' 针　·　软件估时 '+Math.ceil(row.estimatedSeconds)+' 秒</b>'+
    '<p>第一排行距 '+row.spacings.join(' / ')+' mm<br>填针补偿 '+row.compensation+' mm　·　针长 '+row.normalLength.min+' – '+row.normalLength.max+' mm</p>'+
    '<nav>'+links+'</nav></div></article>');
}
const template = readFileSync(new URL('./sew-out-guide.html',import.meta.url),'utf8');
files['index.html']=strToU8(template.replace('<!-- coupons -->',articles.join('\n')));
files['SHA256SUMS.txt']=strToU8(Object.entries(files).map(([name,data])=>hash(data)+'  '+name).join('\r\n')+'\r\n');
mkdirSync(output);
for(const [name,bytes] of Object.entries(files)) writeFileSync(join(output,name),bytes,{flag:'wx'});
const archive=zipSync(files,{level:6});
writeFileSync(output+'.zip',archive,{flag:'wx'});
const unpacked=unzipSync(readFileSync(output+'.zip'));
assert.deepEqual(Object.keys(unpacked),Object.keys(files));
for(const [name,data] of Object.entries(files)) assert.equal(hash(data),hash(unpacked[name]));
console.log('Verified',Object.keys(files).length,'members, SHA256',hash(archive));
