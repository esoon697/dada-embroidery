import { useRef, useState } from 'react';
import type { PathObject } from '@aemb/core';
import { describeProposal, parseCraftCommand, validateCraftProposal, type CraftProposal } from '../../application/CraftAssistant';
import { imageServiceId } from '../../application/ai/openAiEndpoints';
import { useWorkspace } from '../../state/workspace';
import { Button } from '../Controls';

export function CraftCommand({path, apply, revision, endpoint, fur}:{
  path?:PathObject; apply:(proposal:CraftProposal)=>void; revision:object; endpoint?:string;
  fur?:boolean;
}) {
  const {actions}=useWorkspace();
  const [text,setText]=useState('');
  const [model,setModel]=useState('');
  const [busy,setBusy]=useState(false);
  const [remote,setRemote]=useState(false);
  const [error,setError]=useState('');
  const serial=useRef(0);
  const [proposal,setProposal]=useState<{target?:string; revision:object; plan:CraftProposal}>();
  const current=proposal?.revision===revision && proposal?.target===path?.id ? proposal.plan : undefined;
  const invalidate=()=>{ serial.current++; setBusy(false); setProposal(undefined); setError(''); };
  const submit=async()=>{
    if (remote && !endpoint) {setError('文本服务配置已变化，请重新选择。');return;}
    const selection=!path?'none':path.openContours?'line':'face';
    invalidate();
    const id=serial.current;
    setBusy(true);
    try {
      const plan=remote && endpoint ? validateCraftProposal(await actions.suggestCraft({
        instruction:text,selection,model:model.trim(),serviceId:imageServiceId(endpoint),
      }),selection) : parseCraftCommand(text,selection);
      if (id!==serial.current) return;
      if (fur && plan.scope==='image' && !plan.patch.mode && plan.patch.angleDeg!==undefined) {
        throw new Error('动物毛发使用局部毛向。指定全图针向请同时选择连续色调或结构照片。');
      }
      const type=path?.sourceRef.rasterRecipe?.technique;
      if (plan.scope==='selected' && !path?.openContours && (type==='running'||type==='bean') &&
        !plan.patch.technique && Object.keys(plan.patch).some(k=>k!=='color')) {
        throw new Error('此区当前仅绣轮廓，请先指定榻榻米或缎面，或在局部工艺中修改轮廓针长。');
      }
      if (plan.scope==='selected' && plan.patch.flowBendDeg &&
        (plan.patch.technique??path?.sourceRef.rasterRecipe?.technique)==='satin') {
        throw new Error('弯曲仅用于面填针。请同时指定榻榻米。');
      }
      setProposal({plan,target:path?.id,revision});
    } catch(e) { if (id===serial.current) setError((e as Error).message); }
    finally { if (id===serial.current) setBusy(false); }
  };
  return <section className="craft-section">
    <strong>制版指令</strong>
    <small>{fur ? '本地可用「全图卷毛，毛束密度 95%」「全图长毛，10 色」「选区改成白色」。'
      : '本地可用「全图 8 色，细节 80」「选区改成红色」「针向 45 度，弯曲 20 度」。'}</small>
    {endpoint && <label><input type="checkbox" checked={remote}
      onChange={e=>{invalidate();setRemote(e.target.checked);}}/> 使用 AI 理解指令</label>}
    {remote && endpoint && <>
      <input className="input" value={model} placeholder="此服务的文本模型名" aria-label="文本模型名"
        onChange={e=>{invalidate();setModel(e.target.value);}}/>
      <small>点击解析将向 {new URL(endpoint).host} 发送指令和选区类型，可能收费。图片留在本机。</small>
    </>}
    {!endpoint && <small>当前为本地指令。配置 AI 服务后可选用同一服务的文本模型。</small>}
    <form className="craft-row" onSubmit={e=>{e.preventDefault();if(!busy && text.trim()) void submit();}}>
      <input className="input" aria-label="制版指令" data-testid="craft-command" value={text}
        placeholder="例如，选区改成金色" maxLength={300} onChange={e=>{invalidate();setText(e.target.value);}}/>
      <button className="btn btn-secondary btn-sm" disabled={busy || !text.trim() || (remote && !model.trim())}
        data-testid="craft-parse">{busy?'解析中…':'解析'}</button>
    </form>
    {current && <div className="craft-proposal">
      <span>{describeProposal(current)}</span>
      <Button size="sm" data-testid="craft-apply" onClick={()=>{apply(current);invalidate();}}>应用到试算</Button>
    </div>}
    {error && <small role="alert">{error}</small>}
  </section>;
}
