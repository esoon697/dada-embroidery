import { useRef, useState, type PointerEvent } from 'react';
import type { FurStyle, TraceMode, TraceStroke } from '@aemb/core';
import type { ImageSourcePayload, ImageTraceOptions, ImportImageResult } from '../../shared/contracts';
import { PHOTO_DETAIL_PRESET } from '../../application/DesignImportService';
import { Select } from '../Select';
import { Toggle } from '../Controls';

export const traceModeLabels = {
  auto: '自动识别', portrait: '结构照片', tone: '连续色调 · 实验', fur: '动物毛发 · 实验', flat: '平面图稿', legacy: '旧版描摹',
};
export const furLabels = {short:'短毛',long:'长毛',curly:'卷毛',plush:'绒毛'};
const furHints = {
  short:'短针贴合局部纹理，适合脸部和短毛犬。',
  long:'长短针交错，浅色毛尖覆盖深色毛根。',
  curly:'邻近毛束一起弯曲，用较短的针迹表现卷度。',
  plush:'细短针紧密排列，请检查局部针密度。',
};
type OptionsProps = {
  options: ImageTraceOptions;
  result?: ImportImageResult;
  onChange(patch: Partial<ImageTraceOptions>): void;
};

export function TraceModeSelect({options, result, onChange}: OptionsProps) {
  const resolved = result?.analysis?.mode;
  const fur = result?.analysis?.fur;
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
        onChange={event => {
          const mode=event.target.value as TraceMode;
          onChange(mode==='fur' ? {mode,furStyle:'long',furDensity:100,angleDeg:undefined,followTexture:undefined} : {mode});
        }}>
        {(Object.keys(traceModeLabels) as TraceMode[]).map(mode => <option key={mode} value={mode}>
          {mode==='auto' && resolved && options.mode==='auto' ? '自动 · '+traceModeLabels[resolved] : traceModeLabels[mode]}
        </option>)}
      </Select>
    </label>
    {technique==='fur' && <div className="trace-presets trace-shortcuts">
      <label className="trace-mode trace-texture-field">
        <span>毛发类型</span>
        <Select className="input select" data-testid="fur-style" value={options.furStyle??'long'}
          onChange={e=>onChange({furStyle:e.target.value as FurStyle})}>
          {(Object.keys(furLabels) as FurStyle[]).map(style=>
            <option key={style} value={style}>{furLabels[style]}</option>)}
        </Select>
      </label>
      <label className="studio-field trace-texture-field">
        <span>毛束密度 {options.furDensity??100}%</span>
        <input type="range" min={75} max={115} value={options.furDensity??100} data-testid="fur-density"
          onChange={e=>onChange({furDensity:Number(e.target.value)})}/>
      </label>
      <small>{furHints[options.furStyle??'long']}在「局部修整」点选眼鼻，从毛根向毛尖画线。</small>
      {fur && <small>{fur.tufts ?? 0} 束 · {fur.tracks} 条针路 · {fur.blendedTips} 处毛尖叠色
        {!!fur.curls && ' · '+fur.curls+' 组卷毛'}
        {!!fur.featureLayers && ' · '+fur.featureLayers+' 层眼鼻'}
        {fur.whiskerRuns>0 && ' · '+fur.whiskerRuns+' 段胡须'}</small>}
    </div>}
    {photo && <div className="trace-presets trace-shortcuts" role="group" aria-label="照片试算">
      {shortcuts.map(({label,title,patch}) => {
        const active = technique === patch.mode && options.maxColors === patch.maxColors &&
          options.detail === patch.detail && options.ignoreSpecksMm === patch.ignoreSpecksMm &&
          !!options.thinLinesToStitches === patch.thinLinesToStitches;
        return <button type="button" key={patch.mode} title={title} aria-pressed={active}
          data-testid={'photo-' + patch.mode} onClick={() => !active && onChange(patch)}>{label}</button>;
      })}
      <div className="trace-texture" data-testid="photo-texture">
        <Toggle label="顺毛走线 · 实验" checked={!!options.followTexture}
          onChange={enabled=>onChange(enabled ? {followTexture:true, angleDeg:undefined} : {followTexture:undefined})}/>
        {options.angleDeg!==undefined && <small>开启后取消指定针向。</small>}
        {options.followTexture && <small>{technique==='tone' ? '沿局部纹理弯曲走线。' : '按整块填针分区调整针向和弯曲。'}
          {options.strokes?.some(s=>s.tool==='texture') ? '已限定顺毛范围。' : '默认分析全图。'}
          可在「局部修整」涂出毛区、画毛向。
          请检查剪线和露底。</small>}
      </div>
      {!options.followTexture && <small>{technique === 'tone' ? '连续色调为实验功能。请检查剪线次数并先试绣。' : '可逐区调整针法。需要更细的明暗过渡，可试算 16 色。'}</small>}
    </div>}
  </div>;
}

export type Brush = TraceStroke['tool'];
const brushes = {protect:'保护细节', erase:'擦除', restore:'恢复', texture:'顺毛范围', guide:'毛向引导',
  growth:'根到尖', eye:'标眼睛', nose:'标鼻头', whisker:'绘制胡须'};
const colors = {protect:'#0aa29c', erase:'#dc4242', restore:'#3077de', texture:'#9550d4',guide:'#ff9500',
  growth:'#ffda30',eye:'#49efb6',nose:'#ff78b7',whisker:'#15d2ff'};
const forTexture=(tool:Brush)=>tool==='texture' || tool==='guide';
const feature=(tool:Brush)=>tool==='eye' || tool==='nose';
const furOnly=(tool:Brush)=>feature(tool) || tool==='growth' || tool==='whisker';

export function BrushTools({options, brush, onChange, onBrush, radius, onRadius}: OptionsProps & {
  brush?: Brush; onBrush(tool?:Brush):void; radius:number; onRadius(n:number):void;
}) {
  const strokes = options.strokes ?? [];
  const fur = options.mode==='fur';
  const texture = fur || options.followTexture;
  return <div className="trace-presets" role="group" aria-label="原图蒙版">
    {(Object.keys(brushes) as Brush[]).map(tool => (furOnly(tool) ? fur : !forTexture(tool) || texture) && <button key={tool} type="button" aria-pressed={brush===tool}
      className={forTexture(tool) && !fur ? 'brush-texture':undefined} data-testid={'mask-'+tool}
      onClick={() => onBrush(brush===tool ? undefined : tool)}>{brushes[tool]}</button>)}
    {brush && brush!=='whisker' && <label className="studio-field brush-size">笔刷半径 · {radius}%
      <input type="range" min={0.5} max={15} step={0.5} value={radius} onChange={e=>onRadius(Number(e.target.value))}/>
    </label>}
    {(brush || strokes.length>0) && <>
      <button type="button" disabled={!strokes.length} onClick={()=>onChange({strokes:strokes.slice(0,-1)})}>撤销一笔</button>
      <button type="button" disabled={!strokes.length} onClick={()=>onChange({strokes:[]})}>清空标记</button>
      <button type="button" onClick={()=>onBrush(undefined)}>看绣效</button>
    </>}
    {!texture && strokes.some(s=>forTexture(s.tool)) && <small>顺毛走线已关闭，范围和引导暂不生效。</small>}
    {!fur && strokes.some(s=>furOnly(s.tool)) && <small>切回「动物毛发」可恢复眼鼻、根尖与胡须标记。</small>}
    {brush && <small>{strokes.length>=128?'标记已满，请先撤销或清空。':brush==='texture'
      ? '涂满要顺毛的部分。紫色范围内可另画毛向引导，撤销全部紫色笔画后恢复全图分析。'
      : brush==='guide' ? '顺着毛束画弧线。已涂紫色范围时，只有重叠部分参与估算。'
      : brush==='growth' ? '沿毛根向毛尖画，箭头指向毛尖。笔刷半径控制影响范围。'
      : feature(brush) ? '在'+(brush==='eye'?'一只眼睛':'鼻头')+'中心点一下，或从中心拖到边缘，让圆圈恰好包住它。每处标一次。'
      : brush==='whisker' ? '每笔绣一根胡须，透明处断开。自动选用对比线色，可在高级试调中单独换色。'
      : fur && brush==='protect' ? '保留原照片排针并避开毛束。眼睛和鼻头请用各自的标记。'
      : '在原图涂抹，松开后重新试算。保护区优先保留细节，恢复可找回误删的背景。'}</small>}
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
    if(draft && event.type==='pointerup' && ((draft.tool!=='guide' && draft.tool!=='growth' && draft.tool!=='whisker') || draft.points.length>1)) onCommit(draft);
  }
  return <svg className="trace-brush-canvas" viewBox={'0 0 '+w+' '+h} aria-label="涂抹原图蒙版"
    onPointerDown={event=>{
      const p=point(event);
      if(!p || pointer.current!==undefined || event.button!==0 || strokes.length>=128) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      pointer.current=event.pointerId;
      setDraft({tool:brush,radius:brush==='whisker' ? 0.002 : radius/100,points:[p]});
    }}
    onPointerLeave={()=>setHover(undefined)}
    onPointerMove={event=>{
      const p=point(event);
      setHover(p);
      if(p && pointer.current===event.pointerId) setDraft(prev=>{
        if(!prev || prev.points.length>=1024) return prev;
        const last=prev.points[prev.points.length-1]!;
        if (feature(prev.tool)) {
          const r=Math.hypot((last.x-p.x)*w,(last.y-p.y)*h)/short;
          return r<0.005 ? prev : {...prev,radius:Math.min(0.3,r)};
        }
        if(Math.hypot((last.x-p.x)*w,(last.y-p.y)*h)<prev.radius*short*0.15) return prev;
        return {...prev,points:[...prev.points,p]};
      });
    }} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
    <image width={w} height={h} href={'data:'+source.mime+';base64,'+source.dataBase64}/>
    {[...strokes,...(draft?[draft]:[])].map(({tool,radius:r,points},i)=>{
      if (!points.length) return null;
      const line=[points[0]!,...points].map(p=>p.x*w+','+p.y*h).join(' ');
      const tip=points.at(-1)!, prev=points.at(-2);
      if (feature(tool)) return <circle key={i} data-feature={tool} cx={tip.x*w} cy={tip.y*h} r={r*short}
        stroke={colors[tool]} strokeWidth="2" vectorEffect="non-scaling-stroke" fill={colors[tool]} fillOpacity="0.13"/>;
      return <g key={i} fill="none" strokeLinecap="round" strokeLinejoin="round">
        {tool==='whisker' ? <polyline points={line} stroke={colors[tool]} strokeWidth="2" vectorEffect="non-scaling-stroke"/>
          : <polyline points={line} stroke={colors[tool]} strokeWidth={2*r*short} opacity="0.5"/>}
        {(tool==='guide' || tool==='growth') && <polyline points={line} stroke="#672c00" strokeWidth="2" vectorEffect="non-scaling-stroke"/>}
        {tool==='growth' && prev && <path d="M-1 -0.5 L0 0 L-1 0.5 Z" fill="#672c00"
          transform={`translate(${tip.x*w} ${tip.y*h}) rotate(${Math.atan2((tip.y-prev.y)*h,(tip.x-prev.x)*w)*180/Math.PI}) scale(${short*0.035})`}/>}
      </g>;
    })}
    {hover && brush!=='whisker' && !(draft && feature(brush)) && <circle cx={hover.x*w} cy={hover.y*h} r={radius*short/100} stroke={colors[brush]}
      strokeWidth="2" vectorEffect="non-scaling-stroke" fill="none"/>}
  </svg>;
}
