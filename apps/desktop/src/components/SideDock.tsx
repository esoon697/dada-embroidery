import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Icon, type IconName } from './Icons';

export type DockTab = {
  id: string;
  label: string;
  icon: IconName;
  title?: string;
};

type DockConfig = {
  width: number;
  pinned: boolean;
  open: boolean;
};

type Props = {
  side: 'left' | 'right';
  storageKey: string;
  defaultWidth: number;
  defaultOpen?: boolean;
  defaultPinned?: boolean;
  tabs: DockTab[];
  activeTab: string;
  onTabChange: (id: string) => void;
  children: ReactNode;
};

const RAIL_WIDTH = 44;
const HOVER_DELAY_MS = 200;
const CLOSE_DELAY_MS = 180;
const MIN_WIDTH = 236;
const MAX_WIDTH = 470;

function loadConfig(key: string, defaultWidth: number, defaultOpen: boolean, defaultPinned: boolean): DockConfig {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return { width: defaultWidth, pinned: defaultPinned, open: defaultOpen };
    const parsed = JSON.parse(raw) as Partial<DockConfig>;
    return {
      width: Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Number(parsed.width) || defaultWidth)),
      pinned: Boolean(parsed.pinned),
      open: Boolean(parsed.open),
    };
  } catch {
    return { width: defaultWidth, pinned: defaultPinned, open: defaultOpen };
  }
}

/**
 * Collapsible, resizable, pinnable side dock for the editor workspace.
 *
 * - Pinned: always expanded at the remembered width.
 * - User-opened (rail click): expanded until the user collapses it.
 * - Hover: temporary expansion after a short delay, suppressed while typing,
 *   resizing, scrolling, or focus remains inside the dock.
 */
export function SideDock({
  side,
  storageKey,
  defaultWidth,
  defaultOpen = true,
  defaultPinned = true,
  tabs,
  activeTab,
  onTabChange,
  children,
}: Props): JSX.Element {
  const [config, setConfig] = useState<DockConfig>(() =>
    loadConfig(storageKey, defaultWidth, defaultOpen, defaultPinned),
  );
  const [hovering, setHovering] = useState(false);
  const [resizing, setResizing] = useState(false);
  const rootRef = useRef<HTMLElement | null>(null);
  const hoverTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);
  const resizingRef = useRef(false);
  const dragActiveRef = useRef(false);
  const lastWheelAt = useRef(0);
  const expanded = config.pinned || config.open || hovering;

  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(config));
    } catch {
      // Persisted layout is a convenience; the editor still works without storage.
    }
  }, [config, storageKey]);

  useEffect(
    () => () => {
      if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    },
    [],
  );

  const clearTimers = useCallback(() => {
    if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    hoverTimer.current = null;
    closeTimer.current = null;
  }, []);

  const shouldHoldOpen = useCallback((): boolean => {
    const root = rootRef.current;
    if (!root) return false;
    if (resizingRef.current || dragActiveRef.current) return true;
    if (root.contains(document.activeElement)) return true;
    if (Date.now() - lastWheelAt.current < 500) return true;
    return false;
  }, []);

  const scheduleHoverClose = useCallback(() => {
    if (config.pinned || config.open) return;
    if (hoverTimer.current !== null) {
      window.clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
    }
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      if (shouldHoldOpen()) {
        scheduleHoverClose();
        return;
      }
      setHovering(false);
    }, CLOSE_DELAY_MS);
  }, [config.open, config.pinned, shouldHoldOpen]);

  const handlePointerEnter = (): void => {
    if (expanded) return;
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => {
      hoverTimer.current = null;
      setHovering(true);
    }, HOVER_DELAY_MS);
  };

  const handlePointerLeave = (): void => {
    if (hoverTimer.current !== null) {
      window.clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
    }
    if (hovering || expanded) scheduleHoverClose();
  };

  const collapse = (): void => {
    clearTimers();
    setHovering(false);
    setConfig((prev) => ({ ...prev, pinned: false, open: false }));
  };

  const togglePinned = (): void => {
    clearTimers();
    setHovering(false);
    setConfig((prev) =>
      prev.pinned
        ? { ...prev, pinned: false, open: false }
        : { ...prev, pinned: true, open: true },
    );
  };

  const openTab = (tabId: string): void => {
    clearTimers();
    setHovering(false);
    onTabChange(tabId);
    setConfig((prev) => ({ ...prev, open: true }));
  };

  const startResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    clearTimers();
    resizingRef.current = true;
    setResizing(true);
    const startX = event.clientX;
    const startWidth = config.width;
    const onMove = (moveEvent: PointerEvent): void => {
      const delta = side === 'left' ? moveEvent.clientX - startX : startX - moveEvent.clientX;
      const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + delta));
      setConfig((prev) => ({ ...prev, width: Math.round(width) }));
    };
    const onUp = (): void => {
      resizingRef.current = false;
      setResizing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <aside
      ref={rootRef}
      className={[
        'side-dock',
        `side-dock--${side}`,
        expanded ? 'is-expanded' : 'is-collapsed',
        hovering && !config.pinned && !config.open ? 'is-hover-preview' : '',
        resizing ? 'is-resizing' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={{ width: expanded ? config.width : RAIL_WIDTH }}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onFocusCapture={() => {
        if (closeTimer.current !== null) {
          window.clearTimeout(closeTimer.current);
          closeTimer.current = null;
        }
      }}
      onBlurCapture={(event) => {
        const next = event.relatedTarget as Node | null;
        if (!next || !rootRef.current?.contains(next)) scheduleHoverClose();
      }}
      onWheelCapture={() => {
        lastWheelAt.current = Date.now();
        if (closeTimer.current !== null) {
          window.clearTimeout(closeTimer.current);
          closeTimer.current = null;
        }
      }}
      onDragStartCapture={() => {
        dragActiveRef.current = true;
        if (closeTimer.current !== null) {
          window.clearTimeout(closeTimer.current);
          closeTimer.current = null;
        }
      }}
      onDragEndCapture={() => {
        dragActiveRef.current = false;
        scheduleHoverClose();
      }}
    >
      {expanded ? (
        <div className="dock-panel">
          <header className="dock-head">
            <div className="dock-tabs" role="tablist" aria-label={side === 'left' ? '左侧面板' : '右侧面板'}>
              {tabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={tab.id === activeTab}
                  className={tab.id === activeTab ? 'dock-tab is-active' : 'dock-tab'}
                  title={tab.title ?? tab.label}
                  onClick={() => onTabChange(tab.id)}
                >
                  <Icon name={tab.icon} size={13} />
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>
            <div className="dock-controls">
              <button
                type="button"
                className={config.pinned ? 'dock-control is-active' : 'dock-control'}
                title={config.pinned ? '取消固定（收起为图标条）' : '固定面板'}
                aria-label={config.pinned ? '取消固定面板' : '固定面板'}
                onClick={togglePinned}
              >
                <Icon name={config.pinned ? 'pin' : 'pinOff'} size={15} />
              </button>
              <button
                type="button"
                className="dock-control"
                title="折叠为图标条"
                aria-label="折叠面板"
                onClick={collapse}
              >
                <Icon name={side === 'left' ? 'chevronLeft' : 'chevronRight'} size={15} />
              </button>
            </div>
          </header>
          <div className="dock-body">{children}</div>
        </div>
      ) : (
        <nav className="dock-rail" aria-label={side === 'left' ? '左面板图标条' : '右面板图标条'}>
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={tab.id === activeTab ? 'rail-btn is-active' : 'rail-btn'}
              title={`${tab.title ?? tab.label}（悬停预览，点击固定打开）`}
              aria-label={tab.title ?? tab.label}
              onClick={() => openTab(tab.id)}
            >
              <Icon name={tab.icon} size={17} />
              <span>{tab.label}</span>
            </button>
          ))}
          <div className="rail-spacer" />
          <span className="rail-hint" title="折叠面板：悬停 200ms 临时展开，点击图标固定打开">…</span>
        </nav>
      )}
      {expanded ? (
        <div
          className="dock-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整面板宽度"
          title="拖动调整面板宽度"
          onPointerDown={startResize}
        />
      ) : null}
    </aside>
  );
}
