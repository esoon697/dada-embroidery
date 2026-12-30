import { memo, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { computeStitchMetrics, findHoop } from '@aemb/core';
import { StitchPlanService } from '../application/StitchPlanService';
import { compareReference } from '../application/DesignReference';
import { printArtwork } from '../application/PrintArtwork';
import { latestSample, sewOutSummary, sewOutTarget } from '../application/SewOutService';
import { deltaE76, measuredHex } from '../application/ThreadChart';
import { threadName, type ThreadSheet } from '../application/ThreadSheet';
import { DST_STATUS } from '../application/WorkbenchWorkflow';
import { formatNumber } from '../lib/format';
import { pendingImports } from '../state/pendingImports';
import { useWorkspace } from '../state/workspace';
import { Button } from './Controls';
import { FABRIC_LABELS } from '../lib/fabricLabels';
import { Icon } from './Icons';
import { useLeaving } from './Motion';
import { SampleSurface } from './StitchSurface';
import './ProductionOrder.css';

type Props = {
  sheet: ThreadSheet;
  onBack: () => void;
  notes: string;
  onNotes: (n: string) => void;
};

type Row = ThreadSheet['steps'][number] | ThreadSheet['supplies'][number];

function ColorLabel({ color }: { color: { name: string; hex: string } }) {
  return <span className="order-color">
    <i aria-hidden="true" style={{ backgroundColor: color.hex }} />
    <span>{color.name} <span className="order-hex">{color.hex}</span></span>
  </span>;
}

function DesignColor({ row }: { row: Row }) {
  return row.thread ? <ColorLabel color={{ name: threadName(row.thread), hex: row.thread.hex }} />
    : <>{row.count ? '线色待确认' : '—'}</>;
}

function Spool({ row, fallback = false }: { row: Row; fallback?: boolean }) {
  const { assignment } = row;
  if (!assignment) return fallback ? <DesignColor row={row}/> : <>—</>;
  return <>
    <strong>{assignment.brand} · {assignment.code}</strong>
    <ColorLabel color={{ name: assignment.name, hex: measuredHex(assignment) }}/>
    {assignment.measured && <small>实测批号 {assignment.measured.lot}
      {!fallback && ' · ΔE76 ' + deltaE76(assignment.designHex, assignment).toFixed(2)}</small>}
  </>;
}

function Stock({ row }: { row: Row }) {
  return <td className={row.stockNote ? 'order-attention' : undefined}>
    {row.stockNote ?? (row.assignment ? '有货' : '—')}
  </td>;
}

// Keep all rows in the printable tree. Typing in the notes should not rebuild long runs.
const OrderTables = memo(function OrderTables({ sheet }: Pick<Props, 'sheet'>) {
  return <>
    <table className="order-steps">
      <caption>上机换线顺序 <span>{formatNumber(sheet.steps.length)} 步</span></caption>
      <thead><tr>
        <th scope="col">步骤</th><th scope="col">操作</th><th scope="col">设计色</th>
        <th scope="col">实物线 · 品牌与线号</th><th scope="col" className="order-count">普通针</th><th scope="col">备线提示</th>
      </tr></thead>
      <tbody>{sheet.steps.map((row, i) => <tr key={i}>
        <th scope="row">{i + 1}</th>
        <td className={row.action === '核对线色' || row.action === '停机' ? 'order-attention' : undefined}>{row.action}</td>
        <td><DesignColor row={row}/></td>
        <td><Spool row={row}/></td>
        <td className="order-count">{formatNumber(row.count)}</td>
        <Stock row={row}/>
      </tr>)}</tbody>
    </table>
    <table className="order-supplies">
      <caption>备线汇总 <span>{formatNumber(sheet.supplies.length)} 项 · 未配线时显示设计色</span></caption>
      <thead><tr>
        <th scope="col">品牌与线号 / 设计色</th><th scope="col">使用步骤</th>
        <th scope="col" className="order-count">普通针合计</th><th scope="col">备线提示</th>
      </tr></thead>
      <tbody>{sheet.supplies.map(row => <tr key={row.steps[0]}>
        <td><Spool row={row} fallback/></td>
        <td>{row.steps.join('、')}</td>
        <td className="order-count">{formatNumber(row.count)}</td>
        <Stock row={row}/>
      </tr>)}</tbody>
    </table>
  </>;
});

function ReferenceCheck({ reference }: { reference: string }) {
  const [value, setValue] = useState('');
  const result = compareReference(value, reference);
  return <details className="order-check">
    <summary data-testid="check-reference">核对客户签样单上的绣版号</summary>
    <div>
      <input className="input" aria-label="签样单上的绣版号" autoComplete="off" spellCheck={false}
        data-testid="reference-input" placeholder="输入或粘贴绣版号" value={value}
        onChange={event => setValue(event.target.value)} />
      <span role="status" data-testid="reference-result" className={'check-' + result}>
        {result === 'empty' ? '仅比对针迹和设计色。位置、件数和实物线请另行核对。'
          : result === 'invalid' ? '请填写完整的 12 位绣版号，可省略短横线。'
          : result === 'match' ? '绣版号一致。请另核对刺绣位置、件数和实物线。'
          : '绣版号不一致，请暂停生产，核对签样稿和当前绣版。'}
      </span>
    </div>
  </details>;
}

export function ProductionOrder({ sheet, onBack, notes, onNotes }: Props) {
  const state = useWorkspace();
  const { project, exportReadiness: gate, currentQuality } = state;
  const leaving = useLeaving();
  const editor = useRef<HTMLTextAreaElement>(null);
  const savePdf = state.actions.saveOrderPdf;
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ status: 'saved' | 'cancelled' | 'failed'; message: string }>();
  const final = useMemo(() => ({
    ...project,
    stitches: StitchPlanService.effectiveStitches(project),
    colorBlocks: StitchPlanService.effectiveColorBlocks(project),
  }), [project]);
  const metrics = useMemo(() => computeStitchMetrics(final.stitches, final.colorBlocks), [final]);
  const sample = useMemo(() => latestSample(project, sewOutTarget(project, sheet, metrics)), [project, sheet, metrics]);
  const thumbnail = useMemo(() => printArtwork(project)?.framed ?? final, [project, final]);
  const pending = pendingImports(state).length;
  const hoop = findHoop(project.runtime?.selectedHoopId);
  const { widthMm, heightMm } = project.design.canvas;
  const { fabric } = project.embroidery;
  const name = project.design.metadata.name || project.manifest.name;
  async function saveOrder() {
    if (!savePdf || saving) return;
    setSaving(true);
    setFeedback(undefined);
    try {
      const { saved, filePath } = await savePdf();
      setFeedback(saved
        ? { status: 'saved', message: filePath ? `工单已保存到 ${filePath}` : '工单已保存为 PDF' }
        : { status: 'cancelled', message: '已取消保存 PDF' });
    } catch (error) {
      setFeedback({ status: 'failed', message: `PDF 保存失败，请重试。${error instanceof Error ? error.message : ''}` });
    } finally {
      setSaving(false);
    }
  }
  const raw = gate.currentPlan?.source?.kind === 'machine-document' ? gate.currentPlan.source : null;
  const checkLines = [
    ...(raw && project.design.objects.length ? ['本工单只包含原始机器针迹，未包含画布上的图形对象。'] : []),
    ...(pending ? [`有 ${pending} 个预览未采用，工单只包含当前画布的针迹。`] : []),
    ...(sheet.review ? ['有线色缺失或缺少对应换色指令，请先核对换线顺序。'] : []),
  ];

  // AppShell manages focus for the last non-inert dialog. Yield to a pending close prompt.
  return createPortal(
    <div className="modal-backdrop order-backdrop" {...((state.closePromptOpen || leaving) && { inert: '', 'aria-hidden': true })}
      onMouseDown={event => { if (!saving && event.target === event.currentTarget) onBack(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="order-title" className="modal production-order"
        data-testid="production-order" tabIndex={-1}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') { event.preventDefault(); if (!saving) onBack(); }
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'p') {
            event.preventDefault();
            if (!saving && !event.repeat) window.print();
          }
        }}>
        <header className="modal-head order-tools">
          <Button variant="ghost" data-testid="back-to-export" data-autofocus disabled={saving} onClick={onBack}>
            <Icon name="chevronLeft"/>返回导出
          </Button>
          <Button disabled={saving} onClick={() => editor.current?.focus()}>填写生产备注</Button>
          {savePdf && <Button data-testid="save-order" disabled={saving} onClick={saveOrder}>
            {saving ? '正在保存…' : '保存 PDF'}
          </Button>}
          <Button variant="gold" data-testid="print-order" disabled={saving} onClick={() => window.print()}>
            {savePdf ? '打印工单' : '打印工单 / 另存 PDF'}
          </Button>
          {feedback && <div role="status" className={`order-feedback order-feedback-${feedback.status}`}
            data-testid={feedback.status === 'saved' ? 'order-saved' : undefined}>{feedback.message}</div>}
        </header>
        <div className="order-scroll">
          <article className="order-page">
            <header className="order-title">
              <h2 id="order-title">生产工单</h2>
              <span data-testid="order-reference">绣版号 <b className="design-reference">{sheet.reference}</b></span>
            </header>
            <ReferenceCheck reference={sheet.reference} />
            <section className="order-overview">
              <div className="order-thumbnail" role="img" aria-label="最终针迹缩略图">
                <SampleSurface project={thumbnail} linen={false}/>
              </div>
              <div>
                <h3>{name}</h3>
                <dl>
                  <div><dt>实际绣幅</dt><dd>{sheet.footprint}</dd></div>
                  <div><dt>画布</dt><dd>{widthMm} × {heightMm} mm</dd></div>
                  <div><dt>绣框</dt><dd>{hoop?.name ?? '未指定，按画布检查'}</dd></div>
                  <div><dt>机型</dt><dd>{project.runtime?.machineName || '未指定'}</dd></div>
                  <div><dt>面料</dt><dd>{FABRIC_LABELS[fabric.id]?.name ?? fabric.name}</dd></div>
                  <div><dt>来源</dt><dd>{raw ? `${raw.format.toUpperCase()} 机器针迹` : '画布制版'}</dd></div>
                </dl>
              </div>
            </section>
            <dl className="order-totals">
              <div><dt>普通针</dt><dd>{formatNumber(sheet.normal)}</dd></div>
              <div><dt>换色</dt><dd>{formatNumber(metrics.colorChanges)} 次</dd></div>
              <div><dt>停机</dt><dd>{formatNumber(metrics.stopCount)} 次</dd></div>
              <div><dt>估计线长</dt><dd>{metrics.estimatedThreadMm ? `${(metrics.estimatedThreadMm / 1000).toFixed(2)} m` : '—'}</dd></div>
            </dl>
            <section className="order-quality">
              <h3>质检 <strong className={gate.ready ? 'order-ok' : 'order-blocked'}>{DST_STATUS[gate.reason]}</strong>
                {currentQuality && <span>{currentQuality.score} 分</span>}
                <span>{gate.blockers.length} 项阻断 · {gate.warnings.length} 类警告</span>
              </h3>
              {gate.blockers.map((issue, i) => <p key={i}><strong className="order-blocked">阻断</strong>
                {issue.stitchIndex === undefined ? '' : `第 ${issue.stitchIndex + 1} 针 · `}{issue.detail.replace(/^stitch \d+ · /, '')}
              </p>)}
              {gate.warnings.map((issue, i) => <p key={i}><strong className="order-attention">警告</strong>{issue.detail}</p>)}
              <p>剪线 {formatNumber(metrics.trimCount)} 次 · 软件估时 {Math.ceil(metrics.estimatedSeconds / 60)} 分钟</p>
              <p><strong>实物试绣</strong> {sewOutSummary(sample)}</p>
              {checkLines.map(text => <p key={text}><strong className="order-attention">核对</strong>{text}</p>)}
            </section>
            <OrderTables sheet={sheet}/>
            <section className="order-notes">
              <h3>生产备注 <span>仅本次导出窗口内保留，不随项目保存</span></h3>
              <textarea ref={editor} className="input" rows={3} value={notes} readOnly={saving}
                onChange={event => { setFeedback(undefined); onNotes(event.target.value); }}
                aria-label="生产备注" placeholder="可填写衬料、针号、试绣要求等"/>
              <div className="order-print-notes">{notes}</div>
            </section>
            <footer>DST 不保存实际线色。请按实物线卡核对，停机后确认下一段用线，上机前用目标面料和线材试绣。</footer>
          </article>
        </div>
      </div>
    </div>,
    document.body,
  );
}
