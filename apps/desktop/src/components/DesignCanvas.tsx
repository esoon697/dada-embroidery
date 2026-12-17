import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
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
import { buildStitchOverlay, type StitchVisualStyle } from '../lib/stitchOverlay';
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

type DragState =
  | { mode: 'object'; id: string; last: Vec2; moved: boolean }
  | { mode: 'point'; id: string; ring: number; index: number; moved: boolean }
  | null;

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
  nodeEdit = false,
  tool = 'select',
  onSelect,
  onZoom,
  onCreatePath,
  onInsertPoint,
  onDeletePoint,
  direction = null,
  onDirectionChange,
  readOnly = false,
  selectOnly = false,
  showGrid = true,
  colorMode = 'fill',
  renderStyle = 'shape',
  stitchLimit,
  showStitchNeedle = false,
  stitchMarkers = [],
  highlightStitchIndex = null,
  stitchEdit = null,
  className,
}: {
  project: ProjectSnapshot;
  selectedId: string | null;
  /** Additional selected objects highlighted while a batch (e.g. thread group) is selected. */
  selectedIds?: string[];
  zoom?: number;
  nodeEdit?: boolean;
  tool?: CanvasTool;
  onSelect: (id: string | null) => void;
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
  className?: string;
}): JSX.Element {
  const { actions } = useWorkspace();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [selectedNode, setSelectedNode] = useState<{ objectId: string; ringIndex: number; pointIndex: number } | null>(null);
  const [shapeDraft, setShapeDraft] = useState<{ tool: 'rectangle' | 'ellipse'; start: Vec2; current: Vec2 } | null>(null);
  const [penPoints, setPenPoints] = useState<Vec2[]>([]);
  const [penHover, setPenHover] = useState<Vec2 | null>(null);
  const [directionDraft, setDirectionDraft] = useState<DirectionLineInfo | null>(null);
  const [stitchDragPreview, setStitchDragPreview] = useState<{ dx: number; dy: number; ids: string[] } | null>(null);
  const [stitchBoxDraft, setStitchBoxDraft] = useState<{ start: Vec2; current: Vec2; additive: boolean } | null>(null);
  const stitchDragRef = useRef<{
    start: Vec2;
    originals: Array<{ stitchId: string; x: number; y: number }>;
    dx: number;
    dy: number;
    moved: boolean;
  } | null>(null);
  const stitchBoxRef = useRef<{ start: Vec2; current: Vec2; additive: boolean } | null>(null);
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

  // 100% zoom means "fit the canvas into the visible stage"; user zoom multiplies it.
  const fitScale = useMemo(() => {
    if (viewport.width <= 0 || viewport.height <= 0) return 4;
    const availableWidth = Math.max(20, viewport.width - 12);
    const availableHeight = Math.max(20, viewport.height - 12);
    return Math.max(0.2, Math.min(availableWidth / canvas.widthMm, availableHeight / canvas.heightMm));
  }, [viewport.width, viewport.height, canvas.widthMm, canvas.heightMm]);
  const displayWidth = canvas.widthMm * fitScale * zoom;
  const displayHeight = canvas.heightMm * fitScale * zoom;
  const objects = useMemo(() => sortedObjects(project.design), [project.design]);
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
  const selectedBounds = selected ? objectBounds(selected) : null;
  const stitchTypeByObject = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of project.embroidery.objects) map.set(item.designObjectId, item.stitchType);
    return map;
  }, [project.embroidery.objects]);
  const overlayStyle: StitchVisualStyle | null = renderStyle === 'shape' ? null : renderStyle;
  const stitchOverlayActive = overlayStyle !== null && project.stitches.length > 0;
  const stitchOverlay = useMemo(
    () =>
      stitchOverlayActive && overlayStyle
        ? buildStitchOverlay(project, overlayStyle, {
            ...(stitchLimit !== undefined ? { limit: stitchLimit } : {}),
            zoom,
            showNeedle: showStitchNeedle,
          })
        : null,
    [project, project.colorBlocks, project.embroidery.threadPalette, project.stitches, overlayStyle, showStitchNeedle, stitchLimit, stitchOverlayActive, zoom],
  );

  const stitchEditActive = Boolean(stitchEdit?.enabled && renderStyle === 'lines' && stitchEdit.stitches.length > 0);
  const selectedStitchIdSet = useMemo(() => new Set(stitchEdit?.selectedIds ?? []), [stitchEdit?.selectedIds]);
  const stitchHitRadiusMm = Math.max(0.8, 8 / Math.max(0.25, fitScale * zoom));
  const stitchDisplayPoints = useMemo(() => {
    if (!stitchEditActive || !stitchEdit) return [] as IdentifiedStitch[];
    const all = stitchEdit.stitches;
    const stride = Math.max(1, Math.ceil(all.length / 1600));
    const points: IdentifiedStitch[] = [];
    const rendered = new Set<string>();
    for (let index = 0; index < all.length; index += stride) {
      const stitch = all[index]!;
      points.push(stitch);
      rendered.add(stitch.id);
    }
    for (const stitch of all) {
      if (!selectedStitchIdSet.has(stitch.id) || rendered.has(stitch.id)) continue;
      points.push(stitch);
      rendered.add(stitch.id);
    }
    return points;
  }, [selectedStitchIdSet, stitchEdit, stitchEditActive]);

  const findNearestStitch = (point: Vec2): IdentifiedStitch | null => {
    if (!stitchEditActive || !stitchEdit) return null;
    let best: IdentifiedStitch | null = null;
    let bestDistance = stitchHitRadiusMm;
    for (const stitch of stitchEdit.stitches) {
      const distance = Math.hypot(stitch.x - point.x, stitch.y - point.y);
      if (distance <= bestDistance) {
        best = stitch;
        bestDistance = distance;
      }
    }
    return best;
  };

  const findNearestStitchSegment = (point: Vec2): { afterStitchId: string; distance: number } | null => {
    if (!stitchEditActive || !stitchEdit) return null;
    let best: { afterStitchId: string; distance: number } | null = null;
    const stitches = stitchEdit.stitches;
    for (let index = 0; index < stitches.length - 1; index += 1) {
      const from = stitches[index]!;
      const to = stitches[index + 1]!;
      if (from.kind !== 'normal' || to.kind !== 'normal') continue;
      if (Math.hypot(to.x - from.x, to.y - from.y) > 40) continue;
      const hit = pointSegmentDistance(point, from, to);
      if (hit.distance <= stitchHitRadiusMm && (!best || hit.distance < best.distance)) {
        best = { afterStitchId: from.id, distance: hit.distance };
      }
    }
    return best;
  };

  const finishStitchDrag = (): void => {
    const drag = stitchDragRef.current;
    stitchDragRef.current = null;
    setStitchDragPreview(null);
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
    stitchBoxRef.current = null;
    setStitchBoxDraft(null);
    if (!box || !stitchEdit) return;
    const x0 = Math.min(box.start.x, box.current.x);
    const y0 = Math.min(box.start.y, box.current.y);
    const x1 = Math.max(box.start.x, box.current.x);
    const y1 = Math.max(box.start.y, box.current.y);
    if (x1 - x0 < 0.4 && y1 - y0 < 0.4) {
      if (!box.additive) stitchEdit.onSelectStitches([]);
      return;
    }
    const ids = stitchEdit.stitches
      .filter((stitch) => stitch.x >= x0 && stitch.x <= x1 && stitch.y >= y0 && stitch.y <= y1)
      .map((stitch) => stitch.id);
    stitchEdit.onSelectStitches(box.additive ? [...new Set([...stitchEdit.selectedIds, ...ids])] : ids);
  };

  useEffect(() => {
    if (!stitchEditActive || !stitchEdit) return undefined;
    const handler = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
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
  }, [stitchEdit, stitchEditActive]);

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
    if (isDrawingTool) return;
    event.stopPropagation();
    onSelect(object.id);
    if (readOnly || selectOnly || object.locked) return;
    const point = toSvgPoint(event);
    if (!point) return;
    dragRef.current = { mode: 'object', id: object.id, last: point, moved: false };
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
    actions.beginTransform('移动对象');
  };

  const startPointDrag = (event: ReactPointerEvent<SVGCircleElement>, object: PathObject, ring: number, index: number) => {
    event.stopPropagation();
    const point = toSvgPoint(event);
    if (!point) return;
    setSelectedNode({ objectId: object.id, ringIndex: ring, pointIndex: index });
    dragRef.current = { mode: 'point', id: object.id, ring, index, moved: false };
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
    actions.beginTransform('编辑节点');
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
      const dx = point.x - stitchDrag.start.x;
      const dy = point.y - stitchDrag.start.y;
      stitchDrag.dx = dx;
      stitchDrag.dy = dy;
      if (Math.hypot(dx, dy) > 0.05) stitchDrag.moved = true;
      setStitchDragPreview({
        dx,
        dy,
        ids: stitchDrag.originals.map((original) => original.stitchId),
      });
      return;
    }
    const stitchBox = stitchBoxRef.current;
    if (stitchBox) {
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
    if (!drag) return;
    if (drag.mode === 'object') {
      const dx = point.x - drag.last.x;
      const dy = point.y - drag.last.y;
      if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return;
      actions.translateObjectBy(drag.id, dx, dy);
      drag.last = point;
      drag.moved = true;
    } else {
      actions.movePoint(drag.id, drag.ring, drag.index, point.x, point.y);
      drag.moved = true;
    }
  };

  const finishDrag = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    actions.endTransform();
  };

  const handlePointerUp = () => {
    if (stitchDragRef.current) {
      finishStitchDrag();
      return;
    }
    if (stitchBoxRef.current) {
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
    finishDrag();
  };

  const handleSvgPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (stitchEditActive && stitchEdit && !isDrawingTool && tool !== 'direction') {
      if (event.button !== 0) return;
      const point = toSvgPoint(event);
      if (!point) return;
      event.preventDefault();
      const additive = event.shiftKey || event.ctrlKey || event.metaKey;
      const hit = findNearestStitch(point);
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
            .map((id) => stitchEdit.stitches.find((stitch) => stitch.id === id))
            .filter((stitch): stitch is IdentifiedStitch => Boolean(stitch))
            .map((stitch) => ({ stitchId: stitch.id, x: stitch.x, y: stitch.y }));
          stitchDragRef.current = { start: point, originals, dx: 0, dy: 0, moved: false };
          setStitchDragPreview({ dx: 0, dy: 0, ids: nextIds });
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }
        return;
      }
      stitchBoxRef.current = { start: point, current: point, additive };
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
    if (event.target === event.currentTarget) {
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
        className="canvas-scroll"
        ref={scrollRef}
        onWheel={(event) => {
          if (!onZoom || (!event.ctrlKey && !event.metaKey)) return;
          event.preventDefault();
          onZoom(event.deltaY < 0 ? 1 : -1);
        }}
      >
        <svg
          ref={svgRef}
          className={cn('design-canvas', isDrawingTool && 'is-drawing-tool')}
          viewBox={`0 0 ${canvas.widthMm} ${canvas.heightMm}`}
          style={{ width: `${displayWidth}px`, height: `${displayHeight}px`, flex: 'none', margin: 'auto' }}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onPointerDown={handleSvgPointerDown}
          onDoubleClick={(event) => {
            if (stitchEditActive && stitchEdit && !isDrawingTool && tool !== 'direction') {
              const point = toSvgPoint(event);
              if (!point) return;
              event.preventDefault();
              event.stopPropagation();
              const hit = findNearestStitch(point);
              if (hit) {
                stitchEdit.onInsertStitch(hit.id, point.x, point.y, 'normal');
                return;
              }
              const segment = findNearestStitchSegment(point);
              if (segment) stitchEdit.onInsertStitch(segment.afterStitchId, point.x, point.y, 'normal');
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
              <path d="M 10 0 L 0 0 0 10" fill="none" stroke="rgba(255,255,255,0.055)" strokeWidth="0.25" />
            </pattern>
            <pattern id="design-grid-fine" width="5" height="5" patternUnits="userSpaceOnUse">
              <path d="M 5 0 L 0 0 0 5" fill="none" stroke="rgba(255,255,255,0.03)" strokeWidth="0.2" />
            </pattern>
          </defs>
          <rect
            x={0}
            y={0}
            width={canvas.widthMm}
            height={canvas.heightMm}
            className="canvas-fabric"
            rx={1.5}
          />
          {showGrid ? (
            <>
              <rect x={0} y={0} width={canvas.widthMm} height={canvas.heightMm} fill="url(#design-grid-fine)" />
              <rect x={0} y={0} width={canvas.widthMm} height={canvas.heightMm} fill="url(#design-grid)" />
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
                    if (!effectiveNodeEdit || !onInsertPoint) return;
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
              {stitchOverlay.style === 'thread'
                ? stitchOverlay.blocks.map((block) => (
                    <g key={block.key}>
                      <path
                        d={block.threadPath}
                        fill="none"
                        stroke={block.shadow}
                        strokeWidth={0.64}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <path
                        d={block.threadPath}
                        fill="none"
                        stroke={block.color}
                        strokeWidth={0.43}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <path
                        d={block.threadPath}
                        fill="none"
                        stroke={block.highlight}
                        strokeWidth={0.13}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </g>
                  ))
                : stitchOverlay.blocks.map((block) => (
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
              {stitchOverlay.jumpsPath ? (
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
              {stitchOverlay.style === 'lines'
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
                  <g className="stitch-overlay-highlight">
                    <circle cx={point.x} cy={point.y} r={1.65} fill="rgba(180, 45, 45, 0.18)" stroke="#b42318" strokeWidth={0.3} />
                    <line x1={point.x - 2.4} y1={point.y} x2={point.x + 2.4} y2={point.y} stroke="#b42318" strokeWidth={0.24} />
                    <line x1={point.x} y1={point.y - 2.4} x2={point.x} y2={point.y + 2.4} stroke="#b42318" strokeWidth={0.24} />
                  </g>
                );
              })() : null}
              {stitchMarkers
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
                    <g key={`marker-${marker.stitchIndex}-${marker.label}`}>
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
              {stitchDisplayPoints.map((point) => {
                const selected = selectedStitchIdSet.has(point.id);
                const preview = selected && stitchDragPreview ? stitchDragPreview : null;
                const cx = point.x + (preview?.dx ?? 0);
                const cy = point.y + (preview?.dy ?? 0);
                return (
                  <circle
                    key={point.id}
                    data-stitch-id={point.id}
                    data-kind={point.kind}
                    cx={cx}
                    cy={cy}
                    r={selected ? 1.65 : 0.78}
                    className={cn(
                      'stitch-edit-point',
                      `is-${point.kind}`,
                      selected && 'is-selected',
                      point.kind !== 'normal' && 'is-event',
                    )}
                  />
                );
              })}
              {stitchDragPreview && stitchDragPreview.ids.length > 0
                ? stitchDragPreview.ids.map((id) => {
                    const original = stitchEdit.stitches.find((stitch) => stitch.id === id);
                    if (!original) return null;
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

          {selectedBounds ? (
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
          {effectiveNodeEdit && selected && selected.type === 'path' ? (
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
      <div className="canvas-ruler">
        <span>{canvas.widthMm} × {canvas.heightMm} mm</span>
        <span>
          {isDrawingTool
            ? isPenTool
              ? '单击添加锚点；双击 / Enter / 点击起点闭合；Esc 取消'
              : '按住拖动绘制；Esc 取消'
            : stitchEditActive
              ? '单击针迹点选择；Shift/Ctrl 多选；拖动空白框选；拖动选中点移动；双击线段插入；Del 删除'
              : effectiveNodeEdit
                ? '拖动节点；双击路径段插入节点；双击节点或 Del 删除节点'
                : '1 mm 网格'}
        </span>
      </div>
    </div>
  );
}
