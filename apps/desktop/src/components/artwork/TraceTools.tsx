import { useRef, useState, type PointerEvent } from 'react';
import type { TraceMode, TraceStroke } from '@aemb/core';
import type { ImageSourcePayload, ImageTraceOptions, ImportImageResult } from '../../shared/contracts';
import { PHOTO_DETAIL_PRESET } from '../../application/DesignImportService';
import { Select } from '../Select';

export const traceModeLabels = {
  auto: '自动识别', portrait: '结构照片', tone: '连续色调 · 实验', flat: '平面图稿', legacy: '旧版描摹',
};
type OptionsProps = {
  options: ImageTraceOptions;
  result?: ImportImageResult;
  onChange(patch: Partial<ImageTraceOptions>): void;
};

export function TraceModeSelect({options, result, onChange}: OptionsProps) {
  const resolved = result?.analysis?.mode;
  const technique = (options.mode ?? 'auto') === 'auto' ? resolved : options.mode;
  const photo = technique === 'portrait' || technique === 'tone';
  const shortcuts = [
    {label:'保留明暗 · 16 色', title:'连续色调（实验），保留更多光影和细线，通常需要更多剪线。',
      patch:PHOTO_DETAIL_PRESET},
    {label:'分区编辑 · 8 色', title:'结构照片，可单独调整明暗面和特征线，减少线色。',
      patch:{mode:'portrait',maxColors:8,detail:80,ignoreSpecksMm:1,thinLinesToStitches:false}},
  ] as const;
  return <div className="trace-method">
    <label className="trace-mode">
      <span>制版方式</span>
      <Select value={options.mode ?? 'auto'} className="input select" data-testid="trace-mode"
        onChange={event => onChange({mode:event.target.value as TraceMode})}>
        {(Object.keys(traceModeLabels) as TraceMode[]).map(mode => <option key={mode} value={mode}>
          {mode==='auto' && resolved && options.mode==='auto' ? '自动 · '+traceModeLabels[resolved] : traceModeLabels[mode]}
        </option>)}
      </Select>
    </label>
    {photo && <div className="trace-presets trace-shortcuts" role="group" aria-label="照片试算">
      {shortcuts.map(({label,title,patch}) => {
        const active = technique === patch.mode && options.maxColors === patch.maxColors &&
          options.detail === patch.detail && options.ignoreSpecksMm === patch.ignoreSpecksMm &&
          !!options.thinLinesToStitches === patch.thinLinesToStitches;
        return <button type="button" key={patch.mode} title={title} aria-pressed={active}
          data-testid={'photo-' + patch.mode} onClick={() => !active && onChange(patch)}>{label}</button>;
      })}
      <small>{technique === 'tone' ? '连续色调为实验功能。请检查剪线次数并先试绣。' : '可逐区调整针法。需要更细的明暗过渡，可试算 16 色。'}</small>
    </div>}
  </div>;
}

export type Brush = TraceStroke['tool'];
const brushes = {protect:'保护细节', erase:'擦除', restore:'恢复'};
const colors = {protect:'#0aa29c', erase:'#dc4242', restore:'#3077de'};

export function BrushTools({options, brush, onChange, onBrush, radius, onRadius}: OptionsProps & {
  brush?: Brush; onBrush(tool?:Brush):void; radius:number; onRadius(n:number):void;
}) {
  const strokes = options.strokes ?? [];
  return <div className="trace-presets" role="group" aria-label="原图蒙版">
    {(Object.keys(brushes) as Brush[]).map(tool => <button key={tool} type="button" aria-pressed={brush===tool}
      data-testid={'mask-'+tool} onClick={() => onBrush(brush===tool ? undefined : tool)}>{brushes[tool]}</button>)}
    {brush && <label className="studio-field brush-size">笔刷半径 · {radius}%
      <input type="range" min={0.5} max={10} step={0.5} value={radius} onChange={e=>onRadius(Number(e.target.value))}/>
    </label>}
    {(brush || strokes.length>0) && <>
      <button type="button" disabled={!strokes.length} onClick={()=>onChange({strokes:strokes.slice(0,-1)})}>撤销一笔</button>
      <button type="button" disabled={!strokes.length} onClick={()=>onChange({strokes:[]})}>清空标记</button>
      <button type="button" onClick={()=>onBrush(undefined)}>看绣效</button>
    </>}
    {brush && <small>{strokes.length>=128?'标记已满，请先撤销或清空。':'在原图涂抹，松开后重新试算。保护区优先保留细节，恢复可找回误删的背景。'}</small>}
  </div>;
}

export function TraceBrushCanvas({source, brush, radius, strokes, onCommit}: {
  source:ImageSourcePayload; brush:Brush; radius:number; strokes:TraceStroke[]; onCommit(next:TraceStroke):void;
}) {
  const {widthPx:w,heightPx:h}=source;
  const [draft,setDraft]=useState<TraceStroke>();
  const pointer=useRef<number>();
  const [hover,setHover]=useState<{x:number;y:number}>();
  const short=Math.min(w,h);
  function point(event:PointerEvent<SVGSVGElement>) {
    const matrix=event.currentTarget.getScreenCTM();
    if (!matrix) return;
    const p=new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
    if(p.x<0 || p.y<0 || p.x>w || p.y>h) return;
    return {x:p.x/w,y:p.y/h};
  }
  function finish(event:PointerEvent<SVGSVGElement>) {
    if (pointer.current!==event.pointerId) return;
    pointer.current=undefined;
    setDraft(undefined);
    if(draft && event.type==='pointerup') onCommit(draft);
  }
  return <svg className="trace-brush-canvas" viewBox={'0 0 '+w+' '+h} aria-label="涂抹原图蒙版"
    onPointerDown={event=>{
      const p=point(event);
      if(!p || pointer.current!==undefined || event.button!==0 || strokes.length>=128) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      pointer.current=event.pointerId;
      setDraft({tool:brush,radius:radius/100,points:[p]});
    }}
    onPointerLeave={()=>setHover(undefined)}
    onPointerMove={event=>{
      const p=point(event);
      setHover(p);
      if(p && pointer.current===event.pointerId) setDraft(prev=>{
        if(!prev || prev.points.length>=1024) return prev;
        const last=prev.points[prev.points.length-1]!;
        if(Math.hypot((last.x-p.x)*w,(last.y-p.y)*h)<prev.radius*short*0.15) return prev;
        return {...prev,points:[...prev.points,p]};
      });
    }} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
    <image width={w} height={h} href={'data:'+source.mime+';base64,'+source.dataBase64}/>
    {[...strokes,...(draft?[draft]:[])].map(({tool,radius:r,points},i)=>points.length>0 &&
      <polyline key={i} points={[points[0]!,...points].map(p=>p.x*w+','+p.y*h).join(' ')}
        fill="none" stroke={colors[tool]} strokeWidth={2*r*short} opacity="0.5" strokeLinecap="round" strokeLinejoin="round"/>)}
    {hover && <circle cx={hover.x*w} cy={hover.y*h} r={radius*short/100} stroke={colors[brush]}
      strokeWidth="2" vectorEffect="non-scaling-stroke" fill="none"/>}
  </svg>;
}
