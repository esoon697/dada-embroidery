import { changeDraft, coloredTrace, finishTrace, savedRegionEdits, type ImportDraftItem } from '../../state/importDraftSlice';
import { describe, it, expect, vi } from 'vitest';
import {
  createEmptyProject, encodeProject, decodeProject, computeStitchInputDigest,
  pointInRings, runQualityChecks, type ImageTraceOptions, type RgbaImage, type TraceStroke,
} from '@aemb/core';
import { normalizeTraceOptions, traceFrame, traceRasterImage } from '../DesignImportService';
import { applyArtworkCommit } from '../ArtworkCommitService';
import { imageHeader } from '../../workers/imageHeader';
import { withRasterWorker } from '../../state/workspacePorts';
import type { HostBridge } from '../../shared/contracts';
import type { RasterQueue } from '../../workers/RasterQueue';
import { previewRisks } from '../../state/aiCreation';

function picture(pixel: (x:number,y:number) => number[]|undefined, width=120, height=120): RgbaImage {
  const data = new Uint8ClampedArray(width*height*4);
  for (let y=0;y<height;y++) for(let x=0;x<width;x++) {
    const color=pixel(x,y);
    if(color) data.set([...color,255],(y*width+x)*4);
  }
  return {width,height,data};
}

function payload(image:RgbaImage, patch:Partial<ImageTraceOptions>={}) {
  const source = {mime:'image/png', dataBase64:'AQID', fileName:'example.png',widthPx:image.width,heightPx:image.height};
  return {source,canvasWidthMm:40,canvasHeightMm:40,options:normalizeTraceOptions({removeBackground:false,...patch})};
}
function trace(raster:RgbaImage, patch:Partial<ImageTraceOptions>={}) {
  return traceRasterImage({raster,payload:payload(raster,patch),widthPx:raster.width,heightPx:raster.height});
}
const original = picture((x,y)=>[x*2,50+Math.floor(y/2),Math.floor(x+y/2)]);
const stroke = (tool:TraceStroke['tool']):TraceStroke => ({tool,radius:0.1,points:[{x:0.5,y:0.5}]});

describe('image to editable embroidery',()=>{
  it('chooses by texture and keeps the original unmodified',()=>{
    const copy=original.data.slice();
    const photo=trace(original);
    expect(photo.analysis?.mode).toBe('portrait');
    expect(photo.asset).toMatchObject({widthPx:120,heightPx:120,dataBase64:'AQID'});
    expect(original.data).toEqual(copy);
    const vertical=trace(picture((_,y)=>[2*y,2*y,2*y]));
    expect(vertical.analysis?.mode).toBe('portrait');
    const logo=trace(picture(x=>x<60?[25,40,90]:[200,30,30]));
    expect(logo.analysis?.mode).toBe('flat');
    expect(logo.objects).toHaveLength(2);
  });

  it('retains a line between palette sampling columns and distinguishes periodic colours',()=>{
    const fine = picture((x,y)=>x===55 ? [210,22,22] : [21,33,90]);
    const result = trace(fine, {mode:'flat', thinLinesToStitches:true});
    expect(result.palette).toHaveLength(2);
    expect(result.objects).toHaveLength(3);
  });

  it('bounds dense segmentation and reports automatic changes without overriding a manual selection',()=>{
    const checks = picture((x,y) => (x+y)%2 ? [180+x%75,200,215] : [20,10+y%70,2], 220, 220);
    expect(() => trace(checks,{mode:'portrait',maxColors:2})).toThrow('碎片过多');
    const result = trace(checks,{mode:'auto',maxColors:2});
    expect(result.analysis?.mode).toBe('tone');
    expect(result.warnings[0]).toContain('自动改用');
    expect(result.objects.length).toBeGreaterThan(0);
    expect(result.objects.length).toBeLessThanOrEqual(2);
  });

  it('limits the crop working set independently from native asset size',()=>{
    const input=payload(original,{crop:{x:0.25,y:0,width:0.5,height:1}});
    const frame=traceFrame(input,8000,6000);
    expect(frame).toMatchObject({x:2000,y:0,width:4000,height:6000});
    expect(frame.workWidth*frame.workHeight).toBeLessThan(1500000);
    const smaller=traceFrame({...input,canvasWidthMm:600,canvasHeightMm:600},8000,6000);
    expect(smaller.workHeight).toBeGreaterThan(frame.workHeight);
    expect(smaller.workHeight*smaller.workWidth).toBeLessThanOrEqual(1500000);
    const bytes=new Uint8Array(32);
    const view=new DataView(bytes.buffer);
    view.setUint32(0,0x89504e47);
    view.setUint32(12,0x49484452);
    view.setUint32(16,12345);
    view.setUint32(20,678);
    expect(imageHeader(bytes)).toEqual({width:12345,height:678});
    expect(imageHeader(bytes.slice(0,17))).toBeUndefined();
  });

  it('fills a merged chromatic island while retaining real holes and protected highlights',()=>{
    const raster=picture((x,y)=> {
      if(x>=23 && x<43 && y>=23 && y<43) return;
      return x>=60 && x<=61 && y>=60 && y<=61 ? [142,140,140] : [100,100,100];
    });
    const merged=trace(raster,{mode:'portrait',maxColors:2});
    expect(merged.objects).toHaveLength(1);
    expect(merged.objects[0]!.rings).toHaveLength(2);
    expect(pointInRings({x:20,y:20},merged.objects[0]!.rings)).toBe(true);
    expect(pointInRings({x:13,y:13},merged.objects[0]!.rings)).toBe(false);
    const protectedResult=trace(raster,{mode:'portrait',maxColors:2,strokes:[stroke('protect')]});
    expect(protectedResult.objects).toHaveLength(2);
    // Protecting this particular feature should not re-train unrelated tones.
    const options = {mode:'tone' as const,maxColors:5};
    expect(trace(original,{...options,strokes:[stroke('protect')]}).palette)
      .toEqual(trace(original,options).palette);
    expect(protectedResult.objects[0]!.rings.length+protectedResult.objects[1]!.rings.length).toBeGreaterThan(2);
  });

  it('edits the local mask, respects crop coordinates and retains source transparency',()=>{
    const full=picture(()=>[120,80,40]);
    const options={mode:'portrait' as const, crop:{x:0.25,y:0,width:0.5,height:1}};
    const erased=trace(full,{...options,strokes:[stroke('erase')]});
    expect(erased.objects[0]!.rings).toHaveLength(2);
    const restored=trace(full,{...options,strokes:[stroke('erase'),stroke('restore')]});
    expect(restored.objects[0]!.rings).toHaveLength(1);
    const clear=trace(picture(()=>undefined),{...options,strokes:[stroke('restore')]});
    expect(clear.objects).toHaveLength(0);
  });

  it('reduces a thin feature to a single open pass, with a saved orientation on faces',()=>{
    const raster=picture((x,y)=>y===14 && x>=8 && x<110 ? [0,0,0] : y>40 ? [120,60,30] : undefined);
    const result=trace(raster,{mode:'portrait',angleDeg:72,thinLinesToStitches:true});
    const line=result.objects.find(o=>o.openContours);
    expect(line?.rings).toHaveLength(1);
    expect(line?.rings[0]).toHaveLength(2);
    const base=createEmptyProject({name:'one',id:'one',widthMm:40,heightMm:40,appVersion:'0.3.0'});
    const {project}=applyArtworkCommit(base,{mode:'append',sourceId:'src',sourceName:'one',
      candidateRevisionId:'r1',objects:result.objects,sampledColors:result.palette,asset:result.asset});
    const face=project.embroidery.objects.find(o=>o.stitchType==='tatami')!;
    expect(face.parameters).toMatchObject({continuousFill:true,angleDeg:72,underlay:'none',pullCompensationMm:0});
    expect(project.embroidery.objects.find(o=>o.designObjectId===line!.id)?.stitchType).toBe('running');
    const digest=computeStitchInputDigest(project);
    expect(computeStitchInputDigest(decodeProject(encodeProject(project)).project)).toBe(digest);
    delete face.parameters.continuousFill;
    expect(computeStitchInputDigest(project)).not.toBe(digest);
    expect(previewRisks(project).warning).toContain('无针迹');
  });

  it('builds deterministic tone paths in the line budget and avoids erased cells',()=>{
    const opts={mode:'tone' as const,angleDeg:30,strokes:[stroke('erase')],maxColors:5};
    const result=trace(original,opts);
    expect(result.objects.length).toBeGreaterThan(1);
    expect(result.objects.length).toBeLessThanOrEqual(5);
    expect(result.objects.every(o=>o.openContours)).toBe(true);
    const geometry=result.objects.map(o=>o.rings);
    expect(trace(original,opts).objects.map(o=>o.rings)).toEqual(geometry);
    expect(trace(original,{...opts,angleDeg:80}).objects.map(o=>o.rings)).not.toEqual(geometry);
    for(const ring of geometry.flat()) for(let i=1;i<ring.length;i++) {
      const a=ring[i-1]!, b=ring[i]!;
      const dx=b.x-a.x,dy=b.y-a.y;
      const t=Math.max(0,Math.min(1,((20-a.x)*dx+(20-a.y)*dy)/(dx*dx+dy*dy)));
      expect(Math.hypot(a.x+dx*t-20,a.y+dy*t-20)).toBeGreaterThan(2.7);
    }
  });

  it('distinguishes unassessed tonal coverage from a pass and flags excessive trim time',()=>{
    const result = trace(original, {mode:'tone', maxColors:4});
    const base = createEmptyProject({name:'tone',id:'tone',widthMm:40,heightMm:40,appVersion:'0.3.0'});
    const {project} = applyArtworkCommit(base,{mode:'append',sourceId:'src',sourceName:'tone',
      candidateRevisionId:'r1',objects:result.objects,sampledColors:result.palette,asset:result.asset});
    for (const object of result.objects) {
      const {x,y} = object.rings[0]![0]!;
      for (const kind of ['jump','jump','normal','trim'] as const) {
        project.stitches.push({x,y,kind,sourceObjectId:object.id});
      }
    }
    const {checks} = runQualityChecks(project);
    expect(checks.find(c=>c.id==='coverage')).toMatchObject({status:'info',detail:expect.stringContaining('未估算')});
    expect(checks.find(c=>c.id==='trim-coverage')).toMatchObject({
      status:'warn', detail:expect.stringContaining('剪线'),
      metrics:{runs:result.objects.length, longestWithoutTrim:2},
    });
    expect(previewRisks(project).warning).toContain('剪线');
  });

  it('reuses completed geometry with fresh IDs, never a cancelled request or a different source',async()=>{
    const run=vi.fn(async()=>trace(original));
    const host=withRasterWorker({design:{}} as HostBridge,{run} as unknown as RasterQueue);
    const input=payload(original);
    const first=await host.design.traceImage(input);
    const second=await host.design.traceImage(input);
    expect(run).toHaveBeenCalledTimes(1);
    expect(first.assetId).not.toBe(second.assetId);
    expect(first.objects[0]?.id).not.toBe(second.objects[0]?.id);
    expect(second.objects[0]?.sourceRef).toMatchObject({assetId:second.assetId});
    await expect(host.design.traceImage(input,AbortSignal.abort())).rejects.toThrow('取消');
    await host.design.traceImage({...input,source:{...input.source,dataBase64:'BAUG'}});
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe('craft draft and round trip',()=>{
  it('only offers the tonal preset for a first rich photograph with default settings, and replays its exact geometry',()=>{
    const raster=picture((x,y)=>[(x*2)%256,Math.floor(y/2),Math.floor(x/3+y/5)],384,384);
    const run=(opts:Partial<ImageTraceOptions>,autoSetup:boolean,size=120)=>traceRasterImage({
      payload:{...payload(raster,opts),canvasWidthMm:size,canvasHeightMm:size,autoSetup},
      raster,widthPx:raster.width,heightPx:raster.height,
    });
    const first=run({},true);
    expect(first.analysis).toMatchObject({photoPreset:true,mode:'tone'});
    expect(first.options).toMatchObject({mode:'tone',maxColors:16,detail:95});
    const replay=run(first.options,false);
    expect(replay.objects.map(o=>o.rings)).toEqual(first.objects.map(o=>o.rings));
    expect(run({maxColors:4},true).options.maxColors).toBe(4);
    expect(run({mode:'portrait'},true).analysis?.mode).toBe('portrait');
    expect(run({},true,55).analysis?.photoPreset).toBeUndefined();
    const item:ImportDraftItem={id:'a',sourceId:'src',fileName:'x',kind:'image',status:'processing',
      updatedAt:'',traceOptions:payload(raster).options,traceRequest:{token:6,widthMm:120,heightMm:120,projectId:'test',autoSetup:true}};
    const state={items:[item],activeId:'a'};
    expect(finishTrace(state,'a',5,{result:first})).toBe(state);
    expect(finishTrace(state,'a',6,{result:first}).items[0]?.status).toBe('ready');
    item.traceRequest!.autoSetup=false;
    expect(finishTrace(state,'a',6,{result:first}).items[0]?.status).toBe('error');
  });
  it('does not request confirmation on a locked or manual region when only its neighbors are renumbered',()=>{
    const result=trace(picture((x,y)=>x>8&&x<80&&y>20&&y<90?[10,50,100]:undefined),{mode:'flat'});
    const base=createEmptyProject({name:'one',id:'one',widthMm:40,heightMm:40,appVersion:'0.3.0'});
    const input={sourceId:'src',sourceName:'one',candidateRevisionId:'r1',
      objects:result.objects,sampledColors:result.palette,asset:result.asset};
    const {project}=applyArtworkCommit(base,{...input,mode:'append'});
    project.embroidery.objects[0]!.manuallyEdited=true;
    project.design.objects[0]!.locked=true;
    result.objects[0]!.sourceRef.rasterRecipe!.topology={face:3,neighbors:[1,2]};
    const {preview}=applyArtworkCommit(project,{...input,mode:'update'});
    expect(preview).toMatchObject({updated:0,unchanged:1,manualAffected:0,lockedAffected:0});
    result.objects[0]!.sourceRef.rasterRecipe!.flowBendDeg=25;
    expect(()=>applyArtworkCommit(project,{...input,mode:'update'})).toThrow('锁定');
  });

  it('distinguishes a satin ribbon from a branched contour or a counter',()=>{
    const result=trace(picture((x,y)=>x>=10&&x<=100&&(
      (y>=20 && y<28) || (y>=40 && y<52 && !(x>=25&&x<=80&&y>43&&y<48))
    )?[25,50,80]:undefined),{mode:'portrait'});
    const satin=result.objects.filter(o=>o.sourceRef.rasterRecipe?.technique==='satin');
    expect(satin).toHaveLength(1);
    expect(satin[0]!.sourceRef.rasterRecipe?.column?.center).toHaveLength(2);
    expect(satin[0]!.sourceRef.rasterRecipe?.column?.minWidthMm).toBeCloseTo(2);
    expect(result.objects.find(o=>o.rings.length===2)?.sourceRef.rasterRecipe?.technique).not.toBe('satin');
  });
  it('keeps edits on the same shape only. Undo, redo and reload preserve the recipe and digest',()=>{
    const result=trace(picture((x,y)=>x>8 && x<110 && ((y>5&&y<38)||(y>50&&y<100))?[60,40,30]:undefined),{mode:'portrait'});
    const item:ImportDraftItem={id:'a',sourceId:'src',fileName:'x',kind:'image',status:'ready',updatedAt:'',traceResult:result,traceOptions:result.options};
    const target=result.objects[0]!;
    const patch={angleDeg:55,flowBendDeg:-25,color:'#893030',spacingMm:0.31,technique:'tatami' as const};
    const edited={...item,...changeDraft(item,{kind:'edit',itemId:item.id,pathId:target.id,patch})};
    const undo={...edited,...changeDraft(edited,{kind:'undo'})};
    expect(coloredTrace(undo)).toEqual(result);
    const redo={...undo,...changeDraft(undo,{kind:'redo'})};
    const after=coloredTrace(redo)!;
    expect(after.objects[0]!.fillColor).toBe(patch.color);
    expect(target.fillColor).not.toBe(patch.color);
    expect(after.objects[1]).toEqual(result.objects[1]);
    expect(coloredTrace({...redo,traceResult:{...result,objects:[{...target,rings:result.objects[1]!.rings}]}})!.objects[0]!.fillColor).toBe(target.fillColor);
    const base=createEmptyProject({name:'one',id:'one',widthMm:40,heightMm:40,appVersion:'0.3.0'});
    const {project}=applyArtworkCommit(base,{mode:'append',sourceId:'src',sourceName:'one',
      candidateRevisionId:'r1',objects:after.objects,sampledColors:after.objects.map(o=>o.fillColor),asset:result.asset});
    const digest=computeStitchInputDigest(project);
    const loaded=decodeProject(encodeProject(project)).project;
    expect(savedRegionEdits(loaded,'src')).toEqual(edited.regions);
    expect(computeStitchInputDigest(loaded)).toBe(digest);
    expect(loaded.embroidery.objects[0]!.parameters).toMatchObject({densityMm:0.31,angleDeg:55,flowBendDeg:-25});
    loaded.embroidery.objects[0]!.parameters.flowBendDeg=25;
    expect(computeStitchInputDigest(loaded)).not.toBe(digest);
  });
});
