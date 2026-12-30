import type { ProjectSnapshot } from './project.js';
import { hexToRgb } from './color.js';

export type ThreadView = { diameterMm:number; fabric:string; lightDeg:number; resolution?:number };
export type ThreadRendering = {
  width:number; height:number; pixels:Uint8ClampedArray;
  areaMm2:number; canvasPercent:number; visible:{hex:string;percent:number}[];
};

/** Orthographic preview in stitch order. Each normal move deposits a round
 * strand with a directional highlight and recessed ends. No jump, trim or
 * color change deposits material. Coverage counts the uppermost thread once.
 * Resolution and total shaded samples have independent limits. */
export function simulateThread(project:ProjectSnapshot, view:ThreadView):ThreadRendering {
  const {widthMm:w,heightMm:h}=project.design.canvas;
  const {stitches,colorBlocks}=project;
  const diameter=Math.min(0.65,Math.max(0.18,view.diameterMm));
  const size=Math.round(Math.max(128,Math.min(2048,view.resolution??1440)));
  const scale=size/Math.max(w,h);
  const width=Math.ceil(w*scale),height=Math.ceil(h*scale);
  const pixels=new Uint8ClampedArray(width*height*4);
  const top=new Uint32Array(width*height);
  const cloth=hexToRgb(view.fabric);
  const rad=view.lightDeg*Math.PI/180, lx=Math.cos(rad),ly=Math.sin(rad);
  const wave=(i:number)=>Math.cos((i+0.5)*Math.PI*2/(scale*0.52));
  const warp=Array.from({length:width},(_,x)=>wave(x));
  for (let y=0;y<height;y++) {
    const weft=wave(y);
    for (let x=0;x<width;x++) {
      const i=4*(y*width+x);
      const shade=0.975+0.028*warp[x]!+0.03*weft;
      pixels[i]=cloth.r*shade; pixels[i+1]=cloth.g*shade; pixels[i+2]=cloth.b*shade; pixels[i+3]=255;
    }
  }
  const palette=new Map(project.embroidery.threadPalette.map(t=>[t.id,t.hex]));
  const colors=colorBlocks.map(b=>palette.get(b.threadColorId)??'#808080');
  const rgb=colors.map(hexToRgb);
  const radius=diameter*scale*0.5;
  const reach=radius*1.35+0.6;
  let block=0, budget=55_000_000;
  for(let i=1;i<stitches.length;i++) {
    const a=stitches[i-1]!, b=stitches[i]!;
    if (b.kind!=='normal') continue;
    while (block+1<colorBlocks.length && colorBlocks[block+1]!.startStitch<=i) block++;
    const color=rgb[block];
    if (!color) continue;
    const ax=a.x*scale-0.5, ay=a.y*scale-0.5, dx=(b.x-a.x)*scale,dy=(b.y-a.y)*scale;
    const len=Math.hypot(dx,dy);
    if (len<1e-6) continue;
    const ux=dx/len,uy=dy/len;
    const light=ux*ly-uy*lx;
    // Scan along the longer axis to avoid testing a long diagonal's bounding box.
    const flip=Math.abs(dy)>Math.abs(dx);
    const start=flip?ay:ax, end=start+(flip?dy:dx);
    const from=Math.max(0,Math.ceil(Math.min(start,end)-reach));
    const to=Math.min((flip?height:width)-1,Math.floor(Math.max(start,end)+reach));
    for(let u=from;u<=to;u++) {
      const t=Math.max(0,Math.min(1,(u-start)/(end-start)));
      const center=flip?ax+dx*t:ay+dy*t;
      const lo=Math.max(0,Math.ceil(center-1.42*reach)),hi=Math.min((flip?width:height)-1,Math.floor(center+1.42*reach));
      budget-=hi-lo+1;
      if (budget<0) throw new RangeError('针迹密度超出仿真预算，请降低分辨率或缩小绣幅。');
      for(let v=lo;v<=hi;v++) {
        const x=flip?v:u, y=flip?u:v, px=x-ax,py=y-ay;
        const along=px*ux+py*uy, normal=py*ux-px*uy;
        const cap=Math.max(0,-along,along-len);
        const d2=normal*normal+cap*cap;
        if (d2>reach*reach) continue;
        const d=Math.sqrt(d2);
        const index=y*width+x, k=index*4;
        if (d<=radius) top[index]=block+1;
        const alpha=Math.min(1,Math.max(0,radius+0.5-d));
        const shadow=1-0.18*(1-alpha)*Math.max(0,1-d/reach);
        const cross=Math.min(1,Math.max(-1,normal/radius));
        const z=Math.sqrt(1-cross*cross);
        const endShade=0.76+0.24*Math.min(1,Math.max(0,Math.min(along,len-along)/radius));
        const shade=(0.63+0.34*z+0.18*light*cross)*endShade;
        const highlight=Math.max(0,1-7*(cross-light*0.42)**2)**2*(10+27*light*light)*endShade;
        const bg=shadow*(1-alpha);
        pixels[k]=pixels[k]!*bg+(color.r*shade+highlight)*alpha;
        pixels[k+1]=pixels[k+1]!*bg+(color.g*shade+highlight)*alpha;
        pixels[k+2]=pixels[k+2]!*bg+(color.b*shade+highlight)*alpha;
      }
    }
  }
  const counts=new Uint32Array(colors.length);
  let covered=0;
  for(const id of top) if(id) { counts[id-1]=counts[id-1]!+1; covered++; }
  const byColor=new Map<string,number>();
  colors.forEach((hex,i)=>byColor.set(hex,(byColor.get(hex)??0)+counts[i]!));
  return {width,height,pixels,areaMm2:covered/(scale*scale),canvasPercent:covered*100/top.length,
    visible:[...byColor].map(([hex,n])=>({hex,percent:n*100/Math.max(1,covered)})).sort((a,b)=>b.percent-a.percent)};
}
