import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { Stitch } from '@aemb/core';
import { buildStitchDensity, densityColors as colors, densityLayout, type StitchDensity } from '../../lib/stitchDensity';
import { TrialDialog } from './TrialDialog';
import { Button } from '../Controls';
import { formatNumber } from '../../lib/format';
import { Icon } from '../Icons';
import './stitch-density.css';

type Props = {
  stitches: readonly Stitch[];
  focused: number | null;
  onLocate: (index: number) => void;
};

function DensityMap({ grid, stitches, focused, onLocate }: Props & { grid: StitchDensity }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const layout = useMemo(() => densityLayout(grid), [grid]);
  const { counts, peak, first, cellMm } = grid;
  const max = counts[peak]!;
  const [hover, setHover] = useState<number | null>(null);
  const [trial, setTrial] = useState<{ index: number; located: boolean } | null>(null);
  const selected = focused === null ? undefined : stitches[focused];
  const active = hover !== null && counts[hover] ? hover :
    selected?.kind === 'normal' && counts[grid.cellOf(selected)] ? grid.cellOf(selected) : peak;
  const index = first[active]!;

  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, layout.width, layout.height);
    const side = layout.size >= 8 ? layout.size - 1 : layout.size;
    counts.forEach((count, cell) => {
      if (!count) return;
      ctx.fillStyle = colors[Math.ceil(count / max * colors.length) - 1]!;
      ctx.fillRect(layout.x(cell), layout.y(cell), side, side);
    });
  }, [counts, max, layout]);

  const hit = (event: MouseEvent<HTMLButtonElement>) => {
    const rect = canvas.current!.getBoundingClientRect();
    return layout.hit((event.clientX - rect.left) * layout.width / rect.width,
      (event.clientY - rect.top) * layout.height / rect.height);
  };
  const label = `本格 ${formatNumber(counts[active]!)} 针 · 首针 #${formatNumber(index + 1)}`;
  return (
    <div className="density-body">
      <div className="density-row">
        <span>每格 {cellMm} × {cellMm} mm</span>
        <span>共 {formatNumber(grid.total)} 针</span>
      </div>
      <button type="button" className="density-plot" aria-label={`落针密度图，${label}。用左右方向键选格，按回车定位。`}
        onMouseMove={event => setHover(hit(event))} onMouseLeave={() => setHover(null)}
        onClick={event => {
          const cell = event.detail === 0 ? active : hit(event);
          if (cell !== null) onLocate(first[cell]!);
        }}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          const step = event.key === 'ArrowRight' ? 1 : -1;
          let cell = active;
          do { cell = (cell + step + counts.length) % counts.length; } while (!counts[cell]);
          setHover(cell);
        }}>
        <canvas ref={canvas} data-testid="density-map" width={layout.width} height={layout.height} />
        <i aria-hidden="true" style={{
          left: `${100 * (layout.x(active) + layout.size / 2) / layout.width}%`,
          top: `${100 * (layout.y(active) + layout.size / 2) / layout.height}%`,
        }} />
      </button>
      <div className="density-row" data-testid="density-legend">
        <span>相对密度</span>
        <span className="density-scale">疏
          {colors.map(color => <i key={color} style={{ background: color }} />)}
          密
        </span>
      </div>
      <div className="density-readout">{label}</div>
      <button type="button" className="density-peak" data-testid="density-peak" data-stitch-index={first[peak]}
        aria-current={focused === first[peak]} onClick={() => { setHover(null); onLocate(first[peak]!); }}>
        <Icon name="target" size={15} /> 定位最密格 · {formatNumber(max)} 针
      </button>
      <Button size="sm" variant="secondary" data-testid="trial-open" onClick={() => {
        const located = focused !== null && selected?.kind === 'normal';
        setTrial({ index: located ? focused : first[peak]!, located });
      }}>局部试绣</Button>
      {trial && <TrialDialog grid={grid} point={stitches[trial.index]!} index={trial.index}
        located={trial.located} onClose={() => setTrial(null)} />}
      <p>点击色块定位该格首针。统计含打底，深浅仅表示本图内的相对密度。</p>
    </div>
  );
}

export function StitchDensityPanel(props: Props) {
  const [open, setOpen] = useState(false);
  const available = !!props.stitches.length;
  const grid = useMemo(() => open ? buildStitchDensity(props.stitches) : null, [open, props.stitches]);
  return (
    <section className="density-panel">
      <button type="button" className="density-toggle" data-testid="density-toggle"
        aria-expanded={open && available} disabled={!available} onClick={() => setOpen(value => !value)}>
        <Icon name="grid" size={15} /> 落针密度热力图
        <Icon name={open && available ? 'chevronUp' : 'chevronDown'} size={14} />
      </button>
      {open && available && (grid ? <DensityMap {...props} grid={grid} /> : <p>当前针迹没有可统计的落针。</p>)}
    </section>
  );
}
