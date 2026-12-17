import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  PLAYBACK_BASE_DURATION_MS,
  advancePlaybackCursor,
  computeStitchMetrics,
  objectBounds,
  type PathObject,
  type StitchType,
} from '@aemb/core';
import { useWorkspace } from '../state/workspace';
import { DesignCanvas, type CanvasTool } from '../components/DesignCanvas';
import { Badge, Button, EmptyState } from '../components/Controls';
import { Icon, type IconName } from '../components/Icons';
import { formatNumber, threadHex } from '../lib/format';
import { deriveStitchStops } from '../lib/stitchOverlay';
import { supportedStitchTypes } from '../application/EngineCapabilityService';
import { issueCounts, presentIssues, type IssueCategory, type PresentedIssue } from '../application/ValidationPresentation';
import { previewArtworkCommit } from '../application/ArtworkCommitService';
import type { EmbroideryPanel } from '../state/shellSlice';
import type { ArtworkSource } from '../state/artworkTypes';
import {
  artworkSourceLabel,
  candidateKindLabel,
  hasPendingSourceChanges,
  previewUrlOfSource,
} from '../state/artworkTypes';
import { ArtworkSourceCanvas, type SourceViewMode } from '../components/artwork/ArtworkSourceCanvas';
import { AdoptPanel } from '../components/artwork/AdoptPanel';
import { AiConversation, PatternInspector, SourceInspector } from '../components/artwork/ArtworkInspector';
import { StitchParamsPanel, CraftPanel, IssuesPanel } from '../components/embroidery/EmbroideryPanels';
import { StitchEditPanel } from '../components/embroidery/StitchEditPanel';

const STITCH_LABELS: Record<StitchType, string> = {
  tatami: '榻榻米',
  fill: '填充',
  satin: '缎面',
  running: '平针',
};

type StudioView = 'shape' | 'thread' | 'stitch';
type LeftTab = 'objects' | 'sources' | 'sequence' | 'threads';
type StudioTool = 'select' | 'node' | 'rectangle' | 'ellipse' | 'pen' | 'curve' | 'direction';

const TOOL_BUTTONS: Array<{ id: Exclude<StudioTool, 'direction'>; icon: IconName; label: string; title: string }> = [
  { id: 'select', icon: 'cursor', label: '选择', title: '选择 / 移动对象 (V)' },
  { id: 'node', icon: 'nodes', label: '节点', title: '节点编辑 (N)：拖动节点，双击路径段加节点，双击节点删除' },
  { id: 'rectangle', icon: 'rect', label: '矩形', title: '矩形 (R)：按住拖动绘制' },
  { id: 'ellipse', icon: 'ellipse', label: '椭圆', title: '椭圆 (E)：按住拖动绘制' },
  { id: 'pen', icon: 'pen', label: '钢笔', title: '钢笔 (P)：单击加锚点，双击 / Enter / 点击起点闭合' },
  { id: 'curve', icon: 'curve', label: '曲线笔', title: '曲线笔 (C)：单击锚点生成平滑闭合曲线' },
];

const VIEW_OPTIONS: Array<{ id: StudioView; label: string; icon: IconName; title: string }> = [
  { id: 'shape', label: '形状', icon: 'layers', title: '形状视图：编辑几何、对象颜色与默认外观' },
  { id: 'thread', label: '绣线', icon: 'grid', title: '绣线视图：按刺绣绣线颜色查看并编辑对象' },
  { id: 'stitch', label: '针迹线', icon: 'needle', title: '针迹线视图：查看当前针迹计划并直接回放' },
];

function SourceThumb({ source }: { source: ArtworkSource }): JSX.Element {
  const url = previewUrlOfSource(source);
  if (url) return <img src={url} alt="" className="studio-source-thumb-img" draggable={false} />;
  return <Icon name={source.kind === 'ai' ? 'sparkles' : source.kind === 'reference' ? 'pin' : 'image'} size={18} />;
}

function sourceStatusText(source: ArtworkSource): string {
  if (source.role === 'reference') return '参考图 · 不制版';
  if (source.status === 'processing') return '处理中…';
  if (source.status === 'error') return '处理失败 · 可重试';
  if (source.adopted && hasPendingSourceChanges(source)) return '有更新未采用';
  if (source.adopted) return `已加入画布 r${source.adopted.revision}`;
  if (source.machineDocumentId && !source.candidate) return '原始针迹 · 待转换';
  return source.candidate ? '候选就绪 · 待使用' : '尚无候选';
}

export function StudioWorkspace(): JSX.Element {
  const state = useWorkspace();
  const {
    project,
    planStatus,
    currentQuality,
    qualityBusy,
    activeJob,
    actions,
    focusedStitchIndex,
    selectedStitchIds,
    artworkSources,
    activeSourceId,
    activeSource,
    aiMessages,
  } = state;
  const stitches = project.stitches;
  const total = stitches.length;
  const hasStitches = total > 0;
  const designObjects = project.design.objects;
  const hasPattern = designObjects.length > 0;
  const planKey = planStatus.plan ? `${planStatus.plan.id}:${planStatus.plan.inputDigest}:${total}` : 'none';
  const panel: EmbroideryPanel = state.shell.embroideryPanel;

  const [viewMode, setViewMode] = useState<StudioView>('shape');
  const [canvasTool, setCanvasTool] = useState<StudioTool>('select');
  const [objectZoom, setObjectZoom] = useState(1);
  const [showGrid, setShowGrid] = useState(true);
  const [cursor, setCursor] = useState(() => total);
  const [status, setStatus] = useState<'idle' | 'playing' | 'paused' | 'stopped' | 'completed'>('idle');
  const [speed, setSpeed] = useState<'0.5' | '1' | '2' | '4' | '8' | '16'>('1');
  const [leftTab, setLeftTab] = useState<LeftTab>('objects');
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [sourceView, setSourceView] = useState<SourceViewMode>('result');
  const [adoptSourceId, setAdoptSourceId] = useState<string | null>(null);
  const [aiComposerOpen, setAiComposerOpen] = useState(false);

  const floatRef = useRef(0);
  const cursorRef = useRef(0);
  const quickbarStageRef = useRef<HTMLDivElement | null>(null);
  const quickbarRef = useRef<HTMLDivElement | null>(null);
  const [quickbarPosition, setQuickbarPosition] = useState<{ left: number; top: number } | null>(null);
  const lastPlanKeyRef = useRef<string | null>(null);
  const pendingShowStitchRef = useRef(false);
  const returnToShapeAfterPlayRef = useRef(false);
  const lastAutoUpdateRef = useRef('');
  const canPlay = hasStitches && planStatus.fresh;
  const canScrub = hasStitches && planStatus.fresh;
  const staleLocked = Boolean(planStatus.plan && !planStatus.fresh);
  const selectedId = state.selectedId;
  const selectedDesign = designObjects.find((object) => object.id === selectedId) ?? null;
  const selectedPath = selectedDesign?.type === 'path' ? (selectedDesign as PathObject) : null;
  const selectedEmb = selectedDesign
    ? project.embroidery.objects.find((item) => item.designObjectId === selectedDesign.id) ?? null
    : null;
  const engineTypes = useMemo(() => supportedStitchTypes(state.appInfo?.engine ?? null), [state.appInfo?.engine]);
  const adoptSource = adoptSourceId ? artworkSources.find((source) => source.id === adoptSourceId) ?? null : null;
  const productionSources = useMemo(
    () => artworkSources.filter((source) => source.role === 'production').slice().reverse(),
    [artworkSources],
  );
  const patternObjects = useMemo(() => [...designObjects].sort((a, b) => b.zOrder - a.zOrder), [designObjects]);
  const sequenceRows = useMemo(
    () =>
      [...project.embroidery.objects]
        .sort((a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id))
        .map((embroidery) => ({
          embroidery,
          design: designObjects.find((object) => object.id === embroidery.designObjectId) ?? null,
        })),
    [designObjects, project.embroidery.objects],
  );
  const threadUsage = useMemo(() => {
    const countsByThread = new Map<string, number>();
    for (const item of project.embroidery.objects) countsByThread.set(item.threadColorId, (countsByThread.get(item.threadColorId) ?? 0) + 1);
    return countsByThread;
  }, [project.embroidery.objects]);

  const issues = useMemo(
    () => presentIssues(project, currentQuality, state.validation),
    [project, currentQuality, state.validation],
  );
  const counts = useMemo(() => issueCounts(issues), [issues]);
  const issueMarkers = useMemo(
    () =>
      issues
        .filter((issue) => issue.stitchIndex !== undefined)
        .slice(0, 16)
        .map((issue, index) => ({
          stitchIndex: issue.stitchIndex!,
          label: String(index + 1),
          severity: issue.severity === 'warn' ? ('warn' as const) : ('fail' as const),
        })),
    [issues],
  );
  const metrics = useMemo(() => computeStitchMetrics(stitches, project.colorBlocks), [stitches, project.colorBlocks]);
  const clock = useMemo(
    () => ({ baseDurationMs: PLAYBACK_BASE_DURATION_MS, speed: Number(speed), totalStitches: total }),
    [speed, total],
  );
  const progress = total > 0 ? cursor / total : 0;
  const stops = useMemo(() => deriveStitchStops(project), [project.colorBlocks, project.stitches]);
  const activeJobDigitize = activeJob?.kind === 'digitize';
  const stitchEditingEnabled =
    viewMode === 'stitch' &&
    hasStitches &&
    planStatus.fresh &&
    status !== 'playing' &&
    cursor >= total &&
    !activeJobDigitize &&
    Boolean(project.stitchEditing);
  const failedChecks = currentQuality?.checks.filter((check) => check.status === 'fail').length ?? 0;
  const planCtaState: 'missing' | 'stale' | 'running' | 'fresh' = activeJobDigitize
    ? 'running'
    : !project.embroidery.objects.length
      ? 'missing'
      : !planStatus.fresh
        ? 'stale'
        : 'fresh';

  const setCursorValue = useCallback((value: number): void => {
    const clamped = Math.max(0, Math.min(total, Math.round(value)));
    cursorRef.current = clamped;
    floatRef.current = clamped;
    setCursor(clamped);
  }, [total]);

  const pausePlayback = useCallback((): void => {
    setStatus((prev) => (prev === 'playing' ? 'paused' : prev));
  }, []);

  const play = useCallback((): void => {
    if (!canPlay) return;
    if (focusedStitchIndex !== null) actions.focusStitch(null);
    if (viewMode === 'shape') {
      // ZigZag behaviour: pressing Play while designing starts the stitch-out in
      // the thread view, then returns to Shapes when the run completes.
      returnToShapeAfterPlayRef.current = true;
      setViewMode('thread');
      setCanvasTool('select');
    }
    if (cursorRef.current >= total) setCursorValue(0);
    setStatus('playing');
  }, [actions, canPlay, focusedStitchIndex, setCursorValue, total, viewMode]);

  const togglePlay = useCallback((): void => {
    if (status === 'playing') pausePlayback();
    else play();
  }, [pausePlayback, play, status]);

  const jumpStop = useCallback(
    (direction: -1 | 1): void => {
      if (!canScrub || stops.length === 0) return;
      if (focusedStitchIndex !== null) actions.focusStitch(null);
      if (viewMode === 'shape') {
        returnToShapeAfterPlayRef.current = false;
        setViewMode('thread');
        setCanvasTool('select');
      }
      if (status === 'playing') setStatus('paused');
      const position = Math.max(0, Math.min(total, Math.round(cursorRef.current)));
      const target =
        direction > 0
          ? stops.find((stop) => stop > position) ?? total
          : [...stops].reverse().find((stop) => stop < position) ?? 0;
      setCursorValue(target);
      setStatus(target >= total ? 'idle' : 'paused');
    },
    [actions, canScrub, focusedStitchIndex, setCursorValue, status, stops, total, viewMode],
  );

  const seek = useCallback(
    (value: number): void => {
      if (!canScrub) return;
      if (focusedStitchIndex !== null) actions.focusStitch(null);
      if (viewMode === 'shape') {
        returnToShapeAfterPlayRef.current = false;
        setViewMode('thread');
        setCanvasTool('select');
      }
      const target = Math.max(0, Math.min(total, Math.round(value)));
      setCursorValue(target);
      setStatus(target >= total ? 'idle' : 'paused');
    },
    [actions, canScrub, focusedStitchIndex, setCursorValue, total, viewMode],
  );

  // Reset/reposition when the authoritative plan identity or stitch list changes.
  useEffect(() => {
    if (!planStatus.plan) {
      lastPlanKeyRef.current = null;
      setCursorValue(0);
      setStatus('idle');
      returnToShapeAfterPlayRef.current = false;
      return;
    }
    if (lastPlanKeyRef.current === planKey) return;
    lastPlanKeyRef.current = planKey;
    setCursorValue(total);
    setStatus('idle');
    // An explicit generate opens the woven-thread view once the plan lands;
    // auto updates keep the current view so editing is not interrupted.
    if (planStatus.fresh && hasStitches && pendingShowStitchRef.current) {
      setViewMode('thread');
      setAiComposerOpen(false);
    }
    pendingShowStitchRef.current = false;
  }, [hasStitches, planKey, planStatus.fresh, planStatus.plan, setCursorValue, total]);

  useEffect(() => {
    if (!planStatus.fresh && status === 'playing') setStatus('paused');
  }, [planStatus.fresh, status]);

  // ZigZag-style live property feedback: once a plan exists, edits to shape,
  // colour, stitch type, thread or sequence refresh the stitch lines automatically.
  // Keep the view untouched, debounce rapid edits, and never loop on a failed job.
  useEffect(() => {
    if (activeSourceId || !planStatus.plan || planStatus.fresh || planStatus.legacy || activeJobDigitize) return undefined;
    const key = `${project.design.revision}:${planStatus.plan.id}`;
    if (lastAutoUpdateRef.current === key) return undefined;
    const timer = window.setTimeout(() => {
      lastAutoUpdateRef.current = key;
      void actions.digitize();
    }, 380);
    return () => window.clearTimeout(timer);
  }, [actions, activeJobDigitize, activeSourceId, planStatus.fresh, planStatus.legacy, planStatus.plan, project.design.revision]);

  // Playback clock.
  useEffect(() => {
    if (status !== 'playing' || !canPlay) return undefined;
    if (floatRef.current >= total) {
      floatRef.current = 0;
      cursorRef.current = 0;
      setCursor(0);
    }
    let lastTick = performance.now();
    let frame = 0;
    const tick = (now: number): void => {
      const delta = now - lastTick;
      lastTick = now;
      const next = advancePlaybackCursor(floatRef.current, delta, clock, total);
      floatRef.current = next;
      const nextCursor = Math.min(total, Math.floor(next));
      if (nextCursor !== cursorRef.current) {
        cursorRef.current = nextCursor;
        setCursor(nextCursor);
      }
      if (next >= total) {
        cursorRef.current = total;
        floatRef.current = total;
        setCursor(total);
        setStatus('completed');
        if (returnToShapeAfterPlayRef.current) {
          returnToShapeAfterPlayRef.current = false;
          setViewMode('shape');
        }
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [canPlay, clock, status, total]);

  // A direct commit (import, sample, AI candidate, update) always drops the user
  // into the editable shape view with the new object selected — no extra handoff click.
  const lastAdoptionAt = state.lastAdoption?.at ?? null;
  const previousSourceIdRef = useRef(activeSourceId);
  useEffect(() => {
    if (!lastAdoptionAt) return;
    setViewMode('shape');
    setCanvasTool('select');
    setAiComposerOpen(false);
    setLeftTab('objects');
    actions.setEmbroideryPanel('properties');
  }, [lastAdoptionAt, actions]);

  useEffect(() => {
    if (previousSourceIdRef.current === activeSourceId) return;
    previousSourceIdRef.current = activeSourceId;
    setSourceView('result');
    if (activeSourceId !== null) {
      returnToShapeAfterPlayRef.current = false;
      setStatus((prev) => (prev === 'playing' ? 'paused' : prev));
    } else {
      setCanvasTool('select');
    }
  }, [activeSourceId]);

  // External panel requests (e.g. export “查看并修复”) must leave a source preview.
  // Track a panel transition only: opening a source while the panel already equals
  // its default (e.g. properties) is normal and must not close the source editor.
  const previousPanelRef = useRef(panel);
  useEffect(() => {
    const panelChanged = previousPanelRef.current !== panel;
    previousPanelRef.current = panel;
    if (panelChanged) {
      // A panel switch is an external request to see that panel: leave AI chat
      // and source preview behind. Opening a source (same panel value) is not affected.
      if (aiComposerOpen) setAiComposerOpen(false);
      if (activeSourceId) actions.selectArtworkSource(null);
    }
  }, [actions, activeSourceId, aiComposerOpen, panel]);

  const switchView = (mode: StudioView): void => {
    if (focusedStitchIndex !== null) actions.focusStitch(null);
    if (activeSourceId) {
      setAiComposerOpen(false);
      actions.selectArtworkSource(null);
    }
    if (mode === 'shape') {
      // Leaving a stitch-out for Shapes stops the player, like ZigZag's Shapes view.
      returnToShapeAfterPlayRef.current = false;
      if (status === 'playing') setStatus('paused');
      setCursorValue(total);
      setStatus('idle');
      setViewMode('shape');
      setCanvasTool((tool) => (tool === 'direction' ? 'select' : tool));
      return;
    }
    if (returnToShapeAfterPlayRef.current) returnToShapeAfterPlayRef.current = false;
    setViewMode(mode);
    setCanvasTool('select');
    // The Thread and Stitch Lines views need a plan to show. Mirror ZigZag's
    // live planning: switching to them asks for a plan when none exists yet.
    if (!planStatus.plan && project.embroidery.objects.length > 0 && !activeJobDigitize) {
      void actions.digitize();
    }
  };

  useEffect(() => {
    const viewHandler = (event: Event): void => {
      const mode = (event as CustomEvent<StudioView>).detail;
      if (mode === 'shape' || mode === 'thread' || mode === 'stitch') switchView(mode);
    };
    window.addEventListener('aemb:view', viewHandler);
    return () => window.removeEventListener('aemb:view', viewHandler);
  });

  const locateStitch = useCallback((index: number): void => {
    const clamped = Math.max(0, Math.min(total, Math.round(index)));
    returnToShapeAfterPlayRef.current = false;
    setViewMode('stitch');
    setCursorValue(clamped);
    setStatus('paused');
    actions.focusStitch(clamped, 'issues');
  }, [actions, setCursorValue, total]);

  useEffect(() => {
    if (focusedStitchIndex === null) return;
    if (!Number.isInteger(focusedStitchIndex) || focusedStitchIndex < 0 || focusedStitchIndex >= total) return;
    if (activeSourceId) return;
    returnToShapeAfterPlayRef.current = false;
    setViewMode('stitch');
    setCursorValue(focusedStitchIndex + 1);
    setStatus('paused');
  }, [activeSourceId, focusedStitchIndex, setCursorValue, total]);

  // ZigZag-like stitch player shortcuts: Space plays/pauses, arrows jump between
  // stops (colour changes / machine stops), Home/End go to the ends.
  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      if (state.shell.overlay || activeSourceId) return;
      if (!planStatus.plan || !hasStitches) return;
      if (document.querySelector('.modal-backdrop, .overlay-backdrop')) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button' || target?.isContentEditable) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.code === 'Space') {
        event.preventDefault();
        event.stopImmediatePropagation();
        togglePlay();
      } else if (event.key === 'ArrowLeft' || event.key === ',') {
        event.preventDefault();
        event.stopImmediatePropagation();
        jumpStop(-1);
      } else if (event.key === 'ArrowRight' || event.key === '.') {
        event.preventDefault();
        event.stopImmediatePropagation();
        jumpStop(1);
      } else if (event.key === 'Home') {
        event.preventDefault();
        event.stopImmediatePropagation();
        seek(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        event.stopImmediatePropagation();
        seek(total);
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [activeSourceId, hasStitches, jumpStop, planStatus.plan, seek, state.shell.overlay, togglePlay, total]);

  // Drawing/editing shortcuts for shape/thread views.
  useEffect(() => {
    if (activeSourceId || state.shell.overlay) return undefined;
    const handler = (event: KeyboardEvent): void => {
      if (document.querySelector('.modal-backdrop, .overlay-backdrop')) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
      if (event.metaKey || event.ctrlKey || event.altKey || viewMode !== 'shape') return;
      const map: Record<string, StudioTool> = { v: 'select', n: 'node', r: 'rectangle', e: 'ellipse', p: 'pen', c: 'curve' };
      const tool = map[event.key.toLowerCase()];
      if (tool) {
        event.preventDefault();
        setCanvasTool(tool);
      } else if (event.key === 'Escape') {
        setCanvasTool('select');
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selectedId) {
          event.preventDefault();
          actions.deleteObject(selectedId);
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [actions, activeSourceId, selectedId, state.shell.overlay, viewMode]);

  const directionInfo = useMemo(() => {
    if (canvasTool !== 'direction' || !selectedPath || !selectedEmb) return null;
    if (selectedEmb.stitchType !== 'fill' && selectedEmb.stitchType !== 'tatami') return null;
    const bounds = objectBounds(selectedPath);
    const center = selectedEmb.parameters.directionCenterMm ?? {
      x: (bounds.minX + bounds.maxX) / 2,
      y: (bounds.minY + bounds.maxY) / 2,
    };
    const lengthMm = Math.max(16, Math.min(44, Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) * 0.72));
    return { objectId: selectedEmb.id, angleDeg: selectedEmb.parameters.angleDeg, center, lengthMm };
  }, [canvasTool, selectedEmb, selectedPath]);

  // Follow the selected object's on-screen bounding box, including zoom, scroll,
  // window/panel resize and geometry edits. The bar sits below the shape, flips
  // above when there is no room, and stays inside the stage.
  useLayoutEffect(() => {
    const stage = quickbarStageRef.current;
    const bar = quickbarRef.current;
    if (!stage || !bar || !selectedDesign) {
      setQuickbarPosition(null);
      return undefined;
    }
    const measure = (): void => {
      const svg = stage.querySelector<SVGSVGElement>('svg.design-canvas');
      if (!svg) return;
      const stageRect = stage.getBoundingClientRect();
      const canvasRect = svg.getBoundingClientRect();
      const barRect = bar.getBoundingClientRect();
      if (canvasRect.width <= 0 || canvasRect.height <= 0 || barRect.width <= 0) return;
      const bounds = objectBounds(selectedDesign);
      const scaleX = canvasRect.width / project.design.canvas.widthMm;
      const scaleY = canvasRect.height / project.design.canvas.heightMm;
      const objectLeft = canvasRect.left - stageRect.left + bounds.minX * scaleX;
      const objectRight = canvasRect.left - stageRect.left + bounds.maxX * scaleX;
      const objectTop = canvasRect.top - stageRect.top + bounds.minY * scaleY;
      const objectBottom = canvasRect.top - stageRect.top + bounds.maxY * scaleY;
      const pad = 8;
      const gap = 10;
      let top = objectBottom + gap;
      if (top + barRect.height > stageRect.height - pad) top = objectTop - barRect.height - gap;
      top = Math.max(pad, Math.min(stageRect.height - barRect.height - pad, top));
      let left = (objectLeft + objectRight) / 2 - barRect.width / 2;
      left = Math.max(pad, Math.min(stageRect.width - barRect.width - pad, left));
      setQuickbarPosition((prev) =>
        prev && Math.abs(prev.left - left) < 0.5 && Math.abs(prev.top - top) < 0.5 ? prev : { left, top },
      );
    };
    measure();
    const frame = requestAnimationFrame(measure);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(stage);
    const svg = stage.querySelector<SVGSVGElement>('svg.design-canvas');
    if (svg) observer?.observe(svg);
    stage.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      stage.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
    };
  }, [activeSourceId, objectZoom, project.design.revision, selectedDesign, viewMode]);

  const selectPatternObject = (id: string): void => {
    setAiComposerOpen(false);
    if (activeSourceId !== null) actions.selectArtworkSource(null);
    actions.selectObjects([id]);
    if (viewMode === 'stitch') setViewMode('shape');
    setCanvasTool('select');
    actions.setEmbroideryPanel('properties');
  };

  const openAiComposer = (): void => {
    const lastAi = [...artworkSources].reverse().find((source) => source.kind === 'ai') ?? null;
    setAiComposerOpen(true);
    setLeftTab('sources');
    setAddMenuOpen(false);
    if (activeSourceId !== lastAi?.id) actions.selectArtworkSource(lastAi?.id ?? null);
  };

  const openSource = (source: ArtworkSource): void => {
    setAddMenuOpen(false);
    setAiComposerOpen(source.kind === 'ai');
    actions.selectArtworkSource(source.id);
  };

  const backToPattern = (): void => {
    setAiComposerOpen(false);
    actions.selectArtworkSource(null);
    if (viewMode === 'stitch') setViewMode('shape');
    setCanvasTool('select');
  };

  const quickUseSource = (): void => {
    if (!activeSource || !activeSource.candidate || activeSource.role === 'reference') return;
    const mode = activeSource.adopted ? 'update' : 'append';
    const preview = previewArtworkCommit(project, {
      sourceId: activeSource.id,
      objects: activeSource.candidate.objects,
      mode,
      adoptedIdsFallback: activeSource.adopted?.objectIds,
    });
    if (preview.requiresManualConfirmation) {
      setAdoptSourceId(activeSource.id);
      return;
    }
    actions.commitArtworkSource(activeSource.id, mode, { confirmManual: false });
  };

  useEffect(() => {
    setAddMenuOpen(false);
  }, [leftTab, activeSourceId]);

  const runDigitize = (): void => {
    pendingShowStitchRef.current = true;
    void actions.digitize();
  };

  const handleLocateIssue = (issue: PresentedIssue): void => {
    if (issue.stitchIndex !== undefined) {
      if (issue.objectId) actions.selectObjects([issue.objectId]);
      locateStitch(issue.stitchIndex);
    } else if (issue.objectId) {
      actions.selectObjects([issue.objectId]);
      actions.setEmbroideryPanel('stitch');
    } else if (issue.category === 'machine') {
      actions.setEmbroideryPanel('craft');
    } else {
      actions.setEmbroideryPanel('issues');
    }
  };

  const emptyState = (
    <div className="studio-empty studio-empty--artwork">
      <span className="eyebrow">统一导入 · 按格式自动处理</span>
      <h2>选择文件，图片先描摹；SVG 直接编辑；刺绣文件先看原始针迹</h2>
      <p>
        一个“导入文件”入口自动识别格式：普通位图先打开描摹预处理弹窗，确认后置入；SVG 直接进入画布；
        DST / PES / PEC / EXP / JEF 先保存原始文件并预览原始针迹，再点击“转换为可编辑对象”生成路径。选中对象即可用快捷工具栏改颜色与针法，顶部切换
        “形状 / 绣线 / 针迹线”，需要针迹时点击右侧“生成针迹”并自动质检。
      </p>
      <div className="studio-empty-actions">
        <button type="button" className="studio-start-card studio-start-card--gold" onClick={() => void actions.importDesignFile()} data-testid="import-design-file">
          <Icon name="file" size={22} />
          <strong>导入文件</strong>
          <span>PNG / JPG / WebP / BMP → 描摹弹窗；SVG → 直接编辑；DST / PES / PEC / EXP / JEF → 保存原始文件并预览，再显式转换</span>
        </button>
        <button type="button" className="studio-start-card" onClick={openAiComposer}>
          <Icon name="sparkles" size={22} />
          <strong>AI 生成图案</strong>
          <span>对话生成候选图，点选缩略图后一键加入画布</span>
        </button>
      </div>
      <div className="button-row studio-empty-secondary">
        <Button variant="ghost" size="sm" onClick={() => actions.addSampleSource()}>
          <Icon name="layers" size={14} /> 添加示例矢量
        </Button>
      </div>
    </div>
  );

  const patternCanvas = (
    <div className="studio-pattern-canvas" data-view-mode={viewMode}>
      <div className="studio-tool-rail" role="toolbar" aria-label="画布工具">
        <span className="studio-tool-mode-label">
          {viewMode === 'shape' ? '形状 · 编辑' : viewMode === 'thread' ? '绣线 · 针迹着色' : '针迹线 · 结构线'}
        </span>
        {viewMode === 'shape' ? (
          <>
            {TOOL_BUTTONS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={canvasTool === item.id ? 'studio-tool-btn is-active' : 'studio-tool-btn'}
                title={item.title}
                aria-label={item.label}
                onClick={() => setCanvasTool(item.id)}
              >
                <Icon name={item.icon} size={17} />
              </button>
            ))}
            <span className="studio-tool-sep" />
          </>
        ) : null}
        <button type="button" className="studio-tool-btn" title="放大 (+)" aria-label="放大" onClick={() => setObjectZoom((value) => Math.min(3, Number((value + 0.1).toFixed(2))))}>
          <Icon name="zoomIn" size={17} />
        </button>
        <span className="studio-zoom-label">{Math.round(objectZoom * 100)}%</span>
        <button type="button" className="studio-tool-btn" title="缩小 (-)" aria-label="缩小" onClick={() => setObjectZoom((value) => Math.max(0.25, Number((value - 0.1).toFixed(2))))}>
          <Icon name="zoomOut" size={17} />
        </button>
        <button type="button" className="studio-tool-btn" title="适合窗口 (Ctrl+0)" aria-label="适合窗口" onClick={() => setObjectZoom(1)}>
          <Icon name="fit" size={17} />
        </button>
        <button type="button" className={showGrid ? 'studio-tool-btn is-active' : 'studio-tool-btn'} title="显示/隐藏网格" aria-label="切换网格" onClick={() => setShowGrid((value) => !value)}>
          <Icon name="grid" size={17} />
        </button>
        {viewMode === 'shape' ? (
          <>
            <span className="studio-tool-sep" />
            <button type="button" className="studio-tool-btn" title="简化设计…" aria-label="简化设计" onClick={() => actions.openOverlay('simplify')} disabled={project.embroidery.objects.length === 0}>
              <Icon name="refresh" size={17} />
            </button>
          </>
        ) : null}
      </div>
      <div className="studio-pattern-stage" ref={quickbarStageRef}>
        <DesignCanvas
          project={project}
          selectedId={selectedId}
          selectedIds={state.selectedIds}
          zoom={objectZoom}
          nodeEdit={viewMode === 'shape' && canvasTool === 'node'}
          tool={viewMode === 'shape' ? (canvasTool as CanvasTool) : 'select'}
          selectOnly={viewMode !== 'shape'}
          showGrid={showGrid}
          colorMode={viewMode === 'shape' ? 'fill' : 'thread'}
          renderStyle={viewMode === 'shape' ? 'shape' : viewMode === 'thread' ? 'thread' : 'lines'}
          stitchLimit={viewMode === 'shape' || focusedStitchIndex !== null ? undefined : cursor}
          showStitchNeedle={viewMode !== 'shape' && (status === 'playing' || status === 'paused' || status === 'stopped')}
          stitchMarkers={viewMode === 'stitch' ? issueMarkers : []}
          highlightStitchIndex={viewMode === 'stitch' ? focusedStitchIndex : null}
          stitchEdit={
            viewMode === 'stitch' && project.stitchEditing
              ? {
                  enabled: stitchEditingEnabled,
                  stitches: project.stitchEditing.finalDocument.stitches,
                  selectedIds: selectedStitchIds,
                  onSelectStitches: (ids) => actions.selectStitches(ids),
                  onMoveStitches: (moves) => {
                    actions.moveStitches(moves);
                  },
                  onInsertStitch: (afterStitchId, x, y, kind) => {
                    actions.insertStitch({ afterStitchId, x, y, ...(kind ? { kind } : {}) });
                  },
                  onDeleteStitches: (ids) => {
                    actions.deleteStitches(ids);
                  },
                }
              : null
          }
          onSelect={(id) => {
            if (status === 'playing') pausePlayback();
            if (id) {
              actions.selectObjects([id]);
              actions.setEmbroideryPanel(viewMode === 'shape' ? 'properties' : 'stitch');
            } else {
              actions.selectObjects([]);
            }
          }}
          onZoom={(direction) => setObjectZoom((value) => Math.min(3, Math.max(0.25, Number((value + direction * 0.1).toFixed(2)))))}
          onCreatePath={(rings, kind) => {
            actions.createManualPath(rings, kind);
            actions.setEmbroideryPanel('properties');
          }}
          onInsertPoint={actions.insertPathPoint}
          onDeletePoint={actions.deletePathPoint}
          direction={viewMode === 'shape' ? directionInfo : null}
          onDirectionChange={(objectId, angleDeg, center) => actions.setFillDirection(objectId, angleDeg, center)}
        />
        {staleLocked && viewMode !== 'shape' ? (
          <div className="studio-canvas-lock-tag" role="status">
            <Icon name="alert" size={14} />
            <span>
              {viewMode === 'thread'
                ? '当前针迹为旧版；绣线视图锁定回放，更新针迹后可继续'
                : '当前针迹为旧版；针迹线与回放锁定，更新针迹后可继续'}
            </span>
          </div>
        ) : null}
        {viewMode === 'stitch' && hasStitches && planStatus.fresh && cursor < total ? (
          <div className="studio-canvas-lock-tag" role="status">
            <Icon name="info" size={14} />
            <span>回放已暂停在中途；拖动时间轴到末尾或完成回放后即可编辑针迹点</span>
          </div>
        ) : null}
        {!planStatus.plan && viewMode !== 'shape' ? (
          <div className="studio-canvas-view-building" role="status">
            {activeJobDigitize ? (
              <><span className="studio-spinner" /> 正在生成针迹以显示{viewMode === 'thread' ? '绣线' : '针迹线'}… {Math.round(state.progress * 100)}%</>
            ) : (
              <>当前还没有针迹，点击“生成针迹”后即可显示{viewMode === 'thread' ? '绣线' : '针迹线'}</>
            )}
          </div>
        ) : null}

        {selectedDesign ? (
          <div
            ref={quickbarRef}
            className="studio-quickbar"
            role="toolbar"
            aria-label="选中对象快捷操作"
            data-testid="object-quickbar"
            style={quickbarPosition ? { left: quickbarPosition.left, top: quickbarPosition.top } : { left: 0, top: 0, visibility: 'hidden' }}
          >
            <span className="studio-quickbar-grip" title="快捷工具栏"><Icon name="move" size={14} /></span>
            <span className="studio-quickbar-name ellipsis" title={selectedDesign.name}>{selectedDesign.name}</span>
            {selectedPath && selectedEmb ? (
              <>
                <span className="studio-quickbar-sep" />
                <span className="studio-quick-color" style={{ background: selectedPath.fillColor }} title="对象颜色（同步到绣线）" />
                <select
                  className="quick-select studio-quick-select"
                  aria-label="对象颜色（同步到绣线）"
                  title="对象颜色（同步到绣线）"
                  value={selectedEmb.threadColorId}
                  disabled={selectedDesign.locked}
                  onChange={(event) => {
                    const thread = project.embroidery.threadPalette.find((item) => item.id === event.target.value);
                    if (thread) actions.setFillColor(selectedDesign.id, thread.hex);
                  }}
                >
                  {project.embroidery.threadPalette.map((thread) => (
                    <option key={thread.id} value={thread.id}>{thread.name}</option>
                  ))}
                </select>
                <select
                  className="quick-select studio-quick-select"
                  aria-label="针法类型"
                  title="针法类型"
                  value={selectedEmb.stitchType}
                  disabled={selectedDesign.locked}
                  onChange={(event) => actions.updateEmbroidery(selectedEmb.id, { stitchType: event.target.value as StitchType })}
                >
                  {(Object.keys(STITCH_LABELS) as StitchType[]).map((type) => (
                    <option key={type} value={type} disabled={!engineTypes.includes(type)}>
                      {STITCH_LABELS[type]}{engineTypes.includes(type) ? '' : '（未开放）'}
                    </option>
                  ))}
                </select>
                <span className="studio-quickbar-sep" />
              </>
            ) : (
              <span className="studio-quickbar-sep" />
            )}
            {selectedDesign.locked ? <Badge tone="warn">已锁定</Badge> : null}
            {activeSourceId === null && canvasTool === 'direction' ? (
              <button type="button" className="studio-quick-icon is-active" title="退出方向线工具" onClick={() => setCanvasTool('select')}>
                <Icon name="direction" size={15} />
              </button>
            ) : null}
            <button type="button" className="studio-quick-icon" title="显示 / 隐藏" aria-label="显示或隐藏对象" onClick={() => actions.toggleVisible(selectedDesign.id)}>
              <Icon name={selectedDesign.visible ? 'eye' : 'eyeOff'} size={15} />
            </button>
            <button type="button" className="studio-quick-icon" title="锁定 / 解锁" aria-label="锁定或解锁对象" onClick={() => actions.toggleLocked(selectedDesign.id)}>
              <Icon name={selectedDesign.locked ? 'lock' : 'unlock'} size={15} />
            </button>
            {selectedPath ? (
              <>
                <button type="button" className="studio-quick-icon" title="水平翻转" aria-label="水平翻转" onClick={() => actions.flipObject(selectedPath.id, 'horizontal')}>
                  <Icon name="flipH" size={15} />
                </button>
                <button type="button" className="studio-quick-icon" title="复制对象 (Ctrl+D)" aria-label="复制对象" onClick={() => actions.duplicateObject(selectedPath.id)}>
                  <Icon name="copy" size={15} />
                </button>
              </>
            ) : null}
            <button type="button" className="studio-quick-icon studio-quick-icon--danger" title="删除对象 (Delete)" aria-label="删除对象" onClick={() => actions.deleteObject(selectedDesign.id)}>
              <Icon name="trash" size={15} />
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );

  const sourceButtonLabel = !activeSource
    ? ''
    : activeSource.role === 'reference'
      ? ''
      : activeSource.status === 'processing'
        ? '正在描摹…'
        : !activeSource.candidate
          ? '等待候选'
          : activeSource.adopted
            ? '更新采用'
            : activeSource.kind === 'embroidery'
              ? '加入画布'
              : '使用此方案';

  const canvasFooter = (
    <footer className="studio-canvas-footer" aria-label="针迹播放与画布视图" data-view-mode={viewMode}>
      <div className="studio-footer-player">
        {planStatus.plan && hasStitches ? (
          <>
            <button
              type="button"
              className="studio-footer-play"
              onClick={togglePlay}
              disabled={!canPlay}
              aria-label={status === 'playing' ? '暂停' : '播放'}
              title={status === 'playing' ? '暂停 (Space)' : '播放 (Space)'}
              data-testid="player-play"
            >
              <Icon name={status === 'playing' ? 'pause' : 'play'} size={15} />
            </button>
            <button
              type="button"
              className="studio-footer-step"
              onClick={() => jumpStop(-1)}
              disabled={!canScrub || cursor <= 0}
              aria-label="上一个停止点"
              title="上一个停止点 (← / ,)"
              data-testid="player-prev-stop"
            >
              <Icon name="chevronLeft" size={15} />
            </button>
            <div className="studio-timeline studio-timeline--footer">
              <div className="studio-timeline-blocks" aria-hidden>
                {total > 0 && project.colorBlocks.length <= 320
                  ? project.colorBlocks.map((block, index) => (
                      <span
                        key={`${block.startStitch}-${index}`}
                        className="studio-timeline-block"
                        style={{
                          left: `${(block.startStitch / total) * 100}%`,
                          width: `${Math.max(0.3, ((block.endStitch - block.startStitch + 1) / total) * 100)}%`,
                          background: threadHex(project.embroidery.threadPalette, block.threadColorId),
                        }}
                      />
                    ))
                  : null}
              </div>
              <div className="studio-timeline-cursor" style={{ left: `${Math.min(100, progress * 100)}%` }} />
              <input
                className="studio-timeline-range"
                type="range"
                min={0}
                max={Math.max(1, total)}
                step={1}
                value={cursor}
                onChange={(event) => seek(Number(event.target.value))}
                aria-label="针迹播放进度"
                disabled={!canScrub}
              />
            </div>
            <button
              type="button"
              className="studio-footer-step"
              onClick={() => jumpStop(1)}
              disabled={!canScrub || cursor >= total}
              aria-label="下一个停止点"
              title="下一个停止点 (→ / .)"
              data-testid="player-next-stop"
            >
              <Icon name="chevronRight" size={15} />
            </button>
            <span className="studio-player-count" data-testid="player-count">
              <strong>{formatNumber(cursor)}</strong> / {formatNumber(total)}
            </span>
            <label className="studio-footer-speed" title="播放速度">
              <select
                className="input select studio-footer-speed-select"
                aria-label="播放速度"
                value={speed}
                onChange={(event) => setSpeed(event.target.value as typeof speed)}
                disabled={!canScrub}
              >
                {(['0.5', '1', '2', '4', '8', '16'] as const).map((value) => (
                  <option key={value} value={value}>{value}×</option>
                ))}
              </select>
            </label>
          </>
        ) : (
          <span className="studio-footer-hint">
            {activeJobDigitize ? (
              <><span className="studio-spinner" /> 正在生成针迹… {Math.round(state.progress * 100)}%</>
            ) : project.embroidery.objects.length > 0 ? (
              '尚无针迹 · 点击右侧“生成针迹”或切换绣线 / 针迹线开始'
            ) : (
              '添加素材或导入文件后可生成针迹'
            )}
          </span>
        )}
      </div>
      <div className="studio-view-toggle studio-view-toggle--footer" role="tablist" aria-label="画布视图">
        {VIEW_OPTIONS.map((option) => (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={viewMode === option.id}
            className={viewMode === option.id ? 'studio-view-tab is-active' : 'studio-view-tab'}
            title={option.title}
            onClick={() => switchView(option.id)}
            data-testid={`view-${option.id}`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </footer>
  );

  return (
    <div className="studio-workspace studio-workspace--embroidery studio-workspace--unified">
      <aside className="studio-rail studio-rail--left" aria-label="对象、素材、绣序与绣线">
        <div className="studio-rail-tabs" role="tablist" aria-label="左栏">
          <button type="button" role="tab" aria-selected={leftTab === 'objects'} className={leftTab === 'objects' ? 'studio-rail-tab is-active' : 'studio-rail-tab'} onClick={() => setLeftTab('objects')}>
            <Icon name="layers" size={14} /> 对象 <span className="studio-count">{patternObjects.length}</span>
          </button>
          <button type="button" role="tab" aria-selected={leftTab === 'sources'} className={leftTab === 'sources' ? 'studio-rail-tab is-active' : 'studio-rail-tab'} onClick={() => setLeftTab('sources')}>
            <Icon name="image" size={14} /> 素材 <span className="studio-count">{productionSources.length}</span>
          </button>
          <button type="button" role="tab" aria-selected={leftTab === 'sequence'} className={leftTab === 'sequence' ? 'studio-rail-tab is-active' : 'studio-rail-tab'} onClick={() => setLeftTab('sequence')}>
            <Icon name="move" size={14} /> 绣序 <span className="studio-count">{sequenceRows.length}</span>
          </button>
          <button type="button" role="tab" aria-selected={leftTab === 'threads'} className={leftTab === 'threads' ? 'studio-rail-tab is-active' : 'studio-rail-tab'} onClick={() => setLeftTab('threads')}>
            <Icon name="grid" size={14} /> 绣线
          </button>
        </div>

        {leftTab === 'objects' ? (
          <div className="studio-object-list">
            {patternObjects.length === 0 ? (
              <div className="studio-rail-empty">
                <Icon name="layers" size={22} />
                <p>还没有对象。从“素材”导入文件或使用 AI 生成图案，对象会直接出现在画布上。</p>
              </div>
            ) : patternObjects.map((object, index) => (
              <div key={object.id} className={object.id === selectedId ? 'studio-object-row is-active' : 'studio-object-row'}>
                <button type="button" className="studio-object-main" onClick={() => selectPatternObject(object.id)}>
                  <span className="studio-object-dot" style={{ background: object.type === 'path' ? object.fillColor : '#7cc4ff' }} />
                  <span className="studio-object-copy">
                    <strong className="ellipsis">{object.name}</strong>
                    <small>
                      {object.type === 'path'
                        ? `${STITCH_LABELS[project.embroidery.objects.find((item) => item.designObjectId === object.id)?.stitchType ?? 'fill']} · 针序 #${(project.embroidery.objects.find((item) => item.designObjectId === object.id)?.sequence ?? 0) + 1}`
                        : '参考图（不制版）'}
                      {object.visible ? '' : ' · 已隐藏'}{object.locked ? ' · 已锁定' : ''}
                    </small>
                  </span>
                </button>
                <div className="studio-object-tools">
                  <button type="button" className="studio-icon-only" title="上移图层" aria-label="上移图层" disabled={index === 0} onClick={() => actions.reorderObject(object.id, 1)}>
                    <Icon name="chevronUp" size={13} />
                  </button>
                  <button type="button" className="studio-icon-only" title="下移图层" aria-label="下移图层" disabled={index === patternObjects.length - 1} onClick={() => actions.reorderObject(object.id, -1)}>
                    <Icon name="chevronDown" size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : null}

        {leftTab === 'sources' ? (
          <>
            <div className="studio-rail-head">
              <div>
                <strong>素材 · 选好即进入编辑</strong>
                <small>原图与候选保留在这里，可随时继续微调、替换或更新</small>
              </div>
              <div className="studio-add-wrap">
                <Button size="sm" variant="gold" onClick={() => setAddMenuOpen((value) => !value)} aria-expanded={addMenuOpen} data-testid="artwork-add-source">
                  <Icon name="plus" size={14} /> 添加素材
                </Button>
                {addMenuOpen ? (
                  <>
                    <button type="button" className="studio-menu-scrim" aria-label="关闭添加素材菜单" onClick={() => setAddMenuOpen(false)} />
                    <div className="studio-add-menu" role="menu">
                      <button type="button" role="menuitem" data-testid="import-design-file-menu" onClick={() => { setAddMenuOpen(false); void actions.importDesignFile(); }}><Icon name="file" size={15} /><span><strong>导入文件</strong><small>图片 → 描摹预处理；SVG → 直接编辑；DST / PES / PEC / EXP / JEF → 保存原始文件并预览</small></span></button>
                      <button type="button" role="menuitem" onClick={openAiComposer}><Icon name="sparkles" size={15} /><span><strong>AI 生成图案</strong><small>对话生成候选，点选后一键加入画布</small></span></button>
                      <hr />
                      <button type="button" role="menuitem" onClick={() => { setAddMenuOpen(false); actions.addSampleSource(); }}><Icon name="layers" size={15} /><span><strong>添加示例矢量</strong><small>直接加入画布编辑</small></span></button>
                    </div>
                  </>
                ) : null}
              </div>
            </div>
            <div className="studio-source-list">
              {productionSources.length === 0 ? (
                <div className="studio-rail-empty">
                  <Icon name="image" size={22} />
                  <p>还没有素材。导入文件后对象会直接出现在画布上；图片原图与描摹参数仍会保留在“素材”里供继续微调。</p>
                </div>
              ) : productionSources.map((source) => {
                const active = activeSourceId === source.id;
                const pending = hasPendingSourceChanges(source);
                return (
                  <div key={source.id} className={active ? 'studio-source-item is-active' : 'studio-source-item'}>
                    <button type="button" className="studio-source-main" onClick={() => openSource(source)}>
                      <span className="studio-source-thumb">
                        {source.status === 'processing' ? <span className="studio-spinner" /> : <SourceThumb source={source} />}
                      </span>
                      <span className="studio-source-copy">
                        <strong className="ellipsis">{source.name}</strong>
                        <small className="ellipsis">{artworkSourceLabel(source.kind)} · {sourceStatusText(source)}</small>
                        {source.candidate ? <small className="studio-source-meta">{source.candidate.objects.length} 对象 · {source.candidate.palette.length} 色 · {candidateKindLabel(source.candidate.kind)}</small> : null}
                      </span>
                      <span className={pending ? 'studio-source-state is-pending' : source.adopted ? 'studio-source-state is-adopted' : source.status === 'error' ? 'studio-source-state is-error' : 'studio-source-state'}>
                        {pending ? '更新' : source.adopted ? '已采用' : source.status === 'error' ? '失败' : ''}
                      </span>
                    </button>
                    <button type="button" className="studio-source-remove" title="移除素材记录（原始机器文件与已加入画布的对象保留）" aria-label={`移除素材 ${source.name}`} onClick={() => actions.removeArtworkSource(source.id)}>
                      <Icon name="cross" size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
            <footer className="studio-rail-foot">
              <span><Icon name="info" size={13} /> 原图、候选与编辑参数都在素材里；右栏可改裁切/分色或更新到画布。</span>
            </footer>
          </>
        ) : null}

        {leftTab === 'sequence' ? (
          <div className="studio-sequence-panel">
            <div className="studio-rail-head studio-rail-head--plain">
              <div>
                <strong>刺绣顺序（独立于图层）</strong>
                <small>点击对象直接回到形状视图并显示快捷工具栏</small>
              </div>
              <Button size="sm" variant="ghost" onClick={() => actions.applySuggestedTypes()} disabled={sequenceRows.length === 0} title="按几何特征重新匹配针法">
                <Icon name="needle" size={13} /> 匹配针法
              </Button>
            </div>
            {sequenceRows.length === 0 ? (
              <div className="studio-rail-empty">
                <Icon name="needle" size={22} />
                <p>还没有刺绣对象。导入文件后，对象会直接出现在画布中。</p>
              </div>
            ) : (
              <ol className="studio-sequence-list">
                {sequenceRows.map(({ embroidery, design }, index) => {
                  const active = selectedId === embroidery.designObjectId;
                  return (
                    <li key={embroidery.id} className={active ? 'studio-seq-row is-active' : 'studio-seq-row'}>
                      <button
                        type="button"
                        className="studio-seq-main"
                        onClick={() => {
                          actions.selectObjects([embroidery.designObjectId]);
                          if (viewMode === 'stitch') setViewMode('shape');
                          setCanvasTool('select');
                          actions.setEmbroideryPanel('stitch');
                        }}
                      >
                        <span className="studio-seq-index">{String(index + 1).padStart(2, '0')}</span>
                        <span className="studio-seq-swatch" style={{ background: threadHex(project.embroidery.threadPalette, embroidery.threadColorId) }} />
                        <span className="studio-seq-copy">
                          <strong className="ellipsis">{design?.name ?? embroidery.designObjectId}</strong>
                          <small>{STITCH_LABELS[embroidery.stitchType]} · {project.embroidery.threadPalette.find((thread) => thread.id === embroidery.threadColorId)?.name ?? embroidery.threadColorId}</small>
                          <span className="studio-seq-badges">
                            {embroidery.manuallyEdited ? <em className="is-manual">手工设置</em> : null}
                            {!planStatus.fresh && planStatus.plan ? <em className="is-stale">待更新</em> : null}
                            {planStatus.fresh && hasStitches ? null : null}
                          </span>
                        </span>
                      </button>
                      <div className="studio-seq-tools">
                        <button type="button" className="studio-icon-only" aria-label="提前绣序" title="提前绣序" disabled={index === 0} onClick={() => actions.reorderSequence(embroidery.id, -1)}><Icon name="chevronUp" size={13} /></button>
                        <button type="button" className="studio-icon-only" aria-label="延后绣序" title="延后绣序" disabled={index === sequenceRows.length - 1} onClick={() => actions.reorderSequence(embroidery.id, 1)}><Icon name="chevronDown" size={13} /></button>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
            <div className="studio-rail-foot studio-rail-foot--actions">
              <Button size="sm" variant="ghost" onClick={() => actions.autoSortSequence()} disabled={sequenceRows.length === 0}>自动排序</Button>
              <span className="muted small">绣序只决定输出顺序，不改变图层 z-order。</span>
            </div>
          </div>
        ) : null}

        {leftTab === 'threads' ? (
          <div className="studio-thread-panel">
            <div className="studio-rail-head studio-rail-head--plain">
              <div>
                <strong>绣线与形状颜色一体</strong>
                <small>改色会同时更新形状与绣线；点击色卡选中使用它的对象</small>
              </div>
            </div>
            <ul className="studio-thread-list">
              {project.embroidery.threadPalette.map((thread) => {
                const usage = threadUsage.get(thread.id) ?? 0;
                return (
                  <li key={thread.id} className={usage > 0 ? 'studio-thread-row is-used' : 'studio-thread-row'}>
                    <button
                      type="button"
                      className="studio-thread-main"
                      disabled={usage === 0}
                      onClick={() => {
                        const ids = project.embroidery.objects.filter((item) => item.threadColorId === thread.id).map((item) => item.designObjectId);
                        actions.selectObjects(ids);
                        if (ids.length > 0) {
                          actions.setEmbroideryPanel('stitch');
                          if (viewMode === 'stitch') setViewMode('thread');
                        }
                      }}
                    >
                      <span className="studio-thread-swatch" style={{ background: thread.hex }} />
                      <span className="studio-thread-copy">
                        <strong className="ellipsis">{thread.name}</strong>
                        <small>{thread.hex} · {usage > 0 ? `${usage} 个对象` : '未使用'}</small>
                      </span>
                    </button>
                    <label className="studio-thread-color" title="修改颜色（同步到使用该绣线的形状）">
                      <input
                        type="color"
                        value={thread.hex}
                        aria-label={`修改 ${thread.name} 的颜色`}
                        onChange={(event) => actions.updateThread(thread.id, { hex: event.target.value })}
                      />
                    </label>
                  </li>
                );
              })}
            </ul>
            <div className="studio-rail-foot">
              <span><Icon name="info" size={13} /> 绣线定义与对象颜色同步；改色后针迹自动进入“待更新”。</span>
            </div>
          </div>
        ) : null}
      </aside>

      <main className="studio-center">
        <div className="studio-target-bar studio-target-bar--embroidery">
          {activeSource ? (
            <>
              <div className="studio-target-copy">
                <button type="button" className="studio-back-btn" onClick={backToPattern}>
                  <Icon name="chevronLeft" size={14} /> 返回画布
                </button>
                <span className="studio-target-sep">/</span>
                <Badge tone={activeSource.status === 'error' ? 'fail' : activeSource.status === 'processing' ? 'warn' : activeSource.adopted ? 'ok' : 'info'}>
                  {activeSource.adopted ? '素材 · 已加入画布' : '素材 · 未使用'}
                </Badge>
                <strong className="ellipsis">{activeSource.name}</strong>
                {activeSource.candidate ? (
                  <span className="muted small">{activeSource.candidate.objects.length} 对象 · {activeSource.candidate.palette.length} 色 · {candidateKindLabel(activeSource.candidate.kind)}</span>
                ) : activeSource.machineDocumentId ? (
                  <span className="muted small">原始针迹已保存 · 尚未转换为可编辑对象</span>
                ) : null}
              </div>
              <div className="button-row">
                {activeSource.machineDocumentId && !activeSource.candidate ? (
                  <Button
                    variant="gold"
                    onClick={() => actions.convertMachineSource(activeSource.id)}
                    data-testid="machine-convert-top-button"
                    title="显式把已保存的原始机器针迹转换为可编辑的平针路径；原始文件保持不变"
                  >
                    <Icon name="refresh" size={15} /> 转换为可编辑对象
                  </Button>
                ) : (
                  <>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setAdoptSourceId(activeSource.id)}
                      disabled={activeSource.status === 'processing' || !activeSource.candidate}
                      title="打开采用面板，选择追加 / 更新 / 替换并查看影响摘要"
                    >
                      更多采用选项…
                    </Button>
                    <Button
                      variant="gold"
                      onClick={quickUseSource}
                      disabled={activeSource.status === 'processing' || !activeSource.candidate}
                      data-testid="artwork-adopt-button"
                      title="直接使用 / 更新此素材到当前画布；遇到手工修改保护时会打开确认面板"
                    >
                      <Icon name="check" size={15} /> {sourceButtonLabel}
                    </Button>
                  </>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="studio-target-copy">
                <Badge tone={planStatus.fresh ? 'ok' : planStatus.missing ? 'neutral' : 'warn'}>
                  {planStatus.fresh ? '针迹已同步' : planStatus.missing ? '尚未生成针迹' : planStatus.legacy ? '旧版计划 · 待更新' : '有修改 · 针迹待更新'}
                </Badge>
                <span className="studio-target-stats muted small ellipsis">
                  {formatNumber(project.embroidery.objects.length)} 对象 · {formatNumber(total)} 针迹记录 · {formatNumber(metrics.colorBlocks)} 同色连续段
                </span>
              </div>
              <div className="button-row">
                {activeJobDigitize ? (
                  <>
                    <Badge tone="warn">针迹计算中 {Math.round(state.progress * 100)}%</Badge>
                    <Button size="sm" variant="ghost" onClick={() => void actions.cancelDigitize()}>取消</Button>
                  </>
                ) : null}
              </div>
            </>
          )}
        </div>

        <div className="studio-stage studio-stage--embroidery">
          {activeSource ? (
            <ArtworkSourceCanvas
              source={activeSource}
              canvasWidthMm={project.design.canvas.widthMm}
              canvasHeightMm={project.design.canvas.heightMm}
              viewMode={sourceView}
              onViewModeChange={setSourceView}
            />
          ) : !hasPattern ? (
            emptyState
          ) : (
            patternCanvas
          )}
        </div>
        {activeSource ? null : canvasFooter}
      </main>

      <aside className="studio-rail studio-rail--right" aria-label="检查器">
        {activeSource || aiComposerOpen ? (
          <>
            <div className="studio-rail-tabs studio-rail-tabs--right">
              <span className="studio-source-inspector-title">
                <Icon name="image" size={14} /> {activeSource ? '素材检查器' : 'AI 生成图案'}
              </span>
            </div>
            <div className="studio-rail-scroll">
              {activeSource ? (
                <SourceInspector source={activeSource} onBackToPattern={backToPattern} />
              ) : (
                <AiConversation />
              )}
            </div>
          </>
        ) : (
          <>
            <div className="studio-rail-tabs studio-rail-tabs--right" role="tablist" aria-label="右侧检查器">
              <button type="button" role="tab" aria-selected={panel === 'properties'} className={panel === 'properties' ? 'studio-rail-tab is-active' : 'studio-rail-tab'} onClick={() => actions.setEmbroideryPanel('properties')}>
                <Icon name="pen" size={14} /> 属性
              </button>
              <button type="button" role="tab" aria-selected={panel === 'stitch'} className={panel === 'stitch' ? 'studio-rail-tab is-active' : 'studio-rail-tab'} onClick={() => actions.setEmbroideryPanel('stitch')}>
                <Icon name="needle" size={14} /> 针法
              </button>
              <button type="button" role="tab" aria-selected={panel === 'craft'} className={panel === 'craft' ? 'studio-rail-tab is-active' : 'studio-rail-tab'} onClick={() => actions.setEmbroideryPanel('craft')}>
                <Icon name="file" size={14} /> 工艺
              </button>
              <button type="button" role="tab" aria-selected={panel === 'issues'} className={panel === 'issues' ? 'studio-rail-tab is-active' : 'studio-rail-tab'} onClick={() => actions.setEmbroideryPanel('issues')}>
                <Icon name="alert" size={14} /> 问题
                {issues.length > 0 ? <span className={counts.fail > 0 ? 'studio-count is-fail' : 'studio-count'}>{issues.length}</span> : null}
              </button>
            </div>
            <div className="studio-rail-scroll">
              {viewMode === 'stitch' && hasStitches ? <StitchEditPanel /> : null}
              {panel === 'properties' ? <PatternInspector /> : null}
              {panel === 'stitch' ? (
                <StitchParamsPanel
                  directionActive={canvasTool === 'direction'}
                  onUseDirectionTool={() => {
                    if (viewMode !== 'shape') {
                      returnToShapeAfterPlayRef.current = false;
                      setStatus('paused');
                      setViewMode('shape');
                    }
                    setCanvasTool((value) => (value === 'direction' ? 'select' : 'direction'));
                  }}
                />
              ) : null}
              {panel === 'craft' ? <CraftPanel /> : null}
              {panel === 'issues' ? (
                <IssuesPanel
                  issues={issues}
                  onLocate={handleLocateIssue}
                  onRerun={(deterministic) => void actions.runQuality(deterministic)}
                />
              ) : null}
            </div>
            <div className="studio-rail-cta">
              {planCtaState === 'running' ? (
                <>
                  <div className="studio-cta-status"><span className="studio-spinner" /> 正在生成针迹 · {Math.round(state.progress * 100)}%</div>
                  <Button variant="ghost" size="sm" onClick={() => void actions.cancelDigitize()}>取消任务</Button>
                </>
              ) : planCtaState === 'missing' && project.embroidery.objects.length === 0 ? (
                <>
                  <p className="muted small">导入文件或使用 AI 生成图案后，对象会直接进入画布并可编辑。</p>
                  <Button variant="gold" onClick={() => { setLeftTab('sources'); setAddMenuOpen(true); }}>
                    <Icon name="plus" size={14} /> 添加素材
                  </Button>
                </>
              ) : planCtaState === 'missing' || planCtaState === 'stale' ? (
                <>
                  <p className="studio-cta-copy">
                    {planStatus.missing
                      ? '确认针法、颜色与工艺后生成针迹；完成后自动质检，并在底栏直接播放。'
                      : '对象颜色、形状、针法或工艺有修改；旧针迹保留作对照，更新后自动质检。'}
                  </p>
                  <Button variant="gold" size="lg" onClick={runDigitize} disabled={project.embroidery.objects.length === 0} data-testid="embroidery-primary-cta">
                    <Icon name="needle" size={15} /> {planStatus.missing ? '生成针迹' : '更新针迹'}
                  </Button>
                </>
              ) : planCtaState === 'fresh' ? (
                <>
                  {failedChecks > 0 ? (
                    <>
                      <p className="studio-cta-copy studio-cta-copy--fail">当前针迹有 {failedChecks} 项阻断问题；导出已锁住，修复后重新更新针迹。</p>
                      <Button variant="secondary" size="sm" onClick={() => { actions.setEmbroideryPanel('issues'); switchView('stitch'); }}>
                        <Icon name="alert" size={14} /> 查看问题
                      </Button>
                    </>
                  ) : currentQuality ? (
                    <>
                      <p className="studio-cta-copy studio-cta-copy--ok"><Icon name="check" size={14} /> 针迹已同步 · 自动质检通过 · 可导出 DST</p>
                      <div className="button-row">
                        <span className="muted small">底栏播放：Space 播放/暂停 · ←/→ 停止点</span>
                        <Button variant="ghost" size="sm" onClick={runDigitize} title="重新生成针迹（会进入待更新再发布）">重新生成</Button>
                      </div>
                    </>
                  ) : qualityBusy ? (
                    <p className="studio-cta-copy"><span className="studio-spinner" /> 正在质检当前计划…</p>
                  ) : (
                    <>
                      <p className="studio-cta-copy">当前计划尚未质检；阻断项仍会拦截导出。</p>
                      <Button variant="secondary" size="sm" onClick={() => void actions.runQuality(false)}>运行质检</Button>
                    </>
                  )}
                </>
              ) : null}
            </div>
          </>
        )}
      </aside>

      {adoptSource ? (
        <AdoptPanel
          source={adoptSource}
          onClose={() => setAdoptSourceId(null)}
        />
      ) : null}
    </div>
  );
}


