import { useEffect } from 'react';
import { WorkspaceProvider, useWorkspace } from './state/workspace';
import { LauncherView } from './views/LauncherView';
import { Workbench } from './views/Workbench';
import { Icon } from './components/Icons';
import { Button } from './components/Controls';
import { ErrorBoundary } from './components/ErrorBoundary';

function AppShell(): JSX.Element {
  const state = useWorkspace();
  const {
    ready,
    shell,
    project,
    selectedIds,
    notice,
    recoveryOffer,
    closePromptOpen,
    busy,
    actions,
  } = state;

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const inField = tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(target?.isContentEditable);
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();

      // Any modal / drawer open: only close-confirm Escape is handled globally;
      // modal components own their focus trap and Esc behavior.
      if (document.querySelector('.modal-backdrop, .overlay-backdrop')) {
        if (key === 'escape' && closePromptOpen) {
          event.preventDefault();
          actions.cancelClosePrompt();
        }
        return;
      }
      if (inField) return;

      if (key === 'escape') {
        if (shell.overlay) {
          event.preventDefault();
          actions.closeOverlay();
        } else if (selectedIds.length > 0) {
          event.preventDefault();
          actions.selectObjects([]);
        }
        return;
      }

      // Alt+1/2/3 switch canvas view: shape / thread / stitch line.
      if (event.altKey && ['1', '2', '3'].includes(event.key)) {
        event.preventDefault();
        if (shell.screen !== 'workbench') return;
        const mode = event.key === '1' ? 'shape' : event.key === '2' ? 'thread' : 'stitch';
        window.dispatchEvent(new CustomEvent('aemb:view', { detail: mode }));
        return;
      }

      if (mod) {
        if (key === 's') {
          event.preventDefault();
          void actions.saveProject(event.shiftKey);
        } else if (key === 'z') {
          event.preventDefault();
          if (event.shiftKey) actions.redo();
          else actions.undo();
        } else if (key === 'y') {
          event.preventDefault();
          actions.redo();
        } else if (key === 'o') {
          event.preventDefault();
          void actions.openProject();
        } else if (key === 'n') {
          event.preventDefault();
          void actions.createProject({ name: '未命名设计', widthMm: 120, heightMm: 120 }, false);
        } else if (key === 'e') {
          event.preventDefault();
          if (shell.screen === 'workbench') actions.openOverlay('export');
        } else if (key === 'g' && shell.screen === 'workbench') {
          event.preventDefault();
          if (project.embroidery.objects.length > 0) void actions.digitize();
          else actions.setEmbroideryPanel('craft');
        } else if (shell.screen === 'workbench') {
          if (key === '0') {
            event.preventDefault();
            window.dispatchEvent(new CustomEvent('aemb:zoom', { detail: 'reset' }));
          } else if (event.shiftKey && (key === '=' || key === '+')) {
            event.preventDefault();
            window.dispatchEvent(new CustomEvent('aemb:zoom', { detail: 'in' }));
          } else if (event.shiftKey && key === '-') {
            event.preventDefault();
            window.dispatchEvent(new CustomEvent('aemb:zoom', { detail: 'out' }));
          } else if (key === 'c') {
            event.preventDefault();
            actions.copySelected();
          } else if (key === 'v') {
            event.preventDefault();
            actions.pasteClipboard();
          } else if (key === 'd') {
            event.preventDefault();
            if (state.selectedId) actions.duplicateObject(state.selectedId);
          }
        }
        return;
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [actions, busy, closePromptOpen, project.embroidery.objects.length, project.runtime?.plan, shell, state.selectedId, selectedIds]);

  if (!ready) {
    return (
      <div className="boot-splash">
        <Icon name="needle" size={32} />
        <p>正在准备工作区…</p>
      </div>
    );
  }

  return (
    <div className={`app-shell app-shell--${shell.screen}`}>
      {shell.screen === 'launcher' ? <LauncherView /> : <Workbench />}

      {notice ? (
        <div className={`toast toast--${notice.kind}`} role="status">
          <Icon
            name={
              notice.kind === 'error' || notice.kind === 'warn'
                ? 'alert'
                : notice.kind === 'success'
                  ? 'check'
                  : 'info'
            }
          />
          <span>{notice.text}</span>
          <button type="button" className="toast-close" onClick={() => actions.dismissNotice()} aria-label="关闭提示">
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
                上次退出前存在未保存修改。草稿只保存当前项目结构与一份资产载荷，不含版本和撤销栈；恢复后请确认并保存到 `.aemb` 文件。
              </p>
              <div className="kv"><span>设计对象</span><strong>{recoveryOffer.project.design.objects.length}</strong></div>
              <div className="kv"><span>针迹</span><strong>{recoveryOffer.project.stitches.length}</strong></div>
              <div className="kv"><span>原文件</span><strong className="ellipsis">{recoveryOffer.filePath ?? '尚未保存'}</strong></div>
            </div>
            <footer className="modal-foot">
              <Button variant="gold" onClick={() => actions.restoreRecovery()}>
                <Icon name="refresh" /> 恢复草稿
              </Button>
              <Button variant="ghost" onClick={() => actions.discardRecovery()}>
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
              <Button variant="gold" onClick={() => void actions.confirmCloseSave()} disabled={busy !== null}>
                <Icon name="save" /> 保存并关闭
              </Button>
              <Button variant="danger" onClick={() => actions.confirmCloseDiscard()} disabled={busy !== null}>
                不保存并关闭
              </Button>
              <Button variant="ghost" onClick={() => actions.cancelClosePrompt()} disabled={busy !== null}>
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
        <AppShell />
      </WorkspaceProvider>
    </ErrorBoundary>
  );
}
