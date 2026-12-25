import { usePreviewSession } from '../state/usePreviewSession';
import { SampleSurface } from '../components/StitchSurface';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ModelSetupDialog } from '../components/ModelSetupDialog';
import { PromptExamples } from '../components/artwork/PromptExamples';
import {
  intentLabel,
  type AiCandidate,
  type AiIntent,
  type AiSession,
  type AiTurn,
  type PathObject,
} from '@aemb/core';
import { coloredTrace, canJoinDraft, traceFitsCanvas } from '../state/importDraftSlice';
import { useWorkspace } from '../state/workspace';
import { Button, NumberField, Segmented, Toggle } from '../components/Controls';
import { Disclosure } from '../components/Disclosure';
import { Fade, switchTab } from '../components/Motion';
import { Select } from '../components/Select';
import { Icon } from '../components/Icons';
import { formatNumber, openRingsToPathD, ringsToPathD } from '../lib/format';
import type { ImageSourcePayload, ImageTraceOptions } from '../shared/contracts';

const STATUS_LABEL: Record<string, string> = {
  queued: '排队中',
  generating: '生成中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  adopted: '已加入',
  processing: '描摹中',
  ready: '可加入',
  error: '失败',
  done: '已加入',
};

function assetUrl(project: { design: { assets: Record<string, { mime: string; dataBase64?: string }> } }, assetId: string | undefined): string | null {
  if (!assetId) return null;
  const asset = project.design.assets[assetId];
  return asset?.dataBase64 ? `data:${asset.mime};base64,${asset.dataBase64}` : null;
}

function candidateUrl(project: Parameters<typeof assetUrl>[0], candidate: AiCandidate | undefined): string | null {
  return candidate ? assetUrl(project, candidate.outputAssetIds[0]) : null;
}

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

export function CreationWorkspace(): JSX.Element {
  const state = useWorkspace();
  const { project, shell, actions, aiDraft, aiProviderStatus, aiSelectedProviderId, aiActiveCandidateId, aiBusy, aiJobs, aiLocalPreview, aiLocalBusy, importDraft } = state;
  const module = shell.creationModule;
  const [showModelDialog, setShowModelDialog] = useState(false);
  const composer = useRef<HTMLTextAreaElement>(null);
  const [compare, setCompare] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [importView, setImportView] = useState<'original' | 'trace' | 'thread'>('thread');
  const [linen, setLinen] = useState(true);
  const [joining, setJoining] = useState(false);
  const [localTolerance, setLocalTolerance] = useState(aiLocalPreview?.tolerance ?? 18);

  const workspace = project.aiWorkspace;
  const sessions = workspace?.sessions ?? [];
  const activeSession: AiSession | undefined = useMemo(() => {
    if (!workspace) return undefined;
    return (
      workspace.sessions.find((session) => session.id === workspace.activeSessionId) ??
      workspace.sessions.find((session) => session.status === 'active') ??
      workspace.sessions[workspace.sessions.length - 1]
    );
  }, [workspace]);
  const sessionCandidates = useMemo(
    () => (workspace && activeSession ? workspace.candidates.filter((candidate) => candidate.sessionId === activeSession.id) : []),
    [workspace, activeSession],
  );
  const turns = useMemo(
    () => (workspace && activeSession ? (workspace.turns ?? []).filter((turn) => turn.sessionId === activeSession.id).sort((a, b) => a.index - b.index) : []),
    [workspace, activeSession],
  );
  const selectedCandidate =
    sessionCandidates.find((candidate) => candidate.id === aiActiveCandidateId) ??
    sessionCandidates.find((candidate) => candidate.id === activeSession?.activeCandidateId) ??
    sessionCandidates[sessionCandidates.length - 1];
  const parentCandidate = selectedCandidate?.parentCandidateId
    ? workspace?.candidates.find((candidate) => candidate.id === selectedCandidate.parentCandidateId)
    : undefined;

  const draftBaseAsset = aiDraft.baseAssetId ? project.design.assets[aiDraft.baseAssetId] : undefined;
  const baseAssetId = aiDraft.baseAssetId ?? selectedCandidate?.outputAssetIds[0];
  const baseAsset = baseAssetId ? project.design.assets[baseAssetId] : undefined;
  const hasBase = Boolean(baseAsset);
  const baseImageUrl = aiDraft.baseAssetId ? assetUrl(project, aiDraft.baseAssetId) : candidateUrl(project, parentCandidate);
  const selectedImageUrl = candidateUrl(project, selectedCandidate);

  const providers = (aiProviderStatus?.providers ?? []).filter(p => p.capabilities.textToImage || p.capabilities.imageEdit);
  const selectedProvider =
    providers.find((provider) => provider.id === (aiSelectedProviderId ?? aiProviderStatus?.defaultProviderId)) ?? providers[0];
  const providerSupportsImages = Boolean(selectedProvider?.capabilities.textToImage || selectedProvider?.capabilities.imageEdit);
  const needsModel = !selectedProvider || !selectedProvider.configured || !providerSupportsImages;
  const providerLabel = (provider: (typeof providers)[number]): string =>
    `${provider.name.replace(/ Provider$/, '')}${provider.configured ? '' : '（未配置）'}`;

  const draftText = hasBase ? aiDraft.instruction : aiDraft.prompt;
  const providerBusy = aiBusy && aiJobs.some((job) => job.projectId === project.manifest.id && (job.status === 'queued' || job.status === 'running'));

  useEffect(() => {
    setCompare(false);
  }, [selectedCandidate?.id]);
  useEffect(() => {
    if (aiLocalPreview) setLocalTolerance(aiLocalPreview.tolerance);
  }, [aiLocalPreview?.tolerance, aiLocalPreview?.baseAssetId]);

  const selectCandidate = (candidateId: string): void => {
    actions.selectAiCandidate(candidateId);
  };

  const baseParams = (): { baseAssetId?: string; baseCandidateId?: string } => {
    if (aiDraft.baseAssetId) return { baseAssetId: aiDraft.baseAssetId };
    if (selectedCandidate?.outputAssetIds[0]) {
      return { baseAssetId: selectedCandidate.outputAssetIds[0], baseCandidateId: selectedCandidate.id };
    }
    return {};
  };

  const submitAi = (): void => {
    if (needsModel || providerBusy || aiLocalBusy) return;
    const text = draftText.trim();
    if (!text) return;
    const base = baseParams();
    const intent: AiIntent = hasBase ? aiDraft.editTab : 'text-to-image';
    void actions.generateAi(text, {
      intent,
      instruction: hasBase ? text : undefined,
      ...base,
      count: aiDraft.count,
      ratio: aiDraft.ratio,
      style: aiDraft.style,
      providerId: selectedProvider?.id,
    });
  };

  const quickCutout = (): void => {
    if (needsModel || providerBusy || aiLocalBusy) return;
    void actions.generateAi('抠图，只保留主体，边缘干净', {
      intent: 'cutout',
      instruction: '抠图，只保留主体，边缘干净',
      ...baseParams(),
      count: 1,
      providerId: selectedProvider?.id,
    });
  };

  const joinSelected = async (): Promise<void> => {
    if (!selectedCandidate || joining) return;
    setJoining(true);
    try {
      await actions.joinAiCandidate(selectedCandidate.id);
    } finally {
      setJoining(false);
    }
  };

  const activeTurnForSelected = selectedCandidate?.turnId
    ? turns.find((turn) => turn.id === selectedCandidate.turnId)
    : undefined;
  const selectedIndex = selectedCandidate ? sessionCandidates.findIndex((candidate) => candidate.id === selectedCandidate.id) + 1 : 0;

  const joinLabel = selectedCandidate?.outputType === 'svg' ? '加入画布' : '调整绣版';
  const primaryAiAction = (): JSX.Element => {
    if (aiLocalPreview) {
      return (
        <>
          <Button variant="gold" onClick={() => void actions.applyAiRemoveBackground()} disabled={aiLocalBusy} data-testid="ai-primary-action">
            {aiLocalBusy ? '处理中…' : '应用为新版本'}
          </Button>
          <Button variant="ghost" onClick={() => actions.cancelAiLocalPreview()}>取消</Button>
        </>
      );
    }
    if (providerBusy) {
      return (
        <Button variant="secondary" onClick={() => void actions.cancelAi()} data-testid="ai-primary-action">
          取消生成
        </Button>
      );
    }
    if (needsModel && selectedCandidate && (selectedCandidate.status === 'completed' || selectedCandidate.status === 'adopted')) {
      return (
        <Button variant="gold" onClick={() => void joinSelected()} disabled={joining} data-testid="ai-primary-action">
          {joinLabel}
        </Button>
      );
    }
    if (needsModel) {
      return (
        <Button variant="gold" onClick={() => setShowModelDialog(true)} data-testid="ai-primary-action">
          配置模型
        </Button>
      );
    }
    const retryable = selectedCandidate?.status === 'failed' || selectedCandidate?.status === 'cancelled';
    if (draftText.trim() && !(retryable && draftText.trim() === (selectedCandidate.requestSnapshot.instruction || selectedCandidate.prompt))) {
      return (
        <>
          <Button variant="gold" onClick={submitAi} data-testid="ai-primary-action">
            {hasBase ? '应用修改' : '生成图片'}
          </Button>
          {selectedCandidate && (selectedCandidate.status === 'completed' || selectedCandidate.status === 'adopted') ? (
            <Button variant="ghost" onClick={() => void joinSelected()} disabled={joining}>
              {joinLabel}
            </Button>
          ) : null}
        </>
      );
    }
    if (selectedCandidate?.status === 'failed' || selectedCandidate?.status === 'cancelled') {
      return (
        <>
          <Button variant="gold" onClick={() => void actions.retryAiCandidate(selectedCandidate.id)} data-testid="ai-primary-action">
            重试
          </Button>
          <Button variant="ghost" onClick={() => { composer.current?.focus(); composer.current?.select(); }}>修改指令</Button>
        </>
      );
    }
    if (selectedCandidate && (selectedCandidate.status === 'completed' || selectedCandidate.status === 'adopted')) {
      return (
        <Button variant="gold" onClick={() => void joinSelected()} disabled={joining} data-testid="ai-primary-action">
          {joining ? '准备中…' : joinLabel}
        </Button>
      );
    }
    return (
      <Button variant="gold" onClick={submitAi} disabled={!draftText.trim()} data-testid="ai-primary-action">
        {hasBase ? '应用修改' : '生成图片'}
      </Button>
    );
  };

  const candidateId = selectedCandidate?.id;
  const aiItem = candidateId ? importDraft.items.find(item => item.aiSource?.aiCandidateId === candidateId) : undefined;
  const activeImport = module === 'ai' ? aiItem : importDraft.items.find(item => item.id === importDraft.activeId);
  const lastRequested = useRef<string>();
  const canTraceAi = module === 'ai' && !aiLocalPreview && !providerBusy && !!selectedImageUrl &&
    selectedCandidate?.outputType !== 'svg' && selectedCandidate?.status === 'completed';
  useEffect(() => {
    if (!canTraceAi || !candidateId) { lastRequested.current = undefined; return; }
    if (aiItem) {
      if (aiItem.id !== importDraft.activeId) actions.selectImportItem(aiItem.id);
    } else if (lastRequested.current !== candidateId) {
      lastRequested.current = candidateId;
      void actions.joinAiCandidate(candidateId, true);
    }
  }, [actions, candidateId, canTraceAi, aiItem, importDraft.activeId]);
  const sample = usePreviewSession(module === 'ai' && !canTraceAi ? undefined : activeImport);
  const sampleView = sample.session ? (
    <div className="creation-preview sample-board">
      <SampleSurface project={sample.session.project} linen={linen}/>
    </div>
  ) : (
    <div className="creation-preview sample-board" role="status">
      {sample.error ? <div className="sample-error"><p>{sample.error}</p>
        <Button size="sm" onClick={sample.retry}>重新试算</Button></div> :
        <span className="sample-progress"><span className="studio-spinner"/> {sample.pending ? '正在试算绣效…' : '正在划分色块…'}
          {sample.pending && <Button size="sm" variant="secondary" onClick={sample.cancel} data-testid="cancel-trial">停止试算</Button>}
        </span>}
    </div>
  );
  const fabricToggle = <button className="fabric-toggle" title="切换棉麻或纯色布面" aria-pressed={linen}
    onClick={() => setLinen(v => !v)}><Icon name="fabric" size={15}/>{linen ? '棉麻' : '纯色'}</button>;
  const sampleStats = sample.session && <small className="sample-stats">{formatNumber(sample.session.project.stitches.length)} 条针迹
    {sample.session.needsReview ? ' · 采用时需核对' : ''}</small>;

  const offerAiPreview = !!selectedImageUrl && selectedCandidate?.outputType !== 'svg' &&
    (selectedCandidate?.status === 'completed' || selectedCandidate?.status === 'adopted') &&
    !importDraft.items.some(item => item.aiSource?.aiCandidateId === selectedCandidate.id);
  const canvas = activeImport?.draftCanvas ?? project.design.canvas;
  const stale = activeImport?.kind === 'image' && !!activeImport.traceRequest && !traceFitsCanvas(activeImport, project);
  const trace = useMemo(() => activeImport && !stale ? coloredTrace(activeImport) : undefined, [activeImport, stale]);
  const preview = useMemo(() => {
    if (module !== 'import' || !trace?.objects.length) return null;
    return {
      url: tracedObjectsSvgUrl(trace.objects, canvas.widthMm, canvas.heightMm),
      colors: [...new Set((activeImport?.traceResult ?? trace).objects.map(object => object.fillColor.toUpperCase()))],
    };
  }, [module, trace, activeImport, canvas.widthMm, canvas.heightMm]);
  useEffect(() => { setImportView('thread'); setCompare(false); }, [activeImport?.id, module, candidateId]);
  const linked = activeImport && project.design.objects.some(o => o.sourceRef.artworkSourceId === activeImport.sourceId);
  const updateImport = (patch: Partial<ImageTraceOptions>): void => {
    actions.updateImportOptions(patch);
  };

  const canJoin = activeImport && canJoinDraft(activeImport, project);
  const importHint = !activeImport ? '选择文件' : stale ? '画布尺寸已变化'
    : activeImport.status === 'processing' ? '正在分区…'
    : activeImport.status === 'cancelled' ? '分区已停止'
    : activeImport.status === 'error' ? '请检查文件或重试'
    : canJoin ? sample.pending ? '试算中' : sample.error ? '试算失败' : '预览中'
    : linked && activeImport.status === 'done' ? '已加入画布' : '未找到可用对象';

  const joinImport = async (): Promise<void> => {
    if (joining) return;
    setJoining(true);
    try {
      await actions.joinImportDraft();
    } finally {
      setJoining(false);
    }
  };

  return (
    <div className="creation-workspace" data-testid="creation-workspace">
      {module === 'ai' ? (
        <div className="creation-body creation-body--ai">
          <aside className="creation-rail" aria-label="AI 会话与版本">
            <div className="creation-rail-head">
              <span>会话</span>
              <Button size="sm" variant="secondary" onClick={() => actions.newAiSession()} data-testid="ai-new-session">
                <Icon name="plus" size={13} /> 新对话
              </Button>
            </div>
            <div className="creation-scroll">
              {sessions.length > 0 ? (
                <div className="creation-session-list">
                  {sessions.slice().reverse().map((session) => (
                    <button
                      key={session.id}
                      type="button"
                      className={session.id === activeSession?.id ? 'creation-session is-active' : 'creation-session'}
                      onClick={() => actions.selectAiSession(session.id)}
                    >
                      <span className="ellipsis" title={session.title}>{session.title}</span>
                      <small>{session.candidateIds.length}</small>
                    </button>
                  ))}
                </div>
              ) : null}
              {activeSession && turns.length > 0 ? (
                <div className="creation-turns">
                  {turns.map((turn) => {
                    const turnCandidates = turn.candidateIds
                      .map((id) => sessionCandidates.find((candidate) => candidate.id === id))
                      .filter((candidate): candidate is AiCandidate => Boolean(candidate));
                    return (
                      <article key={turn.id} className="creation-turn" data-testid="ai-turn">
                        <header>
                          <span>第 {turn.index + 1} 轮 · {intentLabel(turn.intent)}</span>
                          <small>{STATUS_LABEL[turn.status] ?? turn.status}</small>
                        </header>
                        <p className="ellipsis" title={turn.instruction}>{turn.instruction}</p>
                        <div className="creation-thumbs">
                          {turnCandidates.map((candidate) => {
                            const url = candidateUrl(project, candidate);
                            const active = candidate.id === selectedCandidate?.id;
                            return (
                              <button
                                key={candidate.id}
                                type="button"
                                className={active ? 'creation-thumb is-active' : 'creation-thumb'}
                                onClick={() => selectCandidate(candidate.id)}
                                title={STATUS_LABEL[candidate.status] ?? candidate.status}
                                data-testid="ai-version-thumb"
                              >
                                {url ? <img src={url} alt="" /> : <span>{STATUS_LABEL[candidate.status] ?? candidate.status}</span>}
                              </button>
                            );
                          })}
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <p className="creation-muted">生成的图片会保留在这里，可随时选回上一版。</p>
              )}
            </div>
          </aside>

          <section className="creation-canvas" aria-label="版本预览">
            {aiLocalPreview ? (
              <div className="creation-preview-wrap">
                <div className="creation-preview is-checker">
                  <img src={`data:${aiLocalPreview.mime};base64,${aiLocalPreview.dataBase64}`} alt="去背景预览" />
                </div>
                <span className="creation-preview-caption">去背景预览</span>
              </div>
            ) : selectedImageUrl || baseImageUrl ? (
              <div className="creation-preview-wrap">
                <div className="creation-preview-toolbar">
                  {canTraceAi && <Segmented<'original' | 'thread'>
                    value={importView === 'thread' ? 'thread' : 'original'}
                    options={[{value:'original',label:'原图'},{value:'thread',label:'绣效'}]}
                    onChange={v => {setImportView(v); setCompare(false);}} ariaLabel="图案预览"/>}
                  {canTraceAi && importView === 'thread' && !compare && fabricToggle}
                  {baseImageUrl && selectedImageUrl ? (
                    <Segmented<'single' | 'compare'>
                      value={compare ? 'compare' : 'single'}
                      options={[
                        { value: 'single', label: '当前版本' },
                        { value: 'compare', label: '对比上一版' },
                      ]}
                      onChange={(value) => setCompare(value === 'compare')}
                      ariaLabel="预览方式"
                    />
                  ) : null}
                  {providerBusy ? (
                    <span className="creation-preview-status"><span className="studio-spinner" /> 生成中…</span>
                  ) : null}
                </div>
                {compare && baseImageUrl && selectedImageUrl ? (
                  <div className="creation-compare">
                    <div className="creation-preview is-checker"><img src={baseImageUrl} alt="上一版" /></div>
                    <div className="creation-preview is-checker"><img src={selectedImageUrl} alt="当前版本" /></div>
                  </div>
                ) : canTraceAi && importView === 'thread' && (!aiItem || aiItem.status === 'processing' || canJoin) ? sampleView : (
                  <div className="creation-preview is-checker">
                    <img src={selectedImageUrl ?? baseImageUrl ?? undefined} alt={selectedImageUrl ? `第 ${selectedIndex} 个版本` : '待修改的原图'} />
                  </div>
                )}
                <span className="creation-preview-caption">
                  {selectedImageUrl ? `第 ${selectedIndex} 个版本` : '待修改的原图'}
                  {aiItem?.error ? ' · ' + aiItem.error : aiItem?.status === 'ready' && !canJoin ? ' · 未找到可用色块，请调整分区' : sampleStats}
                  {activeTurnForSelected?.baseCandidateId ? ' · 基于上一版' : ''}
                </span>
              </div>
            ) : providerBusy ? (
              <div className="creation-empty" role="status"><span className="studio-spinner" /><strong>正在生成图案…</strong></div>
            ) : (
              <PromptExamples draft={aiDraft.prompt} onChange={(prompt) => {
                actions.updateAiDraft({ prompt });
                composer.current?.focus();
              }} />
            )}
          </section>

          <aside className="creation-panel" aria-label="AI 生图操作">
            <div className="creation-rail-head">
              <strong>{aiLocalPreview ? '去背景预览' : hasBase ? '修改图案' : '生成图案'}</strong>
              <small>{needsModel ? '待配置' : selectedProvider?.synthetic ? '演示模式' : '模型已配置'}</small>
            </div>
            <div className="creation-panel-scroll">
              <div className="creation-model-row">
                <Select
                  className="input select" disabled={!providers.length}
                  value={selectedProvider?.id ?? ''}
                  onChange={(event) => actions.setAiProvider(event.target.value)}
                  aria-label="模型"
                >
                  {!providers.length && <option value="">未配置图片模型</option>}
                  {providers.map((provider) => (
                    <option key={provider.id} value={provider.id}>{providerLabel(provider)}</option>
                  ))}
                </Select>
                {!needsModel && <Button size="sm" variant="ghost" onClick={() => setShowModelDialog(true)} data-testid="ai-open-model-setup">
                  配置模型
                </Button>}
              </div>

              {needsModel ? (
                <div className="creation-block-card">
                  <strong>尚未连接生图模型</strong>
                  <p>连接后可生成和修改图片，也可以直接导入本地图片。</p>
                  <Button variant="secondary" onClick={() => void actions.startImportPick()}>导入本地文件</Button>
                </div>
              ) : null}

              {hasBase ? (
                <div className="creation-base">
                  <span>底图</span>
                  <strong className="ellipsis">
                    {draftBaseAsset?.fileName ?? (selectedCandidate ? `第 ${selectedIndex} 个版本` : '当前底图')}
                  </strong>
                </div>
              ) : null}

              {hasBase && !aiLocalPreview ? (
                <div className="creation-edit-tabs" role="tablist" aria-label="修图方式">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={aiDraft.editTab === 'image-to-image'}
                    className={aiDraft.editTab === 'image-to-image' ? 'creation-edit-tab is-active' : 'creation-edit-tab'}
                    onClick={() => aiDraft.editTab !== 'image-to-image' && switchTab('edit', () => actions.updateAiDraft({ editTab: 'image-to-image' }))}
                  >
                    图生图
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={aiDraft.editTab === 'image-edit'}
                    className={aiDraft.editTab === 'image-edit' ? 'creation-edit-tab is-active' : 'creation-edit-tab'}
                    onClick={() => aiDraft.editTab !== 'image-edit' && switchTab('edit', () => actions.updateAiDraft({ editTab: 'image-edit' }))}
                  >
                    指令修图
                  </button>
                </div>
              ) : null}

              {aiLocalPreview ? (
                <div className="creation-local">
                  <label className="studio-field">
                    <span>背景容差 {localTolerance}</span>
                    <input
                      type="range"
                      min={0}
                      max={120}
                      value={localTolerance}
                      onChange={(event) => setLocalTolerance(Number(event.target.value))}
                      onPointerUp={() => void actions.previewAiRemoveBackground(localTolerance)}
                      onKeyUp={() => void actions.previewAiRemoveBackground(localTolerance)}
                    />
                  </label>
                  {aiLocalPreview.stats.confidence === 'low' ? (
                    <p className="creation-warning">未检测到统一背景，可调高容差，或改用 AI 抠图。</p>
                  ) : null}
                </div>
              ) : (
                <>
                  {hasBase && !needsModel ? (
                    <div className="creation-quick">
                      <button type="button" onClick={() => void actions.previewAiRemoveBackground(18)} disabled={providerBusy || aiLocalBusy} data-testid="ai-quick-remove-bg">
                        去背景
                      </button>
                      <button type="button" onClick={quickCutout} disabled={providerBusy || !selectedProvider?.capabilities.imageEdit} data-testid="ai-quick-cutout">
                        AI 抠图
                      </button>
                      <button type="button" onClick={() => actions.updateAiDraft({ editTab: 'image-to-image' })} disabled={providerBusy}>
                        改风格
                      </button>
                    </div>
                  ) : null}
                  <label className="studio-field">
                    <span>{hasBase ? (aiDraft.editTab === 'image-to-image' ? '描述想变成什么样' : '描述要改什么') : '描述你想生成的图案'}</span>
                    <textarea
                      ref={composer}
                      value={draftText}
                      rows={5}
                      placeholder={
                        hasBase
                          ? aiDraft.editTab === 'image-to-image'
                            ? '例如：改成扁平刺绣风格，保留主体'
                            : '例如：去掉背景，只保留中间的猫'
                          : '例如：一朵玫瑰徽章，扁平刺绣风格'
                      }
                      onChange={(event) =>
                        hasBase
                          ? actions.updateAiDraft({ instruction: event.target.value })
                          : actions.updateAiDraft({ prompt: event.target.value })
                      }
                      onKeyDown={(event) => {
                        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                          event.preventDefault();
                          submitAi();
                        }
                      }}
                      data-testid="ai-composer-input"
                    />
                    <small className="composer-hint">{selectedProvider?.synthetic ? '演示模型用于体验流程，生成结果为示例图。' : needsModel ? '输入内容会保留，配置后即可生成。' : 'Ctrl + Enter 提交描述'}</small>
                  </label>
                </>
              )}

              {selectedCandidate?.error ? (
                <div className="creation-error" role="alert">
                  <strong>生成失败：{selectedCandidate.error.message}</strong>
                </div>
              ) : null}

              <Disclosure className="creation-advanced" open={showAdvanced} onToggle={(event) => setShowAdvanced((event.target as HTMLDetailsElement).open)}>
                <summary>高级设置</summary>
                <div className="creation-form">
                  {!hasBase ? (
                    <div className="creation-ratio-row">
                      <span>比例</span>
                      <div className="creation-chips">
                        {['1:1', '3:2', '2:3'].map((ratio) => (
                          <button
                            key={ratio}
                            type="button"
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
                </div>
              </Disclosure>
            </div>
            <div className="creation-panel-actions">
              {sample.session && canTraceAi && !draftText.trim() && aiItem?.id === importDraft.activeId ? <>
                <Button variant="gold" disabled={joining} data-testid="ai-primary-action" onClick={() => void joinImport()}>采用绣版</Button>
                <Button variant="secondary" data-testid="ai-adjust" onClick={() => switchTab('creation', () => actions.setCreationModule('import'))}>调整绣版</Button>
              </> : primaryAiAction()}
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
                        <small>{item.status === 'cancelled' ? '已停止' : STATUS_LABEL[item.status] ?? item.status}</small>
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
                {importView === 'thread' && canJoin ? sampleView :
                  activeImport.kind === 'image' && importView !== 'original' && !preview ? (
                  <div className="creation-preview creation-trace-pending">
                    {activeImport.source && activeImport.status !== 'processing' ? (
                      <img decoding="async" src={`data:${activeImport.source.mime};base64,${activeImport.source.dataBase64}`} alt={`原图 · ${activeImport.fileName}`} />
                    ) : null}
                    <div className="creation-empty" role="status">
                      {stale ? <strong>画布尺寸已变化，请重新预览</strong>
                        : activeImport.status === 'processing' ? <><span className="studio-spinner" /><strong>正在划分色块…</strong></>
                        : activeImport.status === 'cancelled' ? <><strong>已停止分区</strong><p>当前显示原图，参数已保留。</p></>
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
                    <img src={`data:${activeImport.source.mime};base64,${activeImport.source.dataBase64}`} alt={activeImport.fileName} data-testid="import-original-preview" />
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
                    <Segmented<'original' | 'trace' | 'thread'>
                      value={importView}
                      options={[
                        { value: 'original', label: '原图' },
                        { value: 'thread', label: '绣效' },
                        ...(activeImport.kind === 'image' ? [{ value: 'trace' as const, label: '分区' }] : []),
                      ]}
                      onChange={setImportView}
                      ariaLabel="导入预览"
                    />
                    {importView === 'thread' && fabricToggle}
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
                        : stale ? '预览已过期' : activeImport.source ? `${activeImport.source.widthPx} × ${activeImport.source.heightPx} px` : '暂无可用分区'}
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
                        checked={activeImport.traceOptions.removeBackground}
                        onChange={(value) => updateImport({ removeBackground: value })}
                        label="忽略纯色背景"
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
                  <Button variant="ghost" onClick={() => switchTab('creation', () => actions.setCreationModule('ai'))}>返回 AI 生图</Button>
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

      <Fade>{showModelDialog ? <ModelSetupDialog onClose={() => setShowModelDialog(false)} /> : null}</Fade>
    </div>
  );
}
