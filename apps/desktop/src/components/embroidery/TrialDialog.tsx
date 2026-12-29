import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { mmToDst, type ProjectSnapshot, type Stitch } from '@aemb/core';
import { prepareTrial, type TrialPreview } from '../../application/TrialService';
import { buildThreadSheet } from '../../application/ThreadSheet';
import type { TrialRect } from '../../application/TrialCrop';
import type { StitchDensity } from '../../lib/stitchDensity';
import { formatNumber } from '../../lib/format';
import { useWorkspace } from '../../state/workspace';
import { Button } from '../Controls';
import { SampleSurface } from '../StitchSurface';
import { readInventory } from '../ThreadMatching';
import { ThreadSheetPanel } from '../ThreadSheetPanel';
import { TrialSelection } from './TrialSelection';
import './trial-dialog.css';

type Result = { source: ProjectSnapshot; rect: TrialRect; preview?: TrialPreview; error?: string };
type Feedback = { preview: TrialPreview; saved: boolean; message: string };

function TrialBreaks({ project }: { project: ProjectSnapshot }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const { widthMm, heightMm } = project.design.canvas;
    const scale = Math.min((canvas.width - 32) / mmToDst(widthMm), (canvas.height - 32) / mmToDst(heightMm));
    const left = (canvas.width - mmToDst(widthMm) * scale) / 2;
    const top = (canvas.height - mmToDst(heightMm) * scale) / 2;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#fffefa';
    ctx.fillRect(left, top, mmToDst(widthMm) * scale, mmToDst(heightMm) * scale);
    const isolated = new Path2D(), starts = new Path2D(), lines = new Path2D();
    project.stitches.forEach((s, i, rows) => {
      if (s.kind !== 'normal') return;
      const x = left + mmToDst(s.x) * scale, y = top + mmToDst(s.y) * scale;
      if (rows[i - 1]?.kind === 'normal') { lines.lineTo(x, y); return; }
      lines.moveTo(x, y);
      if (rows[i + 1]?.kind === 'normal') starts.rect(x - 4, y - 4, 8, 8);
      else {
        isolated.moveTo(x + 6, y);
        isolated.arc(x, y, 6, 0, Math.PI * 2);
      }
    });
    ctx.strokeStyle = '#849391';
    ctx.lineWidth = 1.5;
    ctx.stroke(lines);
    ctx.fillStyle = '#006768';
    ctx.fill(starts);
    ctx.fillStyle = '#c23c1e';
    ctx.fill(isolated);
  }, [project]);
  return <canvas ref={ref} width={960} height={480} role="img" aria-label="含打底的样片缝线路径与断点"
    data-testid="trial-break-map" />;
}

function TrialDetails({ preview, breaks, toggle }: { preview: TrialPreview; breaks: boolean; toggle: () => void }) {
  const { project, statistics: stats, cuts, warnings, blockers } = preview;
  const [inventory] = useState(readInventory);
  const sheet = useMemo(() => buildThreadSheet(project, inventory.error ? null : inventory.stock), [project, inventory]);
  const pending = sheet.supplies.filter(item => !item.assignment).length;
  const hasSurface = useMemo(() => project.stitches.some((s, i, rows) => {
    const prev = rows[i - 1];
    return s.kind === 'normal' && s.role !== 'underlay' && prev?.kind === 'normal' &&
      Math.hypot(s.x - prev.x, s.y - prev.y) > 0.02;
  }), [project]);
  const showBreaks = breaks || !hasSurface;
  return <>
    <div className="trial-heading">
      <strong>样片预览</strong>
      {hasSurface && <Button size="sm" onClick={toggle} aria-pressed={breaks} data-testid="trial-breaks">
        {breaks ? '查看绣效' : '查看断点'}
      </Button>}
      <span data-testid="trial-count" data-count={stats.normal}>{formatNumber(stats.normal)} 针</span>
    </div>
    <div className="trial-surface">{showBreaks ? <TrialBreaks project={project} /> :
      <SampleSurface project={project} linen={false} />}</div>
    {showBreaks && <div className="trial-legend"><b>■ 段首</b> <b>● 单针段</b> 灰线含打底，按 DST 精度显示</div>}
    <div className="trial-summary">
      <b>实际绣幅 {sheet.footprint}</b> · 按{sheet.target}校验<br />
      换色 {stats.colorChanges} · 停机 {stats.stops} · 剪线 {stats.trim} · 跨框重入 {cuts} · 待配线 {pending} 色
    </div>
    {blockers.map((text, i) => <p role="alert" key={i} className="inline-error">{text}</p>)}
    {warnings.length > 0 && <details className="trial-notes">
      <summary>上机前核对 {warnings.length} 项 · {warnings[0]}</summary>
      {warnings.slice(1).map((text, i) => <p key={i}>{text}</p>)}
      <p>请核对剪线、停机和各段起止位置，确认机器支持对应指令。</p>
    </details>}
    <ThreadSheetPanel key={project.manifest.id} sheet={sheet} name={project.manifest.name}
      status={blockers.length ? '样片质检未通过' : '样片针迹已检查 · 未自动加锁针'} />
  </>;
}

export function TrialDialog({ grid, index, point, located, onClose }: {
  grid: StitchDensity; point: Stitch; index: number; located: boolean; onClose: () => void;
}) {
  const { project, actions, closePromptOpen } = useWorkspace();
  const [initial] = useState(() => ({
    x: Number((point.x - 15).toFixed(2)), y: Number((point.y - 15).toFixed(2)), width: 30, height: 30,
  }));
  const [rect, setRect] = useState(initial);
  const [result, setResult] = useState<Result>();
  const [saving, setSaving] = useState(false);
  const [breaks, setBreaks] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>();
  // Invalidate immediately on edits. Debounce only the expensive crop and checks.
  const current = result?.rect === rect && result.source === project ? result : null;
  const preview = current?.preview;
  const outcome = preview && feedback?.preview === preview ? feedback : null;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        setResult({ source: project, rect, preview: prepareTrial(project, rect) });
      } catch (error) {
        setResult({ source: project, rect, error: error instanceof Error ? error.message : '样片生成失败，请重新框选。' });
      }
    }, 140);
    return () => window.clearTimeout(timer);
  }, [project, rect]);

  const save = async () => {
    if (!preview || preview.blockers.length || saving) return;
    setSaving(true);
    setFeedback(undefined);
    try {
      const file = await actions.exportTrial(preview);
      const saved = file.saved && file.verified;
      const message = !file.saved ? '已取消，选区已保留。' : saved
        ? '样片 DST 回读通过 · ' + formatNumber(file.stitchCount) + ' 针 · 待上机试绣'
        : '样片回读未通过，请检查文件。';
      setFeedback({ preview, saved, message });
    } catch (error) {
      setFeedback({ preview, saved: false, message: error instanceof Error ? error.message : '样片导出失败，请重试。' });
    } finally {
      setSaving(false);
    }
  };

  return createPortal(<div className="modal-backdrop trial-backdrop"
    {...(closePromptOpen && { inert: '', 'aria-hidden': true })}
    onMouseDown={event => { if (!saving && event.target === event.currentTarget) onClose(); }}>
    <div role="dialog" aria-modal="true" tabIndex={-1} aria-labelledby="trial-title" data-testid="trial-dialog"
      className="modal trial-dialog" onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          if (!saving) onClose();
        }
      }}>
      <header className="modal-head">
        <div>
          <h3 id="trial-title">局部试绣</h3>
          <p>初始中心为{located ? '已定位针位' : '最密格首针'} #{formatNumber(index + 1)}。保留框内最终落针和手修顺序，不改原项目。</p>
        </div>
        <Button data-testid="trial-close" variant="ghost" disabled={saving} onClick={onClose}>返回质检</Button>
      </header>
      <div className="modal-body trial-body" {...(saving && { inert: '' })}>
        <TrialSelection grid={grid} initial={initial} rect={rect} onChange={setRect} />
        <section className="trial-details" data-testid="trial-preview" aria-busy={!current}>
          {preview ? <TrialDetails preview={preview} breaks={breaks} toggle={() => setBreaks(value => !value)} /> :
            <div className="trial-empty" role="status">{current?.error ?? '正在生成样片并检查针迹…'}</div>}
        </section>
      </div>
      <footer className="modal-foot">
        <div className="muted small" role="status" data-testid={outcome?.saved ? 'trial-saved' : 'trial-status'}>
          {saving ? '正在导出并回读样片…' : outcome?.message ?? (!current ? '正在检查选区…' :
            !preview || preview.blockers.length ? '请调整选区后再导出' : '样片针迹检查通过')}
          <div>以选区左上角为原点，越界重入会剪线、跳针，不自动加锁针。</div>
        </div>
        <Button variant="gold" disabled={saving || !preview || !!preview.blockers.length} onClick={save}
          data-testid="trial-export">{saving ? '正在导出…' : '另存样片 DST'}</Button>
      </footer>
    </div>
  </div>, document.body);
}
