import {describe,expect,it} from 'vitest';
import {hexToRgb, type QuantizedImage} from '../src/color.js';
import {furFeatures, type FeatureHint} from '../src/furFeatures.js';
import {distance} from '../src/geometry.js';
import type {Vec2} from '../src/units.js';

// Two eyes on a tilted axis. Only the first has a corneal reflection.
function portrait(slit=false) {
  const width=220,height=220,mm=0.15;
  const palette=['#151415','#614429','#b27d41','#9f6b59','#d9be98','#faf6ef'].map(hexToRgb);
  const q:QuantizedImage={width,height,palette,labels:new Int16Array(width*height),
    counts:[],coverage:[],skippedPixels:0};
  const image={width,height,data:new Uint8ClampedArray(width*height*4)};
  const hints:FeatureHint[]=[
    {kind:'eye',center:{x:12,y:6},radius:5},
    {kind:'eye',center:{x:24,y:15},radius:5},
    {kind:'nose',center:{x:11,y:20},radius:5},
  ];
  for (let j=0;j<height;j++) for(let i=0;i<width;i++) {
    let c=4;
    for (const {kind,center} of hints) {
      const u=(i+0.5)*mm-center.x, v=(j+0.5)*mm-center.y;
      const x=u*0.8+v*0.6,y=v*0.8-u*0.6;
      const d=Math.hypot(x/4.5,y/3.5);
      if (d>=1) continue;
      if (kind==='eye') {
        c=d>0.9 ? 0 : y<-1.8 ? 1 : 2;
        if (Math.hypot(x/(slit?0.36:2.1),y/2.1)<1) c=0;
        if (center===hints[0].center && Math.hypot(x+0.82,y+0.7)<0.53) c=5;
      } else {
        c=3;
        if (Math.hypot((Math.abs(x)-1.9)/0.82,y/1.15)<1) c=0;
      }
    }
    const id=j*width+i;
    q.labels[id]=c;
    const {r,g,b}=palette[c];
    image.data.set([r,g,b,255],id*4);
  }
  return {image,q,mm,hints,clear:(_a:Vec2,_b:Vec2)=>true};
}

describe('pet feature digitizing',()=>{
  it('reserves the eye interior and keeps pupil, outlines and observed highlight in sewing order',()=>{
    const input=portrait(), {layers,mask}=furFeatures(input);
    const order=layers.map(l=>l.name);
    for (const name of ['虹膜','瞳孔','眼睑','眼部反光','鼻翼','鼻孔','鼻缘']) expect(order).toContain(name);
    expect(order.indexOf('虹膜')).toBeLessThan(order.indexOf('瞳孔'));
    expect(order.indexOf('瞳孔')).toBeLessThan(order.indexOf('眼睑'));
    expect(order.indexOf('眼睑')).toBeLessThan(order.indexOf('眼部反光'));
    expect(order.indexOf('鼻翼')).toBeLessThan(order.indexOf('鼻孔'));
    const glints=layers.filter(l=>l.name==='眼部反光').flatMap(l=>l.paths);
    expect(glints).toHaveLength(1);
    expect(glints[0].every(p=>distance(p,{x:11.764,y:4.948})<1)).toBe(true);
    for (const {center} of input.hints) {
      const p=Math.floor(center.y/input.mm)*input.q.width+Math.floor(center.x/input.mm);
      expect(mask[p]).toBe(1);
    }
    expect(mask[0]).toBe(0);
    expect(layers.filter(l=>l.name==='鼻孔').flatMap(l=>l.paths)).toHaveLength(2);
  });

  it.each([true,false])('checks each actual chord and keeps executable stitch lengths, slit=%s',slit=>{
    const input=portrait(slit), seen=new Set<string>();
    function clear(a:Vec2,b:Vec2) {seen.add(JSON.stringify([a,b])); return true;}
    const {layers}=furFeatures({...input,clear});
    expect(layers.length).toBeGreaterThan(0);
    for (const {color,paths} of layers) {
      expect(input.q.palette[color]).toBeDefined();
      for (const path of paths) {
        expect(path.length).toBeGreaterThan(2);
        for (let i=1;i<path.length;i++) {
          const a=path[i-1],b=path[i];
          expect(seen.has(JSON.stringify([a,b]))).toBe(true);
          expect(distance(a,b)).toBeGreaterThanOrEqual(0.33);
          expect(distance(a,b)).toBeLessThanOrEqual(2.4);
        }
      }
    }
    if (slit) {
      const path=layers.find(l=>l.name==='瞳孔')!.paths[0];
      const span=(values:number[])=>Math.max(...values)-Math.min(...values);
      const across=span(path.map(p=>0.8*p.x+0.6*p.y));
      const down=span(path.map(p=>0.8*p.y-0.6*p.x));
      expect(down).toBeGreaterThan(across*2);
    }
  });

  it('does not reserve unsewn fabric if a hole interrupts a proposed pass',()=>{
    const input=portrait(), hints=input.hints.slice(0,1);
    const result=furFeatures({...input,hints,clear:(a,b)=>(a.x<12)===(b.x<12)});
    expect(result.layers).toEqual([]);
    expect(result.mask.some(Boolean)).toBe(false);
  });

  it('skips absent annotations, flat areas, and repeated marks',()=>{
    const input=portrait();
    expect(furFeatures({...input,hints:[]}).layers).toEqual([]);
    expect(furFeatures({...input,hints:[...input.hints,...input.hints]}).layers)
      .toEqual(furFeatures(input).layers);
    input.image.data.fill(255);
    expect(furFeatures(input).layers).toEqual([]);
  });
});
