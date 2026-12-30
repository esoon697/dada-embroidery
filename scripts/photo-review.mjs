// Local companion to bench-photo.mjs and render-photo.ps1. Do not distribute
// this report with the generic sew-out kit. Its links point at private projects.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const [folder,...ids] = process.argv.slice(2);
assert.ok(folder && ids.length, 'Use photo-review.mjs <results folder> <variant> [variant ...]');
const escape = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const labels = new Map([['tone','连续色调'],['portrait','结构分区'],['legacy','旧版描摹'],['flat','平面图稿']]);
const number = n => n.toLocaleString('zh-CN');

function review(id) {
  assert.match(id,/^[a-z0-9_-]+$/i);
  const bytes = ext => readFileSync(join(folder,id+'.'+ext));
  const {record:r,stitches,blocks}=JSON.parse(bytes('json'));
  assert.equal(r.label,id);
  const png = bytes('png');
  assert.equal(png.readUInt32BE(16),720);
  assert.equal(png.readUInt32BE(20),720);
  assert.ok(bytes('aemb').length);
  const ref = /绣版号 ([A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4})/.exec(bytes('txt').toString('utf8'))?.[1];
  assert.ok(ref);
  if (r.passed) assert.equal(createHash('sha256').update(bytes('dst')).digest('hex'),r.dstSha256);
  const colors = new Set(blocks.map(b=>b.threadColorId)).size;
  const marks=[];
  let normal=0;
  for (const [i,pt] of stitches.entries()) {
    if (pt.kind!=='normal') continue;
    normal++;
    if (stitches[i-1]?.kind==='normal' || stitches[i+1]?.kind==='normal') continue;
    assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y));
    marks.push(`<circle cx="${pt.x}" cy="${pt.y}" r="0.76"><title>普通针 ${normal} · ${pt.x}, ${pt.y} mm</title></circle>`);
  }
  assert.equal(normal,r.normal);
  assert.equal(marks.length,r.singleLandingRuns);
  const title = `${labels.get(r.mode) ?? escape(r.mode)} · ${colors} 色`;
  return `<article>
  <div class="top"><small>${ref}　/　${id}</small><h2>${title}</h2></div>
  <figure><img alt="${title}针段图" src="${id}.png">
  <svg aria-label="单针段定位" viewBox="0 0 120 120">${marks.join('')}</svg></figure>
  <div class="content">
  <div class="stats"><b>${number(normal)} 针</b><span>约 ${Math.floor(r.seconds/60)} 分 ${r.seconds%60} 秒</span></div>
  <p>${number(r.trims)} 次剪线　·　${r.changes} 次换色　·　${r.tiny} 个短针</p>
  <strong>${number(marks.length)} 个单针段</strong>
  <p>${r.passed?'软件检查无阻断':'软件检查未通过'}${r.warnings.map(w=>'<br>'+escape(w)).join('')}</p>
  <nav><a href="${id}.png">放大看针迹</a><a href="${id}.txt">换线单</a><a href="${id}.aemb" download>项目 ↓</a></nav>
  </div></article>`;
}

const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; base-uri 'none'">
<title>照片制版 · 试绣前核对</title>
<style>
*{box-sizing:border-box}body{margin:auto;max-width:1550px;padding:3vw;background:#f7f5ef;color:#302d28;font:15px/1.6 "Microsoft YaHei UI",sans-serif}
header,nav,.stats{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px}header{padding-bottom:10px;border-bottom:1px solid #d6cec4}
h1,h2,p,figure{margin:0}h1{font-size:clamp(22px,2.1vw,30px)}h2{font-size:20px}small,header span{color:#71695d}
label,strong{color:#a03922}input{width:18px;height:18px;vertical-align:middle;accent-color:#933f29}label{cursor:pointer;font-weight:bold}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:18px;margin:18px 0}
article{background:white;border:1px solid #e6ddd0;border-radius:12px;overflow:hidden;display:flex;flex-direction:column}
figure{position:relative}img,svg{display:block;width:100%}svg{display:none;position:absolute;inset:0;fill:#fff6;stroke:#e10b44;stroke-width:.35}
input:checked~main svg{display:block}.top,.content{padding:14px 18px}.content{display:flex;flex-direction:column;flex:1}
p{margin:8px 0;color:#61584c}body>p{margin:14px 0}b{font-size:20px}nav{margin-top:auto;padding-top:12px;border-top:1px solid #eee}
a{color:#236456;text-decoration:underline;text-underline-offset:4px}footer{font-size:13px;color:#625b50}
@media print{body{padding:0;font-size:12px}main{grid-template-columns:repeat(3,1fr);gap:8px}.top,.content{padding:8px}nav{display:none}article{break-inside:avoid}}
</style>
<body><header><h1>试绣前的针迹核对</h1><span>DaDaStitch　 /　 本机样片　 /　 待实物试绣</span></header>
<p>画布 120 × 120 mm。图像按普通针段绘制，时间为软件估算。请核对轮廓、方向纹和浅色区的露底情况。</p>
<input id="show" type="checkbox"> <label for="show">标出单针段</label>　每处红圈标出一个独立的普通落针。移到红圈上查看针号和坐标。
<main>${ids.map(review).join('')}</main>
<footer>单针段两侧没有连续的普通针。请在目标设备上核对线头固定和剪线效果。红圈只提示检查位置，不能据此判定脱线。工程含原始图片，请妥善保管。</footer>
</body></html>`;
writeFileSync(join(folder,'review.html'),html,{flag:'wx'});
