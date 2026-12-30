import { useEffect, useRef, useState } from 'react';
import type { ProjectSnapshot, ThreadRendering, ThreadView } from '@aemb/core';

export function ThreadProof({project,view,title}:{project:ProjectSnapshot;view:ThreadView;title:string}) {
  const ref=useRef<HTMLCanvasElement>(null);
  const [result,setResult]=useState<Omit<ThreadRendering,'pixels'>>();
  const [error,setError]=useState('');
  useEffect(()=>{
    setResult(undefined);
    setError('');
    const worker=new Worker(new URL('./thread.worker.ts',import.meta.url),{type:'module'});
    worker.onmessage=({data}:MessageEvent<ThreadRendering & {error?:string}>)=>{
      worker.terminate();
      if (data.error) { setError(data.error); return; }
      const canvas=ref.current;
      if (!canvas) return;
      const {pixels,...summary}=data;
      canvas.width=data.width;
      canvas.height=data.height;
      const ctx=canvas.getContext('2d')!;
      const image=ctx.createImageData(data.width,data.height);
      image.data.set(pixels);
      ctx.putImageData(image,0,0);
      setResult(summary);
    };
    worker.onerror=()=>{worker.terminate();setError('无法加载绣线仿真，请重试。');};
    const timer=setTimeout(()=>worker.postMessage({view,project:{
      design:{canvas:project.design.canvas},embroidery:{threadPalette:project.embroidery.threadPalette},
      stitches:project.stitches,colorBlocks:project.colorBlocks,
    }}),90);
    return ()=>{clearTimeout(timer);worker.terminate();};
  },[project,view]);
  return <section className="thread-proof" aria-label={title}>
    <strong>{title}</strong>
    <div className="thread-proof-stage">
      {!result && <span role="status">{error||'正在模拟绣线…'}</span>}
      <canvas hidden={!result} ref={ref} data-testid="craft-proof"/>
    </div>
    {result && <div className="proof-caption" data-testid="craft-coverage">
      <span>覆盖全画布 {result.canvasPercent.toFixed(1)}% · {Math.round(result.areaMm2)} mm²</span>
      <span>表层占比 {result.visible.slice(0,4).map(({hex,percent})=><span key={hex} title={hex}>
        <i style={{background:hex}}/>{Math.round(percent)}%
      </span>)}</span>
    </div>}
  </section>;
}
