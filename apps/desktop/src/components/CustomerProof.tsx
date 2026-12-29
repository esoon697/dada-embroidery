import { memo, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ProjectSnapshot } from '@aemb/core';
import { printArtwork } from '../application/PrintArtwork';
import { pendingImports } from '../state/pendingImports';
import { useWorkspace } from '../state/workspace';
import { Button } from './Controls';
import { Icon } from './Icons';
import { useLeaving } from './Motion';
import { SampleSurface } from './StitchSurface';
import './ProductionOrder.css';
import './CustomerProof.css';

export type ProofDraft = { title: string; placement: string; quantity: string; notes: string };
type Props = {
  reference: string;
  draft: ProofDraft;
  onChange: (draft: ProofDraft) => void;
  onBack: () => void;
};
type Version = { draft: ProofDraft; project: ProjectSnapshot };
type Feedback = Version & { status: 'saved' | 'cancelled' | 'failed' };

// Keep the expensive SVG and large-design bitmap stable while typing.
const ProofArtwork = memo(function ProofArtwork({ project }: { project: ProjectSnapshot }) {
  return <div className="proof-artwork" data-testid="proof-preview">
    <SampleSurface project={project} linen={false} />
  </div>;
});

export function CustomerProof({ draft, reference, onChange, onBack }: Props) {
  const state = useWorkspace();
  const { project, planStatus, exportReadiness, actions } = state;
  const leaving = useLeaving();
  const inactive = state.closePromptOpen || leaving;
  const [request, setRequest] = useState<Version>();
  const saving = !!request;
  const [feedback, setFeedback] = useState<Feedback>();
  const current = feedback?.draft === draft && feedback.project === project ? feedback.status : undefined;
  const image = useMemo(() => planStatus.fresh ? printArtwork(project) : null, [project, planStatus.fresh]);
  const invalidQuantity = !!draft.quantity && !/^[1-9]\d*$/.test(draft.quantity);
  const error = !planStatus.fresh ? '针迹已变化，请更新后再生成签样单。'
    : !image ? '没有可显示的绣图，请检查针迹后再签样。'
    : invalidQuantity ? '数量请填正整数，或留空。' : '';
  // The host checks for the printable page before and after the system save dialog.
  const printable = !inactive && !error && (!request || (request.project === project && request.draft === draft));
  const change = (field: keyof ProofDraft, value: string) => {
    setFeedback(undefined);
    onChange({ ...draft, [field]: value });
  };
  async function save() {
    if (!actions.saveProofPdf || !printable || saving) return;
    setRequest({ draft, project });
    setFeedback(undefined);
    try {
      const { saved } = await actions.saveProofPdf();
      setFeedback({ draft, project, status: saved ? 'saved' : 'cancelled' });
    } catch {
      // File paths and raw host errors can contain private information.
      setFeedback({ draft, project, status: 'failed' });
    } finally {
      setRequest(undefined);
    }
  }
  const print = () => { if (printable && !saving) window.print(); };
  const raw = exportReadiness.currentPlan?.source?.kind === 'machine-document';
  return createPortal(
    <div className="modal-backdrop order-backdrop proof-backdrop" {...(inactive && { inert: '', 'aria-hidden': true })}
      onMouseDown={event => { if (!saving && event.target === event.currentTarget) onBack(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="proof-heading" className="modal customer-proof"
        data-testid="customer-proof" tabIndex={-1}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || inactive) return;
          if (event.key === 'Escape') { event.preventDefault(); if (!saving) onBack(); }
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'p') {
            event.preventDefault();
            if (!event.repeat) print();
          }
        }}>
        <header className="modal-head order-tools proof-tools">
          <Button variant="ghost" data-testid="proof-back" data-autofocus disabled={saving} onClick={onBack}>
            <Icon name="chevronLeft"/>返回导出
          </Button>
          {actions.saveProofPdf && <Button data-testid="save-proof" disabled={!printable || saving} onClick={save}>
            {saving ? '正在保存…' : '保存 PDF'}
          </Button>}
          <Button variant="gold" data-testid="print-proof" disabled={!printable || saving} onClick={print}>
            {actions.saveProofPdf ? '打印签样单' : '打印签样单 / 另存 PDF'}
          </Button>
        </header>
        <div className="proof-content">
          <aside className="proof-form" aria-label="签样单选填信息">
            <h3>对外信息 <span>选填</span></h3>
            <p>以下内容会印在签样单上，仅在本次导出窗口保留。</p>
            <label>标题<input className="input" data-testid="proof-title" value={draft.title}
              maxLength={60} readOnly={saving} placeholder="例如 春日花束" autoComplete="off"
              onChange={event => change('title', event.currentTarget.value)} /></label>
            <label>刺绣位置<input className="input" data-testid="proof-placement" value={draft.placement}
              maxLength={40} readOnly={saving} placeholder="例如 左胸" autoComplete="off"
              onChange={event => change('placement', event.currentTarget.value)} /></label>
            <label>数量（件）<input className="input" data-testid="proof-quantity" value={draft.quantity}
              maxLength={8} inputMode="numeric" readOnly={saving} aria-invalid={invalidQuantity} autoComplete="off"
              onChange={event => change('quantity', event.currentTarget.value)} /></label>
            <label>签样备注<textarea className="input" rows={3} data-testid="proof-notes" value={draft.notes}
              maxLength={240} readOnly={saving} placeholder="仅填写需要客户核对的内容"
              onChange={event => change('notes', event.currentTarget.value)} /></label>
            {error && <div role="alert" className="inline-error" data-testid="proof-error">{error}</div>}
            {current && <div role="status" className={`order-feedback order-feedback-${current}`}
              data-testid={`proof-${current}`}>{current === 'saved' ? '签样单 PDF 已保存。' :
                current === 'cancelled' ? '已取消保存，填写内容仍保留。' : '保存失败，请检查保存位置并重试。'}</div>}
            {pendingImports(state).length > 0 && <p>未采用的预览不在签样单内。</p>}
            {raw && project.design.objects.length > 0 && <p>仅展示当前针迹，未合入的图形不会出现在签样单中。</p>}
            {!actions.saveProofPdf && <p>打印时请关闭页眉和页脚，避免带入页面地址。</p>}
          </aside>
          <div className="order-scroll proof-scroll">
            {/* Only the public fields below enter the printable page. */}
            <article className="order-page proof-page" data-testid={printable ? 'proof-page' : undefined}>
              <header className="order-title">
                <h2 id="proof-heading">客户签样单</h2>
                <span data-testid="proof-reference">绣版号 <b className="design-reference">{reference}</b></span>
              </header>
              {draft.title.trim() && <h3 className="proof-name">{draft.title.trim()}</h3>}
              {image && <>
                <ProofArtwork project={image.framed} />
                <dl className="proof-measures">
                  <div><dt>实际绣幅</dt><dd data-testid="proof-size">{image.footprint}</dd></div>
                  {draft.placement.trim() && <div><dt>刺绣位置</dt><dd>{draft.placement.trim()}</dd></div>}
                  {draft.quantity && !invalidQuantity && <div><dt>数量</dt><dd>{draft.quantity} 件</dd></div>}
                </dl>
                <div className="proof-colors" data-testid="proof-colors">
                  <b>参考色</b>
                  {image.colors.map(color => <span key={color}><i style={{ backgroundColor: color }} />{color}</span>)}
                  {image.missingColor && <span>部分颜色待核对</span>}
                </div>
                <p className="proof-disclaimer">绣图为模拟效果，尺寸以标注为准。屏幕和打印颜色仅供参考，请以实物为准。</p>
              </>}
              {draft.notes.trim() && <section className="proof-notes">
                <h3>签样备注</h3><div>{draft.notes.trim()}</div>
              </section>}
              <section className="proof-sign">
                <h3>客户意见</h3>
                <div className="proof-decision"><span>确认图案与尺寸</span><span>需要修改</span></div>
                <div className="proof-line">修改意见</div>
                <div className="proof-signatures">
                  <div className="proof-line">客户签名</div>
                  <div className="proof-line">日期</div>
                </div>
              </section>
            </article>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
