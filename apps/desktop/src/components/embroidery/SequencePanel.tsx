import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent } from 'react';
import type { DesignObject, EmbroideryObject, StitchType } from '@aemb/core';
import { moveInOrder, sequenceInput, type planSequence } from '../../application/SequenceService';
import { useWorkspace } from '../../state/workspace';
import { Button } from '../Controls';
import { Icon } from '../Icons';

type Row = { embroidery: EmbroideryObject; design: DesignObject | null };

function lowerHalf(event: DragEvent) {
  const box = event.currentTarget.getBoundingClientRect();
  return event.clientY > box.top + box.height / 2;
}

export function SequencePanel({ rows, selection, labels, onSelect }: {
  rows: Row[];
  selection: Set<string>;
  labels: Record<StitchType, string>;
  onSelect(id: string, event: MouseEvent): void;
}) {
  const { project, actions, planStatus } = useWorkspace();
  const palette = useMemo(() => new Map(project.embroidery.threadPalette.map(thread => [thread.id, thread])),
    [project.embroidery.threadPalette]);
  const drag = useRef<{ rows: Row[]; ids: string[] } | null>(null);
  const [marker, setMarker] = useState('');
  const [request, setRequest] = useState<{ rows: Row[]; input: ReturnType<typeof sequenceInput> } | null>(null);
  const [proposal, setProposal] = useState<{ rows: Row[]; plan?: ReturnType<typeof planSequence>; error?: string } | null>(null);
  const plan = proposal?.rows === rows ? proposal.plan : null;
  const pending = request?.rows === rows;
  useEffect(() => {
    if (!request) return;
    if (request.rows !== rows) {
      setRequest(null);
      return;
    }
    let worker: Worker | undefined;
    let done = false;
    const finish = (result: { plan?: ReturnType<typeof planSequence>; error?: string }) => {
      if (done) return;
      done = true;
      setRequest(null);
      setProposal({ rows, ...result });
    };
    const fail = () => finish({ error: '绣序计算失败，请重试。' });
    const timeout = setTimeout(() => finish({ error: '绣序计算超时，请减少对象后重试。' }), 45000);
    try {
      worker = new Worker(new URL('../../workers/sequence.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = event => finish({ plan: event.data });
      worker.onmessageerror = fail;
      worker.onerror = fail;
      worker.postMessage(request.input);
    } catch { fail(); }
    return () => {
      done = true;
      clearTimeout(timeout);
      worker?.terminate();
    };
  }, [request, rows]);
  const proposedPositions = useMemo(() => new Map(plan?.ids.map((id, i) => [id, i + 1])), [plan]);
  const order = useMemo(() => rows.map(row => row.embroidery.id), [rows]);
  const stop = () => {
    drag.current = null;
    setMarker('');
  };
  return (
    <div className="studio-sequence-panel">
      <div className="studio-rail-head studio-rail-head--plain">
        <div><strong>绣序</strong><small>拖动行调整先后</small></div>
        <Button size="sm" variant="ghost" onClick={actions.applySuggestedTypes} disabled={!rows.length} title="跳过锁定和手调对象">
          <Icon name="needle" size={13} /> 匹配针法
        </Button>
      </div>
      {!rows.length ? (
        <div className="studio-rail-empty"><Icon name="needle" size={22} /><p>暂无刺绣对象。</p></div>
      ) : (
        <ol className="studio-sequence-list" onDragEnd={stop}>
          {rows.map(({ embroidery: item, design }, index) => {
            const active = selection.has(item.designObjectId);
            const thread = palette.get(item.threadColorId);
            const proposed = proposedPositions.get(item.id);
            const side = marker === 'after:' + item.id ? 'after' : marker === 'before:' + item.id ? 'before' : undefined;
            return (
              <li key={item.id} className={active ? 'studio-seq-row is-active' : 'studio-seq-row'}
                data-object-id={item.designObjectId} data-drop={side}
                draggable={!!design && !design.locked}
                onDragStart={event => {
                  const selectedRows = active ? rows.filter(row => selection.has(row.embroidery.designObjectId)) : [];
                  const ids = selectedRows.length && selectedRows.length < rows.length
                    ? selectedRows.map(row => row.embroidery.id) : [item.id];
                  if (ids.length === 1 && (!active || selection.size > 1)) actions.selectObjects([item.designObjectId]);
                  drag.current = { rows, ids };
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', item.id);
                }}
                onDragOver={event => {
                  if (drag.current?.rows !== rows) return;
                  event.preventDefault();
                  const inside = drag.current.ids.includes(item.id);
                  event.dataTransfer.dropEffect = inside ? 'none' : 'move';
                  setMarker(inside ? '' : (lowerHalf(event) ? 'after:' : 'before:') + item.id);
                }}
                onDragLeave={event => {
                  if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setMarker('');
                }}
                onDrop={event => {
                  event.preventDefault();
                  if (drag.current?.rows === rows) {
                    const next = moveInOrder(order, drag.current.ids, item.id, lowerHalf(event));
                    actions.setEmbroideryOrder([...next]);
                  }
                  stop();
                }}>
                <button type="button" className="studio-seq-main" aria-pressed={active}
                  onClick={event => onSelect(item.designObjectId, event)}>
                  <span className="studio-seq-index">{String(index + 1).padStart(2, '0')}</span>
                  <span className="studio-seq-swatch" style={{ background: thread?.hex }} />
                  <span className="studio-seq-copy">
                    <strong className="ellipsis">{design?.name ?? item.designObjectId}</strong>
                    <small>{labels[item.stitchType]} · {thread?.name ?? item.threadColorId}</small>
                    <span className="studio-seq-badges">
                      {proposed && proposed !== index + 1 && <em className="is-proposed">建议第 {proposed} 位</em>}
                      {design?.locked && <em>锁定</em>}
                      {item.stopAfter && <em>停机</em>}
                      {item.manuallyEdited && <em className="is-manual">手工设置</em>}
                      {!planStatus.fresh && planStatus.plan && <em className="is-stale">待更新</em>}
                    </span>
                  </span>
                </button>
                <div className="studio-seq-tools">
                  {([-1, 1] as const).map(direction => {
                    const label = direction < 0 ? '提前绣序' : '延后绣序';
                    const other = rows[index + direction];
                    return <button key={direction} type="button" className="studio-icon-only" aria-label={label} title={label}
                      disabled={!other || design?.locked || other.design?.locked}
                      onClick={() => actions.reorderSequence(item.id, direction)}>
                      <Icon name={direction < 0 ? 'chevronUp' : 'chevronDown'} size={13} />
                    </button>;
                  })}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <div className="studio-order-preview">
        {pending ? (
          <Button size="sm" variant="secondary" data-testid="sequence-cancel" onClick={() => setRequest(null)}>正在计算 · 取消</Button>
        ) : plan ? (
          <div data-testid="sequence-preview">
            <strong>{plan.improved ? '建议绣序' : '未找到更优绣序'}</strong>
            <div className="studio-kv"><span>预计换色</span><strong>{plan.before.changes} → {plan.after.changes} 次</strong></div>
            <div className="studio-kv"><span>连接估算</span><strong>{plan.before.distance.toFixed(1)} → {plan.after.distance.toFixed(1)} mm</strong></div>
            <p>优先减少换色，按起落点或区域中心估算连接。保留重叠顺序，固定锁定和停机位置。</p>
            <div className="button-row">
              <Button size="sm" variant="ghost" onClick={() => setProposal(null)}>{plan.improved ? '取消' : '关闭'}</Button>
              {plan.improved && <Button size="sm" variant="gold" data-testid="sequence-apply"
                onClick={() => { actions.setEmbroideryOrder(plan.ids); setProposal(null); }}>应用绣序</Button>}
            </div>
          </div>
        ) : (
          <>
            {proposal?.rows === rows && proposal.error && <p role="alert">{proposal.error}</p>}
            <Button size="sm" variant="secondary" disabled={rows.length < 2} data-testid="sequence-optimize"
              onClick={() => { setProposal(null); setRequest({ rows, input: sequenceInput(project) }); }}>优化换色与连接</Button>
          </>
        )}
      </div>
    </div>
  );
}
