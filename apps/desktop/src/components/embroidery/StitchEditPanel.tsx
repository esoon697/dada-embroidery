import { useMemo } from 'react';
import type { StitchKind } from '@aemb/core';
import { useWorkspace } from '../../state/workspace';
import { Badge, Button } from '../Controls';
import { Icon } from '../Icons';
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
export function StitchEditPanel(): JSX.Element {
  const state = useWorkspace();
  const { project, selectedStitchIds, actions } = state;
  const final = project.stitchEditing?.finalDocument ?? null;
  const layer = project.stitchEditing?.editLayer ?? null;
  const allStitches = final?.stitches ?? [];
  const selected = useMemo(() => {
    const selectedSet = new Set(selectedStitchIds);
    return allStitches.filter((stitch) => selectedSet.has(stitch.id));
  }, [allStitches, selectedStitchIds]);
  const selectedByKind = useMemo(() => {
    const counts = new Map<StitchKind, number>();
    for (const stitch of selected) counts.set(stitch.kind, (counts.get(stitch.kind) ?? 0) + 1);
    return counts;
  }, [selected]);
  const single = selected.length === 1 ? selected[0]! : null;
  const selectedAnchor = useMemo(() => {
    const selectedSet = new Set(selectedStitchIds);
    let anchorIndex = -1;
    for (let index = 0; index < allStitches.length; index += 1) {
      if (selectedSet.has(allStitches[index]!.id)) anchorIndex = index;
    }
    const anchor = allStitches[anchorIndex];
    return anchor && anchor.kind !== 'end' ? anchor : null;
  }, [allStitches, selectedStitchIds]);

  const insertAfterSelection = (): void => {
    if (!final || !selectedAnchor) return;
    const anchorIndex = allStitches.findIndex((stitch) => stitch.id === selectedAnchor.id);
    if (anchorIndex < 0) return;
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
            原始机器文件与基础制版计划保持不变；手工修改只记录在 StitchEditLayer，可逐条撤销/重做。
          </p>
        </div>
      </header>

      {!final || !layer ? (
        <div className="studio-note-card">
          <Icon name="info" size={15} />
          <p>请先生成针迹，再在“针迹线”视图中选择和编辑针迹点。</p>
        </div>
      ) : (
        <>
          <section className="studio-inspector-section">
            <h4>最终针迹文档</h4>
            <div className="studio-kv">
              <span>状态</span>
              <strong>
                <Badge tone={final.edited ? 'warn' : 'ok'}>{final.edited ? `手工编辑 · ${layer.operations.length} 条操作` : '基础计划 · 未手工编辑'}</Badge>
              </strong>
            </div>
            <div className="studio-kv"><span>普通针 / 跳针 / 剪线</span><strong>{formatNumber(final.statistics.normal)} / {formatNumber(final.statistics.jump)} / {formatNumber(final.statistics.trim)}</strong></div>
            <div className="studio-kv"><span>换色 / 停机</span><strong>{formatNumber(final.statistics.colorChanges)} / {formatNumber(final.statistics.stops)}</strong></div>
            <div className="studio-kv"><span>颜色段</span><strong>{formatNumber(final.colorBlocks.length)}</strong></div>
            <div className="studio-kv"><span>修订 / 摘要</span><strong>r{final.revision} · <code>{final.digest.slice(0, 12)}</code></strong></div>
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
                <p>在画布上单击针迹点选择；Shift/Ctrl 多选；拖动空白框选；拖动选中点移动；双击针迹线段插入；Del 删除。Esc 取消选择。</p>
              </div>
            ) : (
              <>
                <div className="studio-kv"><span>已选针迹</span><strong>{formatNumber(selected.length)} 条</strong></div>
                {single ? (
                  <>
                    <div className="studio-kv"><span>针迹 ID</span><code>{single.id}</code></div>
                    <div className="studio-kv"><span>坐标</span><strong>X {single.x.toFixed(2)} mm · Y {single.y.toFixed(2)} mm</strong></div>
                    {single.sourceObjectId ? <div className="studio-kv"><span>来源对象</span><code>{single.sourceObjectId}</code></div> : null}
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
                  <select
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
                  </select>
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
              <p className="muted small">尚无手工针迹编辑。针迹编辑不会修改对象的针法参数，也不会写入 EmbroideryObject.manuallyEdited。</p>
            ) : (
              <ol className="stitch-edit-op-list">
                {layer.operations.slice(-8).reverse().map((operation, index) => (
                  <li key={operation.id}>
                    <span>#{layer.operations.length - index}</span>
                    <strong>
                      {operation.type === 'move'
                        ? `移动 ${operation.targets.length} 点`
                        : operation.type === 'insert'
                          ? `插入 ${operation.stitch.id}`
                          : operation.type === 'delete'
                            ? `删除 ${operation.stitchIds.length} 点`
                            : `改类型 ${operation.targets.length} 点`}
                    </strong>
                    <code>{operation.id}</code>
                  </li>
                ))}
              </ol>
            )}
            {layer.redo.length > 0 ? <p className="muted small">可重做 {layer.redo.length} 步。</p> : null}
            <p className="muted small">针迹编辑会清除已绑定的质检/导出就绪状态；重新运行质检后，播放、质量检查与 DST 导出均使用当前 FinalStitchDocument。手工编辑状态下会跳过“重新制版一致性”确定性复检。</p>
          </section>
        </>
      )}
    </div>
  );
}
