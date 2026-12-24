import { useState } from 'react';
import { classifyStitchLength, neighborSewingIndex, type IdentifiedStitch } from '@aemb/core';
import { useWorkspace } from '../../state/workspace';
import { Button } from '../Controls';

export function StitchLocator({ index, total, onInspect }: {
  index: number; total: number; onInspect(index: number): void;
}) {
  const [value, setValue] = useState(index < 0 ? '' : String(index + 1));
  const target = Number(value) - 1;
  const valid = Number.isInteger(target) && target >= 0 && target < total;
  return (
    <form className="stitch-locator" onSubmit={event => {
      event.preventDefault();
      if (valid) onInspect(target);
    }}>
      <button type="button" className="studio-tool-btn" aria-label="上一条针迹" disabled={index <= 0}
        onClick={() => onInspect(index - 1)}>‹</button>
      <input type="number" className="input" min={1} max={total} step={1} value={value}
        aria-label="针迹序号" placeholder={'1 – ' + total} onChange={event => setValue(event.target.value)} />
      <button type="button" className="studio-tool-btn" aria-label="下一条针迹" disabled={index >= total - 1}
        onClick={() => onInspect(index + 1)}>›</button>
      <button type="submit" className="btn btn-sm btn-secondary" disabled={!valid}>定位</button>
    </form>
  );
}

export function PrecisionEditor({ rows, index, move }: {
  rows: readonly IdentifiedStitch[]; index: number; move(x: number, y: number): void;
}) {
  const current = rows[index]!;
  const [x, setX] = useState(String(current.x));
  const [y, setY] = useState(String(current.y));
  const valid = x !== '' && y !== '' && Number.isFinite(+x) && Number.isFinite(+y);
  const changed = valid && (+x !== current.x || +y !== current.y);
  const { project } = useWorkspace();
  const objects = project.embroidery.objects;
  function length(direction: -1 | 1) {
    if (!valid || current.kind !== 'normal') return '—';
    const neighbor = rows[neighborSewingIndex(rows, index, direction)];
    if (!neighbor) return '—';
    const end = direction < 0 ? current : neighbor;
    const params = objects.find(o => o.designObjectId === end.sourceObjectId)?.parameters;
    const mm = Math.hypot(+x - neighbor.x, +y - neighbor.y);
    const status = classifyStitchLength(mm, params?.minStitchLengthMm ?? 0.4,
      params?.maxStitchLengthMm ?? objects.reduce((max, o) => Math.max(max, o.parameters.maxStitchLengthMm), 7));
    return <span className={'length-' + status}>{mm.toFixed(2)} mm{status === 'ok' ? '' : status === 'short' ? ' 过短' : ' 过长'}</span>;
  }
  return (
    <form className="stitch-precision" onSubmit={event => {
      event.preventDefault();
      if (changed) move(+x, +y);
    }}>
      <div>
        <label>X · mm<input className="input" type="number" required step={0.01} value={x}
          aria-label="针迹 X 坐标" onChange={event => setX(event.target.value)} /></label>
        <label>Y · mm<input className="input" type="number" required step={0.01} value={y}
          aria-label="针迹 Y 坐标" onChange={event => setY(event.target.value)} /></label>
      </div>
      <div className="studio-kv" aria-live="polite">
        <span>{changed ? '预计针长' : '针长'}</span><strong>入 {length(-1)} · 出 {length(1)}</strong>
      </div>
      <div className="button-row">
        <button className="btn btn-sm btn-gold" data-testid="apply-stitch-position" type="submit" disabled={!changed}>应用坐标</button>
        <Button size="sm" variant="ghost" onClick={() => { setX(String(current.x)); setY(String(current.y)); }}>还原输入</Button>
      </div>
    </form>
  );
}
