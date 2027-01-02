import type { ImageTraceOptions } from './artwork.js';
import { labDistanceSq, rgbToLab, rgbToHex, type QuantizedImage, type RgbaImage } from './color.js';
import { createPathObject, type PathObject } from './design.js';
import { simplifyPolyline } from './geometry.js';
import { textureTracks, type TextureField } from './textureField.js';
import type { Vec2 } from './units.js';

// Project the continuous source colour on a line between two available
// threads. Penalize widely separated pairs to avoid grain on smooth skin.
function threadAt(p: number, threshold: number, image: RgbaImage, q: QuantizedImage, mixable:boolean[][]) {
  const index = q.labels[p]!;
  if (index < 0) return -1;
  const base = q.palette[index]!;
  const r = image.data[p*4]! - base.r;
  const g = image.data[p*4+1]! - base.g;
  const b = image.data[p*4+2]! - base.b;
  let best = r*r + g*g + b*b, choice = index;
  for (let j = 0; j < q.palette.length; j++) {
    if (j === index || !mixable[index]![j]) continue;
    const c = q.palette[j]!;
    const dr = c.r-base.r, dg = c.g-base.g, db = c.b-base.b;
    const length = dr*dr+dg*dg+db*db;
    if (length <= 1) continue;
    // Very distant spools make bright isolated stripes across otherwise
    // smooth shadows. Keep the nearest thread when no subtle mix exists.
    if (length > 125 ** 2) continue;
    const mix = Math.max(0, Math.min(1, (r*dr + g*dg + b*db)/length));
    const error = (r-mix*dr)**2 + (g-mix*dg)**2 + (b-mix*db)**2 + length*0.022;
    if (error < best) {
      best = error;
      // Anchor the threshold to palette order so crossing a Voronoi
      // boundary doesn't invert which thread owns a row.
      choice = (index < j ? threshold : 1-threshold) < mix ? j : index;
    }
  }
  return choice;
}

type Span = { start:number; end:number; color:number; protected:boolean };
type End = { row: number; along: number; point: Vec2; next?: number; interior?: Vec2[]; turn?: Vec2 };
type Layer = { ends: End[]; active: Map<number, number[]>; parent: number[] };

function root(parent: number[], id: number) {
  while (parent[id] !== id) {
    parent[id] = parent[parent[id]!]!;
    id = parent[id]!;
  }
  return id;
}

// Each span has two available ends. Link the nearest free ends on adjacent
// rows first, keeping each chain reversible. Reject cycles and same-row
// shortcuts. Expire candidates after five rows to bound the search.
function connectRow(layer: Layer, start: number, row: number, spacing: number,
  visible: (a: Vec2,b: Vec2,far:boolean) => boolean) {
  const {ends, active, parent} = layer;
  const candidates: {a: number; b: number; distance: number}[] = [];
  const limit = 2.15;
  for (const [key, bucket] of active) {
    const live = bucket.filter(id => ends[id]!.next === undefined && ends[id]!.row >= row-5);
    if (live.length) active.set(key, live);
    else active.delete(key);
  }
  for (let a = start; a < ends.length; a++) {
    const left = ends[a]!;
    const index = Math.floor(left.along / limit);
    for (let k = index-1; k <= index+1; k++) for (const b of active.get(k) ?? []) {
      const right = ends[b]!;
      const distance = Math.hypot(left.along-right.along, (row-right.row)*spacing);
      if (distance <= limit) candidates.push({a,b,distance});
    }
  }
  candidates.sort((a,b) => a.distance - b.distance);
  for (const {a,b,distance} of candidates) {
    const left = ends[a]!, right = ends[b]!;
    if (left.next !== undefined || right.next !== undefined) continue;
    const i = root(parent, a >> 1), j = root(parent, b >> 1);
    if (i === j || !visible(left.point, right.point, distance>1.38)) continue;
    left.next = b;
    right.next = a;
    parent[i] = j;
  }
  for (let id = start; id < ends.length; id++) {
    const end = ends[id]!;
    if (end.next !== undefined) continue;
    const key = Math.floor(end.along / limit);
    const bucket = active.get(key) ?? [];
    bucket.push(id);
    active.set(key, bucket);
  }
}

// A curved track has no common scan axis with its neighbours. Join remaining
// ends in physical space. As for straight rows, only join separate chains.
function connectTracks({ends,parent}:Layer, rows:number, visible:(a:Vec2,b:Vec2)=>boolean) {
  const limit=1.8, minimum=0.31;
  const cells=new Map<number,number[]>();
  const key=(x:number,y:number)=>y*65536+x;
  // Keep the short turn at the tip of a tuft, but don't lay a long
  // horizontal bar across several adjacent hairs.
  const axis=(id:number)=>{
    const linked=ends[id ^ 1]!, start=ends[id]!.point;
    const inner=ends[id & ~1]!.interior;
    const next=inner?.at(id%2 ? -1 : 0) ?? linked.point;
    const u=start.x-next.x, v=start.y-next.y, len=Math.hypot(u,v);
    return {x:u/len,y:v/len};
  };
  // Extend the shorter tip to meet its neighbour with a short return,
  // provided both legs stay within the same range of thread shades.
  function returnPoint(a:Vec2,b:Vec2,t:Vec2) {
    const dx=b.x-a.x,dy=b.y-a.y;
    const along=dx*t.x+dy*t.y, across=Math.abs(dx*t.y-dy*t.x);
    if (along<0.35 || across<minimum || across>0.67) return;
    const p={x:a.x+along*t.x,y:a.y+along*t.y};
    if (visible(a,p) && visible(p,b)) return p;
  }
  for (let a=0;a<ends.length;a++) {
    const left=ends[a]!;
    if (left.next!==undefined) continue;
    const {x,y}=left.point, u=Math.floor(x/limit), v=Math.floor(y/limit);
    const i=root(parent,a>>1);
    let best=-1, distance=limit, turn:Vec2|undefined;
    const t=axis(a);
    for (let k=v-1;k<=v+1;k++) for (let j=u-1;j<=u+1;j++) {
      for (const b of cells.get(key(j,k))??[]) {
        const right=ends[b]!;
        if (right.next!==undefined || right.row===left.row || root(parent,b>>1)===i) continue;
        const d=Math.hypot(x-right.point.x,y-right.point.y);
        if (d<minimum || d>=distance) continue;
        const dx=right.point.x-x, dy=right.point.y-y, s=axis(b);
        const cross=Math.max(Math.abs(t.x*dy-t.y*dx),Math.abs(s.x*dy-s.y*dx));
        if (d<=0.68 || cross<=Math.sin(Math.PI/12)*d) {
          if (!visible(left.point,right.point)) continue;
          turn=undefined;
        } else {
          const point=returnPoint(left.point,right.point,t) ?? returnPoint(right.point,left.point,s);
          if (!point) continue;
          turn=point;
        }
        best=b; distance=d;
      }
    }
    if (best>=0) {
      left.next=best;
      ends[best]!.next=a;
      if (turn) left.turn=ends[best]!.turn=turn;
      parent[i]=root(parent,best>>1);
    } else if (left.row>=rows) {
      // Only index curved ends. Unaffected raster rows keep their existing turns.
      const bucket=cells.get(key(u,v))??[];
      bucket.push(a);
      cells.set(key(u,v),bucket);
    }
  }
}

// Choose a thread per short tuft instead of following every glint.
// Adjacent rows sample different quantiles of the observed shades. This
// keeps both dark roots and light tips without inventing intermediate RGBs.
function strandSpans(samples:number[], step:number, row:number, light:number[], threshold:number,
  similarChroma:boolean[][]) {
  const spans:Span[]=[];
  const stride=Math.max(1,Math.floor(3.6/step));
  let start=0, count=Math.round(stride*(0.5+(row*3%7)/12));
  while (start<samples.length) {
    let end=start+count;
    if (samples.length-end<stride*0.5) end=samples.length;
    // Keep distinct coloured features (e.g. the iris) separate from the
    // surrounding fur even when the lightness of both fluctuates rapidly.
    const edge=Math.ceil(0.55/step);
    for (let i=start+edge;i<end && i+edge<=samples.length;i++) {
      if (similarChroma[samples[i-1]!]![samples[i]!]) continue;
      if (samples.slice(i,i+edge).every(c=>!similarChroma[samples[i-1]!]![c])) {
        end=i;
        break;
      }
    }
    const colors=samples.slice(start,end).sort((a,b)=>light[a]!-light[b]!);
    const color=colors[Math.floor(colors.length*(0.15+0.7*threshold))]!;
    const last=spans.at(-1);
    if (last?.color===color) last.end=(end-1)*step;
    else spans.push({start:start*step,end:(end-1)*step,color,protected:false});
    count=stride;
    start=end;
  }
  return spans;
}

// Offset the first landing on neighbouring long rows. Leave short chords
// and tight turns intact, and avoid a tiny final stitch at the other end.
function stagger(curve:Vec2[], row:number) {
  const points=[curve[0]!];
  for (let i=1;i<curve.length;i++) {
    const a=curve[i-1]!, b=curve[i]!, dx=b.x-a.x,dy=b.y-a.y;
    const length=Math.hypot(dx,dy);
    if (length>2.39) {
      const first=1.05+((row*3)%7)*0.21;
      const count=Math.ceil((length-first)/2.39);
      if (length-first>=0.8) for (let j=0;j<count;j++) {
        const t=(first+(length-first)*j/count)/length;
        points.push({x:a.x+dx*t,y:a.y+dy*t});
      }
    }
    points.push(b);
  }
  return points;
}

// Split only the chords that actually cut a transparent corner. Falling
// back to every original sample on a long row would produce tiny stitches.
function strandCurve(samples:Vec2[], row:number, clear:(a:Vec2,b:Vec2)=>boolean): Vec2[] {
  const reduced=simplifyPolyline(samples,0.07);
  if (reduced.length===samples.length || reduced.every((p,i)=>!i || clear(reduced[i-1]!,p))) {
    return stagger(reduced,row);
  }
  const mid=Math.floor(samples.length/2);
  return strandCurve(samples.slice(0,mid+1),row,clear).slice(0,-1)
    .concat(strandCurve(samples.slice(mid),row,clear));
}

function collectPaths(ends: End[], offset: Vec2) {
  const seen = new Uint8Array(ends.length / 2);
  const paths: Vec2[][] = [];
  for (let i = 0; i < ends.length; i++) {
    if (ends[i]!.next !== undefined || seen[i >> 1]) continue;
    const points: Vec2[] = [];
    let id: number | undefined = i;
    while (id !== undefined) {
      seen[id >> 1] = 1;
      const a = ends[id]!.point;
      const exit: End = ends[id ^ 1]!;
      const b = exit.point;
      points.push({x:a.x+offset.x, y:a.y+offset.y});
      const interior=ends[id & ~1]!.interior;
      if (interior) for (let i=0;i<interior.length;i++) {
        const p=interior[id%2 ? interior.length-1-i : i]!;
        points.push({x:p.x+offset.x,y:p.y+offset.y});
      }
      points.push({x:b.x+offset.x, y:b.y+offset.y});
      if (exit.turn) points.push({x:exit.turn.x+offset.x,y:exit.turn.y+offset.y});
      id = exit.next;
    }
    paths.push(points);
  }
  return paths;
}

// Traverse all source cells intersected by a turn, including diagonal
// corner contacts. A sampled midpoint test can miss a one-pixel notch.
export function visibleBridge(q:QuantizedImage, a:Vec2, b:Vec2, mm:number, allowed?: boolean[], selection?:Uint8Array) {
  const x0=a.x/mm, y0=a.y/mm, x1=b.x/mm, y1=b.y/mm;
  let x=Math.floor(x0), y=Math.floor(y0);
  const targetX=Math.floor(x1), targetY=Math.floor(y1);
  const dx=x1-x0, dy=y1-y0, sx=Math.sign(dx), sy=Math.sign(dy);
  const inside = (ix:number,iy:number) => {
    if (ix<0 || iy<0 || ix>=q.width || iy>=q.height) return false;
    const p=iy*q.width+ix, label=q.labels[p]!;
    return label>=0 && (!selection || !!selection[p]) && (!allowed || !!allowed[label]);
  };
  while (inside(x,y)) {
    if (x===targetX && y===targetY) return true;
    const tx=x===targetX ? Infinity : (x+(sx>0?1:0)-x0)/dx;
    const ty=y===targetY ? Infinity : (y+(sy>0?1:0)-y0)/dy;
    if(Math.abs(tx-ty)<1e-10 && (!inside(x+sx,y) || !inside(x,y+sy))) return false;
    if(tx<=ty) x+=sx;
    if(ty<=tx) y+=sy;
  }
  return false;
}

/** Generate open multi-row paths for continuous tone and texture. */
export function tonePaths({image,q,marks,options,assetId,mm,offset,field,warnings}: {
  image:RgbaImage; q:QuantizedImage; marks:Uint8Array; options:ImageTraceOptions;
  assetId:string; mm:number; offset:Vec2; field?:TextureField; warnings:string[];
}): {objects:PathObject[]} {
  const angleDeg = options.angleDeg ?? 0;
  const rad = angleDeg*Math.PI/180, cos = Math.cos(rad), sin = Math.sin(rad);
  const w = image.width*mm, h = image.height*mm;
  const across = Math.abs(w*cos)+Math.abs(h*sin);
  const down = Math.abs(w*sin)+Math.abs(h*cos);
  const spacing = 0.38 + (100-(options.detail??80))*0.0015;
  const step = Math.min(0.18,mm*0.65);
  const width = Math.ceil(across/step), rows = Math.ceil(down/spacing);
  if (width*rows > 12_000_000) throw new Error('连续色调采样过大，请缩小图案或改用结构照片。');
  const coord = (u:number,v:number) => ({x: w/2 + cos*u - sin*v, y:h/2 + sin*u + cos*v});
  const pixel = (x:number,y:number) => x<0 || y<0 || x>=w || y>=h ? -1 : Math.floor(y/mm)*image.width+Math.floor(x/mm);
  const labs = q.palette.map(rgbToLab);
  const light=labs.map(c=>c.l);
  const similarChroma=labs.map(a=>labs.map(b=>(a.a-b.a)**2+(a.b-b.b)**2<=18**2));
  // A turn may cross a neighbouring shade on a ramp, but never a
  // contrasting edge such as an iris against the white of an eye.
  const allowed = labs.map(a => labs.map(b => labDistanceSq(a,b) <= 27 * 27));
  const close = labs.map(a=>labs.map(b=>labDistanceSq(a,b)<=14*14));
  // A neutral shirt can be the nearest bright spool for a skin highlight.
  // Limit both chroma shift and perceived brightness before mixing.
  const mixable=labs.map(a=>labs.map(b=>Math.abs(a.l-b.l)<=22 &&
    (a.a-b.a)**2+(a.b-b.b)**2<=14*14));
  const layers: Layer[] = q.palette.map(() => ({ends:[], active:new Map(), parent:[]}));
  let total=0, trackCount=0;
  function charge(count:number) {
    total+=count;
    if (total>360000) throw new Error('连续色调针数过多，请缩小图案或减少颜色。');
  }
  let occupied: ((x:number,y:number)=>boolean) | undefined;
  const clear=(a:Vec2,b:Vec2)=>visibleBridge(q,a,b,mm,undefined,field?.selection);
  function addRow(row:number, path?:Vec2[]) {
    const v = (row+0.5)*spacing-down/2;
    const threshold = ((row*5)%8+0.5)/8;
    let spans:Span[]=[];
    const samples:number[]=[];
    for (let col=0; col<(path?.length??width); col++) {
      const u=path ? col*step : (col+0.5)*step-across/2;
      const x=path ? path[col]!.x : w/2+cos*u-sin*v;
      const y=path ? path[col]!.y : h/2+sin*u+cos*v;
      const p=!path && occupied?.(x,y) ? -1 : pixel(x,y);
      const color=p<0 ? -1 : threadAt(p,threshold,image,q,mixable);
      if (path) samples.push(color);
      // Two successive samples can graze opposite sides of a
      // transparent corner even with a sub-pixel stride. A separator
      // also prevents run suppression from reconnecting across the gap.
      const last=spans.at(-1);
      if (!path && last && last.color >= 0 && color >= 0 && sin !== 0 && cos !== 0 &&
          !visibleBridge(q,coord(last.end,v),{x,y},mm)) {
        spans.push({start:u,end:u,color:-1,protected:false});
        spans.push({start:u,end:u,color,protected:marks[p]===3});
      } else if (last && last.color===color) {
        last.end=u;
        if (marks[p]===3) last.protected=true;
      } else spans.push({start:u,end:u,color,protected:marks[p]===3});
    }
    const minRun = Math.max(path ? 1.4 : 0.38, (options.ignoreSpecksMm??1) * (options.thinLinesToStitches ? 0.52 : 0.82));
    if (path && spans.length>path.length*step*2 && !spans.some(s=>s.protected || s.color<0)
        && (spans.some((s,i)=>i>0 && !allowed[s.color]![spans[i-1]!.color]))) {
      spans=strandSpans(samples,step,row,light,threshold,similarChroma);
    }
    // At a shallow angle the pixel grid can alternate two neighbouring shades
    // many times along one strand. Hold nearby tones through short fluctuations.
    if (path) {
      const merged:Span[]=[];
      for (const span of spans) {
        const prev=merged.at(-1);
        if (prev && (prev.color===span.color ||
            (!span.protected && span.end-span.start<3.6 && close[prev.color]?.[span.color]))) {
          prev.end=span.end;
          prev.protected ||= span.protected;
        } else merged.push(span);
      }
      spans=merged;
    }
    // Suppress tiny fluctuations within the subject, never across transparency.
    for (let j=0;j<spans.length;j++) {
      const span=spans[j]!;
      if (span.color<0 || (span.end-span.start+step >= (span.protected ? 0.32 : minRun))) continue;
      const left=spans[j-1], right=spans[j+1];
      if (span.end-span.start >= 0.26 && left && right && left.color>=0 && right.color>=0 &&
          !allowed[span.color]![left.color] && !allowed[span.color]![right.color]) continue;
      if (left && left.color>=0 && (!right || right.color<0 || left.end-left.start > right.end-right.start)) span.color=left.color;
      else if (right && right.color>=0) span.color=right.color;
    }
    const starts = layers.map(layer => layer.ends.length);
    for (let j=0;j<spans.length;j++) {
      const s=spans[j]!;
      if (s.color<0) continue;
      while (spans[j+1]?.color===s.color) s.end=spans[++j]!.end;
      if (s.end-s.start < (options.mode==='fur' ? 0.32 : 0.18)) continue;
      // Avoid tiny stubs cut off by a texture row. Explicit raster angles
      // disable texture, so these fallback rows are always horizontal.
      if (s.end-s.start < 0.3 && (path || occupied?.(w/2+s.start-step,h/2+v)
          || occupied?.(w/2+s.end+step,h/2+v))) continue;
      const { ends, parent } = layers[s.color]!;
      if (path) {
        const samples=path.slice(Math.round(s.start/step),Math.round(s.end/step)+1);
        const curve=strandCurve(samples,row,clear);
        parent.push(parent.length);
        ends.push({row,along:s.start,point:curve[0]!,interior:curve.slice(1,-1)},
          {row,along:s.end,point:curve.at(-1)!});
        charge(curve.length);
      } else {
        parent.push(parent.length);
        const a=coord(s.start,v), b=coord(s.end,v);
        ends.push({row, along:s.start, point:a}, {row, along:s.end, point:b});
        charge(Math.ceil((s.end-s.start)/2.4)+1);
      }
    }
    if (!path) layers.forEach((layer, index) => {
      connectRow(layer, starts[index]!, row, spacing, (a,b,far) => {
        // A straight fallback turn must not bridge across a tuft.
        if (occupied) {
          const n=Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)/step);
          for (let k=1;k<n;k++) if (occupied(a.x+(b.x-a.x)*k/n,a.y+(b.y-a.y)*k/n)) return false;
        }
        return visibleBridge(q,a,b,mm,(far?close:allowed)[index]);
      });
    });
  }
  if (field) occupied=textureTracks(field,w,h,spacing,step,pixel,clear,path=>addRow(rows+trackCount++,path));
  if (options.followTexture && options.angleDeg===undefined && !occupied) {
    warnings.push('没有足够长且方向明确的纹理，已保留原针向。');
  }
  for (let row=0; row<rows; row++) addRow(row);
  const objects:PathObject[]=[];
  layers.forEach((layer,paletteIndex)=>{
    const {ends}=layer;
    if (!ends.length) return;
    if (occupied) connectTracks(layer,rows,
      (a,b)=>visibleBridge(q,a,b,mm,allowed[paletteIndex],field?.selection));
    const rings=collectPaths(ends,offset);
    const fillColor=rgbToHex(q.palette[paletteIndex]!);
    const object=createPathObject({name:'混线层 '+(paletteIndex+1),rings,fillColor,zOrder:objects.length,
      sourceRef:{kind:'raster-trace',assetId,paletteIndex,clusterColor:fillColor,
        rasterRecipe:{version:1,mode:'tone',angleDeg}}});
    object.openContours=true;
    objects.push(object);
  });
  const lightness=(obj:PathObject)=>obj.sourceRef.kind==='raster-trace' ? light[obj.sourceRef.paletteIndex] : 0;
  objects.sort((a,b)=>lightness(b)-lightness(a));
  objects.forEach((obj,i)=>{obj.zOrder=i;});
  return {objects};
}
