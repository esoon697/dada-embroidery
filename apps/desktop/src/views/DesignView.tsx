import { useMemo, useState } from 'react';
import { useProjectStats, useWorkspace, type EmbroideryObject } from '../state/workspace';
import { DesignCanvas } from '../components/DesignCanvas';
import { Badge, Button, EmptyState, Field, Panel, ProgressBar, Stat } from '../components/Controls';
import { Icon } from '../components/Icons';
import { estimateSewSeconds, formatNumber } from '../lib/format';

const SAMPLE_PROMPTS = [
  '红色玫瑰，两片绿叶，简洁平绣风格',
  '一只仰望天空的卡通小猫，轮廓清晰，适合儿童围兜',
  '爱心加星星贴布风格，三色以内',
  '北欧风枝叶花环，适合抱枕中心',
];

export function DesignView(): JSX.Element {
  const state = useWorkspace();
  const { project, busy, progress, aiBusy, aiPreview, selectedId, quality, warnings } = state;
  const stats = useProjectStats();
  const [zoom, setZoom] = useState(1);
  const [prompt, setPrompt] = useState(SAMPLE_PROMPTS[0] || '');
  const [showObjectList, setShowObjectList] = useState(true);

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

  return (
    <div className="view-grid view-grid--design">
      <aside className="view-column view-column--left">
        <Panel title="设计输入" subtitle="AI 或本地导入，结果进入对象列表，可反复调整">
          <div className="stack">
            <div className="button-row">
              <Button variant="gold" onClick={() => void state.actions.generateAi(prompt)} disabled={aiBusy}>
                <Icon name="sparkles" /> {aiBusy ? '生成中…' : 'AI 生成设计'}
              </Button>
              <Button variant="secondary" onClick={() => state.actions.createProject({ name: '示例项目', widthMm: 120, heightMm: 120 }, true)} disabled={busy !== null}>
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
            <div className="button-row">
              <Button variant="secondary" onClick={() => void state.actions.importSvg()} disabled={busy !== null}>
                <Icon name="file" /> 导入 SVG
              </Button>
              <Button variant="secondary" onClick={() => void state.actions.importImage()} disabled={busy !== null}>
                <Icon name="image" /> 导入图片
              </Button>
            </div>
            {aiPreview ? (
              <div className="ai-preview-card">
                <div className="ai-preview-head">
                  <strong>{aiPreview.result.title}</strong>
                  <Badge tone="info">AI 提案 · 待确认</Badge>
                </div>
                <img
                  src={`data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(aiPreview.result.svg)))}`}
                  alt={aiPreview.result.title}
                />
                <div className="meta-line">
                  <span>{aiPreview.result.provenance.provider} · {aiPreview.result.provenance.model}</span>
                  <span>提示词 {aiPreview.result.provenance.promptVersion}</span>
                </div>
                {aiPreview.result.notes.length > 0 ? (
                  <ul className="note-list">
                    {aiPreview.result.notes.map((note) => (
                      <li key={note}>{note}</li>
                    ))}
                  </ul>
                ) : null}
                <div className="swatch-inline">
                  {aiPreview.result.palette.map((color) => (
                    <span key={color} title={color} style={{ background: color }} />
                  ))}
                </div>
                <div className="button-row">
                  <Button variant="primary" onClick={() => state.actions.applyAiPreview()}>
                    <Icon name="check" /> 应用到画布
                  </Button>
                  <Button variant="ghost" onClick={() => state.actions.dismissAiPreview()}>
                    放弃提案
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
            <Button size="sm" variant="ghost" onClick={() => setShowObjectList((value) => !value)}>
              {showObjectList ? '收起' : '展开'}
            </Button>
          }
        >
          {showObjectList ? (
            visibleObjects.length === 0 ? (
              <EmptyState title="画布还是空的" description="用 AI 生成图案、导入 SVG，或加载示例图案开始。" />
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
                            if (!embroidery) return '未配置针法';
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
                ? `已制版 ${formatNumber(project.stitches.length)} 针 · ${project.colorBlocks.length} 色块`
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
            <ProgressBar value={progress} label="正在按线程调度制版：轮廓判断 → 顺序 → 打底 → 填充 → 走线" />
          </div>
        ) : null}
        <div className="canvas-stage">
          <DesignCanvas
            project={project}
            selectedId={selectedId}
            zoom={zoom}
            onSelect={(id) => state.actions.setSelected(id)}
          />
        </div>
        <div className="stat-strip">
          <Stat label="设计对象" value={formatNumber(project.design.objects.length)} hint="可编辑矢量 / 图像" />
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
              <strong>{quality ? `${quality.engine.id} ${quality.engine.version}` : 'builtin-digitizer 0.1.0'}</strong>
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
            {selectedId ? (
              <div className="hint-block">
                <Icon name="info" />
                <p>
                  已在画布选中「{project.design.objects.find((object) => object.id === selectedId)?.name ?? '对象'}」。进入编辑器可调整针法、线色、顺序和节点。
                </p>
              </div>
            ) : (
              <div className="hint-block">
                <Icon name="info" />
                <p>点击画布对象查看详情；进入编辑器可精细调整路径节点与针迹参数。</p>
              </div>
            )}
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
            <Button variant="gold" onClick={() => state.actions.setView('export')} disabled={project.stitches.length === 0}>
              <Icon name="download" /> 导出机器文件
            </Button>
          </div>
        </Panel>
      </aside>
    </div>
  );
}
