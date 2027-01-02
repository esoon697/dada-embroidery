// Windows, repo root: node scripts/verify-pet-fur.mjs <trial directory>
// Each {pug,cat,poodle}/guided.* comes from bench-photo.mjs and render-pet-fur.mjs.
// Compare the saved machine plans rather than rerunning either tracing algorithm.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { api } from './production-api.mjs';

const [folder] = process.argv.slice(2);
assert.ok(folder, 'Expected a separate trial directory');
const baseline = resolve('local-samples/fur-20270101'), out = resolve(folder);
assert.notEqual(out.toLowerCase(), baseline.toLowerCase());
const canvas = 120, samples = 10, grid = canvas*samples;
const round = (n, decimals = 2) => +n.toFixed(decimals);
const read = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const drawing = readFileSync(new URL('./compare-pet-fur.ps1',import.meta.url), 'utf8');
function draw(photo = '') {
  return execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',drawing], {
    windowsHide:true, maxBuffer:8_000_000,
    env:{...process.env, PET_BASE:baseline, PET_OUT:out, PET_PHOTO:photo},
  });
}

// Keep the *old* eye, nose and mouth circles, even when the new operators use
// slightly different centres, radii, tool names or no hint at all.
function reference(id, {record, options}) {
  const [w,h] = record.input, {width, height} = record.analysis;
  const {crop, marginMm, scalePercent} = options;
  const left = Math.round(crop.x*w), top = Math.round(crop.y*h);
  assert.equal(width, Math.round(crop.width*w));
  assert.equal(height, Math.round(crop.height*h));
  const mm = (canvas - marginMm*2)/Math.max(width,height)*scalePercent/100;
  const ox = (canvas-width*mm)/2, oy = (canvas-height*mm)/2;
  const marks = options.strokes.filter(s=>s.tool==='protect').map(s=>{
    assert.equal(s.points.length, 1);
    const [{x,y}] = s.points;
    return [ox+(x*w-left)*mm, oy+(y*h-top)*mm, s.radius*Math.min(w,h)*mm];
  });
  const guides=[];
  for (const stroke of options.strokes.filter(s=>s.tool==='guide')) {
    const points=stroke.points.map(({x,y})=>({x:ox+(x*w-left)*mm, y:oy+(y*h-top)*mm}));
    for (let i=1;i<points.length;i++) {
      const {x,y}=points[i-1], dx=points[i].x-x, dy=points[i].y-y, d=Math.hypot(dx,dy);
      if (d>0) guides.push({x,y,ux:dx/d,uy:dy/d,d});
    }
  }
  const source = join(baseline,id+'.png'), pixels = draw(source);
  assert.equal(pixels.readInt32LE(0), w);
  assert.equal(pixels.readInt32LE(4), h);
  assert.equal(pixels.length, 8+w*h*4);
  const solid = (x,y) => x>=0 && y>=0 && x<width && y<height &&
    pixels[8+((y+top)*w+x+left)*4+3]>8;
  const inside = new Uint8Array(width*height);
  for (let y=2;y<height-2;y++) for (let x=2;x<width-2;x++) {
    let ok=true;
    for (let v=y-2;ok && v<=y+2;v++) for (let u=x-2;u<=x+2;u++) if (!solid(u,v)) ok=false;
    inside[y*width+x] = +ok;
  }
  const interior = new Uint8Array(grid*grid);
  for (let y=0;y<grid;y++) for (let x=0;x<grid;x++) {
    const u=Math.floor(((x+0.5)/samples-ox)/mm), v=Math.floor(((y+0.5)/samples-oy)/mm);
    if (u>=0 && u<width && v>=0 && v<height) interior[y*grid+x] = inside[v*width+u];
  }
  return {source, guides, marks, interior, solid, mm, ox, oy, box:[left,top,width,height,ox,oy,width*mm,height*mm]};
}

// Use the nearest segment on the original guide, excluding its extension.
function nearest(guides,x,y) {
  let best=3, axis;
  for (const g of guides) {
    const u=x-g.x,v=y-g.y,t=u*g.ux+v*g.uy;
    const d=Math.abs(u*g.uy-v*g.ux);
    if (t>=0 && t<=g.d && d<best) { axis=g; best=d; }
  }
  return axis;
}

// Split at *all* grid crossings. The midpoint then identifies the entire
// interval's cell, including slivers a fixed-step line sampler could miss.
function split(x,y,dx,dy,pad,visit) {
  const cuts=[0,1];
  function boundaries(p,d) {
    for (let edge=Math.floor(Math.min(p,p+d))+1;edge<Math.max(p,p+d);edge++) cuts.push((edge-p)/d);
  }
  boundaries(x-pad,dx); boundaries(y-pad,dy);
  if (pad) { boundaries(x+pad,dx); boundaries(y+pad,dy); }
  cuts.sort((a,b)=>a-b);
  for (let j=1;j<cuts.length;j++) {
    const t=(cuts[j-1]+cuts[j])*0.5, dt=cuts[j]-cuts[j-1];
    if (dt>1e-10 && visit(x+t*dx,y+t*dy,dt)===false) return false;
  }
  return true;
}

function visible(a,b,{solid,ox,oy,mm},tol) {
  // A full rounding box is narrower than one source pixel. If it intersects
  // any opaque pixel at least one of its four corners lies in an opaque cell.
  const pad=(tol+1e-9)/mm;
  assert.ok(pad<0.5);
  return split((a.x-ox)/mm,(a.y-oy)/mm,(b.x-a.x)/mm,(b.y-a.y)/mm,pad,(x,y)=>{
    const l=Math.floor(x-pad), r=Math.floor(x+pad), t=Math.floor(y-pad), b=Math.floor(y+pad);
    return solid(l,t) || solid(r,t) || solid(l,b) || solid(r,b);
  });
}

// Measure coverage independently of the preview shading. A value of 2 marks
// a wide void, 1 a sliver within 0.15 mm of a thread's edge, 0 no gap.
function cover(mask,a,b,dx,dy,length) {
  const lo = p=>Math.max(0,Math.floor((p-0.34)*samples));
  const hi = p=>Math.min(grid-1,Math.floor((p+0.34)*samples));
  const x0=lo(Math.min(a.x,b.x)), x1=hi(Math.max(a.x,b.x));
  const y0=lo(Math.min(a.y,b.y)), y1=hi(Math.max(a.y,b.y));
  for (let y=y0;y<=y1;y++) for (let x=x0;x<=x1;x++) {
    const i=y*grid+x;
    if (!mask[i]) continue;
    const u=(x+0.5)/samples-a.x, v=(y+0.5)/samples-a.y;
    const t=Math.max(0,Math.min(1,(u*dx+v*dy)/(length*length)));
    const d2=(u-t*dx)**2 + (v-t*dy)**2;
    if (d2<=0.19**2) mask[i]=0;
    else if (d2<=0.34**2) mask[i]=1;
  }
}

// Inspect the saved archive independently. Disjoint objects can move when
// the planner batches colours, but overlapping ones must respect z-order.
function inspectArchive(prefix, {options,blocks,stitches}, ref) {
  const {project,warnings}=api.decodeProject(readFileSync(prefix+'.aemb'));
  assert.deepEqual(warnings,[],'project reopened with warnings');
  const {design}=project;
  const [record]=design.artworkCatalog.sources;
  assert.deepEqual(design.canvas,{widthMm:canvas,heightMm:canvas});
  assert.deepEqual(record.traceOptions,options);
  assert.ok(readFileSync(ref.source).toString('base64')===design.assets[record.sourceAssetId].dataBase64,'photo differs from baseline');
  // Loading a project coalesces adjacent jump-separated blocks of one colour.
  const sequence=items=>{
    const runs=[];
    for (const {threadColorId,stitchCount} of items) {
      if (runs.at(-1)?.threadColorId!==threadColorId) runs.push({threadColorId,count:0});
      runs.at(-1).count+=stitchCount;
    }
    return runs;
  };
  assert.deepEqual(sequence(project.colorBlocks),sequence(blocks));
  assert.equal(project.stitches.length,stitches.length);
  const layers=new Map();
  for (const [i,{x,y,kind,sourceObjectId:id}] of project.stitches.entries()) {
    const point=stitches[i];
    assert.ok(point.x===x && point.y===y && point.kind===kind && point.sourceObjectId===id,'incorrect archive at '+i);
    if (point.kind!=='normal') continue;
    if (!layers.has(id)) {
      const {name,zOrder,sourceRef}=design.objects.find(o=>o.id===id);
      layers.set(id,{name,zOrder,pass:sourceRef.rasterRecipe?.furPass,normal:0,first:i,last:i});
    }
    const layer=layers.get(id);
    layer.normal++;
    layer.last=i;
  }
  const boxes=design.objects.map(obj=>{
    let l=Infinity, r=-Infinity, t=Infinity, b=-Infinity;
    for (const ring of obj.rings) for (const {x,y} of ring) {
      l=Math.min(l,x); r=Math.max(r,x); t=Math.min(t,y); b=Math.max(b,y);
    }
    assert.ok(layers.has(obj.id),'object is missing from plan: '+obj.name);
    return {l,r,t,b,...layers.get(obj.id)};
  });
  for (const a of boxes) for (const b of boxes) {
    if (a.zOrder>=b.zOrder || a.r<=b.l || b.r<=a.l || a.b<=b.t || b.b<=a.t) continue;
    assert.ok(a.last<b.first,'incorrect overlap order: '+a.name+' / '+b.name);
  }
  return [...layers.values()];
}

function inspect(prefix, trial, ref) {
  const {record:r,options,blocks,stitches,palette}=trial;
  const layers=inspectArchive(prefix,trial,ref);
  assert.equal(r.mode, 'fur');
  assert.equal(options.removeBackground, false);
  assert.ok(!options.strokes?.some(s=>s.tool==='erase'), 'Fixed alpha mask required');
  let decoded, cursor=0;
  if (r.passed) {
    const bytes=readFileSync(prefix+'.dst');
    assert.equal(createHash('sha256').update(bytes).digest('hex'),r.dstSha256);
    assert.deepEqual(api.verifyDstPath(bytes,stitches),[]);
    assert.ok(api.verifyDstRoundTrip(bytes,stitches).ok,'DST events changed');
    decoded=api.decodeDst(bytes).stitches;
    assert.equal(decoded.filter(p=>p.kind==='normal').length,r.normal);
  }
  const counts = kind=>stitches.filter(s=>s.kind===kind).length;
  assert.equal(counts('normal'),r.normal);
  assert.equal(counts('color-change'),r.changes);
  assert.equal(counts('trim'),r.trims);
  assert.equal(counts('jump'),r.jumps);
  const mask=ref.interior.map(x=>2*x), holes=new Uint32Array(canvas**2), lengths=new Float64Array(canvas**2);
  const passes=[], outside=[], dstOutside=[];
  let total=0, measured=0, horizontal=0, minMm=Infinity, maxMm=0, normals=0, guided=0, aligned=0;
  for (const {startStitch:start, stitchCount:n, threadColorId} of blocks) {
    const color=palette.find(t=>t.id===threadColorId).hex;
    if (passes.at(-1)?.color!==color) passes.push({color,count:0});
    passes.at(-1).count+=n;
    // At a shared landing the next thread starts in place. The engine
    // emits no zero-distance jump. Include the first real leg from there.
    const first=stitches[start].kind==='jump' ? start+1 : start;
    if (first===start) assert.ok(['color-change','trim'].includes(stitches[start-1].kind));
    for (let i=first;i<first+n;i++) {
      const a=stitches[i-1], b=stitches[i];
      assert.equal(b.kind,'normal');
      const dx=b.x-a.x, dy=b.y-a.y, d=Math.hypot(dx,dy);
      assert.ok(d>0 && d<=canvas*2);
      total+=d; normals++;
      minMm=Math.min(d,minMm); maxMm=Math.max(d,maxMm);
      if (d>=0.7 && ref.marks.some(([x,y,r])=>Math.hypot((a.x+b.x)/2-x,(a.y+b.y)/2-y)<=r)) {
        measured+=d;
        if (Math.abs(dy)<0.001) horizontal+=d;
      } else if (d>=0.7) {
        const axis=nearest(ref.guides,(a.x+b.x)/2,(a.y+b.y)/2);
        if (axis) {
          guided+=d;
          if (Math.abs(axis.ux*dx+axis.uy*dy)>=d*Math.cos(Math.PI/12)) aligned+=d;
        }
      }
      if (!visible(a,b,ref,0.005)) outside.push(i);
      if (decoded) {
        while (decoded[cursor].kind!=='normal') cursor++;
        if (!visible(decoded[cursor-1],decoded[cursor],ref,0.055)) dstOutside.push(i);
        cursor++;
      }
      cover(mask,a,b,dx,dy,d);
      holes[Math.floor(b.y)*canvas+Math.floor(b.x)]++;
      split(a.x,a.y,dx,dy,0,(x,y,dt)=>{ lengths[Math.floor(y)*canvas+Math.floor(x)]+=dt*d; });
    }
  }
  assert.equal(normals,r.normal);
  assert.equal(passes.length,r.changes+1);
  const sheet = readFileSync(prefix+'.txt','utf8');
  const sequence = [...sheet.matchAll(/取色 (#[0-9a-f]{6})\t(\d+)/gi)].map(([,color,n])=>({color,count:+n}));
  assert.deepEqual(sequence,passes,'thread sheet differs from actual passes');
  const sizes=blocks.map(b=>b.stitchCount).sort((a,b)=>a-b);
  const mid=Math.floor(sizes.length/2), singles=sizes.filter(n=>n===1).length;
  assert.equal(singles,r.singleLandingRuns);
  const area=ref.interior.reduce((a,b)=>a+b), gaps=mask.reduce((a,b)=>a+Number(b>0),0);
  const wide=mask.reduce((a,b)=>a+Number(b===2),0);
  assert.ok(area && measured && guided);
  const peak=values=>{
    const i=values.indexOf(Math.max(...values));
    return {x:i%canvas,y:Math.floor(i/canvas)};
  };
  return {normal:normals, trims:r.trims, changes:r.changes, colors:new Set(passes.map(p=>p.color)).size,
    singles, tinyRuns:sizes.filter(n=>n<=3).length, median:(sizes[mid]+sizes[sizes.length-mid-1])/2,
    horizontalPct:round(100*horizontal/measured,1), measuredMm:round(measured), gapPct:round(100*gaps/area),
    areaMm2:area/(samples*samples), gapMm2:gaps/(samples*samples), wideGapPct:round(100*wide/area,3),
    peakLandings:Math.max(...holes),
    peakLengthMm:round(Math.max(...lengths)), peakLandingsCell:peak(holes), peakLengthCell:peak(lengths),
    guideAlignedPct:round(100*aligned/guided,1), guidedMm:round(guided),
    minMm:round(minMm,3), maxMm:round(maxMm,3), sewnMm:round(total),
    jumpMm:r.jumpTravelMm, seconds:r.seconds, outside, dstOutside, passed:r.passed, passes,layers};
}

const cases=[];
for (const [id,label] of [['pug','巴哥犬'],['cat','缅因猫'],['poodle','白贵宾']]) {
  const before=join(baseline,id+'-final','guided'), after=join(out,id,'guided');
  const prior=read(before+'.json'), trial=read(after+'.json');
  assert.deepEqual(trial.record.input,prior.record.input);
  for (const k of ['width','height']) assert.equal(trial.record.analysis[k],prior.record.analysis[k]);
  for (const k of ['crop','marginMm','scalePercent','maxColors','detail','furStyle','furDensity']) {
    assert.deepEqual(trial.options[k],prior.options[k],id+' changed '+k);
  }
  const ref=reference(id,prior);
  cases.push({id,label,box:ref.box,before:inspect(before,prior,ref),after:inspect(after,trial,ref)});
}
const table=['|样本|版本|普通针|剪线|换色|单针段|1–3 针段|中位针数|横针占比|内部空隙|较宽空隙|峰值落点|峰值线长 mm|越界段（计划 / DST）|',
  '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|'];
for (const {label,before,after} of cases) for (const [version,s] of [['旧版',before],['新版',after]]) {
  table.push('|'+[label,version,s.normal,s.trims,s.changes,s.singles,s.tinyRuns,s.median,s.horizontalPct+'%',
    s.gapPct+'%',s.wideGapPct+'%',s.peakLandings,s.peakLengthMm,s.outside.length+' / '+(s.passed?s.dstOutside.length:'未导出')].join('|')+'|');
  if (s===after && (!s.passed || s.outside.length || s.dstOutside.length)) process.exitCode=1;
}
console.log(table.join('\n'));
writeFileSync(join(out,'verification.json'),JSON.stringify(cases,null,2));
writeFileSync(join(out,'verification.md'),[
  '# 宠物刺绣同图复核','','[全图](comparison.png) · [巴哥局部](pug-details.png) · [缅因猫局部](cat-details.png) · [贵宾局部](poodle-details.png) · [明细](verification.json)','',
  ...table,'',
  '- 连续段从跳针或原位换色后的第一针算起。横针比例按旧版保护圆内的普通针长度加权，只取中点在圆内且长度至少 0.7 mm 的段，纵向变化小于 0.001 mm 记为水平。',
  '- 工程存档与原照字节、逐针位置、换线单一致，并核查包围框相交对象的覆盖顺序。明细中的 guideAlignedPct 统计旧保护区外、针段中点距旧引导线小于 3 mm 且垂足在线段内的针路。取长度至少 0.7 mm 的普通针，按长度计算与最近引导轴向偏差不超过 15° 的比例。卷毛会主动偏离引导轴向。',
  '- 内部空隙在原图不透明区向内缩两个像素后测量。按 0.1 mm 网格和直径 0.38 mm 的圆头线段估算未覆盖面积占比。较宽空隙只计量距最近线边超过 0.15 mm 的网格点，分母为相同内部面积。峰值落点和线长分别统计每个 1 mm 方格中的普通针终点数和穿过的普通针总长，取全图最大值。',
  '- 越界检查逐段穿过的像素，以原图透明度 ≤ 8 的位置及裁剪框外为禁区。计划和 DST 按坐标量化各轴分别容许 0.005 mm 和累计 0.055 mm 偏差。核对 DST 文件摘要和路径后，按回读的真实坐标检查。越界清单使用从 0 开始的计划指令序号。',
  '- 横针占比无法单独衡量神态。覆盖和堆针属于几何估测，需在实际面料上试绣。','',
].join('\n'));
draw();

// Regression checks specific to these three fixed photographs. Keep all
// reports even on a regression so the failed sample can be inspected.
for (const {id,before,after} of cases) {
  const {options,record}=read(join(out,id,'guided.json'));
  assert.ok(after.colors<=options.maxColors && !record.tiny,id+' thread budget or short stitches');
  assert.ok(after.minMm>=0.3 && after.maxMm<=3.86,id+' stitch length');
  for (const metric of ['trims','singles','tinyRuns','jumpMm','gapPct']) {
    assert.ok(after[metric]<before[metric],id+' did not improve '+metric);
  }
  for (const name of ['毛束','虹膜','瞳孔','眼睑','鼻翼','鼻孔']) {
    assert.ok(after.layers.some(l=>l.name.startsWith(name+' ') && l.normal>0),id+' missing '+name);
  }
  if (id==='cat') {
    assert.equal(record.analysis.fur.whiskerRuns,5);
    assert.equal(after.layers.at(-1).pass,'whisker');
  }
  if (id==='poodle') assert.ok(record.analysis.fur.curls>0);
}
