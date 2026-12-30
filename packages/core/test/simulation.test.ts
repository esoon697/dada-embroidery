import { describe,it,expect } from 'vitest';
import { createEmptyProject, simulateThread } from '../src/index.js';

const view={diameterMm:0.4,lightDeg:225,fabric:'#dedcdc',resolution:500};
describe('strand simulation',()=>{
  it('skips jumps, measures the union and takes the top color when overlaid',()=>{
    const project=createEmptyProject({id:'sim',name:'proof',appVersion:'0.3.0',widthMm:50,heightMm:50});
    project.stitches=[{x:1,y:1,kind:'jump'},{x:5,y:25,kind:'jump'},{x:45,y:25,kind:'normal'}];
    project.colorBlocks=[{index:0,startStitch:0,endStitch:2,stitchCount:3,threadColorId:'th_black'}];
    const first=simulateThread(project,view);
    expect(first.areaMm2).toBeCloseTo(16.12,1);
    project.stitches.push({x:45,y:25,kind:'trim'},{x:5,y:25,kind:'jump'},{x:45,y:25,kind:'normal'});
    project.colorBlocks.push({index:1,startStitch:3,endStitch:5,stitchCount:3,threadColorId:'th_red'});
    const both=simulateThread(project,view);
    expect(both.areaMm2).toBe(first.areaMm2);
    expect(both.visible[0]).toEqual({hex:'#c62828',percent:100});
    expect(simulateThread(project,{...view,diameterMm:0.6}).areaMm2).toBeGreaterThan(23);
    const changed=simulateThread(project,{...view,lightDeg:0});
    expect(changed.areaMm2).toBe(both.areaMm2);
    expect(both.pixels.some((v,i)=>v!==changed.pixels[i])).toBe(true);
  });
});
