import { useMemo, useState } from 'react';
import { isOutlineStitch, type StitchType } from '@aemb/core';
import { planObjectStyle, type ObjectStylePatch } from '../../application/ObjectStyleService';
import { useWorkspace } from '../../state/workspace';
import { threadLabel } from '../../lib/format';
import { Button } from '../Controls';
import { Select } from '../Select';

export function BatchInspector({ types, labels }: {
  types: StitchType[];
  labels: Record<StitchType, string>;
}) {
  const { project, selectedIds, actions } = useWorkspace();
  const [patch, setPatch] = useState<ObjectStylePatch>({});
  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const rows = project.embroidery.objects.filter(row => selected.has(row.designObjectId));
  const objectIds = new Set(rows.map(row => row.designObjectId));
  const editable = project.design.objects.filter(item =>
    selected.has(item.id) && item.type === 'path' && !item.locked && objectIds.has(item.id));
  const hasOpen = editable.some(item => item.type === 'path' && item.openContours);
  const colors = new Set(rows.map(row => row.threadColorId));
  const stitches = new Set(rows.map(row => row.stitchType));
  const palette = project.embroidery.threadPalette;
  const plan = planObjectStyle(project, selectedIds, patch, types);
  const hidden = editable.filter(item => !item.visible).length;
  return (
    <section className="studio-inspector" data-testid="batch-inspector">
      <header className="studio-inspector-head">
        <h3>已选 {selectedIds.length} 个对象</h3>
        <Button size="sm" variant="ghost" onClick={() => actions.selectObjects([])}>取消选择</Button>
      </header>
      <div className="studio-inspector-section studio-batch">
        <h4>批量设置</h4>
        <div className="studio-kv"><span>当前选区</span><strong>{colors.size} 种绣线 · {stitches.size} 种针法</strong></div>
        <div className="studio-batch-swatches">
          {palette.filter(thread => colors.has(thread.id)).map(thread => (
            <span key={thread.id} title={thread.name} className="thread-spool" style={{ backgroundColor: thread.hex }} />
          ))}
        </div>
        {hidden > 0 && <p className="muted small">含 {hidden} 个隐藏对象。</p>}
        {editable.length < selectedIds.length ? (
          <>
            <p className="muted small" role="status">{plan.error}</p>
            <Button size="sm" variant="secondary" disabled={!editable.length}
              onClick={() => actions.selectObjects(editable.map(item => item.id))}>
              只选可编辑对象（{editable.length}）
            </Button>
          </>
        ) : (
          <>
            <label className="field">
              <span className="field-label">绣线</span>
              <Select className="input" data-testid="batch-thread" value={patch.threadColorId ?? ''}
                onChange={event => setPatch({ ...patch, threadColorId: event.target.value || undefined })}>
                <option value="">保持原线色</option>
                {palette.map(thread => <option key={thread.id} value={thread.id}>{threadLabel(thread)}</option>)}
              </Select>
            </label>
            <label className="field">
              <span className="field-label">针法</span>
              <Select className="input" data-testid="batch-stitch" value={patch.stitchType ?? ''}
                onChange={event => setPatch({ ...patch, stitchType: (event.target.value || undefined) as StitchType | undefined })}>
                <option value="">保持原针法</option>
                {types.map(type => <option key={type} value={type} disabled={hasOpen && !isOutlineStitch(type)}>{labels[type]}</option>)}
              </Select>
            </label>
            {hasOpen && <p className="muted small">开放路径可选轮廓针法。</p>}
            {plan.error && <p role="alert">{plan.error}</p>}
            <Button variant="gold" disabled={!plan.changes.size} data-testid="batch-apply" onClick={() => {
              actions.updateObjectStyles(selectedIds, patch);
              setPatch({});
            }}>
              {plan.changes.size ? '应用到 ' + plan.changes.size + ' 个对象' : '应用更改'}
            </Button>
            <p className="muted small">保留密度、角度和绣序。一次撤销可还原本次批改。</p>
          </>
        )}
      </div>
    </section>
  );
}
