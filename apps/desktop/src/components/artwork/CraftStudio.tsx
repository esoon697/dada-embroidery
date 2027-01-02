import { projectPlacement } from '../../application/Motif';
import { Icon } from '../Icons';
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { objectBounds, type ImageTraceOptions, type PathObject, type ProjectSnapshot, type RegionEdit, type ThreadView } from '@aemb/core';
import type { ImportImageResult } from '../../shared/contracts';
import { useWorkspace } from '../../state/workspace';
import { draftSettings, type DraftSettings, type ImportDraftItem } from '../../state/importDraftSlice';
import { previewCounts, previewRisks } from '../../state/aiCreation';
import { openRingsToPathD, ringsToPathD } from '../../lib/format';
import { Button, NumberField, Segmented } from '../Controls';
import { Select } from '../Select';
import { TraceModeSelect } from './TraceTools';
import { TraceComparison } from './TraceComparison';
import { ThreadProof } from './ThreadProof';
import { CraftCommand } from './CraftCommand';

type Tab='proof'|'edit'|'source'|'versions';
export type Version={project:ProjectSnapshot;settings:DraftSettings};
type Props={
  item:ImportDraftItem; trace?:ImportImageResult; sample?:ProjectSnapshot;
  ready:boolean; joining:boolean; joinLabel:string; linked:boolean; close:()=>void; join:()=>void;
  pinned?:Version; pin:(version:Version)=>void;
  placeholder:ReactNode; stats:ReactNode; endpoint?:string;
};

function recommendation(trace:ImportImageResult, project:ProjectSnapshot) {
  const {trims,needles}=previewCounts(project);
  const photo=trace.analysis?.mode==='portrait' || trace.analysis?.mode==='tone';
  const heavy=trims>Math.max(30,needles/20);
  const {widthMm,heightMm}=project.design.canvas;
  const small=Math.min(widthMm,heightMm)*trace.options.scalePercent/100<75;
  if (trace.analysis?.mode==='fur') return {
    message:'放大查看毛尖和眼鼻，核对剪线次数。可固定当前版，与相同线色数的普通混线比较。',
    label:'试算普通混线',patch:{mode:'tone',followTexture:false},
  } as const;
  if (photo && heavy && (trace.options.maxColors>6 || (trace.options.detail??80)>63 || trace.analysis?.mode==='tone')) return {
    message:'每 '+Math.round(needles/Math.max(1,trims))+' 针约需剪线一次。减少色阶和细碎分区可缩短加工时间，可能损失细节。',
    label:'试算少剪线版',patch:{mode:'portrait',maxColors:Math.min(trace.options.maxColors,6),detail:63,ignoreSpecksMm:1.55,thinLinesToStitches:false},
  } as const;
  if (trace.analysis?.mode==='tone') return {
    message:'已使用明暗混线。优先核对五官和剪线时间，需要局部改针向可切换到结构照片。',
    label:'试算可编辑版',patch:{mode:'portrait',maxColors:8,detail:80,ignoreSpecksMm:1,thinLinesToStitches:false},
  } as const;
  if (photo && !small) return {
    message:'当前绣幅可试用明暗混线。对照眼睛、发丝与高光，同时核对增加的剪线成本。',
    label:'试算明暗版',patch:{mode:'tone',maxColors:12,detail:84,ignoreSpecksMm:1,thinLinesToStitches:false},
  } as const;
  return {message:photo?'绣幅较小，建议保留主要轮廓，优先使用可编辑的明暗分区。':'平面图稿建议保留原始轮廓，避免多余色阶和碎点。',
    label:'试算简洁版',patch:{mode:photo?'portrait':'flat',maxColors:Math.min(6,trace.options.maxColors),detail:75,ignoreSpecksMm:1.2},
  } as const;
}

function totals(project:ProjectSnapshot) {
  const c=previewCounts(project);
  return c.needles+' 针 · '+c.colors+' 色 · '+c.trims+' 剪 · 约 '+previewRisks(project).minutes+' 分钟';
}

function MapView({objects,canvas,selected,select}:{
  objects:PathObject[]; canvas:ProjectSnapshot['design']['canvas']; selected?:PathObject; select:(id:string)=>void;
}) {
  const [zoom,setZoom]=useState(1);
  const {widthMm:w,heightMm:h}=canvas;
  const region=selected && objectBounds(selected);
  const x=region ? Math.min(w-w/zoom,Math.max(0,(region.minX+region.maxX-w/zoom)/2)) : 0;
  const y=region ? Math.min(h-h/zoom,Math.max(0,(region.minY+region.maxY-h/zoom)/2)) : 0;
  const paths=useMemo(()=>objects.map(o=>({o,d:o.openContours?openRingsToPathD(o.rings):ringsToPathD(o.rings)})),[objects]);
  const chosen=paths.find(({o})=>o===selected);
  const neighbors=selected?.sourceRef.rasterRecipe?.topology?.neighbors;
  return <section className="thread-proof">
    <strong>点击分区选中 · 蓝线标出相邻区</strong>
    <div className="thread-proof-stage">
      <svg data-testid="craft-map" viewBox={[x,y,w/zoom,h/zoom].join(' ')}
        style={{width:'min(100cqw,'+100*w/h+'cqh)',aspectRatio:w/h,background:'var(--linen)'}}>
        {paths.map(({o,d})=><path key={o.id} d={d} fillRule="evenodd"
          data-kind={o.openContours?'line':'face'} fill={o.openContours?'none':o.fillColor}
          stroke={o.openContours?o.fillColor:'none'} strokeWidth={0.45}
          opacity={!selected || selected===o ? 1:0.68} onClick={()=>select(o.id)}><title>{o.name}</title></path>)}
        {neighbors && paths.filter(({o})=>neighbors.includes(o.sourceRef.rasterRecipe?.topology?.face??-1))
          .map(({o,d})=><path key={o.id} d={d} fill="none" stroke="#068699" strokeWidth="1.25"
            pointerEvents="none" vectorEffect="non-scaling-stroke"/>)}
        {chosen && <g pointerEvents="none" fill="none">
          <path d={chosen.d} stroke="white" strokeWidth="4" vectorEffect="non-scaling-stroke"/>
          <path d={chosen.d} stroke="#b65a12" strokeWidth="2" vectorEffect="non-scaling-stroke"/>
          {chosen.o.sourceRef.rasterRecipe?.column && <path
            d={openRingsToPathD([chosen.o.sourceRef.rasterRecipe.column.center])}
            stroke="#0f756d" strokeWidth="1.5" vectorEffect="non-scaling-stroke"/>}
        </g>}
      </svg>
    </div>
    <div className="craft-row">{[1,2,4,8].map(n=><Button key={n} size="sm" disabled={!selected && n>1}
      variant={zoom===n?'gold':'secondary'} onClick={()=>setZoom(n)}>{n===1?'全图':n+'×'}</Button>)}</div>
  </section>;
}

export function CraftStudio({item,trace,sample,ready,joining,joinLabel,linked,close,join,placeholder,stats,endpoint,pinned,pin}:Props) {
  const {actions,project}=useWorkspace();
  const [tab,setTab]=useState<Tab>('proof');

  const [selection,select]=useState('');
  const [view,setView]=useState<ThreadView>({fabric:'#eee6d6',diameterMm:0.38,lightDeg:225});
  const options=item.traceOptions!;
  const selected=trace?.objects.find(o=>o.id===selection);
  const recipe=selected?.sourceRef.rasterRecipe;
  const line=!!selected?.openContours;
  const type=recipe?.technique ?? (line?'running':'tatami');
  const outline=type==='running' || type==='bean';
  const frozen=item.status==='processing' || joining;
  const canPin=!!sample && sample.stitches.length<=250000;
  const mark=()=>{if (sample && canPin) pin({project:sample,settings:draftSettings(item)});};
  const autoMark=()=>{if (!pinned) mark();};
  const choose=(patch:Partial<ImageTraceOptions>)=>{
    autoMark(); select(''); actions.updateImportOptions(patch); setTab('proof');
  };
  const edit=(patch:RegionEdit|null)=>{
    if (!selected || !recipe) return;
    autoMark();
    actions.adjustCraft({kind:'edit',itemId:item.id,pathId:selected.id,patch});
  };
  const suggestion=useMemo(()=>trace && sample && recommendation(trace,sample),[trace,sample]);
  const lastSuggestion=useRef<typeof suggestion>();
  useLayoutEffect(()=>{ if(suggestion) lastSuggestion.current=suggestion; },[suggestion]);
  const advice=suggestion ?? lastSuggestion.current;
  const qualified=!!trace?.objects.length && trace.objects.every(o=>o.sourceRef.rasterRecipe);
  const absent=Math.max(0,Object.keys(item.regions??{}).length-(trace?.objects.filter(o=>o.sourceRef.rasterRecipe?.edit).length??0));
  const labels=useMemo(()=>({a:pinned && totals(pinned.project),b:sample && totals(sample)}),[sample,pinned]);
  const fields=selected && recipe && <>
    <div className="craft-row">
      <input type="color" aria-label="选区线色" value={selected.fillColor} onChange={e=>edit({color:e.target.value})}/>
      <Select className="input select" aria-label="选区针法" value={type} onChange={e=>{
        const technique=e.target.value as RegionEdit['technique'];
        const changingFamily=outline!==(technique==='running'||technique==='bean');
        edit({technique,...(technique!=='tatami'?{flowBendDeg:0}:{}),
          ...(changingFamily?{spacingMm:outline?0.4:2.5}:{})});
      }}>
        <option value="running">{line?'平针':'轮廓平针'}</option>
        <option value="bean">{line?'三重针':'轮廓三重针'}</option>
        {!line && <><option value="tatami">榻榻米填针</option><option value="satin">缎面柱</option></>}
      </Select>
    </div>
    {recipe.column && <small>原柱宽 {recipe.column.minWidthMm.toFixed(2)}–{recipe.column.maxWidthMm.toFixed(2)} mm · 绿色为中心线</small>}
    {type==='satin' && !recipe.column && <small>请核对长轴。过宽的缎面将按最大针长拆针。</small>}
    {recipe.mode==='tone' && <small>连续色调按整层改色与调针长。逐个明暗区修改请切到结构照片。</small>}
    {recipe.mode==='fur' && <small>按整层换色。针长限制单针的最大跨度，原有毛束转折点会保留。</small>}
    <div className="craft-grid">
      {!outline && <NumberField label={type==='satin'?'柱轴':'针向'} min={0} max={179} unit="°" step={5}
        value={recipe.angleDeg} onChange={angleDeg=>edit({angleDeg})}/>}
      <NumberField label={outline?'针长':'行距'} min={outline?0.8:0.25} max={outline?6:1.2} step={outline?0.1:0.05} unit="mm"
        value={recipe.spacingMm??(outline?(line?(recipe.mode==='tone'?2.4:0.8):2.5):type==='satin'?0.45:0.4)}
        onChange={spacingMm=>edit({spacingMm})}/>
      {type==='tatami' && <NumberField label="弯曲" min={-35} max={35} step={5} unit="°"
        value={recipe.flowBendDeg??0} onChange={flowBendDeg=>edit({flowBendDeg})}/>}
    </div>
    <div className="craft-row">
      <Button size="sm" disabled={!recipe.edit} onClick={()=>edit(null)}>还原选区</Button>
      <Button size="sm" onClick={()=>setTab('proof')}>看绣效</Button>
    </div>
  </>;
  return <div className="craft-studio" data-testid="craft-studio">
    <section className="craft-canvas">
      <div className="craft-top">
        <Button size="sm" onClick={close}>收起试调</Button>
        <Segmented<Tab> value={tab} options={[
          {value:'proof',label:'绣线仿真'}, {value:'edit',label:'区域编辑'},
          {value:'source',label:'原图对照'}, {value:'versions',label:'版本对照'},
        ]} onChange={setTab} ariaLabel="制版视图"/>
        <div className="craft-row">
          <button type="button" className="icon-btn" title="撤销试调 (Ctrl+Z)" aria-label="撤销试调" disabled={frozen||!item.past?.length} data-testid="craft-undo" onClick={()=>actions.adjustCraft({kind:'undo'})}><Icon name="undo"/></button>
          <button type="button" className="icon-btn" title="重做试调 (Ctrl+Shift+Z)" aria-label="重做试调" disabled={frozen||!item.future?.length} data-testid="craft-redo" onClick={()=>actions.adjustCraft({kind:'redo'})}><Icon name="redo"/></button>
        </div>
      </div>
      <div className="craft-stage">
        {tab==='edit' && trace && qualified ? <MapView objects={trace.objects} selected={selected}
          canvas={item.draftCanvas??project.design.canvas} select={select}/> :
          tab==='versions' && pinned && sample ? <>
            <ThreadProof project={pinned.project} view={view} title={'A · '+labels.a}/>
            <ThreadProof project={sample} view={view} title={'B · '+labels.b}/>
          </> : tab==='source' && trace && item.source && sample ?
            <TraceComparison source={item.source} trace={trace} project={sample} placement={projectPlacement(sample,item.sourceId??item.id)} linen/> :
            tab==='edit' && trace ? <span>此模式没有可编辑分区，请选择结构照片或平面图稿。</span> :
            sample ? <ThreadProof project={sample} view={view} title={tab==='versions'?'先固定当前版，再调整参数进行对照':'当前试算'}/> : placeholder}
      </div>
      {(tab==='proof'||tab==='versions') && <div className="craft-bottom">
        <label>布色 <input type="color" aria-label="仿真布色" value={view.fabric} onChange={e=>setView({...view,fabric:e.target.value})}/></label>
        <label>线宽 {view.diameterMm.toFixed(2)} mm <input type="range" min="0.18" max="0.65" step="0.01"
          value={view.diameterMm} onChange={e=>setView({...view,diameterMm:+e.target.value})}/></label>
        <label>光向 <input type="range" min="0" max="360" step="5" value={view.lightDeg} onChange={e=>setView({...view,lightDeg:+e.target.value})}/></label>
        <small>布色、线宽和光照仅影响预览。覆盖按线宽估算，含留白。</small>
      </div>}
      <div className="craft-bottom">{stats}</div>
    </section>
    <aside className="creation-panel">
      <div className="creation-rail-head"><strong>高级试调</strong><small className="ellipsis">{item.fileName}</small></div>
      <div className="creation-panel-scroll">
        <p className="import-intent">在这里试调针法并比较绣效。确认后回到画布排版、调整绣序和修针。</p>
        <section className="craft-section">
          <strong>智能试算</strong>
          <TraceModeSelect options={options} result={trace} onChange={choose}/>
          {advice && <><small>{advice.message}</small><Button size="sm" disabled={!suggestion || frozen} onClick={()=>choose(advice.patch)}
            data-testid="craft-suggest">{advice.label}</Button></>}
          <div className="craft-row">
            <Button size="sm" data-testid="craft-pin" disabled={!canPin} onClick={mark}>{pinned?'替换 A 版':'固定为 A 版'}</Button>

            {pinned && <Button size="sm" disabled={frozen} data-testid="craft-restore"
              onClick={()=>{actions.adjustCraft({kind:'restore',settings:pinned.settings});select('');setTab('proof');}}>恢复 A 版</Button>}
          </div>
          <small>{!canPin && sample?'超过 25 万条记录，请缩小设计后再固定版本。':'收起试调保留 A 版，切换素材或离开预览后清除。'}</small>
        </section>
        {qualified && <section className="craft-section">
          <strong>局部工艺</strong>
          <Select aria-label="编辑分区" className="input select" value={selected?.id??''}
            onChange={e=>{select(e.target.value);setTab('edit');}}>
            <option value="">选择区域或色层</option>
            {trace!.objects.map(o=><option key={o.id} value={o.id}>{o.name}{o.sourceRef.rasterRecipe?.edit?' · 已调':''}</option>)}
          </Select>
          {fields??<small>在「区域编辑」中点选图案，再修改针法、线色或间距。</small>}
          {absent>0 && <small role="status">{absent} 项局部调整未匹配当前形状，已暂停应用。撤销分区变化可恢复。</small>}
          {linked && <small>画布上手动改过的针法与线色优先，锁定对象需先解锁。</small>}
        </section>}
        <CraftCommand revision={item} path={selected} endpoint={endpoint} fur={options.mode==='fur'} apply={proposal=>{
          if(proposal.scope==='image') choose(proposal.patch);
          else {
            const patch=proposal.patch;
            const faceFill=!line && outline && patch.technique;
            edit({...patch,...(faceFill?{spacingMm:patch.spacingMm??0.4}:{}),
              ...(patch.technique==='satin'?{flowBendDeg:0}:{})});
            setTab('proof');
          }
        }}/>
      </div>
      <div className="creation-panel-actions">
        <Button variant="gold" disabled={joining||!ready} data-testid="craft-join" onClick={join}>{joinLabel}</Button>
      </div>
    </aside>
  </div>;
}
