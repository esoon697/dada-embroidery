import { useArtworkInput } from '../state/useArtworkInput';
import { lazy, useRef, Suspense, useEffect, useMemo, useState } from 'react';
import { workbenchWorkflow, type StudioStage, type WorkflowStage } from '../application/WorkbenchWorkflow';
import { useWorkspace } from '../state/workspace';
import { pendingImports } from '../state/pendingImports';
import { Button, EmptyState } from '../components/Controls';
import { Fade, switchTab } from '../components/Motion';
import { Icon } from '../components/Icons';
import { ThemePicker } from '../components/ThemePicker';
import { ExportModal } from '../components/ExportModal';
import { ThreadMatching } from '../components/ThreadMatching';
import { SimplifyDrawer } from '../components/SimplifyDrawer';
import { AdoptPanel } from '../components/artwork/AdoptPanel';
import { ModelSetupDialog } from '../components/ModelSetupDialog';
import { CreationWorkspace } from './CreationWorkspace';
import '../studio.css';
import '../creation.css';
import '../panels.css';

const StudioWorkspace = lazy(() => import('./StudioWorkspace').then(module => ({ default: module.StudioWorkspace })));

function VersionsPanel({ onClose }: { onClose: () => void }): JSX.Element {
  const state = useWorkspace();
  const versions = [...(state.project.versions ?? [])].reverse();
  return (
    <div className="overlay-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <aside className="workbench-drawer workbench-drawer--left" role="dialog" aria-modal="true" aria-label="版本历史" onKeyDown={e => { if (e.key === 'Escape') onClose(); }}>
        <header className="workbench-drawer-head">
          <div>
            <h3>版本历史</h3>
            <p className="muted small">版本保留图形与工艺参数。恢复手修针迹请用撤销或重做。</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭版本历史">
            <Icon name="cross" />
          </button>
        </header>
        <div className="workbench-drawer-body">
          {versions.length === 0 ? (
            <EmptyState title="还没有版本记录" description="加入内容或编辑图案后会自动生成版本。" />
          ) : (
            <ul className="version-list">
              {versions.map((version, index) => (
                <li key={version.id} className={index === 0 ? 'version-row is-current' : 'version-row'}>
                  <div>
                    <strong>{version.label}</strong>
                    <small>{new Date(version.createdAt).toLocaleString('zh-CN')} · {version.design.objects.length} 个对象</small>
                  </div>
                  {index === 0 ? <small>最新版本</small> : <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      state.actions.restoreVersion(version.id);
                      onClose();
                    }}
                  >
                    回退
                  </Button>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}

export function Workbench({ onNoticeSlot }: { onNoticeSlot: (slot: HTMLDivElement | null) => void }): JSX.Element {
  const state = useWorkspace();
  const { project, shell, busy, actions } = state;
  const workflow = workbenchWorkflow(state);
  const [destination, setDestination] = useState<StudioStage | 'craft' | null>(null);
  const [showAiSettings, setShowAiSettings] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [viewSlot, setViewSlot] = useState<HTMLDivElement | null>(null);
  const creationOpen = shell.creationOpen;
  const draft = creationOpen ? state.importDraft.items.find(o=>o.id===state.importDraft.activeId) : undefined;
  const draftBusy = !draft || draft.status==='processing' || !!state.pendingAdoptSource ||
    (shell.creationModule==='ai' && (!state.aiPreviewAssetId || (draft.aiSource
      ? draft.aiSource.aiCandidateId!==state.aiActiveCandidateId
      : draft.source?.dataBase64!==project.design.assets[state.aiPreviewAssetId]?.dataBase64)));
  const pendingAdoptSource = state.pendingAdoptSource;
  const files = useArtworkInput({mode:'import',enabled:!creationOpen || shell.creationModule==='import'});
  const viewMemory = useRef<import('./StudioWorkspace').ViewMemory>();
  const previewCount = useMemo(() => pendingImports(state).length, [state.importDraft, project]);

  useEffect(() => {
    if (!menuOpen) return;
    const dismiss = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !(event.target as Element).closest('.project-menu-wrap')) setMenuOpen(false);
    };
    document.addEventListener('keydown', dismiss);
    document.addEventListener('pointerdown', dismiss);
    return () => {
      document.removeEventListener('keydown', dismiss);
      document.removeEventListener('pointerdown', dismiss);
    };
  }, [menuOpen]);
  const navigate = (next: WorkflowStage | 'craft'): void => {
    if (next !== 'craft' && workflow.disabled[next]) return;
    setMenuOpen(false);
    if (next === 'ai' || next === 'import') {
      setDestination(null);
      actions.openCreation(next);
      return;
    }
    // Navigation never adopts a draft. Only the explicit creation action commits it.
    actions.closeCreation();
    setDestination(next);
  };
  const statusChip = workflow.status;
  const exportHint = creationOpen ? '返回画布后可导出当前设计' : statusChip.detail;

  return (
    <div className="workbench-shell studio-shell">
      <header className="topbar workbench-topbar studio-topbar">
        <button className="studio-home" type="button" onClick={actions.showLauncher} data-testid="go-home">
          <Icon name="chevronLeft" size={16}/>首页
        </button>
        <div className="project-menu-wrap">
          <button type="button" className="project-switch" onClick={() => setMenuOpen((value) => !value)} aria-expanded={menuOpen} aria-haspopup="menu" data-testid="project-menu-button">
            <span className="brand-mark brand-mark--small"><Icon name="needle" size={15} /></span>
            <span className="project-switch-copy" title={project.design.metadata.name || project.manifest.name}>
              <strong>{project.design.metadata.name || project.manifest.name}</strong>
              <small>{busy === 'save' ? '保存中…' : state.dirty || !state.filePath ? '未保存' : '画布已保存'}{previewCount ? ' · '+previewCount+' 份临时预览' : ''}</small>
            </span>
            <Icon name="chevronDown" size={14} />
          </button>
          <Fade>{menuOpen ? (
            <div className="project-menu" role="menu">
              <label className="project-name-field">项目名称
                <input className="input" defaultValue={project.design.metadata.name || project.manifest.name}
                  maxLength={80} data-testid="project-name" onKeyDown={event => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === 'Enter') event.currentTarget.blur();
                    if (event.key === 'Escape') event.currentTarget.value = project.design.metadata.name;
                  }} onBlur={event => {
                    if (event.target.value.trim()) actions.renameProject(event.target.value);
                    else event.target.value = project.design.metadata.name;
                  }}/>
              </label>
              <button type="button" role="menuitem" onClick={() => { navigate('craft'); }}>
                <Icon name="file" /> 工艺与项目设置
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); actions.openOverlay('versions'); }}>
                <Icon name="layers" /> 版本历史
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); actions.openOverlay('simplify'); }} disabled={busy !== null || project.embroidery.objects.length === 0}>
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
              <button type="button" role="menuitem" data-testid="workbench-help" onClick={() => {
                setMenuOpen(false);
                window.dispatchEvent(new Event('aemb:help'));
              }}>
                <Icon name="help" /> 使用帮助与快捷键
              </button>
              <hr />
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); void actions.closeProject(); }}>
                <Icon name="cross" /> 关闭项目
              </button>
            </div>
          ) : null}</Fade>
        </div>

        {!creationOpen && <div className="studio-view-slot" ref={setViewSlot}/>}
        {creationOpen && <>
          <button type="button" className="studio-back-btn" onClick={actions.closeCreation} data-testid="creation-back">
            <Icon name="chevronLeft" size={14} /> 返回画布
          </button>
          <div className="creation-mode">
            <button type="button" aria-pressed={shell.creationModule === 'ai'} onClick={() => shell.creationModule !== 'ai' && switchTab('creation', () => navigate('ai'))} data-testid="creation-tab-ai"><Icon name="sparkles"/>AI 创作</button>
            <button type="button" aria-pressed={shell.creationModule === 'import'} onClick={() => shell.creationModule !== 'import' && switchTab('creation', () => navigate('import'))} data-testid="creation-tab-import"><Icon name="image"/>导入</button>
          </div>
        </>}
        <div className="studio-topbar-right">
          {creationOpen && shell.creationModule === 'ai' && <Button size="sm" variant="ghost"
            data-testid="ai-open-model-setup" onClick={() => setShowAiSettings(true)}><Icon name="settings" size={16}/>AI 设置</Button>}
          <div className="studio-history-actions">
            <ThemePicker/>
            <button type="button" className="icon-btn" title="撤销 (Ctrl+Z)" aria-label="撤销" disabled={creationOpen ? draftBusy || !draft?.past?.length : state.past.length===0} onClick={() => creationOpen ? actions.adjustCraft({kind:"undo"}) : actions.undo()}>
              <Icon name="undo" size={16} />
            </button>
            <button type="button" className="icon-btn" title="重做 (Ctrl+Shift+Z)" aria-label="重做" disabled={creationOpen ? draftBusy || !draft?.future?.length : state.future.length===0} onClick={() => creationOpen ? actions.adjustCraft({kind:"redo"}) : actions.redo()}>
              <Icon name="redo" size={16} />
            </button>
            <button type="button" className="icon-btn" title="保存项目 (Ctrl+S)" aria-label="保存项目" disabled={busy !== null} onClick={() => void actions.saveProject(false)}>
              <Icon name="save" size={16} />
            </button>
          </div>
          {!creationOpen && <button className={'plan-summary tone-' + statusChip.tone} title={statusChip.detail} data-testid="plan-status-chip"
            onClick={() => workflow.fresh ? navigate('quality') : actions.openOverlay('export')}>
            <Icon name={statusChip.tone === 'warn' ? 'alert' : workflow.canExport ? 'check' : 'info'} size={15}/>{statusChip.label}
          </button>}
          {!creationOpen && <Button
            variant={!creationOpen && workflow.canExport ? 'gold' : 'secondary'}
            className="studio-export-btn"
            title={exportHint}
            disabled={creationOpen}
            onClick={() => actions.openOverlay('export')}
            data-testid="open-export-modal"
            data-original-available={workflow.canCopyOriginal}
          >
            <Icon name="download" size={15} /> {workflow.source ? '导出文件' : '导出 DST'}
            {!creationOpen && workflow.canExport ? <span className="studio-export-ready-dot" /> : null}
          </Button>}
        </div>
      </header>

      <main className="studio-main">
        {!creationOpen && (files.dragging || files.loading) && <div className="home-drop">{files.dragging?'松开以预览图案':'正在读取文件…'}</div>}
        {creationOpen ? <CreationWorkspace importFiles={files} onSetup={() => setShowAiSettings(true)} /> : (
          <Suspense fallback={<div className="studio-loading" role="status"><span className="studio-spinner" /> 正在准备画布…</div>}>
            <StudioWorkspace viewMemory={viewMemory} viewSlot={viewSlot} onNoticeSlot={onNoticeSlot} workflow={workflow} destination={destination} onNavigate={navigate}
              onArrive={setDestination} />
          </Suspense>
        )}
      </main>

      <Fade>{showAiSettings ? <ModelSetupDialog onClose={() => setShowAiSettings(false)} /> : null}</Fade>
      <Fade>{shell.overlay === 'export' ? <ExportModal workflow={workflow} onFix={() => navigate(workflow.fixStage)} onClose={actions.closeOverlay} /> : null}</Fade>
      <Fade>{shell.overlay === 'versions' ? <VersionsPanel onClose={() => actions.closeOverlay()} /> : null}</Fade>
      <Fade>{shell.overlay === 'threads' ? <ThreadMatching onBack={actions.closeOverlay} /> : null}</Fade>
      <Fade>{shell.overlay === 'simplify' ? (
        <SimplifyDrawer
          design={project.design}
          embroidery={project.embroidery}
          colorBlocks={project.colorBlocks}
        />
      ) : null}</Fade>
      <Fade>{pendingAdoptSource ? (
        <AdoptPanel source={pendingAdoptSource} onClose={() => actions.closePendingAdopt()} />
      ) : null}</Fade>
    </div>
  );
}
