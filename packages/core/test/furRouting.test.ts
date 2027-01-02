import {describe,expect,it} from 'vitest';
import {orderFurRuns,shapeFurField} from '../src/fur.js';
import {joinShades,routeCoat,spliceCoat} from '../src/furRouting.js';
import {distance} from '../src/geometry.js';
import {guideVotes} from '../src/textureField.js';
import type {Vec2} from '../src/units.js';

const row=(...xs:number[])=>xs.map(x=>({x,y:0}));
const travel=(paths:Vec2[][])=>paths.slice(1).reduce((sum,path,i)=>sum+distance(path[0],paths[i].at(-1)!),0);

describe('end matching and signed fur guides',()=>{
  it('only shares a landing if the replacement chord is legal',()=>{
    const lanes=()=>[row(0,1.9),row(2.1,4.2)];
    const joined=routeCoat(lanes(),()=>true,2.4);
    expect(joined).toEqual([row(0,2.1,4.2)]);
    expect(routeCoat(lanes(),(a,b)=>(a.x<2)===(b.x<2),2.4)).toHaveLength(2);
    expect(routeCoat([row(0,2.35),row(2.55,4.95)],()=>true,2.4)).toHaveLength(2);
  });

  it('chains either end without cycles, shortcutting a gap, or changing a long lane',()=>{
    const safe=(a:Vec2,b:Vec2)=>(a.x<6)===(b.x<6);
    const paths=routeCoat([row(0,1),row(3,2),row(4,5),row(6.5,8)],safe,2.4);
    expect(paths).toEqual([row(0,1,2,3,4,5),row(6.5,8)]);
    const groups=[paths, [row(8.7,9.6),row(5.4,5.9)]];
    joinShades(groups,[[0,5],[5,0]],safe);
    expect(groups.flat()).toEqual([row(0,1,2,3,4,5,5.4,5.9),row(6.5,8,8.7,9.6)]);
  });

  it('does not migrate through a chain of increasingly different shades',()=>{
    const groups=[[row(0,1,2,3,4)],[row(5.7,4.7)],[row(6.4,7.2)]];
    joinShades(groups,[[0,8,16],[8,0,8],[16,8,0]],()=>true);
    expect(groups).toEqual([[row(0,1,2,3,4,4.7,5.7)],[],[row(6.4,7.2)]]);
  });

  it('checks both replacement legs before inserting a disconnected path',()=>{
    const run=[{x:1,y:0.5},{x:1.55,y:0.5}];
    const main=row(0,1,1.55,3,5);
    const groups=[[main.slice()],[run.slice()]];
    spliceCoat(groups,[[0,7],[7,0]],(a,b)=>a.y===0 && b.y===0.5);
    expect(groups).toEqual([[main],[run]]);
    spliceCoat(groups,[[0,7],[7,0]],()=>true);
    expect(groups).toEqual([[[...main.slice(0,2),...run,...main.slice(2)]],[]]);
  });

  it('reduces travel after length sorting while preserving the original segments',()=>{
    const paths=[row(0,1,2,3),row(31,32,33),row(5,4),row(30,29)];
    const before=travel(paths);
    const ordered=orderFurRuns(paths);
    expect(travel(ordered)).toBeLessThan(before/2);
    expect(ordered).toEqual([row(0,1,2,3),row(4,5),row(29,30),row(31,32,33)]);
  });

  it('reverses root to tip votes and leaves an unsigned guide unchanged',()=>{
    const width=60,height=30,mm=0.25;
    const image={width,height,data:new Uint8ClampedArray(width*height*4).fill(255)};
    function direction(reverse:boolean,directed:boolean) {
      const field={x:new Float32Array(width*height),y:new Float32Array(width*height)};
      const points=[{x:5,y:15},{x:55,y:15}];
      const guides=[{radius:8,points:reverse ? points.reverse() : points}];
      if (!directed) guideVotes(guides,width,height,field.x,field.y);
      return shapeFurField(field,image,mm,[],directed ? guides : undefined)({x:8,y:4});
    }
    expect(direction(false,true).x).toBeGreaterThan(0.99);
    expect(direction(true,true).x).toBeLessThan(-0.99);
    expect(direction(false,false)).toEqual(direction(true,false));
  });
});
