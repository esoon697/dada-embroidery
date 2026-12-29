import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ColorBlock, DesignDocument, EmbroideryDocument, SimplifyOptions } from '@aemb/core';
import type { SimplifyPreviewResult } from '../shared/contracts';
import { useWorkspace } from '../state/workspace';
import { Button, NumberField, Toggle } from './Controls';
import { Icon } from './Icons';
import { useLeaving } from './Motion';

const DEFAULT_OPTIONS: SimplifyOptions = {
  mergeSimilarColors: true,
  colorThreshold: 55,
  removeSmallDetails: true,
  minAreaMm2: 1.5,
  connectShortJumps: true,
  maxConnectDistanceMm: 3,
  autoSort: true,
  mergeCompatibleObjects: true,
};

function formatSeconds(seconds: number): string {
  if (!Number.isFinite(seconds)) return '—';
  if (seconds < 60) return `${seconds.toFixed(1)} 秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${minutes} 分 ${rest} 秒`;
}

/**
 * Right-side simplify drawer. Every option change recomputes a draft and paints
 * it onto the canvas immediately (no "generate preview" button). The controller
 * keeps the original project until "应用简化并关闭" commits one version; cancel
 * restores the original design atomically.
 */
export function SimplifyDrawer({
  design,
  embroidery,
  colorBlocks,
}: {
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  colorBlocks: ColorBlock[];
}): JSX.Element {
  const workspace = useWorkspace();
  const leaving = useLeaving();
  const actions = workspace.actions;
  // Freeze the starting design for the whole drawer session: live previews update
  // the project prop, but every option set is always evaluated against this base.
  const baselineRef = useRef({ design, embroidery, colorBlocks });
  const [options, setOptions] = useState<SimplifyOptions>(DEFAULT_OPTIONS);
  const [preview, setPreview] = useState<SimplifyPreviewResult | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  // Begin one preview session (controller guards against StrictMode double-invoke).
  useEffect(() => {
    if (!leaving) actions.beginSimplifySession();
  }, [actions, leaving]);

  const update = useCallback((patch: Partial<SimplifyOptions>) => {
    setOptions((prev) => ({ ...prev, ...patch }));
  }, []);

  // Live preview: debounce rapid edits, ignore stale async results, update the
  // actual canvas draft via the controller, no manual preview step.
  useEffect(() => {
    const request = ++requestRef.current;
    if (leaving) return;
    setBusy(true);
    setError(null);
    const timer = window.setTimeout(() => {
      const base = baselineRef.current;
      void actions
        .previewSimplify({
          design: base.design,
          embroidery: base.embroidery,
          colorBlocks: base.colorBlocks,
          options,
        })
        .then((result) => {
          if (request !== requestRef.current) return;
          actions.updateSimplifyPreview(result);
          setPreview(result);
          setBusy(false);
        })
        .catch((err) => {
          if (request !== requestRef.current) return;
          setError((err as Error).message);
          setBusy(false);
        });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [actions, options, leaving]);

  const cancel = useCallback(() => {
    requestRef.current += 1;
    actions.finishSimplifySession(false);
    actions.closeOverlay();
  }, [actions]);

  const apply = useCallback(() => {
    if (busy || error || !preview) return;
    requestRef.current += 1;
    actions.finishSimplifySession(true);
    actions.closeOverlay();
  }, [actions, busy, error, preview]);

  useEffect(() => {
    if (leaving) return;
    const handler = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [cancel, leaving]);

  const rows = useMemo(
    () =>
      preview
        ? [
            { label: '对象数', before: String(preview.before.objectCount), after: String(preview.after.objectCount) },
            { label: '线程数', before: String(preview.before.threadCount), after: String(preview.after.threadCount) },
            { label: '总针数', before: String(preview.before.stitchCount), after: String(preview.after.stitchCount) },
            { label: '普通针', before: String(preview.before.normalStitches), after: String(preview.after.normalStitches) },
            { label: '剪线', before: String(preview.before.trimCount), after: String(preview.after.trimCount) },
            { label: '换色', before: String(preview.before.colorChanges), after: String(preview.after.colorChanges) },
            { label: '同色连续段', before: String(preview.before.colorBlocks), after: String(preview.after.colorBlocks) },
            {
              label: '估算耗时',
              before: formatSeconds(preview.before.estimatedSeconds),
              after: formatSeconds(preview.after.estimatedSeconds),
            },
          ]
        : [],
    [preview],
  );

  return (
    <div className="modal-backdrop simplify-drawer-backdrop">
      <section
        className="modal simplify-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="简化设计"
        data-testid="simplify-drawer"
      >
        <header className="modal-head simplify-drawer-head">
          <div>
            <span className="studio-kicker">实时简化 · 画布草稿</span>
            <h3>简化设计</h3>
            <p>调整参数可预览简化效果。取消会恢复原设计，应用后新增一条版本记录。</p>
          </div>
          <button type="button" className="icon-btn" onClick={cancel} aria-label="关闭简化设计抽屉">
            <Icon name="cross" />
          </button>
        </header>

        <div className="modal-body simplify-drawer-body">
          <div className={busy ? 'simplify-live-bar is-busy' : error ? 'simplify-live-bar is-error' : 'simplify-live-bar'}>
            {busy ? (
              <><span className="studio-spinner" /> 正在实时更新画布…</>
            ) : error ? (
              <><Icon name="alert" size={14} /> 实时更新失败，画布保留上一次有效结果</>
            ) : (
              <><Icon name="check" size={14} /> 已实时更新到画布（草稿，尚未写入版本）</>
            )}
          </div>
          {error ? <p className="inline-error">{error}</p> : null}

          <div className="simplify-options">
            <div className="simplify-option-card">
              <Toggle
                checked={options.mergeSimilarColors}
                onChange={(value) => update({ mergeSimilarColors: value })}
                label="合并相近线程颜色"
              />
              <NumberField
                label="RGB 距离阈值"
                value={options.colorThreshold}
                min={0}
                max={200}
                step={5}
                onChange={(value) => update({ colorThreshold: value })}
                disabled={!options.mergeSimilarColors}
              />
              <p className="muted small">使用量最多的线程保留，其余相近颜色对象改绑到该线程；色差按 RGB 欧氏距离估算。</p>
            </div>
            <div className="simplify-option-card">
              <Toggle
                checked={options.removeSmallDetails}
                onChange={(value) => update({ removeSmallDetails: value })}
                label="删除过小细节对象"
              />
              <NumberField
                label="最小面积"
                value={options.minAreaMm2}
                min={0.01}
                max={50}
                step={0.5}
                unit="mm²"
                onChange={(value) => update({ minAreaMm2: value })}
                disabled={!options.removeSmallDetails}
              />
            </div>
            <div className="simplify-option-card">
              <Toggle
                checked={options.connectShortJumps}
                onChange={(value) => update({ connectShortJumps: value })}
                label="连接短距离同色对象"
              />
              <NumberField
                label="最大间距"
                value={options.maxConnectDistanceMm}
                min={0.1}
                max={30}
                step={0.5}
                unit="mm"
                onChange={(value) => update({ maxConnectDistanceMm: value })}
                disabled={!options.connectShortJumps}
              />
              <p className="muted small">取消同色近距离对象之间的剪线（不跨越停机或换色）；是连接顺序优化，不是几何布尔合并。</p>
            </div>
            <div className="simplify-option-card">
              <Toggle
                checked={options.mergeCompatibleObjects}
                onChange={(value) => update({ mergeCompatibleObjects: value })}
                label="合并兼容对象（几何布尔联合）"
              />
              <p className="muted small">仅合并同线程、同针法、同参数、同填充色且接触/重叠的路径，使用精确多边形联合。</p>
            </div>
            <div className="simplify-option-card">
              <Toggle
                checked={options.autoSort}
                onChange={(value) => update({ autoSort: value })}
                label="按覆盖约束与线程分组自动排序"
              />
              <p className="muted small">重叠对象保持下层先绣的先后约束；其余对象优先同色连续，减少换色。</p>
            </div>
          </div>

          <section className="simplify-preview simplify-preview--drawer" aria-label="实时简化结果">
            <div className="simplify-preview-head">
              <strong>实时结果</strong>
              <Button size="sm" variant="ghost" onClick={() => update(DEFAULT_OPTIONS)} disabled={busy}>
                <Icon name="refresh" size={13} /> 恢复默认参数
              </Button>
            </div>
            {preview ? (
              <>
                <div className="simplify-stats-table" aria-busy={busy}>
                  <div className="simplify-row simplify-row--head">
                    <span>指标</span><span>原始</span><span>简化</span>
                  </div>
                  {rows.map((row) => (
                    <div key={row.label} className="simplify-row">
                      <span>{row.label}</span>
                      <strong>{row.before}</strong>
                      <strong className={row.before !== row.after ? 'is-changed' : ''}>{row.after}</strong>
                    </div>
                  ))}
                </div>
                <div className="simplify-summary">
                  <div className="kv"><span>删除细节对象</span><strong>{preview.summary.removedObjectIds.length}</strong></div>
                  <div className="kv"><span>合并线程</span><strong>{preview.summary.mergedThreads.length}</strong></div>
                  <div className="kv"><span>连接剪线对</span><strong>{preview.summary.connectedObjectIds.length}</strong></div>
                  <div className="kv"><span>合并兼容对象</span><strong>{preview.summary.mergedObjectCount}</strong></div>
                  <div className="kv"><span>重新排序</span><strong>{preview.summary.reordered ? '是' : '否'}</strong></div>
                  <div className="kv"><span>保留叠放约束</span><strong>{preview.summary.constraints}</strong></div>
                  <div className="kv"><span>预计换色</span><strong>{preview.summary.colorChanges}</strong></div>
                </div>
                {preview.summary.mergedThreads.length > 0 ? (
                  <ul className="simplify-merge-list">
                    {preview.summary.mergedThreads.slice(0, 12).map((merge, index) => (
                      <li key={`${merge.from}-${merge.to}-${index}`}>
                        {merge.fromName} → {merge.toName} <span className="muted">（RGB 距离 {merge.distance}）</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <ul className="note-list">
                  {preview.summary.notes.map((note) => <li key={note}>{note}</li>)}
                </ul>
                {preview.after.warnings.length > 0 ? (
                  <ul className="note-list note-list--warn">
                    {preview.after.warnings.slice(0, 5).map((warning) => <li key={warning}>{warning}</li>)}
                  </ul>
                ) : null}
              </>
            ) : error ? null : (
              <div className="simplify-empty">
                <span className="studio-spinner" />
                <p>正在根据当前参数计算并更新画布…</p>
              </div>
            )}
          </section>
        </div>

        <footer className="modal-foot simplify-drawer-foot">
          <span className="muted small">取消会完整还原进入抽屉前的设计；应用后可通过撤销或版本历史回退。</span>
          <Button variant="ghost" onClick={cancel}>取消</Button>
          <Button variant="gold" onClick={apply} disabled={busy || !!error || !preview}>
            <Icon name="check" /> {busy ? '正在更新画布…' : '应用简化并关闭'}
          </Button>
        </footer>
      </section>
    </div>
  );
}
