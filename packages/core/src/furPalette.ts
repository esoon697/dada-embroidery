import { labDistanceSq, rgbToLab, type QuantizedImage, type Rgb, type RgbaImage } from './color.js';
import type { FeatureHint } from './furFeatures.js';

/** A small eye or nose can be too rare to win a spool during whole-image
 * quantization. Reserve observed extremes and pigment when there are spare
 * close shades. Reassign coat pixels, keeping the original colour limit. */
export function featurePalette(source:RgbaImage,work:RgbaImage,q:QuantizedImage,mm:number,hints:FeatureHint[]) {
  const {width:w,height:h,data}=source;
  const {palette,counts,labels}=q;
  if (palette.length<5) return;
  const light=(c:Rgb)=>0.3*c.r+0.6*c.g+0.1*c.b;
  const chroma=(c:Rgb)=>Math.max(c.r,c.g,c.b)-Math.min(c.r,c.g,c.b);
  const pigments:Rgb[]=[];
  let low=255,high=0;
  for (const {center,radius,kind} of hints) {
    const samples:Rgb[]=[];
    const r=radius*0.83/mm, cx=center.x/mm,cy=center.y/mm;
    const stride=Math.max(1,Math.floor(r/40));
    for (let y=Math.max(0,Math.floor(cy-r));y<Math.min(h,cy+r);y+=stride) {
      for (let x=Math.max(0,Math.floor(cx-r));x<Math.min(w,cx+r);x+=stride) {
        const i=(y*w+x)*4;
        if ((x+0.5-cx)**2+(y+0.5-cy)**2>r*r || data[i+3]<=8) continue;
        samples.push({r:data[i],g:data[i+1],b:data[i+2]});
      }
    }
    if (samples.length<12) continue;
    samples.sort((a,b)=>light(a)-light(b));
    const a=light(samples[Math.floor(samples.length*0.02)]), b=light(samples[samples.length-2]);
    if (b-a<22) continue;
    low=Math.min(low,a); high=Math.max(high,b);
    // Pink noses can occupy only a corner of a tilted hint. Prefer
    // red over amber there so a cream muzzle cannot take the nose spool.
    const pigment=kind==='eye' ? chroma : (c:Rgb)=>c.r-c.g-0.65*(c.g-c.b);
    samples.sort((a,b)=>pigment(b)-pigment(a));
    const vivid=samples.slice(0,Math.ceil(samples.length*0.24));
    const average=(k:keyof Rgb)=>Math.round(vivid.reduce((n,c)=>n+c[k],0)/vivid.length);
    const tint={r:average('r'),g:average('g'),b:average('b')};
    if (chroma(tint)>21 && pigment(tint)>14) pigments.push(tint);
  }
  if (low>=high) return;
  const labs=palette.map(rgbToLab);
  const darkest=labs.reduce((best,c,i)=>c.l<labs[best].l ? i : best,0);
  const brightest=labs.reduce((best,c,i)=>c.l>labs[best].l ? i : best,0);
  const reserved=new Set([darkest,brightest]);
  const set=(i:number,c:Rgb)=>{
    palette[i]=c;
    labs[i]=rgbToLab(c);
    reserved.add(i);
  };
  if (low<80 && light(palette[darkest])>22) {
    const c=palette[darkest];
    set(darkest,{r:Math.round(c.r*0.49),g:Math.round(c.g*0.46),b:Math.round(c.b*0.48)});
  }
  if (high>170 && light(palette[brightest])<241) {
    const c=palette[brightest];
    set(brightest,chroma(c)>21 ? {r:249,g:227,b:197} : {r:248,g:245,b:239});
  }
  for (const tint of pigments.sort((a,b)=>chroma(b)-chroma(a))) {
    if (reserved.size>=Math.min(5,palette.length-3)) break;
    const target=rgbToLab(tint);
    const nearest=labs.reduce((j,c,i)=>labDistanceSq(c,target)<labDistanceSq(labs[j],target) ? i : j,0);
    if (labDistanceSq(labs[nearest],target)<8**2) { reserved.add(nearest); continue; }
    let score=Infinity, index=-1;
    for (let i=0;i<labs.length;i++) if (!reserved.has(i)) {
      for (let j=0;j<labs.length;j++) if (i!==j && !reserved.has(j)) {
        const d=labDistanceSq(labs[i],labs[j])*(1+counts[i]*12/labels.length);
        if (d<score) { index=i; score=d; }
      }
    }
    if (score<24**2) set(index,tint);
  }
  counts.fill(0);
  let total=0;
  for (let p=0;p<labels.length;p++) {
    if (labels[p]<0) continue;
    const i=p*4, rgb=work.data;
    const lab=rgbToLab({r:rgb[i],g:rgb[i+1],b:rgb[i+2]});
    let best=Infinity;
    for (let j=0;j<labs.length;j++) {
      const d=labDistanceSq(labs[j],lab);
      if (d<best) { best=d; labels[p]=j; }
    }
    counts[labels[p]]++; total++;
  }
  q.coverage=counts.map(n=>n/Math.max(1,total));
  // Keep the tonal assignments, but separate the mid-value spools on a
  // predominantly black coat. Reserve near-white for the observed glint.
  const mean=labs.reduce((s,c,i)=>s+c.l*q.coverage[i],0);
  if (mean<38) for (let i=0;i<palette.length;i++) {
    if (i===brightest || i===darkest || labs[i].l<mean) continue;
    const c=palette[i], gain=1+Math.min(0.23,(labs[i].l-mean)*0.012);
    const lift=(v:number)=>Math.min(255,Math.round(v*gain));
    palette[i]={r:lift(c.r),g:lift(c.g),b:lift(c.b)};
  }
}
