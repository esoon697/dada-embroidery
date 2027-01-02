import type { QuantizedImage } from './color.js';
import { furProfiles, strandNoise, type FurProfile } from './fur.js';
import type { TextureField } from './textureField.js';
import type { Vec2 } from './units.js';

type TuftInput = {
  field: TextureField;
  q: QuantizedImage;
  mm: number;
  profile: FurProfile;
  pitch: number;
  clear: (a: Vec2, b: Vec2) => boolean;
  direction: (p: Vec2) => Vec2;
  emit: (path: Vec2[], tuft: number, lane: number) => void;
};

// Offsetting an arc compresses the inner lanes and stretches the outer ones.
// Return to a common sampling pitch before colour segmentation and landing.
function sampleArc(points: Vec2[], step: number) {
  const lengths = [0];
  for (let i=1; i<points.length; i++) {
    const a=points[i-1], b=points[i];
    lengths.push(lengths[i-1] + Math.hypot(b.x-a.x,b.y-a.y));
  }
  const total=lengths[lengths.length-1], n=Math.ceil(total/step);
  const samples=[points[0]];
  for (let i=1,j=1; i<n; i++) {
    const distance=i*total/n;
    while (lengths[j]<distance) j++;
    const a=points[j-1], b=points[j], t=(distance-lengths[j-1])/(lengths[j]-lengths[j-1]);
    samples.push({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
  }
  samples.push(points[points.length-1]);
  return samples;
}

/** Design in crop-local mm. Each tuft is a root-to-tip spine with neighbours
 * indexed by their signed offset. Machine routing may reverse any finished
 * lane without changing the visible taper or the position of its tip. */
export function furTufts({field,q,mm,profile,pitch,clear,direction,emit}: TuftInput) {
  const w=q.width*mm, h=q.height*mm, step=Math.min(0.16,mm*0.65);
  const cell=pitch/4, cols=Math.ceil(w/cell), rows=Math.ceil(h/cell);
  if (!(step>0 && pitch>0) || cols*rows>32_000_000) throw new Error('毛束范围过大，请缩小图案。');
  const taken=new Uint8Array(cols*rows);
  const pixel=({x,y}:Vec2) => {
    if (x<0 || y<0 || x>=w || y>=h) return -1;
    const p=Math.floor(y/mm)*q.width+Math.floor(x/mm);
    return q.labels[p]<0 || (field.selection && !field.selection[p]) ? -1 : p;
  };
  const occupied=({x,y}:Vec2)=>taken[Math.floor(y/cell)*cols+Math.floor(x/cell)];
  function reserve({x,y}:Vec2) {
    const u=x/cell-0.5, v=y/cell-0.5;
    for (let j=Math.max(0,Math.ceil(v-3)); j<rows && j<=v+3; j++) {
      for (let i=Math.max(0,Math.ceil(u-3)); i<cols && i<=u+3; i++) {
        const d=(i-u)**2+(j-v)**2;
        // A lane end may touch the outer band of a previous tuft. A lane
        // body cannot follow the band and double-sew its neighbour.
        if (d<2.4**2) taken[j*cols+i]=d<1.5**2 ? 2 : Math.max(1,taken[j*cols+i]);
      }
    }
  }

  const curly=profile===furProfiles.curly, plush=profile===furProfiles.plush;
  const length=profile===furProfiles.long ? 12.5 : plush ? 4.5 : 7.3;
  const pending:{lane:number;tuft:number;path:Vec2[]}[]=[];
  let tufts=0, curls=0, seedId=0, budget=24_000_000, samplesLeft=6_000_000;

  // Only after placing the neighbours do we know which ends face a hole.
  // Grow into it using the least deflection that covers the space. The
  // first steps leave the band's own end cap. The hard mask always applies.
  function extend(path:Vec2[],tip:boolean,limit:number) {
    const p=tip ? path[path.length-1] : path[0], q=tip ? path[path.length-2] : path[1];
    const angle=Math.atan2(p.y-q.y,p.x-q.x);
    let best:Vec2[]=[];
    for (const shift of [0,0.22,-0.22,0.46,-0.46]) {
      const dx=Math.cos(angle+shift),dy=Math.sin(angle+shift);
      const points:Vec2[]=[];
      let prev=p;
      for (let d=step; d<limit; d+=step) {
        const a={x:p.x+d*dx,y:p.y+d*dy};
        if (pixel(a)<0 || !clear(prev,a)) break;
        if (d>pitch*0.52 && occupied(a)===2) break;
        points.push(a);
        if (d>pitch*0.75 && occupied(a)) break;
        prev=a;
      }
      if (points.length*step>best.length*step+Math.abs(shift)*0.45) best=points;
    }
    if (best.length*step<0.39) return;
    if (tip) path.push(...best);
    else path.unshift(...best.reverse());
    for (const p of best) reserve(p);
  }

  // Two neighbouring locks can leave a narrow crescent between them.
  // Probe its long axis for a final strand. This only ranks candidates:
  // grow() still checks each segment against the original mask.
  function gapAngle(seed:Vec2, base:number) {
    let best=-1, angle=base;
    for (const shift of [0,0.42,-0.42,0.84,-0.84,1.26,-1.26]) {
      const a=base+shift, dx=Math.cos(a)*pitch/2, dy=Math.sin(a)*pitch/2;
      let score=-Math.abs(shift);
      for (const sense of [-1,1]) for (let i=1;i<=8;i++) {
        const p={x:seed.x+dx*i*sense,y:seed.y+dy*i*sense};
        if (pixel(p)<0 || occupied(p)) break;
        score++;
      }
      if (score>best) { best=score; angle=a; }
    }
    return angle;
  }

  function plant(seed:Vec2,pass:number) {
    const id=seedId++, index=pixel(seed);
    if (index<0 || occupied(seed)) return;
    const axis=direction(seed);
    if (!axis.x && !axis.y) return;
    const confidence=Math.min(1,Math.hypot(field.x[index],field.y[index]));
    const noise=(i:number)=>strandNoise(id,i);
    const side=pass===2 ? 0 : pass===1 ? 1 : 2+Math.floor(noise(0)*(plush ? 2 : 3));
    const combed=curly ? Math.max(0,(confidence-0.55)/0.45) : 0;
    const span=(length+3.8*combed)*(0.78+0.49*noise(1));
    const sign=noise(2)<0.5 ? -1 : 1;
    // A separate centre of curvature for each open lock. Strong directional
    // evidence (e.g. combed ears) gradually relaxes the arc. On the inside
    // of a bend leave clearance between the last neighbour and the centre.
    const curl=curly && pass!==2;
    const radius=Math.max(0.82+side*pitch,1.68+noise(3)*1.18);
    const turn=curl ? sign*(1-0.71*confidence-0.14*combed)/radius : sign*profile.bend*(0.45+noise(3))/span;
    const maxTurn=1/(0.82+side*pitch);
    const gap=curly && pass===2 && confidence<0.7;
    const base=Math.atan2(axis.y,axis.x)+(noise(4)-0.5)*Math.min(0.45,profile.bend*1.6);
    const initial=gap ? gapAngle(seed,base) : base;
    function grow(sense:number) {
      const points:Vec2[]=[];
      let prev=seed, angle=initial;
      for (let d=step; d<=span/2; d+=step) {
        if (--budget<0) throw new Error('毛束采样过多，请缩小图案。');
        const t=direction(prev);
        if (!t.x && !t.y) break;
        const dx=Math.cos(angle), dy=Math.sin(angle);
        const dot=t.x*dx+t.y*dy;
        if (!curl && !gap && Math.abs(dot)<0.55) break;
        const correction=(dot<0 ? -1 : 1)*(dx*t.y-dy*t.x);
        const bend=turn*sense + correction*(gap ? 0.1 : curl ? confidence*0.32+0.28*combed : 1.65);
        const delta=step*Math.max(-maxTurn,Math.min(maxTurn,bend));
        if (Math.abs(angle+delta-initial)>1.85) break;
        const point={x:prev.x+sense*step*Math.cos(angle+delta/2),y:prev.y+sense*step*Math.sin(angle+delta/2)};
        if (pixel(point)<0 || occupied(point)===2 || !clear(prev,point)) break;
        angle+=delta;
        points.push(point);
        if (occupied(point)) break;
        prev=point;
      }
      return points;
    }
    const spine=grow(-1).reverse();
    spine.push(seed);
    for (const point of grow(1)) spine.push(point);
    const last=spine.length-1;
    if (last*step<(pass===2 ? 1.5 : 1.8)) return;
    const lanes=[{lane:0,path:spine}];
    // Keep each lane on the same side of the spine. Outer lanes finish
    // earlier, with a different end position on either flank of the tuft.
    for (let lane=-side; lane<=side; lane++) {
      if (!lane) continue;
      const root=Math.round(last*noise(8+lane)*0.085);
      const tip=last-Math.round(last*(0.15*Math.abs(lane)/side+0.09*noise(20+lane)));
      budget-=tip-root+1;
      if (budget<0) throw new Error('毛束采样过多，请缩小图案。');
      const offset:Vec2[]=[];
      for (let i=root; i<=tip; i++) {
        const a=spine[Math.max(0,i-1)], b=spine[Math.min(last,i+1)], p=spine[i];
        const dx=b.x-a.x,dy=b.y-a.y;
        const width=pitch*(0.99-0.22*(i/last)**2);
        const k=lane*width/Math.hypot(dx,dy);
        offset.push({x:p.x-dy*k,y:p.y+dx*k});
      }
      const samples=sampleArc(offset,step);
      let start=0, best=0, size=0;
      for (let i=0; i<samples.length; i++) {
        const p=samples[i];
        if (pixel(p)<0 || occupied(p)===2) { start=i+1; continue; }
        if (i>start && !clear(samples[i-1],p)) start=i;
        if (i-start+1>size) { best=start; size=i-start+1; }
        if (occupied(p)) start=i;
      }
      if ((size-1)*step>=1.5) lanes.push({lane,path:samples.slice(best,best+size)});
    }
    for (const {lane,path} of lanes) {
      samplesLeft-=path.length;
      if (samplesLeft<0) throw new Error('毛束采样过多，请缩小图案。');
      for (const p of path) reserve(p);
      pending.push({path,tuft:tufts,lane});
    }
    if (curl && lanes.length>1 && Math.abs(turn)*last*step>1) curls++;
    tufts++;
  }

  // Give wide tufts priority, then fit narrower bundles into the remaining
  // space. Jittered physical seeds avoid horizontal bands at row boundaries.
  for (const [pass,stride] of [Math.sqrt(length*5*pitch),pitch*2.7,pitch].entries()) {
    for (let y=0; y<h; y+=stride) for (let x=0; x<w; x+=stride) {
      plant({x:x+stride*(0.1+0.8*strandNoise(seedId,31)),y:y+stride*(0.1+0.8*strandNoise(seedId,32))},pass);
    }
  }
  let tip:Vec2|undefined;
  for (const {path,tuft,lane} of pending) {
    extend(path,false,1.3);
    // Cap the tip extension at the projection of the centre's end so that
    // the outer hairs don't grow past the taper of their tuft.
    const b=path[path.length-1], a=path[path.length-2];
    const ahead=lane && tip ? ((tip.x-b.x)*(b.x-a.x)+(tip.y-b.y)*(b.y-a.y))/Math.hypot(b.x-a.x,b.y-a.y) : Infinity;
    extend(path,true,Math.min(1.2,ahead-0.07));
    if (!lane) tip=path[path.length-1];
    emit(path,tuft,lane);
  }
  return {tufts,curls};
}
