import type { FurStyle } from './artwork.js';
import type { QuantizedImage, RgbaImage } from './color.js';
import { blur, guideVotes, type TextureField } from './textureField.js';
import type { FeatureHint } from './furFeatures.js';
import type { Vec2 } from './units.js';

// All lengths are in design mm. These are tuning defaults, not machine limits.
export const furProfiles = {
  short: { length: 1.85, variation: 0.27, pitch: 0.315, bend: 0.09, overlap: 0.55 },
  long:  { length: 3.85, variation: 0.59, pitch: 0.32, bend: 0.16, overlap: 1.15 },
  curly: { length: 1.75, variation: 0.38, pitch: 0.33, bend: 0.63, overlap: 0.7 },
  plush: { length: 1.42, variation: 0.36, pitch: 0.29, bend: 0.26, overlap: 0.48 },
} satisfies Record<FurStyle, object>;
export type FurProfile = (typeof furProfiles)[FurStyle];

// Stable across revisions, separate workers and native/browser runs.
export function strandNoise(row: number, index: number) {
  let n = Math.imul(row + 1, 0x9e3779b1) ^ Math.imul(index + 1, 0x85ebca6b);
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

/** Smooth the unoriented texture, then choose its sign from the face frame
 * and signed brush votes. Reversing an ordinary guide still has no effect. */
export function shapeFurField(field:TextureField, image:RgbaImage, mm:number, hints:FeatureHint[],
  growth?:{radius:number;points:Vec2[]}[]) {
  const {width:w, height:h, data} = image;
  const {x,y,selection} = field;
  const u=x.slice(), v=y.slice(), temp=new Float32Array(x.length);
  const radius=Math.max(2,Math.min(42,Math.round(2.6/mm)));
  for (const plane of [u,v]) blur(plane,w,h,radius,temp);
  const dx=new Float32Array(x.length), dy=new Float32Array(y.length);
  if (growth?.length) guideVotes(growth,w,h,dx,dy,true);
  const eyes=hints.filter(a=>a.kind==='eye');
  const nose=hints.find(a=>a.kind==='nose');
  const pair=eyes.length===2 && hints.length<=3;
  const left=eyes[0]?.center, right=eyes[1]?.center;
  const span=pair ? Math.hypot(right.x-left.x,right.y-left.y) : 0;
  const mid=span ? {x:(left.x+right.x)/2,y:(left.y+right.y)/2} : {x:w*mm/2,y:h*mm*0.42};
  const ex=span ? (right.x-left.x)/span : 1, ey=span ? (right.y-left.y)/span : 0;
  const flip=nose ? Math.sign((nose.center.y-mid.y)*ex-(nose.center.x-mid.x)*ey)||1 : Math.sign(ex)||1;
  for (let p=0; p<x.length; p++) {
    if (data[p*4+3]<=8 || (selection && !selection[p])) continue;
    const px=(p%w+0.5)*mm, py=(Math.floor(p/w)+0.5)*mm;
    // Above the eye line part towards the ears. Below it fan out from
    // either side of the muzzle. Both axes rotate with a tilted head.
    const origin=nose && hints.length<=3 ? nose.center : mid;
    const brow=((py-mid.y)*ex-(px-mid.x)*ey)*flip;
    const across=(px-origin.x)*ex+(py-origin.y)*ey;
    const up=Math.max(-1,Math.min(1,brow/Math.max(1,span*0.15)));
    let sx=span ? across/span*1.7 : (px-mid.x)/(w*mm);
    let sy=span ? flip*(up+0.26) : 1;
    let ax=sx*ex-sy*ey, ay=sx*ey+sy*ex;
    if (pair) {
      const eye=(px-mid.x)*ex+(py-mid.y)*ey<0 ? eyes[0] : eyes[1];
      const tx=px-eye.center.x, ty=py-eye.center.y, d=Math.hypot(tx,ty);
      const k=Math.max(0,Math.min(1,2.1-d/eye.radius));
      const sign=ay*tx>ax*ty ? 1 : -1;
      ax=(1-k)*ax-k*sign*ty/eye.radius;
      ay=(1-k)*ay+k*sign*tx/eye.radius;
    }
    const norm=Math.hypot(ax,ay)||1;
    ax/=norm; ay/=norm;
    const weight=Math.max(0,2.4-2.8*Math.hypot(x[p],y[p]));
    let a=x[p]+weight*u[p], b=y[p]+weight*v[p];
    const confidence=Math.hypot(a,b);
    // Keep weak patches in the same family as the surrounding coat.
    // Avoid inventing strong texture there, especially in the curl model.
    const fallback=Math.max(0,(span ? 0.38 : 0.16)-confidence);
    a+=fallback*(ax*ax-ay*ay); b+=fallback*2*ax*ay;
    const strength=Math.hypot(dx[p],dy[p]);
    if (strength>0) {
      const k=Math.min(1,strength*2.4);
      const gx=dx[p]/strength,gy=dy[p]/strength;
      a=(1-k)*a+k*(gx*gx-gy*gy);
      b=(1-k)*b+k*2*gx*gy;
      if (k>0.08) { ax=gx; ay=gy; }
    }
    const scale=Math.max(1,Math.hypot(a,b));
    x[p]=a/scale; y[p]=b/scale;
    const angle=Math.atan2(b,a)/2, tx=Math.cos(angle),ty=Math.sin(angle);
    const sign=tx*ax+ty*ay<0 ? -1 : 1;
    dx[p]=tx*sign; dy[p]=ty*sign;
  }
  return (point:Vec2)=>{
    const p=Math.floor(point.y/mm)*w+Math.floor(point.x/mm);
    return {x:dx[p],y:dy[p]};
  };
}

type Clear = (a: Vec2, b: Vec2) => boolean;

/** Lay staggered long/short stitches along the sampled arc. Back up before a
 * sharp turn or a hole. If the only safe chord would be shorter than the
 * optimiser minimum, split the run instead of letting it cut a corner. */
export function furRuns(path: Vec2[], row: number, profile: FurProfile, clear: Clear) {
  const runs: Vec2[][] = [];
  let run = [path[0]];
  let index = 0;
  while (index < path.length-1) {
    const a = path[index];
    const target = profile.length * (1 - profile.variation * strandNoise(row,index));
    let end = index, arc = 0;
    while (end < path.length-1) {
      const prev = path[end], p = path[end+1];
      arc += Math.hypot(p.x-prev.x,p.y-prev.y);
      if (arc > target) break;
      end++;
    }
    const last = path[path.length-1];
    while (end > index) {
      const b = path[end], dx = b.x-a.x, dy = b.y-a.y, d = Math.hypot(dx,dy);
      if (d < 0.32) break;
      const tail = Math.hypot(last.x-b.x,last.y-b.y);
      let ok = end === path.length-1 || tail >= 0.46 || d < 0.8;
      for (let i=index+1; ok && i<end; i++) {
        const p = path[i];
        ok = Math.abs((p.x-a.x)*dy - (p.y-a.y)*dx) <= 0.105*d;
      }
      if (ok && clear(a,b)) break;
      end--;
    }
    if (end === index || Math.hypot(path[end].x-a.x,path[end].y-a.y) < 0.32) {
      if (run.length > 1) runs.push(run);
      run = [path[++index]];
    } else {
      run.push(path[end]);
      index = end;
    }
  }
  if (run.length > 1) runs.push(run);
  return runs;
}

/** Visit nearby free ends first within a colour, keeping every interruption
 * as a real trim/jump. Bound the search even on heavily fragmented photos. */
export function orderFurRuns(paths: Vec2[][]) {
  const cells=new Map<number, Set<number>>();
  const cell=6;
  const key=({x,y}:Vec2)=>Math.floor(y/cell)*65536+Math.floor(x/cell);
  const point=(id:number)=>paths[id>>1].at(id%2 ? -1 : 0)!;
  for (let id=0; id<2*paths.length; id++) {
    const k=key(point(id));
    const bucket=cells.get(k) ?? new Set<number>();
    bucket.add(id);
    cells.set(k,bucket);
  }
  const used=new Uint8Array(paths.length);
  const order:number[]=[];
  let first=0, next=0, travel=0, original=0;
  for (let i=0; i<paths.length; i++) {
    if (i) {
      const prev=point(order[i-1]^1), k=key(prev);
      while (used[first]) first++;
      next=first*2;
      const distance=(id:number)=>(point(id).x-prev.x)**2+(point(id).y-prev.y)**2;
      let best=distance(next);
      for (let radius=0;radius<=6 && best>(Math.max(0,radius-1)*cell)**2;radius++) {
        for (let y=-radius;y<=radius;y++) for (let x=-radius;x<=radius;x++) {
          if (Math.max(Math.abs(x),Math.abs(y))!==radius) continue;
          let budget=64;
          for (const id of cells.get(k+65536*y+x) ?? []) {
            if (--budget<0) break;
            const d=distance(id);
            if (d<best) { next=id; best=d; }
          }
        }
      }
      travel+=Math.sqrt(best);
      const a=point(2*i-1), b=point(2*i);
      original+=Math.hypot(a.x-b.x,a.y-b.y);
    }
    used[next>>1]=1;
    order.push(next);
    for (const id of [next,next^1]) cells.get(key(point(id)))!.delete(id);
  }
  return travel<original ? order.map(id=>id%2 ? paths[id>>1].reverse() : paths[id>>1]) : paths;
}

/** Hand-drawn whiskers are independent single passes. A stroke can run
 * outside the fur selection but must stop at transparency or an erasure. */
export function whiskerPaths(strokes: Vec2[][], q: QuantizedImage, light: number[], mm: number,
  step: number, pixel: (x:number,y:number)=>number, clear: Clear) {
  const layers = new Map<number, Vec2[][]>();
  const brightest = Math.max(...light);
  let budget = 1_000_000;
  for (const points of strokes) {
    const runs: Vec2[][] = [];
    let path: Vec2[] = [], sum = 0, count = 0;
    const finish = () => {
      if (path.length > 1) runs.push(...furRuns(path,0,furProfiles.short,clear));
      path = [];
    };
    for (let i=1; i<points.length; i++) {
      const a=points[i-1], b=points[i];
      const n = Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)*mm/step);
      if (!n) continue;
      budget -= n+1;
      if (budget < 0) throw new Error('胡须路径过长，请减少笔画或缩小裁剪范围。');
      for (let j=i===1 ? 0 : 1; j<=n; j++) {
        const p = {x:(a.x+(b.x-a.x)*j/n)*mm, y:(a.y+(b.y-a.y)*j/n)*mm};
        const id = pixel(p.x,p.y), color = id<0 || !clear(p,p) ? -1 : q.labels[id];
        if (color<0 || (path.length && !clear(path[path.length-1],p))) finish();
        if (color<0) continue;
        path.push(p);
        sum+=light[color];
        count++;
      }
    }
    finish();
    if (!runs.length) continue;
    // Prefer a softly lit whisker. On a near-white muzzle use a midtone,
    // avoiding a black stripe or a saturated colour from the background.
    const mean = sum/count;
    const target = mean + (brightest-mean >= 12 ? 34 : -24);
    let best = Infinity, color = 0;
    for (let i=0; i<light.length; i++) {
      const {r,g,b} = q.palette[i];
      const score = Math.abs(light[i]-target) + (Math.max(r,g,b)-Math.min(r,g,b))*0.12 +
        (Math.abs(light[i]-mean)<10 ? 100 : 0);
      if (score < best) { best=score; color=i; }
    }
    const layer = layers.get(color) ?? [];
    for (const run of runs) layer.push(run);
    layers.set(color,layer);
  }
  return layers;
}
