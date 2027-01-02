// node scripts/render-pet-fur.mjs <path without .aemb> [...]
import {api} from './production-api.mjs';
import {deflateSync, crc32} from 'node:zlib';
import {readFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';

function png(w,h,rgba) {
  const num=i=>{const b=Buffer.alloc(4);b.writeUInt32BE(i);return b;};
  const chunk=(s,data)=>Buffer.concat([num(data.length),Buffer.from(s),data,num(crc32(data,crc32(s)))]);
  const pixels=Buffer.alloc((4*w+1)*h);
  for (let y=0;y<h;y++) pixels.set(rgba.subarray(y*4*w,(y+1)*4*w),y*(4*w+1)+1);
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('IHDR',Buffer.concat([num(w),num(h),Buffer.from([8,6,0,0,0])])),
    chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
}
for (const arg of process.argv.slice(2)) {
  const file=resolve(arg);
  const project=api.decodeProject(readFileSync(file+'.aemb')).project;
  const sim=api.simulateThread(project,{fabric:'#eee6d6',diameterMm:0.38,lightDeg:225,resolution:1680});
  writeFileSync(file+'.png',png(sim.width,sim.height,sim.pixels));
  console.log(arg,'canvas coverage',sim.canvasPercent.toFixed(1)+'%');
}
