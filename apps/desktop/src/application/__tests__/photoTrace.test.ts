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

describe('optional texture-guided photo stitches',()=>{
  const vertical = picture(x=>[100+35*Math.cos(x*0.85),80,45]);
  const enabled={mode:'tone' as const,followTexture:true,maxColors:3};
  const paths=(result:ReturnType<typeof trace>)=>result.objects.flatMap(o=>o.rings);

  function aligned(result:ReturnType<typeof trace>, tangent:(x:number,y:number)=>number|undefined) {
    let length=0, matched=0;
    for (const ring of paths(result)) for (let i=1;i<ring.length;i++) {
      const a=ring[i-1]!, b=ring[i]!, dx=b.x-a.x,dy=b.y-a.y;
      const angle=tangent((a.x+b.x)/2,(a.y+b.y)/2);
      const d=Math.hypot(dx,dy);
      if (angle===undefined || d<0.7) continue;
      length+=d;
      if (Math.abs(dx*Math.cos(angle)+dy*Math.sin(angle))>d*Math.cos(Math.PI/12)) matched+=d;
    }
    expect(length).toBeGreaterThan(70);
    return matched/length;
  }

  it('uses the tangent on both sides of a change in direction and keeps the switch opt-in',()=>{
    const strands=picture((x,y)=>{
      const v=120+30*Math.cos((x<60?x:y)*0.85);
      return [v,v,v];
    });
    const result=trace(strands,enabled);
    expect(aligned(result,x=>x<18?Math.PI/2:undefined)).toBeGreaterThan(0.9);
    expect(aligned(result,x=>x>22?0:undefined)).toBeGreaterThan(0.9);
    expect(paths(trace(strands,enabled))).toEqual(paths(result));
    const original=trace(strands,{mode:'tone',maxColors:3});
    expect(paths(trace(strands,{...enabled,followTexture:false}))).toEqual(paths(original));
    expect(normalizeTraceOptions({followTexture:false})).not.toHaveProperty('followTexture');
    expect(normalizeTraceOptions({followTexture:true,angleDeg:0})).not.toHaveProperty('followTexture');
    expect(paths(trace(strands,{...enabled,angleDeg:0}))).toEqual(paths(original));
  });

  it('follows a curved strand through both slopes and leaves erased areas free of stitches',()=>{
    const curve=picture((x,y)=>{
      const v=110+32*Math.sin((y-14*Math.sin(x/17.5))*0.85);
      return [v,v,v];
    });
    const tangent=(x:number)=>Math.atan(0.8*Math.cos((x-5)*4/17.5));
    const plain=trace(curve,{...enabled,followTexture:false});
    const guided=trace(curve,enabled);
    expect(aligned(guided,tangent)).toBeGreaterThan(aligned(plain,tangent)+0.35);
    const erased=trace(curve,{...enabled,strokes:[stroke('erase')]});
    for (const ring of paths(erased)) for (let i=1;i<ring.length;i++) {
      const a=ring[i-1]!, b=ring[i]!;
      const dx=b.x-a.x,dy=b.y-a.y;
      const t=Math.max(0,Math.min(1,((20-a.x)*dx+(20-a.y)*dy)/(dx*dx+dy*dy)));
      expect(Math.hypot(a.x+dx*t-20,a.y+dy*t-20)).toBeGreaterThan(2.7);
    }
  });

  it('handles fur radiating around a transparent centre across the angle wrap',()=>{
    const radial=picture((x,y)=>{
      const r=Math.hypot(x-60,y-60);
      if (r<18 || r>56) return;
      const v=118+35*Math.cos(36*Math.atan2(y-60,x-60));
      return [v+15,v,v-25];
    });
    const result=trace(radial,enabled);
    expect(aligned(result,(x,y)=>Math.atan2(y-20,x-20))).toBeGreaterThan(0.75);
    for (const ring of paths(result)) for (let i=1;i<ring.length;i++) {
      const a=ring[i-1]!, b=ring[i]!;
      expect(Math.hypot((a.x+b.x)/2-20,(a.y+b.y)/2-20)).toBeGreaterThan(4.05);
    }
  });

  it('uses a separate selection in uncropped source coordinates, even over an eraser stroke',()=>{
    const pick:TraceStroke={tool:'texture',radius:0.14,points:[{x:0.35,y:0.15},{x:0.35,y:0.85}]};
    const crop={x:0.25,y:0,width:0.5,height:1};
    const strokes=[stroke('erase'),pick];
    const selected=trace(vertical,{...enabled,crop,strokes});
    expect(selected.options.strokes).toEqual(strokes);
    expect(aligned(selected,x=>x<18?Math.PI/2:undefined)).toBeGreaterThan(0.8);
    expect(paths(trace(vertical,{...enabled,crop,strokes:strokes.slice().reverse()}))).toEqual(paths(selected));
    const off={...enabled,crop,followTexture:false};
    const plain=trace(vertical,{...off,strokes:[stroke('erase')]});
    expect(paths(trace(vertical,{...off,strokes}))).toEqual(paths(plain));
    // The row spans on the other side must be identical. Their reversible
    // connections may change when a chain on the left is split.
    const far=(result:ReturnType<typeof trace>)=>paths(result).flatMap(ring=>ring.slice(1).flatMap((b,i)=>{
      const a=ring[i]!;
      return Math.min(a.x,b.x)>23 && a.y===b.y ? [[a.y,Math.min(a.x,b.x),Math.max(a.x,b.x)].join(',')] : [];
    })).sort();
    expect(far(plain).length).toBeGreaterThan(40);
    expect(far(selected)).toEqual(far(plain));
  });

  it('leaves smooth ramps, transparency boundaries and non-photo modes alone',()=>{
    const ramp=picture((x,y)=>x>35&&x<55&&y>35&&y<55 ? undefined : [x*2,50,80]);
    for (const mode of ['portrait','tone','flat','legacy'] as const) {
      const opts={mode,maxColors:3};
      const result=trace(ramp,{...opts,followTexture:true});
      expect(paths(result)).toEqual(paths(trace(ramp,opts)));
      if (mode==='tone'||mode==='portrait') expect(result.warnings.join('')).toContain('保留原针向');
    }
  });

  it('lets a hand guide steer pale, textureless fur without repainting a mask or the opposite cheek',()=>{
    const pale=picture(()=>[232,225,222]);
    const guide:TraceStroke={tool:'guide',radius:0.18,points:[{x:0.28,y:0.05},{x:0.28,y:0.95}]};
    const pick:TraceStroke={tool:'texture',radius:0.14,points:[{x:0.28,y:0.1},{x:0.28,y:0.5}]};
    const opts={...enabled,strokes:[pick,guide]};
    const guided=trace(pale,opts);
    expect(aligned(guided,(x,y)=>x>11 && x<16 && y<19 ? Math.PI/2 : undefined)).toBeGreaterThan(0.94);
    expect(aligned(guided,(_,y)=>y>26 ? 0 : undefined)).toBeGreaterThan(0.94);
    expect(aligned(guided,x=>x>23 ? 0 : undefined)).toBeGreaterThan(0.94);
    expect(paths(trace(pale,{...opts,followTexture:false}))).toEqual(paths(trace(pale,enabled)));
    const erased=trace(pale,{...enabled,strokes:[{...guide,tool:'erase'},guide]});
    expect(paths(erased)).toEqual(paths(trace(pale,{...enabled,strokes:[{...guide,tool:'erase'}]})));
    const tap=trace(pale,{...enabled,strokes:[stroke('guide')]});
    expect(tap.warnings.join('')).toContain('保留原针向');
  });

  it('steers a curved guide against visible stripes and staggers landings on long parallel rows',()=>{
    const bend:TraceStroke={tool:'guide',radius:0.15,points:[
      {x:0.05,y:0.5},{x:0.29,y:0.35},{x:0.5,y:0.31},{x:0.71,y:0.35},{x:0.95,y:0.5},
    ]};
    const result=trace(vertical,{...enabled,strokes:[bend]});
    expect(aligned(result,(x,y)=>x<13 && Math.abs(y-20+(x-6.5)*0.625)<2 ? -Math.atan(0.625) : undefined)).toBeGreaterThan(0.9);
    expect(aligned(result,(x,y)=>x>27 && Math.abs(y-20-(x-33.5)*0.625)<2 ? Math.atan(0.625) : undefined)).toBeGreaterThan(0.9);
    const landings=paths(trace(vertical,enabled)).flat().filter(p=>p.y>5.6 && p.y<7.6);
    expect(new Set(landings.map(p=>p.y.toFixed(1))).size).toBeGreaterThan(4);
  });

  it('fits a bend to an editable region without replacing its boundaries or overriding an explicit angle',()=>{
    const strands=picture((x,y)=>{
      if (y<20 || y>98) return;
      const v=130+9*Math.sin((y+0.004*(x-60)**2)*0.85);
      return [v,v,v];
    });
    const opts={mode:'portrait' as const,maxColors:2,detail:45,ignoreSpecksMm:10};
    const plain=trace(strands,opts);
    const guided=trace(strands,{...opts,followTexture:true});
    expect(paths(guided)).toEqual(paths(plain));
    expect(guided.objects.some(o=>(o.sourceRef.rasterRecipe?.flowBendDeg??0)>5)).toBe(true);
    const fixed=trace(strands,{...opts,followTexture:true,angleDeg:55});
    expect(fixed.objects.every(o=>o.sourceRef.rasterRecipe?.angleDeg===55 && !o.sourceRef.rasterRecipe.flowBendDeg)).toBe(true);
  });
});

describe('animal fur digitizing',()=>{
  const coat=picture(x=>{
    const v=140+30*Math.sin(x*0.88);
    return [v,v-25,v-40];
  });
  const options={mode:'fur' as const,maxColors:4,detail:95};
  function segments(result:ReturnType<typeof trace>) {
    return result.objects.flatMap(o=>o.rings.flatMap(ring=>ring.slice(1).map((b,i)=>{
      const a=ring[i], dx=b.x-a.x,dy=b.y-a.y;
      return {a,b,dx,dy,length:Math.hypot(dx,dy)};
    })));
  }

  it('uses physical stitch lengths, curvature and density per style, repeatably',()=>{
    const run=(furStyle:ImageTraceOptions['furStyle'],furDensity=100)=>segments(trace(coat,{...options,furStyle,furDensity}));
    const short=run('short'), long=run('long'), curls=run('curly'), plush=run('plush');
    const mean=(s:typeof long)=>s.reduce((sum,p)=>sum+p.length,0)/s.length;
    const deflection=(s:typeof long)=>s.filter(p=>p.length>0.85).reduce((sum,p)=>sum+Math.abs(p.dx),0);
    expect(mean(long)).toBeGreaterThan(mean(short)*1.25);
    expect(long.some(p=>p.length>3)).toBe(true);
    expect(mean(short)).toBeGreaterThan(mean(plush));
    expect(deflection(curls)).toBeGreaterThan(deflection(short)*2);
    expect(run('short',115).length).toBeGreaterThan(run('short',75).length);
    expect(run('long')).toEqual(long);
    for (const group of [short,long,curls,plush]) {
      expect(group.every(s=>s.length>=0.3 && s.length<=3.85)).toBe(true);
    }
  });

  it('confines the fur field to its mask and leaves protected eye details in raster rows',()=>{
    const pick:TraceStroke={tool:'texture',radius:0.23,points:[{x:0.5,y:0.1},{x:0.5,y:0.9}]};
    // Measure above the raster connector limit (2.15 mm). A vertical
    // connector in a horizontal raster is not a hair.
    const pale=picture(()=>[215,190,157]);
    const guide:TraceStroke={...pick,tool:'guide',radius:0.3};
    const parts=segments(trace(pale,{...options,strokes:[pick,guide,stroke('protect')]})).filter(p=>p.length>2.15);
    const vertical=parts.filter(s=>Math.abs(s.dy)>0.9*s.length);
    expect(vertical.length).toBeGreaterThan(30);
    expect(vertical.every(({a,b})=>[a,b].every(p=>p.x>12.8 && p.x<27.2))).toBe(true);
    const eye=parts.filter(({a,b})=>Math.hypot((a.x+b.x)/2-20,(a.y+b.y)/2-20)<2);
    expect(eye.length).toBeGreaterThan(0);
    expect(eye.every(p=>Math.abs(p.dy)<0.001)).toBe(true);
  });

  it('overlaps related shades on a guided ramp but leaves a sharp contrast edge intact',()=>{
    const guide:TraceStroke={tool:'guide',radius:0.3,points:[{x:0.5,y:0},{x:0.5,y:1}]};
    const changes=(value:number)=>{
      const result=trace(picture((_,y)=>y<60?[95,80,70]:[value,value-15,value-25]),
        {...options,strokes:[guide],maxColors:2});
      expect(result.objects).toHaveLength(2);
      expect(result.analysis?.fur?.tracks).toBeGreaterThan(0);
      expect(!!result.analysis?.fur?.blendedTips).toBe(value===145);
      const limits=result.objects.map(o=>o.rings.flat().filter(p=>Math.abs(p.x-20)<3).map(p=>p.y));
      return Math.max(...limits[0])-Math.min(...limits[1]);
    };
    expect(changes(145)).toBeGreaterThan(0.35);
    expect(changes(225)).toBeLessThanOrEqual(0);
  });

  it('clips single-pass whiskers to the crop and splits them at erasures, even outside the fur selection',()=>{
    const whisker:TraceStroke={tool:'whisker',radius:0.002,points:[{x:0,y:0.5},{x:1,y:0.5}]};
    const strokes=[stroke('erase'),{...stroke('texture'),points:[{x:0.5,y:0.1}]},whisker];
    const crop={x:0.25,y:0,width:0.5,height:1};
    const result=trace(coat,{...options,crop,strokes});
    expect(result.analysis?.fur?.whiskerRuns).toBe(2);
    const last=result.objects.at(-1)!;
    expect(last).toMatchObject({name:expect.stringContaining('胡须'),openContours:true,
      sourceRef:{rasterRecipe:{mode:'fur',technique:'running'}}});
    expect(last.rings).toHaveLength(2);
    expect(last.rings[0].every(p=>p.x>=12.5 && p.x<17.1)).toBe(true);
    expect(last.rings[1].every(p=>p.x>22.9 && p.x<=27.5)).toBe(true);
    const plain={mode:'tone' as const,crop};
    expect(segments(trace(coat,{...plain,strokes}))).toEqual(segments(trace(coat,{...plain,strokes:[stroke('erase')]})));
    const base=createEmptyProject({name:'pet',id:'pet',widthMm:40,heightMm:40,appVersion:'0.5.0'});
    const {project}=applyArtworkCommit(base,{mode:'append',sourceId:'src',sourceName:'coat',
      candidateRevisionId:'r1',objects:result.objects,sampledColors:result.palette,asset:result.asset});
    expect(project.embroidery.objects.at(-1)).toMatchObject({stitchType:'running',
      parameters:{underlay:'none',continuousFill:true,runningStitchLengthMm:1.85}});
    expect(computeStitchInputDigest(decodeProject(encodeProject(project)).project)).toEqual(computeStitchInputDigest(project));
    expect(runQualityChecks(project).checks.find(c=>c.id==='coverage')?.status).toBe('info');
  });

  it('bounds imported parameters, ignores inactive brushes and reports missing texture',()=>{
    const input=normalizeTraceOptions({...options,angleDeg:0,furDensity:200,furStyle:'invalid' as never});
    expect(input).toMatchObject({mode:'fur',furStyle:'long',furDensity:115});
    expect(input).not.toHaveProperty('angleDeg');
    expect(normalizeTraceOptions({...input,mode:'flat'})).not.toHaveProperty('furStyle');
    const flat=picture(()=>[118,97,62]);
    const plain=trace(flat,options);
    expect(plain.warnings.join('')).toContain('毛向引导');
    expect(segments(plain)).toEqual(segments(trace(flat,{...options,mode:'tone'})));
    expect(trace(flat,{...options,strokes:[stroke('whisker')]}).warnings.join('')).toContain('胡须太短');
    expect(trace(picture(()=>undefined),options).objects).toHaveLength(0);
  });

  const head=picture((x,y)=>{
    for (const cx of [36,84]) {
      const d=Math.hypot((x-cx)/10,(y-42)/8);
      if (d>=1) continue;
      if (Math.hypot(x-cx+2,y-40)<1.9) return [252,248,213];
      return d<0.44 || d>0.86 ? [18,13,16] : [161,100,47];
    }
    if (Math.hypot((x-60)/10,(y-78)/8)<1) {
      return Math.hypot(Math.abs(x-60)-4,y-78)<2.5 ? [28,20,20] : [173,107,103];
    }
    return [174+15*Math.cos(x),152+14*Math.cos(y),100];
  });
  const marks:TraceStroke[]=[
    {...stroke('eye'),points:[{x:0.3,y:0.35}]},{...stroke('eye'),points:[{x:0.7,y:0.35}]},
    {...stroke('nose'),points:[{x:0.5,y:0.65}]},
    {...stroke('growth'),points:[{x:0.5,y:0.5},{x:0.5,y:0.1}]},
    {...stroke('whisker'),points:[{x:0.55,y:0.75},{x:0.87,y:0.85}]},
  ];
  const face={...options,maxColors:8,strokes:marks};

  it('projects feature circles from the original crop and emits real ordered versioned paths',()=>{
    const crop={x:0.15,y:0.1,width:0.7,height:0.8};
    const result=trace(head,{...face,crop});
    expect(result.options.strokes).toEqual(marks);
    expect(result.palette.length).toBeLessThanOrEqual(8);
    const features=result.objects.filter(o=>o.name.startsWith('瞳孔'));
    expect(features.flatMap(o=>o.rings)).toHaveLength(2);
    const centres=features.flatMap(o=>o.rings).map(r=>r.reduce((n,p)=>n+p.x/r.length,0)).sort((a,b)=>a-b);
    // The 96 px tall crop is fitted to the 30 mm usable height.
    expect(Math.abs(centres[0]-12.5)).toBeLessThan(0.7);
    expect(Math.abs(centres[1]-27.5)).toBeLessThan(0.7);
    expect(result.objects.some(o=>o.name.startsWith('鼻孔'))).toBe(true);
    expect(result.objects.find(o=>o.name.startsWith('眼睑'))!.zOrder).toBeGreaterThan(features[0].zOrder);
    expect(result.objects.at(-1)).toMatchObject({openContours:true,
      sourceRef:{rasterRecipe:{version:3,mode:'fur',technique:'running',furPass:'whisker'}}});
    expect(features[0]).toMatchObject({openContours:true,sourceRef:{rasterRecipe:{version:3,furPass:'feature'}}});
    expect(segments(trace(head,{...face,crop}))).toEqual(segments(result));
  });

  it('excludes erased eyes and limits duplicate or rejected marks to a warning',()=>{
    const base=trace(head,face);
    const extra=trace(head,{...face,strokes:[...marks,marks[0],{...marks[1],radius:0.003}]});
    expect(extra.warnings.join('')).toContain('2 处眼鼻');
    expect(extra.palette).toEqual(base.palette);
    expect(segments(extra)).toEqual(segments(base));
    const erase:TraceStroke={...marks[0],tool:'erase',radius:0.035};
    const result=trace(head,{...face,strokes:[erase,...marks]});
    expect(result.warnings.join('')).toContain('禁绣区');
    expect(result.objects.filter(o=>o.name.startsWith('瞳孔')).flatMap(o=>o.rings)).toHaveLength(1);
    expect(segments(result).every(({a,b})=>[a,b].every(p=>Math.hypot(p.x-14,p.y-15.5)>0.84))).toBe(true);
    const blank=picture(()=>[120,90,55]);
    const rejected=trace(blank,{...face,strokes:marks.slice(0,3)});
    expect(rejected.analysis?.fur?.tracks).toBe(0);
    expect(segments(rejected)).toEqual(segments(trace(blank,options)));
  });

  it('does not turn protection into an organ or apply fur-only brushes to other methods',()=>{
    const protectedOnly=trace(head,{...face,strokes:[{...marks[0],tool:'protect'}]});
    expect(protectedOnly.analysis?.fur?.featureLayers).toBe(0);
    for (const mode of ['tone','portrait','auto'] as const) {
      const marked=trace(head,{...face,mode});
      const original=trace(head,{...face,mode,strokes:[]});
      expect(marked.analysis?.mode).toBe(original.analysis?.mode);
      expect(marked.palette).toEqual(original.palette);
      expect(segments(marked)).toEqual(segments(original));
    }
  });

  it('keeps every style and its turns out of an erased channel',()=>{
    const erase:TraceStroke={tool:'erase',radius:0.035,points:[{x:0.5,y:0},{x:0.5,y:1}]};
    for (const furStyle of ['short','long','curly','plush'] as const) {
      const result=trace(coat,{...options,furStyle,strokes:[erase]});
      const paths=segments(result);
      expect(paths.length).toBeGreaterThan(100);
      expect(paths.every(({a,b})=>Math.max(a.x,b.x)<=19.01 || Math.min(a.x,b.x)>=20.99)).toBe(true);
    }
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
