import { createContext, Fragment, useContext, useLayoutEffect, useReducer, useRef, type ReactElement } from 'react';
import { createPortal, flushSync } from 'react-dom';

const Leaving = createContext(false);
export const useLeaving = () => useContext(Leaving);

/** Keep the last child just long enough for its opacity transition. The wrapper has no layout box. */
export function Fade({ children, portal }: {
  children: ReactElement | null | false;
  portal?: HTMLElement;
}): JSX.Element | null {
  const slot = useRef<HTMLDivElement>(null);
  const last = useRef<ReactElement | null>(null);
  const session = useRef(0);
  const [, refresh] = useReducer(n => n + 1, 0);
  const open = !!children;
  // Give stateful dialogs a fresh form on rapid reopening. Plain menu and
  // list elements can reverse their in-flight transition on the same node.
  const child = !children ? last.current : typeof children.type === 'string'
    ? children : <Fragment key={session.current}>{children}</Fragment>;

  useLayoutEffect(() => {
    if (open) last.current = child;
  });
  useLayoutEffect(() => {
    if (open || !last.current) return;
    session.current++;
    let cancelled = false;
    const finish = () => {
      if (cancelled) return;
      last.current = null;
      refresh();
    };
    const fade = slot.current?.firstElementChild?.getAnimations()
      .find(a => a instanceof CSSTransition && a.transitionProperty === 'opacity');
    if (fade) void fade.finished.then(finish, finish);
    else finish();
    return () => { cancelled = true; };
  }, [open]);

  if (!child) return null;
  const content = (
    <Leaving.Provider value={!open}>
      <div ref={slot} className="fade-slot" {...(!open && { inert: '', 'aria-hidden': true })}>
        {child}
      </div>
    </Leaving.Provider>
  );
  return portal ? createPortal(content, portal) : content;
}

type TabRegion = 'inspector' | 'rail' | 'view' | 'creation' | 'preview' | 'edit' | 'issues';
let running: ViewTransition | undefined;

/** Snapshot only the switching pane. No duplicate editors, effects or focusable controls. */
export function switchTab(region: TabRegion, update: () => void): void {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (!document.startViewTransition || reduced.matches || document.hidden) {
    update();
    return;
  }
  running?.skipTransition();
  const root = document.documentElement;
  root.dataset.switching = region;
  delete root.dataset.live;
  const transition = document.startViewTransition(() => {
    // Release the incoming pane from capture so hit testing, scrolling and canvas
    // gestures work even on the first frame of the crossfade.
    if (running === transition) root.dataset.live = '';
    flushSync(update);
  });
  running = transition;
  // A new interaction always wins, including a drag or wheel gesture on the canvas.
  const controller = new AbortController();
  const skip = () => transition.skipTransition();
  const options = { capture: true, signal: controller.signal };
  for (const type of ['pointerdown', 'keydown', 'wheel', 'resize']) window.addEventListener(type, skip, options);
  reduced.addEventListener('change', skip, options);
  const cleanup = () => {
    controller.abort();
    if (running !== transition) return;
    running = undefined;
    delete root.dataset.switching;
    delete root.dataset.live;
  };
  void transition.ready.catch(() => { /* An interrupted transition still runs its update. */ });
  void transition.finished.then(cleanup, cleanup);
}
