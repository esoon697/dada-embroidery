import type { Vec2 } from './units.js';
import { distance } from './geometry.js';

type CanJoin = (a:Vec2,b:Vec2,strict:boolean)=>boolean;

/** Match free ends of whole lanes in mm. The graph stays a set of open
 * chains. It can reverse an already shaped lane, never re-grow its tip. */
export function routeCoat(paths:Vec2[][], clear:CanJoin, maxLength:number) {
  const count=paths.length*2;
  const links=new Int32Array(count).fill(-1);
  const parent=Int32Array.from(paths,(_,i)=>i);
  function root(i:number) {
    while (parent[i]!==i) {
      parent[i]=parent[parent[i]];
      i=parent[i];
    }
    return i;
  }
  const end=(id:number)=>paths[id>>1].at(id%2 ? -1 : 0)!;
  const inner=(id:number)=>paths[id>>1].at(id%2 ? -2 : 1)!;
  const cell=2.35;
  const cells=new Map<number,number[]>();
  const key=({x,y}:Vec2)=>Math.floor(y/cell)*65536+Math.floor(x/cell);
  const axis=Array.from(links,(_,id)=>{
    const a=inner(id), b=end(id), d=distance(a,b);
    return {x:(b.x-a.x)/d,y:(b.y-a.y)/d};
  });
  const merge=new Uint8Array(count);
  // First collect short tip turns. Only then allow a longer connector
  // which follows the local grain, through very similar thread shades.
  for (const limit of [0.83,1.46,cell]) {
    cells.clear();
    for (let id=0;id<count;id++) {
      if (links[id]>=0) continue;
      const a=end(id), k=key(a), chain=root(id>>1), t=axis[id];
      let best=-1, cost=Infinity, shared=false;
      for (let y=-1;y<=1;y++) for (let x=-1;x<=1;x++) {
        const bucket=cells.get(k+65536*y+x);
        if (!bucket) continue;
        for (const j of bucket) {
          if (links[j]>=0 || chain===root(j>>1)) continue;
          const b=end(j), dx=b.x-a.x,dy=b.y-a.y;
          const d=Math.hypot(dx,dy);
          if (d>limit || d>cost) continue;
          const s=axis[j];
          const cross=(Math.abs(t.x*dy-t.y*dx)+Math.abs(s.x*dy-s.y*dx))*0.5;
          if (cross>1.45 || (d>1.92 && cross>1.05)) continue;
          const score=d+Math.max(0,cross-0.42)*1.5;
          if (score>=cost) continue;
          if (d<0.325) {
            // Share a single landing. Recheck both the replacement chord
            // and its length, including the case of two-point lanes.
            const p=inner(j);
            const length=distance(p,a);
            if (length<0.33 || length>maxLength || !clear(p,a,true)) continue;
          } else if (!clear(a,b,d>1.15)) continue;
          best=j; cost=score; shared=d<0.325;
        }
      }
      if (best>=0) {
        if (shared) {
          const path=paths[best>>1];
          path[best%2 ? path.length-1 : 0]=a;
          merge[best]=merge[id]=1;
        }
        links[id]=best; links[best]=id;
        parent[chain]=root(best>>1);
      } else {
        const bucket=cells.get(k)??[];
        bucket.push(id);
        cells.set(k,bucket);
      }
    }
  }
  const result:Vec2[][]=[];
  const seen=new Uint8Array(paths.length);
  for (let i=0;i<count;i++) {
    if (links[i]>=0 || seen[i>>1]) continue;
    const run:Vec2[]=[];
    for (let id=i;id>=0;id=links[id^1]) {
      seen[id>>1]=1;
      const path=paths[id>>1];
      for (let j=merge[id];j<path.length;j++) run.push(path[id%2 ? path.length-j-1 : j]);
    }
    result.push(run);
  }
  return result;
}

/** Re-home a short, disconnected path on a nearby compatible spool. Insert
 * it between two landings only if *both* new legs stay inside the same
 * coat. Keep original chord coverage by avoiding large lateral detours. */
export function spliceCoat(groups:Vec2[][][], diff:number[][], clear:(a:Vec2,b:Vec2,color:number)=>boolean) {
  type Edge={path:Vec2[];index:number;color:number;insert?:Vec2[]};
  const cells=new Map<number,Edge[]>();
  const edges=new Map<Vec2[],Edge[]>();
  const key=(a:Vec2,b:Vec2)=>Math.floor((a.x+b.x)/4)+65536*Math.floor((a.y+b.y)/4);
  for (const [color,runs] of groups.entries()) for (const path of runs) {
    if (path.length<5) continue;
    const list:Edge[]=[];
    for (let i=1;i<path.length;i++) {
      const edge={path,index:i,color};
      const k=key(path[i-1],path[i]);
      const cell=cells.get(k)??[];
      cell.push(edge);
      cells.set(k,cell);
      list.push(edge);
    }
    edges.set(path,list);
  }
  for (const [c,runs] of groups.entries()) {
    groups[c]=runs.filter(run=>{
      if (run.length>=5) return true;
      const a=run[0], b=run[run.length-1], k=key(a,b);
      let found:Edge|undefined, reverse=false, best=Infinity;
      for (let y=-1;y<=1;y++) for (let x=-1;x<=1;x++) {
        for (const edge of cells.get(k+65536*y+x)??[]) {
          const {path,index,color}=edge;
          if (edge.insert || diff[c][color]>11) continue;
          const u=path[index-1], v=path[index];
          const span=distance(u,v);
          if (span>1.55 && Math.min(distance(u,a),distance(u,b))>0.55) continue;
          for (const flip of [false,true]) {
            const p=flip ? b : a, q=flip ? a : b;
            const d=distance(u,p), e=distance(v,q);
            if (Math.min(d,e)<0.325 || Math.max(d,e)>1.85 || d+e>2.65) continue;
            // Replace a turn, or a segment for which the new route
            // closely follows the removed chord.
            if (span>0.82 && (d>0.56 || e>0.56)) continue;
            const cost=d+e+diff[c][color]*0.045;
            if (cost>=best || !clear(u,p,color) || !clear(q,v,color)) continue;
            found=edge; reverse=flip; best=cost;
          }
        }
      }
      if (!found) return true;
      found.insert=reverse ? run.reverse() : run;
      return false;
    });
  }
  for (const [path,list] of edges) {
    if (!list.some(e=>e.insert)) continue;
    const points=path.splice(1);
    for (const {index,insert} of list) {
      if (insert) path.push(...insert);
      path.push(points[index-1]);
    }
  }
}

/** Match stranded ends across two *nearby* shades. Never transitively
 * migrate a path through a sequence of increasingly different shades. */
export function joinShades(groups:Vec2[][][], diff:number[][], clear:(a:Vec2,b:Vec2,color:number)=>boolean) {
  type Anchor={path:Vec2[];color:number;head:boolean;point:Vec2};
  const cells=new Map<number,Anchor[]>();
  const key=(p:Vec2)=>Math.floor(p.x/2)+65536*Math.floor(p.y/2);
  const sorted=groups.flatMap((paths,color)=>paths.map(path=>({path,color})));
  sorted.sort((a,b)=>b.path.length-a.path.length);
  for (const group of groups) group.length=0;
  for (const {path,color} of sorted) {
    let best=Infinity, anchor:Anchor|undefined, flip=false;
    if (path.length<=17) for (const reverse of [false,true]) {
      const a=path[reverse ? path.length-1 : 0], k=key(a);
      for (let y=-1;y<=1;y++) for (let x=-1;x<=1;x++) {
        for (const other of cells.get(k+65536*y+x)??[]) {
          const b=other.point, shade=diff[color][other.color];
          if (other.path[other.head ? 0 : other.path.length-1]!==b) continue;
          if (shade>(path.length<=4 ? 12 : path.length<=8 ? 8 : 5)) continue;
          const d=distance(a,b);
          if (d<0.325 || d>1.92) continue;
          const prev=path[reverse ? path.length-2 : 1];
          const cross=Math.abs((prev.x-a.x)*(b.y-a.y)-(prev.y-a.y)*(b.x-a.x))/distance(prev,a);
          const cost=d+shade*0.075+cross*0.38;
          if (cross>1.28 || cost>=best || !clear(a,b,other.color)) continue;
          best=cost; anchor=other; flip=reverse;
        }
      }
    }
    if (anchor) {
      if (flip!==anchor.head) path.reverse();
      if (anchor.head) anchor.path.unshift(...path);
      else anchor.path.push(...path);
    } else groups[color].push(path);
    for (const head of [false,true]) {
      if (anchor && anchor.head!==head) continue;
      const run=anchor?.path ?? path, point=run[head ? 0 : run.length-1], k=key(point);
      const cell=cells.get(k)??[];
      cell.push({path:run,color:anchor?.color??color,head,point});
      cells.set(k,cell);
    }
  }
}
