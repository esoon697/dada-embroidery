import { useState } from 'react';
import { useProjectStats, useWorkspace } from '../state/workspace';
import { Badge, Button, EmptyState, Panel, SelectField, Stat } from '../components/Controls';
import { Icon } from '../components/Icons';
import { estimateSewSeconds, formatDuration, formatNumber } from '../lib/format';

type Preset = 'square100' | 'bib120' | 'pillow' | 'hoop200';

const PRESETS: Record<Preset, { label: string; widthMm: number; heightMm: number; name: string }> = {
  square100: { label: '100 × 100 mm 方巾', widthMm: 100, heightMm: 100, name: '方巾项目' },
  bib120: { label: '120 × 120 mm 围兜', widthMm: 120, heightMm: 120, name: '围兜项目' },
  pillow: { label: '180 × 130 mm 枕套', widthMm: 180, heightMm: 130, name: '枕套项目' },
  hoop200: { label: '200 × 200 mm 大绷', widthMm: 200, heightMm: 200, name: '大绷项目' },
};

export function HomeView(): JSX.Element {
  const state = useWorkspace();
  const { project, recent, appInfo, quality, lastExport, filePath, dirty, busy } = state;
  const stats = useProjectStats();
  const [preset, setPreset] = useState<Preset>('square100');
  const [creating, setCreating] = useState(false);

  const create = async (withStarter: boolean) => {
    const config = PRESETS[preset];
    setCreating(true);
    try {
      await state.actions.createProject(
        { name: config.name, widthMm: config.widthMm, heightMm: config.heightMm },
        withStarter,
      );
      state.actions.setView(withStarter ? 'design' : 'design');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="view-grid view-grid--home">
      <section className="home-hero">
        <div className="hero-copy">
          <span className="eyebrow">桌面优先 · 可编辑制版</span>
          <h1>从一句描述到可上机的 DST</h1>
          <p>
            AI 生成设计图与颜色建议，确定性制版引擎负责几何、针法与顺序；每一针都能回读、检查、撤销与导出。
          </p>
          <div className="hero-actions">
            <Button variant="gold" size="lg" onClick={() => void create(true)} disabled={creating || busy !== null}>
              <Icon name="sparkles" /> 新建示例项目
            </Button>
            <Button variant="secondary" size="lg" onClick={() => state.actions.openProject()} disabled={busy !== null}>
              <Icon name="folder" /> 打开已有项目
            </Button>
          </div>
          <div className="hero-meta">
            <span><Icon name="needle" /> 内置确定性引擎 v{appInfo?.engine.version ?? '0.1.0'}</span>
            <span><Icon name="download" /> Tajima DST（读写与回读校验）</span>
            <span><Icon name="image" /> SVG / PNG / JPEG 输入</span>
          </div>
        </div>
        <div className="hero-panel">
          <div className="hero-panel-head">
            <span>当前工作区</span>
            <Badge tone={dirty ? 'warn' : 'ok'}>{dirty ? '有未保存修改' : '已保存'}</Badge>
          </div>
          <strong className="hero-project-name">{project.design.metadata.name}</strong>
          <span className="muted small ellipsis">{filePath ?? '尚未保存到磁盘'}</span>
          <div className="stat-grid">
            <Stat label="设计对象" value={formatNumber(project.design.objects.length)} />
            <Stat label="针迹" value={formatNumber(project.stitches.length)} />
            <Stat label="质量分" value={quality ? quality.score : '—'} />
            <Stat label="预计耗时" value={formatDuration(estimateSewSeconds(stats.stats))} />
          </div>
          <div className="hero-panel-actions">
            <Button variant="primary" onClick={() => state.actions.setView(project.stitches.length > 0 ? 'editor' : 'design')}>
              <Icon name="editor" /> 继续编辑
            </Button>
            <Button variant="ghost" onClick={() => state.actions.saveProject(false)} disabled={busy !== null}>
              <Icon name="save" /> 保存
            </Button>
          </div>
        </div>
      </section>

      <div className="home-columns">
        <Panel title="新建项目" subtitle="先选画布，再决定从空白或示例开始">
          <div className="stack">
            <SelectField<Preset>
              label="画布尺寸"
              value={preset}
              options={(Object.keys(PRESETS) as Preset[]).map((value) => ({ value, label: PRESETS[value].label }))}
              onChange={setPreset}
            />
            <div className="button-row">
              <Button variant="gold" onClick={() => void create(true)} disabled={creating || busy !== null}>
                <Icon name="sparkles" /> 示例图案
              </Button>
              <Button variant="secondary" onClick={() => void create(false)} disabled={creating || busy !== null}>
                <Icon name="plus" /> 空白画布
              </Button>
            </div>
            <p className="muted small">
              示例项目会生成 5 个可编辑对象（心形、星形、叶片、圆点、枝干），并自动匹配针法与线色。
            </p>
          </div>
        </Panel>

        <Panel title="最近打开" subtitle="文件路径直接来自本地记录" actions={<Button size="sm" variant="ghost" onClick={() => void state.actions.openProject()}>浏览…</Button>}>
          {recent.length === 0 ? (
            <EmptyState title="还没有最近项目" description="新建或打开项目后会出现在这里。" />
          ) : (
            <ul className="recent-list">
              {recent.map((entry) => (
                <li key={entry.filePath}>
                  <button type="button" className="recent-main" onClick={() => void state.actions.openRecent(entry.filePath)}>
                    <Icon name="file" />
                    <span className="recent-name">{entry.name}</span>
                    <span className="recent-path ellipsis">{entry.filePath}</span>
                  </button>
                  <span className="recent-time">{new Date(entry.modifiedAt).toLocaleString()}</span>
                  <button type="button" className="icon-btn" title="从列表移除" onClick={() => void state.actions.removeRecent(entry.filePath)}>
                    <Icon name="cross" size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="工作流" subtitle="两个阶段严格分离：设计生成 ≠ 针迹生成">
          <ol className="flow-list">
            {[
              { title: '设计输入', text: 'AI 描述、SVG 或位图，得到可编辑对象', view: 'design' as const, icon: 'sparkles' as const },
              { title: '自动制版', text: '几何校验、顺序、打底与填充，全部确定性执行', view: 'digitize' as const, icon: 'needle' as const },
              { title: '专业编辑', text: '针法、线色、密度、节点与图层，随时撤销', view: 'editor' as const, icon: 'editor' as const },
              { title: '针迹模拟', text: '按真实顺序播放，统计与问题定位', view: 'simulate' as const, icon: 'play' as const },
              { title: '导出与报告', text: 'DST 编码、回读校验、质量报告与溯源信息', view: 'export' as const, icon: 'download' as const },
            ].map((step, index) => (
              <li key={step.title}>
                <span className="flow-index">{index + 1}</span>
                <div className="flow-copy">
                  <strong>{step.title}</strong>
                  <p>{step.text}</p>
                </div>
                <Button size="sm" variant="ghost" onClick={() => state.actions.setView(step.view)}>
                  <Icon name={step.icon} /> 前往
                </Button>
              </li>
            ))}
          </ol>
        </Panel>

        <Panel title="引擎与能力" subtitle={appInfo ? `${appInfo.platform} · Electron ${appInfo.electron}` : '读取中'}>
          <div className="stack">
            <div className="kv"><span>引擎</span><strong>{appInfo?.engine.displayName ?? 'builtin-digitizer'} {appInfo?.engine.version ?? ''}</strong></div>
            <div className="kv"><span>导出格式</span><strong>{appInfo?.engine.exportFormats.join(' / ') ?? 'dst'}</strong></div>
            <div className="kv"><span>AI Provider</span><Badge tone={appInfo?.aiConfigured ? 'ok' : 'neutral'}>{appInfo?.aiConfigured ? appInfo?.aiModel ?? '已配置' : '合成演示（离线）'}</Badge></div>
            <div className="kv"><span>最近导出</span><strong className="ellipsis">{lastExport?.filePath ?? '—'}</strong></div>
            <div className="hint-block">
              <Icon name="info" />
              <p>导出成功不等于质量合格：请查看质检报告并试绣验证后再批量生产。</p>
            </div>
          </div>
        </Panel>
      </div>
    </div>
  );
}
