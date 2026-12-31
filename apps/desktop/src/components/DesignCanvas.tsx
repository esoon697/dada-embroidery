import { Fabric, ThreadLayer, useRoundHoop } from './StitchSurface';
import { useLayoutEffect, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  assetDataUrl,
  objectBounds,
  sortedObjects,
  type DesignObject,
  type IdentifiedStitch,
  type PathObject,
  type ProjectSnapshot,
  type StitchKind,
  type Vec2,
} from '@aemb/core';
import { openRingsToPathD, ringsToPathD, cn } from '../lib/format';
import { createOverlayRenderer, type StitchVisualStyle } from '../lib/stitchOverlay';
import { stitchIndex, type StitchRect } from '../lib/stitchIndex';
import { boundsOf, motifMembers, motifOf } from '../application/Motif';
import { translateObject } from '@aemb/core';
import { dragPreview, type GeometryDrag } from '../lib/designDrag';
import { useWorkspace } from '../state/workspace';

export type CanvasTool = 'select' | 'node' | 'rectangle' | 'ellipse' | 'pen' | 'curve' | 'direction';

export type DirectionLineInfo = {
  objectId: string;
  angleDeg: number;
  center: Vec2;
  lengthMm: number;
};

/** Lines-mode stitch editing contract. DesignCanvas only renders/hit-tests and emits intents. */
export type StitchCanvasEdit = {
  enabled: boolean;
  stitches: readonly IdentifiedStitch[];
  selectedIds: readonly string[];
  onSelectStitches: (ids: string[]) => void;
  onMoveStitches: (moves: Array<{ stitchId: string; x: number; y: number }>) => void;
  onInsertStitch: (afterStitchId: string | null, x: number, y: number, kind?: StitchKind) => void;
  onDeleteStitches: (ids: string[]) => void;
};

function pointSegmentDistance(point: Vec2, a: Vec2, b: Vec2): { distance: number; point: Vec2 } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return { distance: Math.hypot(point.x - a.x, point.y - a.y), point: { ...a } };
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lenSq));
  const projected = { x: a.x + dx * t, y: a.y + dy * t };
  return { distance: Math.hypot(point.x - projected.x, point.y - projected.y), point: projected };
}

function nearestSegmentOnPath(
  rings: readonly Vec2[][],
  point: Vec2,
): { ringIndex: number; segmentIndex: number; point: Vec2; distance: number } | null {
  let best: { ringIndex: number; segmentIndex: number; point: Vec2; distance: number } | null = null;
  rings.forEach((ring, ringIndex) => {
    if (ring.length < 2) return;
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      const hit = pointSegmentDistance(point, a, b);
      if (!best || hit.distance < best.distance) {
        best = { ringIndex, segmentIndex: i, point: hit.point, distance: hit.distance };
      }
    }
  });
  return best;
}

function ellipseRing(center: Vec2, rx: number, ry: number, segments = 56): Vec2[] {
  const ring: Vec2[] = [];
  for (let i = 0; i < segments; i += 1) {
    const t = (i / segments) * Math.PI * 2;
    ring.push({
      x: Math.round((center.x + Math.cos(t) * rx) * 1000) / 1000,
      y: Math.round((center.y + Math.sin(t) * ry) * 1000) / 1000,
    });
  }
  return ring;
}

/** Sample a closed Catmull-Rom spline through the clicked anchors (stored as editable polygon nodes). */
function smoothClosedRing(points: Vec2[], samples = 10): Vec2[] {
  const n = points.length;
  if (n < 3) return points;
  const ring: Vec2[] = [];
  for (let i = 0; i < n; i += 1) {
    const p0 = points[(i - 1 + n) % n]!;
    const p1 = points[i]!;
    const p2 = points[(i + 1) % n]!;
    const p3 = points[(i + 2) % n]!;
    for (let s = 0; s < samples; s += 1) {
      const t = s / samples;
      const t2 = t * t;
      const t3 = t2 * t;
      const x =
        0.5 *
        (2 * p1.x + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
      const y =
        0.5 *
        (2 * p1.y + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
      ring.push({ x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 });
    }
  }
  return ring;
}

export function DesignCanvas({
  project,
  selectedId,
  selectedIds,
  zoom = 1,
  pan = false,
  nodeEdit = false,
  tool = 'select',
  onSelect,
  groupDrag, onEditRegion, fullView,
  onZoom,
  onCreatePath,
  onInsertPoint,
  onDeletePoint,
  direction = null,
  onDirectionChange,
  readOnly = false,
  selectOnly = false,
  showGrid = true,
  linen = true,
  colorMode = 'fill',
  renderStyle = 'shape',
  stitchLimit,
  showStitchNeedle = false,
  stitchMarkers = [],
  highlightStitchIndex = null,
  stitchEdit = null,
  centerRequest,
  showTravel = true,
  showUnderlay = false,
  className,
}: {
  project: ProjectSnapshot;
  selectedId: string | null;
  /** Additional selected objects highlighted while a batch (e.g. thread group) is selected. */
  selectedIds?: string[];
  zoom?: number;
  pan?: boolean;
  nodeEdit?: boolean;
  tool?: CanvasTool;
  groupDrag?: (object:DesignObject)=>boolean;
  onEditRegion?: (id:string)=>void;
  fullView?:boolean;
  onSelect: (id: string | null, additive?: boolean) => void;
  /** Ctrl/Cmd + wheel zoom direction (+1 in, -1 out). */
  onZoom?: (direction: 1 | -1) => void;
  onCreatePath?: (rings: Vec2[][], tool: 'rectangle' | 'ellipse' | 'pen' | 'curve') => void;
  onInsertPoint?: (objectId: string, ringIndex: number, afterIndex: number, x: number, y: number) => void;
  onDeletePoint?: (objectId: string, ringIndex: number, pointIndex: number) => void;
  direction?: DirectionLineInfo | null;
  onDirectionChange?: (objectId: string, angleDeg: number, center: Vec2) => void;
  /** Playback mode: clicking selects only, geometry cannot be dragged or edited. */
  readOnly?: boolean;
  /** Embroidery object view: selection plus stitch-parameter overlays (e.g. direction line) stay active; geometry drag stays off. */
  selectOnly?: boolean;
  showGrid?: boolean;
  linen?: boolean;
  /** shape mode uses each path's display fill; thread mode previews the mapped thread colour. */
  colorMode?: 'fill' | 'thread';
  /**
   * ZigZag-style one-canvas views: shape (flat geometry, editing), thread
   * (actual plan rendered as shaded thread) and lines (thin stitch structure
   * with needle points). The last two still use transparent shape hit-targets
   * so selection works on the very same canvas.
   */
  renderStyle?: 'shape' | StitchVisualStyle;
  /** Stitches executed so far (player cursor). Undefined or total = full plan. */
  stitchLimit?: number;
  showStitchNeedle?: boolean;
  stitchMarkers?: Array<{ stitchIndex: number; label: string; severity?: 'fail' | 'warn' }>;
  highlightStitchIndex?: number | null;
  /** Manual stitch editing in the Lines view (selection, box-select, drag, insert, delete). */
  stitchEdit?: StitchCanvasEdit | null;
  centerRequest?: Vec2 | null;
  showTravel?: boolean;
  showUnderlay?: boolean;
  className?: string;
}): JSX.Element {
  const { actions } = useWorkspace();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<GeometryDrag | null>(null);
  const dragFrame = useRef<number | null>(null);
  const lastPointer = useRef<Vec2 | null>(null);
  const [previewObject, setPreviewObject] = useState<DesignObject | null>(null);
  const cancelDrag = useCallback(() => {
    if (dragFrame.current !== null) cancelAnimationFrame(dragFrame.current);
    dragFrame.current = null;
    dragRef.current = null;
    lastPointer.current = null;
    setPreviewObject(null);
  }, []);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !dragRef.current) return;
      event.stopImmediatePropagation();
      cancelDrag();
    };
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', cancelDrag);
    return () => {
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', cancelDrag);
      if (dragFrame.current !== null) cancelAnimationFrame(dragFrame.current);
    };
  }, [cancelDrag]);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [selectedNode, setSelectedNode] = useState<{ objectId: string; ringIndex: number; pointIndex: number } | null>(null);
  const [shapeDraft, setShapeDraft] = useState<{ tool: 'rectangle' | 'ellipse'; start: Vec2; current: Vec2 } | null>(null);
  const [penPoints, setPenPoints] = useState<Vec2[]>([]);
  const [penHover, setPenHover] = useState<Vec2 | null>(null);
  const [directionDraft, setDirectionDraft] = useState<DirectionLineInfo | null>(null);
  const [stitchDragPreview, setStitchDragPreview] = useState<{ dx: number; dy: number } | null>(null);
  const [stitchBoxDraft, setStitchBoxDraft] = useState<{ start: Vec2; current: Vec2; additive: boolean } | null>(null);
  const stitchDragRef = useRef<{
    start: Vec2;
    pointerId: number;
    originals: Array<{ stitchId: string; x: number; y: number }>;
    dx: number;
    dy: number;
    moved: boolean;
  } | null>(null);
  const stitchBoxRef = useRef<{ pointerId: number; start: Vec2; current: Vec2; additive: boolean } | null>(null);
  const directionDragRef = useRef<{
    objectId: string;
    mode: 'endpoint' | 'center';
    center: Vec2;
    angleDeg: number;
    last: Vec2;
  } | null>(null);

  const canvas = project.design.canvas;
  const effectiveNodeEdit = nodeEdit || tool === 'node';
  const isShapeTool = tool === 'rectangle' || tool === 'ellipse';
  const isPenTool = tool === 'pen' || tool === 'curve';
  const isDrawingTool = isShapeTool || isPenTool;

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return undefined;
    const update = (): void => setViewport({ width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    cancelDrag();
  }, [cancelDrag, tool, project.manifest.id, readOnly, selectOnly]);

  // Cancel an in-progress draft when switching tools.
  useEffect(() => {
    setShapeDraft(null);
    setPenPoints([]);
    setPenHover(null);
    setDirectionDraft(null);
    directionDragRef.current = null;
    if (tool !== 'node') setSelectedNode(null);
  }, [tool]);

  // A node selection belongs to the current selected object only.
  useEffect(() => {
    setSelectedNode(null);
  }, [selectedId]);

  const panStart = useRef<{ id: number; x: number; y: number } | null>(null);
  const round = useRoundHoop(project, !fullView && renderStyle === 'thread' && linen && !showGrid && !showTravel);

  // Keep the 598 × 598 opening of the 666 × 688 hoop in the same place in
  // every mode, even when guides or the stitch positions hide the decoration.
  const reserveHoop = canvas.widthMm === canvas.heightMm && !fullView;
  const fitScale = useMemo(() => {
    if (viewport.width <= 0 || viewport.height <= 0) return 4;
    const availableWidth = Math.max(20, viewport.width - (reserveHoop ? 94 : 20)) * (reserveHoop ? 598 / 666 : 1);
    const availableHeight = Math.max(20, viewport.height - 20) * (reserveHoop ? 598 / 688 : 1);
    return Math.max(0.2, Math.min(availableWidth / canvas.widthMm, availableHeight / canvas.heightMm));
  }, [viewport.width, viewport.height, canvas.widthMm, canvas.heightMm, reserveHoop]);
  const displayWidth = canvas.widthMm * fitScale * zoom;
  const displayHeight = canvas.heightMm * fitScale * zoom;
  const ordered = useMemo(() => sortedObjects(project.design), [project.design]);
  const objects = useMemo(() => {
    if (!previewObject) return ordered;
    const drag = dragRef.current;
    if (!drag?.motifId) return ordered.map(o => o.id === previewObject.id ? previewObject : o);
    const from = boundsOf([drag.object]), to = boundsOf([previewObject]);
    return ordered.map(o => {
      if (motifOf(o)?.id!==drag.motifId) return o;
      const moved = {...o};
      translateObject(moved, to.x-from.x, to.y-from.y);
      return moved;
    });
  }, [ordered, previewObject]);
  const threadFillByObject = useMemo(() => {
    const map = new Map<string, string>();
    if (colorMode !== 'thread') return map;
    for (const item of project.embroidery.objects) {
      const thread = project.embroidery.threadPalette.find((entry) => entry.id === item.threadColorId);
      if (thread) map.set(item.designObjectId, thread.hex);
    }
    return map;
  }, [colorMode, project.embroidery.objects, project.embroidery.threadPalette]);
  const selected = useMemo(
    () => objects.find((object) => object.id === selectedId) ?? null,
    [objects, selectedId],
  );
  const selectedSet = useMemo(
    () => new Set(selectedIds && selectedIds.length > 0 ? selectedIds : selectedId ? [selectedId] : []),
    [selectedId, selectedIds],
  );
  const selectedBounds = useMemo(() => selected ? objectBounds(selected) : null, [selected]);
  const multiBounds = useMemo(() => selectedSet.size < 2 ? [] : objects
    .filter(item => item.visible && selectedSet.has(item.id))
    .map(item => ({ id: item.id, bounds: objectBounds(item) })), [objects, selectedSet]);
  const stitchTypeByObject = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of project.embroidery.objects) map.set(item.designObjectId, item.stitchType);
    return map;
  }, [project.embroidery.objects]);
  const overlayStyle: StitchVisualStyle | null = renderStyle === 'shape' ? null : renderStyle;
  const stitchOverlayActive = overlayStyle !== null && project.stitches.length > 0;
  const stitchEditActive = Boolean(stitchEdit?.enabled && renderStyle === 'lines' && stitchEdit.stitches.length > 0);
  const rendererFor = useMemo(() => {
    const renderers = new Map<StitchVisualStyle, ReturnType<typeof createOverlayRenderer>>();
    return (style: StitchVisualStyle) => {
      const cached = renderers.get(style);
      if (cached) return cached;
      const renderer = createOverlayRenderer(project, style);
      renderers.set(style, renderer);
      return renderer;
    };
  }, [project.colorBlocks, project.embroidery.threadPalette, project.stitches]);
  const renderOverlay = stitchOverlayActive && overlayStyle ? rendererFor(overlayStyle) : null;
  const stitchOverlay = useMemo(() => renderOverlay?.({ limit: stitchLimit, zoom, showNeedle: showStitchNeedle,
    points: !stitchEditActive }), [renderOverlay, stitchLimit, zoom, showStitchNeedle, stitchEditActive]);

  const selectedStitchIdSet = useMemo(() => new Set(stitchEdit?.selectedIds ?? []), [stitchEdit?.selectedIds]);
  const pixelScale = Math.max(0.01, fitScale * zoom);
  const stitchHitRadiusMm = 6 / pixelScale;
  const rows = stitchEdit?.stitches;
  const index = useMemo(() => stitchEditActive && rows ? stitchIndex(rows) : null, [rows, stitchEditActive]);
  const [visibleRect, setVisibleRect] = useState<StitchRect | null>(null);
  const lastCenter = useRef<Vec2 | null>(null);
  const previousScale = useRef(pixelScale);
  useLayoutEffect(() => {
    const scroll = scrollRef.current, svg = svgRef.current;
    if (!scroll || !svg) return;
    const box = scroll.getBoundingClientRect();
    const paper = svg.getBoundingClientRect();
    const cx = box.left + scroll.clientWidth / 2, cy = box.top + scroll.clientHeight / 2;
    const ratio = pixelScale / previousScale.current;
    previousScale.current = pixelScale;
    if (centerRequest && lastCenter.current !== centerRequest) {
      scroll.scrollLeft += paper.left + centerRequest.x * pixelScale - cx;
      scroll.scrollTop += paper.top + centerRequest.y * pixelScale - cy;
      lastCenter.current = centerRequest;
    } else if (ratio !== 1) {
      // Preserve the viewport centre across zoom changes, including fit-to-window.
      scroll.scrollLeft = (scroll.scrollLeft + scroll.clientWidth / 2 - 10) * ratio - scroll.clientWidth / 2 + 10;
      scroll.scrollTop = (scroll.scrollTop + scroll.clientHeight / 2 - 10) * ratio - scroll.clientHeight / 2 + 10;
    }
    if (!stitchEditActive) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const view = scroll.getBoundingClientRect(), rect = svg.getBoundingClientRect();
      setVisibleRect({ minX: (view.left - rect.left - 10) / pixelScale, minY: (view.top - rect.top - 10) / pixelScale,
        maxX: (view.right - rect.left + 10) / pixelScale, maxY: (view.bottom - rect.top + 10) / pixelScale });
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    scroll.addEventListener('scroll', onScroll);
    return () => { scroll.removeEventListener('scroll', onScroll); cancelAnimationFrame(frame); };
  }, [centerRequest, pixelScale, viewport, stitchEditActive]);
  const stitchDisplayPoints = useMemo(() => index && visibleRect ? index.visible(visibleRect, selectedStitchIdSet) : [],
    [index, visibleRect, selectedStitchIdSet]);
  const singleIndex = stitchEdit?.selectedIds.length === 1 ? index?.byId.get(stitchEdit.selectedIds[0]!) : undefined;
  const previewFrame = useRef(0);
  const cancelStitchGesture = useCallback(() => {
    cancelAnimationFrame(previewFrame.current);
    previewFrame.current = 0;
    stitchDragRef.current = null;
    stitchBoxRef.current = null;
    setStitchDragPreview(null);
    setStitchBoxDraft(null);
  }, []);
  useEffect(() => {
    cancelStitchGesture();
    window.addEventListener('blur', cancelStitchGesture);
    return () => {
      window.removeEventListener('blur', cancelStitchGesture);
      cancelAnimationFrame(previewFrame.current);
    };
  }, [index, cancelStitchGesture, pixelScale]);

  const finishStitchDrag = (): void => {
    const drag = stitchDragRef.current;
    cancelStitchGesture();
    if (!drag || !drag.moved || !stitchEdit) return;
    if (Math.hypot(drag.dx, drag.dy) < 0.05) return;
    const round = (value: number): number => Math.round(value * 100) / 100;
    stitchEdit.onMoveStitches(
      drag.originals.map((original) => ({
        stitchId: original.stitchId,
        x: round(original.x + drag.dx),
        y: round(original.y + drag.dy),
      })),
    );
  };

  const finishStitchBox = (): void => {
    const box = stitchBoxRef.current;
    cancelStitchGesture();
    if (!box || !stitchEdit) return;
    const x0 = Math.min(box.start.x, box.current.x);
    const y0 = Math.min(box.start.y, box.current.y);
    const x1 = Math.max(box.start.x, box.current.x);
    const y1 = Math.max(box.start.y, box.current.y);
    if (x1 - x0 < 0.4 && y1 - y0 < 0.4) {
      if (!box.additive) stitchEdit.onSelectStitches([]);
      return;
    }
    const ids = index?.box({ minX: x0, minY: y0, maxX: x1, maxY: y1 }) ?? [];
    stitchEdit.onSelectStitches(box.additive ? [...new Set([...stitchEdit.selectedIds, ...ids])] : ids);
  };

  useEffect(() => {
    if (!stitchEditActive || !stitchEdit) return undefined;
    const handler = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
      if (document.querySelector('[role=dialog]:not([inert] *)')) return;
      if (stitchDragRef.current || stitchBoxRef.current) {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopImmediatePropagation();
          cancelStitchGesture();
        }
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (stitchEdit.selectedIds.length === 0) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        stitchEdit.onDeleteStitches([...stitchEdit.selectedIds]);
      } else if (event.key === 'Escape' && stitchEdit.selectedIds.length > 0) {
        event.preventDefault();
        event.stopImmediatePropagation();
        stitchEdit.onSelectStitches([]);
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [stitchEdit, stitchEditActive, cancelStitchGesture]);

  const toSvgPoint = (event: { clientX: number; clientY: number }): Vec2 | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const matrix = svg.getScreenCTM();
    if (!matrix) return null;
    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    const mapped = point.matrixTransform(matrix.inverse());
    return { x: mapped.x, y: mapped.y };
  };

  const finishPen = useCallback(() => {
    if (penPoints.length < 3 || !onCreatePath) {
      setPenPoints([]);
      setPenHover(null);
      return;
    }
    const kind = tool === 'curve' ? 'curve' : 'pen';
    const ring =
      kind === 'curve'
        ? smoothClosedRing(penPoints)
        : penPoints.map((point) => ({ x: Math.round(point.x * 1000) / 1000, y: Math.round(point.y * 1000) / 1000 }));
    onCreatePath([ring], kind);
    setPenPoints([]);
    setPenHover(null);
  }, [onCreatePath, penPoints, tool]);

  useEffect(() => {
    if (!isPenTool && !selectedNode) return undefined;
    const handler = (event: KeyboardEvent): void => {
      if (event.isComposing || document.querySelector('[role=dialog]:not([inert] *)')) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
      if (isPenTool && penPoints.length > 0) {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopImmediatePropagation();
          finishPen();
          return;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopImmediatePropagation();
          setPenPoints([]);
          setPenHover(null);
          return;
        }
      }
      if (
        selectedNode &&
        (event.key === 'Delete' || event.key === 'Backspace') &&
        onDeletePoint
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        onDeletePoint(selectedNode.objectId, selectedNode.ringIndex, selectedNode.pointIndex);
        setSelectedNode(null);
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [finishPen, isPenTool, onDeletePoint, penPoints.length, selectedNode]);

  const startObjectDrag = (event: ReactPointerEvent<SVGElement>, object: DesignObject) => {
    if (isDrawingTool || dragRef.current || event.button !== 0) return;
    event.stopPropagation();
    const additive = event.ctrlKey || event.metaKey || event.shiftKey;
    onSelect(object.id, additive);
    if (additive) return;
    if (readOnly || selectOnly || object.locked) return;
    const point = toSvgPoint(event);
    if (!point) return;
    const motifId = groupDrag?.(object) ? motifOf(object)?.id : undefined;
    if (motifId && motifMembers(project.design.objects,motifId).some(o=>o.locked)) return;
    dragRef.current = { object, pointerId: event.pointerId, start: point, motifId };
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
  };

  const startPointDrag = (event: ReactPointerEvent<SVGCircleElement>, object: PathObject, ring: number, index: number) => {
    event.stopPropagation();
    const point = toSvgPoint(event);
    if (!point) return;
    if (readOnly || selectOnly || object.locked || dragRef.current || event.button !== 0) return;
    setSelectedNode({ objectId: object.id, ringIndex: ring, pointIndex: index });
    dragRef.current = { object, pointerId: event.pointerId, start: point, node: { ring, index } };
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
  };

  const startDirectionDrag = (
    event: ReactPointerEvent<SVGElement>,
    mode: 'endpoint' | 'center',
  ): void => {
    if (!direction) return;
    event.stopPropagation();
    event.preventDefault();
    const point = toSvgPoint(event);
    if (!point) return;
    const current = directionDraft ?? direction;
    directionDragRef.current = {
      objectId: current.objectId,
      mode,
      center: { ...current.center },
      angleDeg: current.angleDeg,
      last: point,
    };
    setDirectionDraft(current);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const finishDirectionDrag = (): void => {
    const drag = directionDragRef.current;
    if (!drag) return;
    directionDragRef.current = null;
    setDirectionDraft(null);
    onDirectionChange?.(drag.objectId, ((drag.angleDeg % 180) + 180) % 180, drag.center);
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const point = toSvgPoint(event);
    if (!point) return;
    const stitchDrag = stitchDragRef.current;
    if (stitchDrag) {
      if (stitchDrag.pointerId !== event.pointerId) return;
      const dx = point.x - stitchDrag.start.x;
      const dy = point.y - stitchDrag.start.y;
      stitchDrag.dx = dx;
      stitchDrag.dy = dy;
      if (Math.hypot(dx, dy) > 0.05) stitchDrag.moved = true;
      if (!previewFrame.current) previewFrame.current = requestAnimationFrame(() => {
        previewFrame.current = 0;
        setStitchDragPreview({ dx: stitchDrag.dx, dy: stitchDrag.dy });
      });
      return;
    }
    const stitchBox = stitchBoxRef.current;
    if (stitchBox) {
      if (stitchBox.pointerId !== event.pointerId) return;
      stitchBox.current = point;
      setStitchBoxDraft({ ...stitchBox, current: point });
      return;
    }
    const dirDrag = directionDragRef.current;
    if (dirDrag) {
      if (dirDrag.mode === 'endpoint') {
        const angle = (Math.atan2(point.y - dirDrag.center.y, point.x - dirDrag.center.x) * 180) / Math.PI;
        dirDrag.angleDeg = ((angle % 180) + 180) % 180;
      } else {
        dirDrag.center = {
          x: Math.round((dirDrag.center.x + point.x - dirDrag.last.x) * 100) / 100,
          y: Math.round((dirDrag.center.y + point.y - dirDrag.last.y) * 100) / 100,
        };
        dirDrag.last = point;
      }
      setDirectionDraft((prev) => ({
        objectId: dirDrag.objectId,
        angleDeg: dirDrag.angleDeg,
        center: { ...dirDrag.center },
        lengthMm: prev?.lengthMm ?? direction?.lengthMm ?? 24,
      }));
      return;
    }
    if (shapeDraft) {
      setShapeDraft((prev) => (prev ? { ...prev, current: point } : prev));
      return;
    }
    if (isPenTool) {
      setPenHover(point);
      return;
    }
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    lastPointer.current = point;
    if (dragFrame.current === null) {
      dragFrame.current = requestAnimationFrame(() => {
        dragFrame.current = null;
        if (dragRef.current === drag && lastPointer.current) setPreviewObject(dragPreview(drag, lastPointer.current));
      });
    }
  };

  const handlePointerCancel = () => {
    cancelDrag();
    cancelStitchGesture();
    directionDragRef.current = null;
    setDirectionDraft(null);
    setShapeDraft(null);
  };

  const handlePointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (stitchDragRef.current) {
      const drag = stitchDragRef.current;
      if (drag.pointerId !== event.pointerId) return;
      const point = toSvgPoint(event);
      if (point) {
        drag.dx = point.x - drag.start.x;
        drag.dy = point.y - drag.start.y;
        drag.moved = Math.hypot(drag.dx, drag.dy) >= 0.05;
      }
      finishStitchDrag();
      return;
    }
    if (stitchBoxRef.current) {
      const box = stitchBoxRef.current;
      if (box.pointerId !== event.pointerId) return;
      box.current = toSvgPoint(event) ?? box.current;
      finishStitchBox();
      return;
    }
    if (directionDragRef.current) {
      finishDirectionDrag();
      return;
    }
    if (shapeDraft) {
      const { tool: shapeTool, start, current } = shapeDraft;
      const x0 = Math.min(start.x, current.x);
      const y0 = Math.min(start.y, current.y);
      const x1 = Math.max(start.x, current.x);
      const y1 = Math.max(start.y, current.y);
      const width = x1 - x0;
      const height = y1 - y0;
      setShapeDraft(null);
      if (width >= 0.5 && height >= 0.5 && onCreatePath) {
        if (shapeTool === 'rectangle') {
          const round = (value: number): number => Math.round(value * 1000) / 1000;
          onCreatePath(
            [[
              { x: round(x0), y: round(y0) },
              { x: round(x1), y: round(y0) },
              { x: round(x1), y: round(y1) },
              { x: round(x0), y: round(y1) },
            ]],
            'rectangle',
          );
        } else {
          onCreatePath([ellipseRing({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, width / 2, height / 2)], 'ellipse');
        }
      }
      return;
    }
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const finalPoint = toSvgPoint(event) ?? lastPointer.current;
    cancelDrag();
    const moved = finalPoint && dragPreview(drag, finalPoint);
    if (moved && drag.motifId && finalPoint) {
      const members = motifMembers(project.design.objects,drag.motifId);
      if (!members.includes(drag.object as PathObject)) return;
      const b = boundsOf(members);
      actions.editMotif(drag.motifId,{x:b.x+finalPoint.x-drag.start.x,y:b.y+finalPoint.y-drag.start.y});
    } else if (moved) actions.commitGeometryDrag(drag.object, moved, drag.node ? '编辑节点' : '移动对象');
  };

  const handleSvgPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (stitchEditActive && stitchEdit && !isDrawingTool && tool !== 'direction') {
      if (event.button !== 0) return;
      const point = toSvgPoint(event);
      if (!point) return;
      event.preventDefault();
      const additive = event.shiftKey || event.ctrlKey || event.metaKey;
      if (stitchDragRef.current || stitchBoxRef.current || !index) return;
      const hit = index.nearest(point, stitchHitRadiusMm, selectedStitchIdSet);
      if (hit) {
        const wasSelected = selectedStitchIdSet.has(hit.id);
        const nextIds = additive
          ? wasSelected
            ? stitchEdit.selectedIds.filter((id) => id !== hit.id)
            : [...stitchEdit.selectedIds, hit.id]
          : wasSelected
            ? [...stitchEdit.selectedIds]
            : [hit.id];
        stitchEdit.onSelectStitches(nextIds);
        if (nextIds.includes(hit.id)) {
          const originals = nextIds
            .map((id) => stitchEdit.stitches[index.byId.get(id) ?? -1])
            .filter((stitch): stitch is IdentifiedStitch => Boolean(stitch))
            .map((stitch) => ({ stitchId: stitch.id, x: stitch.x, y: stitch.y }));
          stitchDragRef.current = { pointerId: event.pointerId, start: point, originals, dx: 0, dy: 0, moved: false };
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }
        return;
      }
      stitchBoxRef.current = { pointerId: event.pointerId, start: point, current: point, additive };
      setStitchBoxDraft({ start: point, current: point, additive });
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return;
    }
    if (isShapeTool) {
      if (event.button !== 0) return;
      const point = toSvgPoint(event);
      if (!point) return;
      event.preventDefault();
      setShapeDraft({ tool, start: point, current: point });
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return;
    }
    if (isPenTool) {
      if (event.button !== 0) return;
      const point = toSvgPoint(event);
      if (!point) return;
      if (penPoints.length >= 3) {
        const first = penPoints[0]!;
        if (Math.hypot(point.x - first.x, point.y - first.y) < Math.max(0.8, 5 / zoom)) {
          event.preventDefault();
          finishPen();
          return;
        }
      }
      setPenPoints((prev) => {
        const last = prev[prev.length - 1];
        if (last && Math.hypot(point.x - last.x, point.y - last.y) < 0.15) return prev;
        return [...prev, point];
      });
      setPenHover(point);
      return;
    }
    if (tool === 'direction') return;
    if (event.target === event.currentTarget || (event.target as Element).matches('.canvas-fabric, [data-grid]')) {
      setSelectedNode(null);
      onSelect(null);
    }
  };

  const imageHref = (assetId: string): string | null => {
    const asset = project.design.assets[assetId];
    return asset ? assetDataUrl(asset) : null;
  };

  const shapePreview = shapeDraft
    ? (() => {
        const x = Math.min(shapeDraft.start.x, shapeDraft.current.x);
        const y = Math.min(shapeDraft.start.y, shapeDraft.current.y);
        const width = Math.abs(shapeDraft.current.x - shapeDraft.start.x);
        const height = Math.abs(shapeDraft.current.y - shapeDraft.start.y);
        if (shapeDraft.tool === 'rectangle') {
          return <rect x={x} y={y} width={width} height={height} className="draw-preview" />;
        }
        return <ellipse cx={x + width / 2} cy={y + height / 2} rx={width / 2} ry={height / 2} className="draw-preview" />;
      })()
    : null;

  const effectiveDirection = directionDraft ?? direction;
  const directionGeometry = effectiveDirection
    ? (() => {
        const rad = (effectiveDirection.angleDeg * Math.PI) / 180;
        const ux = Math.cos(rad);
        const uy = Math.sin(rad);
        const half = effectiveDirection.lengthMm / 2;
        const start = { x: effectiveDirection.center.x - ux * half, y: effectiveDirection.center.y - uy * half };
        const end = { x: effectiveDirection.center.x + ux * half, y: effectiveDirection.center.y + uy * half };
        const headBack = 1.7;
        const headWidth = 0.85;
        return {
          start,
          end,
          center: effectiveDirection.center,
          arrow: `${end.x},${end.y} ${end.x - ux * headBack - uy * headWidth},${end.y - uy * headBack + ux * headWidth} ${end.x - ux * headBack + uy * headWidth},${end.y - uy * headBack - ux * headWidth}`,
        };
      })()
    : null;

  const penPreview = isPenTool && penPoints.length > 0
    ? (() => {
        const preview = penHover ? [...penPoints, penHover] : penPoints;
        return (
        <g className="pen-preview" pointerEvents="none">
          <polyline
            points={preview.map((point) => `${point.x},${point.y}`).join(' ')}
            className="draw-preview-line"
          />
          {penPoints.map((point, index) => (
            <circle
              key={`pen-${index}`}
              cx={point.x}
              cy={point.y}
              r={index === 0 && penPoints.length >= 3 ? 1.5 : 0.9}
              className="pen-anchor"
            />
          ))}
        </g>
        );
      })()
    : null;

  return (
    <div className={cn('canvas-wrap', className)}>
      <div
        className={cn('canvas-scroll', pan && 'is-panning')}
        ref={scrollRef}
        onPointerDownCapture={event => {
          if (!pan || event.button !== 0) return;
          event.preventDefault();
          event.stopPropagation();
          const el = event.currentTarget;
          el.setPointerCapture(event.pointerId);
          panStart.current = { id: event.pointerId, x: el.scrollLeft + event.clientX, y: el.scrollTop + event.clientY };
        }}
        onPointerMove={event => {
          const start = panStart.current;
          if (start?.id === event.pointerId) event.currentTarget.scrollTo(start.x - event.clientX, start.y - event.clientY);
        }}
        onLostPointerCapture={() => { panStart.current = null; }}
        onWheel={(event) => {
          if (!onZoom || (!event.ctrlKey && !event.metaKey)) return;
          event.preventDefault();
          onZoom(event.deltaY < 0 ? 1 : -1);
        }}
      >
        <div className={cn('canvas-sheet', round && 'is-hooped')} style={reserveHoop ? {
          padding: `${displayWidth * 65 / 598}px ${displayWidth * 34 / 598}px ${displayWidth * 25 / 598}px`,
        } : undefined}>
        {round && <div className="hoop-scale" aria-hidden="true">
          {Array.from({ length: 11 }, (_, i) =>
            <span key={i}>{Number((i * canvas.heightMm / 10).toFixed(1))}</span>)}
        </div>}
        <svg
          ref={svgRef}
          className={cn('design-canvas', isDrawingTool && 'is-drawing-tool')}
          viewBox={`0 0 ${canvas.widthMm} ${canvas.heightMm}`}
          style={{ width: `${displayWidth}px`, height: `${displayHeight}px`, flex: 'none', margin: 'auto' }}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onLostPointerCapture={event => {
            if (dragRef.current?.pointerId === event.pointerId) cancelDrag();
            if (stitchDragRef.current?.pointerId === event.pointerId || stitchBoxRef.current?.pointerId === event.pointerId) cancelStitchGesture();
          }}
          onPointerDown={handleSvgPointerDown}
          onDoubleClick={(event) => {
            if (stitchEditActive && stitchEdit && !isDrawingTool && tool !== 'direction') {
              const point = toSvgPoint(event);
              if (!point) return;
              event.preventDefault();
              event.stopPropagation();
              const segment = index?.segment(point, stitchHitRadiusMm, showUnderlay);
              if (segment) stitchEdit.onInsertStitch(segment.afterStitchId, segment.x, segment.y, 'normal');
              return;
            }
            if (isPenTool) {
              event.preventDefault();
              finishPen();
            }
          }}
        >
          <defs>
            <pattern id="design-grid" width="10" height="10" patternUnits="userSpaceOnUse">
              <path d="M 10 0 L 0 0 0 10" fill="none" stroke="rgba(65,75,60,0.34)" strokeWidth="0.25" />
            </pattern>
            <pattern id="design-grid-fine" width="5" height="5" patternUnits="userSpaceOnUse">
              <path d="M 5 0 L 0 0 0 5" fill="none" stroke="rgba(65,75,60,0.22)" strokeWidth="0.2" />
            </pattern>
          </defs>
          <Fabric width={canvas.widthMm} height={canvas.heightMm} linen={linen} round={round} />
          {showGrid ? (
            <>
              <rect x={0} y={0} width={canvas.widthMm} height={canvas.heightMm} data-grid="" fill="url(#design-grid-fine)" />
              <rect x={0} y={0} width={canvas.widthMm} height={canvas.heightMm} data-grid="" fill="url(#design-grid)" />
            </>
          ) : null}
          {objects.map((object) => {
            if (!object.visible) return null;
            if (object.type === 'path') {
              const path = object as PathObject;
              const isSelected = selectedSet.has(path.id);
              const runningLook = path.openContours || stitchTypeByObject.get(path.id) === 'running';
              const baseColor = threadFillByObject.get(path.id) ?? path.fillColor;
              const invisibleHitTarget = stitchOverlayActive;
              return (
                <path
                  key={path.id}
                  data-object-id={path.id}
                  d={path.openContours ? openRingsToPathD(path.rings) : ringsToPathD(path.rings)}
                  fill={invisibleHitTarget ? 'transparent' : runningLook ? 'none' : baseColor}
                  fillRule="evenodd"
                  className={cn(
                    'design-object',
                    path.openContours && 'is-open-contour',
                    runningLook && 'is-running-look',
                    invisibleHitTarget && 'is-hit-target',
                    isSelected && 'is-selected',
                    hoverId === path.id && !isSelected && 'is-hover',
                    path.locked && 'is-locked',
                  )}
                  stroke={
                    invisibleHitTarget
                      ? 'transparent'
                      : runningLook
                        ? baseColor
                        : isSelected ? 'rgba(255,255,255,0.85)' : hoverId === path.id ? 'rgba(255,255,255,0.35)' : 'none'
                  }
                  strokeWidth={invisibleHitTarget ? 0 : runningLook ? (isSelected ? 0.65 : 0.42) : isSelected ? 0.35 : 0.25}
                  strokeLinecap={runningLook || path.openContours ? 'round' : undefined}
                  strokeLinejoin={runningLook || path.openContours ? 'round' : undefined}
                  pointerEvents={stitchEditActive ? 'none' : invisibleHitTarget ? 'all' : path.openContours ? 'visibleStroke' : undefined}
                  onPointerDown={(event) => startObjectDrag(event, path)}
                  onPointerEnter={() => setHoverId(path.id)}
                  onPointerLeave={() => setHoverId((current) => (current === path.id ? null : current))}
                  onDoubleClick={(event) => {
                    if (!effectiveNodeEdit && motifOf(path) && onEditRegion) {
                      event.stopPropagation();
                      onEditRegion(path.id);
                      return;
                    }
                    if (!effectiveNodeEdit || !onInsertPoint || path.lettering) return;
                    event.stopPropagation();
                    const point = toSvgPoint(event);
                    if (!point) return;
                    const hit = nearestSegmentOnPath(path.rings, point);
                    if (hit && hit.distance <= Math.max(2, 4 / zoom)) {
                      onInsertPoint(path.id, hit.ringIndex, hit.segmentIndex, hit.point.x, hit.point.y);
                    }
                  }}
                />
              );
            }
            const href = imageHref(object.assetId);
            if (!href) return null;
            return (
              <image
                key={object.id}
                href={href}
                x={object.x}
                y={object.y}
                width={object.widthMm}
                height={object.heightMm}
                opacity={object.opacity}
                preserveAspectRatio="xMidYMid meet"
                pointerEvents={stitchEditActive ? 'none' : undefined}
                onPointerDown={(event) => startObjectDrag(event, object)}
              />
            );
          })}

          {stitchOverlay ? (
            <g
              className={`stitch-overlay stitch-overlay--${stitchOverlay.style}`}
              data-testid="stitch-overlay"
              data-render-style={stitchOverlay.style}
              pointerEvents="none"
            >
              {/* Keep the completed bitmap when inspecting indexed points and switching back. */}
              <ThreadLayer project={project} blocks={stitchOverlay.style === 'thread' ? stitchOverlay.blocks : undefined}/>
              {stitchOverlay.style === 'lines' && stitchOverlay.blocks.map((block) => (
                    <path
                      key={block.key}
                      d={block.linePath}
                      fill="none"
                      stroke={block.contrast}
                      strokeWidth={1.1}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
              {showUnderlay && stitchOverlay.underlayPath && (
                <path data-testid="underlay-path" d={stitchOverlay.underlayPath} fill="none"
                  stroke="#22628d" strokeWidth={1.2} strokeDasharray="4 2" vectorEffect="non-scaling-stroke" />
              )}
              {showTravel && stitchOverlay.jumpsPath ? (
                <path
                  className="stitch-overlay-jumps"
                  d={stitchOverlay.jumpsPath}
                  fill="none"
                  stroke={stitchOverlay.style === 'lines' ? '#4e4135' : '#f7efe2'}
                  strokeWidth={stitchOverlay.style === 'lines' ? 0.9 : 0.14}
                  strokeDasharray={stitchOverlay.style === 'lines' ? '2 2' : '0.75 0.7'}
                  opacity={stitchOverlay.style === 'lines' ? 0.38 : 0.25}
                  vectorEffect={stitchOverlay.style === 'lines' ? 'non-scaling-stroke' : undefined}
                />
              ) : null}
              {stitchOverlay.style === 'lines' && !stitchEditActive
                ? stitchOverlay.needlePoints.map((point, index) => (
                    <circle
                      key={`needle-point-${index}`}
                      cx={point.x}
                      cy={point.y}
                      r={stitchOverlay.needleRadiusMm}
                      fill="#2a2118"
                      opacity={0.78}
                    />
                  ))
                : null}
              {stitchOverlay.needleIndex !== null && project.stitches[stitchOverlay.needleIndex] ? (
                <g className="stitch-overlay-needle">
                  {(() => {
                    const point = project.stitches[stitchOverlay.needleIndex]!;
                    return (
                      <>
                        <circle cx={point.x} cy={point.y} r={1.15} fill="rgba(255,255,255,0.35)" stroke="#c2410c" strokeWidth={0.26} />
                        <line x1={point.x - 1.8} y1={point.y} x2={point.x + 1.8} y2={point.y} stroke="#c2410c" strokeWidth={0.22} />
                        <line x1={point.x} y1={point.y - 1.8} x2={point.x} y2={point.y + 1.8} stroke="#c2410c" strokeWidth={0.22} />
                        <circle cx={point.x} cy={point.y} r={0.28} fill="#c2410c" />
                      </>
                    );
                  })()}
                </g>
              ) : null}
              {highlightStitchIndex !== null && Number.isInteger(highlightStitchIndex) && highlightStitchIndex >= 0 && highlightStitchIndex < project.stitches.length ? (() => {
                const point = project.stitches[highlightStitchIndex]!;
                return (
                  <g className="stitch-overlay-highlight" transform={`translate(${point.x} ${point.y}) scale(${7 / pixelScale}) translate(${-point.x} ${-point.y})`}>
                    <circle cx={point.x} cy={point.y} r={1.65} fill="rgba(180, 45, 45, 0.18)" stroke="#b42318" strokeWidth={0.3} />
                    <line x1={point.x - 2.4} y1={point.y} x2={point.x + 2.4} y2={point.y} stroke="#b42318" strokeWidth={0.24} />
                    <line x1={point.x} y1={point.y - 2.4} x2={point.x} y2={point.y + 2.4} stroke="#b42318" strokeWidth={0.24} />
                  </g>
                );
              })() : null}
              {highlightStitchIndex === null && !selectedStitchIdSet.size && stitchMarkers
                .slice(0, 16)
                .filter((marker) => {
                  if (!Number.isInteger(marker.stitchIndex) || marker.stitchIndex < 0 || marker.stitchIndex >= project.stitches.length) return false;
                  if (stitchLimit !== undefined && marker.stitchIndex >= stitchLimit) return false;
                  return true;
                })
                .map((marker) => {
                  const point = project.stitches[marker.stitchIndex]!;
                  const color = marker.severity === 'warn' ? '#c27a12' : '#d64545';
                  return (
                    <g key={`marker-${marker.stitchIndex}-${marker.label}`} transform={`translate(${point.x} ${point.y}) scale(${6 / pixelScale}) translate(${-point.x} ${-point.y})`}>
                      <circle cx={point.x} cy={point.y} r={1.7} fill="rgba(15,19,25,0.92)" stroke={color} strokeWidth={0.28} />
                      <text
                        x={point.x}
                        y={point.y + 0.52}
                        textAnchor="middle"
                        fontSize={1.55}
                        fontWeight={700}
                        fill={color}
                        fontFamily="Segoe UI, system-ui, sans-serif"
                      >
                        {marker.label.slice(0, 2)}
                      </text>
                    </g>
                  );
                })}
            </g>
          ) : null}

          {stitchEditActive && stitchEdit ? (
            <g className="stitch-edit-overlay" data-testid="stitch-edit-overlay" pointerEvents="none">
              {singleIndex !== undefined && (() => {
                const prev = stitchEdit.stitches[singleIndex - 1];
                const current = stitchEdit.stitches[singleIndex]!;
                const next = stitchEdit.stitches[singleIndex + 1];
                if (current.kind !== 'normal') return null;
                const x = current.x + (stitchDragPreview?.dx ?? 0);
                const y = current.y + (stitchDragPreview?.dy ?? 0);
                return (
                  <g stroke="#d15514" strokeWidth={2.25} strokeLinecap="round" data-testid="selected-segments">
                    {prev?.kind === 'normal' && <line x1={prev.x} y1={prev.y} x2={x} y2={y} vectorEffect="non-scaling-stroke" />}
                    {next?.kind === 'normal' && <line x1={x} y1={y} x2={next.x} y2={next.y} vectorEffect="non-scaling-stroke" />}
                  </g>
                );
              })()}
              {stitchDisplayPoints.map((point) => {
                const selected = selectedStitchIdSet.has(point.id);
                const preview = selected && stitchDragPreview ? stitchDragPreview : null;
                const cx = point.x + (preview?.dx ?? 0);
                const cy = point.y + (preview?.dy ?? 0);
                return (
                  <circle
                    key={point.id}
                    data-stitch-id={point.id}
                    data-object-id={point.sourceObjectId}
                    data-kind={point.kind}
                    cx={cx}
                    cy={cy}
                    r={(selected ? 5 : point.kind === 'normal' ? 1.9 : 3.1) / pixelScale}
                    className={cn(
                      'stitch-edit-point',
                      `is-${point.kind}`,
                      selected && 'is-selected',
                      point.kind !== 'normal' && 'is-event',
                    )}
                  />
                );
              })}
              {stitchDragPreview
                ? stitchDisplayPoints.map((original) => {
                    const id = original.id;
                    if (!selectedStitchIdSet.has(id)) return null;
                    return (
                      <line
                        key={`stitch-drag-${id}`}
                        x1={original.x}
                        y1={original.y}
                        x2={original.x + stitchDragPreview.dx}
                        y2={original.y + stitchDragPreview.dy}
                        className="stitch-drag-tether"
                      />
                    );
                  })
                : null}
              {stitchBoxDraft ? (
                <rect
                  data-testid="stitch-selection-box"
                  x={Math.min(stitchBoxDraft.start.x, stitchBoxDraft.current.x)}
                  y={Math.min(stitchBoxDraft.start.y, stitchBoxDraft.current.y)}
                  width={Math.abs(stitchBoxDraft.current.x - stitchBoxDraft.start.x)}
                  height={Math.abs(stitchBoxDraft.current.y - stitchBoxDraft.start.y)}
                  className="stitch-selection-box"
                />
              ) : null}
            </g>
          ) : null}

          {selectedSet.size > 1 && !(renderStyle === 'thread' && selectedSet.size === objects.length) && !stitchEditActive && (
            <g className="selection-overlay" pointerEvents="none">
              {multiBounds.map(({ id, bounds }) => {
                return <rect key={id} className="selection-rect" x={bounds.minX} y={bounds.minY}
                  width={Math.max(1, bounds.maxX - bounds.minX)} height={Math.max(1, bounds.maxY - bounds.minY)} />;
              })}
            </g>
          )}
          {selectedBounds && !stitchEditActive ? (
            <g className="selection-overlay" pointerEvents="none">
              <rect
                x={selectedBounds.minX}
                y={selectedBounds.minY}
                width={Math.max(1, selectedBounds.maxX - selectedBounds.minX)}
                height={Math.max(1, selectedBounds.maxY - selectedBounds.minY)}
                className="selection-rect"
              />
              {[
                [selectedBounds.minX, selectedBounds.minY],
                [selectedBounds.maxX, selectedBounds.minY],
                [selectedBounds.maxX, selectedBounds.maxY],
                [selectedBounds.minX, selectedBounds.maxY],
              ].map(([x, y], index) => (
                <rect
                  key={`handle-${index}`}
                  x={(x ?? 0) - 1}
                  y={(y ?? 0) - 1}
                  width={2}
                  height={2}
                  className="selection-handle"
                />
              ))}
            </g>
          ) : null}
          {effectiveDirection && directionGeometry ? (
            <g className="direction-overlay">
              <line
                x1={directionGeometry.start.x}
                y1={directionGeometry.start.y}
                x2={directionGeometry.end.x}
                y2={directionGeometry.end.y}
                className="direction-line"
                pointerEvents="none"
              />
              <polygon points={directionGeometry.arrow} className="direction-arrow" pointerEvents="none" />
              <circle
                cx={directionGeometry.end.x}
                cy={directionGeometry.end.y}
                r={1.35}
                className="direction-handle"
                onPointerDown={(event) => startDirectionDrag(event, 'endpoint')}
              >
                <title>拖动改变填充角度</title>
              </circle>
              <circle
                cx={directionGeometry.start.x}
                cy={directionGeometry.start.y}
                r={1.35}
                className="direction-handle"
                onPointerDown={(event) => startDirectionDrag(event, 'endpoint')}
              >
                <title>拖动改变填充角度</title>
              </circle>
              <circle
                cx={directionGeometry.center.x}
                cy={directionGeometry.center.y}
                r={1.6}
                className="direction-center"
                onPointerDown={(event) => startDirectionDrag(event, 'center')}
              >
                <title>拖动移动方向线（改变填充相位）</title>
              </circle>
            </g>
          ) : null}
          {effectiveNodeEdit && selected && selected.type === 'path' && !selected.lettering ? (
            <g className="node-overlay">
              {selected.rings.map((ring, ringIndex) =>
                ring.map((point, pointIndex) => {
                  const isNodeSelected =
                    selectedNode?.objectId === selected.id &&
                    selectedNode.ringIndex === ringIndex &&
                    selectedNode.pointIndex === pointIndex;
                  return (
                    <circle
                      key={`node-${ringIndex}-${pointIndex}`}
                      cx={point.x}
                      cy={point.y}
                      r={isNodeSelected ? 1.55 : 1.15}
                      className={cn('node-dot', isNodeSelected && 'is-selected')}
                      onPointerDown={(event) => startPointDrag(event, selected, ringIndex, pointIndex)}
                      onDoubleClick={(event) => {
                        event.stopPropagation();
                        if (onDeletePoint) {
                          onDeletePoint(selected.id, ringIndex, pointIndex);
                          setSelectedNode(null);
                        }
                      }}
                    >
                      <title>拖动节点；双击删除节点</title>
                    </circle>
                  );
                }),
              )}
            </g>
          ) : null}
          {shapePreview}
          {penPreview}
        </svg>
        </div>
      </div>
    </div>
  );
}
