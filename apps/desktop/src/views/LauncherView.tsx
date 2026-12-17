import { useState } from 'react';
import { useWorkspace } from '../state/workspace';
import { Badge, Button, EmptyState, Panel, SelectField } from '../components/Controls';
import { Icon } from '../components/Icons';
import { formatNumber } from '../lib/format';

type Preset = 'square100' | 'bib120' | 'pillow' | 'hoop200';

const PRESETS: Record<Preset, { label: string; widthMm: number; heightMm: number; name: string }> = {
  square100: { label: '100 × 100 mm 方巾', widthMm: 100, heightMm: 100, name: '方巾项目' },
  bib120: { label: '120 × 120 mm 围兜', widthMm: 120, heightMm: 120, name: '围兜项目' },
  pillow: { label: '180 × 130 mm 枕套', widthMm: 180, heightMm: 130, name: '枕套项目' },
  hoop200: { label: '200 × 200 mm 大绷', widthMm: 200, heightMm: 200, name: '大绷项目' },
};

export function LauncherView(): JSX.Element {
  const state = useWorkspace();
  const { recent, appInfo, busy, project, dirty } = state;
  const [preset, setPreset] = useState<Preset>('bib120');
  const [creating, setCreating] = useState(false);

  const create = async (withStarter: boolean) => {
    const config = PRESETS[preset];
    setCreating(true);
    try {
      await state.actions.createProject(
        { name: config.name, widthMm: config.widthMm, heightMm: config.heightMm },
        withStarter,
      );
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="launcher">
      <header className="launcher-top">
        <div className="brand">
          <span className="brand-mark">
            <Icon name="needle" size={20} />
          </span>
          <div>
            <strong>AI Embroidery</strong>
            <small>Studio {appInfo?.version ?? '0.2.0'} · 统一刺绣编辑工作台</small>
          </div>
        </div>
        <Badge tone={appInfo?.aiConfigured ? 'ok' : 'neutral'}>
          {appInfo?.aiConfigured ? appInfo.aiModel ?? 'AI 已配置' : '离线合成演示'}
        </Badge>
      </header>

      <section className="launcher-hero">
        <span className="eyebrow">一个画布 · 形状 / 绣线 / 针迹线</span>
        <h1>选好图片，直接进入编辑画布</h1>
        <p>
          一个“导入文件”入口自动识别格式：普通图片先进入“描摹图像”预处理弹窗，确认后直接置入；SVG 与 DST / PES / PEC / EXP / JEF 直接进入画布并转为可编辑对象。顶部在“形状 / 绣线 / 针迹线”之间切换，点选对象即出现快捷工具栏，改颜色、针法或形状都会直接作用到同一对象；需要时点击“生成针迹”，在同一画布回放并定位问题。
        </p>
        <div className="launcher-hero-actions">
          <Button variant="gold" size="lg" onClick={() => void create(true)} disabled={creating || busy !== null}>
            <Icon name="sparkles" /> 新建示例项目
          </Button>
          <Button variant="secondary" size="lg" onClick={() => void state.actions.openProject()} disabled={busy !== null}>
            <Icon name="folder" /> 打开已有项目
          </Button>
        </div>
        {dirty && project.design.objects.length > 0 ? (
          <div className="inline-warning">
            <Icon name="alert" />
            <span>当前有未保存项目「{project.design.metadata.name}」，新建/打开前会先确认。</span>
            <Button size="sm" variant="secondary" onClick={() => state.actions.enterWorkbench()}>
              继续当前项目
            </Button>
          </div>
        ) : null}
      </section>

      <div className="launcher-grid">
        <Panel title="新建项目" subtitle="先选画布，再决定从空白或示例开始">
          <div className="stack">
            <SelectField<Preset>
              label="画布尺寸"
              value={preset}
              options={(Object.keys(PRESETS) as Preset[]).map((value) => ({
                value,
                label: PRESETS[value].label,
              }))}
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
              示例项目会生成 5 个可编辑对象（心形、星形、叶片、圆点、枝干），并自动匹配针法与线色。打开后直接进入编辑工作台。
            </p>
          </div>
        </Panel>

        <Panel
          title="最近打开"
          subtitle="文件路径来自本地记录"
          actions={
            <Button size="sm" variant="ghost" onClick={() => void state.actions.openProject()} disabled={busy !== null}>
              浏览…
            </Button>
          }
        >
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
                  <span className="recent-time">{new Date(entry.modifiedAt).toLocaleString('zh-CN')}</span>
                  <button
                    type="button"
                    className="icon-btn"
                    title="从列表移除"
                    onClick={() => void state.actions.removeRecent(entry.filePath)}
                  >
                    <Icon name="cross" size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="一个画布，三种视图" subtitle="不再分图案/制版工作区，对象始终是同一份">
          <ol className="launcher-flow-list">
            <li><strong>形状 / 绣线</strong><span>选中对象出现快捷工具栏，直接改对象颜色、针法、显隐、锁定、翻转、复制；改色同步到绣线</span></li>
            <li><strong>针迹线</strong><span>在同一画布回放当前针迹、显示问题标记与时间轴；过期针迹保留作对照并锁定回放</span></li>
            <li><strong>统一导入</strong><span>图片进入描摹预处理（颜色、宽度、细节、杂点、Brother 线色）；SVG 与 DST/PES/PEC/EXP/JEF 直接进入画布</span></li>
            <li><strong>生成针迹与导出</strong><span>右侧单一主操作“生成/更新针迹”并自动质检；顶栏导出 DST 弹窗负责门禁与回读</span></li>
          </ol>
          <p className="muted small">
            当前引擎：{appInfo?.engine.displayName ?? 'builtin-digitizer'} v{appInfo?.engine.version ?? '0.2.0'}；格式：
            {appInfo?.engine.exportFormats.join(' / ') ?? 'dst'}；项目文件语言：schema v{Number(appInfo?.version?.startsWith('0.2') ? 2 : 2)}。
          </p>
        </Panel>
      </div>

      <footer className="launcher-footer">
        <span>对象 {formatNumber(project.design.objects.length)} · 针迹 {formatNumber(project.stitches.length)}</span>
        <span>项目内单一编辑画布，页面级跳转 0 次</span>
      </footer>
    </div>
  );
}
