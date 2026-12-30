import { CraftStudio } from '../components/artwork/CraftStudio';
import { TraceComparison } from '../components/artwork/TraceComparison';
import { TraceModeSelect, TraceBrushCanvas, BrushTools, type Brush } from '../components/artwork/TraceTools';
import { usePreviewSession } from '../state/usePreviewSession';
import { SampleSurface } from '../components/StitchSurface';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AiComposer, useAiImageInput } from '../components/AiComposer';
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

export function CreationWorkspace({ onSetup }: { onSetup: () => void }): JSX.Element {
  const state = useWorkspace();
  const { project, shell, actions, aiDraft, aiProviderStatus, aiPreviewAssetId, aiActiveCandidateId, aiBusy, aiJobs, aiLocalPreview, aiLocalBusy, importDraft } = state;
  const module = shell.creationModule;
  const composer = useRef<HTMLTextAreaElement>(null);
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
  const files = useAiImageInput({
    enabled: module === 'ai' && !aiLocalPreview && !joining,
    onImage: image => { actions.openAiForAsset('', image); composer.current?.focus(); },
  });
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
  // The trace item is created asynchronously. Its arrival must not reset a tab the user has chosen.
  const previewKey = module === 'ai' ? candidateId ?? aiPreviewAssetId : activeImport?.id;
  const generated = module === 'ai' && !!selectedCandidate && selectedCandidate.execution !== 'local' &&
    selectedCandidate.requestSnapshot.intent !== 'remove-background';
  useLayoutEffect(() => {
    setBrush(undefined);
    setCraftId(undefined);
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
  const sample = usePreviewSession(module === 'ai' && !canTraceAi ? undefined : activeImport);
  const sampleProject = adoptedCanvas ?? sample.session?.project;
  const sampleView = sampleProject ? (
    <div className="creation-preview sample-board">
      <SampleSurface project={sampleProject} linen={linen}/>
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
        <span className="sample-progress"><span className="studio-spinner"/> {sample.pending ? '正在试算绣效…' : '正在分析图像…'}
          {sample.pending && <Button size="sm" variant="secondary" onClick={sample.cancel} data-testid="cancel-trial">停止试算</Button>}
        </span>}
    </div>
  );
  const fabricToggle = <button className="fabric-toggle" title="切换棉麻或纯色布面" aria-pressed={linen}
    onClick={() => setLinen(v => !v)}><Icon name="fabric" size={15}/>{linen ? '棉麻' : '纯色'}</button>;
  const counts = useMemo(() => sampleProject && previewCounts(sampleProject), [sampleProject]);
  const costs = useMemo(() => sampleProject && previewRisks(sampleProject), [sampleProject]);
  const sampleStats = counts && <small className="sample-stats">{adopted ? '当前画布' : '试算合计'} · {formatNumber(counts.needles)} 针 · {counts.colors} 色 · 换色 {counts.changes} · 剪线 {formatNumber(counts.trims)}
    {costs && ' · 约 '+costs.minutes+' 分钟'}
    {costs?.warning && <span className="trace-risk" title="请放大图案、减少颜色或检查局部针法">{costs.warning}</span>}
    {sample.session?.needsReview ? ' · 采用时需核对' : ''}</small>;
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
  const canvas = activeImport?.draftCanvas ?? project.design.canvas;
  const trace = useMemo(() => activeImport && !stale ? coloredTrace(activeImport) : undefined, [activeImport, stale]);
  const preview = useMemo(() => {
    if (module !== 'import' || !trace?.objects.length) return null;
    return {
      url: tracedObjectsSvgUrl(trace.objects, canvas.widthMm, canvas.heightMm),
      colors: [...new Set((activeImport?.traceResult ?? trace).objects.map(object => object.fillColor.toUpperCase()))],
    };
  }, [module, trace, activeImport, canvas.widthMm, canvas.heightMm]);
  const updateImport = (patch: Partial<ImageTraceOptions>): void => {
    actions.updateImportOptions(patch);
  };

  const traceMode = activeImport?.traceOptions?.mode ?? 'auto';
  const photoMode = traceMode==='portrait' || traceMode==='tone' ||
    (traceMode==='auto' && (trace?.analysis?.mode==='portrait' || trace?.analysis?.mode==='tone' || brush || activeImport?.traceOptions?.strokes?.length));
  const comparison = importView==='compare' && trace && activeImport?.source && sampleProject
    ? <TraceComparison key={activeImport.id} source={activeImport.source} trace={trace} project={sampleProject} linen={linen}/>
    : undefined;
  const modeSelect = activeImport?.kind==='image' && activeImport.traceOptions &&
    <TraceModeSelect options={activeImport.traceOptions} result={trace} onChange={patch=>{
      setBrush(undefined); setImportView('thread'); setCompare(false); updateImport(patch);
    }}/>;
  const importHint = !activeImport ? '选择文件' : stale ? '画布尺寸已变化'
    : activeImport.status === 'processing' ? '正在分区…'
    : activeImport.status === 'cancelled' ? '分区已停止'
    : activeImport.status === 'error' ? '请检查文件或重试'
    : canJoin ? sample.pending ? '试算中' : sample.error ? '试算失败' : '预览中'
    : adopted ? '已加入画布' : '未找到可用对象';

  const joinImport = async (): Promise<void> => {
    if (joining) return;
    setJoining(true);
    try {
      await actions.joinImportDraft();
    } finally {
      setJoining(false);
    }
  };

  const craftButton=activeImport?.kind==='image' && activeImport.id===importDraft.activeId && !adopted &&
    <Button size="sm" data-testid="open-craft" disabled={!canJoin || joining}
      onClick={()=>setCraftId(activeImport.id)}>制版工作台</Button>;
  if (activeImport?.kind==='image' && activeImport.id===craftId && activeImport.id===importDraft.activeId &&
    activeImport.traceOptions && !adopted && !aiLocalPreview) {
    return <div className="creation-workspace" data-testid="creation-workspace">
      <CraftStudio key={activeImport.id} item={activeImport} trace={trace} sample={sampleProject} placeholder={sampleView}
        stats={sampleStats} endpoint={selectedProvider?.endpoint} joining={joining} linked={linked}
        ready={!!sample.session && !!canJoin} join={()=>void joinImport()}
        close={()=>{setCraftId(undefined);setCompare(false);setImportView('thread');}}/>
    </div>;
  }
  return (
    <div className="creation-workspace" data-testid="creation-workspace">
      {module === 'ai' ? (
        <div className="creation-body creation-body--ai">
          <AiHistory history={history} onReuse={appendPrompt} disabled={files.loading || joining}/>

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
                  {canTraceAi && importView === 'thread' && !compare && fabricToggle}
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
                ) : canTraceAi && (importView === 'thread' || importView === 'compare') ? comparison ?? sampleView : (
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
                          if (candidateId && (aiItem?.status === 'done' || stale)) void joinSelected();
                          else if (aiPreviewAssetId && aiItem?.source && (aiItem.status === 'done' || stale)) actions.stageLocalBitmap(aiItem.source);
                          else switchTab('creation', () => actions.setCreationModule('import'));
                        }}>调整绣版</Button>
                      <Button size="sm" variant="gold" data-testid="ai-join" title={previewLabel + ' · ' + importHint}
                        disabled={joining || !sample.session || !canJoin || aiItem?.id !== importDraft.activeId}
                        onClick={() => void joinImport()}>{linked && aiItem?.status === 'done' ? '已加入画布' : linked ? '更新画布' : '加入画布'}</Button>
                    </> : selectedCandidate?.outputType === 'svg' &&
                      <Button variant="secondary" size="sm" data-testid="ai-join"
                        disabled={joining || linkedSources.has(selectedCandidate.artworkSourceId ?? '')}
                        onClick={() => void joinSelected()}>
                        {linkedSources.has(selectedCandidate.artworkSourceId ?? '') ? '已加入画布' : '加入画布'}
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
        </div>
      ) : (
        <div className="creation-body creation-body--import">
          <aside className="creation-rail" aria-label="导入队列">
            <div className="creation-rail-head">
              <span>待处理图片</span>
              <Button size="sm" variant="secondary" onClick={() => void actions.startImportPick()} data-testid="import-pick">
                <Icon name="plus" size={13} /> 选择文件
              </Button>
            </div>
            <div className="creation-scroll">
              {offerAiPreview && (
                <button type="button" className="preview-ai-version" onClick={() => void joinSelected()} disabled={joining}
                  data-testid="import-preview-ai">
                  <img src={selectedImageUrl} alt="" />
                  <span>AI 第 {selectedIndex} 版<strong>预览分区 <Icon name="chevronRight" size={13} /></strong></span>
                </button>
              )}
              {importDraft.items.length > 0 ? (
                <div className="creation-import-list">
                  {importDraft.items.slice().reverse().map((item) => (
                    <div key={item.id} className={item.id === activeImport?.id ? 'creation-import-item is-active' : 'creation-import-item'}>
                      <button type="button" onClick={() => actions.selectImportItem(item.id)}>
                        <span title={item.fileName} className="ellipsis">{item.fileName}</span>
                        <small>{item === activeImport && (sample.error || sample.pending || stale) ? importHint
                          : item.status === 'done' && !linkedSources.has(item.sourceId ?? item.id) ? '可加入'
                          : item.status === 'cancelled' ? '已停止' : STATUS_LABEL[item.status] ?? item.status}</small>
                      </button>
                      <button type="button" className="creation-import-remove" aria-label={`移除 ${item.fileName}`} onClick={() => actions.removeImportItem(item.id)}>
                        <Icon name="cross" size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="creation-muted">支持 PNG、JPG、SVG、DST 等格式。</p>
              )}
            </div>
          </aside>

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
                  <div className="creation-preview">
                    <img
                      src={preview.url}
                      alt="分区预览"
                      data-testid="import-trace-preview"
                    />
                  </div>
                ) : activeImport.kind === 'image' && activeImport.source ? (
                  <div className="creation-preview">
                    {brush && photoMode ? <TraceBrushCanvas key={activeImport.id} source={activeImport.source} brush={brush} radius={radius}
                      strokes={activeImport.traceOptions?.strokes??[]}
                      onCommit={stroke=>updateImport({strokes:[...(activeImport.traceOptions?.strokes??[]),stroke]})}/> :
                    <img src={'data:'+activeImport.source.mime+';base64,'+activeImport.source.dataBase64} alt={activeImport.fileName} data-testid="import-original-preview" />}
                  </div>
                ) : activeImport.kind === 'svg' && activeImport.svgCandidate?.previewSvg ? (
                  <div className="creation-preview">
                    <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(activeImport.svgCandidate.previewSvg)}`} alt={activeImport.fileName} />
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
                    {importView === 'thread' && activeImport.status !== 'cancelled' && fabricToggle}
                    {sampleStats}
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
                      {preview && trace ? `${formatNumber(trace.objects.length)} 个对象 · ${preview.colors.length} 色`
                        : stale ? '预览已过期' : activeImport.source ? `${activeImport.source.widthPx} × ${activeImport.source.heightPx} px`
                        : activeImport.svgCandidate ? `${formatNumber(activeImport.svgCandidate.objects.length)} 个对象` : '暂无可用分区'}
                    </span>
                  </div>
                )}
              </div>
            ) : (
              <div className="creation-empty">
                <Icon name="file" size={28} />
                <strong>选择图片或刺绣文件</strong>
                <p>图片可预览分区，SVG 可直接加入画布，机器文件可查看原始针迹。</p>
                <Button variant="gold" size="sm" onClick={() => void actions.startImportPick()} data-testid="import-primary-action">选择文件</Button>
              </div>
            )}
          </section>

          <aside className="creation-panel" aria-label="导入设置">
            <div className="creation-rail-head">
              <strong>{activeImport?.kind === 'svg' ? '矢量图案' : '图案调整'}</strong>
              <small role="status" data-testid="trace-status">{importHint}</small>
            </div>
            <div className="creation-panel-scroll">
              {!activeImport ? (
                <div className="creation-block-card">
                  <strong>先预览，再加入画布</strong>
                  <p>上传图片后可调整颜色数量和细节。切换页面会保留当前项目中的预览。</p>
                </div>
              ) : (
                <>
                  <div className="creation-base">
                    <span>{activeImport.aiSource ? 'AI 位图' : activeImport.kind === 'svg' ? 'SVG' : '本地图片'}</span>
                    <strong className="ellipsis" title={activeImport.fileName}>{activeImport.fileName}</strong>
                  </div>
                  {sample.error && importView !== 'thread' && (
                    <div className="creation-error" role="status">
                      <p>{sample.error}</p>
                      <Button size="sm" variant="secondary" onClick={() => { setImportView('thread'); sample.retry(); }}>
                        重新试算绣效
                      </Button>
                    </div>
                  )}
                  {activeImport.kind === 'image' && activeImport.traceOptions ? (
                    <div className="creation-form">
                      {!project.design.objects.length && !project.stitches.length && <div>
                        <span className="field-label">画布尺寸 · mm</span>
                        <div className="studio-geometry" key={activeImport.id}>
                          {(['widthMm','heightMm'] as const).map(field => <NumberField key={field}
                            label={field === 'widthMm' ? '宽' : '高'} min={20} max={600} step={1} value={canvas[field]}
                            onChange={value => actions.updateImportOptions({}, { ...canvas, [field]: value })}/>)}
                        </div>
                      </div>}
                      <label className="studio-field">
                        <span>图案大小 · 可用区域的 {activeImport.traceOptions.scalePercent ?? 100}%</span>
                        <input type="range" min={10} max={100} data-testid="trace-scale" value={activeImport.traceOptions.scalePercent ?? 100}
                          onChange={event => updateImport({scalePercent:Number(event.target.value)})}/>
                      </label>
                      {modeSelect}
                      {!photoMode && !!activeImport.traceOptions.strokes?.length && <small className="trace-detail">
                        当前方式不应用照片标记。切回结构照片或连续色调即可恢复。
                      </small>}
                      {trace?.analysis && <small className="trace-detail" title={Object.entries(trace.analysis.timings).map(([k,v])=>k+' '+v+' ms').join(' · ')}>
                        {trace.analysis.width} × {trace.analysis.height} px · {trace.objects.length} 个对象 · {trace.analysis.timings.cache?'已复用分区':'分析 '+trace.analysis.timings.total+' ms'}
                        {trace.analysis.merged>0 && ' · 归并 '+trace.analysis.merged+' 个碎片'}
                      </small>}
                      {(traceMode==='tone' || trace?.analysis?.mode==='tone') && <small className="trace-detail">按原图明暗交错用线，每种颜色生成一层开放针路。建议先局部试绣。</small>}
                      <Toggle checked={activeImport.traceOptions.removeBackground}
                        onChange={value=>updateImport({removeBackground:value})} label="忽略纯色背景"/>
                      {photoMode && <BrushTools options={activeImport.traceOptions} onChange={updateImport}
                        brush={brush} radius={radius} onRadius={setRadius}
                        onBrush={next=>{setBrush(next);setImportView(next?'original':'thread');}}/>}
                      <TracePresets options={activeImport.traceOptions} onChange={updateImport} />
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
                      <Disclosure className="creation-advanced"><summary>高级设置</summary>
                      {traceMode!=='legacy' && <>
                        <Toggle label="指定针向" checked={activeImport.traceOptions.angleDeg!==undefined}
                          onChange={enabled=>updateImport({angleDeg:enabled?45:undefined})}/>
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
                      </Disclosure>
                      {preview ? (
                        <div className="creation-color-strip" aria-label="分区颜色">
                          <small>实际分区 · {preview.colors.length} 色</small>
                          {preview.colors.map(color => <input type="color" key={color} value={activeImport.colorOverrides?.[color] ?? color}
                            title={color} aria-label={'修改分区颜色 ' + color} onChange={e => actions.recolorDraft(color, e.target.value)}/> )}
                        </div>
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
              <div className="creation-panel-actions">
                <Button
                  variant="gold"
                  onClick={() => void joinImport()}
                  disabled={joining || !canJoin || !sample.session}
                  title={importHint}
                  data-testid="import-primary-action"
                >
                  {joining ? '正在加入…' : linked && activeImport.status === 'done' ? '已加入画布' : linked ? '更新画布' : '采用绣版'}
                </Button>
                {activeImport.aiSource ? (
                  <Button variant="ghost" onClick={() => switchTab('creation', () => actions.setCreationModule('ai'))}>返回 AI 创作</Button>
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
              </div>
            ) : null}
          </aside>
        </div>
      )}

      {files.dragging && <div className="home-drop">松开以{picture ? '替换' : '添加'}图片</div>}
    </div>
  );
}
