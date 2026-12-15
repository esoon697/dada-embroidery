import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { assetDataUrl, objectBounds, sortedObjects, type DesignObject, type PathObject, type ProjectSnapshot, type Vec2 } from '@aemb/core';
import { ringsToPathD, cn } from '../lib/format';
import { useWorkspace } from '../state/workspace';

type DragState =
  | { mode: 'object'; id: string; last: Vec2; moved: boolean }
  | { mode: 'point'; id: string; ring: number; index: number; moved: boolean }
  | null;

export function DesignCanvas({
  project,
  selectedId,
  zoom = 1,
  nodeEdit = false,
  onSelect,
  showGrid = true,
  className,
}: {
  project: ProjectSnapshot;
  selectedId: string | null;
  zoom?: number;
  nodeEdit?: boolean;
  onSelect: (id: string | null) => void;
  showGrid?: boolean;
  className?: string;
}): JSX.Element {
  const { actions } = useWorkspace();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });

  const canvas = project.design.canvas;

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return undefined;
    const update = (): void => setViewport({ width: element.clientWidth, height: element.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // 100% zoom means "fit the canvas into the visible stage"; user zoom multiplies it.
  const fitScale = useMemo(() => {
    if (viewport.width <= 0 || viewport.height <= 0) return 4;
    const availableWidth = Math.max(20, viewport.width - 28);
    const availableHeight = Math.max(20, viewport.height - 28);
    return Math.max(0.2, Math.min(availableWidth / canvas.widthMm, availableHeight / canvas.heightMm));
  }, [viewport.width, viewport.height, canvas.widthMm, canvas.heightMm]);
  const displayWidth = canvas.widthMm * fitScale * zoom;
  const displayHeight = canvas.heightMm * fitScale * zoom;
  const objects = useMemo(() => sortedObjects(project.design), [project.design]);
  const selected = useMemo(
    () => objects.find((object) => object.id === selectedId) ?? null,
    [objects, selectedId],
  );
  const selectedBounds = selected ? objectBounds(selected) : null;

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

  const startObjectDrag = (event: ReactPointerEvent<SVGElement>, object: DesignObject) => {
    event.stopPropagation();
    onSelect(object.id);
    if (object.locked) return;
    const point = toSvgPoint(event);
    if (!point) return;
    dragRef.current = { mode: 'object', id: object.id, last: point, moved: false };
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
    actions.beginTransform();
  };

  const startPointDrag = (event: ReactPointerEvent<SVGCircleElement>, object: PathObject, ring: number, index: number) => {
    event.stopPropagation();
    const point = toSvgPoint(event);
    if (!point) return;
    dragRef.current = { mode: 'point', id: object.id, ring, index, moved: false };
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
    actions.beginTransform();
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const point = toSvgPoint(event);
    if (!point) return;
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

  const imageHref = (assetId: string): string | null => {
    const asset = project.design.assets[assetId];
    return asset ? assetDataUrl(asset) : null;
  };

  return (
    <div className={cn('canvas-wrap', className)}>
      <div className="canvas-scroll" ref={scrollRef}>
        <svg
          ref={svgRef}
          className="design-canvas"
          viewBox={`0 0 ${canvas.widthMm} ${canvas.heightMm}`}
          style={{ width: `${displayWidth}px`, height: `${displayHeight}px`, flex: 'none', margin: 'auto' }}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) onSelect(null);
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
              const isSelected = path.id === selectedId;
              return (
                <path
                  key={path.id}
                  d={ringsToPathD(path.rings)}
                  fill={path.fillColor}
                  fillRule="evenodd"
                  className={cn(
                    'design-object',
                    isSelected && 'is-selected',
                    hoverId === path.id && !isSelected && 'is-hover',
                    path.locked && 'is-locked',
                  )}
                  stroke={isSelected ? 'rgba(255,255,255,0.85)' : hoverId === path.id ? 'rgba(255,255,255,0.35)' : 'none'}
                  strokeWidth={isSelected ? 0.35 : 0.25}
                  onPointerDown={(event) => startObjectDrag(event, path)}
                  onPointerEnter={() => setHoverId(path.id)}
                  onPointerLeave={() => setHoverId((current) => (current === path.id ? null : current))}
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
                onPointerDown={(event) => startObjectDrag(event, object)}
              />
            );
          })}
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
          {nodeEdit && selected && selected.type === 'path' ? (
            <g className="node-overlay">
              {selected.rings.map((ring, ringIndex) =>
                ring.map((point, pointIndex) => (
                  <circle
                    key={`node-${ringIndex}-${pointIndex}`}
                    cx={point.x}
                    cy={point.y}
                    r={1.15}
                    className="node-dot"
                    onPointerDown={(event) => startPointDrag(event, selected, ringIndex, pointIndex)}
                  />
                )),
              )}
            </g>
          ) : null}
        </svg>
      </div>
      <div className="canvas-ruler">
        <span>{canvas.widthMm} × {canvas.heightMm} mm</span>
        <span>1 mm 网格</span>
      </div>
    </div>
  );
}
