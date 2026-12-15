import { useEffect, useMemo, useState } from 'react';
import type { ProjectVersion } from '@aemb/core';
import { useProjectStats, useWorkspace, type EmbroideryObject } from '../state/workspace';
import { DesignCanvas } from '../components/DesignCanvas';
import { ImageTraceDialog } from '../components/ImageTraceDialog';
import { Badge, Button, EmptyState, Field, Panel, ProgressBar, Stat } from '../components/Controls';
import { Icon } from '../components/Icons';
import { estimateSewSeconds, formatNumber, ringsToPathD } from '../lib/format';

const SAMPLE_PROMPTS = [
  '红色玫瑰，两片绿叶，简洁平绣风格',
  '一只仰望天空的卡通小猫，轮廓清晰，适合儿童围兜',
  '爱心加星星贴布风格，三色以内',
  '北欧风枝叶花环，适合抱枕中心',
];

const AI_STYLES = [
  { value: '', label: '自动 / 无指定风格' },
  { value: 'flat vector', label: '扁平矢量' },
  { value: 'vintage', label: '复古徽章' },
  { value: 'childlike', label: '童趣' },
  { value: 'minimal', label: '极简' },
];

function VersionThumbnail({ version }: { version: ProjectVersion }): JSX.Element {
  const paths = version.design.objects.filter((object) => object.type === 'path');
  return (
    <svg
      className="version-thumb"
      viewBox={`0 0 ${version.design.canvas.widthMm} ${version.design.canvas.heightMm}`}
      aria-hidden="true"
    >
      <rect x={0} y={0} width={version.design.canvas.widthMm} height={version.design.canvas.heightMm} fill="#e9e2d4" />
      {paths.map((object) => (
        <path
          key={object.id}
          d={ringsToPathD(object.rings)}
          fill={object.fillColor}
          fillRule="evenodd"
        />
      ))}
    </svg>
  );
}

export function DesignView(): JSX.Element {
  const state = useWorkspace();
  const {
    project,
    busy,
    progress,
    aiBusy,
    aiCandidates,
    aiSelected,
    selectedId,
    quality,
    warnings,
  } = state;
  const stats = useProjectStats();
  const [zoom, setZoom] = useState(1);
  const [prompt, setPrompt] = useState(SAMPLE_PROMPTS[0] || '');
  const [style, setStyle] = useState('');
  const [candidateCount, setCandidateCount] = useState(3);
  const [maxColors, setMaxColors] = useState(6);
  const [showObjectList, setShowObjectList] = useState(true);
  const [imageDialogOpen, setImageDialogOpen] = useState(false);

  const visibleObjects = useMemo(
    () => project.design.objects.filter((object) => object.visible),
    [project.design.objects],
  );

  const embroideryByObjectId = useMemo(() => {
    const map = new Map<string, EmbroideryObject>();
    for (const item of project.embroidery.objects) map.set(item.designObjectId, item);
    return map;
  }, [project.embroidery.objects]);

  const paletteLabel = useMemo(() => {
    const map = new Map<string, string>();
    for (const thread of project.embroidery.threadPalette) map.set(thread.id, thread.name);
    return map;
  }, [project.embroidery.threadPalette]);

  const selectedCandidate = aiCandidates[aiSelected] ?? null;
  const versions = project.versions ?? [];

  useEffect(() => {
    const handler = (event: Event): void => {
      const direction = (event as CustomEvent<'in' | 'out' | 'reset'>).detail;
      setZoom((value) => {
        if (direction === 'reset') return 1;
        return direction === 'in' ? Math.min(3, value + 0.1) : Math.max(0.25, value - 0.1);
      });
    };
    window.addEventListener('aemb:zoom', handler);
    return () => window.removeEventListener('aemb:zoom', handler);
  }, []);

  return (
    <>
      <div className="view-grid view-grid--design">
        <aside className="view-column view-column--left">
          <Panel title="设计输入" subtitle="每次导入或应用 AI 方案都会覆盖当前画布并生成版本记录">
            <div className="stack">
              <div className="hint-block">
                <Icon name="info" />
                <p>导入 SVG、位图或应用 AI 方案会替换当前画布；需要保留的设计请先保存或回退版本。清空画布需要二次确认。</p>
              </div>
              <div className="button-row">
                <Button
                  variant="gold"
                  onClick={() => void state.actions.generateAi(prompt, { style, count: candidateCount, maxColors })}
                  disabled={aiBusy}
                >
                  <Icon name="sparkles" /> {aiBusy ? '生成中…' : 'AI 生成设计'}
                </Button>
                {aiBusy ? (
                  <Button variant="ghost" onClick={() => void state.actions.cancelAi()}>
                    取消
                  </Button>
                ) : null}
                <Button
                  variant="secondary"
                  onClick={() => state.actions.createProject({ name: '示例项目', widthMm: 120, heightMm: 120 }, true)}
                  disabled={busy !== null}
                >
                  <Icon name="plus" /> 示例图案
                </Button>
              </div>
              <Field label="描述你的图案" hint="AI 只生成设计图与颜色建议，针迹仍由确定性制版引擎生成">
                <textarea
                  className="textarea"
                  rows={3}
                  value={prompt}
                  onChange={(event) => {
                    setPrompt(event.target.value);
                    state.actions.setAiPrompt(event.target.value);
                  }}
                  placeholder="例如：红色玫瑰，两片绿叶，简洁平绣"
                />
              </Field>
              <div className="chip-row">
                {SAMPLE_PROMPTS.map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    className="chip"
                    onClick={() => {
                      setPrompt(sample);
                      state.actions.setAiPrompt(sample);
                    }}
                  >
                    {sample}
                  </button>
                ))}
              </div>
              <div className="ai-options-grid">
                <Field label="风格">
                  <select className="input select" value={style} onChange={(event) => setStyle(event.target.value)}>
                    {AI_STYLES.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="候选数">
                  <select
                    className="input select"
                    value={candidateCount}
                    onChange={(event) => setCandidateCount(Number(event.target.value))}
                  >
                    {[1, 2, 3, 4].map((count) => (
                      <option key={count} value={count}>
                        {count} 个方案
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="最多颜色">
                  <select
                    className="input select"
                    value={maxColors}
                    onChange={(event) => setMaxColors(Number(event.target.value))}
                  >
                    {[3, 4, 5, 6, 8].map((count) => (
                      <option key={count} value={count}>
                        {count} 色
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className="button-row">
                <Button variant="secondary" onClick={() => void state.actions.importSvg()} disabled={busy !== null}>
                  <Icon name="file" /> 导入 SVG
                </Button>
                <Button variant="secondary" onClick={() => setImageDialogOpen(true)} disabled={busy !== null}>
                  <Icon name="image" /> 导入图片（预处理）
                </Button>
              </div>
              {aiCandidates.length > 0 ? (
                <div className="ai-preview-card">
                  <div className="ai-preview-head">
                    <strong>AI 方案 {aiSelected + 1} / {aiCandidates.length}</strong>
                    <Badge tone="info">AI 提案 · 待确认</Badge>
                  </div>
                  <div className="ai-candidate-grid">
                    {aiCandidates.map((candidate, index) => (
                      <button
                        key={candidate.id}
                        type="button"
                        className={`ai-candidate-thumb ${index === aiSelected ? 'is-active' : ''}`}
                        title={`方案 ${index + 1}：${candidate.result.title}`}
                        onClick={() => state.actions.selectAiCandidate(index)}
                      >
                        <img
                          src={`data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(candidate.result.svg)))}`}
                          alt={candidate.result.title}
                        />
                        <span>方案 {index + 1}</span>
                      </button>
                    ))}
                  </div>
                  {selectedCandidate ? (
                    <>
                      <img
                        className="ai-candidate-main"
                        src={`data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(selectedCandidate.result.svg)))}`}
                        alt={selectedCandidate.result.title}
                      />
                      <div className="meta-line">
                        <span>{selectedCandidate.result.provenance.provider} · {selectedCandidate.result.provenance.model}</span>
                        <span>提示词 {selectedCandidate.result.provenance.promptVersion}</span>
                      </div>
                      {selectedCandidate.result.notes.length > 0 ? (
                        <ul className="note-list">
                          {selectedCandidate.result.notes.map((note) => (
                            <li key={note}>{note}</li>
                          ))}
                        </ul>
                      ) : null}
                      <div className="swatch-inline">
                        {selectedCandidate.result.palette.map((color) => (
                          <span key={color} title={color} style={{ background: color }} />
                        ))}
                      </div>
                    </>
                  ) : null}
                  <div className="button-row">
                    <Button variant="primary" onClick={() => state.actions.applyAiPreview()} disabled={!selectedCandidate}>
                      <Icon name="check" /> 应用所选方案
                    </Button>
                    <Button variant="ghost" onClick={() => state.actions.dismissAiPreview()}>
                      放弃全部提案
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          </Panel>

          <Panel
            title="对象"
            subtitle={`${project.design.objects.length} 个图层 · z-order 可调整`}
            actions={
              <div className="button-row">
                <Button size="sm" variant="danger" onClick={() => state.actions.clearCanvas()} disabled={busy !== null}>
                  <Icon name="trash" size={13} /> 清空画布
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setShowObjectList((value) => !value)}>
                  {showObjectList ? '收起' : '展开'}
                </Button>
              </div>
            }
          >
            {showObjectList ? (
              visibleObjects.length === 0 ? (
                <EmptyState title="画布还是空的" description="用 AI 生成图案、导入 SVG / 图片，或加载示例图案开始。" />
              ) : (
                <ul className="object-list">
                  {visibleObjects.map((object) => (
                    <li key={object.id}>
                      <button
                        type="button"
                        className={selectedId === object.id ? 'object-row is-active' : 'object-row'}
                        onClick={() => state.actions.setSelected(object.id)}
                      >
                        <span
                          className="object-dot"
                          style={{
                            background:
                              object.type === 'path'
                                ? object.fillColor
                                : 'linear-gradient(135deg, #7cc4ff, #b48cff)',
                          }}
                        />
                        <span className="object-name">
                          {object.name}
                          <small>
                            {(() => {
                              const embroidery = embroideryByObjectId.get(object.id);
                              if (!embroidery) return object.type === 'image' ? '参考图（不制版）' : '未配置针法';
                              return `${paletteLabel.get(embroidery.threadColorId) ?? embroidery.threadColorId} · ${embroidery.parameters.densityMm} mm`;
                            })()}
                          </small>
                        </span>
                        <span className="object-type">{object.type}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )
            ) : null}
          </Panel>
        </aside>

        <section className="view-column view-column--center">
          <div className="canvas-toolbar">
            <div className="button-row">
              <Button size="sm" variant="ghost" onClick={() => setZoom((value) => Math.max(0.25, value - 0.1))} title="缩小">
                <Icon name="zoomOut" />
              </Button>
              <span className="zoom-label">{Math.round(zoom * 100)}%</span>
              <Button size="sm" variant="ghost" onClick={() => setZoom((value) => Math.min(3, value + 0.1))} title="放大">
                <Icon name="zoomIn" />
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setZoom(1)} title="重置缩放">
                1:1
              </Button>
            </div>
            <div className="button-row">
              <span className={`dot ${project.stitches.length > 0 ? 'dot--ok' : 'dot--idle'}`} />
              <span className="canvas-hint">
                {project.stitches.length > 0
                  ? `${state.stitchStale ? '针迹待更新' : '已制版'} ${formatNumber(project.stitches.length)} 针 · ${project.colorBlocks.length} 色块`
                  : '尚未制版'}
              </span>
              <Button
                variant="primary"
                onClick={() => void state.actions.digitize().then(() => state.actions.setView('digitize'))}
                disabled={busy !== null || project.design.objects.length === 0}
              >
                <Icon name="needle" /> {busy === 'digitize' ? '制版中…' : '一键制版'}
              </Button>
            </div>
          </div>
          {busy === 'digitize' ? (
            <div className="progress-slot">
              <ProgressBar value={progress} label="正在后台制版：几何校验 → 顺序 → 打底 → 填充 → 走线 → 质检" />
            </div>
          ) : null}
          <div className="canvas-stage">
            <DesignCanvas
              project={project}
              selectedId={selectedId}
              zoom={zoom}
              onSelect={(id) => state.actions.setSelected(id)}
              onZoom={(direction) => setZoom((value) => Math.min(3, Math.max(0.25, value + direction * 0.1)))}
            />
          </div>
          <div className="canvas-shortcuts">
            Ctrl+滚轮/± 缩放 · Ctrl+S 保存 · Ctrl+Z 撤销 · Ctrl+D 复制 · Ctrl+C/V 复制粘贴 · Del 删除 · Ctrl+0 重置
          </div>
          <div className="stat-strip">
            <Stat label="设计对象" value={formatNumber(project.design.objects.length)} hint="可编辑矢量 / 参考图" />
            <Stat label="颜色块" value={formatNumber(project.colorBlocks.length)} hint={`线色 ${project.embroidery.threadPalette.length} 色`} />
            <Stat label="估算针数" value={formatNumber(stats.stats.total)} hint={`${(estimateSewSeconds(stats.stats) / 60).toFixed(1)} 分钟`} />
            <Stat
              label="质量检查"
              value={quality ? `${quality.checks.filter((check) => check.status === 'pass').length}/${quality.checks.length}` : '未运行'}
              hint={quality && !quality.passed ? '存在未通过项' : '制版后自动执行'}
            />
          </div>
          {warnings.length > 0 ? (
            <div className="inline-warning">
              <Icon name="alert" />
              <span>{warnings[0]}</span>
              {warnings.length > 1 ? <span className="muted">等 {warnings.length} 条提示</span> : null}
            </div>
          ) : null}
        </section>

        <aside className="view-column view-column--right">
          <Panel title="制版参数" subtitle="修改后需重新制版，保留原始对象与历史">
            <div className="stack">
              <div className="kv">
                <span>画布尺寸</span>
                <strong>{project.design.canvas.widthMm} × {project.design.canvas.heightMm} mm</strong>
              </div>
              <div className="kv">
                <span>绣线颜色</span>
                <strong>{project.embroidery.threadPalette.length} 色</strong>
              </div>
              <div className="kv">
                <span>制版引擎</span>
                <strong>{state.run ? `${state.run.engineId} ${state.run.engineVersion}` : 'builtin-digitizer 0.1.0'}</strong>
              </div>
              <div className="kv">
                <span>当前针迹</span>
                <strong>{formatNumber(project.stitches.length)}</strong>
              </div>
              <div className="swatch-list">
                {project.embroidery.threadPalette.map((thread) => (
                  <div key={thread.id} className="swatch-item">
                    <span className="swatch-dot" style={{ background: thread.hex }} />
                    <span className="swatch-name">{thread.name}</span>
                    <span className="swatch-id">{thread.id}</span>
                  </div>
                ))}
              </div>
              <Button variant="secondary" onClick={() => state.actions.setView('editor')}>
                <Icon name="editor" /> 打开编辑器
              </Button>
            </div>
          </Panel>

          <Panel
            title="质量检查"
            subtitle={quality ? `分数 ${quality.score} · ${quality.checks.length} 项检查` : '尚未运行'}
            actions={
              <Button size="sm" variant="ghost" onClick={() => void state.actions.runQuality(false)} disabled={busy !== null}>
                <Icon name="refresh" /> 重新检查
              </Button>
            }
          >
            {quality ? (
              <ul className="check-list">
                {quality.checks.map((check) => (
                  <li key={check.id} className={`check check--${check.status}`}>
                    <span className="check-icon">
                      <Icon name={check.status === 'pass' ? 'check' : check.status === 'warn' ? 'alert' : check.status === 'fail' ? 'cross' : 'info'} />
                    </span>
                    <div>
                      <strong>{check.label}</strong>
                      <p>{check.detail}</p>
                    </div>
                    <Badge
                      tone={
                        check.status === 'pass' ? 'ok' : check.status === 'warn' ? 'warn' : check.status === 'fail' ? 'fail' : 'info'
                      }
                    >
                      {check.status}
                    </Badge>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="制版后自动生成质量报告" description="检查内容：针迹范围、速度跳针、孔洞风险、密度、颜色块一致性。" />
            )}
          </Panel>

          <Panel title="会话" subtitle="导出状态与快捷入口">
            <div className="stack">
              <div className="kv">
                <span>定稿状态</span>
                <Badge tone={quality && !quality.passed ? 'fail' : quality ? 'ok' : 'neutral'}>
                  {quality && !quality.passed ? '存在未通过项' : quality ? '可导出' : '待检查'}
                </Badge>
              </div>
              <div className="kv">
                <span>质量分数</span>
                <strong>{quality ? `${quality.score}/100` : '—'}</strong>
              </div>
              <Button
                variant="gold"
                onClick={() => state.actions.setView('export')}
                disabled={project.stitches.length === 0 || state.stitchStale}
              >
                <Icon name="download" /> {state.stitchStale ? '请先重新制版' : '导出机器文件'}
              </Button>
            </div>
          </Panel>

          <Panel
            title="版本记录"
            subtitle={`${versions.length} 个版本 · 每次修改自动新增，最多保留 60 个`}
          >
            {versions.length === 0 ? (
              <EmptyState title="还没有版本记录" description="导入、AI 生成或编辑对象后会自动创建版本，可随时回退。" />
            ) : (
              <ul className="version-list">
                {[...versions].reverse().map((version, reverseIndex) => {
                  const isCurrent = reverseIndex === 0;
                  return (
                    <li key={version.id} className={isCurrent ? 'version-item is-current' : 'version-item'}>
                      <VersionThumbnail version={version} />
                      <div className="version-copy">
                        <strong className="ellipsis">
                          {version.label}
                          {isCurrent ? <span className="version-current-tag">当前</span> : null}
                        </strong>
                        <small>
                          {new Date(version.createdAt).toLocaleString('zh-CN')} · {version.design.objects.length} 对象
                        </small>
                        {!isCurrent ? (
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => state.actions.restoreVersion(version.id)}
                          >
                            回退到此版本
                          </button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        </aside>
      </div>

      {imageDialogOpen ? (
        <ImageTraceDialog
          canvasWidthMm={project.design.canvas.widthMm}
          canvasHeightMm={project.design.canvas.heightMm}
          onApply={state.actions.applyImageImport}
          onClose={() => setImageDialogOpen(false)}
          notify={state.actions.notify}
        />
      ) : null}
    </>
  );
}
