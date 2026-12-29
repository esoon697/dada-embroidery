import { useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { TrialRect } from '../../application/TrialCrop';
import { densityColors, type StitchDensity } from '../../lib/stitchDensity';
import { Button } from '../Controls';
import './trial-selection.css';

type Props = {
  grid: StitchDensity;
  rect: TrialRect;
  onChange: (rect: TrialRect) => void;
  initial: TrialRect;
};

const W = 640, H = 480;
const rounded = (mm: number) => Number(mm.toFixed(2));
const side = (mm: number) => Math.min(600, Math.max(0.1, Number(mm.toFixed(1))));
const fields = { x: '左上 X', y: '左上 Y', width: '宽度', height: '高度' };

// Keep the scale fixed during a gesture. A committed rectangle may extend beyond the design.
function viewport(grid: StitchDensity, rect: TrialRect) {
  const left = Math.min(grid.originX, rect.x);
  const top = Math.min(grid.originY, rect.y);
  const right = Math.max(grid.originX + grid.columns * grid.cellMm, rect.x + rect.width);
  const bottom = Math.max(grid.originY + grid.rows * grid.cellMm, rect.y + rect.height);
  const scale = Math.min((W - 32) / (right - left), (H - 32) / (bottom - top));
  const x = (left + right - W / scale) / 2;
  const y = (top + bottom - H / scale) / 2;
  return { scale, x, y };
}

type Point = { x: number; y: number };
type Drag = { id: number; start: Point; clientX: number; clientY: number };

export function TrialSelection({ grid, rect, onChange, initial }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<TrialRect | null>(null);
  const [error, setError] = useState('');
  const hint = useId();
  const view = useMemo(() => viewport(grid, rect), [grid, rect]);
  const box = preview ?? rect;

  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, W, H);
    const size = grid.cellMm * view.scale;
    const x = (grid.originX - view.x) * view.scale;
    const y = (grid.originY - view.y) * view.scale;
    const max = grid.counts[grid.peak];
    grid.counts.forEach((count, cell) => {
      if (!count) return;
      ctx.fillStyle = densityColors[Math.ceil(count / max * densityColors.length) - 1];
      const col = cell % grid.columns, row = Math.floor(cell / grid.columns);
      const left = Math.round(x + col * size), top = Math.round(y + row * size);
      const gap = size >= 8 ? 1 : 0;
      ctx.fillRect(left, top, Math.round(x + (col + 1) * size) - left - gap,
        Math.round(y + (row + 1) * size) - top - gap);
    });
  }, [grid, view]);

  const commit = (next: TrialRect) => {
    setError('');
    onChange(next);
  };
  const point = (event: PointerEvent<HTMLCanvasElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      x: view.x + (event.clientX - bounds.left) * W / bounds.width / view.scale,
      y: view.y + (event.clientY - bounds.top) * H / bounds.height / view.scale,
    };
  };
  const selection = (event: PointerEvent<HTMLCanvasElement>, { start, clientX, clientY }: Drag) => {
    const end = point(event);
    if (Math.hypot(event.clientX - clientX, event.clientY - clientY) < 4) {
      return { ...rect, x: rounded(start.x - rect.width / 2), y: rounded(start.y - rect.height / 2) };
    }
    const width = side(Math.abs(end.x - start.x)), height = side(Math.abs(end.y - start.y));
    return {
      x: rounded(end.x < start.x ? start.x - width : start.x),
      y: rounded(end.y < start.y ? start.y - height : start.y),
      width, height,
    };
  };
  const cancel = () => {
    drag.current = null;
    setPreview(null);
  };

  return (
    <section className="trial-selection" data-testid="trial-selection" aria-label="试绣选区">
      <div className="trial-selection-head">
        <strong>框选试绣范围</strong>
        <span>每格 {grid.cellMm} × {grid.cellMm} mm</span>
        <Button size="sm" data-testid="trial-reset" onClick={() => commit(initial)}>重置选区</Button>
      </div>
      <div className="trial-selection-map">
        <canvas ref={canvas} width={W} height={H} tabIndex={0} role="application"
          data-testid="trial-map" aria-label="落针密度图，选择试绣区域" aria-describedby={hint}
          onPointerDown={event => {
            if (event.button !== 0 || drag.current) return;
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { id: event.pointerId, start: point(event), clientX: event.clientX, clientY: event.clientY };
          }}
          onPointerMove={event => {
            if (drag.current?.id === event.pointerId) setPreview(selection(event, drag.current));
          }}
          onPointerUp={event => {
            if (drag.current?.id !== event.pointerId) return;
            const next = selection(event, drag.current);
            cancel();
            commit(next);
          }}
          onLostPointerCapture={event => { if (drag.current?.id === event.pointerId) cancel(); }}
          onKeyDown={event => {
            if (event.key === 'Escape' && drag.current) {
              event.stopPropagation();
              cancel();
              return;
            }
            const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft');
            const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp');
            if (!dx && !dy) return;
            event.preventDefault();
            event.stopPropagation();
            const step = event.shiftKey ? 0.1 : 1;
            if (!drag.current) commit({ ...rect, x: rounded(rect.x + dx * step), y: rounded(rect.y + dy * step) });
          }} />
        <i data-testid="trial-box" aria-hidden="true" style={{
          left: `${100 * (box.x - view.x) * view.scale / W}%`,
          top: `${100 * (box.y - view.y) * view.scale / H}%`,
          width: `${100 * box.width * view.scale / W}%`,
          height: `${100 * box.height * view.scale / H}%`,
        }} />
      </div>
      <output data-testid="trial-region" aria-live={preview ? 'off' : 'polite'}>
        左上 ({box.x}, {box.y}) mm · {box.width} × {box.height} mm{preview ? ' · 松开更新' : ''}
      </output>
      <div className="trial-selection-fields">
        {(Object.keys(fields) as (keyof TrialRect)[]).map(field => {
          const dimension = field === 'width' || field === 'height';
          return (
            <label key={field}>{fields[field]} (mm)
              <input key={rect[field]} type="number" className="input" defaultValue={rect[field]}
                min={dimension ? 0.1 : undefined} max={dimension ? 600 : undefined} step={dimension ? 0.1 : 'any'}
                data-testid={`trial-${field}`}
                onKeyDown={event => {
                  if (event.key !== 'Escape' && event.key !== 'Enter') return;
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.key === 'Escape') event.currentTarget.value = String(rect[field]);
                  event.currentTarget.blur();
                }}
                onBlur={event => {
                  const input = event.currentTarget;
                  const value = input.valueAsNumber;
                  if (!Number.isFinite(value) || !Number.isSafeInteger(Math.round(value * 100)) || !input.validity.valid) {
                    input.value = String(rect[field]);
                    // A click on Export can cause this blur. Invalidate the previous preview first.
                    onChange({ ...rect });
                    setError(dimension ? '宽高须为 0.1 至 600 mm，保留一位小数。已恢复原值。' : '请输入有效坐标。已恢复原值。');
                    return;
                  }
                  const next = rounded(value);
                  input.value = String(next);
                  if (next === rect[field]) return;
                  const updated = { ...rect, [field]: next };
                  if (field === 'width') updated.x = rounded(rect.x + (rect.width - next) / 2);
                  if (field === 'height') updated.y = rounded(rect.y + (rect.height - next) / 2);
                  commit(updated);
                }} />
            </label>
          );
        })}
      </div>
      {error && <span className="trial-selection-error" role="alert">{error}</span>}
      <span id={hint}>拖动重新框选，单击移动中心。聚焦热图后用方向键移动 1 mm，按住 Shift 微调 0.1 mm。</span>
    </section>
  );
}
