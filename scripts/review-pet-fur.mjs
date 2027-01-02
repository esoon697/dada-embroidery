// Run from the repository root. With no arguments, keep the original linked
// study. Pass the bench-pet-fur output folder to build a standalone HTML file.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';

const baseline = resolve('local-samples/fur-20270101');
const offline = Boolean(process.argv[2]);
const dir = offline ? resolve(process.argv[2]) : baseline;
if (offline) assert.notEqual(dir.toLowerCase(),baseline.toLowerCase(),'Use a new benchmark directory');
const summary=join(dir,'verification.json');
const verification=offline && existsSync(summary)?JSON.parse(readFileSync(summary,'utf8')):[];
const png = file=>'data:image/png;base64,'+readFileSync(file).toString('base64');
const sheets = ['pug', 'cat', 'poodle'];
const canvas = 120;

function inspect(id) {
  const file=join(dir,offline?id:id+'-final','guided');
  const { record, blocks, stitches, options, palette } =
    JSON.parse(readFileSync(file+'.json', 'utf8'));
  const { width, height } = record.analysis;
  const [w, h] = record.input;
  const { crop, marginMm, scalePercent } = options;
  const left = Math.round(crop.x*w), top = Math.round(crop.y*h);
  const cw = Math.round(crop.width*w), ch = Math.round(crop.height*h);
  assert.equal(cw, width);
  assert.equal(ch, height);
  const mm = (canvas - 2*marginMm) / Math.max(width, height) * scalePercent / 100;
  // These three trials have individual point marks for the eyes, nose and mouth.
  // Intersect stitch midpoints with the projected circles, before any raster rounding.
  const project=({x,y})=>[canvas/2+(x*w-left-width/2)*mm,canvas/2+(y*h-top-height/2)*mm];
  const strokes=options.strokes ?? [];
  const marks = strokes.filter(s => ['protect','eye','nose'].includes(s.tool)).map(s => {
    assert.equal(s.points.length, 1);
    const circle = [...project(s.points[0]),s.radius * Math.min(w,h) * mm];
    return offline ? [...circle,s.tool] : circle;
  });
  const guides=strokes.filter(s=>['growth','guide','whisker'].includes(s.tool) && s.points.length>=2)
    .map(s=>({tool:s.tool,points:s.points.map(project)}));
  const inside = (x,y) => marks.some(([cx,cy,r]) => Math.hypot(x-cx,y-cy) <= r);
  let length = 0, horizontal = 0, tinyRuns = 0, tinyIn = 0, normals = 0;
  const passes = [];
  for (const {startStitch, stitchCount, threadColorId} of blocks) {
    // At an in-place thread change the first normal starts at the preceding
    // command. Keep that coordinate as an anchor without counting a landing.
    const first = stitches[startStitch].kind==='jump' ? startStitch+1 : startStitch;
    assert.ok(['jump','trim','color-change'].includes(stitches[first-1]?.kind));
    const run = stitches.slice(first-1, first+stitchCount);
    assert.equal(run.length, stitchCount + 1);
    if (stitchCount <= 3) {
      tinyRuns++;
      if (inside(run[0].x,run[0].y)) tinyIn++;
    }
    for (let k=1; k<run.length; k++) {
      const a = run[k-1], b = run[k];
      assert.equal(b.kind, 'normal');
      normals++;
      const d = Math.hypot(b.x-a.x,b.y-a.y);
      if (d >= 0.7 && inside((a.x+b.x)/2,(a.y+b.y)/2)) {
        length += d;
        if (Math.abs(b.y-a.y) < 0.001) horizontal += d;
      }
    }
    const color = palette.find(t => t.id === threadColorId).hex;
    assert.match(color, /^#[a-f0-9]{6}$/i);
    if (passes.at(-1)?.color !== color) passes.push({color, paths:[],...(offline?{first,count:0}:{})});
    if (offline) passes.at(-1).count+=stitchCount;
    passes.at(-1).paths.push(run.flatMap(p => [p.x,p.y]));
  }
  assert.equal(normals,record.normal);
  assert.equal(passes.length,record.changes+1);
  assert.equal(blocks.filter(b=>b.stitchCount===1).length,record.singleLandingRuns);
  const sizes = blocks.map(b=>b.stitchCount).sort((a,b)=>a-b);
  const mid = Math.floor(sizes.length/2);
  const stats = { normals, trims: record.trims, runs: blocks.length,
    median: (sizes[mid]+sizes[sizes.length-mid-1])/2, tinyRuns, tinyIn,
    horizontalPct: length?+(100*horizontal/length).toFixed(1):null, sampledMm: +length.toFixed(1) };
  console.log(id,stats);
  const photoBox = [left, top, cw, ch,
    (canvas-width*mm)/2, (canvas-height*mm)/2, width*mm, height*mm];
  const result={id,marks,passes,stats,photoBox};
  if (!offline) return {...result,photo:id+'.png',sim:id+'-final/guided.png'};
  const checked=verification.find(row=>row.id===id)?.after;
  for (const [i,pass] of passes.entries()) {
    const next=passes[i+1]?.first ?? stitches.length;
    pass.total=(passes[i-1]?.total ?? 0)+pass.count;
    if (checked && checked.normal===normals && checked.passes.length===passes.length) {
      assert.deepEqual(checked.passes[i],{color:pass.color,count:pass.count});
      pass.names=checked.layers.filter(layer=>layer.first>=pass.first && layer.first<next).map(layer=>layer.name);
    }
  }
  return {...result,guides,photo:png(join(baseline,id+'.png')),sim:png(file+'.png')};
}

const reviews = sheets.map(inspect);
const template = readFileSync(new URL('./pet-fur-review.html',import.meta.url), 'utf8');
const page = template.replace(offline?/<!--ARCHIVE-->[\s\S]*?<!--\/ARCHIVE-->/g:/<!--PACK-->[\s\S]*?<!--\/PACK-->/g,'')
  .replace('/*REVIEW_DATA*/[]', () => JSON.stringify(reviews).replaceAll('<','\\u003c'));
if (offline) {
  assert.equal(page.match(/data:image\/png;base64,/g)?.length,6);
  assert.ok(!/(href|src)="(?!#)/.test(page),'External resource in offline review');
}
writeFileSync(join(dir,'pet-fur-review.html'),page);
