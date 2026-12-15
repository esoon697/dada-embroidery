import { useEffect, useMemo, useRef, useState } from 'react';
import type { ColorBlock, ProjectSnapshot, Stitch, ThreadColor } from '@aemb/core';
import { threadHex } from '../lib/format';

type Segment = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  kind: Stitch['kind'];
  color: string;
  index: number;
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
      index,
    });
  }
  return segments;
}

export function StitchCanvas({
  project,
  progress,
  showJumps = true,
  showNeedle = true,
  className,
}: {
  project: ProjectSnapshot;
  progress: number;
  showJumps?: boolean;
  showNeedle?: boolean;
  className?: string;
}): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 640, height: 640 });

  const canvas = project.design.canvas;
  const segments = useMemo(
    () => buildSegments(project.stitches, project.colorBlocks, project.embroidery.threadPalette),
    [project.stitches, project.colorBlocks, project.embroidery.threadPalette],
  );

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
    element.width = Math.max(1, Math.floor(size.width * dpr));
    element.height = Math.max(1, Math.floor(size.height * dpr));
    const context = element.getContext('2d');
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, size.width, size.height);

    const padding = 26;
    const scale = Math.min(
      (size.width - padding * 2) / Math.max(1, canvas.widthMm),
      (size.height - padding * 2) / Math.max(1, canvas.heightMm),
    );
    const offsetX = (size.width - canvas.widthMm * scale) / 2;
    const offsetY = (size.height - canvas.heightMm * scale) / 2;
    const tx = (x: number): number => offsetX + x * scale;
    const ty = (y: number): number => offsetY + y * scale;

    // Hoop / fabric background.
    context.fillStyle = '#12161d';
    context.fillRect(0, 0, size.width, size.height);
    context.save();
    context.beginPath();
    context.rect(offsetX, offsetY, canvas.widthMm * scale, canvas.heightMm * scale);
    context.fillStyle = '#171c24';
    context.fill();
    context.clip();

    // Millimetre grid.
    context.strokeStyle = 'rgba(255,255,255,0.045)';
    context.lineWidth = 1;
    for (let x = 0; x <= canvas.widthMm; x += 10) {
      context.beginPath();
      context.moveTo(tx(x), offsetY);
      context.lineTo(tx(x), offsetY + canvas.heightMm * scale);
      context.stroke();
    }
    for (let y = 0; y <= canvas.heightMm; y += 10) {
      context.beginPath();
      context.moveTo(offsetX, ty(y));
      context.lineTo(offsetX + canvas.widthMm * scale, ty(y));
      context.stroke();
    }

    const stitches = project.stitches;
    const limit = Math.max(0, Math.min(stitches.length, Math.floor(progress * stitches.length)));
    const normalWidth = Math.max(1.1, 0.42 * scale);
    context.lineCap = 'round';
    context.lineJoin = 'round';

    for (const segment of segments) {
      if (segment.index > limit) break;
      if (segment.kind === 'jump') {
        if (!showJumps) continue;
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
        context.strokeStyle = segment.color;
        context.lineWidth = normalWidth;
        context.beginPath();
        context.moveTo(tx(segment.x1), ty(segment.y1));
        context.lineTo(tx(segment.x2), ty(segment.y2));
        context.stroke();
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
      }
    }

    if (showNeedle && stitches.length > 0 && limit > 0) {
      const position = stitches[Math.min(limit, stitches.length) - 1];
      if (position) {
        const x = tx(position.x);
        const y = ty(position.y);
        context.strokeStyle = 'rgba(255, 209, 102, 0.9)';
        context.lineWidth = 1.2;
        context.beginPath();
        context.arc(x, y, 9, 0, Math.PI * 2);
        context.stroke();
        context.beginPath();
        context.arc(x, y, 2.4, 0, Math.PI * 2);
        context.fillStyle = '#ffd166';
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
    }

    context.restore();

    // Hoop border.
    context.strokeStyle = 'rgba(255,255,255,0.22)';
    context.lineWidth = 1.5;
    context.strokeRect(offsetX, offsetY, canvas.widthMm * scale, canvas.heightMm * scale);

    // Corner labels.
    context.fillStyle = 'rgba(230,237,245,0.55)';
    context.font = '11px "Segoe UI", system-ui, sans-serif';
    context.fillText(`${canvas.widthMm} × ${canvas.heightMm} mm`, offsetX + 4, offsetY - 8);
    if (stitches.length > 0) {
      context.fillText(
        `${Math.min(limit, stitches.length)} / ${stitches.length} stitches`,
        offsetX + canvas.widthMm * scale - 110,
        offsetY + canvas.heightMm * scale + 16,
      );
    }
  }, [canvas.heightMm, canvas.widthMm, progress, project.stitches, segments, showJumps, showNeedle, size]);

  return (
    <div ref={wrapperRef} className={className ?? 'stitch-canvas-wrap'}>
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} />
    </div>
  );
}
