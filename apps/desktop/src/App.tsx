import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { WorkspaceProvider, useWorkspace } from './state/workspace';
import { canvasSaveWarning, pendingImports } from './state/pendingImports';
import { LauncherView, HelpDialog } from './views/LauncherView';
import { Icon } from './components/Icons';
import { Button } from './components/Controls';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Fade } from './components/Motion';

const Workbench = lazy(() => import('./views/Workbench').then(module => ({ default: module.Workbench })));

function AppShell(): JSX.Element {
  const state = useWorkspace();
  const [help, setHelp] = useState(false);
  const [noticeSlot, setNoticeSlot] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const open = () => setHelp(true);
    window.addEventListener('aemb:help', open);
    return () => window.removeEventListener('aemb:help', open);
  }, []);
  useEffect(() => {
    const focus = (dialog: HTMLElement) => {
      const previous = document.activeElement;
      const controls = () => Array.from(dialog.querySelectorAll<HTMLElement>(
        'button:enabled, input:enabled, textarea:enabled, select:enabled, summary, [tabindex="0"]'
      )).filter(el => el.getClientRects().length > 0);
      if (!dialog.contains(previous)) {
        (dialog.querySelector<HTMLElement>('[data-autofocus]:enabled') ?? controls()[0])?.focus({ preventScroll: true });
      }
      const cycle = (event: KeyboardEvent) => {
        if (event.key === 'Escape' && dialog.matches('[data-testid="help-dialog"]')) setHelp(false);
        if (event.key !== 'Tab') return;
        const items = controls();
        const index = items.indexOf(document.activeElement as HTMLElement);
        if (index < 0 || (event.shiftKey ? index === 0 : index === items.length - 1)) {
          event.preventDefault();
          items[event.shiftKey ? items.length - 1 : 0]?.focus();
        }
      };
      window.addEventListener('keydown', cycle);
      return () => {
        window.removeEventListener('keydown', cycle);
        if (previous instanceof HTMLElement && previous.isConnected) previous.focus({preventScroll: true});
      };
    };
    let active: HTMLElement | undefined;
    let clean: (() => void) | undefined;
    const update = () => {
      const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"]:not([inert] *)');
      const current = dialogs[dialogs.length - 1];
      if (current === active) return;
      clean?.();
      active = current;
      clean = current ? focus(current) : undefined;
    };
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['inert'] });
    update();
    return () => { observer.disconnect(); clean?.(); };
  }, []);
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
      if (document.querySelector('[role=dialog]:not([inert] *)')) {
        if (key === 'escape' && closePromptOpen) {
          event.preventDefault();
          actions.cancelClosePrompt();
        }
        return;
      }
      if (inField) return;
      if (shell.screen === 'launcher' || shell.creationOpen) {
        // Keep image creation separate from shortcuts that mutate the underlying canvas.
        if (mod && ['z', 'y', 'g', 'e', 'd', '0', '+', '-', '='].includes(key)) event.preventDefault();
        if (!mod || !['s', 'o', 'n'].includes(key)) return;
      }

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

  const toast = <Fade>{notice && (
    <div key={notice.id} className={`toast toast--${notice.kind}`} role="status">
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
  )}</Fade>;
  const dialogOpen = shell.overlay || state.pendingAdoptSource || recoveryOffer || closePromptOpen || help;
  const pending = closePromptOpen ? pendingImports(state) : [];
  const preview = pending.find(item => item.id === state.importDraft.activeId) ?? pending[0];

  return (
    <div className={`app-shell app-shell--${shell.screen}`}>
      {shell.screen === 'launcher' ? <LauncherView /> : (
        <Suspense fallback={<div className="boot-splash" role="status">正在打开工作台…</div>}>
          <Workbench key={state.projectEpoch} onNoticeSlot={setNoticeSlot} />
        </Suspense>
      )}

      <Fade>{help && <HelpDialog onClose={() => setHelp(false)} />}</Fade>
      {noticeSlot && !dialogOpen ? createPortal(toast, noticeSlot) : toast}

      <Fade>{recoveryOffer ? (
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
                上次退出前有未保存的修改。草稿保留作品和素材，不包含版本历史和撤销记录。恢复后请另存为 .aemb 项目。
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
      ) : null}</Fade>

      <Fade>{closePromptOpen ? (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="关闭应用">
          <div className="modal modal--compact">
            <header className="modal-head">
              <div>
                <h3>{preview ? '还有预览未加入画布' : '项目有未保存修改'}</h3>
                <p>{preview ? canvasSaveWarning(project, pending) : '关闭应用前要保存当前项目吗？'}</p>
              </div>
            </header>
            <div className="modal-body">
              <p className="muted">{preview
                ? '关闭应用会丢弃这些预览。要保留预览中的图案，请返回处理，加入画布后再保存。'
                : '选择“不保存并关闭”会丢弃修改并清理自动恢复草稿。'}</p>
            </div>
            <footer className="modal-foot">
              <Button variant="gold" onClick={() => void actions.confirmCloseSave()} disabled={busy !== null}>
                <Icon name="save" /> {preview ? '仅保存画布并关闭' : '保存并关闭'}
              </Button>
              <Button variant="danger" onClick={() => actions.confirmCloseDiscard()} disabled={busy !== null}>
                {preview ? '丢弃并关闭' : '不保存并关闭'}
              </Button>
              <Button variant="ghost" data-autofocus={preview ? true : undefined} disabled={busy === 'save'} onClick={() => {
                actions.cancelClosePrompt();
                if (preview) {
                  actions.selectImportItem(preview.id);
                  actions.openCreation('import');
                }
              }}>
                {preview ? '返回处理' : '取消'}
              </Button>
            </footer>
          </div>
        </div>
      ) : null}</Fade>
    </div>
  );
}

type SaveRequest = { name: string; saveAs: boolean; finish: (value: string | null) => void };

function SaveNameDialog({ request }: { request: SaveRequest }) {
  const [name, setName] = useState(request.name);
  const title = request.saveAs ? '项目另存为' : '保存项目';
  return <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={title}
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.stopPropagation();
        request.finish(null);
      }
    }}>
    <form className="modal modal--compact" onSubmit={event => {
      event.preventDefault();
      if (name.trim()) request.finish(name.trim());
    }}>
      <header className="modal-head"><h3>{title}</h3></header>
      <div className="modal-body">
        <label className="save-name-field">项目名称
          <input className="input" data-autofocus data-testid="save-project-name" value={name}
            placeholder="输入项目名称" maxLength={80} required onFocus={event=>event.target.select()}
            onChange={event=>setName(event.target.value)} />
        </label>
      </div>
      <footer className="modal-foot">
        <Button variant="ghost" onClick={()=>request.finish(null)}>取消</Button>
        <Button type="submit" variant="gold" disabled={!name.trim()} data-testid="confirm-save-name">
          {request.saveAs ? '另存为' : '保存'}
        </Button>
      </footer>
    </form>
  </div>;
}

export function App(): JSX.Element {
  const [request, setRequest] = useState<SaveRequest>();
  const requestSaveName = useCallback((name: string, saveAs: boolean) =>
    new Promise<string | null>(resolve => setRequest({name, saveAs, finish: value => {
      setRequest(undefined);
      resolve(value);
    }})), []);
  return (
    <ErrorBoundary>
      <WorkspaceProvider requestSaveName={requestSaveName}>
        <AppShell />
        {request && <SaveNameDialog request={request}/>}
      </WorkspaceProvider>
    </ErrorBoundary>
  );
}
