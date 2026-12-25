import { useMemo } from 'react';
import type { StitchKind } from '@aemb/core';
import { useWorkspace } from '../../state/workspace';
import { Badge, Button } from '../Controls';
import { Select } from '../Select';
import { Icon } from '../Icons';
import { stitchIndex } from '../../lib/stitchIndex';
import { PrecisionEditor, StitchLocator } from './PrecisionEditor';
import { formatNumber } from '../../lib/format';

const KIND_ORDER: StitchKind[] = ['normal', 'jump', 'trim', 'color-change', 'stop', 'end'];

const KIND_LABELS: Record<StitchKind, string> = {
  normal: '普通针迹',
  jump: '跳针',
  trim: '剪线',
  'color-change': '换色',
  stop: '停机',
  end: '结束',
};

/**
 * Lines-mode manual stitch inspector. Selection and mutations go through
 * workspace actions backed by StitchEditingService; the panel holds no project
 * state of its own.
 */
export function StitchEditPanel({ enabled, onInspect }: { enabled: boolean; onInspect(index: number): void }): JSX.Element {
  const state = useWorkspace();
  const { project, selectedStitchIds, actions } = state;
  const final = project.stitchEditing?.finalDocument ?? null;
  const layer = project.stitchEditing?.editLayer ?? null;
  const allStitches = final?.stitches ?? [];
  const { selected, anchorIndex } = useMemo(() => {
    if (!selectedStitchIds.length) return { selected: [], anchorIndex: -1 };
    const { byId } = stitchIndex(allStitches);
    const indices = selectedStitchIds.map(id => byId.get(id) ?? -1).filter(i => i >= 0).sort((a, b) => a - b);
    return { selected: indices.map(i => allStitches[i]!), anchorIndex: indices.at(-1) ?? -1 };
  }, [allStitches, selectedStitchIds]);
  const selectedByKind = useMemo(() => {
    const counts = new Map<StitchKind, number>();
    for (const stitch of selected) counts.set(stitch.kind, (counts.get(stitch.kind) ?? 0) + 1);
    return counts;
  }, [selected]);
  const single = selected.length === 1 ? selected[0]! : null;
  const anchor = selected.at(-1);
  const selectedAnchor = anchor?.kind === 'end' ? null : anchor;
  const source = single?.sourceObjectId && project.design.objects.find(obj => obj.id === single.sourceObjectId);

  const insertAfterSelection = (): void => {
    if (!final || !selectedAnchor) return;
    const next = allStitches[anchorIndex + 1];
    const x = next ? Math.round(((selectedAnchor.x + next.x) / 2) * 100) / 100 : selectedAnchor.x;
    const y = next ? Math.round(((selectedAnchor.y + next.y) / 2) * 100) / 100 : selectedAnchor.y;
    actions.insertStitch({ afterStitchId: selectedAnchor.id, x, y, kind: 'normal' });
  };

  return (
    <div className="studio-inspector stitch-edit-panel" data-testid="stitch-edit-panel">
      <header className="studio-inspector-head">
        <div>
          <span className="studio-kicker">针迹线 · 手工编辑</span>
          <h3>
            {final
              ? `${formatNumber(final.stitches.length)} 条记录 · ${final.edited ? '手工编辑结果' : '基础制版结果'}`
              : '尚未生成针迹'}
          </h3>
          <p className="muted small">
            手修会单独保存，可逐步撤销和重做。原始机器文件和基础针迹保持不变。
          </p>
        </div>
      </header>

      {!final || !layer ? (
        <div className="studio-note-card">
          <Icon name="info" size={15} />
          <p>请先生成针迹，再在“针迹线”视图中选择和编辑针迹点。</p>
        </div>
      ) : (
        <fieldset className="stitch-edit-fields" disabled={!enabled}>
          {!enabled && <p className="muted small">请在针迹同步后返回完整针迹，再进行精修。</p>}
          <section className="studio-inspector-section">
            <h4>按序号精修</h4>
            <StitchLocator key={anchorIndex} index={anchorIndex} total={allStitches.length} onInspect={onInspect} />
            {single && <PrecisionEditor key={single.id + '/' + single.x + '/' + single.y} rows={allStitches}
              index={anchorIndex} move={(x, y) => actions.moveStitches([{ stitchId: single.id, x, y }])} />}
          </section>
          <section className="studio-inspector-section">
            <h4>当前针迹</h4>
            <div className="studio-kv">
              <span>状态</span>
              <strong>
                <Badge tone={final.edited ? 'warn' : 'ok'}>{final.edited ? `手工编辑 · ${layer.operations.length} 条操作` : '基础计划 · 未手工编辑'}</Badge>
              </strong>
            </div>
            <div className="studio-kv"><span>普通针 / 跳针 / 剪线</span><strong>{formatNumber(final.statistics.normal)} / {formatNumber(final.statistics.jump)} / {formatNumber(final.statistics.trim)}</strong></div>
            <div className="studio-kv"><span>换色 / 停机</span><strong>{formatNumber(final.statistics.colorChanges)} / {formatNumber(final.statistics.stops)}</strong></div>
            <div className="studio-kv"><span>颜色段</span><strong>{formatNumber(final.colorBlocks.length)}</strong></div>
            <div className="studio-kv"><span>针迹版本</span><strong title={final.digest}>第 {final.revision} 版</strong></div>
            <div className="button-row">
              <Button size="sm" variant="secondary" onClick={() => actions.undoStitchEdit()} disabled={layer.operations.length === 0}>
                <Icon name="undo" size={13} /> 撤销针迹编辑
              </Button>
              <Button size="sm" variant="secondary" onClick={() => actions.redoStitchEdit()} disabled={layer.redo.length === 0}>
                <Icon name="redo" size={13} /> 重做
              </Button>
            </div>
          </section>

          <section className="studio-inspector-section">
            <h4>针迹选择</h4>
            {selected.length === 0 ? (
              <div className="studio-note-card">
                <Icon name="info" size={15} />
                <p>单击选针，按住 Shift 或 Ctrl 多选，也可从空白处拖动框选。拖动选中点移动，双击线段插针。按 Del 删除，Esc 取消选择。</p>
              </div>
            ) : (
              <>
                <div className="studio-kv"><span>已选针迹</span><strong>{formatNumber(selected.length)} 条</strong></div>
                {single ? (
                  <>
                    <div className="studio-kv"><span>针迹序号</span><strong title={single.id}>第 {formatNumber(anchorIndex + 1)} 条</strong></div>
                    {single.sourceObjectId ? <div className="studio-kv"><span>来源对象</span><strong title={single.sourceObjectId}>{source ? source.name : '原对象不可用'}</strong></div> : null}
                    {single.role ? <div className="studio-kv"><span>角色</span><strong>{single.role === 'underlay' ? '打底' : '面线'}</strong></div> : null}
                  </>
                ) : (
                  <div className="studio-kv">
                    <span>类型分布</span>
                    <strong>
                      {KIND_ORDER.filter((kind) => (selectedByKind.get(kind) ?? 0) > 0)
                        .map((kind) => `${KIND_LABELS[kind]} ${selectedByKind.get(kind)}`)
                        .join(' · ')}
                    </strong>
                  </div>
                )}
                <label className="field">
                  <span className="field-label">{selected.length === 1 ? '针迹类型' : `批量修改 ${selected.length} 条针迹类型`}</span>
                  <Select
                    className="input select"
                    aria-label="针迹类型"
                    value={selected.length === 1 ? single!.kind : ''}
                    onChange={(event) => {
                      const kind = event.target.value as StitchKind;
                      if (!KIND_ORDER.includes(kind)) return;
                      actions.changeStitchKinds(selected.map((stitch) => ({ stitchId: stitch.id, kind })));
                    }}
                  >
                    {selected.length !== 1 ? <option value="">选择新类型…</option> : null}
                    {KIND_ORDER.map((kind) => (
                      <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>
                    ))}
                  </Select>
                </label>
                <div className="button-row studio-wrap-row">
                  <Button size="sm" variant="secondary" onClick={insertAfterSelection} disabled={!selectedAnchor} data-testid="stitch-insert-after">
                    <Icon name="plus" size={13} /> 在选中后插入
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => actions.deleteStitches(selected.map((stitch) => stitch.id))} data-testid="stitch-delete-selected">
                    <Icon name="trash" size={13} /> 删除选中针迹
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => actions.clearStitchSelection()}>
                    取消选择
                  </Button>
                </div>
              </>
            )}
          </section>

          <section className="studio-inspector-section">
            <h4>编辑操作记录</h4>
            {layer.operations.length === 0 ? (
              <p className="muted small">还没有手修记录。修针时，对象的针法参数保持不变。</p>
            ) : (
              <ol className="stitch-edit-op-list">
                {layer.operations.slice(-8).reverse().map((operation, index) => (
                  <li key={operation.id} title={operation.id}>
                    <span>#{layer.operations.length - index}</span>
                    <strong>
                      {operation.type === 'move'
                        ? `移动 ${operation.targets.length} 点`
                        : operation.type === 'insert'
                          ? `插入 1 针 · ${KIND_LABELS[operation.stitch.kind]}`
                          : operation.type === 'delete'
                            ? `删除 ${operation.stitchIds.length} 点`
                            : `改类型 ${operation.targets.length} 点`}
                    </strong>
                  </li>
                ))}
              </ol>
            )}
            {layer.redo.length > 0 ? <p className="muted small">可重做 {layer.redo.length} 步。</p> : null}
            <p className="muted small">播放、质检和 DST 导出均使用当前针迹。手修后请重新质检再导出。质检会跳过与自动制版结果的一致性比对。</p>
          </section>
        </fieldset>
      )}
    </div>
  );
}
