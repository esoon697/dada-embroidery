import type { ImageTraceOptions, TraceStroke } from './artwork.js';
import { buildEdgeBackgroundMask, detectBorderBackground, labDistanceSq, quantizeImage, rgbToLab, type QuantizedImage, type RgbaImage } from './color.js';
import { labelRegions, traceRegions, tracedRegionsToObjects } from './vision.js';
import { fitImageToCanvas } from './raster.js';
import { ringsArea, ringsPerimeter, rotatePoint, simplifyPolyline } from './geometry.js';
import type { Vec2 } from './units.js';
import { tonePaths, visibleBridge } from './tone.js';
import { faceDirections, textureField } from './textureField.js';
import { furProfiles, shapeFurField } from './fur.js';
import { furFeatures, type FeatureHint } from './furFeatures.js';
import { featurePalette } from './furPalette.js';
import { furPaths } from './furPaths.js';

/** Ignore antialiased logo edges. Detect rich gradients or dense screens. */
export function looksPhotographic({ width, height, data }: RgbaImage): boolean {
  const bins = new Set<number>();
  let varied = 0, sharp = 0, samples = 0;
  const stride = Math.max(1, Math.floor(Math.sqrt(width * height / 12000)));
  for (let y = 0; y < height; y += stride) for (let x = 0; x < width; x += stride) {
    const i = 4 * (y * width + x);
    if (data[i + 3]! < 128) continue;
    const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!;
    bins.add((r >> 3) * 1024 + (g >> 3) * 32 + (b >> 3));
    // A soft ramp may vary along just one axis. Test both without
    // counting transparent edges or isolated one-level rounding noise.
    const delta = (j: number) => data[j + 3]! < 128 ? 0 :
      Math.abs(r - data[j]!) + Math.abs(g - data[j + 1]!) + Math.abs(b - data[j + 2]!);
    const strength = Math.max(x ? delta(i - 4) : 0, y ? delta(i - 4 * width) : 0);
    if (strength >= 2) varied++;
    if (strength >= 64) sharp++;
    samples++;
  }
  // A dense screen pattern may only contain two colours. Treat it as
  // texture instead of dropping every dot as an isolated logo speck.
  return samples > 100 && ((bins.size >= 24 && varied > samples * 0.18) || sharp > samples * 0.65);
}

type Frame = { width: number; height: number; x: number; y: number; sourceWidth: number; sourceHeight: number };
type PhotoInput = {
  source: RgbaImage; frame: Frame; assetId: string; options: ImageTraceOptions;
  canvasWidthMm: number; canvasHeightMm: number; mode: 'portrait' | 'tone' | 'fur';
};

function projectStroke({source,frame}: PhotoInput, stroke:TraceStroke) {
  const radius=Math.max(0.6,stroke.radius*Math.min(frame.sourceWidth,frame.sourceHeight)*source.width/frame.width);
  const points=stroke.points.map(p=>({
    x:(p.x*frame.sourceWidth-frame.x)*source.width/frame.width,
    y:(p.y*frame.sourceHeight-frame.y)*source.height/frame.height,
  }));
  return {radius,points};
}

function brushMask(input: PhotoInput, texture=false) {
  const {source,options}=input;
  const {width:w, height:h} = source;
  const mask = new Uint8Array(w * h);
  for (const stroke of options.strokes ?? []) {
    // The texture selection must never restore an erased pixel or act as a detail mark.
    if (texture ? stroke.tool!=='texture' : !['erase','restore','protect'].includes(stroke.tool)) continue;
    const {radius,points}=projectStroke(input,stroke);
    const value = stroke.tool === 'erase' ? 1 : stroke.tool === 'restore' ? 2 : 3;
    let last: Vec2 | undefined;
    for (const {x:px,y:py} of points) {
      const start = last ?? { x: px, y: py };
      last = { x: px, y: py };
      const count = Math.max(1, Math.ceil(Math.hypot(start.x-px, start.y-py) / (radius * 0.5)));
      for (let k = 1; k <= count; k++) {
        const cx = start.x + (px - start.x) * k / count;
        const cy = start.y + (py - start.y) * k / count;
        for (let y = Math.max(0, Math.floor(cy-radius)); y < Math.min(h, cy+radius); y++) {
          const dx = Math.sqrt(Math.max(0, radius*radius - (y+0.5-cy)**2));
          const from = Math.max(0, Math.round(cx-dx)), to = Math.min(w, Math.round(cx+dx));
          if (from < to) mask.fill(value, y*w + from, y*w + to);
        }
      }
    }
  }
  return mask;
}

// Permit a gentle lighting gradient on a neutral backdrop. Expansion is
// border-connected, constrained in chroma, and stops at strong local edges.
export function photoSubject(source: RgbaImage, options: ImageTraceOptions,
  marks = new Uint8Array(source.width * source.height), warnings: string[] = []) {
  const { width:w, height:h, data } = source;
  const tolerance = options.backgroundTolerance;
  const bg = options.removeBackground ? detectBorderBackground(source, 8, tolerance) : null;
  const { mask, transparentPixels } = buildEdgeBackgroundMask(source, {background: bg, tolerance});
  if (options.removeBackground && !bg && transparentPixels === 0) warnings.push('背景颜色复杂，已保留背景。可在原图上擦除。');
  if (bg && !transparentPixels && tolerance > 0 && Math.max(bg.r,bg.g,bg.b)-Math.min(bg.r,bg.g,bg.b) < 14) {
    const queue = new Int32Array(w*h);
    let tail = 0;
    for (let p = 0; p < mask.length; p++) if (mask[p] && marks[p]! < 2) queue[tail++] = p;
    const visit = (i: number, p: number) => {
      if (mask[p] || marks[p]! >= 2) return;
      const j = p*4;
      const dr = data[j]! - bg.r, dg = data[j+1]! - bg.g, db = data[j+2]! - bg.b;
      if (Math.abs(dr+dg+db) > tolerance * 10 || Math.max(dr,dg,db)-Math.min(dr,dg,db) > tolerance) return;
      if (Math.abs(data[i]!-data[j]!) + Math.abs(data[i+1]!-data[j+1]!) + Math.abs(data[i+2]!-data[j+2]!) > tolerance * 2) return;
      mask[p] = 1;
      queue[tail++] = p;
    };
    for (let k = 0; k < tail; k++) {
      const p = queue[k]!, x = p%w;
      if (x > 0) visit(4*p, p-1);
      if (x+1 < w) visit(4*p, p+1);
      if (p >= w) visit(4*p, p-w);
      if (p+w < w*h) visit(4*p, p+w);
    }
    if (tail > w*h*0.94) {
      mask.fill(0);
      warnings.push('主体与背景颜色接近，已保留原图。请手动擦除背景。');
    }
  }
  const pixels = data.slice();
  for (let i = 0; i < mask.length; i++) {
    if (marks[i] === 1 || (mask[i] && marks[i]! < 2)) pixels[i*4+3] = 0;
  }
  return {width:w, height:h, data:pixels};
}

// Smooth low-contrast texture before palette training. No colour leaks from
// outside the subject or across a high-contrast feature.
function smooth({width:w,height:h,data}: RgbaImage, detail: number) {
  const out = data.slice();
  const range = (34 + (100-detail)*0.75)**2;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y*w+x, i = p*4;
    if (data[i+3]! <= 8) continue;
    const r=data[i]!, g=data[i+1]!, b=data[i+2]!;
    let sr=0, sg=0, sb=0, total=0;
    for (let v=Math.max(0,y-2); v<=Math.min(h-1,y+2); v++) for (let u=Math.max(0,x-2); u<=Math.min(w-1,x+2); u++) {
      const j=(v*w+u)*4;
      if (data[j+3]! <= 8) continue;
      const dr=data[j]!-r, dg=data[j+1]!-g, db=data[j+2]!-b;
      const weight=1 / ((1+((v-y)**2+(u-x)**2)*0.35)*(1+(dr*dr+dg*dg+db*db)/range)**2);
      sr+=weight*dr; sg+=weight*dg; sb+=weight*db; total+=weight;
    }
    out[i]=r+sr/total; out[i+1]=g+sg/total; out[i+2]=b+sb/total;
  }
  return {width:w,height:h,data:out};
}

// Keep palette training independent of local brush work. Reassign marked
// pixels from the original (with a bounded local luminance correction).
// A mark on a small feature must not recolour unrelated parts of the image.
function restoreDetail(source: RgbaImage, work: RgbaImage, image: QuantizedImage, marks: Uint8Array) {
  if (!marks.includes(3)) return;
  const { width, height, data } = source;
  const palette = image.palette.map(rgbToLab);
  const luminance = (i: number) => (data[i]! + 2 * data[i+1]! + data[i+2]!) / 4;
  for (let p = 0; p < marks.length; p++) {
    if (marks[p] !== 3 || image.labels[p]! < 0) continue;
    const x = p % width, y = Math.floor(p / width), i = 4 * p;
    let sum = 0, count = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
      const j = 4 * (p + dy * width + dx);
      if (data[j+3]! <= 8) continue;
      sum += luminance(j);
      count++;
    }
    const gain = Math.max(-22, Math.min(22, (luminance(i) - sum / count) * 0.55));
    for (let k = 0; k < 3; k++) work.data[i+k] = data[i+k]! + gain;
    const lab = rgbToLab({r:work.data[i]!, g:work.data[i+1]!, b:work.data[i+2]!});
    let best = Infinity;
    for (let j = 0; j < palette.length; j++) {
      const d = labDistanceSq(lab, palette[j]!);
      if (d < best) {
        image.labels[p] = j;
        best = d;
      }
    }
  }
}

// Reassign fragments to a real neighbour before polygonization. Transparent
// pixels never take part. Equal-area ties always flow to the lower component
// ID, so a pair cannot swap labels in one pass.
function consolidate(image: QuantizedImage, marks: Uint8Array, mm: number, options: ImageTraceOptions) {
  const {width:w, height:h, labels} = image;
  const labs = image.palette.map(rgbToLab);
  const contrast = labs.map(a => labs.map(b => Math.sqrt(labDistanceSq(a,b))));
  const minSpan = options.ignoreSpecksMm ?? 1;
  const detail = options.detail ?? 80;
  const area = Math.max(0.25, 0.55 + (100-detail)*0.055) * (options.thinLinesToStitches ? 0.65 : 1);
  // Local consensus only in weak-contrast texture. Protect ridges and
  // highlights before merging, including single-pixel high contrast lines.
  for (let pass=0; pass<(detail>90 ? 1 : 2); pass++) {
    const next=labels.slice();
    const counts=new Uint8Array(labs.length);
    for(let y=1;y<h-1;y++) for(let x=1;x<w-1;x++) {
      const p=y*w+x, own=labels[p]!;
      if (own<0 || marks[p]===3) continue;
      counts.fill(0);
      let winner=own, votes=0;
      for(let dy=-w;dy<=w;dy+=w) for(let dx=-1;dx<=1;dx++) {
        const color=labels[p+dy+dx]!;
        if (color<0) continue;
        const n=counts[color]!+1;
        counts[color]=n;
        if(n>votes) {winner=color; votes=n;}
      }
      if(winner!==own && votes>=5 && contrast[own]![winner]! < (options.thinLinesToStitches ? 20 : 24)) next[p]=winner;
    }
    labels.set(next);
  }
  let merged = 0;
  for (let pass=0; pass<4; pass++) {
    const {components,componentIds:ids} = labelRegions(image, {minAreaPx:1, maxComponents:180000});
    const perimeter = new Int32Array(components.length);
    const protectedIds = new Uint8Array(components.length);
    const neighbours = new Map<number, Map<number,number>>();
    const edge = (a:number,b:number) => {
      if (a === b) return;
      perimeter[a] = perimeter[a]! + 1;
      if (b < 0) return;
      const map = neighbours.get(a) ?? new Map<number, number>();
      map.set(b,(map.get(b) ?? 0)+1);
      neighbours.set(a,map);
    };
    for (let p=0; p<ids.length; p++) {
      const id=ids[p]!;
      if (id<0) continue;
      if (marks[p]===3) protectedIds[id]=1;
      const x=p%w;
      edge(id,x ? ids[p-1]! : -1); edge(id,x+1<w ? ids[p+1]! : -1);
      edge(id,p>=w ? ids[p-w]! : -1); edge(id,p+w<w*h ? ids[p+w]! : -1);
    }
    const target = new Int32Array(components.length).fill(-1);
    let changed = 0;
    for (const {id,bbox:b,pixelCount:n,paletteIndex:color} of components) {
      const span = Math.max(b.maxX-b.minX,b.maxY-b.minY)*mm;
      const size = n*mm*mm;
      if (protectedIds[id] && size>=0.08 && span>=0.35) continue;
      const width = 2*n*mm/perimeter[id]!;
      if (size>=area && span>=minSpan && width>=0.31) continue;
      let best=-1, score=0, minDelta=Infinity;
      for (const [other,shared] of neighbours.get(id) ?? []) {
        const candidate=components[other]!;
        const delta=contrast[color]![candidate.paletteIndex]!;
        minDelta=Math.min(minDelta,delta);
        if (candidate.pixelCount < n || (candidate.pixelCount===n && other>id)) continue;
        const weight=shared/(12+delta);
        if (weight>score) { score=weight; best=other; }
      }
      // Preserve small, contrasting features (e.g. catchlights and lip line).
      if (minDelta>=24 && size>=0.18 && span>=0.55 && minSpan<=1.5) continue;
      if (span>=Math.max(1.6,minSpan) && width>=0.19 && (minDelta>14 || options.thinLinesToStitches)) continue;
      if (best>=0 || (!neighbours.has(id) && span<minSpan)) {
        target[id]=best>=0 ? components[best]!.paletteIndex : -2;
        changed++;
      }
    }
    if (!changed) break;
    merged+=changed;
    for (let p=0; p<ids.length; p++) {
      const id=ids[p]!;
      if (id>=0 && target[id] !== -1) labels[p]=Math.max(-1,target[id]!);
    }
  }
  return merged;
}

// Follow the midpoint of each thin cross section. Split at forks or
// disjoint spans. Wider sections use parallel tracks at thread spacing.
function axisTracks(rings:Vec2[][], mm:number):Vec2[][] | undefined {
  const ring=rings[0]!;
  if (ring.length>1200 || rings.length>4) return;
  let x0=Infinity, x1=-Infinity, y0=Infinity, y1=-Infinity;
  for (const p of ring) { x0=Math.min(x0,p.x); x1=Math.max(x1,p.x); y0=Math.min(y0,p.y); y1=Math.max(y1,p.y); }
  const vertical = y1-y0 > x1-x0;
  const length = Math.max(x1-x0,y1-y0);
  if (length<0.42 || mm>0.6) return;
  const count = Math.max(2,Math.round(length/mm));
  type Track={low:number; high:number; mid:number; points:Vec2[]};
  const lines:Vec2[][]=[];
  let previous:Track[]=[];
  for (let i=0; i<count; i++) {
    const pos=(vertical?y0:x0)+(i+0.5)*length/count;
    const hits:number[]=[];
    for (const loop of rings) for (let j=0;j<loop.length;j++) {
      const a=loop[j]!, b=loop[(j+1)%loop.length]!;
      const u=vertical?a.y:a.x, v=vertical?b.y:b.x;
      if ((u>pos)===(v>pos)) continue;
      const t=(pos-u)/(v-u);
      hits.push(vertical?a.x+t*(b.x-a.x):a.y+t*(b.y-a.y));
    }
    hits.sort((a,b)=>a-b);
    const current:Track[]=[];
    for (let j=0;j+1<hits.length;j+=2) {
      const low=hits[j]!,high=hits[j+1]!;
      const width=high-low;
      if (width>2.6) return;
      const tracks=Math.max(1,Math.round(width/0.55));
      for(let k=0;k<tracks;k++) {
        const mid=low+(k+0.5)*width/tracks;
        let best=mm*2.15, match=-1;
        previous.forEach((prev,index)=>{
          const d=Math.abs(prev.mid-mid);
          const joint=(prev.mid+mid)/2;
          if (d<best && joint>=Math.max(low,prev.low) && joint<=Math.min(high,prev.high)) {
            best=d; match=index;
          }
        });
        const points=match===-1 ? [] : previous.splice(match,1)[0]!.points;
        if(!points.length) lines.push(points);
        points.push(vertical?{x:mid,y:pos}:{x:pos,y:mid});
        current.push({low,high,mid,points});
      }
    }
    previous=current;
  }
  const paths=lines.filter(line=>line.length>=2).map(line=>simplifyPolyline(line,Math.min(0.13,mm*0.49)));
  if (!paths.length || paths.length>10) return;
  const covered=paths.reduce((sum,line)=>sum+line.slice(1).reduce((n,p,i)=>
    n+Math.hypot(p.x-line[i]!.x,p.y-line[i]!.y),0),0);
  // A poor skeleton would drop too much coverage. Retain the editable
  // face and let preflight identify it for a manual width adjustment.
  return covered*0.5>=ringsArea(rings)*0.43 ? paths : undefined;
}

function featureLines(rings: Vec2[][], mm: number) {
  const direct = axisTracks(rings, mm);
  if (direct || rings[0]!.length > 160 || rings.length > 4 || mm > 0.6) return direct;
  // A diagonal stroke can look very wide when sampled along a canvas
  // axis. Retry at 45 degrees before falling back to an editable face.
  const pivot = rings[0]![0]!;
  const diagonal = rings.map(ring => ring.map(p => rotatePoint(p, pivot, 45)));
  return axisTracks(diagonal, mm)?.map(track => track.map(p => rotatePoint(p, pivot, -45)));
}

// Find an elongated, unbranched ribbon and verify both rails. An elongated
// bounding box alone would turn U-shapes and eyes with counters into columns.
function ribbon(rings: Vec2[][], area: number) {
  const ring = rings[0]!;
  if (rings.length !== 1 || ring.length > 420 || area < 3) return;
  const origin = ring[0]!;
  const far = (a: Vec2) => ring.reduce((b,c) =>
    (b.x-a.x)**2+(b.y-a.y)**2 > (c.x-a.x)**2+(c.y-a.y)**2 ? b : c);
  const a = far(origin), b = far(a);
  const length = Math.hypot(b.x-a.x,b.y-a.y);
  if (length < 4 || length*length < area*3.1) return;
  // Refine the diagonal by minimizing the transverse envelope.
  const diagonal = Math.atan2(b.y-a.y,b.x-a.x)*180/Math.PI;
  let height=Infinity, angle=0, left=0, right=0;
  let shape: Vec2[]=[];
  for (let d=-18; d<=18; d+=2) {
    const deg = (Math.round(diagonal+d)+180)%180;
    const points = ring.map(p=>rotatePoint(p,origin,-deg));
    const ys = points.map(p=>p.y);
    const h = Math.max(...ys)-Math.min(...ys);
    if (h>=height) continue;
    height=h;
    angle=deg;
    const xs=points.map(p=>p.x);
    left=Math.min(...xs); right=Math.max(...xs);
    shape=points;
  }
  if (height>5.5 || right-left<height*2.7 || area/(right-left)<0.95) return;
  const count = Math.max(5,Math.ceil((right-left)/0.5));
  const center: Vec2[]=[];
  let minWidthMm=Infinity, maxWidthMm=0;
  for (let j=0;j<count;j++) {
    const x = left+(right-left)*(j+0.5)/count;
    const ys:number[]=[];
    for (let i=0;i<shape.length;i++) {
      const p=shape[i]!, q=shape[(i+1)%shape.length]!;
      if ((p.x>x)!==(q.x>x)) ys.push(p.y+(q.y-p.y)*(x-p.x)/(q.x-p.x));
    }
    if (ys.length!==2) return;
    const width=Math.abs(ys[1]!-ys[0]!);
    if (width<0.58 && j>0 && j<count-1) return;
    minWidthMm=Math.min(minWidthMm,width);
    maxWidthMm=Math.max(maxWidthMm,width);
    center.push(rotatePoint({x,y:(ys[1]!+ys[0]!)/2},origin,angle));
  }
  return {angle, column:{minWidthMm,maxWidthMm,center:simplifyPolyline(center,0.12)}};
}

function direction(ring: Vec2[]) {
  let xx=0, xy=0, yy=0;
  for (let i=0; i<ring.length; i++) {
    const a=ring[i]!, b=ring[(i+1)%ring.length]!;
    const dx=b.x-a.x,dy=b.y-a.y;
    xx+=dx*dx; yy+=dy*dy; xy+=dx*dy;
  }
  return (Math.round(Math.atan2(2*xy,xx-yy)*90/Math.PI/5)*5+180)%180;
}

export function tracePhoto(input: PhotoInput) {
  const {source,options,canvasWidthMm,canvasHeightMm,assetId,mode}=input;
  const fit=fitImageToCanvas(source.width,source.height,canvasWidthMm,canvasHeightMm,options.marginMm);
  const mm=fit.mmPerPixel * options.scalePercent/100;
  const offsetMm = {x:(canvasWidthMm-source.width*mm)/2,y:(canvasHeightMm-source.height*mm)/2};
  const warnings:string[]=[];
  const timings:Record<string,number>={};
  let start=performance.now();
  function stage(key:string) { const now=performance.now(); timings[key]=Math.round(now-start); start=now; }
  const marks=brushMask(input);
  const masked=photoSubject(source,options,marks,warnings);
  stage('mask');
  const fur=mode==='fur' ? furProfiles[options.furStyle ?? 'long'] : undefined;
  const follow=!!fur || (options.followTexture && options.angleDeg===undefined);
  let selection=follow && options.strokes?.some(s=>s.tool==='texture') ? brushMask(input,true) : undefined;
  // Only an explicit detail brush requests the old photo raster.
  if (fur && marks.includes(3)) {
    selection ??= new Uint8Array(marks.length).fill(1);
    for (let p=0; p<marks.length; p++) if (marks[p]===3) selection[p]=0;
  }
  const guides=follow ? options.strokes?.filter(s=>s.tool==='guide' && s.points.length>1).map(s=>projectStroke(input,s)) : undefined;
  const growth=fur ? options.strokes?.filter(s=>s.tool==='growth' && s.points.length>1).map(s=>projectStroke(input,s)) : undefined;
  const hints:FeatureHint[]=[];
  if (fur) for (const stroke of options.strokes ?? []) {
    if ((stroke.tool!=='eye' && stroke.tool!=='nose') || !stroke.points.length) continue;
    const {points:[p],radius}=projectStroke(input,stroke);
    if (p.x<0 || p.y<0 || p.x>=source.width || p.y>=source.height ||
        masked.data[4*(Math.floor(p.y)*source.width+Math.floor(p.x))+3]<=8) {
      warnings.push('眼鼻中心位于裁剪外或禁绣区，已跳过该标记。');
      continue;
    }
    if (hints.length>=16) throw new Error('单次眼鼻标记过多，请分开处理多只宠物。');
    hints.push({kind:stroke.tool,center:{x:p.x*mm,y:p.y*mm},radius:radius*mm});
  }
  let field=follow ? textureField(masked,mm,selection,guides) : undefined;
  if (follow) stage('texture');
  const work=smooth(masked,options.detail ?? 80);
  stage('smooth');
  let quantized=quantizeImage(work,{maxColors:options.maxColors,removeBackground:false,sampleBudget:48000,sampleStride:1,stratified:true,attempts:3});
  let features:ReturnType<typeof furFeatures>|undefined;
  let active=hints;
  // A rejected mark must not rotate the face, colour the coat or turn
  // a flat image into fur. Retry only when the set of valid marks shrinks.
  while (active.length) {
    const q={...quantized,palette:quantized.palette.slice(),labels:quantized.labels.slice(),counts:quantized.counts.slice()};
    featurePalette(masked,work,q,mm,active);
    const result=furFeatures({image:masked,q,mm,hints:active,clear:(a,b)=>visibleBridge(q,a,b,mm)});
    if (result.accepted.length===active.length) {
      features=result;
      quantized=q;
      break;
    }
    active=result.accepted;
  }
  if (active.length<hints.length) warnings.push((hints.length-active.length)+
    ' 处眼鼻标记重叠、太小或轮廓不清，已跳过。请调整标记范围。');
  restoreDetail(masked,work,quantized,marks);
  stage('palette');
  if (mode==='tone' || mode==='fur') {
    if (!field && (growth?.length || active.length)) {
      field={x:new Float32Array(marks.length),y:new Float32Array(marks.length),selection};
    }
    const axis=fur && field ? shapeFurField(field,masked,mm,active,growth) : undefined;
    const whiskers=fur ? options.strokes?.filter(s=>s.tool==='whisker').map(s=>projectStroke(input,s).points) : undefined;
    const shared={image:work,q:quantized,marks,options,assetId,mm,offset:offsetMm,field,warnings};
    const result=fur ? furPaths({...shared,profile:fur,whiskers,direction:axis,features})
      : {...tonePaths(shared),furAnalysis:undefined};
    stage('coverage');
    if (!result.objects.length) warnings.push('没有足够长的针行。请放大图案或调整蒙版。');
    return {...result,warnings,merged:0,timings};
  }
  const merged=consolidate(quantized,marks,mm,options);
  stage('merge');
  let directions: ReturnType<typeof faceDirections> = [];
  const regions=traceRegions(quantized,{mmPerPixel:mm,offsetMm,minAreaPx:1,maxComponents:6000,sharedBoundaries:true,
    onLabeling:field ? labels=>{ directions=faceDirections(field,labels,mm); } : undefined,
    simplifyTolerancePx:0.35 + (100-(options.detail??80))*0.009});
  const objects=tracedRegionsToObjects(regions,{assetId,startZOrder:0});
  let adjusted=0;
  objects.forEach((obj,i)=>{
    const area=ringsArea(obj.rings);
    const width=2*area/ringsPerimeter(obj.rings);
    const ring=obj.rings[0]!;
    const line=width<0.8 ? featureLines(obj.rings,mm) : undefined;
    if (line) { obj.openContours=true; obj.rings=line; }
    const satin=!line && options.angleDeg===undefined && width<4.2 ? ribbon(obj.rings,area) : undefined;
    const topology=regions[i]!.topology;
    const flow=topology && !line && !satin ? directions[topology.face] : undefined;
    if (flow) adjusted++;
    obj.name=(line?'特征线 ':satin?'缎面柱 ':'明暗面 ')+(i+1);
    obj.sourceRef.rasterRecipe={mode,angleDeg:options.angleDeg ?? satin?.angle ?? direction(ring),...flow,version:2,
      topology, technique:line?'running':satin?'satin':'tatami',
      ...(satin ? {column:satin.column,spacingMm:0.38} : {})};
  });
  if (follow && !adjusted) warnings.push('没有方向明确的填针分区，已保留原针向。可试用连续色调沿局部纹理走线。');
  // These faces partition a single image. Group them before assigning design
  // z-order so nested bounding boxes do not cause unnecessary colour changes.
  objects.sort((a,b)=>a.fillColor<b.fillColor?-1:a.fillColor>b.fillColor?1:0);
  objects.forEach((o,i)=>{o.zOrder=i;});
  stage('trace');
  if (!objects.length) warnings.push('未得到可绣区域，请保留背景或减小杂点过滤尺寸。');
  return {objects,warnings,merged,timings};
}
