import { describe, expect, it } from 'vitest';
import type { QuantizedImage } from '../src/color.js';
import { furProfiles, type FurProfile } from '../src/fur.js';
import { furTufts } from '../src/furTufts.js';
import type { Vec2 } from '../src/units.js';

const mm=0.2, width=100, height=80;
const size=width*height, area=mm*mm*size;
const dist=(a:Vec2,b:Vec2)=>Math.hypot(a.x-b.x,a.y-b.y);
const length=(path:Vec2[])=>path.slice(1).reduce((s,p,i)=>s+dist(p,path[i]),0);

function swatch(profile:FurProfile,options:{
  strength?: number; reverse?: boolean; masked?: boolean; density?: number;
}={}) {
  const q:QuantizedImage={width,height,labels:new Int16Array(size),palette:[{r:80,g:70,b:60}],
    coverage:[1],counts:[size],skippedPixels:0};
  const field={x:new Float32Array(size).fill(options.strength??0),y:new Float32Array(size),
    selection:new Uint8Array(size).fill(1)};
  if (options.masked) {
    for (let i=0;i<size;i++) {
      if (i%width<8) q.labels[i]=-1;
      if (i%width>=92) field.selection[i]=0;
    }
  }
  // The cut between the mask strips has no pixels of its own. Only testing
  // the actual segments can catch a crossing between two valid samples.
  const clear=(a:Vec2,b:Vec2)=>!options.masked || (a.x<10)===(b.x<10);
  const groups:{lane:number;path:Vec2[]}[][]=[];
  const stats=furTufts({field,q,mm,profile,pitch:profile.pitch/(options.density??1),clear,
    direction:()=>({x:options.reverse ? -1 : 1,y:0}),
    emit:(path,tuft,lane)=>(groups[tuft]??=[]).push({lane,path})});
  const paths=groups.flat().map(row=>row.path);
  const total=paths.reduce((sum,p)=>sum+length(p),0);
  return {stats,groups,paths,total};
}

describe('physical fur bundles',()=>{
  it('forms repeatable groups with shorter outer tips on the requested side',()=>{
    for (const reverse of [false,true]) {
      const {stats,groups,paths}=swatch(furProfiles.long,{reverse});
      expect(groups.length).toBe(stats.tufts);
      expect(groups.some(group=>group.length>=5)).toBe(true);
      expect(paths.every(p=>(p[0].x>p.at(-1)!.x)===reverse)).toBe(true);
      for (const group of groups) {
        expect(group[0].lane).toBe(0);
        const centre=group[0].path;
        const tip=centre.at(-1)!;
        // Neighbours stop short of the spine tip and draw closer towards it.
        for (const {path} of group.slice(1)) {
          expect((tip.x-path.at(-1)!.x)*(reverse ? -1 : 1)).toBeGreaterThan(-0.15);
        }
      }
    }
    expect(swatch(furProfiles.short).paths).toEqual(swatch(furProfiles.short).paths);
  });

  it('builds open locks of both handedness and loosens them under strong guidance',()=>{
    const loose=swatch(furProfiles.curly);
    const guided=swatch(furProfiles.curly,{strength:1});
    expect(loose.stats.curls).toBeGreaterThan(guided.stats.curls+5);
    const turns=loose.groups.filter(g=>g.length>=3).map(g=>{
      const p=g[0].path;
      return (p.at(-1)!.y-p.at(-2)!.y)-(p[1].y-p[0].y);
    });
    expect(turns.some(t=>t>0.14)).toBe(true);
    expect(turns.some(t=>t< -0.14)).toBe(true);
    expect(loose.paths.every(p=>dist(p[0],p.at(-1)!)>0.45)).toBe(true);
  });

  it('uses the physical line budget for all four profiles and responds to density',()=>{
    for (const profile of Object.values(furProfiles)) {
      const {paths,total}=swatch(profile);
      expect(total*profile.pitch/area).toBeGreaterThan(0.75);
      expect(total*profile.pitch/area).toBeLessThan(1.15);
      expect(paths.every(p=>p.every((b,i)=>!i || dist(p[i-1],b)<=mm*0.65+1e-8))).toBe(true);
      const sparse=swatch(profile,{density:0.75});
      const dense=swatch(profile,{density:1.15});
      expect(dense.total).toBeGreaterThan(sparse.total*1.25);
    }
  });

  it('fills spaces between bundles without replacing the open arcs with a raster',()=>{
    for (const profile of Object.values(furProfiles)) {
      const {paths}=swatch(profile);
      // Estimate bare fabric before colour segmentation. Mark grid centres
      // within a 0.38 mm thread footprint, including the end caps.
      const covered=new Uint8Array(size);
      for (const path of paths) for (let i=1; i<path.length; i++) {
        const a=path[i-1], b=path[i], dx=b.x-a.x, dy=b.y-a.y;
        const u=Math.floor(a.x/mm),v=Math.floor(a.y/mm);
        for (let y=Math.max(0,v-2); y<=v+2 && y<height; y++) {
          for (let x=Math.max(0,u-2); x<=u+2 && x<width; x++) {
            const px=(x+0.5)*mm-a.x, py=(y+0.5)*mm-a.y;
            const t=Math.max(0,Math.min(1,(px*dx+py*dy)/(dx*dx+dy*dy)));
            if ((px-t*dx)**2+(py-t*dy)**2<0.19**2) covered[y*width+x]=1;
          }
        }
      }
      const ratio=covered.reduce((s,n)=>s+n,0)/size;
      expect(ratio).toBeGreaterThan(profile===furProfiles.curly ? 0.91 : 0.965);
    }
  });

  it('rejects an oversized coverage grid before allocating it',()=>{
    expect(()=>swatch(furProfiles.short,{density:1000})).toThrow('毛束范围过大');
  });

  it('clips each neighbour independently at the mask, selection, and a subpixel cut',()=>{
    for (const profile of Object.values(furProfiles)) {
      const {paths}=swatch(profile,{masked:true});
      expect(paths.some(path=>path[0].x<10)).toBe(true);
      expect(paths.some(path=>path[0].x>10)).toBe(true);
      expect(paths.every(path=>path.every(p=>p.x>=8*mm && p.x<92*mm && p.y>=0 && p.y<height*mm
        && (p.x<10)===(path[0].x<10)))).toBe(true);
    }
  });
});
