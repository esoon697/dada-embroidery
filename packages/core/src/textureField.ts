import type { RgbaImage } from './color.js';
import type { Vec2 } from './units.js';
import type { RegionLabeling } from './vision.js';

// Components of the tangent in double-angle coordinates, weighted by confidence.
// Parallel hairs pointing in opposite directions should reinforce one another.
export type TextureField = { x: Float32Array; y: Float32Array; selection?:Uint8Array };
type Guide = { radius:number; points:Vec2[] };

// Integrate each hand-drawn tangent along the stroke, independent of pen
// speed. A tapered brush gives neighbouring guides a smooth transition.
export function guideVotes(guides:Guide[], w:number, h:number, x:Float32Array, y:Float32Array, directed=false) {
  x.fill(0);
  y.fill(0);
  let budget=60_000_000;
  for (const {radius,points} of guides) for (let i=1;i<points.length;i++) {
    const a=points[i-1]!, b=points[i]!, dx=b.x-a.x,dy=b.y-a.y;
    const length=Math.hypot(dx,dy);
    if (length<1e-6) continue;
    const steps=Math.ceil(4*length/radius);
    const factor=1/(steps*radius*length);
    const u=(directed ? dx*length : dx*dx-dy*dy)*factor;
    const v=(directed ? dy*length : 2*dx*dy)*factor;
    for (let j=0;j<steps;j++) {
      const t=(j+0.5)/steps, cx=a.x+t*dx-0.5, cy=a.y+t*dy-0.5;
      const left=Math.max(0,Math.ceil(cx-radius)), right=Math.min(w-1,Math.floor(cx+radius));
      const top=Math.max(0,Math.ceil(cy-radius)), bottom=Math.min(h-1,Math.floor(cy+radius));
      budget-=1+Math.max(0,right-left+1)*Math.max(0,bottom-top+1);
      if (budget<0) throw new Error('毛向引导过于密集，请减少重复笔画或缩小笔刷。');
      if (left>right) continue;
      for (let row=top;row<=bottom;row++) for (let col=left;col<=right;col++) {
        const weight=1-((col-cx)**2+(row-cy)**2)/(radius*radius);
        if (weight<=0) continue;
        const p=row*w+col;
        x[p]+=weight*u;
        y[p]+=weight*v;
      }
    }
  }
}

// Separable running sums keep the cost linear even on a large working crop.
export function blur(values: Float32Array, width: number, height: number, radius: number, temp: Float32Array) {
  function pass(src: Float32Array, dst: Float32Array, count: number, size: number, stride: number, pitch: number) {
    for (let line=0; line<count; line++) {
      const start = line*pitch;
      let sum = 0;
      for (let i=-radius; i<size; i++) {
        if (i+radius<size) sum += src[start+(i+radius)*stride]!;
        if (i>radius) sum -= src[start+(i-radius-1)*stride]!;
        if (i>=0) dst[start+i*stride] = sum/(Math.min(i+radius,size-1)-Math.max(i-radius,0)+1);
      }
    }
  }
  pass(values,temp,height,width,1,width);
  pass(temp,values,width,height,width,1);
}

/** Extract local strand tangents before smoothing or reducing the palette.
 * Ignore transparent neighbours, weak texture, isotropic noise and gradients
 * of just one polarity (a lighting ramp or a single sharp silhouette). */
export function textureField({width:w,height:h,data}: RgbaImage, mm: number, selection?:Uint8Array,
  guides?:Guide[]): TextureField | undefined {
  const size = w*h;
  const plane = () => new Float32Array(size);
  const x = plane(), y = plane(), energy = plane(), gx = plane(), gy = plane(), temp = plane();
  for (let i=0; i<size; i++) temp[i] = (data[4*i]!+2*data[4*i+1]!+data[4*i+2]!)/4;
  for (let v=1; v<h-1; v++) for (let u=1; u<w-1; u++) {
    const p = v*w+u;
    if (data[p*4+3]!<=8 || data[(p-1)*4+3]!<=8 || data[(p+1)*4+3]!<=8 ||
        data[(p-w)*4+3]!<=8 || data[(p+w)*4+3]!<=8) continue;
    if (selection && !selection[p]) continue;
    // Smooth across the derivative to reduce grid bias on fine oblique hairs.
    // Fall back to the central difference at transparent corners.
    let dx = temp[p+1]!-temp[p-1]!, dy = temp[p+w]!-temp[p-w]!;
    if (data[(p-w-1)*4+3]!>8 && data[(p+w+1)*4+3]!>8 &&
        data[(p-w+1)*4+3]!>8 && data[(p+w-1)*4+3]!>8) {
      const diagonal=temp[p+w+1]!-temp[p-w-1]!, other=temp[p+w-1]!-temp[p-w+1]!;
      dx=(4*dx+diagonal-other)/6;
      dy=(4*dy+diagonal+other)/6;
    }
    const length = Math.hypot(dx,dy);
    if (length<2) continue;
    // Clip outliers so a single contrast edge cannot dominate a fine texture.
    const weight = Math.min(1,32/length);
    gx[p] = dx*weight;
    gy[p] = dy*weight;
    energy[p] = length*weight;
    x[p] = (dy*dy-dx*dx)*weight/length;
    y[p] = -2*dx*dy*weight/length;
  }
  const radius = Math.max(3,Math.min(12,Math.round(1/mm)));
  for (const plane of [x,y,energy,gx,gy]) blur(plane,w,h,radius,temp);
  let found = false;
  for (let p=0; p<size; p++) {
    const power = energy[p]!;
    const coherence = Math.hypot(x[p]!,y[p]!);
    const balanced = power-Math.hypot(gx[p]!,gy[p]!);
    if (balanced<3.5 || balanced<0.34*power || coherence<0.22*power || data[p*4+3]!<=8) {
      x[p]=y[p]=0;
      continue;
    }
    const gain = Math.min(1,balanced/7)*Math.min(1/coherence,2/power);
    x[p] *= gain;
    y[p] *= gain;
    found = true;
  }
  if (!found && !guides?.length) return;
  for (const plane of [x,y]) blur(plane,w,h,Math.ceil(radius*0.7),temp);
  // A highlight between two parallel tufts often loses its own gradients.
  // Vote over a wider neighbourhood there. Opposing votes at a parting
  // cancel out in double-angle space instead of creating a new direction.
  gx.set(x);
  gy.set(y);
  for (const plane of [gx,gy]) blur(plane,w,h,Math.round(radius*1.6),temp);
  for (let p=0; p<size; p++) {
    if (data[p*4+3]!<=8 || (selection && !selection[p])) {
      x[p]=y[p]=0;
      continue;
    }
    const local=Math.hypot(x[p]!,y[p]!);
    const weight=Math.max(0.25,1.8-2*local);
    const a=x[p]!+weight*gx[p]!, b=y[p]!+weight*gy[p]!;
    const scale=Math.max(1,Math.hypot(a,b));
    x[p]=a/scale;
    y[p]=b/scale;
  }
  if (guides?.length) {
    guideVotes(guides,w,h,gx,gy);
    for (let p=0; p<size; p++) {
      if (data[p*4+3]!<=8 || (selection && !selection[p])) continue;
      const weight=Math.hypot(gx[p]!,gy[p]!);
      if (!weight) continue;
      const blend=Math.min(1,2.4*weight);
      x[p]=(1-blend)*x[p]!+blend*gx[p]!/weight;
      y[p]=(1-blend)*y[p]!+blend*gy[p]!/weight;
    }
  }
  return {x,y,selection};
}

/** Grow each tonal row in both directions. The occupancy mask is in mm,
 * independent of photo resolution. Reserve space only for usable rows and
 * leave all other samples to the ordinary tonal raster. */
export function textureTracks(field: TextureField, width: number, height: number,
  spacing: number, step: number, pixel: (x:number,y:number)=>number,
  clear: (a:Vec2,b:Vec2)=>boolean, emit: (path:Vec2[])=>void, furPitch?: number) {
  // Leave room for turns where strands converge. A narrower inner band
  // excludes raster samples, so a gap can still be filled at a boundary.
  const pitch=furPitch ?? spacing*0.82;
  const cell = pitch/4;
  const cols = Math.ceil(width/cell), rows = Math.ceil(height/cell);
  if (cols*rows>32_000_000) throw new Error('顺毛走线范围过大，请缩小图案。');
  const taken = new Uint8Array(cols*rows);
  const occupied = (x:number,y:number) => x<0 || y<0 || x>=width || y>=height
    ? 0 : taken[Math.floor(y/cell)*cols+Math.floor(x/cell)]!;
  const reserve = ({x,y}:Vec2) => {
    const u=x/cell-0.5, v=y/cell-0.5;
    for (let j=Math.max(0,Math.ceil(v-3)); j<rows && j<=v+3; j++) {
      for (let i=Math.max(0,Math.ceil(u-3)); i<cols && i<=u+3; i++) {
        const d=(i-u)**2+(j-v)**2;
        if (d<3**2) taken[j*cols+i] = d<2.6**2 ? 2 : Math.max(1,taken[j*cols+i]!);
      }
    }
  };
  function tangent(x:number,y:number,minimum:number) {
    const p=pixel(x,y);
    if (p<0 || occupied(x,y)) return;
    const a=field.x[p]!, b=field.y[p]!;
    if (a*a+b*b<minimum**2) return;
    const rad=Math.atan2(b,a)*0.5;
    return {x:Math.cos(rad),y:Math.sin(rad)};
  }
  let budget=12_000_000;
  function grow(seed:Vec2, axis:Vec2) {
    let prev=seed, dx=axis.x, dy=axis.y;
    const points:Vec2[]=[];
    while (true) {
      if (--budget<0) throw new Error('顺毛走线采样过多，请缩小图案。');
      const point={x:prev.x+step*dx,y:prev.y+step*dy};
      const t=tangent(point.x,point.y,0.2);
      if (!t) break;
      const dot=t.x*dx+t.y*dy;
      // Resolve the 180 degree ambiguity against the previous tangent. Stop
      // at a crossing or before folding back and double-sewing this strand.
      if (Math.abs(dot)<0.82) break;
      const sign=dot<0?-1:1;
      // Integrate with the mean of the start and end tangents to reduce drift.
      const norm=Math.hypot(dx+t.x*sign,dy+t.y*sign);
      point.x=prev.x+step*(dx+t.x*sign)/norm;
      point.y=prev.y+step*(dy+t.y*sign)/norm;
      const index=pixel(point.x,point.y);
      if (index<0 || (!field.x[index] && !field.y[index]) || occupied(point.x,point.y) || !clear(prev,point)) break;
      dx=t.x*sign; dy=t.y*sign;
      if (dx*axis.x+dy*axis.y<0.25) break;
      points.push(point);
      prev=point;
    }
    return points;
  }
  let count=0;
  const seeds:Vec2[]=[];
  const stride=furPitch ?? spacing;
  for (let y=stride/2; y<height; y+=stride) for (let x=stride/2; x<width; x+=stride) {
    seeds.push({x,y});
    while (seeds.length) {
      const seed=seeds.pop()!;
      const axis=tangent(seed.x,seed.y,0.38);
      if (!axis) continue;
      const path=grow(seed,{x:-axis.x,y:-axis.y}).reverse();
      path.push(seed);
      for (const point of grow(seed,axis)) path.push(point);
      if ((path.length-1)*step<1.6) continue;
      emit(path);
      count++;
      for (const p of path) reserve(p);
      // Start neighbours one row pitch to either side, even on a diagonal.
      const mid=Math.floor(path.length/2), a=path[mid]!, b=path[mid-1]!;
      const nx=(a.y-b.y)*pitch/step, ny=(b.x-a.x)*pitch/step;
      seeds.push({x:a.x+nx,y:a.y+ny},{x:a.x-nx,y:a.y-ny});
    }
  }
  return count ? (x:number,y:number)=>occupied(x,y)===2 : undefined;
}

// The editable fill supports one angle and one bend per face. Fit the mean
// tangent and the change in tangent along that axis. Do not bend small faces
// or rotate an entire face based on a few hairs at its edge.
export function faceDirections(field: TextureField, labels: RegionLabeling, mm: number) {
  const {components,componentIds,width} = labels;
  const stats = components.map(()=>({x:0,y:0,n:0,weight:0,ux:0,uy:0,angleDeg:0,
    low:Infinity,high:-Infinity,sum:0,square:0,cross:0,delta:0}));
  for (let p=0; p<componentIds.length; p++) {
    const s = stats[componentIds[p]!];
    if (!s) continue;
    const x=field.x[p]!, y=field.y[p]!, weight=Math.hypot(x,y);
    if (weight<0.32) continue;
    s.x+=x; s.y+=y; s.n++; s.weight+=weight;
  }
  for (const c of components) {
    const s = stats[c.id]!;
    if (s.n<Math.max(12,c.pixelCount*0.22) || Math.hypot(s.x,s.y)<s.weight*0.6) continue;
    s.angleDeg = (Math.round(Math.atan2(s.y,s.x)*90/Math.PI)+180)%180;
    const rad = s.angleDeg*Math.PI/180;
    s.ux = Math.cos(rad);
    s.uy = Math.sin(rad);
  }
  for (let p=0; p<componentIds.length; p++) {
    const s=stats[componentIds[p]!];
    if (!s || (!s.ux && !s.uy)) continue;
    const u = (p%width)*s.ux + Math.floor(p/width)*s.uy;
    s.low = Math.min(s.low,u);
    s.high = Math.max(s.high,u);
    const x=field.x[p]!, y=field.y[p]!, weight=Math.hypot(x,y);
    if (weight<0.32) continue;
    const delta = Math.atan2(y*s.x-x*s.y,x*s.x+y*s.y)*90/Math.PI;
    s.sum+=u*weight;
    s.square+=u*u*weight;
    s.cross+=u*delta*weight;
    s.delta+=delta*weight;
  }
  return stats.map(s=>{
    if (!s.ux && !s.uy) return;
    const length=s.high-s.low;
    const variance=s.square-s.sum*s.sum/s.weight;
    // Rust's positive bend slopes downward on the left, upward on the right.
    const bend = length*mm>=7 && variance>s.weight*length*length*0.03
      ? -0.5*length*(s.cross-s.sum*s.delta/s.weight)/variance : 0;
    const flowBendDeg = Math.abs(bend)<6 ? 0 : Math.round(Math.max(-25,Math.min(25,bend)));
    return {angleDeg:s.angleDeg, ...(flowBendDeg ? {flowBendDeg} : {})};
  });
}
