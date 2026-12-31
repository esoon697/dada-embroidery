import { newId, objectBounds, type DesignObject, type PathObject, type ProjectSnapshot, type Vec2 } from '@aemb/core';
import { transformControls } from './ObjectTransform';

export type Placement = NonNullable<DesignObject['sourceRef']['motif']>;
export type Arrangement = { x?: number; y?: number; width?: number; height?: number; rotate?: number };
export const identity = (id: string): Placement => ({id, scale:1, dx:0, dy:0, angle:0});

export function motifOf(object: DesignObject): Placement | undefined {
  const m = object.sourceRef.motif;
  return object.type === 'path' && m && typeof m.id === 'string' && m.id && m.scale > 0 &&
    [m.scale,m.dx,m.dy,m.angle].every(Number.isFinite) ? m : undefined;
}

export function boundsOf(objects: readonly DesignObject[]) {
  let x=Infinity, y=Infinity, right=-Infinity, bottom=-Infinity;
  for (const o of objects) {
    const b=objectBounds(o);
    x=Math.min(x,b.minX); y=Math.min(y,b.minY);
    right=Math.max(right,b.maxX); bottom=Math.max(bottom,b.maxY);
  }
  return {x,y,width:right-x,height:bottom-y};
}

export function placementMap(m: Placement) {
  const radians=m.angle*Math.PI/180;
  const c=Math.cos(radians)*m.scale, s=Math.sin(radians)*m.scale;
  return ({x,y}:Vec2) => ({x:c*x-s*y+m.dx, y:s*x+c*y+m.dy});
}

export function inverseMap(m: Placement) {
  const invert=placementMap({id:m.id,angle:-m.angle,scale:1/m.scale,dx:0,dy:0});
  return ({x,y}:Vec2) => invert({x:x-m.dx,y:y-m.dy});
}

function compose(current:Placement, change:Placement):Placement {
  const origin=placementMap(change)({x:current.dx,y:current.dy});
  return {id:current.id,dx:origin.x,dy:origin.y,angle:(current.angle+change.angle)%360,scale:current.scale*change.scale};
}

// Absolute X/Y and proportional sizing use the top-left corner. Rotation uses the motif center.
export function arrangement(bounds: ReturnType<typeof boundsOf>, patch:Arrangement) {
  const {x,y,width,height}=bounds;
  const scale=patch.width !== undefined && width ? patch.width/width
    : patch.height !== undefined && height ? patch.height/height : 1;
  const angle=patch.rotate ?? 0;
  if (!(scale>0) || ![x,y,scale,angle,patch.x??x,patch.y??y].every(Number.isFinite)) {
    throw new Error('请输入有效的位置与尺寸。');
  }
  const pivot=angle ? {x:x+width/2,y:y+height/2} : {x,y};
  const change={...identity(''),scale,angle};
  const mapped=placementMap(change)(pivot);
  change.dx=pivot.x-mapped.x+(patch.x??x)-x;
  change.dy=pivot.y-mapped.y+(patch.y??y)-y;
  return change;
}

export function reposition(current:Placement, bounds:ReturnType<typeof boundsOf>, patch:Arrangement) {
  return compose(current,arrangement(bounds,patch));
}

function transformGeometry(path:PathObject, m:Placement, map:ReturnType<typeof placementMap>) {
  path.rings=path.rings.map(ring=>ring.map(map));
  const recipe=path.sourceRef.rasterRecipe;
  if(recipe) {
    if(m.angle) recipe.angleDeg=((recipe.angleDeg+m.angle)%180+180)%180;
    if(recipe.column) {
      recipe.column.center=recipe.column.center.map(map);
      recipe.column.minWidthMm*=m.scale;
      recipe.column.maxWidthMm*=m.scale;
    }
  }
}

export function placedPaths(paths:readonly PathObject[], m:Placement) {
  const map=placementMap(m);
  return paths.map(path=>{
    const placed={...path,sourceRef:{...structuredClone(path.sourceRef),motif:m}};
    transformGeometry(placed,m,map);
    return placed;
  });
}

export function projectPlacement(project:ProjectSnapshot, sourceId:string) {
  const first=project.design.objects.find(o=>o.sourceRef.artworkSourceId===sourceId);
  return first && motifOf(first) || identity(sourceId);
}

export function layoutRisk(objects:readonly DesignObject[], others:readonly DesignObject[], widthMm:number,heightMm:number) {
  const b=boundsOf(objects);
  const outside=b.x < -0.001 || b.y < -0.001 || b.x+b.width > widthMm+0.001 || b.y+b.height > heightMm+0.001;
  const overlaps=others.some(o=>{
    if(!o.visible) return false;
    const box=objectBounds(o);
    return box.maxX>b.x && box.maxY>b.y && box.minX<b.x+b.width && box.minY<b.y+b.height;
  });
  return {outside,overlaps};
}

export function motifMembers(objects:readonly DesignObject[], id:string) {
  return objects.filter((o):o is PathObject=>o.type==='path' && motifOf(o)?.id===id);
}

export function arrangeMotif(project:ProjectSnapshot,id:string,patch:Arrangement) {
  const members=motifMembers(project.design.objects,id);
  if(!members.length || members.some(o=>o.locked)) throw new Error('图案包含锁定分区，请先解锁。');
  const change=arrangement(boundsOf(members),patch);
  const map=placementMap(change);
  const ids=new Set(members.map(o=>o.id));
  const now=new Date().toISOString();
  for(const path of members) {
    path.sourceRef.motif=compose(motifOf(path)!,change);
    transformGeometry(path,change,map);
    path.updatedAt=now;
  }
  for(const row of project.embroidery.objects) if(ids.has(row.designObjectId)) {
    transformControls(row,map);
    if(change.angle) row.parameters.angleDeg=((row.parameters.angleDeg+change.angle)%180+180)%180;
    row.status='stale';
  }
}

export function copyMotif(project:ProjectSnapshot,id:string,copyId:string) {
  const members=motifMembers(project.design.objects,id);
  const mapping=new Map<string,string>();
  let z=project.design.objects.reduce((max,o)=>Math.max(max,o.zOrder+1),0);
  let sequence=project.embroidery.objects.reduce((max,row)=>Math.max(max,row.sequence+1),0);
  for(const member of members.sort((a,b)=>a.zOrder-b.zOrder)) {
    const copy=structuredClone(member);
    copy.id=newId('obj');
    copy.name+=' 副本';
    copy.locked=false;
    copy.zOrder=z++;
    copy.sourceRef.motif=identity(copyId);
    delete copy.sourceRef.artworkSourceId;
    delete copy.sourceRef.regionKey;
    delete copy.sourceRef.localRegionKey;
    mapping.set(member.id,copy.id);
    project.design.objects.push(copy);
  }
  const rows=project.embroidery.objects.filter(row=>mapping.has(row.designObjectId)).sort((a,b)=>a.sequence-b.sequence);
  for(const row of rows) {
    project.embroidery.objects.push({...structuredClone(row),id:newId('emb'),designObjectId:mapping.get(row.designObjectId)!,
      sequence:sequence++,status:'stale'});
  }
  const b=boundsOf(members);
  const {widthMm,heightMm}=project.design.canvas;
  arrangeMotif(project,copyId,{x:Math.max(0,Math.min(widthMm-b.width,b.x+4)),y:Math.max(0,Math.min(heightMm-b.height,b.y+4))});
  return [...mapping.values()];
}
