// Build both targets first, then run
// node scripts/bench-photo.mjs [file.png [new-output-folder [variants.json [old-output-folder]]]] [--stress] [--large] [--variants-only]
// Example variant file: {"detail":{"mode":"tone","maxColors":16,"detail":95}}
// No network. Without an image the synthetic hole checks also run on Linux.
import { api, appVersion, native, wasm } from './production-api.mjs';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, basename } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const args = process.argv.slice(2);
const stress = args.includes('--stress');
const large = args.includes('--large');
const variantsOnly = args.includes('--variants-only');
const [file, out, variations, baseline] = args.filter(arg=>!['--stress','--large','--variants-only'].includes(arg));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const variants = variations ? JSON.parse(readFileSync(variations,'utf8').replace(/^\uFEFF/,'')) : {};
if (variantsOnly) assert.ok(file && Object.keys(variants).length,'--variants-only requires a photo and variants.json');
for (const [label, opts] of Object.entries(variants)) {
  assert.match(label, /^[a-z0-9_-]+$/i);
  assert.ok(['auto','portrait','tone','fur','flat','legacy'].includes(opts.mode));
}
function decode(file) {
  const script = `
    Add-Type -AssemblyName System.Drawing
    $bmp = [System.Drawing.Bitmap]::new($env:AEMB_PHOTO)
    if ($bmp.Width -gt 10000 -or $bmp.Height -gt 10000) { throw 'Oversized image' }
    $rect = [System.Drawing.Rectangle]::new(0,0,$bmp.Width,$bmp.Height)
    $lock = $bmp.LockBits($rect,'ReadOnly',[System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $bytes = [byte[]]::new($bmp.Width*$bmp.Height*4)
    [Runtime.InteropServices.Marshal]::Copy($lock.Scan0,$bytes,0,$bytes.Length)
    $stream = [Console]::OpenStandardOutput()
    $stream.Write([BitConverter]::GetBytes([int]$bmp.Width),0,4)
    $stream.Write([BitConverter]::GetBytes([int]$bmp.Height),0,4)
    $stream.Write($bytes,0,$bytes.Length)
    $bmp.UnlockBits($lock)
    $bmp.Dispose()`;
  const raw=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
    {windowsHide:true,maxBuffer:410_000_000,env:{...process.env,AEMB_PHOTO:resolve(file)}});
  const data = new Uint8ClampedArray(raw.buffer,raw.byteOffset+8,raw.length-8);
  for (let i=0;i<data.length;i+=4) [data[i],data[i+2]]=[data[i+2],data[i]];
  return {width:raw.readInt32LE(0),height:raw.readInt32LE(4),data};
}

function hole(side) {
  const data=new Uint8ClampedArray(440*440*4);
  for(let y=60;y<380;y++) for(let x=60;x<380;x++) {
    if(Math.max(Math.abs(x+0.5-220),Math.abs(y+0.5-220))>=side/2) data[(y*440+x)*4+3]=255;
  }
  return {width:440,height:440,data};
}

// Test the entire segment against an open square, including the first
// normal stitch after each jump. Ignore only the engine's coordinate quantum.
function verifyHole(stitches,side) {
  const radius=side/8-0.01;
  for(let i=1;i<stitches.length;i++) {
    const a=stitches[i-1], b=stitches[i];
    if(b.kind!=='normal') continue;
    let lo=0, hi=1;
    for(const axis of ['x','y']) {
      const d=b[axis]-a[axis], x=a[axis]-60;
      if(!d) { if(Math.abs(x)>=radius) hi=-1; continue; }
      const s=(-radius-x)/d, t=(radius-x)/d;
      lo=Math.max(lo,Math.min(s,t)); hi=Math.min(hi,Math.max(s,t));
    }
    assert.ok(hi<=lo,'crossing at '+i);
  }
}

async function measure(raster,mode,side,patch={},label=mode) {
  const wall=performance.now();
  const sample=side===undefined;
  const control=side===null;
  const source={fileName:sample?basename(file):'hole.png',mime:sample && /\.jpe?g$/i.test(file)?'image/jpeg':'image/png',
    widthPx:raster.width,heightPx:raster.height,dataBase64:sample?readFileSync(file).toString('base64'):'AQID'};
  const requested=api.normalizeTraceOptions({mode,thinLinesToStitches:!patch.autoSetup,...patch});
  const trace=api.traceRasterImage({payload:{source,options:requested,autoSetup:patch.autoSetup,canvasWidthMm:120,canvasHeightMm:120},raster,widthPx:raster.width,heightPx:raster.height});
  const options=trace.options;
  // Controlled comparison only. Preserve open skeletons; closing them would
  // invent areas that were already reduced to lines during photo tracing.
  if (patch.tatamiFaces===true) for (const o of trace.objects) {
    const recipe=o.sourceRef.rasterRecipe;
    if (o.openContours || !recipe) continue;
    recipe.technique='tatami';
    recipe.edit={technique:'tatami'};
    delete recipe.column;
    delete recipe.spacingMm;
    o.name=o.name.replace(/^缎面柱 /,'明暗面 ');
  }
  if (patch.bend !== undefined) for (const o of trace.objects) {
    if (o.openContours || !o.sourceRef.rasterRecipe) continue;
    Object.assign(o.sourceRef.rasterRecipe,{technique:'tatami',version:2,angleDeg:37,flowBendDeg:patch.bend,
      edit:{technique:'tatami',angleDeg:37,flowBendDeg:patch.bend}});
  }
  if(control && label==='grid') assert.equal(trace.objects.length,10000);
  if(control && label==='texture') {
    assert.equal(trace.analysis.mode,'tone');
    assert.ok(trace.warnings.some(w=>w.includes('自动改用')));
    assert.ok(trace.objects.length > 0 && trace.objects.length <= options.maxColors);
  }
  assert.ok(trace.analysis.width * trace.analysis.height <= 1_500_000);
  const base=api.createEmptyProject({id:'photo',name:'照片试样 · '+label,appVersion,widthMm:120,heightMm:120});
  const {project}=api.applyArtworkCommit(base,{sourceId:'src_photo',sourceName:'照片试样',candidateRevisionId:'photo_v1',
    objects:trace.objects,asset:trace.asset,sampledColors:trace.palette,mode:'replace'});
  if(control && label==='column') assert.equal(project.embroidery.objects[0].stitchType,'satin');
  const request=api.normalizeSidecarGeneratePayload(project);
  const started=performance.now();
  const {plan,run}=await native.generate(request);
  const nativeMs=Math.round(performance.now()-started);
  const webStart=performance.now();
  const web=wasm.generate(request);
  const wasmMs=Math.round(performance.now()-webStart);
  assert.ok(JSON.stringify(plan.stitches)===JSON.stringify(web.stitches),'native/wasm stitches diverged');
  assert.deepEqual(web.colorBlocks,plan.colorBlocks);
  const result=api.buildDigitizeResponse(project,request,plan,run);
  const dst=api.encodeDst(plan.stitches);
  assert.ok(api.verifyDstRoundTrip(dst,plan.stitches).ok,'DST round-trip failed');
  assert.deepEqual(api.verifyDstPath(dst,plan.stitches),[],label+' path failed');
  if (sample && baseline) {
    const prior=api.decodeProject(readFileSync(resolve(baseline,label+'.aemb'))).project;
    assert.equal(sha(api.encodeDst(prior.stitches)),sha(dst),label+' machine file changed');
    const saved=resolve(baseline,label+'.dst');
    if (existsSync(saved)) assert.equal(sha(readFileSync(saved)),sha(dst),label+' saved DST bytes changed');
    assert.equal(api.buildThreadSheet(prior).reference,api.buildThreadSheet({...project,stitches:plan.stitches,colorBlocks:plan.colorBlocks}).reference,label+' design colors or unrounded positions changed');
  }
  const metrics=api.computeStitchMetrics(plan.stitches,plan.colorBlocks);
  if (control && (label==='strands'||label==='straight'||mode==='fur')) {
    // Measure real needle segments against the known tangent of each stripe.
    // Short end turns are included in the cost but not in directional fidelity.
    verifyHole(plan.stitches,80);
    let length=0, matched=0, along=0;
    for(let i=1;i<plan.stitches.length;i++) {
      const a=plan.stitches[i-1], b=plan.stitches[i];
      if (b.kind!=='normal') continue;
      const dx=b.x-a.x,dy=b.y-a.y,d=Math.hypot(dx,dy);
      if (mode==='fur') assert.ok(d>=0.3 && d<=3.86,'out-of-range fur stitch '+d);
      if (d<0.7) continue;
      const x=((a.x+b.x)*0.5-5)*4-0.5;
      const slope=0.8*Math.cos(x/35);
      length+=d;
      along++;
      if (Math.abs(dx+slope*dy)>d*Math.hypot(1,slope)*Math.cos(Math.PI/12)) matched+=d;
    }
    assert.ok(length>8500 && length<23000,'insufficient or excessive strand length');
    trace.analysis.alignedPercent=Math.round(matched/length*1000)/10;
    trace.analysis.meanStrandMm=Math.round(length/along*100)/100;
    if (label==='strands') assert.ok(matched/length>0.9,'poor strand alignment');
  }
  if (!sample && !control && (mode==='flat' || mode==='tone')) {
    assert.ok(metrics.trimCount<10, 'too many trims '+metrics.trimCount);
    if(side) verifyHole(plan.stitches,side);
  }
  const meta=api.StitchPlanService.createPlan({project, ...result});
  const quality=api.runQualityChecks({...project,...result,engine:plan.engine,planId:meta.id,inputDigest:meta.inputDigest});
  if (control && label==='texture') assert.ok(quality.checks.some(c=>c.id==='trim-coverage' && c.status==='warn'));
  if (trace.analysis.mode==='tone' || trace.analysis.mode==='fur') assert.ok(quality.checks.some(c=>c.id==='coverage' && c.status==='info'));
  const record={label,mode:trace.analysis.mode,satin:project.embroidery.objects.filter(o=>o.stitchType==='satin').length,sideMm:side==null?undefined:side/4,objects:trace.objects.length,lines:trace.objects.filter(o=>o.openContours).length,
    holes:trace.objects.reduce((n,o)=>n+(o.openContours?0:o.rings.length-1),0),
    normal:metrics.normal,trims:metrics.trimCount,changes:metrics.colorChanges,
    colors:trace.palette.length,jumps:metrics.jumpCount,jumpTravelMm:metrics.jumpTravelMm,threadM:quality.metrics.estimatedThreadM,
    maxStitchMm:quality.metrics.maxStitchMm,traceWarnings:trace.warnings,
    // One ordinary landing between non-sewing commands is a review item.
    // It may still have travelled from a different jump position.
    singleLandingRuns:plan.stitches.filter((pt,i,list)=>pt.kind==='normal' &&
      list[i-1]?.kind!=='normal' && list[i+1]?.kind!=='normal').length,
    tiny:quality.metrics.tinyStitches,seconds:Math.round(metrics.estimatedSeconds),passed:quality.passed,
    warnings:quality.checks.filter(c=>c.status==='warn'||c.status==='fail').map(c=>c.detail),
    elapsedMs:Math.round(performance.now()-wall),peakProcessMiB:Math.round(process.resourceUsage().maxRSS/1024),
    dstSha256:sha(dst),input:[raster.width,raster.height],analysis:trace.analysis,nativeMs,wasmMs};
  console.log(JSON.stringify(record));
  if(!out || !sample) return record;
  const save=(ext,bytes)=>writeFileSync(resolve(out,label+'.'+ext),bytes,{flag:'wx'});
  const now=new Date().toISOString();
  project.design.artworkCatalog.sources.push({id:'src_photo',name:source.fileName,kind:'image',role:'production',
    status:'ready',createdAt:now,updatedAt:now,sourceAssetId:trace.assetId,candidateAssetId:trace.assetId,candidateOutputType:'raster',traceOptions:options,
    adopted:{revisionId:'photo_v1',revision:project.design.revision,objectIds:trace.objects.map(o=>o.id),
      candidateDigest:api.candidateDigestOf(trace.objects,JSON.stringify(options)),adoptedAt:now}});
  project.stitches=plan.stitches;
  project.colorBlocks=plan.colorBlocks;
  project.embroidery=result.embroidery;
  project.runtime={...project.runtime,run:result.run,plan:meta,quality};
  project.stitchEditing=api.StitchEditingService.createFromPlan({plan:meta,...result});
  const archive=api.encodeProject(project);
  const loaded=api.decodeProject(archive).project;
  assert.ok(api.StitchPlanService.isFresh(loaded),'stale on reopen');
  assert.equal(loaded.stitchEditing.finalDocument.stitches.length,plan.stitches.length);
  assert.deepEqual(loaded.design.artworkCatalog.sources[0].traceOptions, options);
  assert.equal(loaded.design.assets[trace.assetId].dataBase64,source.dataBase64);
  assert.equal(loaded.runtime.quality.passed,quality.passed);
  assert.ok(api.verifyDstRoundTrip(dst,loaded.stitchEditing.finalDocument.stitches).ok,'saved DST differs');
  save('aemb',archive);
  if(quality.passed) save('dst',dst);
  const sheet=api.buildThreadSheet(loaded);
  assert.equal(sheet.normal,record.normal);
  const notes=[quality.passed?'软件检查无阻断，待实物试绣':'软件检查未通过，请勿上机',
    '剪线 '+record.trims+' 次，换色 '+record.changes+' 次，软件估时 '+record.seconds+' 秒',
    '仅有一次普通落针的连续段 '+record.singleLandingRuns+' 处，请确认机台固定线头的方式。',
    ...record.warnings].join('\n');
  save('txt','\uFEFF'+api.threadSheetText(sheet,loaded.manifest.name,notes));
  save('json',JSON.stringify({record,options,quality,palette:project.embroidery.threadPalette,blocks:plan.colorBlocks,stitches:plan.stitches}));
}

try {
  if (!variantsOnly) for(const side of [0,80,160]) for(const mode of ['legacy','flat']) await measure(hole(side),mode,side);
  if (stress) {
    // Both horizontal and oblique photo runs must leave the entire hole clear.
    for (const angleDeg of [0,37]) await measure(hole(80),'tone',80,{angleDeg},'hole-'+angleDeg);
    for(const bend of [-35,20]) await measure(hole(80),'flat',80,{bend},'field-'+bend);
    const strands=hole(80);
    for(let p=0;p<440*440;p++) {
      const v=113+33*Math.cos((Math.floor(p/440)-28*Math.sin((p%440)/35))*0.88);
      strands.data.set([v+10,v,v-20],p*4);
    }
    const settings={removeBackground:false,maxColors:4,detail:95,ignoreSpecksMm:0.5};
    const straight=await measure(strands,'tone',null,settings,'straight');
    const guided=await measure(strands,'tone',null,{...settings,followTexture:true},'strands');
    assert.ok(guided.analysis.alignedPercent>straight.analysis.alignedPercent+30);
    assert.ok(guided.trims<straight.trims*1.5,'excessive strand fragmentation');
    const coats={};
    for (const furStyle of ['short','long','curly','plush']) {
      const sample=await measure(strands,'fur',null,{...settings,furStyle},'fur-'+furStyle);
      assert.ok(sample.passed && sample.tiny===0,'fur quality check failed');
      coats[furStyle]=sample.analysis;
    }
    assert.ok(coats.short.alignedPercent>90 && coats.long.alignedPercent>90);
    assert.ok(coats.curly.alignedPercent>straight.analysis.alignedPercent+20);
    assert.ok(coats.long.meanStrandMm>coats.short.meanStrandMm && coats.short.meanStrandMm>coats.plush.meanStrandMm);
    const column={width:440,height:440,data:new Uint8ClampedArray(440*440*4)};
    for(let y=210;y<222;y++) for(let x=45;x<395;x++) column.data[4*(y*440+x)+3]=255;
    await measure(column,'portrait',null,{removeBackground:false},'column');
    // Seeded, high-frequency texture exercises the region limit and automatic
    // recovery. Upscaling a smooth input alone would never test that branch.
    const texture={width:768,height:768,data:new Uint8ClampedArray(768*768*4)};
    let seed=421;
    for(let i=0;i<768*768;i++) {
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      texture.data.set([seed>>>24,seed>>>16&255,seed>>>8&255,255],i*4);
    }
    await measure(texture,'auto',null,{removeBackground:false},'texture');
    // Many independent objects exercise scheduling.
    const grid={width:800,height:800,data:new Uint8ClampedArray(800*800*4)};
    for(let i=0;i<800*800;i++) if(i%8<6 && Math.floor(i/800)%8<6) grid.data[i*4+3]=255;
    await measure(grid,'flat',null,{removeBackground:false,ignoreSpecksMm:0.5},'grid');
  }
  if(large) {
    // No original asset is stored. Each pixel is synthesized at input scale.
    for(const [width,height] of [[4096,3072],[6000,4000],[8000,8000]]) {
      const pixels=new Uint32Array(width*height);
      for(let y=0;y<height;y++) {
        const g=Math.floor(220*y/height);
        for(let x=0;x<width;x++) {
          const r=Math.floor(210*x/width);
          const weave=((Math.floor(x/89)+Math.floor(y/117))%2)*30;
          const b=((x^y)%16)+weave+65;
          pixels[y*width+x]=(0xff000000|(b<<16)|((g+weave)<<8)|r)>>>0;
        }
      }
      const raster={width,height,data:new Uint8ClampedArray(pixels.buffer)};
      let previous;
      for(let n=0;n<3;n++) {
        const item=await measure(raster,'auto',null,{autoSetup:true,removeBackground:false},'large-'+width+'-'+n);
        if(n) assert.equal(item.dstSha256,previous,'repeatability');
        previous=item.dstSha256;
        assert.ok(item.normal>0 && item.passed && item.elapsedMs<45000,'stress budget or quality');
      }
    }
  }
  if(file) {
    const raster=decode(file);
    if(out) mkdirSync(out);
    if (!variantsOnly) for(const mode of ['legacy','portrait','tone']) await measure(raster,mode);
    for(const [label,options] of Object.entries(variants)) await measure(raster,options.mode,undefined,options,label);
    if(stress) {
      // Hold the exact alpha mask fixed in memory. Do not write a project
      // for a synthetic or altered raster with an unrelated encoded asset.
      const fixed=api.photoSubject(raster,api.normalizeTraceOptions({}));
      for(const mode of ['legacy','portrait','tone']) {
        await measure(fixed,mode,null,{removeBackground:false},'masked-'+mode);
      }
      const factor=Math.min(8,Math.floor(Math.sqrt(16_000_000/(raster.width*raster.height))),
        Math.floor(10000/Math.max(raster.width,raster.height)));
      if(factor>=2) {
        const width=raster.width*factor, height=raster.height*factor;
        const pixels=new Uint32Array(width*height);
        const src=new Uint32Array(raster.data.buffer,raster.data.byteOffset,raster.width*raster.height);
        for(let i=0;i<pixels.length;i++) pixels[i]=src[Math.floor(i/width/factor)*raster.width+Math.floor(i%width/factor)];
        await measure({width,height,data:new Uint8ClampedArray(pixels.buffer)},'auto',null,{},'upscaled');
      }
    }
  }
} finally { native.disposeNow(); }
