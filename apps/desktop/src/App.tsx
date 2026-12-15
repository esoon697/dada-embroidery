import { useEffect } from 'react';
import type { ViewId } from './shared/contracts';
import { WorkspaceProvider, useWorkspace } from './state/workspace';
import { HomeView } from './views/HomeView';
import { DesignView } from './views/DesignView';
import { DigitizeView } from './views/DigitizeView';
import { EditorView } from './views/EditorView';
import { SimulateView } from './views/SimulateView';
import { ExportView } from './views/ExportView';
import { Icon, type IconName } from './components/Icons';
import { Badge, Button } from './components/Controls';
import { formatNumber } from './lib/format';

type NavItem = { id: ViewId; label: string; icon: IconName; hint: string };

const NAV: NavItem[] = [
  { id: 'home', label: '工作台', icon: 'home', hint: '项目入口与最近记录' },
  { id: 'design', label: '设计', icon: 'sparkles', hint: 'AI / 导入 / 画布' },
  { id: 'digitize', label: '制版', icon: 'needle', hint: '校验、生成与质检' },
  { id: 'editor', label: '编辑', icon: 'editor', hint: '对象、节点与针法参数' },
  { id: 'simulate', label: '模拟', icon: 'play', hint: '按真实顺序播放' },
  { id: 'export', label: '导出', icon: 'download', hint: 'DST 与审计报告' },
];

const VIEW_COMPONENTS: Record<ViewId, () => JSX.Element> = {
  home: HomeView,
  design: DesignView,
  digitize: DigitizeView,
  editor: EditorView,
  simulate: SimulateView,
  export: ExportView,
};

function Shell(): JSX.Element {
  const state = useWorkspace();
  const { view, project, filePath, dirty, notice, busy, quality, run, ready, appInfo, selectedId, aiBusy } = state;
  const View = VIEW_COMPONENTS[view];

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
      const mod = event.ctrlKey || event.metaKey;
      if (!mod) return;
      const key = event.key.toLowerCase();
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
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [state.actions]);

  const selectedName = project.design.objects.find((object) => object.id === selectedId)?.name ?? null;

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
    </div>
  );
}

export function App(): JSX.Element {
  return (
    <WorkspaceProvider>
      <Shell />
    </WorkspaceProvider>
  );
}
