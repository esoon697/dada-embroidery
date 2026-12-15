import { useEffect } from 'react';
import type { ViewId } from './shared/contracts';
import { WorkspaceProvider, useWorkspace } from './state/workspace';
import { HomeView } from './views/HomeView';
import { DesignView } from './views/DesignView';
import { DigitizeView } from './views/DigitizeView';
import { EditorView } from './views/EditorView';
import { SimulateView } from './views/SimulateView';
import { MachineSimView } from './views/MachineSimView';
import { ExportView } from './views/ExportView';
import { Icon, type IconName } from './components/Icons';
import { Badge, Button } from './components/Controls';
import { ErrorBoundary } from './components/ErrorBoundary';
import { formatNumber } from './lib/format';

type NavItem = { id: ViewId; label: string; icon: IconName; hint: string };

const NAV: NavItem[] = [
  { id: 'home', label: '工作台', icon: 'home', hint: '项目入口与最近记录' },
  { id: 'design', label: '设计', icon: 'sparkles', hint: 'AI / 导入 / 画布' },
  { id: 'digitize', label: '制版', icon: 'needle', hint: '校验、生成与质检' },
  { id: 'editor', label: '编辑', icon: 'editor', hint: '对象、节点与针法参数' },
  { id: 'simulate', label: '模拟', icon: 'play', hint: '按真实顺序播放' },
  { id: 'machine', label: '机器模拟', icon: 'machine', hint: '机器执行、换线与异常模拟' },
  { id: 'export', label: '导出', icon: 'download', hint: 'DST 与审计报告' },
];

const VIEW_COMPONENTS: Record<ViewId, () => JSX.Element> = {
  home: HomeView,
  design: DesignView,
  digitize: DigitizeView,
  editor: EditorView,
  simulate: SimulateView,
  machine: MachineSimView,
  export: ExportView,
};

function Shell(): JSX.Element {
  const state = useWorkspace();
  const {
    view,
    project,
    filePath,
    dirty,
    notice,
    busy,
    quality,
    run,
    ready,
    appInfo,
    selectedId,
    aiBusy,
    recoveryOffer,
    closePromptOpen,
  } = state;
  const View = VIEW_COMPONENTS[view];

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      const editingView = view === 'design' || view === 'editor';

      // While any modal (recovery, close confirm, image preprocessing) is open, only
      // the close-confirm dialog responds to Escape; canvas shortcuts stay disabled.
      if (document.querySelector('.modal-backdrop')) {
        if (key === 'escape' && closePromptOpen) {
          event.preventDefault();
          state.actions.cancelClosePrompt();
        }
        return;
      }

      if (key === 'escape') {
        if (closePromptOpen) {
          event.preventDefault();
          state.actions.cancelClosePrompt();
        } else if (state.selectedIds.length > 0) {
          event.preventDefault();
          state.actions.selectObjects([]);
        }
        return;
      }

      if (!mod) {
        if (!editingView) return;
        if (key === '+' || key === '=') {
          event.preventDefault();
          window.dispatchEvent(new CustomEvent('aemb:zoom', { detail: 'in' }));
        } else if (key === '-' || key === '_') {
          event.preventDefault();
          window.dispatchEvent(new CustomEvent('aemb:zoom', { detail: 'out' }));
        } else if (key === 'delete' || key === 'backspace') {
          if (state.selectedIds.length === 0) return;
          event.preventDefault();
          if (state.selectedIds.length === 1) state.actions.deleteObject(state.selectedIds[0]!);
          else state.actions.deleteObjects(state.selectedIds);
        } else if (key === 'v') {
          window.dispatchEvent(new CustomEvent('aemb:tool', { detail: 'select' }));
        } else if (key === 'n') {
          window.dispatchEvent(new CustomEvent('aemb:tool', { detail: 'toggle-node' }));
        } else if (key === 'r') {
          window.dispatchEvent(new CustomEvent('aemb:tool', { detail: 'rectangle' }));
        } else if (key === 'e') {
          window.dispatchEvent(new CustomEvent('aemb:tool', { detail: 'ellipse' }));
        } else if (key === 'p') {
          window.dispatchEvent(new CustomEvent('aemb:tool', { detail: 'pen' }));
        } else if (key === 'c') {
          window.dispatchEvent(new CustomEvent('aemb:tool', { detail: 'curve' }));
        } else if (key === 'd') {
          window.dispatchEvent(new CustomEvent('aemb:tool', { detail: 'direction' }));
        }
        return;
      }

      if (key === 's') {
        event.preventDefault();
        void state.actions.saveProject(event.shiftKey);
      } else if (key === 'z') {
        event.preventDefault();
        if (event.shiftKey) state.actions.redo();
        else state.actions.undo();
      } else if (key === 'y') {
        event.preventDefault();
        state.actions.redo();
      } else if (key === 'o') {
        event.preventDefault();
        void state.actions.openProject();
      } else if (key === 'n') {
        event.preventDefault();
        void state.actions.createProject({ name: '未命名设计', widthMm: 120, heightMm: 120 }, false);
      } else if (key === 'e') {
        event.preventDefault();
        state.actions.setView('export');
      } else if (key === 'g') {
        event.preventDefault();
        void state.actions.digitize();
      } else if (key === '0') {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent('aemb:zoom', { detail: 'reset' }));
      } else if (key === '=' || key === '+') {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent('aemb:zoom', { detail: 'in' }));
      } else if (key === '-') {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent('aemb:zoom', { detail: 'out' }));
      } else if (editingView && key === 'c' && !event.shiftKey) {
        event.preventDefault();
        state.actions.copySelected();
      } else if (editingView && key === 'v' && !event.shiftKey) {
        event.preventDefault();
        state.actions.pasteClipboard();
      } else if (editingView && key === 'd') {
        event.preventDefault();
        if (selectedId) state.actions.duplicateObject(selectedId);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [closePromptOpen, selectedId, state.actions, view]);

  const selectedName =
    project.design.objects.find((object) => object.id === selectedId)?.name ??
    (state.selectedIds.length > 1 ? `${state.selectedIds.length} 个对象` : null);
  const currentMode = NAV.find((item) => item.id === view)?.label ?? '工作台';

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">
            <Icon name="needle" size={20} />
          </span>
          <div>
            <strong>AI Embroidery</strong>
            <small>Studio {appInfo?.version ?? '0.1.0'}</small>
          </div>
        </div>
        <nav className="nav">
          {NAV.map((item) => (
            <button
              key={item.id}
              type="button"
              className={view === item.id ? 'nav-item is-active' : 'nav-item'}
              onClick={() => state.actions.setView(item.id)}
              title={item.hint}
            >
              <Icon name={item.icon} />
              <span>{item.label}</span>
              {item.id === 'simulate' && project.stitches.length > 0 ? (
                <span className="nav-dot" aria-hidden />
              ) : null}
            </button>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div className={`engine-chip ${run ? 'is-live' : ''}`}>
            <span className={`dot ${run ? 'dot--ok' : 'dot--idle'}`} />
            <div>
              <strong>{run?.engineId ?? 'builtin-digitizer'}</strong>
              <small>{run ? `v${run.engineVersion}` : '待运行'}</small>
            </div>
          </div>
          <div className={`ai-chip ${appInfo?.aiConfigured ? 'is-live' : ''}`}>
            <Icon name="sparkles" size={14} />
            <span>{aiBusy ? 'AI 生成中…' : appInfo?.aiConfigured ? appInfo.aiModel ?? 'AI 已配置' : 'AI 合成演示'}</span>
          </div>
        </div>
      </aside>

      <header className="topbar">
        <div className="topbar-title">
          <span className="project-name">{project.design.metadata.name}</span>
          {dirty ? <span className="dirty-dot" title="有未保存修改" /> : null}
          <span className="topbar-mode">当前：{currentMode}模式</span>
          <span className="project-path ellipsis">{filePath ?? '未保存'}</span>
        </div>
        <div className="topbar-actions">
          <Button size="sm" variant="ghost" onClick={() => state.actions.undo()} disabled={state.past.length === 0} title="撤销 Ctrl+Z">
            <Icon name="undo" />
          </Button>
          <Button size="sm" variant="ghost" onClick={() => state.actions.redo()} disabled={state.future.length === 0} title="重做 Ctrl+Shift+Z">
            <Icon name="redo" />
          </Button>
          <span className="topbar-sep" />
          <Button size="sm" variant="ghost" onClick={() => state.actions.openProject()} disabled={busy !== null} title="打开 Ctrl+O">
            <Icon name="folder" />
          </Button>
          <Button size="sm" variant="secondary" onClick={() => state.actions.saveProject(false)} disabled={busy !== null} title="保存 Ctrl+S">
            <Icon name="save" /> 保存
          </Button>
          <Button size="sm" variant="gold" onClick={() => state.actions.saveProject(true)} disabled={busy !== null}>
            另存为
          </Button>
          <Button size="sm" variant="secondary" onClick={() => state.actions.setView('export')} disabled={busy !== null} title="导出（Ctrl+E）">
            <Icon name="download" /> 导出
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void state.actions.closeProject()} disabled={busy !== null} title="关闭当前项目">
            关闭项目
          </Button>
        </div>
      </header>

      <main className="main">
        {ready ? <View /> : (
          <div className="boot-splash">
            <Icon name="needle" size={32} />
            <p>正在准备工作区…</p>
          </div>
        )}
      </main>

      <footer className="statusbar">
        <div className="status-group">
          <span className={`dot ${project.stitches.length > 0 ? 'dot--ok' : 'dot--idle'}`} />
          <span>{formatNumber(project.stitches.length)} 针</span>
          <span className="status-sep" />
          <span>{formatNumber(project.colorBlocks.length)} 色块</span>
          <span className="status-sep" />
          <span>{project.design.objects.length} 对象</span>
        </div>
        <div className="status-group">
          {selectedName ? <span className="ellipsis">选中：{selectedName}</span> : <span className="muted">未选中对象</span>}
          <span className="status-sep" />
          {quality ? (
            <Badge tone={quality.passed ? 'ok' : 'warn'}>质检 {quality.score}</Badge>
          ) : (
            <span className="muted">未质检</span>
          )}
          {busy ? <span className="busy-pill">{busy === 'digitize' ? '制版中' : busy === 'save' ? '保存中' : busy === 'open' ? '打开中' : '导入中'}</span> : null}
        </div>
      </footer>

      {notice ? (
        <div className={`toast toast--${notice.kind}`} role="status">
          <Icon name={notice.kind === 'error' ? 'alert' : notice.kind === 'warn' ? 'alert' : notice.kind === 'success' ? 'check' : 'info'} />
          <span>{notice.text}</span>
          <button type="button" className="toast-close" onClick={() => state.actions.dismissNotice()} aria-label="关闭提示">
            <Icon name="cross" size={13} />
          </button>
        </div>
      ) : null}

      {recoveryOffer ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="恢复自动保存草稿">
          <div className="modal modal--compact">
            <header className="modal-head">
              <div>
                <h3>发现未保存的自动恢复草稿</h3>
                <p>
                  「{recoveryOffer.name}」 · {new Date(recoveryOffer.savedAt).toLocaleString('zh-CN')}
                </p>
              </div>
            </header>
            <div className="modal-body">
              <p className="muted">
                上次退出前存在未保存修改。恢复后项目会标记为未保存，请确认内容并保存到 `.aemb` 文件。
              </p>
              <div className="kv"><span>设计对象</span><strong>{recoveryOffer.project.design.objects.length}</strong></div>
              <div className="kv"><span>针迹</span><strong>{recoveryOffer.project.stitches.length}</strong></div>
              <div className="kv"><span>原文件</span><strong className="ellipsis">{recoveryOffer.filePath ?? '尚未保存'}</strong></div>
            </div>
            <footer className="modal-foot">
              <Button variant="gold" onClick={() => state.actions.restoreRecovery()}>
                <Icon name="refresh" /> 恢复草稿
              </Button>
              <Button variant="ghost" onClick={() => state.actions.discardRecovery()}>
                丢弃草稿
              </Button>
            </footer>
          </div>
        </div>
      ) : null}

      {closePromptOpen ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="关闭应用">
          <div className="modal modal--compact">
            <header className="modal-head">
              <div>
                <h3>项目有未保存修改</h3>
                <p>关闭应用前要保存当前项目吗？</p>
              </div>
            </header>
            <div className="modal-body">
              <p className="muted">选择“保存并关闭”会打开保存对话框；“不保存并关闭”会丢弃这些修改并清理自动恢复草稿。</p>
            </div>
            <footer className="modal-foot">
              <Button variant="gold" onClick={() => void state.actions.confirmCloseSave()} disabled={busy !== null}>
                <Icon name="save" /> 保存并关闭
              </Button>
              <Button variant="danger" onClick={() => state.actions.confirmCloseDiscard()} disabled={busy !== null}>
                不保存并关闭
              </Button>
              <Button variant="ghost" onClick={() => state.actions.cancelClosePrompt()} disabled={busy !== null}>
                取消
              </Button>
            </footer>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function App(): JSX.Element {
  return (
    <ErrorBoundary>
      <WorkspaceProvider>
        <Shell />
      </WorkspaceProvider>
    </ErrorBoundary>
  );
}
