import type { FurAnalysis } from './artwork.js';
import { labDistanceSq, rgbToLab, rgbToHex } from './color.js';
import { createPathObject, type PathObject, type RasterRecipe } from './design.js';
import { furProfiles, furRuns, orderFurRuns, strandNoise, whiskerPaths, type FurProfile } from './fur.js';
import type { furFeatures } from './furFeatures.js';
import { joinShades, routeCoat, spliceCoat } from './furRouting.js';
import { distance } from './geometry.js';
import { furTufts } from './furTufts.js';
import { tonePaths, visibleBridge } from './tone.js';
import type { Vec2 } from './units.js';

type FurInput=Parameters<typeof tonePaths>[0] & {
  profile:FurProfile;
  features?:ReturnType<typeof furFeatures>;
  direction?:(point:Vec2)=>Vec2;
  whiskers?:Vec2[][];
};
type Pass=NonNullable<RasterRecipe['furPass']>;
type Span={start:number;end:number;color:number};

export function furPaths(input:FurInput):{objects:PathObject[];furAnalysis:FurAnalysis} {
  const {q,mm,offset,options,assetId,profile,whiskers,direction,warnings}=input;
  const {width:w,height:h,palette,labels}=q;
  const step=Math.min(0.16,mm*0.65);
  const pitch=profile.pitch*100/Math.max(75,Math.min(115,options.furDensity??100));
  const pixel=(x:number,y:number)=>x<0 || y<0 || x>=w*mm || y>=h*mm ? -1 : Math.floor(y/mm)*w+Math.floor(x/mm);
  const features=input.features ?? {mask:new Uint8Array(labels.length),layers:[]};
  const selection=input.field?.selection?.slice() ?? new Uint8Array(labels.length).fill(1);
  for (let p=0;p<labels.length;p++) if (features.mask[p]) selection[p]=0;
  const clear=(a:Vec2,b:Vec2)=>visibleBridge(q,a,b,mm,undefined,selection);
  const labs=palette.map(rgbToLab);
  const light=labs.map(c=>c.l);
  const diff=labs.map(a=>labs.map(b=>Math.sqrt(labDistanceSq(a,b))));
  const allowed=diff.map(row=>row.map(d=>d<=24));
  const close=diff.map(row=>row.map(d=>d<=13));
  const body:Vec2[][][]=palette.map(()=>[]);
  const shadows:Vec2[][][]=palette.map(()=>[]);
  const tips:Vec2[][][]=palette.map(()=>[]);
  const rasterPaths:Vec2[][][]=palette.map(()=>[]);
  let total=0,rows=0,tracks=0,blendedTips=0,whiskerRuns=0;
  function charge(count:number) {
    total+=count;
    if (total>360000) throw new Error('毛发针数过多，请缩小图案或降低密度。');
  }

  // Break at sustained contrast boundaries. For nearby shades choose a
  // quantile over a segment of hair, with a related phase across its tuft.
  function emit(path:Vec2[],tuft:number,lane:number) {
    const row=rows++;
    const before=total;
    const colors=path.map(({x,y})=>labels[pixel(x,y)]);
    const middle=path[Math.floor(path.length/2)];
    const id=pixel(middle.x,middle.y);
    const confidence=input.field ? Math.hypot(input.field.x[id],input.field.y[id]) : 0;
    const local=profile===furProfiles.curly && confidence>0.6
      ? {...profile,length:profile.length+Math.min(0.65,(confidence-0.6)*1.625)} : profile;
    const spans:Span[]=[];
    const phase=(strandNoise(tuft,0)+lane*0.382+3)%1;
    const threshold=0.09+0.82*phase;
    const stride=Math.round((profile.length>3 ? 4.3 : 3.2)/step);
    const edge=Math.max(2,Math.ceil(0.46/step));
    for (let start=0;start<colors.length;) {
      let end=Math.min(colors.length,start+stride);
      if (colors.length-end<stride*0.5) end=colors.length;
      for (let i=start+edge;i<end && i+edge<=colors.length;i++) {
        const a=colors[i-1];
        if (diff[a][colors[i]]<14) continue;
        let stable=true;
        for (let k=1;k<edge;k++) {
          if (diff[a][colors[i+k]]<12 || diff[colors[i]][colors[i-1-k]]<12) { stable=false; break; }
        }
        if (stable) { end=i; break; }
      }
      const ordered=colors.slice(start,end);
      // Share a little of the neighbouring strand's colour across the
      // breadth of the tuft. Keep contrast edges and pale glints local.
      if (palette.length>=5 && (phase<0.24 || phase>0.76)) {
        const side=lane%2 ? 1 : -1;
        for (let j=start+1;j<end;j+=2) {
          const a=path[j-1], b=path[j], k=side*0.82/distance(a,b);
          const p=pixel(b.x-(b.y-a.y)*k,b.y+(b.x-a.x)*k);
          if (p>=0 && selection[p] && labels[p]>=0 && diff[colors[j]][labels[p]]<=17) ordered.push(labels[p]);
        }
      }
      ordered.sort((a,b)=>light[a]-light[b]);
      const color=ordered[Math.floor(ordered.length*threshold)];
      const prev=spans.at(-1);
      if (prev && diff[prev.color][color]<6) prev.end=end;
      else spans.push({start,end,color});
      start=end;
    }
    for (let i=0;i<spans.length;i++) {
      const {start,end,color}=spans[i];
      const next=spans[i+1];
      let first=start,stop=end;
      // Short outliers at either end must not carry a dark lane across
      // a hard edge merely because it won the interior quantile.
      while (first<stop && diff[color][colors[first]]>26) first++;
      while (stop>first && diff[color][colors[stop-1]]>26) stop--;
      if (stop-first<2) continue;
      if (next && stop===end && allowed[color][next.color]) {
        const n=Math.min(Math.floor((next.end-end)/3), Math.round(profile.overlap*(0.58+0.42*strandNoise(row,end))/step));
        if (n*step>=0.32) { stop+=n; blendedTips++; }
      }
      const prev=spans[i-1];
      // Allocate existing lanes to the late passes. A dark lock lying
      // over a light patch must not get folded into the earlier dark fill.
      const contrast=prev ? light[color]-light[prev.color] : 0;
      const passes=palette.length<4 || !prev || next || (end-start)*step<1.6 ? body :
        contrast<=-13 ? shadows : contrast>=13 ? tips : body;
      for (const curve of furRuns(path.slice(first,stop),row,local,clear)) {
        charge(curve.length);
        passes[color].push(curve);
      }
    }
    if (total>before) tracks++;
  }
  const stats=input.field && direction ? furTufts({
    field:{...input.field,selection},q,mm,profile,pitch,clear,direction,emit
  }) : {tufts:0,curls:0};
  const objects:PathObject[]=[];
  // Only protected pixels, or regions outside a selective fur brush, use
  // the normal raster. Remove coat and eye pixels from the routing mask too.
  if (!tracks || input.field?.selection) {
    if (!tracks) warnings.push('未找到连续毛向，已用普通混线。请在「局部修整」沿毛束画毛向引导。');
    const rest=labels.slice();
    for (let p=0;p<rest.length;p++) if (features.mask[p] || (tracks && selection[p])) rest[p]=-1;
    const raster=tonePaths({...input,field:undefined,q:{...q,labels:rest}});
    for (const obj of raster.objects) {
      for (const run of obj.rings) charge(run.length);
      if (!tracks || obj.sourceRef.kind!=='raster-trace') objects.push(obj);
      else {
        // These paths cannot overlap the coat. Share its spool change,
        // keeping all turns and starts in their own protected region.
        const group=rasterPaths[obj.sourceRef.paletteIndex];
        for (const run of obj.rings) {
          const points:Vec2[]=[];
          for (let i=0;i<run.length;i++) {
            const a=run[i-1], b=run[i];
            if (i) {
              const d=distance(a,b);
              // Keep whole steps until the last pair. Share a short
              // remainder between them instead of exceeding 2.4 mm.
              for (let u=0;d-u>2.4+1e-8;) {
                u+=d-u<2.73 ? (d-u)/2 : 2.4;
                points.push({x:a.x+(b.x-a.x)*u/d-offset.x,y:a.y+(b.y-a.y)*u/d-offset.y});
              }
            }
            points.push({x:b.x-offset.x,y:b.y-offset.y});
          }
          charge(points.length-run.length);
          if (points.length>1) group.push(points);
        }
      }
    }
    if (tracks) {
      const link=(a:Vec2,b:Vec2,c:number)=>visibleBridge({...q,labels:rest},a,b,mm,allowed[c]);
      joinShades(rasterPaths,diff,link);
      spliceCoat(rasterPaths,diff,link);
    }
  }
  function layer(pass:Pass,name:string,color:number,paths:Vec2[][],spacingMm:number) {
    if (!paths.length) return;
    const rings=paths.map(path=>path.map(p=>({x:p.x+offset.x,y:p.y+offset.y})));
    const fillColor=rgbToHex(palette[color]);
    const object=createPathObject({name:name+' '+(color+1),rings,fillColor,zOrder:objects.length,
      sourceRef:{kind:'raster-trace',assetId,paletteIndex:color,clusterColor:fillColor,
        rasterRecipe:{version:3,mode:'fur',furPass:pass,angleDeg:0,technique:'running',spacingMm}}});
    object.openContours=true;
    objects.push(object);
  }
  const order=palette.map((_,i)=>i).sort((a,b)=>light[a]-light[b]);
  const maxLength=Math.max(profile.length,2.4);
  // Reserve one substantial return per tonal role. Other accents ride
  // with their original colour to avoid one thread change per glint.
  for (const groups of [shadows,tips]) {
    const weights=groups.map(paths=>paths.reduce((sum,path)=>sum+path.length-1,0));
    const peak=Math.max(...weights);
    for (const color of order) {
      if (peak>=18 && color===weights.indexOf(peak)) continue;
      for (const path of groups[color]) body[color].push(path);
      groups[color]=[];
    }
  }
  for (const [pass,name,groups] of [['body','毛束',body],['shadow','暗纹',shadows],['tip','亮毛',tips]] as const) {
    for (const color of order) {
      if (!groups[color].length) continue;
      groups[color]=routeCoat(groups[color],(a,b,strict)=>
        visibleBridge(q,a,b,mm,(strict?close:allowed)[color],selection),maxLength);
    }
    if (pass==='body') {
      const link=(a:Vec2,b:Vec2,c:number)=>visibleBridge(q,a,b,mm,allowed[c],selection);
      joinShades(groups,diff,link);
      spliceCoat(groups,diff,link);
    }
    for (const color of order) {
      const paths=groups[color];
      layer(pass,name,color,orderFurRuns(pass==='body' ? rasterPaths[color].concat(paths) : paths),maxLength);
    }
  }
  for (const {name,color,paths} of features.layers) {
    for (const path of paths) charge(path.length);
    layer('feature',name,color,paths,2.4);
  }
  if (whiskers?.length) {
    const outsideFeatures=features.mask.map(v=>1-v);
    const accents=whiskerPaths(whiskers,q,light,mm,step,pixel,(a,b)=>visibleBridge(q,a,b,mm,undefined,
      features.layers.length ? outsideFeatures : undefined));
    if (!accents.size) warnings.push('胡须太短或在透明区域内，未生成胡须针迹。');
    for (const [color,paths] of accents) {
      for (const path of paths) charge(path.length);
      whiskerRuns+=paths.length;
      layer('whisker','胡须',color,paths,1.85);
    }
  }
  return {objects,furAnalysis:{...stats,tracks,blendedTips,whiskerRuns,featureLayers:features.layers.length}};
}
