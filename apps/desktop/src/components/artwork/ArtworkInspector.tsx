import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { THREAD_PALETTE, type PathObject } from '@aemb/core';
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
  const { aiDraft, aiMessages, aiBusy, artworkSources, activeSourceId, actions } = state;
  const aiSources = useMemo(() => artworkSources.filter((source) => source.kind === 'ai'), [artworkSources]);
  const sourceById = useMemo(() => new Map(artworkSources.map((source) => [source.id, source])), [artworkSources]);
  const modelHint = aiSources[0]?.candidate?.providerLabel
    ? `${aiSources[0].candidate.providerLabel}`
    : '先输入描述，候选会进入素材托盘';
  const submit = (): void => {
    if (!aiDraft.prompt.trim() || aiBusy) return;
    void actions.generateAi(aiDraft.prompt);
  };

  return (
    <div className="studio-ai-panel">
      <div className="studio-ai-head">
        <div>
          <span className="studio-kicker">AI 素材会话</span>
          <h3>对话生成候选 → 修图/描摹 → 采用到图案</h3>
        </div>
        <Badge tone={aiSources[0]?.synthetic ? 'warn' : 'info'}>
          {aiSources[0]?.synthetic ? '离线演示' : aiSources[0]?.candidate?.providerLabel ?? 'AI 对话'}
        </Badge>
      </div>
      <p className="muted small studio-ai-note">
        每一轮对话生成的是素材候选，不是画布对象；点选缩略图后可点顶部“使用此方案”直接加入画布。继续输入会生成新的候选分支。
        <span className="studio-inline-hint">{modelHint}</span>
      </p>

      <div className="studio-chat-log" role="log" aria-label="AI 对话记录">
        {aiMessages.length === 0 ? (
          <div className="studio-chat-empty">
            <Icon name="sparkles" size={24} />
            <strong>描述你想绣的图案</strong>
            <p>例如：“一朵玫瑰与心形徽章，扁平矢量刺绣风格，最多 5 色，适合 100 mm 方巾”。生成后候选会带缩略图出现在对话与素材托盘。</p>
          </div>
        ) : (
          aiMessages.map((message) => (
            <article key={message.id} className={`studio-chat-msg studio-chat-msg--${message.role}`}>
              <span className="studio-chat-role">{message.role === 'user' ? '你' : message.role === 'error' ? '错误' : 'AI'}</span>
              <div className="studio-chat-bubble">
                <p>{message.text}</p>
                {message.sourceIds && message.sourceIds.length > 0 ? (
                  <div className="studio-candidate-grid">
                    {message.sourceIds.map((sourceId) => {
                      const source = sourceById.get(sourceId);
                      if (!source) return null;
                      const thumb = previewUrlOfSource(source);
                      return (
                        <button
                          key={sourceId}
                          type="button"
                          className={sourceId === activeSourceId ? 'studio-candidate-card is-active' : 'studio-candidate-card'}
                          onClick={() => actions.selectArtworkSource(sourceId)}
                        >
                          <span className="studio-candidate-thumb">
                            {thumb ? <img src={thumb} alt={source.name} /> : <Icon name="sparkles" size={18} />}
                          </span>
                          <span className="studio-candidate-meta">
                            <strong>{source.name.replace(/^AI 方案\s*/, '方案 ').slice(0, 24)}</strong>
                            <small>{source.candidate ? `${source.candidate.objects.length} 对象 · ${source.candidate.palette.length} 色` : '候选计算中'}</small>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </article>
          ))
        )}
        {aiBusy ? (
          <div className="studio-chat-thinking" role="status">
            <span className="studio-spinner" /> 正在生成候选，可取消
          </div>
        ) : null}
      </div>

      <div className="studio-ai-composer">
        <label className="field">
          <span className="field-label">描述 / 修改要求</span>
          <textarea
            className="input textarea"
            rows={3}
            value={aiDraft.prompt}
            placeholder="描述图案、风格或要修改的方向；同一会话会生成新的候选分支。"
            onChange={(event) => actions.updateAiDraft({ prompt: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                submit();
              }
            }}
          />
        </label>
        <div className="studio-ai-options">
          <label className="field">
            <span className="field-label">风格</span>
            <input
              className="input"
              value={aiDraft.style}
              placeholder="flat vector"
              onChange={(event) => actions.updateAiDraft({ style: event.target.value })}
            />
          </label>
          <SelectField
            label="候选数"
            value={String(aiDraft.count)}
            options={['1', '2', '3', '4'].map((value) => ({ value, label: `${value} 个` }))}
            onChange={(value) => actions.updateAiDraft({ count: Number(value) })}
          />
          <SelectField
            label="最多颜色"
            value={String(aiDraft.maxColors)}
            options={['3', '4', '5', '6', '7', '8'].map((value) => ({ value, label: `${value} 色` }))}
            onChange={(value) => actions.updateAiDraft({ maxColors: Number(value) })}
          />
        </div>
        <div className="studio-ai-actions">
          <Button variant="gold" onClick={submit} disabled={aiBusy || !aiDraft.prompt.trim()}>
            <Icon name="sparkles" size={15} /> {aiBusy ? '生成中…' : aiMessages.length > 0 ? '继续生成候选' : '生成候选'}
          </Button>
          {aiBusy ? (
            <Button variant="ghost" onClick={() => void actions.cancelAi()}>
              取消生成
            </Button>
          ) : null}
          <span className="muted small">Ctrl/⌘ + Enter 生成；候选不会自动替换当前图案</span>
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
