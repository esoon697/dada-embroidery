import type { Arrangement } from '../application/Motif';
import { memo, useState, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react';
import type { ProjectSnapshot } from '@aemb/core';
import { createOverlayRenderer, type StitchOverlayBlock } from '../lib/stitchOverlay';

/** Only decorate the preview when the complete stitch-out fits inside the ring. */
export function hoopReason(project: ProjectSnapshot | undefined, linen: boolean, full=false, guides=false) {
  if (full) return '始终全幅';
  if (!linen) return '纯色布面';
  if (guides) return '显示网格或走线';
  if (!project?.stitches.length) return '等待针迹';
  const {widthMm,heightMm} = project.design.canvas;
  if (!widthMm || widthMm!==heightMm) return '长方形画布';
  const r = widthMm/2;
  const fits = project.stitches.every(({x,y,kind},i) =>
    (kind!=='normal' && project.stitches[i+1]?.kind!=='normal') ||
    (x-r)**2+(y-r)**2 <= (r-0.4)**2);
  return fits ? '' : '保留边角针迹';
}

export function useRoundHoop(project:ProjectSnapshot|undefined, enabled:boolean) {
  return useMemo(()=>!hoopReason(project,enabled),[project,enabled]);
}

export function HoopControl({project,linen,full,toggle,guides=false}:{
  project?:ProjectSnapshot; linen:boolean; full:boolean; toggle:()=>void; guides?:boolean;
}) {
  const reason=useMemo(()=>hoopReason(project,linen,full,guides),[project,linen,full,guides]);
  return <button type="button" className="hoop-control" aria-pressed={full} data-testid="hoop-control"
    title="切换自动圆框或始终全幅。装饰不改变针迹和导出范围。" onClick={toggle}>
    {full?'始终全幅':reason?'全幅 · '+reason:'自动圆框'}
  </button>;
}

/** Repeating over-under warp and weft in millimetres. Kept out of artwork and export data. */
export function Fabric({ width, height, linen = true, round = false }: {
  width: number; height: number; linen?: boolean; round?: boolean;
}) {
  const patternId = useId().replaceAll(':', '') + '-linen';
  return <>
    {linen && <defs>
      <pattern id={patternId} width="1.84" height="1.84" patternUnits="userSpaceOnUse">
        <rect width="1.84" height="1.84" fill="var(--linen)"/>
        <path d="M.12 0v1.84M.58 0v1.84M1.05 0v1.84M1.5 0v1.84M0 .18h1.84M0 .64h1.84M0 1.09h1.84M0 1.55h1.84" stroke="#95866c" strokeOpacity=".15" strokeWidth=".085"/>
        <path d="M.27 0v1.84M.73 0v1.84M1.2 0v1.84M1.65 0v1.84M0 .31h1.84M0 .78h1.84M0 1.22h1.84M0 1.68h1.84" stroke="white" strokeOpacity=".35" strokeWidth=".12"/>
        <path d="M.29 .2v.32M.29 1.14v.31M.74 .7v.27M.74 1.58v.23M1.22 .21v.31M1.22 1.16v.32M1.69 .68v.33M1.69 1.57v.24" stroke="white" strokeOpacity=".22" strokeWidth=".23"/>
      </pattern>
    </defs>}
    <rect width={width} height={height} rx={round ? width / 2 : 1} className="canvas-fabric"
      style={{fill: linen ? 'url(#' + patternId + ')' : 'var(--linen)'}} />
  </>;
}

const ThreadRun = memo(function ThreadRun({block}: {block: StitchOverlayBlock}) {
  return <g fill="none" strokeLinecap="round" strokeLinejoin="round">
    <path d={block.threadPath} stroke={block.shadow} transform="translate(.046 .068)" opacity=".81" strokeWidth=".489"/>
    <path d={block.threadPath} stroke={block.color} strokeWidth=".353"/>
    <path d={block.threadPath} stroke={block.highlight} transform="translate(-.047 -.078)" strokeWidth=".108" opacity=".82"/>
  </g>;
});

// Large designs keep completed ranges in a bounded bitmap. The moving edge stays
// vector, so advancing a few records does not repaint tens of thousands of segments.
function CompletedThreadLayer({blocks, width, height}: {
  blocks?: StitchOverlayBlock[]; width: number; height: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const tiles = useMemo(() => new Map<StitchOverlayBlock, OffscreenCanvas>(), [width, height]);
  const pixels = useRef(0);
  const previous = useRef<StitchOverlayBlock[]>([]);
  const scale = 2048 / Math.max(width, height);
  const w = Math.ceil(width * scale), h = Math.ceil(height * scale);
  useLayoutEffect(() => {
    previous.current = [];
    tiles.clear();
    pixels.current = 0;
    ref.current?.getContext('2d')?.reset();
  }, [tiles]);
  useLayoutEffect(() => {
    if (!blocks) return;
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    const prior = previous.current;
    const append = prior.length <= blocks.length && prior.every((block, i) => blocks[i] === block);
    if (append && prior.length === blocks.length) return;
    ctx.resetTransform();
    if (!append) ctx.clearRect(0, 0, w, h);
    ctx.globalAlpha = 1;
    const sx = w / width, sy = h / height;
    for (let i = append ? prior.length : 0; i < blocks.length; i++) {
      const block = blocks[i]!;
      // Keep just the band's occupied pixels. Round outward for highlights and antialiasing.
      const x = Math.max(0, Math.floor((block.minX - .35) * sx) - 1);
      const y = Math.max(0, Math.floor((block.minY - .35) * sy) - 1);
      const tw = Math.min(w, Math.ceil((block.maxX + .35) * sx) + 1) - x;
      const th = Math.min(h, Math.ceil((block.maxY + .35) * sy) + 1) - y;
      if (tw <= 0 || th <= 0) continue;
      const cached = tiles.get(block);
      if (cached) {
        ctx.drawImage(cached, x, y);
        continue;
      }
      // Cap the rewind cache at 32 MiB of RGBA and skip scattered or tiny runs.
      const limit = 8 * 1024 * 1024;
      const tile = tw * th <= limit / 8 && block.threadPath.length > 1024
        ? new OffscreenCanvas(tw, th) : undefined;
      const layer = tile?.getContext('2d');
      const target = layer ?? ctx;
      const path = new Path2D(block.threadPath);
      target.lineCap = target.lineJoin = 'round';
      const paint = (color: string, line: number, alpha: number, dx: number, dy: number) => {
        target.setTransform(sx, 0, 0, sy, dx * sx - (layer ? x : 0), dy * sy - (layer ? y : 0));
        target.strokeStyle = color;
        target.lineWidth = line;
        target.globalAlpha = alpha;
        target.stroke(path);
      };
      paint(block.shadow, .489, .81, .046, .068);
      paint(block.color, .353, 1, 0, 0);
      paint(block.highlight, .108, .82, -.047, -.078);
      if (tile && layer) {
        while (tiles.size >= 256 || pixels.current + tw * th > limit) {
          const first = tiles.keys().next().value!;
          const oldest = tiles.get(first)!;
          pixels.current -= oldest.width * oldest.height;
          tiles.delete(first);
        }
        pixels.current += tw * th;
        tiles.set(block, tile);
        ctx.drawImage(tile, x, y);
      } else {
        ctx.resetTransform();
        ctx.globalAlpha = 1;
      }
    }
    previous.current = blocks;
  }, [blocks, w, h, width, height, tiles]);
  return <foreignObject display={blocks ? 'inline' : 'none'} width={width} height={height} pointerEvents="none">
    <canvas ref={ref} width={w} height={h} style={{width:'100%',height:'100%',display:'block'}}/>
  </foreignObject>;
}

export function ThreadLayer({blocks, project}: {
  blocks?: StitchOverlayBlock[]; project: ProjectSnapshot;
}) {
  const {widthMm, heightMm} = project.design.canvas;
  const large = project.stitches.length >= 50000;
  return <>
    {large && <CompletedThreadLayer width={widthMm} height={heightMm}
      blocks={blocks?.filter(block => block.complete)} />}
    {blocks?.map(block => large && block.complete ? null : <ThreadRun key={block.key} block={block}/>)}
  </>;
}

type DraftHandle = {
  bounds: {x:number;y:number;width:number;height:number};
  move:(patch:Arrangement)=>void;
};

// Show only the candidate outline while dragging. The stitched preview is recalculated on release.
function PlacementHandle({bounds,move}:DraftHandle) {
  const drag=useRef<{id:number;start:DOMPoint;inverse:DOMMatrix}>();
  const [offset,setOffset]=useState<{x:number;y:number}>();
  const reset=()=>{drag.current=undefined;setOffset(undefined);};
  useEffect(()=>{
    const cancel=(e:KeyboardEvent)=>{if(e.key==='Escape') reset();};
    window.addEventListener('keydown',cancel);
    window.addEventListener('blur',reset);
    return ()=>{window.removeEventListener('keydown',cancel);window.removeEventListener('blur',reset);};
  },[]);
  const delta=(e:React.PointerEvent)=>{
    const start=drag.current;
    if(!start || e.pointerId!==start.id) return;
    const point=new DOMPoint(e.clientX,e.clientY).matrixTransform(start.inverse);
    return {x:point.x-start.start.x,y:point.y-start.start.y};
  };
  return <rect data-testid="placement-handle" className={'placement-handle'+(offset?' is-moving':'')}
    x={bounds.x+(offset?.x??0)} y={bounds.y+(offset?.y??0)}
    width={Math.max(1,bounds.width)} height={Math.max(1,bounds.height)} vectorEffect="non-scaling-stroke"
    onPointerDown={e=>{
      const matrix=e.currentTarget.ownerSVGElement?.getScreenCTM();
      if(!matrix || e.button!==0 || drag.current) return;
      const inverse=matrix.inverse();
      drag.current={id:e.pointerId,inverse,start:new DOMPoint(e.clientX,e.clientY).matrixTransform(inverse)};
      e.currentTarget.setPointerCapture(e.pointerId);
    }}
    onPointerMove={e=>{const d=delta(e);if(d) setOffset(d);}}
    onLostPointerCapture={reset} onPointerCancel={reset}
    onPointerUp={e=>{
      const d=delta(e);
      if(!d) return;
      reset();
      if(Math.hypot(d.x,d.y)>0.01) move({x:bounds.x+d.x,y:bounds.y+d.y});
    }}><title>拖动此图案，松开后重新试算</title></rect>;
}

export function SampleSurface({project, linen, round = false, handle, updating = false}: {
  project: ProjectSnapshot; linen: boolean; round?: boolean; handle?:DraftHandle; updating?: boolean;
}) {
  const { widthMm, heightMm } = project.design.canvas;
  const overlay = useMemo(() => createOverlayRenderer(project, 'thread')({points:false}), [project]);
  return <svg className="sample-surface" role="img" aria-label={updating ? '上次试算绣效' : '试算绣效'}
    data-testid={updating ? 'previous-surface' : 'sample-surface'}
    viewBox={'0 0 ' + widthMm + ' ' + heightMm}>
    <Fabric width={widthMm} height={heightMm} linen={linen} round={round}/>
    <ThreadLayer blocks={overlay.blocks} project={project}/>
    {handle && <PlacementHandle {...handle}/>}
  </svg>;
}
