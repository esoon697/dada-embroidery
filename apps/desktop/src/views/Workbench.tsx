import { useMemo, useState } from 'react';
import { useWorkspace } from '../state/workspace';
import { Badge, Button, EmptyState } from '../components/Controls';
import { Icon } from '../components/Icons';
import { ExportModal } from '../components/ExportModal';
import { SimplifyDrawer } from '../components/SimplifyDrawer';
import { ImageTraceModal } from '../components/ImageTraceModal';
import { StudioWorkspace } from './StudioWorkspace';
import { formatNumber } from '../lib/format';

function VersionsPanel({ onClose }: { onClose: () => void }): JSX.Element {
  const state = useWorkspace();
  const versions = [...(state.project.versions ?? [])].reverse();
  return (
    <div className="overlay-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <aside className="workbench-drawer workbench-drawer--left" role="dialog" aria-modal="true" aria-label="版本历史">
        <header className="workbench-drawer-head">
          <div>
            <h3>版本历史</h3>
            <p>轻量快照只保存设计/刺绣结构与资产引用，不重复保存图片载荷</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭版本历史">
            <Icon name="cross" />
          </button>
        </header>
        <div className="workbench-drawer-body">
          {versions.length === 0 ? (
            <EmptyState title="还没有版本记录" description="采用素材、编辑图案或修改针法后会自动生成轻量版本快照。" />
          ) : (
            <ul className="version-list">
              {versions.map((version, index) => (
                <li key={version.id} className={index === 0 ? 'version-row is-current' : 'version-row'}>
                  <div>
                    <strong>{version.label}</strong>
                    <small>{new Date(version.createdAt).toLocaleString('zh-CN')} · {version.design.objects.length} 对象 · {(version.assetRefs ?? []).length} 资产引用</small>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      state.actions.restoreVersion(version.id);
                      onClose();
                    }}
                  >
                    回退
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}

export function Workbench(): JSX.Element {
  const state = useWorkspace();
  const { project, shell, planStatus, exportReadiness, currentQuality, busy, activeJob, progress, actions } = state;
  const [menuOpen, setMenuOpen] = useState(false);

  const statusChip = useMemo(() => {
    if (activeJob?.kind === 'digitize') {
      return { label: `制版中 · ${Math.round(progress * 100)}%`, tone: 'warn' as const, detail: '正在生成新针迹计划；输入变化时旧结果会被丢弃。' };
    }
    if (!planStatus.plan) {
      return {
        label: project.embroidery.objects.length > 0 ? '尚未制版' : '等待添加素材',
        tone: 'neutral' as const,
        detail: project.embroidery.objects.length > 0 ? '确认针法与工艺后点击“生成针迹”。' : '导入文件（图片 / SVG / 刺绣文件）或使用 AI 生成图案；图片先描摹，其它直接进入画布。',
      };
    }
    if (!planStatus.fresh) {
      return { label: planStatus.legacy ? '旧版计划 · 待更新' : '图案或参数有修改 · 待更新', tone: 'warn' as const, detail: '旧针迹保留作对照；回放与导出门禁锁定，点击右侧“更新针迹”后再使用。' };
    }
    if (currentQuality && !currentQuality.passed) {
      const failures = currentQuality.checks.filter((check) => check.status === 'fail').length;
      return { label: `针迹已同步 · ${failures} 项阻断`, tone: 'fail' as const, detail: '在右侧“问题”页签定位对象或针位；阻断解除前导出保持锁定。' };
    }
    if (currentQuality) {
      return { label: '针迹已同步 · 可导出', tone: 'ok' as const, detail: '当前针迹计划与质检报告匹配；打开导出弹窗生成并回读校验 DST。' };
    }
    return { label: '针迹已同步 · 待质检', tone: 'info' as const, detail: '当前计划尚未绑定质量报告；在右侧“问题”页签运行质检。' };
  }, [activeJob?.kind, currentQuality, planStatus, planStatus.fresh, planStatus.legacy, planStatus.plan, progress, project.embroidery.objects.length]);

  const exportHint = exportReadiness.ready
    ? '当前计划通过门禁，打开导出弹窗'
    : `当前导出未就绪：${exportReadiness.blockers[0]?.detail ?? exportReadiness.reason}；打开弹窗查看处理入口`;

  return (
    <div className="workbench-shell studio-shell">
      <header className="topbar workbench-topbar studio-topbar">
        <div className="project-menu-wrap">
          <button type="button" className="project-switch" onClick={() => setMenuOpen((value) => !value)} aria-expanded={menuOpen} aria-haspopup="menu" data-testid="project-menu-button">
            <span className="brand-mark brand-mark--small"><Icon name="needle" size={15} /></span>
            <span className="project-switch-copy">
              <strong>{project.design.metadata.name || project.manifest.name}</strong>
              <small>{state.dirty ? '未保存' : '已保存'}{state.filePath ? ` · ${state.filePath}` : ''}</small>
            </span>
            <Icon name={menuOpen ? 'chevronUp' : 'chevronDown'} size={14} />
          </button>
          {menuOpen ? (
            <div className="project-menu" role="menu">
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); actions.focusEmbroidery('craft'); }}>
                <Icon name="file" /> 工艺与项目设置
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); actions.openOverlay('versions'); }}>
                <Icon name="layers" /> 版本历史
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); actions.openOverlay('simplify'); }} disabled={project.embroidery.objects.length === 0}>
                <Icon name="refresh" /> 简化设计…
              </button>
              <hr />
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); void actions.saveProject(false); }}>
                <Icon name="save" /> 保存
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); void actions.saveProject(true); }}>
                <Icon name="save" /> 另存为…
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); void actions.openProject(); }}>
                <Icon name="folder" /> 打开其他项目…
              </button>
              <hr />
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); void actions.closeProject(); }}>
                <Icon name="cross" /> 关闭项目并返回启动台
              </button>
            </div>
          ) : null}
        </div>

        <div className="studio-topbar-title" aria-label="当前工作台">
          <Icon name="editor" size={16} />
          <span>
            <strong>刺绣编辑工作台</strong>
            <small>形状 · 绣线 · 针迹线，在同一画布完成编辑</small>
          </span>
        </div>

        <div className="studio-topbar-right">
          <div className="studio-history-actions">
            <button type="button" className="icon-btn" title="撤销 (Ctrl+Z)" aria-label="撤销" disabled={state.past.length === 0} onClick={() => actions.undo()}>
              <Icon name="undo" size={16} />
            </button>
            <button type="button" className="icon-btn" title="重做 (Ctrl+Shift+Z)" aria-label="重做" disabled={state.future.length === 0} onClick={() => actions.redo()}>
              <Icon name="redo" size={16} />
            </button>
            <button type="button" className="icon-btn" title="保存项目 (Ctrl+S)" aria-label="保存项目" disabled={busy !== null} onClick={() => void actions.saveProject(false)}>
              <Icon name="save" size={16} />
            </button>
          </div>
          <span className={`studio-status-pill tone-${statusChip.tone}`} title={statusChip.detail} role="status" data-testid="plan-status-chip">
            <span className={`dot dot--${statusChip.tone === 'ok' ? 'ok' : statusChip.tone === 'fail' || statusChip.tone === 'warn' ? 'error' : 'idle'}`} />
            {statusChip.label}
          </span>
          <Button
            variant={exportReadiness.ready ? 'gold' : 'secondary'}
            className="studio-export-btn"
            title={exportHint}
            onClick={() => actions.openOverlay('export')}
            data-testid="open-export-modal"
          >
            <Icon name="download" size={15} /> 导出 DST
            {exportReadiness.ready ? <span className="studio-export-ready-dot" /> : null}
          </Button>
        </div>
      </header>

      <main className="studio-main">
        <StudioWorkspace />
      </main>

      {shell.overlay === 'export' ? <ExportModal onClose={() => actions.closeOverlay()} /> : null}
      {shell.overlay === 'versions' ? <VersionsPanel onClose={() => actions.closeOverlay()} /> : null}
      {shell.overlay === 'simplify' ? (
        <SimplifyDrawer
          design={project.design}
          embroidery={project.embroidery}
          colorBlocks={project.colorBlocks}
        />
      ) : null}
      {shell.overlay === 'image-trace' ? <ImageTraceModal /> : null}
    </div>
  );
}
