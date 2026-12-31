import { motifMembers, motifOf } from '../application/Motif';
import { MotifPlacement } from '../components/artwork/MotifPlacement';
import { HoopControl } from '../components/StitchSurface';
import { createPortal } from 'react-dom';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AEMB_ENGINE_REF,
  PLAYBACK_BASE_DURATION_MS,
  advancePlaybackCursor,
  isOutlineStitch,
  objectBounds,
  type PathObject,
  type StitchType,
} from '@aemb/core';
import type { StudioStage, StudioView, WorkbenchWorkflow } from '../application/WorkbenchWorkflow';
import { SequencePanel } from '../components/embroidery/SequencePanel';
import { sewingRows } from '../application/SequenceService';
import { BatchInspector } from '../components/embroidery/BatchInspector';
import { extendSelection } from '../state/selectionSlice';
import { useWorkspace } from '../state/workspace';
import { pendingImports } from '../state/pendingImports';
import { DesignCanvas, type CanvasTool } from '../components/DesignCanvas';
import { IconAction } from '../components/IconAction';
import { Badge, Button } from '../components/Controls';
import { Fade, switchTab } from '../components/Motion';
import { Select } from '../components/Select';
import { Icon, type IconName } from '../components/Icons';
import { formatNumber, STITCH_LABELS, threadHex } from '../lib/format';
import { deriveStitchStops } from '../lib/stitchOverlay';
import { supportedStitchTypes } from '../application/EngineCapabilityService';
import { StitchPlanService } from '../application/StitchPlanService';
import { issueCounts, presentIssues, type PresentedIssue } from '../application/ValidationPresentation';
import type { EmbroideryPanel } from '../state/shellSlice';
import type { ArtworkSource } from '../state/artworkTypes';
import {
  artworkSourceLabel,
  hasPendingSourceChanges,
  previewUrlOfSource,
} from '../state/artworkTypes';
import { AdoptPanel } from '../components/artwork/AdoptPanel';
import { PatternInspector } from '../components/artwork/ArtworkInspector';
import { PanelSection } from '../components/artwork/PanelSection';
import { StitchParamsPanel, CraftPanel, IssuesPanel } from '../components/embroidery/EmbroideryPanels';
import { StitchEditPanel } from '../components/embroidery/StitchEditPanel';
import { LetteringDialog } from '../components/embroidery/LetteringDialog';
import { NameBatchDialog } from '../components/embroidery/NameBatchDialog';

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
  { id: 'shape', label: '图形', icon: 'layers', title: '形状视图：编辑几何、对象颜色与默认外观' },
  { id: 'thread', label: '绣效', icon: 'grid', title: '绣线视图：按刺绣绣线颜色查看并编辑对象' },
  { id: 'stitch', label: '针迹', icon: 'needle', title: '针迹线视图：查看当前针迹计划并直接回放' },
];

function SourceThumb({ source }: { source: ArtworkSource }): JSX.Element {
  const url = previewUrlOfSource(source);
  if (url) return <img src={url} alt="" className="studio-source-thumb-img" draggable={false} />;
  return <Icon name={source.kind === 'ai' ? 'sparkles' : source.kind === 'reference' ? 'pin' : 'image'} size={18} />;
}

function sourceStatusText(source: ArtworkSource, rawDocumentId?: string | null): string {
  if (source.role === 'reference') return '参考图 · 不制版';
  if (source.status === 'processing') return '处理中…';
  if (source.status === 'error') return '处理失败 · 可重试';
  if (source.machineDocumentId && rawDocumentId === source.machineDocumentId) return '原始针迹 · 点击预览转换';
  if (source.adopted && hasPendingSourceChanges(source)) return '有更新未采用';
  if (source.adopted) return `已加入画布 r${source.adopted.revision}`;
  if (source.machineDocumentId && !source.candidate) return '原始针迹 · 可使用';
  return source.candidate ? '候选就绪 · 待使用' : '尚无候选';
}

export type ViewMemory = {epoch:number; adoption?:string; zoom:number; mode:StudioView; full:boolean; linen:boolean};
type StudioProps = {
  viewMemory: React.MutableRefObject<ViewMemory|undefined>;
  viewSlot: HTMLDivElement | null;
  onNoticeSlot: (slot: HTMLDivElement | null) => void;
  workflow: WorkbenchWorkflow;
  destination: StudioStage | 'craft' | null;
  onNavigate: (stage: StudioStage) => void;
  onArrive: (destination: null) => void;
};

export function StudioWorkspace({ viewMemory, viewSlot, onNoticeSlot, workflow, destination, onNavigate, onArrive }: StudioProps): JSX.Element {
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
  } = state;
  // Simulator/player and canvas overlays read the authoritative FinalStitchDocument.
  const finalDocument = StitchPlanService.finalDocument(project);
  const stitches = finalDocument?.stitches ?? project.stitches;
  const colorBlocks = finalDocument?.colorBlocks ?? project.colorBlocks;
  const total = stitches.length;
  const normalCount = useMemo(() => finalDocument?.statistics.normal ??
    stitches.reduce((count, stitch) => count + Number(stitch.kind === 'normal'), 0), [finalDocument, stitches]);
  const blocksByThread = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { threadColorId } of colorBlocks) counts.set(threadColorId, (counts.get(threadColorId) ?? 0) + 1);
    return counts;
  }, [colorBlocks]);
  const hasStitches = total > 0;
  const designObjects = project.design.objects;
  const hasPattern = designObjects.length > 0;
  const planKey = planStatus.plan ? `${planStatus.plan.id}:${planStatus.plan.inputDigest}:${total}` : 'none';
  const panel: EmbroideryPanel = state.shell.embroideryPanel;

  const memory = viewMemory.current?.epoch===state.projectEpoch ? viewMemory.current : undefined;
  const [viewMode, setViewMode] = useState<StudioView>(memory && memory.adoption===state.lastAdoption?.at
    ? memory.mode : workflow.source || project.embroidery.objects.length ? 'thread' : 'shape');

  const [pan, setPan] = useState(false);
  useEffect(() => { setPan(false); }, [viewMode]);
  const [canvasTool, setCanvasTool] = useState<StudioTool>('select');
  const [objectZoom, setObjectZoom] = useState(memory?.zoom ?? 1);
  const [centerRequest, setCenterRequest] = useState<{ x: number; y: number } | null>(null);
  const [showTravel, setShowTravel] = useState(false);
  const [showUnderlay, setShowUnderlay] = useState(true);
  const zoomBy = useCallback((direction: 1 | -1) => setObjectZoom(value => {
    const next = viewMode === 'shape' ? value + direction * 0.1 : value * (direction > 0 ? 1.4 : 1 / 1.4);
    return Math.max(0.25, Math.min(8, Number(next.toFixed(2))));
  }), [viewMode]);
  useEffect(() => {
    const zoom = (event: Event) => {
      const direction = (event as CustomEvent<string>).detail;
      if (direction === 'reset') setObjectZoom(1);
      else if (direction === 'in' || direction === 'out') zoomBy(direction === 'in' ? 1 : -1);
    };
    window.addEventListener('aemb:zoom', zoom);
    return () => window.removeEventListener('aemb:zoom', zoom);
  }, [zoomBy]);
  const [showGrid, setShowGrid] = useState(false);
  const [linen, setLinen] = useState(memory?.linen ?? true);
  const [fullView,setFullView] = useState(memory?.full ?? false);
  useLayoutEffect(()=>{
    viewMemory.current={epoch:state.projectEpoch,adoption:state.lastAdoption?.at,zoom:objectZoom,mode:viewMode,linen,full:fullView};
  },[viewMemory,state.projectEpoch,state.lastAdoption?.at,objectZoom,viewMode,linen,fullView]);
  const [expanded, setExpanded] = useState(false);
  const [cursor, setCursor] = useState(() => total);
  const [status, setStatus] = useState<'idle' | 'playing' | 'paused' | 'stopped' | 'completed'>('idle');
  const [speed, setSpeed] = useState<'0.5' | '1' | '2' | '4' | '8' | '16'>('1');
  const [leftTab, setLeftTab] = useState<LeftTab>(workflow.source ? 'sources' : 'objects');
  const [adoptSourceId, setAdoptSourceId] = useState<string | null>(null);
  const [lettering, setLettering] = useState<{ target: PathObject | null } | null>(null);
  const [batchTarget, setBatchTarget] = useState<PathObject | null>(null);

  const floatRef = useRef(0);
  const cursorRef = useRef(0);
  const lastPlanKeyRef = useRef<string | null>(null);
  const pendingShowStitchRef = useRef(false);
  const returnToShapeAfterPlayRef = useRef(false);
  const lastAutoUpdateRef = useRef('');
  const lastAutoStartRef = useRef('');
  const canPlay = hasStitches && planStatus.fresh;
  const canScrub = hasStitches && planStatus.fresh;
  const autoAllowed = state.shell.overlay !== 'simplify' && StitchPlanService.canAutoDigitize(project);
  const manualEdits = StitchPlanService.stitchEditCount(project);
  const redoEdits = project.stitchEditing?.editLayer.redo.length ?? 0;
  const hasStitchHistory = workflow.hasHistory;
  const staleLocked = Boolean(planStatus.plan && !planStatus.fresh);
  const selectedId = state.selectedId;
  const selection = useMemo(() => new Set(state.selectedIds), [state.selectedIds]);
  const anchor = useRef<string | null>(null);
  const railRef = useRef<HTMLElement>(null);
  const activeRailButton = useRef<HTMLButtonElement>(null);
  const lastRailTab = useRef(leftTab);
  const designById = useMemo(() => new Map(designObjects.map(item => [item.id, item])), [designObjects]);
  const embroideryByDesign = useMemo(() => new Map(project.embroidery.objects.map(item => [item.designObjectId, item])), [project.embroidery.objects]);
  const selectedDesign = selectedId ? designById.get(selectedId) ?? null : null;
  const [localGroup,setLocalGroup] = useState<string>();
  const first = designById.get(state.selectedIds[0] ?? '');
  const groupId = first && motifOf(first)?.id;
  const members = useMemo(()=>groupId ? motifMembers(designObjects,groupId) : [],[designObjects,groupId]);
  const whole = groupId && groupId!==localGroup && members.length===selection.size && members.every(o=>selection.has(o.id));
  const groupSource = groupId ? artworkSources.find(source => source.id === first?.sourceRef.artworkSourceId) : undefined;
  const groupName = groupSource?.name ?? members[0]?.name;
  const selectGroup = (id:string) => {
    setLocalGroup(undefined);
    actions.selectObjects(motifMembers(designObjects,id).map(o=>o.id));
    actions.setEmbroideryPanel('properties');
    setCanvasTool('select');
  };
  const editRegion = (id:string) => {
    const object = designById.get(id);
    setLocalGroup(object && motifOf(object)?.id);
    actions.selectObjects([id]);
    actions.setEmbroideryPanel('properties');
    setCanvasTool('select');
    setLeftTab('objects');
    // Below the two-panel breakpoint the drawer hides the properties being edited.
    setExpanded(!window.matchMedia('(max-width: 1090px)').matches);
  };
  useEffect(()=>{
    if (canvasTool==='node' && whole && first) {
      setLocalGroup(groupId);
      actions.selectObjects([first.id]);
    }
  },[actions,canvasTool,first,groupId,whole]);
  useEffect(()=>{
    if (!groupId || viewMode==='stitch') return;
    const leave = (event:KeyboardEvent)=>{
      if(event.isComposing || state.shell.overlay || document.querySelector('[role=dialog]') ||
        (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,[contenteditable=true]'))) return;
      if(whole && (event.ctrlKey||event.metaKey) && event.key.toLowerCase()==='d') {
        event.preventDefault();
        event.stopImmediatePropagation();
        actions.duplicateMotif(groupId);
        return;
      }
      if(event.key==='Escape' && localGroup===groupId) {
        event.stopImmediatePropagation();
        selectGroup(localGroup);
      }
    };
    window.addEventListener('keydown',leave,true);
    return ()=>window.removeEventListener('keydown',leave,true);
  },[localGroup,groupId,state.shell.overlay,actions,designObjects,whole,viewMode]);
  const selectedPath = selectedDesign?.type === 'path' ? (selectedDesign as PathObject) : null;
  const selectedEmb = selectedId ? embroideryByDesign.get(selectedId) ?? null : null;
  useEffect(() => {
    const switchedTab = lastRailTab.current !== leftTab;
    lastRailTab.current = leftTab;
    if (!selection.size || (!switchedTab && selection.size > 1)) return;
    railRef.current?.querySelector('.studio-object-row.is-active, .studio-seq-row.is-active, .studio-thread-row.is-active')
      ?.scrollIntoView({ block: 'nearest' });
  }, [leftTab, selection]);
  const engineTypes = useMemo(() => supportedStitchTypes(state.appInfo?.engine ?? null), [state.appInfo?.engine]);
  const adoptSource = adoptSourceId ? artworkSources.find((source) => source.id === adoptSourceId) ?? null : null;
  const productionSources = useMemo(
    () => artworkSources.filter((source) => source.role === 'production').slice().reverse(),
    [artworkSources],
  );
  const patternObjects = useMemo(() => [...designObjects].sort((a, b) => b.zOrder - a.zOrder), [designObjects]);
  const sequenceRows = useMemo(
    () =>
      sewingRows(project)
        .map((embroidery) => ({
          embroidery,
          design: designById.get(embroidery.designObjectId) ?? null,
        })),
    [designById, project.embroidery.objects],
  );
  const threadUsage = useMemo(() => {
    const countsByThread = new Map<string, number>();
    for (const item of project.embroidery.objects) countsByThread.set(item.threadColorId, (countsByThread.get(item.threadColorId) ?? 0) + 1);
    return countsByThread;
  }, [project.embroidery.objects]);

  const selectedThreads = useMemo(() => new Set(project.embroidery.objects
    .filter(row => selection.has(row.designObjectId)).map(row => row.threadColorId)), [project.embroidery.objects, selection]);

  const issues = useMemo(
    () => presentIssues(project, currentQuality, state.validation, planStatus),
    [project, currentQuality, state.validation, planStatus],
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
  const canvasProject = useMemo(
    () => (finalDocument ? { ...project, stitches: finalDocument.stitches, colorBlocks: finalDocument.colorBlocks } : project),
    [project, finalDocument],
  );
  const clock = useMemo(
    () => ({ baseDurationMs: PLAYBACK_BASE_DURATION_MS, speed: Number(speed), totalStitches: total }),
    [speed, total],
  );
  const progress = total > 0 ? cursor / total : 0;
  const stops = useMemo(() => deriveStitchStops(canvasProject), [canvasProject]);
  const activeJobDigitize = activeJob?.kind === 'digitize';
  const stitchEditingEnabled =
    viewMode === 'stitch' &&
    hasStitches &&
    planStatus.fresh &&
    status !== 'playing' &&
    cursor >= total &&
    !activeJobDigitize &&
    Boolean(project.stitchEditing);
  const rawMachinePlan = workflow.source;
  const gate = state.exportReadiness;
  const machineSource = rawMachinePlan && artworkSources.find(item => item.machineDocumentId === rawMachinePlan.documentId);

  useEffect(() => {
    if (rawMachinePlan && designObjects.length === 0) {
      setViewMode((prev) => (prev === 'shape' ? 'thread' : prev));
    }
  }, [rawMachinePlan?.documentId, designObjects.length]);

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
    }
    pendingShowStitchRef.current = false;
  }, [hasStitches, planKey, planStatus.fresh, planStatus.plan, setCursorValue, total]);

  useEffect(() => {
    if (!planStatus.fresh && status === 'playing') setStatus('paused');
  }, [planStatus.fresh, status]);

  // Entering the canvas is enough to start the first stitch plan: no manual
  // "生成针迹" click is required. A failed/cancelled attempt is retried only
  // after the normalized stitch input changes, which prevents an automatic loop.
  useEffect(() => {
    if (activeSourceId || activeJob || project.embroidery.objects.length === 0) return undefined;
    if (planStatus.plan || planStatus.fresh || planStatus.legacy) return undefined;
    if (!autoAllowed) return undefined;
    const key = StitchPlanService.computeInputDigest(project, AEMB_ENGINE_REF);
    if (lastAutoStartRef.current === key) return undefined;
    const timer = window.setTimeout(() => {
      lastAutoStartRef.current = key;
      void actions.digitize(undefined, 'auto');
    }, 160);
    return () => window.clearTimeout(timer);
  }, [actions, autoAllowed, activeJob, activeSourceId, planStatus.fresh, planStatus.legacy, planStatus.plan, project]);

  // ZigZag-style live property feedback: once a plan exists, edits to shape,
  // colour, stitch type, thread or sequence refresh the stitch lines automatically.
  // Keep the view untouched, debounce rapid edits, and never loop on a failed job.
  useEffect(() => {
    if (!autoAllowed || activeSourceId || !planStatus.plan || planStatus.fresh || planStatus.legacy || activeJobDigitize) return undefined;
    const key = `${project.design.revision}:${planStatus.plan.id}`;
    if (lastAutoUpdateRef.current === key) return undefined;
    const timer = window.setTimeout(() => {
      lastAutoUpdateRef.current = key;
      void actions.digitize(undefined, 'auto');
    }, 380);
    return () => window.clearTimeout(timer);
  }, [actions, autoAllowed, activeJobDigitize, activeSourceId, planStatus.fresh, planStatus.legacy, planStatus.plan, project.design.revision]);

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

  // A newly adopted design opens in the stitched view.
  const lastAdoptionAt = state.lastAdoption?.at ?? null;
  const seenAdoption = useRef(lastAdoptionAt);
  useEffect(() => {
    if (seenAdoption.current === lastAdoptionAt) return;
    seenAdoption.current = lastAdoptionAt;
    if (!lastAdoptionAt) return;
    setViewMode('thread');
    setCanvasTool('select');
    setLeftTab('objects');
    actions.setEmbroideryPanel('properties');
  }, [lastAdoptionAt, actions]);

  const switchView = (mode: StudioView): void => {
    if (focusedStitchIndex !== null) actions.focusStitch(null, 'properties');
    if (mode === 'shape') {
      if (panel === 'issues') actions.setEmbroideryPanel('properties');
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
    if (mode === 'stitch') actions.setEmbroideryPanel('properties');
    setCanvasTool('select');
    // The Thread and Stitch Lines views need a plan to show. Mirror ZigZag's
    // live planning: switching to them asks for a plan when none exists yet.
    if (!planStatus.plan && project.embroidery.objects.length > 0 && !activeJobDigitize) {
      void actions.digitize(undefined, 'auto');
    }
  };

  const selectView = (mode: StudioView) => {
    if (mode === viewMode) switchView(mode);
    else switchTab('view', () => switchView(mode));
  };

  // Consume each explicit route once. A navigation must never confirm a rework,
  // adopt a preview or kick off a second digitize job alongside the debounce.
  useLayoutEffect(() => {
    if (!destination) return;
    const mode: StudioView = destination === 'objects' ? 'shape' : destination === 'craft' ? viewMode
      : workflow.fresh ? 'stitch' : 'thread';
    const target: EmbroideryPanel = destination === 'quality' ? 'issues'
      : destination === 'craft' || (destination === 'stitches' && !workflow.fresh) ? 'craft' : 'properties';
    if (focusedStitchIndex !== null) actions.focusStitch(null, target);
    actions.focusEmbroidery(target);
    pendingShowStitchRef.current = false;
    returnToShapeAfterPlayRef.current = false;
    setStatus('idle');
    setCursorValue(total);
    setCanvasTool('select');
    setViewMode(mode);
    if (destination === 'objects') setLeftTab('objects');
    if (destination === 'stitches') setLeftTab(rawMachinePlan ? 'threads' : 'sequence');
    onArrive(null);
  }, [destination, actions, focusedStitchIndex, onArrive, rawMachinePlan, setCursorValue, total, viewMode, workflow.fresh]);

  useEffect(() => {
    const viewHandler = (event: Event): void => {
      const mode = (event as CustomEvent<StudioView>).detail;
      if (mode === 'shape' || mode === 'thread' || mode === 'stitch') selectView(mode);
    };
    window.addEventListener('aemb:view', viewHandler);
    return () => window.removeEventListener('aemb:view', viewHandler);
  });

  const centerOnStitch = useCallback((index: number) => {
    const row = stitches[index];
    if (!row) return;
    setObjectZoom(zoom => Math.max(4, zoom));
    setCenterRequest({ x: row.x, y: row.y });
  }, [stitches]);

  const inspectStitch = (index: number) => {
    const row = finalDocument?.stitches[index];
    if (!row || !planStatus.fresh || activeJobDigitize) return;
    returnToShapeAfterPlayRef.current = false;
    setStatus('idle');
    setCursorValue(total);
    setViewMode('stitch');
    actions.focusStitch(null, 'properties');
    actions.selectStitches([row.id]);
    centerOnStitch(index);
  };

  useEffect(() => {
    if (destination || focusedStitchIndex === null || !stitches[focusedStitchIndex] || activeSourceId) return;
    returnToShapeAfterPlayRef.current = false;
    setViewMode('stitch');
    setCursorValue(total);
    setStatus('idle');
    centerOnStitch(focusedStitchIndex);
  }, [activeSourceId, destination, focusedStitchIndex, stitches, centerOnStitch, setCursorValue, total]);

  // ZigZag-like stitch player shortcuts: Space plays/pauses, arrows jump between
  // stops (colour changes / machine stops), Home/End go to the ends.
  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      if (state.shell.overlay || activeSourceId) return;
      if (!planStatus.plan || !hasStitches) return;
      if (document.querySelector('[role=dialog]:not([inert] *)')) return;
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
      if (document.querySelector('[role=dialog]:not([inert] *)')) return;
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
        if (state.selectedIds.length) {
          event.preventDefault();
          if (selectedId) actions.deleteObject(selectedId);
          else actions.deleteObjects(state.selectedIds);
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [actions, activeSourceId, selectedId, state.selectedIds, state.shell.overlay, viewMode]);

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

  const selectPatternObject = (id: string, event: React.MouseEvent, inSequence = false): void => {
    const start = anchor.current && selection.has(anchor.current) ? anchor.current : state.selectedIds[0];
    const range = event.shiftKey && start ? {
      anchor: start,
      order: inSequence ? sequenceRows.map(row => row.embroidery.designObjectId) : patternObjects.map(row => row.id),
    } : undefined;
    if (!range) anchor.current = id;
    const target = designById.get(id);
    setLocalGroup(target && !range && !event.ctrlKey && !event.metaKey ? motifOf(target)?.id : undefined);
    actions.selectObjects(extendSelection(state.selectedIds, id, event.ctrlKey || event.metaKey, range));
    if (viewMode === 'stitch') setViewMode('shape');
    setCanvasTool('select');
    const object = designById.get(id);
    actions.setEmbroideryPanel(inSequence || (viewMode === 'stitch' && !(object?.type === 'path' && object.lettering))
      ? 'stitch' : 'properties');
  };

  const continueSource = (source: ArtworkSource): void => {
    if (source.machineDocumentId) {
      // Conversion is only a preview. The raw plan stays active until explicit adoption.
      if (actions.convertMachineSource(source.id)) setAdoptSourceId(source.id);
      return;
    }
    actions.continueSourceInCreation(source.id);
  };

  const runDigitize = (): void => {
    pendingShowStitchRef.current = true;
    void actions.digitize();
  };

  const handleLocateIssue = (issue: PresentedIssue): void => {
    if (issue.stitchIndex !== undefined) {
      if (issue.objectId) actions.selectObjects([issue.objectId]);
      if (!stitches[issue.stitchIndex]) return;
      actions.focusStitch(issue.stitchIndex, 'issues');
      if (focusedStitchIndex === issue.stitchIndex) centerOnStitch(issue.stitchIndex);
    } else if (issue.objectId) {
      actions.selectObjects([issue.objectId]);
      actions.setEmbroideryPanel('stitch');
    } else if (issue.category === 'machine') {
      actions.setEmbroideryPanel('craft');
    } else {
      actions.setEmbroideryPanel('issues');
    }
  };

  const drawing = viewMode === 'shape' && (canvasTool === 'rectangle' || canvasTool === 'ellipse' ||
    canvasTool === 'pen' || canvasTool === 'curve');
  const previews = useMemo(() => pendingImports(state), [state.importDraft, project]);
  const pending = previews.find(item => item.id === state.importDraft.activeId) ?? previews[0];
  const resumeImport = () => {
    if (pending) actions.selectImportItem(pending.id);
    actions.openCreation('import');
  };
  const startLettering = () => {
    if (status === 'playing') pausePlayback();
    setLettering({ target: null });
  };
  const emptyState = (
    <div className="studio-empty studio-empty--artwork" data-testid="empty-editor">
      <Icon name="needle" size={28} />
      <h2>{pending ? '预览尚未加入画布' : '从哪里开始？'}</h2>
      <p>{pending ? '将预览加入画布后，即可保存和导出图案。' : `画布 ${project.design.canvas.widthMm} × ${project.design.canvas.heightMm} mm，添加对象后自动生成针迹。`}</p>
      <div className="studio-empty-actions">
        <button type="button" className={pending ? 'studio-start-card' : 'studio-start-card studio-start-card--gold'} onClick={() => actions.openCreation('ai')} data-testid="empty-ai-start">
          <Icon name="sparkles" size={22} />
          <strong>AI 创作</strong>
          <span>描述想画的图案，或添加图片修改</span>
        </button>
        <button type="button" className={pending ? 'studio-start-card studio-start-card--gold' : 'studio-start-card'} onClick={resumeImport} data-testid="empty-import-start">
          <Icon name="file" size={22} />
          <strong>{pending ? '继续处理' : '添加图案'}</strong>
          <span className="ellipsis" title={pending?.fileName}>{pending?.fileName ?? '可直接拖入图片、SVG 或机器文件'}</span>
        </button>
        <button type="button" className="studio-start-card" data-testid="empty-lettering-start"
          disabled={!!rawMachinePlan || !!activeSourceId} onClick={startLettering}>
          <Icon name="lettering" size={22} />
          <strong>添加绣字</strong>
          <span>绣一行文字，或制作批量姓名贴</span>
        </button>
        <button type="button" className="studio-start-card" data-testid="empty-draw-start" onClick={() => {
          switchView('shape');
          setCanvasTool('rectangle');
          setLeftTab('objects');
          actions.focusEmbroidery('properties');
        }}>
          <Icon name="pen" size={22} />
          <strong>直接绘制</strong>
          <span>拖出矩形，或选用椭圆和钢笔</span>
        </button>
      </div>
    </div>
  );

  const patternCanvas = (
    <div className="studio-pattern-canvas" data-view-mode={viewMode}>
      <div className="studio-tool-rail" role="toolbar" aria-label="画布工具">
        {viewMode === 'thread' && (
          <div className="studio-tool-group">
            <button type="button" className="studio-tool-btn" aria-label="选择对象" title="选择对象" aria-pressed={!pan} onClick={() => setPan(false)}>
              <Icon name="cursor" size={19}/>
            </button>
            <button type="button" className="studio-tool-btn" aria-label="平移画布" title="放大后拖动画布" aria-pressed={pan} onClick={() => setPan(true)}>
              <Icon name="hand" size={19}/>
            </button>
          </div>
        )}
        {viewMode === 'shape' ? (
          <div className="studio-tool-group">
            {TOOL_BUTTONS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={canvasTool === item.id ? 'studio-tool-btn is-active' : 'studio-tool-btn'}
                title={item.title}
                aria-label={item.label} aria-pressed={canvasTool === item.id}
                onClick={() => setCanvasTool(item.id)}
              >
                <Icon name={item.icon} size={17} />
              </button>
            ))}
            <span className="studio-tool-sep" />
            <button type="button" className="studio-tool-btn" title="简化设计…" aria-label="简化设计" onClick={() => actions.openOverlay('simplify')} disabled={project.embroidery.objects.length === 0}>
              <Icon name="refresh" size={17} />
            </button>
          </div>
        ) : null}
        <div className="studio-tool-group studio-tool-group--zoom">
          <button type="button" className="studio-tool-btn" title="缩小 (-)" aria-label="缩小" onClick={() => zoomBy(-1)}>
            <Icon name="minus" size={18} />
          </button>
          <span className="studio-zoom-label">{Math.round(objectZoom * 100)}%</span>
          <button type="button" className="studio-tool-btn" title="放大 (+)" aria-label="放大" onClick={() => zoomBy(1)}>
            <Icon name="plus" size={18} />
          </button>
          <span className="studio-tool-sep" />
          <button type="button" className="studio-tool-btn" title="适合窗口 (Ctrl+0)" aria-label="适合窗口" onClick={() => setObjectZoom(1)}>
            <Icon name="fit" size={17} />
          </button>
          <button type="button" className={'studio-tool-btn' + (linen ? ' is-active' : '')} title="切换棉麻或纯色。方形棉麻绣效中，针迹能放进圆框且网格和走线均关闭时显示金色圆框。" aria-label="棉麻布面" aria-pressed={linen} onClick={() => setLinen(v => !v)}><Icon name="fabric" size={15}/></button>
          {viewMode==='thread' && <HoopControl project={canvasProject} linen={linen} full={fullView}
            guides={showGrid||showTravel} toggle={()=>setFullView(v=>!v)}/>}
          <button type="button" className={showGrid ? 'studio-tool-btn is-active' : 'studio-tool-btn'} title="显示/隐藏网格" aria-label="切换网格" onClick={() => setShowGrid((value) => !value)}>
            <Icon name="grid" size={17} />
          </button>
          {viewMode !== 'shape' && (
            <button type="button" className="studio-tool-btn"
              title={viewMode === 'thread' ? '显示或隐藏跳针路径' : '显示或隐藏打底线'}
              aria-label={viewMode === 'thread' ? '跳针路径' : '打底线'}
              aria-pressed={viewMode === 'thread' ? showTravel : showUnderlay}
              onClick={() => viewMode === 'thread' ? setShowTravel(v => !v) : setShowUnderlay(v => !v)}>
              <Icon name={viewMode === 'thread' ? 'nodes' : 'layers'} size={17}/>
            </button>
          )}
        </div>
      </div>
      <div className="studio-pattern-stage">
        <DesignCanvas
          project={canvasProject}
          selectedId={selectedId}
          selectedIds={state.selectedIds}
          zoom={objectZoom}
          pan={pan && viewMode === 'thread'}
          nodeEdit={viewMode === 'shape' && canvasTool === 'node'}
          tool={viewMode === 'shape' ? (canvasTool as CanvasTool) : 'select'}
          selectOnly={viewMode !== 'shape'}
          showGrid={showGrid}
          linen={linen}
          fullView={fullView}
          groupDrag={o=>canvasTool==='select' && motifOf(o)?.id!==localGroup}
          onEditRegion={id=>{switchView('shape');editRegion(id);}}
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
                  onSelectStitches: (ids) => {
                    if (focusedStitchIndex !== null || panel !== 'properties') actions.focusStitch(null, 'properties');
                    actions.selectStitches(ids);
                  },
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
          onSelect={(id, additive) => {
            anchor.current = id;
            if (status === 'playing') pausePlayback();
            if (id) {
              const object=designById.get(id);
              const motif=object && motifOf(object);
              if(motif && !additive && canvasTool==='select' && localGroup!==motif.id) selectGroup(motif.id);
              else {
                if (!motif || localGroup!==motif.id) setLocalGroup(undefined);
                actions.selectObjects(extendSelection(state.selectedIds, id, !!additive));
              }
              actions.setEmbroideryPanel('properties');
            } else {
              setLocalGroup(undefined);
              actions.selectObjects([]);
            }
          }}
          onZoom={zoomBy}
          centerRequest={centerRequest}
          showTravel={viewMode === 'stitch' || showTravel}
          showUnderlay={viewMode === 'stitch' && showUnderlay}
          onCreatePath={(rings, kind) => {
            actions.createManualPath(rings, kind);
            actions.setEmbroideryPanel('properties');
          }}
          onInsertPoint={actions.insertPathPoint}
          onDeletePoint={actions.deletePathPoint}
          direction={viewMode === 'shape' ? directionInfo : null}
          onDirectionChange={(objectId, angleDeg, center) => actions.setFillDirection(objectId, angleDeg, center)}
        />
      </div>
    </div>
  );

  const toggleRail = (id: LeftTab) => {
    if (!expanded) {
      setLeftTab(id);
      setExpanded(true);
    } else if (leftTab === id) {
      setExpanded(false);
    } else if (railRef.current?.getAnimations().some(animation => animation instanceof CSSTransition)) {
      // A stationary snapshot of a moving drawer would obscure the dock.
      setLeftTab(id);
    } else {
      switchTab('rail', () => setLeftTab(id));
    }
  };

  const inspectPanel = (next: EmbroideryPanel) => {
    if (next === panel && next !== 'issues') return;
    switchTab('inspector', () => {
      if (next === 'issues') onNavigate('quality');
      else actions.setEmbroideryPanel(next);
    });
  };

  const quickBar = selectedDesign && viewMode !== 'stitch' ? (
    <div
      className="studio-quickbar"
      role="toolbar"
      aria-label="选中对象快捷操作"
      data-testid="object-quickbar"
    >
      <span className="studio-quickbar-name ellipsis" title={selectedDesign.name}>{selectedDesign.name}</span>
      {selectedPath && selectedEmb ? (
        <>
          <span className="studio-quickbar-sep" />
          <span className="studio-quick-color" style={{ background: selectedPath.fillColor }} title="对象颜色（同步到绣线）" />
          <Select
            className="quick-select studio-quick-select"
            aria-label="对象颜色（同步到绣线）"
            title="对象颜色（同步到绣线）"
            value={selectedEmb.threadColorId}
            disabled={selectedDesign.locked}
            onChange={event => actions.setObjectsThreadColor([selectedDesign.id], event.target.value)}
          >
            {project.embroidery.threadPalette.map((thread) => (
              <option key={thread.id} value={thread.id}>{thread.name}</option>
            ))}
          </Select>
          <Select
            className="quick-select studio-quick-select"
            aria-label="针法类型"
            title="针法类型"
            value={selectedEmb.stitchType}
            disabled={selectedDesign.locked}
            onChange={(event) => actions.updateObjectStyles([selectedDesign.id], { stitchType: event.target.value as StitchType })}
          >
            {(Object.keys(STITCH_LABELS) as StitchType[]).map((type) => (
              <option key={type} value={type} disabled={!engineTypes.includes(type) || (!!selectedPath.openContours && !isOutlineStitch(type))}>
                {STITCH_LABELS[type]}{engineTypes.includes(type) ? '' : '（未开放）'}
              </option>
            ))}
          </Select>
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
          <button type="button" className="studio-quick-icon" title="复制对象 (Ctrl+D)" aria-label="复制对象" onClick={() => whole && groupId ? actions.duplicateMotif(groupId) : actions.duplicateObject(selectedPath.id)}>
            <Icon name="copy" size={15} />
          </button>
        </>
      ) : null}
      <button type="button" className="studio-quick-icon studio-quick-icon--danger" title="删除对象 (Delete)" aria-label="删除对象" onClick={() => actions.deleteObject(selectedDesign.id)}>
        <Icon name="trash" size={15} />
      </button>
    </div>
  ) : null;

  // Keep transient controls outside the viewport measured by DesignCanvas.
  const playbackLocked = viewMode === 'stitch' && hasStitches && planStatus.fresh && cursor < total;
  const canvasNotice = hasStitchHistory && !planStatus.fresh ? (
    <div className="studio-canvas-lock-tag" role="status">
      <Icon name="alert" size={14} />
      <span>已保留 {manualEdits} 次手工修针{redoEdits ? '，可重做 ' + redoEdits + ' 次' : ''}，自动更新已暂停。</span>
    </div>
  ) : staleLocked && viewMode !== 'shape' ? (
    <div className="studio-canvas-lock-tag" role="status">
      <Icon name="alert" size={14} />
      <span>当前针迹为旧版，更新后可继续{viewMode === 'thread' ? '回放' : '修针和回放'}。</span>
    </div>
  ) : playbackLocked ? (
    <div className="studio-canvas-lock-tag" role="status">
      <Icon name="info" size={14} />
      <span>回放中暂时无法修针</span>
      <Button size="sm" variant="secondary" onClick={() => { setStatus('idle'); setCursorValue(total); }}>返回完整针迹</Button>
    </div>
  ) : !planStatus.plan && viewMode !== 'shape' ? (
    <div className="studio-canvas-view-building" role="status">
      {activeJobDigitize ? (
        <><span className="studio-spinner" /> 正在生成针迹以显示{viewMode === 'thread' ? '绣线' : '针迹线'}… {Math.round(state.progress * 100)}%</>
      ) : (
        <>{autoAllowed ? '正在准备' : '生成针迹后即可查看'}{viewMode === 'thread' ? '绣线' : '针迹线'}。</>
      )}
    </div>
  ) : null;

  const stageHint = !hasPattern && !hasStitches && !drawing ? '开始设计'
    : drawing
    ? canvasTool === 'pen' || canvasTool === 'curve' ? '单击加点，双击、Enter 或点击起点闭合，Esc 取消' : '在画布上拖动绘制，按 Esc 退出'
    : viewMode === 'shape' && canvasTool === 'node' && selectedPath?.lettering ? '编辑节点前，请在属性中将绣字转为普通图形'
    : viewMode === 'shape' && canvasTool === 'node' ? '拖动节点，双击路径段加点，双击节点或按 Del 删除'
    : stitchEditingEnabled && panel !== 'issues' ? '单击选针 · Shift/Ctrl 多选 · 拖动框选或移动 · 双击线段插针 · Esc 取消'
    : panel === 'issues' && workflow.fresh ? (issues.length ? '点击问题定位到针位或对象' : '检查当前针迹')
    : rawMachinePlan && hasPattern ? '当前导出只含机器针迹，画布图形尚未制版'
    : rawMachinePlan && workflow.fresh ? (workflow.canCopyOriginal ? '原始针迹' : '当前针迹')
    : viewMode === 'shape' ? (selection.size ? `已选 ${selection.size} 个对象` : '选择对象，调整轮廓与绣线')
    : rawMachinePlan && !workflow.fresh ? '请重新导入原始文件'
    : !workflow.fresh ? (hasStitchHistory ? '核对手修后更新针迹' : autoAllowed ? '正在准备绣效' : '确认工艺后更新针迹')
    : viewMode === 'thread' ? '检查绣线和走线顺序' : '选择针位，查看坐标与针长';

  const canvasFooter = (
    <footer className="studio-canvas-footer" aria-label="针迹播放与画布视图" data-view-mode={viewMode}>
      <div className="studio-footer-player">
        {viewMode === 'shape' && hasStitches ? (
          <button className="player-collapsed" type="button" onClick={togglePlay} disabled={!canPlay} data-testid="player-play"><Icon name="play" size={14}/>播放绣程</button>
        ) : planStatus.plan && hasStitches ? (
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
                {total > 0 && colorBlocks.length <= 320
                  ? colorBlocks.map((block, index) => (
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
            <span className="studio-player-count" data-testid="player-count" title="回放包含普通针、跳针、剪线、换色、停机和结束指令">
              <strong>{formatNumber(cursor)}</strong> / {formatNumber(total)} 条记录
            </span>
            <label className="studio-footer-speed" title="播放速度">
              <Select
                className="input select studio-footer-speed-select"
                aria-label="播放速度"
                value={speed}
                onChange={(event) => setSpeed(event.target.value as typeof speed)}
                disabled={!canScrub}
              >
                {(['0.5', '1', '2', '4', '8', '16'] as const).map((value) => (
                  <option key={value} value={value}>{value}×</option>
                ))}
              </Select>
            </label>
          </>
        ) : (
          <span className="studio-footer-hint">
            {activeJobDigitize ? (
              <>正在准备回放</>
            ) : project.embroidery.objects.length === 0 ? (
              '添加内容后生成针迹'
            ) : null}
          </span>
        )}
      </div>
      <span className="studio-summary">{project.design.canvas.widthMm} × {project.design.canvas.heightMm} mm
        {workflow.fresh && <> · 普通针 {formatNumber(normalCount)} · {blocksByThread.size} 色</>}
      </span>
    </footer>
  );

  return (
    <div className={'studio-workspace studio-workspace--unified' + (expanded ? ' has-panel' : '')}>
      {viewSlot && createPortal(
        <div className="studio-view-toggle" role="tablist" aria-label="画布视图">
          {VIEW_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              role="tab"
              aria-selected={viewMode === option.id}
              className={viewMode === option.id ? 'studio-view-tab is-active' : 'studio-view-tab'}
              title={option.title}
              onClick={() => selectView(option.id)}
              data-testid={`view-${option.id}`}
            >
              {option.label}
            </button>
          ))}
        </div>,
        viewSlot,
      )}
      {batchTarget && <NameBatchDialog target={batchTarget} onClose={() => setBatchTarget(null)} />}
      {lettering && <LetteringDialog project={project} target={lettering.target} suspended={state.closePromptOpen}
        onClose={() => setLettering(null)}
        onApply={(settings, parts, threadId) => {
          if (!actions.applyLettering({ target: lettering.target, settings, parts, threadId })) return;
          setLettering(null);
          switchView('shape');
          setPan(false);
          setCanvasTool('select');
          actions.setEmbroideryPanel('properties');
        }} />}
      <nav className="studio-dock" aria-label="工具">
        <button onClick={() => actions.openCreation('ai')} data-testid="open-creation"><Icon name="sparkles"/>创作</button>
        <button onClick={() => actions.openCreation('import')} data-testid="tool-import"><Icon name="image"/>添加图案</button>

        <button onClick={() => { switchView('shape'); setCanvasTool('rectangle'); setExpanded(false); }} aria-pressed={drawing} data-testid="tool-draw"><Icon name="pen"/>绘制</button>
        <button data-testid="tool-lettering" disabled={!!rawMachinePlan || !!activeSourceId}
          title={rawMachinePlan ? '请先将机器针迹转换为图形' : activeSourceId ? '请先结束素材预览' : '添加单行绣字'}
          onClick={startLettering}>
          <Icon name="lettering"/>绣字
        </button>
        <hr/>
        {([['objects','layers','图层'],['sources','folder','素材'],['sequence','order','绣序'],['threads','spool','绣线']] as const).map(([id,icon,label]) =>
          <button key={id} onClick={() => toggleRail(id)} data-testid={'rail-' + id}
            ref={expanded && leftTab === id ? activeRailButton : null}
            aria-controls="studio-drawer" aria-expanded={expanded && leftTab === id}
            aria-pressed={expanded && leftTab === id}><Icon name={icon} />{label}</button>)}
        <button className="dock-settings" data-testid="tool-craft" onClick={() => inspectPanel('craft')}><Icon name="settings"/>工艺</button>
      </nav>
      <aside ref={railRef} id="studio-drawer" className="studio-rail studio-rail--left"
        aria-label="对象、素材、绣序与绣线" aria-hidden={!expanded} {...(!expanded && { inert: '' })}>
        <div className="rail-heading">
          <strong>{{objects: '图层', sources: '素材', sequence: '绣序', threads: '绣线'}[leftTab]}</strong>
          <button className="icon-btn" aria-label="收起栏" onClick={() => {
            activeRailButton.current?.focus({ preventScroll: true });
            setExpanded(false);
          }}><Icon name="chevronLeft"/></button>
        </div>
        {leftTab === 'objects' ? (
          <>
          {patternObjects.length > 0 && (
            <div className="studio-selection-hint">
              <span>Ctrl 多选 · Shift 连选</span>
              <Button size="sm" variant="ghost" onClick={() => {
                anchor.current = null;
                actions.selectObjects(patternObjects.map(item => item.id));
                actions.setEmbroideryPanel('properties');
                setViewMode('shape');
                setCanvasTool('select');
              }}>全选</Button>
            </div>
          )}
          <div className="studio-object-list">
            {[...new Set(patternObjects.map(o=>motifOf(o)?.id))].map(id=>{
              if (!id) return null;
              const group=motifMembers(patternObjects,id);
              const name=artworkSources.find(s=>s.id===group[0].sourceRef.artworkSourceId)?.name ?? group[0].name;
              return <button key={id} className="motif-row" aria-pressed={!!whole && groupId===id}
                onClick={()=>selectGroup(id)}><span className="ellipsis">{name}</span><small>{group.length} 区</small></button>;
            })}
            {patternObjects.length === 0 ? (
              <div className="studio-rail-empty">
                <Icon name="layers" size={22} />
                <p>还没有对象。</p>
                <Button size="sm" variant="secondary" onClick={() => actions.openCreation('ai')}>AI 创作</Button>
                <Button size="sm" variant="ghost" onClick={() => actions.openCreation('import')}>导入</Button>
              </div>
            ) : patternObjects.map((object, index) => (
              <div key={object.id} data-object-id={object.id} className={selection.has(object.id) ? 'studio-object-row is-active' : 'studio-object-row'}>
                <button type="button" className="studio-object-main" aria-pressed={selection.has(object.id)} onClick={event => selectPatternObject(object.id, event)}>
                  <span className="studio-object-dot" style={{ background: object.type === 'path' ? object.fillColor : '#7cc4ff' }} />
                  <span className="studio-object-copy">
                    <strong className="ellipsis">{object.name}</strong>
                    <small>
                      {object.type !== 'path' ? '参考图（不制版）' : embroideryByDesign.has(object.id)
                        ? STITCH_LABELS[embroideryByDesign.get(object.id)!.stitchType] + ' · 绣序 #' + (embroideryByDesign.get(object.id)!.sequence + 1)
                        : '未设置针法'}
                      {object.visible ? '' : ' · 已隐藏'}{object.locked ? ' · 已锁定' : ''}
                    </small>
                  </span>
                </button>
                <div className="studio-object-tools">
                  <button type="button" className="studio-icon-only" title="上移图层" aria-label="上移图层" disabled={index === 0 || object.locked || patternObjects[index - 1]?.locked} onClick={() => actions.reorderObject(object.id, 1)}>
                    <Icon name="chevronUp" size={13} />
                  </button>
                  <button type="button" className="studio-icon-only" title="下移图层" aria-label="下移图层" disabled={index === patternObjects.length - 1 || object.locked || patternObjects[index + 1]?.locked} onClick={() => actions.reorderObject(object.id, -1)}>
                    <Icon name="chevronDown" size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
          </>
        ) : null}

        {leftTab === 'sources' ? (
          <>
            <div className="studio-rail-head">
              <div>
                <strong>素材</strong>
              </div>
            </div>
            <div className="studio-source-list">
              {productionSources.length === 0 ? (
                <div className="studio-rail-empty">
                  <Icon name="image" size={22} />
                  <p>还没有素材。</p>
                  <Button size="sm" variant="secondary" onClick={() => actions.openCreation('ai')}>AI 创作</Button>
                  <Button size="sm" variant="ghost" onClick={() => actions.openCreation('import')}>导入</Button>
                </div>
              ) : productionSources.map((source) => {
                const active = activeSourceId === source.id || source.id === machineSource?.id;
                const pending = hasPendingSourceChanges(source);
                return (
                  <div key={source.id} className={active ? 'studio-source-item is-active' : 'studio-source-item'}>
                    <button type="button" className="studio-source-main" onClick={() => continueSource(source)} title={source.machineDocumentId ? '预览转换为平针对象' : '继续处理'}>
                      <span className="studio-source-thumb">
                        {source.status === 'processing' ? <span className="studio-spinner" /> : <SourceThumb source={source} />}
                      </span>
                      <span className="studio-source-copy">
                        <strong className="ellipsis">{source.name}</strong>
                        <small className="ellipsis">{artworkSourceLabel(source.kind)} · {sourceStatusText(source, rawMachinePlan?.documentId)}</small>
                        {source.candidate ? <small className="studio-source-meta">{source.candidate.objects.length} 个对象 · {source.candidate.palette.length} 色</small> : null}
                      </span>
                      <span className={pending ? 'studio-source-state is-pending' : source.machineDocumentId && rawMachinePlan?.documentId === source.machineDocumentId ? 'studio-source-state is-adopted' : source.adopted ? 'studio-source-state is-adopted' : source.status === 'error' ? 'studio-source-state is-error' : 'studio-source-state'}>
                        {pending ? '更新' : source.machineDocumentId && rawMachinePlan?.documentId === source.machineDocumentId ? '原始' : source.adopted ? '已加入' : source.status === 'error' ? '失败' : ''}
                      </span>
                    </button>
                    <button type="button" className="studio-source-remove" title="移除素材记录" aria-label={`移除素材 ${source.name}`} onClick={() => actions.removeArtworkSource(source.id)}>
                      <Icon name="cross" size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          </>
        ) : null}

        {leftTab === 'sequence' ? (
          <SequencePanel rows={sequenceRows} selection={selection} labels={STITCH_LABELS}
            onSelect={(id, event) => selectPatternObject(id, event, true)} />
        ) : null}

        {leftTab === 'threads' ? (
          <div className="studio-thread-panel">
            <div className="studio-rail-head studio-rail-head--plain">
              <div>
                <strong>绣线</strong>
                {rawMachinePlan && <p className="muted small">调色用于预览和配线，原始文件保持不变。</p>}
              </div>
              <Button size="sm" onClick={() => actions.openOverlay('threads')} data-testid="rail-match">线卡与配线</Button>
            </div>
            <ul className="studio-thread-list">
              {project.embroidery.threadPalette.map((thread) => {
                const usage = threadUsage.get(thread.id) ?? 0;
                const blocks = rawMachinePlan ? blocksByThread.get(thread.id) ?? 0 : 0;
                return (
                  <li key={thread.id} className={selectedThreads.has(thread.id) ? 'studio-thread-row is-used is-active' : usage || blocks ? 'studio-thread-row is-used' : 'studio-thread-row'}>
                    <button
                      type="button"
                      className="studio-thread-main"
                      aria-pressed={selectedThreads.has(thread.id)}
                      data-thread-id={thread.id}
                      title={blocks && !usage ? '机器针迹没有可选的图形对象' : '选择所有使用此绣线的对象'}
                      disabled={usage === 0}
                      onClick={() => {
                        const ids = project.embroidery.objects.filter((item) => item.threadColorId === thread.id).map((item) => item.designObjectId);
                        anchor.current = null;
                        actions.selectObjects(ids);
                        if (ids.length > 0) {
                          actions.setEmbroideryPanel('stitch');
                          setViewMode('shape');
                          setCanvasTool('select');
                        }
                      }}
                    >
                      <span className="studio-thread-swatch" style={{ background: thread.hex }} />
                      <span className="studio-thread-copy">
                        <strong className="ellipsis">{thread.name}</strong>
                        <small>{thread.hex} · {blocks ? `${blocks} 个针迹段` : usage ? `${usage} 个对象` : '未使用'}</small>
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
          </div>
        ) : null}
      </aside>

      <main className="studio-center">
        <div className="studio-stage studio-stage--embroidery">
          {!hasPattern && !hasStitches && !drawing ? emptyState : patternCanvas}
        </div>
        <div className="studio-target-bar">
          {quickBar}
          <div className="studio-target-copy" ref={canvasNotice || adoptSource ? null : onNoticeSlot}>
            {canvasNotice ?? <strong className="ellipsis" title={stageHint}>{stageHint}</strong>}
            <span className="studio-target-stats muted small ellipsis">
              {rawMachinePlan
                ? `${rawMachinePlan.format.toUpperCase()} · ${formatNumber(total)} 条记录`
                : `${formatNumber(designObjects.length)} 个对象${total ? ' · ' + formatNumber(total) + (workflow.fresh ? ' 条记录' : ' 条旧记录') : ''}`}
              {showGrid && ' · 5 mm 网格'}
            </span>
          </div>
          {machineSource && workflow.fresh && panel !== 'issues' ? (
            <Button size="sm" variant="secondary" onClick={() => continueSource(machineSource)} data-testid="convert-machine-preview">
              预览转换为对象 <Icon name="chevronRight" size={13} />
            </Button>
          ) : viewMode === 'shape' && !workflow.disabled.stitches ? (
            <Button size="sm" variant="secondary" onClick={() => onNavigate('stitches')} data-testid="canvas-to-stitches">
              {workflow.fresh ? '精修针迹' : '查看制版'} <Icon name="chevronRight" size={13} />
            </Button>
          ) : panel !== 'issues' && !workflow.disabled.quality ? (
            <Button size="sm" variant="secondary" onClick={() => onNavigate('quality')} data-testid="canvas-to-quality">
              查看质检 <Icon name="chevronRight" size={13} />
            </Button>
          ) : null}
        </div>

        {canvasFooter}
      </main>

      <aside className="studio-rail studio-rail--right" aria-label="检查器">
            <div className="studio-rail-tabs studio-rail-tabs--right" role="tablist" aria-label="右侧检查器">
              <button type="button" role="tab" aria-selected={panel === 'properties'} className={panel === 'properties' ? 'studio-rail-tab is-active' : 'studio-rail-tab'} onClick={() => inspectPanel('properties')}>
                <Icon name="pen" size={14} /> {viewMode === 'stitch' && hasStitches ? '修针' : '属性'}
              </button>
              <button type="button" role="tab" aria-selected={panel === 'stitch'} className={panel === 'stitch' ? 'studio-rail-tab is-active' : 'studio-rail-tab'} onClick={() => inspectPanel('stitch')}>
                <Icon name="needle" size={14} /> 针法
              </button>
              <button type="button" role="tab" aria-selected={panel === 'craft'} className={panel === 'craft' ? 'studio-rail-tab is-active' : 'studio-rail-tab'} onClick={() => inspectPanel('craft')}>
                <Icon name="file" size={14} /> 工艺
              </button>
              <button type="button" role="tab" data-testid="workflow-quality" disabled={!!workflow.disabled.quality} title={workflow.disabled.quality} aria-selected={panel === 'issues'} className={panel === 'issues' ? 'studio-rail-tab is-active' : 'studio-rail-tab'} onClick={() => inspectPanel('issues')}>
                <Icon name="alert" size={14} /> 质检
                {issues.length > 0 ? <span className={counts.fail > 0 ? 'studio-count is-fail' : 'studio-count'} title="检查明细数，含同类问题的多个位置">{issues.length}</span> : null}
              </button>
            </div>
            <div className="studio-rail-scroll" data-properties={panel==='properties' && viewMode!=='stitch' || undefined}
              key={panel + (viewMode === 'stitch' && panel === 'properties' ? '-precision' : '')}>
              {panel==='properties' && viewMode!=='stitch' && <>
                {whole && groupId && <div className="motif-inspector" key={groupId}>
                  <header className="panel-subject">
                    <span className="subject-icon"><Icon name="layers" size={21}/></span>
                    <div><strong className="ellipsis" title={groupName}>{groupName}</strong>
                      <small>整个图案 · {members.length} 个分区</small></div>
                  </header>
                  <MotifPlacement members={members} others={designObjects.filter(o=>!selection.has(o.id))} canvas={project.design.canvas}
                    onChange={patch=>actions.editMotif(groupId,patch)}
                    onDensity={()=>inspectPanel('issues')}/>
                  <div className="motif-actions">
                    {viewMode!=='shape' && <Button size="sm" onClick={()=>switchView('shape')}><Icon name="move"/>拖动排版</Button>}
                    <IconAction icon="copy" label="复制图案" data-testid="copy-motif" disabled={members.some(o=>o.locked)}
                      onClick={()=>actions.duplicateMotif(groupId)}>复制图案</IconAction>
                    <Button size="sm" data-testid="edit-region" onClick={()=>{switchView('shape');editRegion(members[0].id);}}><Icon name="nodes"/>编辑分区</Button>
                    {artworkSources.some(s=>s.id===groupId && s.image) && <Button size="sm"
                      onClick={()=>actions.continueSourceInCreation(groupId)}><Icon name="refresh"/>重新分区</Button>}
                  </div>
                </div>}
                {selection.size>1 && state.selectedIds.every(id=>{
                  const o=designById.get(id);
                  return o?.type==='path' && !o.lettering && !o.sourceRef.motif && !o.sourceRef.artworkSourceId;
                }) && <Button size="sm" onClick={actions.groupSelection}>组合为图案</Button>}
              </>}
              {viewMode === 'stitch' && hasStitches && panel === 'properties' ? (
                <StitchEditPanel enabled={stitchEditingEnabled} onInspect={inspectStitch} />
              ) : whole && panel === 'properties' && viewMode!=='stitch' ? (
                members.length > 1 && <PanelSection title="批量设置" icon="settings" summary="同时调整多个分区的绣线和针法">
                  <BatchInspector key={groupId} types={engineTypes} labels={STITCH_LABELS}/>
                </PanelSection>
              ) : selection.size > 1 && (panel === 'properties' || panel === 'stitch') ? (
                <BatchInspector key={JSON.stringify(state.selectedIds)} types={engineTypes} labels={STITCH_LABELS} />
              ) : panel === 'properties' ? <PatternInspector parentName={groupName}
                selectParent={groupId ? () => selectGroup(groupId) : undefined} onBatch={target => {
                if (status === 'playing') pausePlayback();
                setBatchTarget(target);
              }} onEditLettering={target => {
                if (status === 'playing') pausePlayback();
                setLettering({ target });
              }} /> : panel === 'stitch' ? (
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
              {panel === 'issues' && focusedStitchIndex !== null && stitchEditingEnabled && (
                <div className="stitch-issue-action">
                  <span>已定位第 {formatNumber(focusedStitchIndex + 1)} 条</span>
                  <Button size="sm" variant="gold" data-testid="edit-issue-stitch" onClick={() => inspectStitch(focusedStitchIndex)}>精修此针</Button>
                </div>
              )}
              {panel === 'issues' ? (
                <IssuesPanel
                  issues={issues}
                  onLocate={handleLocateIssue}
                  onRerun={(deterministic) => void actions.runQuality(deterministic)}
                />
              ) : null}
            </div>
            <div className="studio-rail-cta" data-auto={autoAllowed && !hasStitchHistory && hasPattern}>
              {hasPattern && pending && <Button variant="secondary" size="sm" data-testid="continue-import" title={pending.fileName} onClick={resumeImport}>继续添加（{previews.length}）</Button>}
              {activeJobDigitize ? (
                <>
                  <div className="studio-cta-status"><span className="studio-spinner" /> 正在生成针迹
                    <Button variant="ghost" size="sm" onClick={() => void actions.cancelDigitize()}>取消任务</Button>
                  </div>
                </>
              ) : rawMachinePlan && !workflow.fresh ? (
                <>
                  <p className="studio-cta-copy">无法匹配原始机器文件，请重新导入。</p>
                  <Button variant="secondary" size="sm" onClick={() => actions.openCreation('import')}>
                    <Icon name="file" size={14} /> 重新导入
                  </Button>
                </>
              ) : !workflow.canDigitize && !rawMachinePlan && !workflow.fresh ? (
                <p className="studio-cta-copy">{pending ? '加入画布后会自动制版。' : '导入或绘制图形后会自动制版。'}</p>
              ) : !workflow.fresh ? (
                <>
                  {hasStitchHistory && <p className="studio-cta-copy">核对手修区域后再更新。无法全部保留时，原针迹保持不变。</p>}
                  <Button variant="gold" size="lg" onClick={runDigitize} disabled={project.embroidery.objects.length === 0} data-testid="embroidery-primary-cta">
                    <Icon name="needle" size={15} /> {hasStitchHistory ? '保留手修并更新' : planStatus.missing ? '生成针迹' : '更新针迹'}
                  </Button>
                  {hasStitchHistory && <Button variant="ghost" size="sm" data-testid="discard-stitch-edits"
                    disabled={!project.embroidery.objects.length} onClick={() => void actions.digitize(undefined, 'replace')}>
                    放弃手修并重新制版…
                  </Button>}
                </>
              ) : qualityBusy ? (
                <p className="studio-cta-copy"><span className="studio-spinner" /> 正在质检…</p>
              ) : (
                <>
                  {gate.ready ? (
                    pending ? null : <p className="studio-cta-copy">{gate.warnings.length ? '请核对质检警告，再从右上角导出。' : '质检通过，可从右上角导出。'}</p>
                  ) : gate.reason === 'blocking-checks' ? (
                    panel !== 'issues' ? (
                      <Button variant="secondary" size="sm" onClick={() => onNavigate('quality')}>
                        <Icon name="alert" size={14} /> 查看 {gate.blockers.length} 项阻断
                      </Button>
                    ) : <p className="studio-cta-copy studio-cta-copy--fail">修复阻断项并重新质检后可导出 DST。</p>
                  ) : panel !== 'issues' ? (
                    <Button variant="secondary" size="sm" onClick={() => void actions.runQuality(false)}>运行质检</Button>
                  ) : <p className="studio-cta-copy">请先检测当前针迹，再导出 DST。</p>}
                </>
              )}
            </div>
      </aside>

      <Fade>{adoptSource ? (
        <AdoptPanel
          source={adoptSource}
          onClose={() => setAdoptSourceId(null)}
        />
      ) : null}</Fade>
    </div>
  );
}


