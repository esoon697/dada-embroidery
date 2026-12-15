import { useEffect, useMemo, useRef, useState } from 'react';
import {
  objectBounds,
  type ColorBlock,
  type EmbroideryObject,
  type PathObject,
  type ProjectSnapshot,
  type Stitch,
  type ThreadColor,
} from '@aemb/core';
import { ringsToPathD, threadHex } from '../lib/format';

type Segment = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  kind: Stitch['kind'];
  color: string;
  role?: Stitch['role'];
  index: number;
};

type CacheMeta = {
  width: number;
  height: number;
  dpr: number;
  scale: number;
  offsetX: number;
  offsetY: number;
  showJumps: boolean;
  showUnderlay: boolean;
  showNeedlePoints: boolean;
  segments: Segment[];
  pointStride: number;
  drawn: number;
};

function buildSegments(stitches: Stitch[], blocks: ColorBlock[], palette: ThreadColor[]): Segment[] {
  const colorByIndex: string[] = new Array(stitches.length).fill(palette[0]?.hex ?? '#cccccc');
  for (const block of blocks) {
    const hex = threadHex(palette, block.threadColorId);
    for (let index = block.startStitch; index <= block.endStitch && index < stitches.length; index += 1) {
      colorByIndex[index] = hex;
    }
  }
  const segments: Segment[] = [];
  for (let index = 1; index < stitches.length; index += 1) {
    const from = stitches[index - 1];
    const to = stitches[index];
    if (!from || !to) continue;
    segments.push({
      x1: from.x,
      y1: from.y,
      x2: to.x,
      y2: to.y,
      kind: to.kind,
      color: colorByIndex[index] ?? '#cccccc',
      role: to.role ?? from.role,
      index,
    });
  }
  return segments;
}

function drawSegmentRange(
  context: CanvasRenderingContext2D,
  segments: readonly Segment[],
  fromIndex: number,
  toIndex: number,
  layout: { scale: number; offsetX: number; offsetY: number },
  options: { showJumps: boolean; showUnderlay: boolean; showNeedlePoints: boolean; pointStride: number },
): void {
  const { scale, offsetX, offsetY } = layout;
  const tx = (x: number): number => offsetX + x * scale;
  const ty = (y: number): number => offsetY + y * scale;
  const normalWidth = Math.max(1.1, 0.42 * scale);
  context.lineCap = 'round';
  context.lineJoin = 'round';
  const end = Math.min(segments.length, toIndex);
  for (let i = Math.max(0, fromIndex); i < end; i += 1) {
    const segment = segments[i]!;
    if (!options.showUnderlay && segment.role === 'underlay') continue;
    if (segment.kind === 'jump') {
      if (!options.showJumps) continue;
      context.strokeStyle = 'rgba(124, 196, 255, 0.5)';
      context.lineWidth = 1;
      context.setLineDash([3, 4]);
      context.beginPath();
      context.moveTo(tx(segment.x1), ty(segment.y1));
      context.lineTo(tx(segment.x2), ty(segment.y2));
      context.stroke();
      context.setLineDash([]);
      continue;
    }
    if (segment.kind === 'normal') {
      const isUnderlay = segment.role === 'underlay';
      context.strokeStyle = segment.color;
      context.lineWidth = isUnderlay ? Math.max(0.8, normalWidth * 0.8) : normalWidth;
      context.globalAlpha = isUnderlay ? 0.62 : 1;
      context.setLineDash(isUnderlay ? [2, 2] : []);
      context.beginPath();
      context.moveTo(tx(segment.x1), ty(segment.y1));
      context.lineTo(tx(segment.x2), ty(segment.y2));
      context.stroke();
      context.globalAlpha = 1;
      context.setLineDash([]);
      if (options.showNeedlePoints && segment.index % options.pointStride === 0) {
        const x = tx(segment.x2);
        const y = ty(segment.y2);
        context.fillStyle = segment.color;
        context.beginPath();
        context.arc(x, y, Math.max(1, scale * 0.28), 0, Math.PI * 2);
        context.fill();
      }
      continue;
    }
    if (segment.kind === 'trim') {
      context.strokeStyle = '#ff6b6b';
      context.lineWidth = 1.4;
      const x = tx(segment.x2);
      const y = ty(segment.y2);
      context.beginPath();
      context.moveTo(x - 4, y - 4);
      context.lineTo(x + 4, y + 4);
      context.moveTo(x + 4, y - 4);
      context.lineTo(x - 4, y + 4);
      context.stroke();
      continue;
    }
    if (segment.kind === 'color-change') {
      context.fillStyle = '#ffd166';
      const x = tx(segment.x2);
      const y = ty(segment.y2);
      context.beginPath();
      context.moveTo(x, y - 4);
      context.lineTo(x + 4, y);
      context.lineTo(x, y + 4);
      context.lineTo(x - 4, y);
      context.closePath();
      context.fill();
      continue;
    }
    if (segment.kind === 'stop') {
      context.strokeStyle = '#ff9f43';
      context.lineWidth = 1.4;
      const x = tx(segment.x2);
      const y = ty(segment.y2);
      context.strokeRect(x - 3.5, y - 3.5, 7, 7);
    }
  }
}

/**
 * Canvas 2D stitch renderer with an incremental cache. Completed stitches are
 * accumulated into an offscreen canvas; normal playback frames copy that cache
 * and only draw newly completed segments, so large designs do not replay the
 * whole stitch list on every animation frame. Seeking backwards or changing
 * zoom/display options rebuilds the cache once.
 */
export function StitchCanvas({
  project,
  progress,
  showJumps = true,
  showNeedle = true,
  showUnderlay = true,
  showNeedlePoints = false,
  showOutlines = false,
  showDirections = false,
  zoom = 1,
  center = null,
  className,
}: {
  project: ProjectSnapshot;
  progress: number;
  showJumps?: boolean;
  showNeedle?: boolean;
  /** When false, stitches tagged as underlay are hidden for a top-stitch-only preview. */
  showUnderlay?: boolean;
  showNeedlePoints?: boolean;
  showOutlines?: boolean;
  showDirections?: boolean;
  /** Magnification around `center` (1 = fit entire hoop). */
  zoom?: number;
  /** Focus point in millimetres; defaults to the canvas centre. */
  center?: { x: number; y: number } | null;
  className?: string;
}): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cacheCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cacheMetaRef = useRef<CacheMeta | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 640, height: 640 });

  const canvas = project.design.canvas;
  const segments = useMemo(
    () => buildSegments(project.stitches, project.colorBlocks, project.embroidery.threadPalette),
    [project.stitches, project.colorBlocks, project.embroidery.threadPalette],
  );

  const outlinePaths = useMemo(() => {
    if (!showOutlines) return [];
    return project.design.objects
      .filter((object): object is PathObject => object.type === 'path' && object.visible)
      .map((object) => ({ id: object.id, path: new Path2D(ringsToPathD(object.rings)) }));
  }, [project.design.objects, showOutlines]);

  const directionLines = useMemo(() => {
    if (!showDirections) return [];
    const lines: Array<{ id: string; x1: number; y1: number; x2: number; y2: number }> = [];
    for (const object of project.design.objects) {
      if (object.type !== 'path' || !object.visible) continue;
      const embroidery = project.embroidery.objects.find((item: EmbroideryObject) => item.designObjectId === object.id);
      if (!embroidery) continue;
      const bounds = objectBounds(object);
      const cx = (bounds.minX + bounds.maxX) / 2;
      const cy = (bounds.minY + bounds.maxY) / 2;
      const width = bounds.maxX - bounds.minX;
      const height = bounds.maxY - bounds.minY;
      const length = Math.max(8, Math.min(28, Math.max(width, height) * 0.55));
      const rad = (embroidery.parameters.angleDeg * Math.PI) / 180;
      const dx = (Math.cos(rad) * length) / 2;
      const dy = (Math.sin(rad) * length) / 2;
      lines.push({ id: object.id, x1: cx - dx, y1: cy - dy, x2: cx + dx, y2: cy + dy });
    }
    return lines;
  }, [project.design.objects, project.embroidery.objects, showDirections]);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setSize({ width, height });
    });
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = canvasRef.current;
    if (!element) return;
    const dpr = window.devicePixelRatio || 1;
    const pixelWidth = Math.max(1, Math.floor(size.width * dpr));
    const pixelHeight = Math.max(1, Math.floor(size.height * dpr));
    if (element.width !== pixelWidth) element.width = pixelWidth;
    if (element.height !== pixelHeight) element.height = pixelHeight;
    const context = element.getContext('2d');
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, size.width, size.height);

    const padding = 26;
    const zoomFactor = Math.min(8, Math.max(0.5, zoom));
    const fitScale = Math.min(
      (size.width - padding * 2) / Math.max(1, canvas.widthMm),
      (size.height - padding * 2) / Math.max(1, canvas.heightMm),
    );
    const scale = fitScale * zoomFactor;
    const viewCenter = center ?? { x: canvas.widthMm / 2, y: canvas.heightMm / 2 };
    const offsetX = size.width / 2 - viewCenter.x * scale;
    const offsetY = size.height / 2 - viewCenter.y * scale;
    const tx = (x: number): number => offsetX + x * scale;
    const ty = (y: number): number => offsetY + y * scale;
    const hoopX = offsetX;
    const hoopY = offsetY;
    const hoopW = canvas.widthMm * scale;
    const hoopH = canvas.heightMm * scale;

    // Hoop / fabric background.
    context.fillStyle = '#12161d';
    context.fillRect(0, 0, size.width, size.height);
    context.save();
    context.beginPath();
    context.rect(hoopX, hoopY, hoopW, hoopH);
    context.fillStyle = '#171c24';
    context.fill();
    context.clip();

    // Millimetre grid.
    context.strokeStyle = 'rgba(255,255,255,0.045)';
    context.lineWidth = 1;
    for (let x = 0; x <= canvas.widthMm; x += 10) {
      context.beginPath();
      context.moveTo(tx(x), hoopY);
      context.lineTo(tx(x), hoopY + hoopH);
      context.stroke();
    }
    for (let y = 0; y <= canvas.heightMm; y += 10) {
      context.beginPath();
      context.moveTo(hoopX, ty(y));
      context.lineTo(hoopX + hoopW, ty(y));
      context.stroke();
    }

    const stitches = project.stitches;
    const executed = Math.max(0, Math.min(stitches.length, Math.round(Math.max(0, Math.min(1, progress)) * stitches.length)));
    const drawCount = Math.max(0, Math.min(segments.length, executed - 1));
    const pointStride = Math.max(1, Math.ceil(stitches.length / 2500));

    let cacheCanvas = cacheCanvasRef.current;
    if (!cacheCanvas) {
      cacheCanvas = document.createElement('canvas');
      cacheCanvasRef.current = cacheCanvas;
    }
    let meta = cacheMetaRef.current;
    const layout = { scale, offsetX, offsetY };
    const sameLayout =
      meta &&
      meta.width === size.width &&
      meta.height === size.height &&
      meta.dpr === dpr &&
      meta.scale === scale &&
      meta.offsetX === offsetX &&
      meta.offsetY === offsetY &&
      meta.showJumps === showJumps &&
      meta.showUnderlay === showUnderlay &&
      meta.showNeedlePoints === showNeedlePoints &&
      meta.pointStride === pointStride &&
      meta.segments === segments;
    const cacheOptions = { showJumps, showUnderlay, showNeedlePoints, pointStride };

    if (!sameLayout) {
      cacheCanvas.width = pixelWidth;
      cacheCanvas.height = pixelHeight;
      const cacheContext = cacheCanvas.getContext('2d');
      if (cacheContext) {
        cacheContext.setTransform(dpr, 0, 0, dpr, 0, 0);
        cacheContext.save();
        cacheContext.beginPath();
        cacheContext.rect(hoopX, hoopY, hoopW, hoopH);
        cacheContext.clip();
        drawSegmentRange(cacheContext, segments, 0, drawCount, layout, cacheOptions);
        cacheContext.restore();
      }
      meta = {
        width: size.width,
        height: size.height,
        dpr,
        scale,
        offsetX,
        offsetY,
        showJumps,
        showUnderlay,
        showNeedlePoints,
        segments,
        pointStride,
        drawn: drawCount,
      };
      cacheMetaRef.current = meta;
    } else if (meta && drawCount > meta.drawn) {
      const cacheContext = cacheCanvas.getContext('2d');
      if (cacheContext) {
        cacheContext.setTransform(dpr, 0, 0, dpr, 0, 0);
        cacheContext.save();
        cacheContext.beginPath();
        cacheContext.rect(hoopX, hoopY, hoopW, hoopH);
        cacheContext.clip();
        drawSegmentRange(cacheContext, segments, meta.drawn, drawCount, layout, cacheOptions);
        cacheContext.restore();
      }
      meta.drawn = drawCount;
    } else if (meta && drawCount < meta.drawn) {
      // Seeking backwards: rebuild once up to the new completed prefix.
      cacheCanvas.width = pixelWidth;
      cacheCanvas.height = pixelHeight;
      const cacheContext = cacheCanvas.getContext('2d');
      if (cacheContext) {
        cacheContext.setTransform(dpr, 0, 0, dpr, 0, 0);
        cacheContext.save();
        cacheContext.beginPath();
        cacheContext.rect(hoopX, hoopY, hoopW, hoopH);
        cacheContext.clip();
        drawSegmentRange(cacheContext, segments, 0, drawCount, layout, cacheOptions);
        cacheContext.restore();
      }
      meta.drawn = drawCount;
    }

    // Blit completed stitches, then draw overlays and the current stitch.
    if (drawCount > 0) {
      context.drawImage(cacheCanvas, 0, 0, size.width, size.height);
    }

    if (showOutlines) {
      context.save();
      context.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      context.lineWidth = 1;
      context.setLineDash([4, 3]);
      for (const item of outlinePaths) context.stroke(item.path);
      context.restore();
    }

    if (showDirections) {
      context.save();
      context.strokeStyle = 'rgba(255, 209, 102, 0.6)';
      context.fillStyle = 'rgba(255, 209, 102, 0.7)';
      context.lineWidth = 1;
      for (const line of directionLines) {
        const x1 = tx(line.x1);
        const y1 = ty(line.y1);
        const x2 = tx(line.x2);
        const y2 = ty(line.y2);
        context.beginPath();
        context.moveTo(x1, y1);
        context.lineTo(x2, y2);
        context.stroke();
        const angle = Math.atan2(y2 - y1, x2 - x1);
        context.beginPath();
        context.moveTo(x2, y2);
        context.lineTo(x2 - Math.cos(angle - 0.45) * 7, y2 - Math.sin(angle - 0.45) * 7);
        context.lineTo(x2 - Math.cos(angle + 0.45) * 7, y2 - Math.sin(angle + 0.45) * 7);
        context.closePath();
        context.fill();
      }
      context.restore();
    }

    const normalWidth = Math.max(1.1, 0.42 * scale);
    const current = executed > 0 ? stitches[executed - 1] : null;
    const previous = executed > 1 ? stitches[executed - 2] : null;
    if (current && previous && (current.kind === 'normal' || current.kind === 'jump')) {
      context.strokeStyle = current.kind === 'jump' ? 'rgba(124,196,255,0.9)' : 'rgba(255,255,255,0.92)';
      context.lineWidth = current.kind === 'jump' ? Math.max(1.4, normalWidth * 0.9) : Math.max(1.6, normalWidth * 1.35);
      context.setLineDash(current.kind === 'jump' ? [4, 3] : []);
      context.beginPath();
      context.moveTo(tx(previous.x), ty(previous.y));
      context.lineTo(tx(current.x), ty(current.y));
      context.stroke();
      context.setLineDash([]);
    }

    if (showNeedle && current) {
      const x = tx(current.x);
      const y = ty(current.y);
      context.strokeStyle = 'rgba(255, 209, 102, 0.95)';
      context.fillStyle = '#ffd166';
      context.lineWidth = 1.4;
      context.beginPath();
      context.arc(x, y, 9, 0, Math.PI * 2);
      context.stroke();
      context.beginPath();
      context.arc(x, y, 2.4, 0, Math.PI * 2);
      context.fill();
      context.beginPath();
      context.moveTo(x - 13, y);
      context.lineTo(x - 6, y);
      context.moveTo(x + 6, y);
      context.lineTo(x + 13, y);
      context.moveTo(x, y - 13);
      context.lineTo(x, y - 6);
      context.moveTo(x, y + 6);
      context.lineTo(x, y + 13);
      context.stroke();
    }

    context.restore();

    // Hoop border.
    context.strokeStyle = 'rgba(255,255,255,0.22)';
    context.lineWidth = 1.5;
    context.strokeRect(hoopX, hoopY, hoopW, hoopH);

    // Corner labels.
    context.fillStyle = 'rgba(230,237,245,0.55)';
    context.font = '11px "Segoe UI", system-ui, sans-serif';
    context.fillText(`${canvas.widthMm} × ${canvas.heightMm} mm`, hoopX + 4, hoopY - 8);
    if (stitches.length > 0) {
      context.fillText(`${executed} / ${stitches.length} stitches`, hoopX + hoopW - 110, hoopY + hoopH + 16);
    }
  }, [
    canvas.heightMm,
    canvas.widthMm,
    center,
    directionLines,
    outlinePaths,
    progress,
    project.stitches,
    segments,
    showDirections,
    showJumps,
    showNeedle,
    showNeedlePoints,
    showOutlines,
    showUnderlay,
    size,
    zoom,
  ]);

  return (
    <div ref={wrapperRef} className={className ?? 'stitch-canvas-wrap'}>
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} />
    </div>
  );
}
