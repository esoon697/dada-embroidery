import { labDistanceSq, rgbToLab, type QuantizedImage, type Rgb, type RgbaImage } from './color.js';
import { distance, normalize, pointInRing, resamplePolyline, simplifyPolyline, sub } from './geometry.js';
import { clamp, type Vec2 } from './units.js';

/** Work-image millimetres, before centering on the hoop. A hint bounds a
 * search, not a circle to sew. Ordinary protection strokes are not hints. */
export type FeatureHint = {kind:'eye' | 'nose';center:Vec2;radius:number};
type Layer = {name:string;color:number;paths:Vec2[][]};
type Input = {
  image:RgbaImage; q:QuantizedImage; mm:number; hints:FeatureHint[];
  clear:(a:Vec2,b:Vec2)=>boolean;
};
type Sample = Rgb & Vec2 & {id:number;value:number};
const tau = 2*Math.PI;

// Use a face-local frame even on a tilted portrait. Never infer the
// location of an unmarked eye by mirroring a marked one.
function acrossFace(hint:FeatureHint, hints:FeatureHint[]) {
  const eyes=hints.filter(h=>h.kind==='eye').sort((a,b)=>
    distance(a.center,hint.center)-distance(b.center,hint.center));
  if (eyes.length<2) return {x:1,y:0};
  const [a,b]=eyes;
  const u=normalize(sub(b.center,a.center));
  const nose=hints.find(h=>h.kind==='nose');
  const down=nose ? (nose.center.y-a.center.y)*u.x-(nose.center.x-a.center.x)*u.y : u.x;
  return down<0 ? {x:-u.x,y:-u.y} : u;
}

// Sample around the marked point. Prefer a dark lid between two lighter
// areas or a strong pigment change at a nose. Regularize adjacent rays
// before tracing so isolated glints cannot notch an entire eyelid.
function outline(sample:(x:number,y:number)=>Sample|undefined, radius:number, eye:boolean) {
  const n=64;
  const rays=Array.from({length:n},(_,i)=>{
    const x=Math.cos(i*tau/n), y=Math.sin(i*tau/n);
    const prior=1/Math.hypot(x/0.91,y/(eye?0.74:0.7));
    const at=(d:number)=>sample(x*d*radius,y*d*radius);
    let best=-Infinity, depth=prior;
    for (let j=16;j<=40;j++) {
      const d=j/40, a=at(d-0.1), b=at(d), c=at(d+0.1);
      if (!a || !b || !c) continue;
      const contrast=Math.hypot(c.r-a.r,c.g-a.g,c.b-a.b)/Math.sqrt(3);
      const trough=(a.value+c.value)*0.5-b.value;
      const edge=eye ? 0.65*trough-0.32*b.value+0.34*contrast : 0.48*trough+0.65*contrast;
      const score=clamp(edge,-60,28)-275*(d-prior)**2;
      if (score>best) {best=score; depth=d;}
    }
    return {x,y,depth};
  });
  let depths=rays.map(r=>r.depth);
  for (let pass=0;pass<20;pass++) {
    depths=depths.map((d,i)=>(depths[(i+n-1)%n]+2*d+depths[(i+1)%n])/4);
  }
  return rays.map(({x,y},i)=>({x:x*radius*depths[i],y:y*radius*depths[i]}));
}

// Alternate full columns with a short turn at the edge. Stagger long
// stitch landings and avoid placing a short terminal needle beside a turn.
function columns(left:number, right:number, span:(x:number)=>[number,number]|undefined) {
  const path:Vec2[]=[];
  const count=Math.max(1,Math.floor((right-left)/0.34));
  const pitch=Math.min((right-left)/count,0.36);
  for (let i=0;i<count;i++) {
    const x=(left+right)/2+pitch*(i+0.5-count/2);
    const ends=span(x);
    if (!ends || ends[1]-ends[0]<0.34) continue;
    const [a,b]=i%2 ? ends.reverse() : ends;
    const n=Math.ceil(Math.abs(b-a)/2.05);
    for (let j=0;j<=n;j++) {
      path.push({x,y:a+(b-a)*j/n+(j>0 && j<n && i%2 ? 0.32 : 0)});
    }
  }
  return path;
}

function oval(x:number,y:number,rx:number,ry:number) {
  return columns(x-rx,x+rx,u=>{
    const h=ry*Math.sqrt(Math.max(0,1-((u-x)/rx)**2));
    return [y-h,y+h];
  });
}

function crossSection(ring:Vec2[], x:number):[number,number]|undefined {
  const ys:number[]=[];
  for (let i=0;i<ring.length;i++) {
    const a=ring[i], b=ring[(i+1)%ring.length];
    if ((a.x>x)!==(b.x>x)) ys.push(a.y+(b.y-a.y)*(x-a.x)/(b.x-a.x));
  }
  return ys.length ? [Math.min(...ys),Math.max(...ys)] : undefined;
}

function medianColor(pixels:Sample[]) {
  const middle=(key:keyof Rgb)=>pixels.map(p=>p[key]).sort((a,b)=>a-b)[pixels.length>>1];
  return {r:middle('r'),g:middle('g'),b:middle('b')};
}

// Look for a vertical trough in face space. A dark coat or a shadowed
// eyelid alone is insufficient evidence for a slit pupil.
function pupilSlit(sample:(x:number,y:number)=>Sample|undefined, radius:number) {
  let best:{x:number;y:number;half:number;score:number}|undefined;
  for (const offset of [0,-0.05,0.05,-0.1,0.1,-0.15,0.15,-0.2,0.2]) {
    let rows=0,score=0;
    for (let j=-8;j<=7;j++) {
      const y=j*0.05*radius;
      const left=sample((offset-0.18)*radius,y), middle=sample(offset*radius,y);
      const right=sample((offset+0.18)*radius,y);
      if (!left || !middle || !right || middle.value+18>=Math.min(left.value,right.value)
        || Math.max(left.value,right.value)>=195) {rows=0;score=0;continue;}
      score+=Math.min(left.value,right.value)-middle.value;
      rows++;
      if (rows>=3 && score>(best?.score??0)) {
        best={score,x:offset*radius,y:(j-(rows-1)/2)*0.05*radius,
          half:clamp(rows*0.025,0.18,0.4)*radius};
      }
    }
  }
  return best;
}

// Follow the low-valued channel in each wing. Horizontal slices stop
// at the local half-contrast boundary, retaining asymmetric hooked ends.
function nostril(pixels:Sample[],side:number,r:number,mid:number,w:number) {
  const dark=pixels.filter(p=>p.x*side>0.14*r && p.x*side<0.7*r &&
    p.y>-0.48*r && p.y<0.49*r && p.value<mid-15);
  if (dark.length<3) return;
  const threshold=mid-0.48*(mid-dark[Math.floor(dark.length*0.12)].value);
  // A cheek shadow in the next row must not become a long, exposed
  // connector. Follow only one connected component within each wing.
  const remaining=new Map(dark.filter(p=>p.value<threshold).map(p=>[p.id,p]));
  let core:Sample[]=[], best=0;
  for (const seed of remaining.values()) {
    const component=[seed];
    remaining.delete(seed.id);
    let score=0;
    for (const p of component) {
      score+=(mid-p.value)*Math.exp(-9*((p.x*side/r-0.34)**2+(p.y/r-0.06)**2));
      for (const dy of [-w,0,w]) for (const dx of [-1,0,1]) {
        const next=remaining.get(p.id+dy+dx);
        if (next && Math.abs(next.id%w-p.id%w)<=1) {
          component.push(next);
          remaining.delete(next.id);
        }
      }
    }
    if (score>best) {best=score;core=component;}
  }
  if (core.length<2) return;
  const y0=core.reduce((a,p)=>Math.min(a,p.y),r),y1=core.reduce((a,p)=>Math.max(a,p.y),-r);
  const rim:Vec2[]=[];
  const path=columns(y0-0.17,y1+0.17,y=>{
    const row=core.filter(p=>Math.abs(p.y-y)<Math.max(0.25,0.04*r));
    if (!row.length) return;
    const lo=row.reduce((a,p)=>Math.min(a,p.x),r),hi=row.reduce((a,p)=>Math.max(a,p.x),-r);
    const width=clamp(hi-lo+0.12,0.44,0.23*r);
    rim.push({x:(lo+hi+side*width)/2,y});
    return [(lo+hi-width)/2,(lo+hi+width)/2];
  }).map(({x,y})=>({x:y,y:x}));
  if (path.length>=4) return {path,rim,color:core[0]};
}

// Trace the lower cleft only if several neighbouring slices carry a
// trough. Keep it separate from side openings and from the upper bridge.
function noseCleft(sample:(x:number,y:number)=>Sample|undefined, r:number, bottom:number) {
  const stripe:Sample[]=[];
  for (let y=0.1*r;y<bottom-0.1;y+=0.35) {
    let best=14, line:Sample|undefined;
    for (let j=-4;j<=4;j++) {
      const x=j*0.025*r;
      const p=sample(x,y),a=sample(x-0.08*r,y),b=sample(x+0.08*r,y);
      if (!p || !a || !b) continue;
      const score=Math.min(a.value,b.value)-p.value-10*Math.abs(x-(stripe.at(-1)?.x??0));
      if (score>best) {line=p;best=score;}
    }
    if (line) stripe.push(line);
  }
  if (stripe.length<6 || stripe.length<0.7*bottom) return;
  const path=stripe.map((p,i)=>{
    const x=((stripe[i-1]??p).x+2*p.x+(stripe[i+1]??p).x)/4;
    return {x:x+(i%2 ? 0.21 : -0.21),y:p.y};
  });
  return {path,color:medianColor(stripe)};
}

// Reflective skin follows the outside bend of a nostril. Take both the
// extent and thread shade from a narrow corridor beside its dark rim.
function wingLight(sample:(x:number,y:number)=>Sample|undefined, slot:Vec2[],
  sign:number, r:number, mid:number, ring:Vec2[]) {
  const path:Vec2[]=[], lit:Sample[]=[];
  for (const edge of slot) {
    if (edge.y>0.34*r) break;
    const start=edge.x+sign*0.22, row:Sample[]=[];
    for (let j=0;j<=8;j++) {
      const p=sample(start+sign*j*r*0.024,edge.y);
      if (p && pointInRing(p,ring)) row.push(p);
    }
    if (row.length<4) continue;
    const peak=row.reduce((a,b)=>a.value>b.value?a:b);
    if (peak.value<mid+9) continue;
    if (path.length && edge.y-path.at(-1)!.y>1.3) break;
    lit.push(peak);
    const width=Math.min(distance(row[0],row.at(-1)!),Math.max(0.38,Math.abs(peak.x-start)));
    const ends=[{x:start,y:edge.y},{x:start+sign*width,y:edge.y}];
    path.push(...(lit.length%2 ? ends : ends.reverse()));
  }
  if (lit.length>=3) return {path,color:medianColor(lit)};
}

/** Digitize only explicitly indicated organs. Every segment including
 * edge returns is checked before reserving any fabric from the coat. */
export function furFeatures({image,q,mm,hints,clear}:Input) {
  const {width:w,height:h,data}=image;
  const mask=new Uint8Array(w*h);
  const layers:Layer[]=[];
  const accepted:FeatureHint[]=[];
  if (!hints.length || !q.palette.length) return {mask,layers,accepted};
  const labs=q.palette.map(rgbToLab);
  const darkest=labs.reduce((best,c,i)=>c.l<labs[best].l ? i : best,0);
  const nearest=(color:Rgb)=>{
    const target=rgbToLab(color);
    return labs.reduce((best,c,i)=>labDistanceSq(c,target)<labDistanceSq(labs[best],target)?i:best,0);
  };
  const marked:FeatureHint[]=[];
  for (const hint of hints) {
    const {center,radius:r}=hint;
    if (!Number.isFinite(center.x+center.y+r) || r<Math.max(1.2,mm*3) ||
        r>Math.min(w,h)*mm || marked.some(h=>distance(h.center,center)<h.radius+r)) continue;
    marked.push(hint);
  }
  const passes:Layer[][]=[[],[],[],[],[]];
  for (const hint of marked) {
    const {center,radius:r}=hint, eye=hint.kind==='eye';
    const axis=acrossFace(hint,marked);
    const world=({x,y}:Vec2)=>({x:center.x+axis.x*x-axis.y*y, y:center.y+axis.y*x+axis.x*y});
    function sample(x:number,y:number):Sample|undefined {
      const p=world({x,y}), i=Math.floor(p.x/mm), j=Math.floor(p.y/mm);
      const id=j*w+i;
      if (i<0 || j<0 || i>=w || j>=h || q.labels[id]<0 || data[4*id+3]<=8) return;
      const r=data[4*id],g=data[4*id+1],b=data[4*id+2];
      return {x,y,id,r,g,b,value:0.299*r+0.587*g+0.114*b};
    }
    if (!sample(0,0)) continue;
    const ring=outline(sample,r,eye);
    if (!eye) {
      // The wings reach further sideways than the lower cleft. Narrow
      // the lower half where a pigment transition supports the taper.
      for (const p of ring) {
        if (p.y<=0) continue;
        const outer=sample(p.x,p.y), inner=sample(p.x*0.68,p.y*0.76);
        if (!outer || !inner) continue;
        const red=inner.r-inner.g-(outer.r-outer.g);
        const gain=clamp(0.13+red*0.014+(outer.value-inner.value)*0.004,0.07,0.55);
        p.x*=1-gain*p.y/r;
        p.y*=1-0.18*Math.abs(p.x/r);
      }
    }
    const pixels:Sample[]=[];
    for (let j=Math.max(0,Math.floor((center.y-r)/mm));j<Math.min(h,(center.y+r)/mm);j++) {
      for (let i=Math.max(0,Math.floor((center.x-r)/mm));i<Math.min(w,(center.x+r)/mm);i++) {
        const x=(i+0.5)*mm-center.x, y=(j+0.5)*mm-center.y;
        const p=sample(x*axis.x+y*axis.y,y*axis.x-x*axis.y);
        if (!p || !pointInRing(p,ring)) continue;
        pixels.push(p);
      }
    }
    if (pixels.length<12) continue;
    pixels.sort((a,b)=>a.value-b.value);
    const mid=pixels[pixels.length>>1].value;
    if (pixels.at(-1)!.value-pixels[0].value<12) continue;

    // Commit a complete organ atomically. If a crop or an erasure cuts
    // through the proposed fill, leave it available to the regular tracer.
    const pending:{pass:number;layer:Layer}[]=[];
    let blocked=false;
    function sew(pass:number,name:string,color:number,points:Vec2[]) {
      const run:Vec2[]=[];
      for (const p of points) if (!run.length || distance(run.at(-1)!,p)>=0.34) run.push(p);
      if (run.length<2) return;
      const path=resamplePolyline(run.map(world),2.36);
      if (path.some((p,i)=>i>0 && !clear(path[i-1],p))) {blocked=true; return;}
      pending.push({pass,layer:{name,color,paths:[path]}});
    }
    const left=Math.min(...ring.map(p=>p.x)),right=Math.max(...ring.map(p=>p.x));
    const span=(x:number)=>crossSection(ring,x);
    let edge=darkest;
    if (eye) {
      // Infer iris pigmentation from the outer band and the gaze from
      // the darkest central pixels. A bright iris with a narrow shadow
      // produces a smaller pupil than a dark, wide-open eye.
      const central=pixels.filter(p=>Math.hypot(p.x,p.y)<r*0.43);
      if (!central.length) continue;
      const shadow=central.slice(0,Math.ceil(central.length*0.18));
      const slit=pupilSlit(sample,r);
      const cx=slit?.x ?? 0.56*shadow.reduce((s,p)=>s+p.x,0)/shadow.length;
      const cy=slit?.y ?? 0.2*shadow.reduce((s,p)=>s+p.y,0)/shadow.length;
      const outer=pixels.filter(p=>Math.hypot(p.x,p.y)>r*0.45 && p.value<mid+64 && p.value>=mid);
      const pigment=outer.filter(p=>Math.max(p.r,p.g,p.b)-Math.min(p.r,p.g,p.b)>22);
      // On a narrow pupil the iris occupies the centre. Sampling the
      // outer band instead would favour the adjacent fur and eyelid.
      const inner=slit && pixels.filter(p=>Math.hypot(p.x,p.y)<r*0.55 &&
        Math.abs(p.x-cx)>r*0.12 && p.value<mid+64 && p.value>=mid-18);
      const iris=medianColor(inner && inner.length>=6 ? inner :
        pigment.length>outer.length*0.15 ? pigment : outer.length ? outer : pixels);
      const tint=nearest(iris);
      // A lid in reflected light can be much lighter than the darkest
      // spool on the entire animal. Keep the two eyes independent.
      const rim=pixels.filter(p=>Math.hypot(p.x,p.y)>r*0.56);
      if (rim.length>=8) {
        const lid=nearest(rim[Math.floor(rim.length*0.08)]);
        if (labs[lid].l<labs[tint].l-6) edge=lid;
      }
      const shade=pixels.filter(p=>p.y<-0.3*r && p.value<mid);
      const shadowTint=shade.length ? nearest(medianColor(shade)) : tint;
      const shaded=shadowTint!==darkest && shadowTint!==tint && labs[shadowTint].l<labs[tint].l-4;
      const delta=central[central.length>>1].value-shadow[shadow.length>>1].value;
      const rx=slit===undefined ? Math.min(r*clamp(0.62-delta/230,0.35,0.54),
        ring[0].x-cx-0.35,cx-ring[32].x-0.35) : clamp(slit.half*0.26,0.33,0.11*r);
      const ry=Math.min(ring[16].y-cy-0.36,cy-ring[48].y-0.36,slit?.half??0.53*r);
      if (rx<0.33 || ry<0.33) continue;
      const pupil=(t:number)=>({x:cx+rx*Math.cos(t),y:cy+ry*Math.sin(t)});
      // On a slit the radial spokes would all terminate in the same few
      // tenths of a millimetre. Use complementary vertical fills instead,
      // with the narrow, dark pupil following the face axis on top.
      if (slit!==undefined) {
        const half=(x:number,top:boolean):[number,number]|undefined=>{
          const ends=span(x);
          if (!ends) return;
          const [a,b]=ends;
          const seam=a+(b-a)*(0.29+0.22*(x/r)**2+0.05*Math.sin(6*x));
          return top ? [a,seam+0.06] : [seam-0.06,b];
        };
        if (shaded) {
          sew(0,'虹膜暗部',shadowTint,columns(left,right,x=>half(x,true)));
          sew(0,'虹膜',tint,columns(left,right,x=>half(x,false)));
        } else sew(0,'虹膜',tint,columns(left,right,span));
      } else {
        // For a round pupil use a radial satin band. Split the upper shadow
        // at a pair of existing landings, leaving no extra layer under it.
        const fan:Vec2[]=[];
        const stops=[0];
        for (let i=0;i<ring.length;i++) stops.push(stops[i]+distance(ring[i],ring[(i+1)%ring.length]));
        const perimeter=stops.at(-1)!;
        const steps=2*Math.ceil(perimeter/0.51);
        const sclera:Vec2[]=[];
        let j=0;
        for (let i=0;i<=steps;i++) {
          const d=perimeter*i/steps;
          while(j+1<ring.length && d>stops[j+1]) j++;
          const f=(d-stops[j])/(stops[j+1]-stops[j]);
          const a=ring[j],b=ring[(j+1)%ring.length];
          const out={x:a.x+(b.x-a.x)*f,y:a.y+(b.y-a.y)*f};
          const inner=pupil((j+f)*tau/ring.length);
          // Stagger the inner edge to separate adjacent needle penetrations.
          const pull=i%4===1 ? Math.min(0.13,0.29/Math.max(0.1,distance(inner,out))) : 0;
          fan.push(i%2 ? {x:inner.x+(out.x-inner.x)*pull,y:inner.y+(out.y-inner.y)*pull} : out);
          const white=sample(out.x*0.85,out.y*0.85);
          if (white && Math.abs(out.x)>0.58*r && white.value>Math.max(mid+58,150)) {
            if (sclera.length && distance(out,sclera.at(-1)!)>0.85) continue;
            sclera.push(out);
          }
        }
        if (shaded && r>=3.5) {
          const start=2*Math.round(steps*0.29),end=2*Math.round(steps*0.46);
          sew(0,'虹膜暗部',shadowTint,fan.slice(start,end+1));
          sew(0,'虹膜',tint,[...fan.slice(end,-1),...fan.slice(0,start+1)]);
        } else sew(0,'虹膜',tint,fan);
        if (sclera.length>=7) {
          const band=sclera.map((p,i)=>{
            const inset=i%2 ? 0.22*Math.sin(Math.PI*i/(sclera.length-1)) : 0;
            return {x:p.x*(1-inset),y:p.y*(1-inset)};
          });
          const whites=pixels.filter(p=>Math.abs(p.x)>0.58*r && p.value>Math.max(mid+58,150));
          if (whites.length) sew(1,'眼白',nearest(medianColor(whites)),band);
        }
      }
      // Work across a slit to taper both ends, including small eyes with
      // too few parallel columns to draw a pointed tip lengthwise.
      const pupilPath=slit ? columns(cy-ry-0.14,cy+ry+0.14,y=>{
        const half=Math.max(0.18,rx*(1-Math.abs((y-cy)/(ry+0.14))**1.6));
        return [cx-half,cx+half];
      }).map(({x,y})=>({x:y,y:x})) : oval(cx,cy,rx+0.11,ry+0.11);
      sew(1,'瞳孔',darkest,pupilPath);
      // A broad reflection on the cornea sits below its specular point.
      // Use the measured arc in a dark eye, never mirror the other eye.
      if (slit===undefined && rx>2.3 && ry>2.3 && delta>12) {
        const haze=central.filter(p=>p.value>mid+8 && p.value<mid+64 &&
          ((p.x-cx)/rx)**2+((p.y-cy)/ry)**2<0.7);
        if (haze.length>central.length*0.055) {
          const sheen=columns(cx-0.78*rx,cx+0.78*rx,x=>{
            const column=haze.filter(p=>Math.abs(p.x-x)<0.42);
            if (column.length<2) return;
            const y=column.reduce((s,p)=>s+p.y,0)/column.length;
            const half=clamp(column.length*mm*mm/1.65,0.2,0.34*ry);
            const limit=ry*Math.sqrt(0.95-((x-cx)/rx)**2);
            return [Math.max(y-half,cy-limit),Math.min(y+half,cy+limit)];
          });
          const c=medianColor(haze);
          const ink=nearest({r:c.r*0.75,g:c.g*0.78,b:c.b*0.82});
          if (ink!==darkest && sheen.length>=6) sew(2,'角膜映光',ink,sheen);
        }
      }
    } else {
      const vivid=pixels.filter(p=>p.r-p.g>28 && p.g-p.b<0.75*(p.r-p.g));
      const base=nearest(medianColor(vivid.length>pixels.length*0.12 ? vivid : pixels));
      const upper=pixels.filter(p=>p.y<-0.35*r);
      const bridge=upper.length ? nearest(upper[upper.length>>2]) : base;
      // Break up a broad, dark muzzle with a graded underside and curved
      // shafts. Fit the tone to the observed lower rim rather than adding
      // a second solid layer over the whole nose.
      const lower=pixels.filter(p=>p.y>0.32*r);
      const under=lower.length ? nearest(lower[Math.floor(lower.length*0.24)]) : base;
      if (r>5 && under!==base && labs[under].l<labs[base].l-4) {
        const surfaces=(part:number)=>columns(left,right,x=>{
          const ends=span(x);
          if (!ends) return;
          const [a,b]=ends;
          const k=Math.abs(x/r), wave=0.047*Math.sin(5.1*x)+0.029*Math.sin(9*x);
          const u=bridge===base ? a : a+(b-a)*(0.19+0.16*k*k+wave);
          const v=a+(b-a)*(0.83-0.22*k*k+wave);
          if (part===0) return [a,u+0.06];
          return part===1 ? [Math.max(a,u-0.06),v+0.06] : [v-0.06,b];
        }).map(({x,y})=>{
          const [a,b]=span(x)!;
          const t=clamp((y-a)/(b-a),0,1);
          return {x:x+0.06*x*Math.sin(Math.PI*t),y};
        });
        if (bridge!==base) sew(0,'鼻梁明暗',bridge,surfaces(0));
        sew(0,'鼻翼',base,surfaces(1));
        sew(0,'鼻底暗部',under,surfaces(2));
      } else if (base===bridge || r<3) sew(0,'鼻翼',base,columns(left,right,span));
      else {
        // Complementary passes share a seam, not two full fills.
        const split=(x:number,top:boolean):[number,number]|undefined=>{
          const ends=span(x);
          if (!ends) return;
          const [a,b]=ends;
          const t=clamp(0.28+0.19*(x/r)**2+0.024*Math.sin(8*x),0.18,0.64);
          const y=a+(b-a)*t;
          return top ? [a,y+0.065] : [y-0.065,b];
        };
        sew(0,'鼻翼',base,columns(left,right,x=>split(x,false)));
        sew(0,'鼻梁明暗',bridge,columns(left,right,x=>split(x,true)));
      }
      edge=nearest(pixels[Math.floor(pixels.length*0.07)]);
      for (const sign of [-1,1]) {
        const slot=nostril(pixels,sign,r,mid,w);
        if (!slot) continue;
        sew(1,'鼻孔',nearest(slot.color),slot.path);
        const light=wingLight(sample,slot.rim,sign,r,mid,ring);
        if (light && nearest(light.color)!==base) sew(1,'鼻翼反光',nearest(light.color),light.path);
      }
      const groove=noseCleft(sample,r,ring[16].y);
      if (groove) sew(1,'鼻中线',nearest(groove.color),groove.path);
    }
    sew(3,eye?'眼睑':'鼻缘',edge,simplifyPolyline([...ring,ring[0]],0.06));
    // Only keep a compact reflection actually present in the source.
    const bright=pixels.filter(p=>Math.hypot(p.x,p.y)<0.8*r && Math.abs(p.x)<0.55*r &&
      p.value>mid+42 && p.value>145);
    const score=(p:Sample)=>p.value-110*Math.hypot(p.x,p.y)/r;
    const peak=bright.sort((a,b)=>score(a)-score(b)).at(-1);
    if (peak) {
      const spot=bright.filter(p=>distance(p,peak)<r*0.24 && p.value>=peak.value-34);
      const x=spot.reduce((s,p)=>s+p.x,0)/spot.length;
      const y=spot.reduce((s,p)=>s+p.y,0)/spot.length;
      const size=clamp(Math.sqrt(spot.length/Math.PI)*mm,0.41,r*0.19);
      // Avoid drawing a catchlight onto the fur when a pale pixel lies
      // on the rim. Only move it within the measured spot's own radius.
      for (const shift of [0,0.5,1]) {
        const scale=1-shift*size/Math.max(size,Math.hypot(x,y));
        const glint=oval(x*scale,y*scale,size,size);
        if (glint.length<4 || !glint.every(p=>pointInRing(p,ring))) continue;
        sew(4,eye?'眼部反光':'鼻头反光',nearest(peak),glint);
        break;
      }
    }
    if (blocked || !pending.some(p=>p.pass===0)) continue;
    accepted.push(hint);
    for (const pixel of pixels) mask[pixel.id]=1;
    for (const {pass,layer} of pending) {
      const group=passes[pass].find(l=>l.name===layer.name && l.color===layer.color);
      if (group) group.paths.push(...layer.paths);
      else passes[pass].push(layer);
    }
  }
  for (const pass of passes) layers.push(...pass.sort((a,b)=>a.color-b.color));
  return {mask,layers,accepted};
}
