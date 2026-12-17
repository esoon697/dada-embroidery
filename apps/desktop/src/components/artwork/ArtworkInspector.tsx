import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { THREAD_PALETTE, type AiGenerationMode, type PathObject } from '@aemb/core';
import { useWorkspace } from '../../state/workspace';
import type { ArtworkSource } from '../../state/artworkTypes';
import {
  DEFAULT_TRACE_OPTIONS,
  candidateKindLabel,
  previewUrlOfSource,
} from '../../state/artworkTypes';
import type { ImageTraceOptions } from '../../shared/contracts';
import { Badge, Button, NumberField, SelectField, SwatchRow, Toggle } from '../Controls';
import { Icon } from '../Icons';
import { formatNumber } from '../../lib/format';

function clamp01(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function SourcePalette({ source }: { source: ArtworkSource }): JSX.Element | null {
  const palette = source.candidate?.palette ?? [];
  if (palette.length === 0) return null;
  return (
    <div className="studio-palette">
      {palette.map((color) => (
        <span key={color} className="studio-palette-swatch" style={{ background: color }} title={color} />
      ))}
      <span className="muted small">{palette.length} 色</span>
    </div>
  );
}

export function AiConversation(): JSX.Element {
  const state = useWorkspace();
  const {
    aiDraft,
    aiBusy,
    aiProviderStatus,
    aiSelectedProviderId,
    aiActiveCandidateId,
    aiReferenceAssetIds,
    aiJobs,
    project,
    activeSource,
    actions,
  } = state;
  const workspace = project.aiWorkspace;
  const activeSession = workspace
    ? workspace.sessions.find((session) => session.id === workspace.activeSessionId) ??
      workspace.sessions.find((session) => session.status === 'active') ??
      workspace.sessions[workspace.sessions.length - 1]
    : undefined;
  const candidates = useMemo(
    () => (workspace && activeSession ? workspace.candidates.filter((candidate) => candidate.sessionId === activeSession.id) : []),
    [workspace, activeSession],
  );
  const selectedCandidate =
    candidates.find((candidate) => candidate.id === aiActiveCandidateId) ??
    candidates.find((candidate) => candidate.id === activeSession?.activeCandidateId) ??
    candidates[candidates.length - 1];
  const selectedProvider =
    aiProviderStatus?.providers.find((provider) => provider.id === (aiSelectedProviderId ?? aiProviderStatus.defaultProviderId)) ??
    aiProviderStatus?.providers.find((provider) => provider.id === aiDraft.providerId);
  const projectJobs = aiJobs.filter((job) => job.projectId === project.manifest.id);
  const referenceAssets = Object.values(project.design.assets).filter((asset) => /^image\//i.test(asset.mime));
  const [configEndpoint, setConfigEndpoint] = useState('');
  const [configModel, setConfigModel] = useState('');
  const [configKey, setConfigKey] = useState('');
  const [showConfig, setShowConfig] = useState(false);
  const statusLabel: Record<string, string> = {
    queued: '排队中',
    generating: '生成中',
    completed: '已完成',
    failed: '失败',
    cancelled: '已取消',
    adopted: '已采用',
  };
  const submit = (): void => {
    if (!aiDraft.prompt.trim() || aiBusy) return;
    void actions.generateAi(aiDraft.prompt);
  };
  const previewUrl = (candidateId: string): string | null => {
    const candidate = candidates.find((item) => item.id === candidateId);
    const asset = candidate?.outputAssetIds[0] ? project.design.assets[candidate.outputAssetIds[0]] : undefined;
    return asset?.dataBase64 ? `data:${asset.mime};base64,${asset.dataBase64}` : null;
  };
  const depthOf = (candidateId: string): number => {
    let depth = 0;
    let current = candidates.find((candidate) => candidate.id === candidateId);
    const seen = new Set<string>();
    while (current?.parentCandidateId && !seen.has(current.id)) {
      seen.add(current.id);
      depth += 1;
      current = candidates.find((candidate) => candidate.id === current?.parentCandidateId);
    }
    return depth;
  };
  const canAdopt = selectedCandidate && (selectedCandidate.status === 'completed' || selectedCandidate.status === 'adopted');

  return (
    <div className="studio-ai-panel">
      <div className="studio-ai-head">
        <div>
          <span className="studio-kicker">AI 创作会话</span>
          <h3>生成候选 → 查看版本树 → 采用为 Artwork Source</h3>
        </div>
        <Badge tone={selectedProvider?.synthetic ? 'warn' : selectedProvider?.configured ? 'info' : 'warn'}>
          {selectedProvider?.synthetic
            ? 'Mock 演示（非真实模型）'
            : selectedProvider?.configured
              ? selectedProvider.modelId ?? selectedProvider.name
              : 'Provider 未配置'}
        </Badge>
      </div>
      <p className="muted small studio-ai-note">
        每轮生成都会保存为带稳定 ID 的 Candidate，并记录 Provider、模型、提示词、参考图与参数；候选不会自动成为 Artwork Source，采用后才会进入素材与编辑器。
        <span className="studio-inline-hint">
          {activeSession ? `会话「${activeSession.title}」· ${candidates.length} 个候选` : '新建会话后开始生成'}
        </span>
      </p>

      <div className="studio-ai-grid">
        <div className="studio-form-grid">
          <SelectField
            label="Provider"
            value={aiSelectedProviderId ?? aiProviderStatus?.defaultProviderId ?? ''}
            options={(aiProviderStatus?.providers ?? []).map((provider) => ({
              value: provider.id,
              label: `${provider.name}${provider.synthetic ? '（Mock）' : provider.configured ? '' : '（未配置）'}`,
            }))}
            onChange={(value) => actions.setAiProvider(value)}
          />
          <SelectField
            label="生成模式"
            value={aiDraft.mode ?? ''}
            options={[
              { value: '', label: '自动（按参考图与 Provider 能力）' },
              { value: 'text-to-image', label: '文生图 text-to-image' },
              { value: 'image-to-image', label: '图生图 image-to-image' },
              { value: 'image-edit', label: '图像编辑 image-edit' },
              { value: 'text-to-svg', label: '文生 SVG text-to-svg' },
              { value: 'image-to-svg', label: '图生 SVG image-to-svg' },
            ]}
            onChange={(value) => actions.updateAiDraft({ mode: (value || undefined) as AiGenerationMode | undefined })}
          />
        </div>
        {selectedProvider && !selectedProvider.synthetic ? (
          <div className="studio-note-card">
            <Icon name="info" size={15} />
            <div>
              <p>
                {selectedProvider.configured
                  ? `真实 Provider 已配置：${selectedProvider.endpoint ?? ''} · ${selectedProvider.modelId ?? ''}`
                  : '真实 Provider 尚未配置 endpoint/model/API Key。'}
              </p>
              <div className="button-row">
                <Button size="sm" variant="ghost" onClick={() => setShowConfig((value) => !value)}>
                  {showConfig ? '收起 Provider 配置' : '配置 Provider'}
                </Button>
              </div>
              {showConfig ? (
                <div className="studio-form-grid">
                  <label className="studio-field">
                    <span>Endpoint</span>
                    <input value={configEndpoint} placeholder="https://api.openai.com/v1" onChange={(event) => setConfigEndpoint(event.target.value)} />
                  </label>
                  <label className="studio-field">
                    <span>Model</span>
                    <input value={configModel} placeholder="gpt-image-1 / gpt-4o-mini" onChange={(event) => setConfigModel(event.target.value)} />
                  </label>
                  <label className="studio-field">
                    <span>API Key（只写入系统安全存储）</span>
                    <input type="password" value={configKey} placeholder="留空表示沿用已保存 Key" onChange={(event) => setConfigKey(event.target.value)} />
                  </label>
                  <div className="button-row">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        void actions.saveAiProviderConfig({
                          providerId: selectedProvider.id,
                          endpoint: configEndpoint.trim(),
                          model: configModel.trim(),
                          ...(configKey.trim() ? { apiKey: configKey.trim() } : {}),
                        });
                        setConfigKey('');
                      }}
                    >
                      保存配置
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="studio-inspector-section">
          <h4>参考图（可选）</h4>
          <div className="button-row">
            <Button size="sm" variant="secondary" onClick={() => void actions.addAiReferenceImage()}>
              上传参考图
            </Button>
            <span className="muted small">已选 {aiReferenceAssetIds.length} 张；不选则由 Provider 决定文生图/文生 SVG。</span>
          </div>
          {referenceAssets.length > 0 ? (
            <div className="studio-ai-reference-list">
              {referenceAssets.map((asset) => (
                <label key={asset.id} className="studio-ai-reference">
                  <input
                    type="checkbox"
                    checked={aiReferenceAssetIds.includes(asset.id)}
                    onChange={() => actions.toggleAiReferenceAsset(asset.id)}
                  />
                  {asset.dataBase64 && /^image\/(png|jpe?g|webp|svg\+xml|bmp)$/i.test(asset.mime) ? (
                    <img src={`data:${asset.mime};base64,${asset.dataBase64}`} alt={asset.fileName ?? asset.id} />
                  ) : null}
                  <span>{asset.fileName ?? asset.id.slice(-8)}</span>
                </label>
              ))}
            </div>
          ) : (
            <p className="muted small">项目中暂无参考图；可上传，或先生成/导入素材。</p>
          )}
        </div>
      </div>

      <div className="studio-chat-log" role="log" aria-label="AI 候选记录">
        {candidates.length === 0 ? (
          <div className="studio-chat-empty">
            <Icon name="sparkles" size={24} />
            <strong>描述你想绣的图案</strong>
            <p>例如：“一朵玫瑰与心形徽章，扁平矢量刺绣风格，最多 5 色，适合 100 mm 方巾”。生成后候选会带缩略图出现在这里；采用后进入素材托盘。</p>
          </div>
        ) : (
          <div className="studio-candidate-grid">
            {candidates.map((candidate) => {
              const url = previewUrl(candidate.id);
              const active = selectedCandidate?.id === candidate.id;
              return (
                <article
                  key={candidate.id}
                  className={`studio-candidate-card${active ? ' is-active' : ''}`}
                  onClick={() => actions.selectAiCandidate(candidate.id)}
                  title={candidate.prompt}
                >
                  {url ? <img src={url} alt={`候选 ${candidate.id.slice(-6)}`} /> : <div className="studio-candidate-placeholder">{statusLabel[candidate.status] ?? candidate.status}</div>}
                  <div className="studio-candidate-meta">
                    <strong>{candidate.title ?? `候选 ${candidate.id.slice(-6)}`}</strong>
                    <span>{statusLabel[candidate.status] ?? candidate.status} · {candidate.requestSnapshot.mode}</span>
                    {candidate.parentCandidateId ? <span>父候选 {candidate.parentCandidateId.slice(-6)}</span> : null}
                    <span>{candidate.provenance?.synthetic ? 'Mock 演示' : `${candidate.providerId} · ${candidate.modelId}`}</span>
                  </div>
                  <div className="button-row" onClick={(event) => event.stopPropagation()}>
                    {candidate.status === 'failed' || candidate.status === 'cancelled' ? (
                      <Button size="sm" variant="ghost" onClick={() => void actions.retryAiCandidate(candidate.id)}>
                        重试
                      </Button>
                    ) : null}
                    {candidate.status === 'completed' ? (
                      <Button size="sm" variant="gold" data-testid="ai-candidate-adopt" onClick={() => actions.adoptAiCandidate(candidate.id)}>
                        采用为素材
                      </Button>
                    ) : null}
                    {candidate.status === 'adopted' ? <Badge tone="ok">已采用</Badge> : null}
                    <Button size="sm" variant="ghost" onClick={() => actions.deleteAiCandidate(candidate.id)}>
                      删除
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {candidates.length > 0 ? (
        <details className="studio-inspector-section" open>
          <summary>版本树（父子分支）</summary>
          <div className="studio-ai-tree">
            {candidates.map((candidate) => (
              <button
                key={candidate.id}
                type="button"
                className={`studio-ai-tree-row${selectedCandidate?.id === candidate.id ? ' is-active' : ''}`}
                style={{ paddingLeft: `${12 + depthOf(candidate.id) * 16}px` }}
                onClick={() => actions.selectAiCandidate(candidate.id)}
              >
                <span>{candidate.id.slice(-6)}</span>
                <span>{statusLabel[candidate.status] ?? candidate.status}</span>
                <span>{candidate.prompt.slice(0, 28)}</span>
              </button>
            ))}
          </div>
        </details>
      ) : null}

      {selectedCandidate ? (
        <section className="studio-inspector-section">
          <h4>候选详情</h4>
          <div className="studio-kv"><span>ID</span><code>{selectedCandidate.id}</code></div>
          <div className="studio-kv"><span>状态</span><strong>{statusLabel[selectedCandidate.status] ?? selectedCandidate.status}</strong></div>
          <div className="studio-kv"><span>模式</span><strong>{selectedCandidate.requestSnapshot.mode}</strong></div>
          <div className="studio-kv"><span>Provider / 模型</span><strong>{selectedCandidate.providerId} · {selectedCandidate.modelId}</strong></div>
          <div className="studio-kv"><span>来源</span><strong>{selectedCandidate.provenance?.synthetic ? 'Mock 演示（非真实模型）' : '真实 Provider'}</strong></div>
          <div className="studio-kv"><span>父候选</span><strong>{selectedCandidate.parentCandidateId ?? '无（根节点）'}</strong></div>
          <div className="studio-kv"><span>提示词</span><strong>{selectedCandidate.prompt}</strong></div>
          {selectedCandidate.negativePrompt ? <div className="studio-kv"><span>负向提示词</span><strong>{selectedCandidate.negativePrompt}</strong></div> : null}
          {selectedCandidate.error ? (
            <div className="studio-error-card" role="alert">
              <Icon name="alert" size={15} />
              <div><strong>{selectedCandidate.error.code}</strong><p>{selectedCandidate.error.message}</p></div>
            </div>
          ) : null}
          <details>
            <summary>请求快照（Provider / 模型 / 参考素材 / 参数）</summary>
            <pre className="studio-ai-snapshot">{JSON.stringify(selectedCandidate.requestSnapshot, null, 2)}</pre>
          </details>
          <div className="button-row">
            {canAdopt && selectedCandidate.status === 'completed' ? (
              <Button variant="gold" data-testid="ai-candidate-adopt" onClick={() => actions.adoptAiCandidate(selectedCandidate.id)}>
                采用为 Artwork Source
              </Button>
            ) : null}
            {selectedCandidate.status === 'failed' || selectedCandidate.status === 'cancelled' ? (
              <Button variant="secondary" onClick={() => void actions.retryAiCandidate(selectedCandidate.id)}>
                重试候选
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}

      {projectJobs.length > 0 ? (
        <section className="studio-inspector-section">
          <h4>AI 任务</h4>
          {projectJobs.slice(-6).map((job) => (
            <div key={job.id} className="studio-kv">
              <span>{job.status === 'running' ? '运行中' : job.status === 'queued' ? '排队' : job.status === 'completed' ? '完成' : job.status === 'cancelled' ? '已取消' : '失败'}</span>
              <strong>{job.candidateId.slice(-6)} · {job.providerId}{job.progress !== undefined ? ` · ${Math.round(job.progress * 100)}%` : ''}</strong>
            </div>
          ))}
        </section>
      ) : null}

      {activeSource?.kind === 'ai' && activeSource.image && !activeSource.candidate ? (
        <div className="studio-note-card">
          <Icon name="info" size={15} />
          <div>
            <p>该 AI 位图已作为 Artwork Source 保存，原始图片保留。继续栅格描摹后才会生成可编辑路径。</p>
            <div className="button-row">
              <Button size="sm" variant="secondary" onClick={() => void actions.retraceArtworkSource(activeSource.id, activeSource.traceOptions ?? DEFAULT_TRACE_OPTIONS)}>
                描摹为可编辑路径
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="studio-ai-composer">
        <label className="studio-field">
          <span>描述 / 修改要求</span>
          <textarea
            value={aiDraft.prompt}
            placeholder="例如：一朵玫瑰与心形徽章，扁平矢量刺绣风格，最多 4 色"
            onChange={(event) => actions.setAiPrompt(event.target.value)}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault();
                submit();
              }
            }}
          />
        </label>
        <div className="studio-form-grid">
          <label className="studio-field">
            <span>负向提示词（Provider 支持时）</span>
            <input value={aiDraft.negativePrompt} placeholder="例如：渐变、照片、文字" onChange={(event) => actions.updateAiDraft({ negativePrompt: event.target.value })} />
          </label>
          <label className="studio-field">
            <span>风格</span>
            <input value={aiDraft.style} placeholder="例如：minimal / vintage / childlike" onChange={(event) => actions.updateAiDraft({ style: event.target.value })} />
          </label>
          <NumberField label="候选数量" value={aiDraft.count} min={1} max={4} step={1} onChange={(value) => actions.updateAiDraft({ count: Math.round(value) })} />
          <NumberField label="最多颜色数" value={aiDraft.maxColors} min={3} max={8} step={1} onChange={(value) => actions.updateAiDraft({ maxColors: Math.round(value) })} />
        </div>
        <div className="studio-ai-actions">
          <Button variant="gold" onClick={submit} disabled={aiBusy || !aiDraft.prompt.trim()}>
            <Icon name="sparkles" size={15} /> {aiBusy ? '生成中…' : candidates.length > 0 ? '继续生成候选' : '生成候选'}
          </Button>
          {aiBusy ? (
            <Button variant="ghost" onClick={() => void actions.cancelAi()}>
              取消生成
            </Button>
          ) : null}
          <span className="muted small">Ctrl/⌘ + Enter 生成；当前选中的候选会作为下一轮父候选（形成分支）</span>
        </div>
      </div>
    </div>
  );
}

function CropEditor({
  source,
  options,
  onChange,
}: {
  source: ArtworkSource;
  options: ImageTraceOptions;
  onChange: (crop: ImageTraceOptions['crop']) => void;
}): JSX.Element | null {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<{ mode: 'move' | 'resize'; startX: number; startY: number; crop: ImageTraceOptions['crop'] } | null>(null);
  const url = source.image ? `data:${source.image.mime};base64,${source.image.dataBase64}` : null;
  if (!url) return null;
  const crop = options.crop;

  const start = (event: ReactPointerEvent<HTMLElement>, mode: 'move' | 'resize'): void => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = { mode, startX: event.clientX, startY: event.clientY, crop: { ...crop } };
  };
  const move = (event: ReactPointerEvent<HTMLElement>): void => {
    const drag = dragRef.current;
    const rect = imgRef.current?.getBoundingClientRect();
    if (!drag || !rect || rect.width <= 0 || rect.height <= 0) return;
    const dx = (event.clientX - drag.startX) / rect.width;
    const dy = (event.clientY - drag.startY) / rect.height;
    if (drag.mode === 'move') {
      onChange({
        ...drag.crop,
        x: clamp01(drag.crop.x + dx, 0, 1 - drag.crop.width),
        y: clamp01(drag.crop.y + dy, 0, 1 - drag.crop.height),
      });
    } else {
      onChange({
        ...drag.crop,
        width: clamp01(drag.crop.width + dx, 0.02, 1 - drag.crop.x),
        height: clamp01(drag.crop.height + dy, 0.02, 1 - drag.crop.y),
      });
    }
  };
  const end = (event: ReactPointerEvent<HTMLElement>): void => {
    dragRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  return (
    <div className="studio-crop-editor">
      <div className="studio-crop-stage">
        <img ref={imgRef} src={url} alt="待裁切原图" draggable={false} />
        <div className="studio-crop-dim" style={{ left: 0, top: 0, width: '100%', height: `${crop.y * 100}%` }} />
        <div className="studio-crop-dim" style={{ left: 0, top: `${(crop.y + crop.height) * 100}%`, width: '100%', bottom: 0 }} />
        <div className="studio-crop-dim" style={{ left: 0, top: `${crop.y * 100}%`, width: `${crop.x * 100}%`, height: `${crop.height * 100}%` }} />
        <div className="studio-crop-dim" style={{ left: `${(crop.x + crop.width) * 100}%`, top: `${crop.y * 100}%`, right: 0, height: `${crop.height * 100}%` }} />
        <div
          className="studio-crop-box"
          style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.width * 100}%`, height: `${crop.height * 100}%` }}
          onPointerDown={(event) => start(event, 'move')}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          title="拖动裁切框移动裁切区域"
        >
          <span className="studio-crop-grid-h" />
          <span className="studio-crop-grid-v" />
          <button
            type="button"
            className="studio-crop-resize"
            aria-label="拖动改变裁切宽高"
            onPointerDown={(event) => start(event, 'resize')}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
          />
        </div>
      </div>
      <p className="muted small">拖动橙色裁切框移动；拖右下角改变宽高。数值可精确调整。</p>
    </div>
  );
}

export function SourceInspector({
  source,
  onBackToPattern,
}: {
  source: ArtworkSource;
  onBackToPattern: () => void;
}): JSX.Element {
  const state = useWorkspace();
  const actions = state.actions;
  const [options, setOptions] = useState<ImageTraceOptions>(() => source.traceOptions ?? DEFAULT_TRACE_OPTIONS);
  const requestedKeyRef = useRef(JSON.stringify(source.traceOptions ?? DEFAULT_TRACE_OPTIONS));
  const sourceIdRef = useRef(source.id);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (sourceIdRef.current === source.id) return;
    sourceIdRef.current = source.id;
    const initial = source.traceOptions ?? DEFAULT_TRACE_OPTIONS;
    setOptions(initial);
    requestedKeyRef.current = JSON.stringify(initial);
  }, [source.id, source.traceOptions]);

  useEffect(() => {
    if (source.kind !== 'image') return undefined;
    const key = JSON.stringify(options);
    if (key === requestedKeyRef.current) return undefined;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      requestedKeyRef.current = key;
      void actions.retraceArtworkSource(source.id, options);
    }, 280);
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [actions, options, source.id, source.kind]);

  if (source.kind === 'ai') {
    return <AiConversation />;
  }

  const updateOption = <K extends keyof ImageTraceOptions>(key: K, value: ImageTraceOptions[K]): void => {
    setOptions((prev) => ({ ...prev, [key]: value }));
  };
  const updateCrop = (crop: ImageTraceOptions['crop']): void => {
    setOptions((prev) => ({ ...prev, crop }));
  };
  const candidate = source.candidate;
  const machineDocument = source.machineDocumentId
    ? state.project.machineDocuments?.[source.machineDocumentId]
    : undefined;
  const firstMachineConversion = candidate?.objects.find((object) => object.machineConversion)?.machineConversion;

  return (
    <div className="studio-inspector">
      <header className="studio-inspector-head">
        <div>
          <span className="studio-kicker">{source.role === 'reference' ? '参考素材（不制版）' : '素材检查器'}</span>
          <h3>{source.name}</h3>
          <p className="muted small">
            {source.fileName ? `${source.fileName} · ` : ''}
            {source.adopted ? `已加入画布 · 修订 r${source.adopted.revision}` : '未加入画布'}
            {source.status === 'processing' ? ' · 候选计算中' : ''}
          </p>
        </div>
        {source.role === 'reference' ? (
          <Button size="sm" variant="ghost" onClick={onBackToPattern}>返回当前图案</Button>
        ) : null}
      </header>

      {source.error ? (
        <div className="studio-error-card" role="alert">
          <Icon name="alert" size={15} />
          <div>
            <strong>处理失败，素材与当前画布保持原样。</strong>
            <p>{source.error}</p>
          </div>
        </div>
      ) : null}

      {source.role === 'reference' ? (
        <div className="studio-note-card">
          <Icon name="info" size={15} />
          <p>参考图只用于画布对照，不会进入矢量候选、图案对象、制版或导出。可在“图案对象”列表调整其透明度与显示。</p>
        </div>
      ) : null}

      {source.kind === 'image' ? (
        <>
          <section className="studio-inspector-section">
            <h4>图片微调 · 裁切</h4>
            <CropEditor source={source} options={options} onChange={updateCrop} />
            <div className="studio-crop-fields">
              <NumberField label="裁切 X" value={options.crop.x} min={0} max={0.98} step={0.01} onChange={(value) => updateCrop({ ...options.crop, x: clamp01(value, 0, 1 - options.crop.width) })} />
              <NumberField label="裁切 Y" value={options.crop.y} min={0} max={0.98} step={0.01} onChange={(value) => updateCrop({ ...options.crop, y: clamp01(value, 0, 1 - options.crop.height) })} />
              <NumberField label="裁切宽" value={options.crop.width} min={0.02} max={1} step={0.01} onChange={(value) => updateCrop({ ...options.crop, width: clamp01(value, 0.02, 1 - options.crop.x) })} />
              <NumberField label="裁切高" value={options.crop.height} min={0.02} max={1} step={0.01} onChange={(value) => updateCrop({ ...options.crop, height: clamp01(value, 0.02, 1 - options.crop.y) })} />
            </div>
          </section>

          <section className="studio-inspector-section">
            <h4>矢量化参数</h4>
            <div className="studio-form-grid">
              <NumberField label="最多颜色数" value={options.maxColors} min={2} max={16} step={1} onChange={(value) => updateOption('maxColors', Math.round(value))} />
              <NumberField label="画布留白" value={options.marginMm} min={0} max={30} step={1} unit="mm" onChange={(value) => updateOption('marginMm', value)} />
              <NumberField label="图案缩放" value={options.scalePercent} min={10} max={100} step={5} unit="%" onChange={(value) => updateOption('scalePercent', value)} />
              <NumberField label="背景容差" value={options.backgroundTolerance} min={0} max={120} step={2} unit="RGB" onChange={(value) => updateOption('backgroundTolerance', value)} disabled={!options.removeBackground} />
            </div>
            <Toggle
              checked={options.removeBackground}
              onChange={(value) => updateOption('removeBackground', value)}
              label="移除边框连通的近似背景色"
            />
            <div className="button-row">
              <Button size="sm" variant="secondary" onClick={() => void actions.retraceArtworkSource(source.id, options)} title="按当前参数重新计算候选；可恢复中断的描摹任务">
                <Icon name="refresh" size={13} /> 重新描摹
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setOptions(DEFAULT_TRACE_OPTIONS)}>
                <Icon name="refresh" size={13} /> 重置参数并重算
              </Button>
              {source.status === 'processing' ? <span className="studio-busy-text"><span className="studio-spinner" /> 正在重新描摹…</span> : null}
            </div>
            <p className="muted small">修改后防抖重算；旧预览保持可见，但采用按钮会锁定到最新候选完成。</p>
          </section>
        </>
      ) : null}

      {source.kind === 'svg' ? (
        <section className="studio-inspector-section">
          <h4>SVG 规范化结果</h4>
          <p className="muted small">
            导入后生成矢量候选；点“使用此方案”后会直接进入画布，可用节点/形状工具编辑。
          </p>
          <div className="studio-kv"><span>源文件</span><strong>{source.fileName ?? source.name}</strong></div>
          <div className="studio-kv"><span>候选对象</span><strong>{candidate?.objects.length ?? 0} 个 · {candidate?.palette.length ?? 0} 色</strong></div>
        </section>
      ) : null}

      {source.kind === 'sample' ? (
        <section className="studio-inspector-section">
          <h4>示例矢量候选</h4>
          <p className="muted small">示例是普通素材候选，可预览后采用；它不会自动改写当前图案。</p>
        </section>
      ) : null}

      {source.kind === 'embroidery' ? (
        <section className="studio-inspector-section">
          <h4>机器原始文件与转换</h4>
          {machineDocument ? (
            <>
              <p className="muted small">
                导入时只保存原始文件与解析针迹，不自动生成可编辑对象。原始针迹预览与“转换为可编辑对象”是两个独立操作；转换后原始文档与文件保持不变。
              </p>
              <div className="studio-kv"><span>源文件</span><strong>{machineDocument.sourceFileName}</strong></div>
              <div className="studio-kv"><span>格式 / 字节</span><strong>{machineDocument.format.toUpperCase()} · {formatNumber(machineDocument.sourceByteLength)} B</strong></div>
              <div className="studio-kv"><span>原始针迹记录</span><strong>{formatNumber(machineDocument.statistics.totalStitches)} 条</strong></div>
              <div className="studio-kv"><span>普通针 / 跳针 / 剪线</span><strong>{formatNumber(machineDocument.statistics.normalStitches)} / {formatNumber(machineDocument.statistics.jumpCount)} / {formatNumber(machineDocument.statistics.trimCount)}</strong></div>
              <div className="studio-kv"><span>换色 / 停机 / 颜色段</span><strong>{formatNumber(machineDocument.statistics.colorChangeCount)} / {formatNumber(machineDocument.statistics.stopCount)} / {formatNumber(machineDocument.statistics.colorBlockCount)}</strong></div>
              <div className="studio-kv"><span>原始内容哈希</span><code>{machineDocument.sourceContentHash.slice(0, 12)}</code></div>
              <div className="button-row">
                <Button size="sm" variant="secondary" onClick={() => actions.convertMachineSource(source.id)} data-testid="machine-convert-button">
                  <Icon name="refresh" size={13} /> {candidate ? '重新转换为可编辑对象' : '转换为可编辑对象'}
                </Button>
              </div>
              {firstMachineConversion ? (
                <div className="studio-note-card">
                  <Icon name="info" size={15} />
                  <p>
                    转换方式：{firstMachineConversion.method} · {firstMachineConversion.toolVersion}；已记录 {firstMachineConversion.lossInfo.length} 条损失信息，点击画布顶部“加入画布 / 更新采用”后写入项目与转换记录。
                  </p>
                </div>
              ) : null}
            </>
          ) : (
            <>
              <p className="muted small">
                这是旧项目或旧素材记录：只有已转换的矢量候选，没有可恢复的原始机器文件与解析针迹。本阶段不会为旧项目伪造原始数据。
              </p>
              <div className="studio-kv"><span>源文件</span><strong>{source.fileName ?? source.name}</strong></div>
              <div className="studio-kv"><span>导入对象</span><strong>{candidate?.objects.length ?? 0} 个 · {candidate?.palette.length ?? 0} 色</strong></div>
            </>
          )}
        </section>
      ) : null}

      {candidate ? (
        <section className="studio-inspector-section">
          <h4>候选摘要</h4>
          <div className="studio-kv"><span>对象 / 色板</span><strong>{formatNumber(candidate.objects.length)} 个 · {formatNumber(candidate.palette.length)} 色</strong></div>
          <div className="studio-kv"><span>候选类型</span><strong>{candidateKindLabel(candidate.kind)}</strong></div>
          <div className="studio-kv"><span>摘要</span><code>{candidate.digest.slice(0, 12)}</code></div>
          <SourcePalette source={source} />
          {source.adopted ? (
            <div className={source.adopted.candidateDigest === candidate.digest ? 'studio-note-card is-ok' : 'studio-note-card is-warn'}>
              <Icon name={source.adopted.candidateDigest === candidate.digest ? 'check' : 'alert'} size={15} />
              <p>
                {source.adopted.candidateDigest === candidate.digest
                  ? `当前候选已加入画布（r${source.adopted.revision}）。`
                  : `当前候选与已加入画布的修订 r${source.adopted.revision} 不同，可点顶部“更新采用”写回。`}
              </p>
            </div>
          ) : null}
          {candidate.warnings.length > 0 ? (
            <ul className="studio-warning-list">
              {candidate.warnings.slice(0, 6).map((warning) => <li key={warning}>{warning}</li>)}
            </ul>
          ) : null}
        </section>
      ) : source.role !== 'reference' ? (
        <div className="studio-note-card">
          <Icon name="info" size={15} />
          <p>
            {source.kind === 'embroidery' && source.machineDocumentId
              ? '原始针迹已保存，尚未转换为可编辑对象。'
              : `还没有可采用的矢量候选。${source.kind === 'image' ? '正在自动描摹或等待参数调整。' : ''}`}
          </p>
        </div>
      ) : null}
    </div>
  );
}

export function PatternInspector(): JSX.Element {
  const state = useWorkspace();
  const { project, selectedId, actions } = state;
  const selected = project.design.objects.find((object) => object.id === selectedId) ?? null;
  const [nameDraft, setNameDraft] = useState(selected?.name ?? '');
  useEffect(() => {
    setNameDraft(selected?.name ?? '');
  }, [selected?.id, selected?.name]);

  const pathObject = selected?.type === 'path' ? (selected as PathObject) : null;
  const selectedEmb = selected
    ? project.embroidery.objects.find((item) => item.designObjectId === selected.id) ?? null
    : null;
  const swatches = useMemo(() => THREAD_PALETTE.map((thread) => ({ id: thread.id, hex: thread.hex, name: thread.name })), []);

  return (
    <div className="studio-inspector">
      <header className="studio-inspector-head">
        <div>
          <span className="studio-kicker">当前图案</span>
          <h3>修订 r{project.design.revision} · {formatNumber(project.design.objects.length)} 对象</h3>
          <p className="muted small">形状、颜色、针法与绣线都在同一画布编辑；选中对象会出现快捷工具栏，改色会同步到绣线。</p>
        </div>
      </header>

      {!selected ? (
        <>
          <div className="studio-note-card">
            <Icon name="info" size={15} />
            <p>在画布或左侧“对象”列表里选择一个对象即可出现快捷工具栏并编辑属性；未选中时可直接绘制图形。</p>
          </div>
          <section className="studio-inspector-section">
            <h4>当前图案状态</h4>
            <div className="studio-kv"><span>图案对象</span><strong>{formatNumber(project.design.objects.length)} 个</strong></div>
            <div className="studio-kv"><span>刺绣对象</span><strong>{formatNumber(project.embroidery.objects.length)} 个</strong></div>
            <div className="studio-kv"><span>针迹计划</span><strong>{state.planStatus.fresh ? '已同步' : state.planStatus.plan ? '待更新' : '尚未制版'}</strong></div>
            <div className="button-row">
              <Button size="sm" variant="secondary" onClick={() => actions.openOverlay('simplify')} disabled={project.embroidery.objects.length === 0}>
                <Icon name="refresh" size={13} /> 简化设计…
              </Button>
              <Button size="sm" variant="ghost" onClick={() => actions.focusEmbroidery('craft')} disabled={project.embroidery.objects.length === 0}>
                <Icon name="needle" size={13} /> 工艺与生成针迹
              </Button>
            </div>
          </section>
        </>
      ) : (
        <>
          <section className="studio-inspector-section">
            <h4>对象属性</h4>
            <label className="field">
              <span className="field-label">名称</span>
              <input
                className="input"
                value={nameDraft}
                onChange={(event) => setNameDraft(event.target.value)}
                onBlur={() => {
                  const next = nameDraft.trim();
                  if (next && next !== selected.name) actions.renameObject(selected.id, next);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') (event.currentTarget as HTMLInputElement).blur();
                }}
              />
            </label>
            <div className="studio-kv"><span>类型</span><strong>{selected.type === 'path' ? `矢量路径 · ${pathObject?.rings.reduce((sum, ring) => sum + ring.length, 0) ?? 0} 节点` : '参考图（不制版）'}</strong></div>
            {selectedEmb ? <div className="studio-kv"><span>制版</span><strong>{selectedEmb.stitchType} · 绣序 #{selectedEmb.sequence + 1}{selectedEmb.manuallyEdited ? ' · 手工设置' : ''}</strong></div> : null}
            {pathObject ? (
              <div className="studio-field-block">
                <span className="field-label">对象颜色（同时驱动形状与绣线）</span>
                <SwatchRow colors={swatches} value={pathObject.fillColor} onChange={(hex) => actions.setFillColor(pathObject.id, hex)} />
                <code>{pathObject.fillColor}</code>
              </div>
            ) : null}
            <div className="button-row studio-chip-actions">
              <Button size="sm" variant="ghost" onClick={() => actions.toggleVisible(selected.id)}>
                <Icon name={selected.visible ? 'eye' : 'eyeOff'} size={14} /> {selected.visible ? '显示中' : '已隐藏'}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => actions.toggleLocked(selected.id)}>
                <Icon name={selected.locked ? 'lock' : 'unlock'} size={14} /> {selected.locked ? '已锁定' : '未锁定'}
              </Button>
            </div>
            {selected.type === 'image' ? (
              <div className="studio-range-row">
                <span className="field-label">参考图透明度</span>
                <input type="range" min={5} max={95} step={5} value={Math.round(selected.opacity * 100)} onChange={(event) => actions.setObjectOpacity(selected.id, Number(event.target.value) / 100)} />
                <span className="muted small">{Math.round(selected.opacity * 100)}%</span>
              </div>
            ) : null}
          </section>

          {pathObject ? (
            <>
              <section className="studio-inspector-section">
                <h4>变换</h4>
                <div className="button-row studio-wrap-row">
                  <Button size="sm" variant="secondary" onClick={() => actions.rotateObject(pathObject.id, -90)}><Icon name="rotateCcw" size={14} /> -90°</Button>
                  <Button size="sm" variant="secondary" onClick={() => actions.rotateObject(pathObject.id, 90)}><Icon name="rotateCw" size={14} /> +90°</Button>
                  <Button size="sm" variant="ghost" onClick={() => actions.flipObject(pathObject.id, 'horizontal')}><Icon name="flipH" size={14} /> 水平翻转</Button>
                  <Button size="sm" variant="ghost" onClick={() => actions.flipObject(pathObject.id, 'vertical')}><Icon name="flipV" size={14} /> 垂直翻转</Button>
                  <Button size="sm" variant="ghost" onClick={() => actions.centerObject(pathObject.id, 'both')}>居中</Button>
                  <Button size="sm" variant="ghost" onClick={() => actions.fitObjectToCanvas(pathObject.id)}>适合画布</Button>
                </div>
              </section>
              <section className="studio-inspector-section">
                <h4>整理</h4>
                <div className="button-row studio-wrap-row">
                  <Button size="sm" variant="secondary" onClick={() => actions.duplicateObject(pathObject.id)}><Icon name="copy" size={14} /> 复制对象</Button>
                  <Button size="sm" variant="ghost" onClick={() => actions.openOverlay('simplify')}><Icon name="refresh" size={14} /> 简化设计…</Button>
                  <Button size="sm" variant="danger" onClick={() => actions.deleteObject(pathObject.id)}><Icon name="trash" size={14} /> 删除</Button>
                </div>
                <p className="muted small">画布工具条的选择 / 节点 / 矩形 / 椭圆 / 钢笔 / 曲线可用于直接编辑；改色或变换后旧针迹会自动变为待更新，在“针迹线”或右侧点击“更新针迹”即可生效。</p>
              </section>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}
