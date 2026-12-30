import type { ImageTraceOptions } from './artwork.js';
import { labDistanceSq, rgbToLab, rgbToHex, type QuantizedImage, type RgbaImage } from './color.js';
import { createPathObject, type PathObject } from './design.js';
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
type End = { row: number; along: number; point: Vec2; next?: number };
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
      points.push({x:a.x+offset.x, y:a.y+offset.y}, {x:b.x+offset.x, y:b.y+offset.y});
      id = exit.next;
    }
    paths.push(points);
  }
  return paths;
}

// Traverse all source cells intersected by a turn, including diagonal
// corner contacts. A sampled midpoint test can miss a one-pixel notch.
function visibleBridge(q:QuantizedImage, a:Vec2, b:Vec2, mm:number, allowed?: boolean[]) {
  const x0=a.x/mm, y0=a.y/mm, x1=b.x/mm, y1=b.y/mm;
  let x=Math.floor(x0), y=Math.floor(y0);
  const targetX=Math.floor(x1), targetY=Math.floor(y1);
  const dx=x1-x0, dy=y1-y0, sx=Math.sign(dx), sy=Math.sign(dy);
  const inside = (ix:number,iy:number) => {
    if (ix<0 || iy<0 || ix>=q.width || iy>=q.height) return false;
    const label = q.labels[iy*q.width+ix]!;
    return label>=0 && (!allowed || !!allowed[label]);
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

/** Generate open multi-row paths, never a polygon per dithered sample.
 * One row owns each location, even when two spools share a tonal ramp. */
export function tonePaths(image:RgbaImage, q:QuantizedImage, marks:Uint8Array, options:ImageTraceOptions,
  assetId:string, mm:number, offset:Vec2): PathObject[] {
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
  // A turn may cross a neighbouring shade on a ramp, but never a
  // contrasting edge such as an iris against the white of an eye.
  const allowed = labs.map(a => labs.map(b => labDistanceSq(a,b) <= 27 * 27));
  const close = labs.map(a=>labs.map(b=>labDistanceSq(a,b)<=14*14));
  // A neutral shirt can be the nearest bright spool for a skin highlight.
  // Limit both chroma shift and perceived brightness before mixing.
  const mixable=labs.map(a=>labs.map(b=>Math.abs(a.l-b.l)<=22 &&
    (a.a-b.a)**2+(a.b-b.b)**2<=14*14));
  const layers: Layer[] = q.palette.map(() => ({ends:[], active:new Map(), parent:[]}));
  let total=0;
  for (let row=0; row<rows; row++) {
    const v = (row+0.5)*spacing-down/2;
    const threshold = ((row*5)%8+0.5)/8;
    const spans:Span[]=[];
    for (let col=0; col<width; col++) {
      const u=(col+0.5)*step-across/2;
      const x=w/2+cos*u-sin*v, y=h/2+sin*u+cos*v;
      const p=pixel(x,y);
      const color=p<0 ? -1 : threadAt(p,threshold,image,q,mixable);
      // Two successive samples can graze opposite sides of a
      // transparent corner even with a sub-pixel stride. A separator
      // also prevents run suppression from reconnecting across the gap.
      const last=spans.at(-1);
      if (last && last.color >= 0 && color >= 0 && sin !== 0 && cos !== 0 &&
          !visibleBridge(q,coord(last.end,v),{x,y},mm)) {
        spans.push({start:u,end:u,color:-1,protected:false});
        spans.push({start:u,end:u,color,protected:marks[p]===3});
      } else if (last && last.color===color) {
        last.end=u;
        if (marks[p]===3) last.protected=true;
      } else spans.push({start:u,end:u,color,protected:marks[p]===3});
    }
    const minRun = Math.max(0.38, (options.ignoreSpecksMm??1) * (options.thinLinesToStitches ? 0.52 : 0.82));
    // Suppress tiny fluctuations within the subject, never across transparency.
    for (let j=0;j<spans.length;j++) {
      const span=spans[j]!;
      if (span.color<0 || span.end-span.start+step >= (span.protected ? 0.32 : minRun)) continue;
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
      if (s.end-s.start < 0.18) continue;
      const { ends, parent } = layers[s.color]!;
      parent.push(parent.length);
      ends.push({row, along:s.start, point:coord(s.start,v)}, {row, along:s.end, point:coord(s.end,v)});
      total+=Math.ceil((s.end-s.start)/2.4)+1;
      if (total>360000) throw new Error('连续色调针数过多，请缩小图案或减少颜色。');
    }
    layers.forEach((layer, index) => {
      connectRow(layer, starts[index]!, row, spacing, (a,b,far) => visibleBridge(q,a,b,mm,(far?close:allowed)[index]));
    });
  }
  const objects:PathObject[]=[];
  layers.forEach(({ends},paletteIndex)=>{
    if (!ends.length) return;
    const rings = collectPaths(ends, offset);
    const fillColor=rgbToHex(q.palette[paletteIndex]!);
    const object=createPathObject({name:'混线层 '+(paletteIndex+1),rings,fillColor,zOrder:objects.length,
      sourceRef:{kind:'raster-trace',assetId,paletteIndex,clusterColor:fillColor,rasterRecipe:{version:1,mode:'tone',angleDeg}}});
    object.openContours=true;
    objects.push(object);
  });
  // Sew highlights before dark accents to avoid covering fine linework.
  objects.sort((a,b) => {
    const l = (obj:PathObject) => obj.sourceRef.kind === 'raster-trace' ? labs[obj.sourceRef.paletteIndex]!.l : 0;
    return l(b) - l(a);
  });
  objects.forEach((obj,i) => {obj.zOrder=i;});
  return objects;
}
