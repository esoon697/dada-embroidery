import { derivePreviewAction } from '../state/previewAction';
import { boundsOf, placedPaths, projectPlacement, reposition } from '../application/Motif';
import { MotifPlacement } from '../components/artwork/MotifPlacement';
import { CraftStudio, type Version } from '../components/artwork/CraftStudio';
import { TraceComparison } from '../components/artwork/TraceComparison';
import { OriginalLayer, placementTransform, PreviewCanvas } from '../components/artwork/PreviewCanvas';
import { PanelSection } from '../components/artwork/PanelSection';
import { furLabels, traceModeLabels, TraceModeSelect, TraceBrushCanvas, BrushTools, type Brush } from '../components/artwork/TraceTools';
import { usePreviewSession } from '../state/usePreviewSession';
import { SampleSurface, useRoundHoop, HoopControl } from '../components/StitchSurface';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AiComposer } from '../components/AiComposer';
import { useArtworkInput } from '../state/useArtworkInput';
import { AiHistory } from '../components/AiHistory';
import { aiHistory, assetUrl, previewCounts, previewRisks, runningBatch, versionError } from '../state/aiCreation';
import { aiRetryBlockReason, CUTOUT_PROMPT, imageProvider } from '../state/aiDraftSlice';
import { PromptExamples } from '../components/artwork/PromptExamples';
import type { PathObject } from '@aemb/core';
import { coloredTrace, canJoinDraft, svgImportWarnings, traceFitsCanvas } from '../state/importDraftSlice';
import { useWorkspace } from '../state/workspace';
import { Button, NumberField, Segmented, Toggle } from '../components/Controls';
import { Disclosure } from '../components/Disclosure';
import { switchTab } from '../components/Motion';
import { Select } from '../components/Select';
import { Icon } from '../components/Icons';
import { formatNumber, openRingsToPathD, ringsToPathD } from '../lib/format';
import type { ImageSourcePayload, ImageTraceOptions } from '../shared/contracts';

const STATUS_LABEL: Record<string, string> = {
  processing: '描摹中',
  ready: '可加入',
  error: '失败',
  done: '已加入',
};

function tracedObjectsSvgUrl(objects: readonly PathObject[], widthMm: number, heightMm: number): string {
  const body = objects
    .map((object) => {
      const d = object.openContours ? openRingsToPathD(object.rings) : ringsToPathD(object.rings);
      return object.openContours
        ? `<path d="${d}" fill="none" stroke="${object.fillColor}" stroke-width="0.42" stroke-linecap="round" stroke-linejoin="round"/>`
        : `<path d="${d}" fill="${object.fillColor}" fill-rule="evenodd" stroke="rgba(255,255,255,0.16)" stroke-width="0.12"/>`;
    })
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(widthMm * 4)}" height="${Math.round(heightMm * 4)}" viewBox="0 0 ${widthMm} ${heightMm}"><rect width="${widthMm}" height="${heightMm}" fill="#f2ede2"/>${body}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const TRACE_PRESETS = [
  { id: 'simple', label: '简洁', hint: '减少颜色，过滤较小的色块', options: { maxColors: 4, detail: 55, ignoreSpecksMm: 1.5 } },
  { id: 'balanced', label: '均衡', hint: '适合轮廓清晰的彩色图案', options: { maxColors: 8, detail: 80, ignoreSpecksMm: 1 } },
  { id: 'fine', label: '精细', hint: '保留更多色块，可能增加换线次数', options: { maxColors: 12, detail: 95, ignoreSpecksMm: 0.5 } },
];

function TracePresets({ options, onChange }: { options: ImageTraceOptions; onChange: (patch: Partial<ImageTraceOptions>) => void }) {
  const match = TRACE_PRESETS.find(preset => options.maxColors === preset.options.maxColors &&
    (options.detail ?? 80) === preset.options.detail && (options.ignoreSpecksMm ?? 1) === preset.options.ignoreSpecksMm);
  return (
    <div className="trace-presets" role="group" aria-label="分区预设">
      {TRACE_PRESETS.map(preset => (
        <button key={preset.id} type="button" aria-pressed={preset === match}
          title={`${preset.hint} · 最多 ${preset.options.maxColors} 色`}
          data-testid={`trace-preset-${preset.id}`} onClick={() => { if (preset !== match) onChange(preset.options); }}>
          {preset.label}
        </button>
      ))}
      <small>{match?.hint ?? '已自定义分区参数'}</small>
    </div>
  );
}

export function CreationWorkspace({ onSetup, importFiles }: { onSetup: () => void; importFiles:ReturnType<typeof useArtworkInput> }): JSX.Element {
  const state = useWorkspace();
  const { project, shell, actions, aiDraft, aiProviderStatus, aiPreviewAssetId, aiActiveCandidateId, aiBusy, aiJobs, aiLocalPreview, aiLocalBusy, importDraft } = state;
  const module = shell.creationModule;
  const composer = useRef<HTMLTextAreaElement>(null);
  const [pinned,pin]=useState<Version>();
  const [solo,setSolo]=useState(false);
  const [fullView,setFullView]=useState(false);
  const [adjustAi,setAdjustAi]=useState(false);
  const [craftId,setCraftId]=useState<string>();
  const [compare, setCompare] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [importView, setImportView] = useState<'original' | 'trace' | 'thread' | 'compare'>('thread');
  const [linen, setLinen] = useState(true);
  const [brush,setBrush]=useState<Brush>();
  const [radius,setRadius]=useState(2);
  const baseTrial = useRef<string>();
  const [joining, setJoining] = useState(false);
  const [localTolerance, setLocalTolerance] = useState(aiLocalPreview?.tolerance ?? 18);

  const history = useMemo(() => aiHistory(project), [project]);
  const { active, version, candidates: sessionCandidates } = history;
  const selectedCandidate = aiActiveCandidateId ? history.byId.get(aiActiveCandidateId)?.candidate : undefined;
  const candidateId = selectedCandidate?.id;
  const selectedIndex = version(candidateId);
  const parentIndex = version(selectedCandidate?.parentCandidateId);
  const previewAssetId = aiPreviewAssetId ?? selectedCandidate?.outputAssetIds[0];
  const previewAsset = previewAssetId ? project.design.assets[previewAssetId] : undefined;
  const selectedImageUrl = assetUrl(project, previewAssetId);
  const unselectedResult = !selectedImageUrl && history.turns[0]?.versions.find(({ candidate }) =>
    !!project.design.assets[candidate.outputAssetIds[0] ?? '']?.dataBase64);
  const baseId = selectedCandidate?.baseAssetId ?? selectedCandidate?.requestSnapshot.baseAssetId;
  const baseImageUrl = assetUrl(project, baseId);
  const previewLabel = selectedCandidate ? `第 ${selectedIndex} 版` : previewAsset?.fileName ?? '本地图片';
  const picture = aiDraft.picture;
  const pictureUrl = assetUrl(project, picture?.assetId);
  const pictureLabel = picture?.candidateId ? `第 ${version(picture.candidateId)} 版`
    : picture && project.design.assets[picture.assetId]?.fileName || '本地图片';
  const samePicture = picture?.assetId === previewAssetId && picture?.candidateId === candidateId;
  const selectedProvider = imageProvider(aiProviderStatus);
  const batch = aiBusy ? runningBatch(project, aiJobs) : undefined;
  const providerBusy = !!batch;
  const otherSession = batch && batch.sessionId !== active?.id;
  const failed = sessionCandidates.find(candidate => candidate.turnId === aiDraft.followTurnId && !!aiDraft.followTurnId &&
    (candidate.status === 'failed' || candidate.status === 'cancelled') && candidate.providerId === selectedProvider?.id &&
    candidate.modelId === selectedProvider?.modelId);
  const modelRejected = failed?.error?.code === 'image-model-required' || failed?.error?.code === 'image-edit-unavailable';
  const needsSetup = !selectedProvider || modelRejected || failed?.error?.code === 'auth';
  const retry = !!failed && aiDraft.count === 1 && !aiRetryBlockReason(project, failed, selectedProvider);
  const referenceFiles = useArtworkInput({
    enabled: module==='ai' && !craftId && !aiLocalPreview && !joining,
    onImage: image => { actions.openAiForAsset('', image); composer.current?.focus(); },
  });
  const files=module==='import'?importFiles:referenceFiles;
  const submitAi = () => {
    if (providerBusy || aiLocalBusy || files.loading || !aiDraft.prompt.trim()) return;
    if (needsSetup) { onSetup(); return; }
    if (retry) void actions.retryAiCandidate(failed.id);
    else void actions.generateAi();
  };
  const submitLabel = modelRejected ? '更换模型' : needsSetup ? '设置 AI' : retry ? '重试'
    : (picture ? '修改图片' : '生成图片') + (aiDraft.count > 1 ? ` · ${aiDraft.count} 张` : '');
  const appendPrompt = (text: string) => {
    const current = aiDraft.prompt.trimEnd();
    if (!current.endsWith(text)) actions.updateAiDraft({ prompt: current ? current + '，' + text : text });
    composer.current?.focus();
  };
  const toggleCutout = () => {
    const prompt = aiDraft.prompt.replace(CUTOUT_PROMPT, '').replace(/，\s*$/, '').trim();
    actions.updateAiDraft({ cutout: !aiDraft.cutout, prompt: aiDraft.cutout ? prompt : [prompt, CUTOUT_PROMPT].filter(Boolean).join('\n') });
    composer.current?.focus();
  };
  useEffect(() => {
    if (aiLocalPreview) setLocalTolerance(aiLocalPreview.tolerance);
  }, [aiLocalPreview?.tolerance, aiLocalPreview?.baseAssetId]);

  const joinSelected = async (): Promise<void> => {
    if (!selectedCandidate || joining) return;
    setJoining(true);
    try {
      await actions.joinAiCandidate(selectedCandidate.id);
    } finally {
      setJoining(false);
    }
  };

  const aiItem = candidateId ? importDraft.items.find(item => item.aiSource?.aiCandidateId === candidateId)
    : aiPreviewAssetId && previewAsset ? importDraft.items.find(item => !item.aiSource && item.source &&
      item.source.fileName === previewAsset.fileName && item.source.mime === previewAsset.mime && item.source.dataBase64 === previewAsset.dataBase64) : undefined;
  const activeImport = module === 'ai' ? aiItem : importDraft.items.find(item => item.id === importDraft.activeId);
  useEffect(()=>{
    if (activeImport?.traceOptions?.mode==='fur') return;
    if (brush==='whisker' || brush==='growth' || brush==='eye' || brush==='nose' ||
        ((brush==='texture' || brush==='guide') && !activeImport?.traceOptions?.followTexture)) setBrush(undefined);
  },[brush,activeImport?.traceOptions?.mode,activeImport?.traceOptions?.followTexture]);
  // The trace item is created asynchronously. Its arrival must not reset a tab the user has chosen.
  const previewKey = module === 'ai' ? candidateId ?? aiPreviewAssetId : activeImport?.id;
  const generated = module === 'ai' && !!selectedCandidate && selectedCandidate.execution !== 'local' &&
    selectedCandidate.requestSnapshot.intent !== 'remove-background';
  useLayoutEffect(() => {
    setBrush(undefined);
    setCraftId(undefined);
    pin(undefined);
    setSolo(false);
    setAdjustAi(false);
    setImportView(generated && baseTrial.current!==previewAssetId ? 'original' : 'thread');
    baseTrial.current=undefined;
    setCompare(false);
  }, [module, previewKey, generated]);

  const lastRequested = useRef<string>();
  const canTraceAi = module === 'ai' && !aiLocalPreview && !!selectedImageUrl && previewAsset?.mime !== 'image/svg+xml';
  useEffect(() => {
    const key = candidateId ?? aiPreviewAssetId;
    if (!canTraceAi || !key) { lastRequested.current = undefined; return; }
    if (aiItem) {
      lastRequested.current = undefined;
      if (aiItem.id !== importDraft.activeId) actions.selectImportItem(aiItem.id);
    } else if (lastRequested.current !== key) {
      lastRequested.current = key;
      if (candidateId) void actions.joinAiCandidate(candidateId, true);
      else if (previewAsset?.dataBase64) {
        const { fileName, mime, dataBase64, widthPx, heightPx } = previewAsset;
        actions.stageLocalBitmap({ fileName: fileName ?? '本地图片', mime, dataBase64, widthPx, heightPx }, true);
      }
    }
  }, [actions, candidateId, aiPreviewAssetId, previewAsset, canTraceAi, aiItem, importDraft.activeId]);
  const linkedSources = useMemo(() => new Set(project.design.objects.flatMap(object =>
    object.sourceRef.artworkSourceId ? [object.sourceRef.artworkSourceId] : [])), [project.design.objects]);
  const linked = !!activeImport?.sourceId && linkedSources.has(activeImport.sourceId);
  const adopted = linked && activeImport?.status === 'done';
  const appending = !linked && project.design.objects.length > 0;
  const combined = !adopted && project.design.objects.some(o=>o.sourceRef.artworkSourceId!==activeImport?.sourceId);
  const single = combined && solo;
  const canJoin = activeImport && canJoinDraft(activeImport, project);
  const stale = activeImport?.kind === 'image' && !!activeImport.traceRequest && !traceFitsCanvas(activeImport, project);
  // An unchanged adoption already has authoritative stitches, including manual edits.
  const adoptedCanvas = useMemo(() => {
    if (!adopted || !state.planStatus.fresh) return;
    const final = project.stitchEditing?.finalDocument;
    const current = final ? { ...project, stitches: final.stitches, colorBlocks: final.colorBlocks } : project;
    return current.stitches.length ? current : undefined;
  }, [adopted, state.planStatus.fresh, project]);
  // Both tabs refer to the same trial, including when a user stops or retries it.
  const sample = usePreviewSession(module === 'ai' && !canTraceAi ? undefined : activeImport, single);
  const linkedObjects = activeImport && linked ? project.design.objects.filter(o=>o.sourceRef.artworkSourceId===activeImport.sourceId) : [];
  const locked = !!sample.error?.includes('锁定') && linkedObjects.some(o=>o.locked);
  const action=derivePreviewAction({item:activeImport,linked,hasPattern:appending,solo:single,
    joining,ready:!!sample.session && !!canJoin,review:!!sample.session?.needsReview,
    locked,pending:sample.pending,stale:!!stale,error:sample.error});
  const joinLabel=action.label;
  const disabled=files.loading || action.disabled || activeImport?.id!==importDraft.activeId;
  useEffect(()=>{
    if(!activeImport || activeImport.id!==importDraft.activeId || activeImport.status==='processing') return;
    const historyKey=(e:KeyboardEvent)=>{
      if(!(e.ctrlKey||e.metaKey) || e.altKey || e.isComposing || document.querySelector('[role=dialog]') ||
          (e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable=true]'))) return;
      const key=e.key.toLowerCase();
      if(key!=='z' && key!=='y') return;
      e.preventDefault();
      actions.adjustCraft({kind:e.shiftKey||key==='y'?'redo':'undo'});
    };
    window.addEventListener('keydown',historyKey);
    return ()=>window.removeEventListener('keydown',historyKey);
  },[activeImport,importDraft.activeId,actions]);
  const sampleProject = adoptedCanvas ?? sample.session?.project;
  // Keep the last rendered geometry for the same draft while workers run.
  // Save, adoption, and trial controls still require the current session above.
  const canvas = activeImport?.draftCanvas ?? project.design.canvas;
  const currentTrace = useMemo(() => activeImport && !stale ? coloredTrace(activeImport) : undefined, [activeImport, stale]);
  const processing = activeImport?.status === 'processing' && !stale;
  const last = useRef<{ id: string; trace?: typeof currentTrace; raw?: typeof currentTrace; project?: typeof sampleProject }>();
  const previous = activeImport && last.current?.id === activeImport.id ? last.current : undefined;
  const trace = processing ? previous?.trace : currentTrace;
  const raw = processing ? previous?.raw : activeImport?.traceResult;
  const previousProject = previous?.project;
  const drawing = sampleProject ?? ((processing || sample.pending) &&
    previousProject?.design.canvas.widthMm === canvas.widthMm && previousProject.design.canvas.heightMm === canvas.heightMm
      ? previousProject : undefined);
  useLayoutEffect(() => {
    last.current = activeImport && { id: activeImport.id, trace, raw, project: drawing };
  }, [activeImport, trace, raw, drawing]);
  const round = useRoundHoop(drawing, linen && !fullView);
  const transform = useMemo(() => activeImport && (activeImport.placement ??
    projectPlacement(project, activeImport.sourceId ?? activeImport.id)), [project, activeImport]);
  const handle=useMemo(()=>{
    if(!activeImport || !transform || adopted || (!canJoin && !processing) || activeImport.id!==importDraft.activeId) return;
    const sourceId=activeImport.sourceId ?? activeImport.id;
    const members=placedPaths(trace?.objects ?? activeImport.svgCandidate?.objects ?? [],transform);
    if(!members.length) return;
    const bounds=boundsOf(members);
    return {sourceId,members,bounds,move:(patch:import('../application/Motif').Arrangement)=>{
      setImportView('thread');
      setSolo(false);
      actions.adjustCraft({kind:'place',itemId:activeImport.id,placement:reposition(transform,bounds,patch)});
    }};
  },[activeImport,adopted,canJoin,processing,transform,trace,importDraft.activeId,actions]);
  const progress = <span className="sample-progress" role="status"><span className="studio-spinner"/>
    {sample.pending ? '正在试算绣效…' : '正在分析图像…'}
    {sample.pending && <Button size="sm" variant="secondary" onClick={sample.cancel} data-testid="cancel-trial">停止试算</Button>}
  </span>;
  const sampleView = drawing ? (
    <div className="creation-preview sample-board">
      <PreviewCanvas canvas={canvas} full={fullView} round={round}>
        <SampleSurface project={drawing} linen={linen} round={round} updating={!sampleProject} handle={sampleProject && handle}/>
      </PreviewCanvas>
      {!sampleProject && progress}
    </div>
  ) : (
    <div className="creation-preview sample-board" role="status">
      {adopted ? <p>已加入画布。请返回工作台更新针迹后查看绣效。</p>
        : activeImport && !canJoin && (stale || activeImport.status !== 'processing') ?
          <div className="sample-error"><p>{stale ? '画布尺寸已变化，请重新预览。' : activeImport.error ??
            (activeImport.status === 'cancelled' ? '已停止分区。' : '未找到可制版的图形，请检查原稿或调整分区。')}</p>
            {activeImport.kind === 'image' && <Button size="sm" onClick={actions.retryImportTrace}>重新分区</Button>}
          </div>
        : sample.error ? <div className="sample-error"><p>{sample.error}</p>
        <Button size="sm" onClick={sample.retry}>重新试算</Button></div> :
        <>
        {activeImport?.source && <img className="pending-original" alt="正在处理的原图" src={'data:'+activeImport.source.mime+';base64,'+activeImport.source.dataBase64}/>}
        {progress}</>}
    </div>
  );
  const fabricToggle = <div className="preview-fabric-tools"
    style={{visibility: importView === 'thread' && !compare && activeImport?.status !== 'cancelled' ? 'visible' : 'hidden'}}>
    {combined && <Segmented<'all'|'one'> ariaLabel="预览范围" value={single?'one':'all'}
      options={[{value:'all',label:'组合预览'},{value:'one',label:'仅看此图'}]}
      onChange={v=>setSolo(v==='one')}/>}
    <button className="fabric-toggle" aria-label="棉麻布面" aria-pressed={linen}
    title="切换棉麻或纯色布面。仅当画布为正方形、使用棉麻且针迹全部落在圆内时显示金色圆框。装饰不参与导出。"
    onClick={() => setLinen(v => !v)}><Icon name="fabric" size={16}/>
    </button>
    <HoopControl project={drawing} full={fullView} linen={linen} toggle={()=>setFullView(v=>!v)}/>
  </div>;
  const counts = useMemo(() => sampleProject && previewCounts(sampleProject), [sampleProject]);
  const costs = useMemo(() => sampleProject && previewRisks(sampleProject), [sampleProject]);
  const sampleStats = counts && <small className="sample-stats">{single ? '仅此图' : adopted ? '当前画布' : linked ? '更新后合计' : appending ? '追加后合计' : '单图试算'} · {formatNumber(counts.needles)} 针 · {counts.colors} 色 · 换色 {counts.changes} · 剪线 {formatNumber(counts.trims)}
    {costs && ' · 约 '+costs.minutes+' 分钟'}
    {costs?.warning && <span className="trace-risk" title="请放大图案、减少颜色或检查局部针法">{costs.warning}</span>}
    {sample.session?.needsReview ? ' · 加入前需核对' : ''}</small>;
  const traceIssue = aiItem && !adopted && !canJoin && aiItem.status !== 'processing';
  const previewState = sampleStats ?? (adopted ? '请回画布更新针迹'
    : traceIssue ? <>
      <span title={aiItem.error}>{stale ? '画布尺寸已变化' : aiItem.status === 'cancelled' ? '已停止分区'
        : aiItem.error || '没有可绣区域，请调整分区'}</span>
      {importView === 'original' && <button className="ai-text-link" disabled={aiItem.id !== importDraft.activeId}
        onClick={actions.retryImportTrace}>重新分区</button>}
    </> : sample.error ? <>
      <span title={sample.error}>{sample.error}</span>
      {importView === 'original' && <button className="ai-text-link" onClick={sample.retry}>重新试算</button>}
    </> : <><span className="studio-spinner"/>{sample.pending ? '正在试算绣效…' : '正在分析图像…'}</>);

  const offerAiPreview = !!selectedCandidate && !!selectedImageUrl && selectedCandidate?.outputType !== 'svg' &&
    (selectedCandidate?.status === 'completed' || selectedCandidate?.status === 'adopted') &&
    !importDraft.items.some(item => item.aiSource?.aiCandidateId === selectedCandidate.id);
  const preview = useMemo(() => {
    if (!trace?.objects.length) return null;
    return {
      url: tracedObjectsSvgUrl(trace.objects, canvas.widthMm, canvas.heightMm),
      colors: [...new Set((raw ?? trace).objects.map(object => object.fillColor.toUpperCase()))],
    };
  }, [trace, raw, canvas.widthMm, canvas.heightMm]);
  const viewBox = '0 0 '+canvas.widthMm+' '+canvas.heightMm;
  const original = activeImport?.source && trace && (
    <div className="creation-preview sample-board">
      <PreviewCanvas canvas={canvas} full={fullView}>
        <svg className="sample-surface" viewBox={viewBox}>
          <rect width="100%" height="100%" fill="var(--linen)"/>
          <OriginalLayer source={activeImport.source} canvas={canvas} trace={trace} placement={transform}
            testId={module==='ai' && !adjustAi ? 'ai-original' : 'import-original-preview'}
            alt={module==='ai' && !adjustAi ? previewLabel : activeImport.fileName}/>
        </svg>
      </PreviewCanvas>
    </div>
  );
  const canvasFields = !project.design.objects.length && !project.stitches.length && activeImport?.kind==='image' && !adopted && <div className="creation-form">
    <span className="field-label">画布尺寸 · mm</span>
    <div className="studio-geometry" key={activeImport.id}>
      {(['widthMm','heightMm'] as const).map(field => <NumberField key={field}
        label={field === 'widthMm' ? '宽' : '高'} min={20} max={600} step={1} value={canvas[field]}
        onChange={value => actions.updateImportOptions({}, { ...canvas, [field]: value })}/>)}
    </div>
  </div>;
  const placement=handle && <MotifPlacement key={handle.sourceId} members={handle.members} canvas={canvas}
    others={project.design.objects.filter(o=>o.sourceRef.artworkSourceId!==handle.sourceId)}
    updating={processing} canvasFields={canvasFields} onChange={handle.move}/>;
  const updateImport = (patch: Partial<ImageTraceOptions>): void => {
    actions.updateImportOptions(patch);
  };

  const traceMode = activeImport?.traceOptions?.mode ?? 'auto';
  const photoMode = traceMode==='portrait' || traceMode==='tone' || traceMode==='fur' ||
    (traceMode==='auto' && (trace?.analysis?.mode==='portrait' || trace?.analysis?.mode==='tone' || brush || activeImport?.traceOptions?.strokes?.length));
  const comparison = importView==='compare' && trace && activeImport?.source && sampleProject
    ? <TraceComparison key={activeImport.id} source={activeImport.source} trace={trace} project={sampleProject} placement={projectPlacement(sampleProject,activeImport.sourceId??activeImport.id)} linen={linen}/>
    : undefined;
  const modeSelect = activeImport?.kind==='image' && activeImport.traceOptions &&
    <TraceModeSelect options={activeImport.traceOptions} result={trace} onChange={patch=>{
      setBrush(undefined); setImportView('thread'); setCompare(false); updateImport(patch);
    }}/>;
  const importHint = !activeImport ? '选择文件' : stale ? '画布尺寸已变化'
    : activeImport.status === 'processing' ? '正在分区…'
    : activeImport.status === 'cancelled' ? '分区已停止'
    : activeImport.status === 'error' ? '请检查文件或重试'
    : canJoin ? sample.pending ? '试算中' : sample.error ? '试算失败' : '预览就绪'
    : adopted ? '已加入画布' : '未找到可用对象';

  const joinImport = async (): Promise<void> => {
    if (!activeImport || disabled) return;
    if (action.kind==='combine') {setSolo(false); setImportView('thread'); return;}
    if (action.kind==='edit' || action.kind==='locate') {
      actions.selectObjects(linkedObjects.filter(o=>!locked || o.locked).map(o=>o.id));
      actions.setEmbroideryPanel('properties');
      actions.closeCreation();
      return;
    }
    setJoining(true);
    try {
      await actions.joinImportDraft(activeImport,project);
    } finally {
      setJoining(false);
    }
  };

  const craftButton = !adopted && activeImport?.kind === 'image' && activeImport.id === importDraft.activeId &&
      <Button size="sm" data-testid="open-craft" disabled={!canJoin || joining || files.loading}
        title="试调分区针法、线色和针向，对照两版绣效。确认加入后才会更改画布。"
        onClick={() => {setSolo(false);setCraftId(activeImport.id);}}>高级试调</Button>;
  const craft=activeImport?.kind==='image' && activeImport.id===craftId && activeImport.id===importDraft.activeId &&
    activeImport.traceOptions && !adopted && (module === 'import' || !aiLocalPreview) &&
      <CraftStudio pinned={pinned} pin={pin} key={activeImport.id} item={activeImport} trace={trace} sample={sampleProject} placeholder={sampleView}
        stats={sampleStats} endpoint={selectedProvider?.endpoint} joining={joining} joinLabel={joinLabel} linked={linked}
        ready={!disabled} join={()=>void joinImport()}
        close={()=>{setCraftId(undefined);setCompare(false);setImportView('thread');}}/>;
  return (
    <div className="creation-workspace" data-testid="creation-workspace">
      {module === 'ai' && !adjustAi ? (
        <div className="creation-body creation-body--ai">
          <AiHistory history={history} onReuse={appendPrompt} disabled={files.loading || joining}/>

          {craft || <>
          <section className="creation-canvas" aria-label="版本预览">
            {aiLocalPreview ? (
              <div className="creation-preview-wrap">
                <div className="creation-preview is-checker">
                  <img src={`data:${aiLocalPreview.mime};base64,${aiLocalPreview.dataBase64}`} alt="去背景预览" />
                </div>
                <span className="creation-preview-caption">去背景预览</span>
              </div>
            ) : selectedImageUrl ? (
              <div className="creation-preview-wrap">
                <div className="creation-preview-toolbar">
                  {canTraceAi && <Segmented<'original' | 'thread' | 'compare'>
                    value={importView==='trace' ? 'original' : importView}
                    options={[{value:'original',label:'原图'},{value:'thread',label:'绣效'},{value:'compare',label:'细节对照'}]}
                    onChange={v => {setImportView(v); setCompare(false);}} ariaLabel="图案预览"/>}
                  {canTraceAi && aiItem?.id===importDraft.activeId && !adopted && modeSelect}
                  {canTraceAi && craftButton}
                  {canTraceAi && fabricToggle}
                  {baseImageUrl && selectedImageUrl ? (
                    <Segmented<'single' | 'compare'>
                      value={compare ? 'compare' : 'single'}
                      options={[
                        { value: 'single', label: '当前版本' },
                        { value: 'compare', label: '对比修改前' },
                      ]}
                      onChange={(value) => { setCompare(value === 'compare'); if (value === 'compare') setImportView('original'); }}
                      ariaLabel="预览方式"
                    />
                  ) : null}
                </div>
                {compare && baseImageUrl && selectedImageUrl ? (
                  <div className="creation-compare">
                    <div className="creation-preview is-checker"><img src={baseImageUrl} alt="修改前" />
                      <span>修改前{parentIndex > 0 && ` · 第 ${parentIndex} 版`}</span></div>
                    <div className="creation-preview is-checker"><img src={selectedImageUrl} alt="当前版本" />
                      <span>修改后 · {previewLabel}</span></div>
                  </div>
                ) : canTraceAi && (importView === 'thread' || importView === 'compare') ? comparison ?? sampleView : original || (
                  <div className="creation-preview is-checker">
                    <img src={selectedImageUrl} alt={previewLabel} data-testid="ai-original" />
                  </div>
                )}
                <div className="ai-preview-footer">
                  <div className="creation-preview-caption" aria-live="polite">
                    <span className="ellipsis" title={previewLabel}>预览 · {previewLabel}</span>
                    {parentIndex > 0 && <span>来自第 {parentIndex} 版</span>}
                    {canTraceAi && <span className="ai-preview-state" data-testid="ai-preview-state">{previewState}</span>}
                  </div>
                  <div className="ai-preview-buttons">
                    {baseImageUrl && baseId && <Button size="sm" variant="secondary" data-testid="ai-try-base"
                      onClick={()=>{
                        baseTrial.current=baseId;
                        if(selectedCandidate?.parentCandidateId) actions.selectAiCandidate(selectedCandidate.parentCandidateId);
                        else actions.openAiForAsset(baseId);
                        setImportView('thread');
                      }}>底图试绣</Button>}
                    {canTraceAi && previewAssetId && !samePicture && <Button size="sm" variant="secondary" disabled={files.loading} data-testid="ai-use-preview"
                      onClick={() => {
                        actions.updateAiDraft({ picture: { assetId: previewAssetId, candidateId } });
                        composer.current?.focus();
                      }}>用这张修改</Button>}
                    {canTraceAi ? <>
                      <Button size="sm" variant="secondary" data-testid="ai-adjust" disabled={joining || !aiItem || aiItem.id !== importDraft.activeId}
                        onClick={() => {
                          if (adopted || stale) actions.updateImportOptions({});
                          setAdjustAi(true);
                          setImportView('thread');
                        }}>调整分区</Button>
                      <Button size="sm" variant="gold" data-testid="ai-join" title={previewLabel + ' · ' + importHint}
                        disabled={disabled}
                        onClick={() => void joinImport()}>{joinLabel}</Button>
                    </> : selectedCandidate?.outputType === 'svg' &&
                      <Button variant="secondary" size="sm" data-testid="ai-join"
                        disabled={joining || linkedSources.has(selectedCandidate.artworkSourceId ?? '')}
                        onClick={() => void joinSelected()}>
                        {linkedSources.has(selectedCandidate.artworkSourceId ?? '') ? '已加入画布' : joinLabel}
                      </Button>}
                  </div>
                </div>
              </div>
            ) : providerBusy && !otherSession ? (
              <div className="creation-empty" role="status"><span className="studio-spinner" /><strong>正在生成图案…</strong>
                <p>可以继续写下一轮描述，新结果会保存在创作记录里。</p></div>
            ) : unselectedResult ? (
              <div className="creation-empty" role="status">
                <strong>新图片已保存到创作记录</strong>
                <p>当前输入已保留，预览新图不会更换底图。</p>
                <Button onClick={() => actions.selectAiCandidate(unselectedResult.candidate.id)}>
                  查看第 {unselectedResult.number} 版
                </Button>
              </div>
            ) : failed ? (
              <div className="creation-empty"><strong>{failed.status === 'cancelled' ? '已取消生成' : '这次没有生成图片'}</strong>
                <p>输入已保留。{needsSetup ? '请检查 AI 设置。' : '可以调整描述，或在创作记录中查看详情。'}</p></div>
            ) : (
              <PromptExamples draft={aiDraft.prompt} onChange={(prompt) => {
                actions.updateAiDraft({ prompt });
                composer.current?.focus();
              }} />
            )}
          </section>

          <aside className="creation-panel" aria-label="AI 创作">
            <div className="creation-rail-head">
              <strong>{aiLocalPreview ? '去背景预览' : 'AI 创作'}</strong>
              <small>{!selectedProvider ? '未设置 AI' : selectedProvider.synthetic ? '演示模式' : '图片模型已配置'}</small>
            </div>
            <div className="creation-panel-scroll">
              {aiLocalPreview ? (
                <div className="creation-local">
                  <label className="studio-field">
                    <span>背景容差 {localTolerance}</span>
                    <input type="range" min={0} max={120} value={localTolerance}
                      onChange={event => {
                        const next = Number(event.target.value);
                        setLocalTolerance(next);
                        void actions.previewAiRemoveBackground(next);
                      }}/>
                  </label>
                  {aiLocalPreview.stats.confidence === 'low' && <p className="creation-warning">未检测到统一背景，可调高容差，或取消后尝试 AI 抠图。</p>}
                </div>
              ) : <>
                <AiComposer input={composer} text={aiDraft.prompt} files={files} onChange={prompt => actions.updateAiDraft({ prompt })}
                  picture={picture ? { url: pictureUrl ?? '', label: pictureLabel } : undefined}
                  onPreview={picture && !samePicture ? () => picture.candidateId
                    ? actions.selectAiCandidate(picture.candidateId) : actions.openAiForAsset(picture.assetId) : undefined}
                  onRemove={() => { actions.updateAiDraft({ picture: null }); composer.current?.focus(); }}
                  onSubmit={submitAi} hint={selectedProvider?.synthetic ? '演示模式使用示例图片' : !selectedProvider
                    ? '可直接预览和制版，使用 AI 前请先设置图片模型。' : 'Ctrl + Enter 提交 · 仅发送本次内容'}/>
                {picture && <div className="creation-quick">
                  <button type="button" disabled={providerBusy || aiLocalBusy || files.loading || !pictureUrl} data-testid="ai-quick-remove-bg"
                    onClick={() => void actions.previewAiRemoveBackground(18)}>{aiLocalBusy ? '处理中…' : '本地去背景'}</button>
                  <button type="button" onClick={toggleCutout} aria-pressed={!!aiDraft.cutout} data-testid="ai-quick-cutout">{aiDraft.cutout ? '取消抠图' : 'AI 抠图'}</button>
                  <button type="button" onClick={() => appendPrompt('保留主体轮廓，合并相近色块，去掉零碎装饰和细线')}>简化细节</button>
                  <button type="button" data-testid="ai-quick-style" onClick={() => appendPrompt('将整张图改成简洁的平涂插画，保留主体特征，用轮廓清晰的大色块替代纹理和细线')}>改风格</button>
                </div>}
                {failed && !providerBusy && <div className="creation-error" role="alert">
                  <strong>{failed.status === 'cancelled' ? '已取消生成，输入已保留。' : '生成失败：' + versionError(failed)}</strong>
                </div>}
                <Disclosure className="creation-advanced" open={showAdvanced} onToggle={(event) => setShowAdvanced((event.target as HTMLDetailsElement).open)}>
                  <summary>高级设置 <small>{picture ? '跟随底图' : aiDraft.ratio} · {aiDraft.count} 张</small></summary>
                  <div className="creation-form">
                    {!picture ? (
                      <div className="creation-ratio-row">
                        <span>比例</span>
                        <div className="creation-chips">
                          {['1:1', '3:2', '2:3'].map((ratio) => (
                            <button
                              key={ratio}
                              type="button"
                              aria-pressed={aiDraft.ratio === ratio}
                              className={aiDraft.ratio === ratio ? 'is-active' : ''}
                              onClick={() => actions.updateAiDraft({ ratio })}
                            >
                              {ratio}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}
                    <label className="studio-field">
                      <span>数量</span>
                      <Select className="input select" value={aiDraft.count} onChange={(event) => actions.updateAiDraft({ count: Number(event.target.value) })}>
                        {[1, 2, 3, 4].map((count) => <option key={count} value={count}>{count}</option>)}
                      </Select>
                    </label>
                    {aiDraft.count > 1 && <small className="composer-hint">将分别请求 {aiDraft.count} 张图片，服务商可能按张计费。</small>}
                  </div>
                </Disclosure>
              </>}
            </div>
            {batch && <div className="ai-batch-progress" role="status" data-testid="ai-batch-progress">
              {otherSession && <button type="button" className="ai-text-link ellipsis"
                onClick={() => actions.selectAiSession(batch.sessionId)}>前往生成中的对话 · {batch.title}</button>}
              <div><span className="studio-spinner"/>{batch.editing ? '正在修改图片' : '正在生成图片'}
                {batch.total > 1 && <span>已处理 {batch.finished} / {batch.total}{batch.failed ? ` · ${batch.failed} 张失败` : ''}</span>}
              </div>
              {batch.total > 1 && <progress max={batch.total} value={batch.finished} aria-label="本轮已处理图片"/>}
            </div>}
            <div className="creation-panel-actions">
              {aiLocalPreview ? <>
                <Button variant="gold" disabled={aiLocalBusy} data-testid="ai-primary-action"
                  onClick={() => void actions.applyAiRemoveBackground()}>应用为新版本</Button>
                <Button variant="ghost" onClick={actions.cancelAiLocalPreview}>取消</Button>
              </> : providerBusy ? <Button variant="secondary" onClick={() => void actions.cancelAi()} data-testid="ai-primary-action">
                {otherSession ? '取消另一对话的生成' : batch.total > 1 ? '取消剩余任务' : '取消生成'}
              </Button> : <Button variant="gold" disabled={aiLocalBusy || files.loading || !aiDraft.prompt.trim()}
                onClick={submitAi} data-testid="ai-primary-action">{submitLabel}</Button>}
            </div>
          </aside>
          </>}
        </div>
      ) : (
        <div className="creation-body creation-body--import">
          {adjustAi && module==='ai' ? <AiHistory history={history} onReuse={appendPrompt} disabled={files.loading || joining}/> : <aside className="creation-rail" aria-label="导入队列">
            <div className="creation-rail-head">
              <span>本次导入</span>
              <Button size="sm" variant="secondary" disabled={files.loading || joining} onClick={() => void actions.startImportPick()} data-testid="import-pick">
                <Icon name="plus" size={13} /> {files.loading ? '读取中…' : '选择文件'}
              </Button>
            </div>
            <div className="creation-scroll">
              <p className="creation-muted">点选只切换预览。逐张加入画布，即可组合多个图案。</p>
              {!!files.failures.length && <div role="status" className="import-failures">
                <strong>未导入 · {files.failures.length}</strong>
                {files.failures.map((reason,i)=><p key={i}>{reason}</p>)}
                <Button size="sm" onClick={files.clearFailures}>知道了</Button>
              </div>}
              {offerAiPreview && (
                <button type="button" className="preview-ai-version" onClick={() => void joinSelected()} disabled={joining}
                  data-testid="import-preview-ai">
                  <img src={selectedImageUrl} alt="" />
                  <span>AI 第 {selectedIndex} 版<strong>预览分区 <Icon name="chevronRight" size={13} /></strong></span>
                </button>
              )}
              {importDraft.items.length > 0 && (
                <div className="creation-import-list">
                  {importDraft.items.map((item,index) => (
                    <div key={item.id} className={item.id === activeImport?.id ? 'creation-import-item is-active' : 'creation-import-item'}>
                      <button type="button" aria-pressed={item === activeImport} onClick={() => actions.selectImportItem(item.id)}>
                        {(item.source || item.svgCandidate?.previewSvg) && <img alt="" decoding="async" loading="lazy"
                          src={item.source ? 'data:'+item.source.mime+';base64,'+item.source.dataBase64
                            : 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(item.svgCandidate!.previewSvg!)}/>}
                        <span title={item.fileName} className="ellipsis">{index+1} · {item.fileName}</span>
                        <small>{item === activeImport && (sample.error || sample.pending || stale) ? importHint
                          : item.status === 'done' && !linkedSources.has(item.sourceId ?? item.id) ? '可加入'
                          : item.status === 'ready' && linkedSources.has(item.sourceId ?? item.id) ? '可更新'
                          : item.status === 'cancelled' ? '已停止' : STATUS_LABEL[item.status] ?? item.status}</small>
                      </button>
                      <button type="button" className="creation-import-remove" title="从列表移除，保留画布上的图案" aria-label={`移除 ${item.fileName}`} onClick={() => actions.removeImportItem(item.id)}>
                        <Icon name="cross" size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>}

          {craft || <>
          <section className="creation-canvas" aria-label="导入预览">
            {activeImport ? (
              <div className="creation-preview-wrap">
                {activeImport.status === 'cancelled' && activeImport.source && importView !== 'original' ? (
                  <div className="creation-preview creation-trace-pending">
                    <img decoding="async" src={`data:${activeImport.source.mime};base64,${activeImport.source.dataBase64}`} alt={`原图 · ${activeImport.fileName}`}/>
                    <div className="creation-empty" role="status">
                      <strong>分区已停止，当前显示原图</strong>
                      <p>参数已保留，可重新预览。</p>
                    </div>
                  </div>
                ) : importView === 'thread' || importView === 'compare' ? comparison ?? sampleView :
                  activeImport.kind === 'image' && importView !== 'original' && !preview ? (
                  <div className="creation-preview creation-trace-pending">
                    <div className="creation-empty" role="status">
                      {stale ? <strong>画布尺寸已变化，请重新预览</strong>
                        : activeImport.status === 'processing' ? <><span className="studio-spinner" /><strong>正在分析图像…</strong></>
                        : activeImport.status === 'cancelled' ? <><strong>已停止分区</strong><p>参数已保留，可重新预览。</p></>
                        : activeImport.status === 'error' ? <strong>分区失败，请重试</strong>
                        : <><strong>没有可用区域</strong><p>尝试保留背景或降低杂点过滤尺寸。</p></>}
                    </div>
                  </div>
                ) : activeImport.kind === 'image' && preview && importView === 'trace' ? (
                  <div className="creation-preview sample-board">
                    <PreviewCanvas canvas={canvas} full={fullView}>
                      <svg className="sample-surface" viewBox={viewBox} aria-label="分区预览" data-testid="import-trace-preview">
                        <rect width="100%" height="100%" fill="var(--linen)"/>
                        <image width="100%" height="100%" transform={placementTransform(transform)} href={preview.url}/>
                      </svg>
                    </PreviewCanvas>
                    {processing && progress}
                  </div>
                ) : activeImport.kind === 'image' && activeImport.source ? (
                  (!brush && original) ||
                  <div className="creation-preview">
                    {brush && photoMode ? <TraceBrushCanvas key={activeImport.id} source={activeImport.source} brush={brush} radius={radius}
                      strokes={activeImport.traceOptions?.strokes??[]}
                      onCommit={stroke=>updateImport({strokes:[...(activeImport.traceOptions?.strokes??[]),stroke]})}/> :
                    <img src={'data:'+activeImport.source.mime+';base64,'+activeImport.source.dataBase64} alt={activeImport.fileName} data-testid="import-original-preview" />}
                  </div>
                ) : activeImport.kind === 'svg' && activeImport.svgCandidate?.previewSvg ? (
                  <div className="creation-preview sample-board">
                    <PreviewCanvas canvas={canvas} full={fullView}>
                      <svg className="sample-surface" viewBox={viewBox} aria-label={activeImport.fileName}>
                        <rect width="100%" height="100%" fill="var(--linen)"/>
                        <image x={5} y={5} width={canvas.widthMm-10} height={canvas.heightMm-10} transform={placementTransform(transform)}
                          href={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(activeImport.svgCandidate.previewSvg)}`}/>
                      </svg>
                    </PreviewCanvas>
                  </div>
                ) : activeImport.status === 'processing' ? (
                  <div className="creation-empty"><span className="studio-spinner" /><strong>描摹中…</strong></div>
                ) : activeImport.status === 'error' ? (
                  <div className="creation-empty"><strong>描摹失败</strong><p>{activeImport.error}</p></div>
                ) : (
                  <div className="creation-empty"><strong>正在读取文件…</strong></div>
                )}
                {(
                  <div className="creation-preview-toolbar">
                    <Segmented<'original' | 'trace' | 'thread' | 'compare'>
                      value={importView}
                      options={[
                        { value: 'original', label: '原图' },
                        { value: 'thread', label: '绣效' },
                        ...(activeImport.kind === 'image' ? [{ value: 'trace' as const, label: '分区' }, { value: 'compare' as const, label: '细节对照' }] : []),
                      ]}
                      onChange={v=>{setBrush(undefined);setImportView(v);}}
                      ariaLabel="导入预览"
                    />
                    {craftButton}
                    {fabricToggle}
                    <div className="preview-metrics">
                    {sampleStats ?? <small className="sample-stats">{importHint}</small>}
                    {!stale && activeImport.status === 'processing' ? (
                      <Button size="sm" variant="secondary" data-testid="trace-cancel" onClick={() => actions.cancelImportTrace(activeImport.id)}>
                        停止分区
                      </Button>
                    ) : !stale && activeImport.status === 'cancelled' ? (
                      <Button size="sm" variant="secondary" data-testid="trace-resume" onClick={actions.retryImportTrace}>
                        重新预览
                      </Button>
                    ) : null}
                    <span className="creation-preview-caption">
                      {preview && trace ? `${formatNumber(trace.objects.length)} 个对象`
                        : stale ? '预览已过期' : activeImport.source ? `${activeImport.source.widthPx} × ${activeImport.source.heightPx} px`
                        : activeImport.svgCandidate ? `${formatNumber(activeImport.svgCandidate.objects.length)} 个对象` : '暂无可用分区'}
                    </span>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="creation-empty import-dropzone">
                <Icon name="file" size={28} />
                <strong role="status">{files.loading ? '正在读取文件…' : '拖入图片或刺绣文件'}</strong>
                <p>PNG、JPG、WebP、BMP、SVG 可一次拖入多份<br/>DST 等机器文件请单独拖入，直接查看原始针迹</p>
                <Button variant="gold" disabled={files.loading} onClick={() => void actions.startImportPick()} data-testid="import-primary-action">选择文件</Button>
              </div>
            )}
          </section>

          <aside key={activeImport?.id} className="creation-panel adjustment-panel" aria-label="导入设置">
            <div className="creation-rail-head">
              <strong>{activeImport?.kind === 'svg' ? '矢量图案' : '图案调整'}</strong>
              <small role="status" data-testid="trace-status">{importHint}</small>
            </div>
            <div className="creation-panel-scroll">
              {!activeImport ? (
                <div className="creation-block-card">
                  <strong>预览绣效，再加入画布</strong>
                  <p>图片可调整分区、线色和针法。SVG 已有矢量轮廓，可直接试算绣效。</p>
                  <p>加入后回到画布排版、调整绣序和修针。临时预览只在本次编辑中保留。</p>
                </div>
              ) : (
                <>
                  <div className="panel-subject">
                    {activeImport.source ? <img alt="" src={'data:'+activeImport.source.mime+';base64,'+activeImport.source.dataBase64}/>
                      : activeImport.svgCandidate?.previewSvg ? <img alt="" src={'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(activeImport.svgCandidate.previewSvg)}/>
                      : <Icon name="image" size={24}/>}
                    <div>
                      <strong className="ellipsis" title={activeImport.fileName}>{activeImport.fileName}</strong>
                      <small data-testid="import-intent">
                        {activeImport.kind==='svg' ? 'SVG · 无需分区' : trace ? trace.objects.length+' 个分区' : '位图'}
                        {' · '}{adopted ? '已加入画布' : linked ? '尚未更新图案' : '未加入画布'}
                      </small>
                    </div>
                  </div>
                  {placement || canvasFields}
                  {sample.error && importView !== 'thread' && (
                    <div className="creation-error" role="status">
                      <p>{sample.error}</p>
                      <Button size="sm" variant="secondary" onClick={() => { setImportView('thread'); sample.retry(); }}>
                        重新试算绣效
                      </Button>
                    </div>
                  )}
                  {adopted ? <div className="creation-block-card">
                    <strong>正在查看画布上的绣效</strong>
                    <p>排版、换线色、调针法或修针，请到画布编辑。</p>
                    {activeImport.kind==='image' && <>
                      <p>需要重新识别图片轮廓时，可以重新分区。提交前会核对受影响的手调设置。</p>
                      <Button size="sm" data-testid="restart-trace" onClick={()=>{setImportView('thread');actions.updateImportOptions({});}}>重新分区</Button>
                    </>}
                  </div> : activeImport.kind === 'image' && activeImport.traceOptions ? (
                    <div className="creation-form trace-sections">
                      <PanelSection title="分区设置" icon="layers"
                        summary={(traceMode==='fur' ? '动物毛发 · '+furLabels[activeImport.traceOptions.furStyle??'long'] : traceModeLabels[traceMode])+' · 最多 '+activeImport.traceOptions.maxColors+' 色'+
                          (photoMode && activeImport.traceOptions.followTexture?' · 顺毛':'')}>
                        {modeSelect}
                        <label className="studio-field">
                          <span>分区范围 {activeImport.traceOptions.scalePercent ?? 100}%</span>
                          <input type="range" min={10} max={100} data-testid="trace-scale" value={activeImport.traceOptions.scalePercent ?? 100}
                            onChange={event => updateImport({scalePercent:Number(event.target.value)})}/>
                        </label>
                        {!photoMode && !!activeImport.traceOptions.strokes?.length && <small className="trace-detail">
                          当前方式不应用照片标记。切回照片或毛发模式即可恢复。
                        </small>}
                        <Toggle checked={activeImport.traceOptions.removeBackground}
                          onChange={value=>updateImport({removeBackground:value})} label="忽略纯色背景"/>
                        <details className="preset-picker">
                          <summary>切换预设</summary>
                          <TracePresets options={activeImport.traceOptions} onChange={updateImport}/>
                        </details>
                        <label className="studio-field">
                          <span>最多颜色数 {activeImport.traceOptions.maxColors}</span>
                          <input
                            type="range"
                            min={2}
                            max={16}
                            data-testid="trace-colors"
                            value={activeImport.traceOptions.maxColors}
                            onChange={(event) => updateImport({ maxColors: Math.max(2, Math.min(16, Number(event.target.value) || 8)) })}
                          />
                        </label>
                        <Disclosure className="creation-advanced"><summary>高级设置 <small>细节 {activeImport.traceOptions.detail ?? 80}</small></summary>
                          {traceMode!=='legacy' && traceMode!=='fur' && <>
                            <Toggle label="指定针向" checked={activeImport.traceOptions.angleDeg!==undefined}
                              onChange={enabled=>updateImport(enabled?{angleDeg:45,followTexture:undefined}:{angleDeg:undefined})}/>
                            {activeImport.traceOptions.angleDeg!==undefined && <label className="studio-field">
                              <span>针向 {activeImport.traceOptions.angleDeg}°</span>
                              <input type="range" min={0} max={179} value={activeImport.traceOptions.angleDeg}
                                onChange={e=>updateImport({angleDeg:Number(e.target.value)})}/>
                            </label>}
                          </>}
                          <label className="studio-field">
                            <span>细节 {activeImport.traceOptions.detail ?? 80}</span>
                            <input
                              type="range"
                              min={0}
                              max={100}
                              value={activeImport.traceOptions.detail ?? 80}
                              onChange={(event) => updateImport({ detail: Number(event.target.value) })}
                            />
                          </label>
                          <label className="studio-field">
                            <span>忽略杂点（mm）</span>
                            <input
                              className="input"
                              type="number"
                              min={0}
                              max={20}
                              step={0.5}
                              value={activeImport.traceOptions.ignoreSpecksMm ?? 1}
                              onChange={(event) => updateImport({ ignoreSpecksMm: Math.max(0, Number(event.target.value) || 0) })}
                            />
                          </label>
                          <Toggle
                            checked={activeImport.traceOptions.thinLinesToStitches ?? false}
                            onChange={(value) => updateImport({ thinLinesToStitches: value })}
                            label={photoMode ? "保留更多细线" : "保留细线和小色块"}
                          />
                          {activeImport.traceOptions.removeBackground ? (
                            <label className="studio-field">
                              <span>背景容差</span>
                              <input
                                className="input"
                                type="number"
                                min={0}
                                max={120}
                                value={activeImport.traceOptions.backgroundTolerance}
                                onChange={(event) => updateImport({ backgroundTolerance: Math.max(0, Math.min(120, Number(event.target.value) || 0)) })}
                              />
                            </label>
                          ) : null}
                          {trace?.analysis && <small className="trace-detail" title={Object.entries(trace.analysis.timings).map(([k,v])=>k+' '+v+' ms').join(' · ')}>
                            {trace.analysis.width} × {trace.analysis.height} px · {trace.objects.length} 个分区
                            {trace.analysis.merged>0 && ' · 归并 '+trace.analysis.merged+' 个碎片'}
                          </small>}
                        </Disclosure>
                      </PanelSection>
                      {!!photoMode && <PanelSection title="局部修整" icon="pen"
                        summary={activeImport.traceOptions.strokes?.length ? '已标记 '+activeImport.traceOptions.strokes.length+' 笔'
                          : traceMode==='fur' ? '标注眼鼻、毛根到毛尖与胡须'
                          : activeImport.traceOptions.followTexture ? '顺毛范围、毛向引导与细节保护' : '保护细节、擦除或恢复'}
                        onToggle={open => { if (!open && brush) { setBrush(undefined); setImportView('thread'); } }}>
                        <BrushTools options={activeImport.traceOptions} onChange={updateImport}
                          brush={brush} radius={radius} onRadius={setRadius}
                          onBrush={next=>{setBrush(next);setImportView(next?'original':'thread');}}/>
                      </PanelSection>}
                      {preview ? (
                        <PanelSection title="线色" icon="palette" summary={<>
                          <span className="panel-colors">{preview.colors.slice(0,5).map(color =>
                            <i key={color} style={{background:activeImport.colorOverrides?.[color] ?? color}}/>)}</span>
                          实际 {preview.colors.length} 色</>}>
                          <div className="creation-color-strip" aria-label="分区颜色">
                            {preview.colors.map(color => <input type="color" key={color} disabled={processing} value={activeImport.colorOverrides?.[color] ?? color}
                              title={color} aria-label={'修改分区颜色 ' + color} onChange={e => actions.recolorDraft(color, e.target.value)}/> )}
                          </div>
                        </PanelSection>
                      ) : null}
                      {trace?.warnings.slice(0, 2).map(message => <p key={message} className="creation-warning">{message}</p>)}
                      {stale ? (
                        <Button size="sm" variant="secondary" onClick={() => actions.retryImportTrace()}>按新尺寸重新预览</Button>
                      ) : activeImport.status === 'error' && activeImport.error ? (
                        <div className="creation-error" role="alert">
                          <strong>描摹失败：{activeImport.error}</strong>
                          <Button size="sm" variant="ghost" onClick={() => actions.retryImportTrace()}>重试</Button>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <div className="creation-form">
                      <div className="creation-kv"><span>对象</span><strong>{formatNumber(activeImport.svgCandidate?.objects.length ?? 0)}</strong></div>
                      <div className="creation-kv"><span>颜色</span><strong>{activeImport.svgCandidate?.palette.length ?? 0}</strong></div>
                      {svgImportWarnings(activeImport.svgWarnings ?? []).map(message => <p key={message} className="creation-warning">{message}</p>)}
                      {activeImport.error ? <p className="creation-warning">{activeImport.error}</p> : null}
                    </div>
                  )}
                </>
              )}
            </div>
            {activeImport ? (
              <div className="creation-panel-actions preview-actions">
                <small className="preview-impact" role="status">{action.hint}</small>
                {adjustAi || activeImport.aiSource ? (
                  <Button variant="ghost" onClick={() => {setAdjustAi(false);switchTab('creation', () => actions.setCreationModule('ai'));}}>返回 AI 创作</Button>
                ) : activeImport.kind === 'image' && activeImport.source ? (
                  <Button
                    variant="ghost"
                    onClick={() => actions.openAiForAsset('', activeImport.source as ImageSourcePayload)}
                    disabled={joining || activeImport.status === 'processing'}
                    data-testid="import-use-ai"
                  >
                    用 AI 修改
                  </Button>
                ) : null}
                <Button
                  variant="gold"
                  onClick={() => void joinImport()}
                  disabled={disabled}
                  title={importHint}
                  data-testid="import-primary-action"
                >
                  <span data-testid={adopted?'edit-on-canvas':undefined}>{joinLabel}</span>
                </Button>
              </div>
            ) : null}
          </aside>
          </>}
        </div>
      )}

      {files.dragging && <div className="home-drop">{module === 'import' ? '松开以导入文件' : picture ? '松开以替换图片' : '松开以添加图片'}</div>}
    </div>
  );
}
