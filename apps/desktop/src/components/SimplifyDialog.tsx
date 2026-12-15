import { useCallback, useState } from 'react';
import type { ColorBlock, DesignDocument, EmbroideryDocument, SimplifyOptions } from '@aemb/core';
import type { SimplifyPreviewResult } from '../shared/contracts';
import { Button, NumberField, Toggle } from './Controls';
import { Icon } from './Icons';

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

export function SimplifyDialog({
  design,
  embroidery,
  colorBlocks,
  onApply,
  onClose,
  notify,
}: {
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  colorBlocks: ColorBlock[];
  onApply: (result: SimplifyPreviewResult) => void;
  onClose: () => void;
  notify: (kind: 'info' | 'success' | 'warn' | 'error', text: string) => void;
}): JSX.Element {
  const [options, setOptions] = useState<SimplifyOptions>(DEFAULT_OPTIONS);
  const [preview, setPreview] = useState<SimplifyPreviewResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update = useCallback((patch: Partial<SimplifyOptions>) => {
    setOptions((prev) => ({ ...prev, ...patch }));
    setPreview(null);
  }, []);

  const buildPreview = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await window.aemb.engine.simplifyPreview({
        design,
        embroidery,
        colorBlocks,
        options,
      });
      setPreview(result);
    } catch (err) {
      setPreview(null);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }, [colorBlocks, design, embroidery, options]);

  const apply = (): void => {
    if (!preview) {
      notify('warn', '请先生成简化预览。');
      return;
    }
    onApply(preview);
    onClose();
  };

  const rows: Array<{ label: string; before: string; after: string }> = preview
    ? [
        { label: '对象数', before: String(preview.before.objectCount), after: String(preview.after.objectCount) },
        { label: '线程数', before: String(preview.before.threadCount), after: String(preview.after.threadCount) },
        { label: '总针数', before: String(preview.before.stitchCount), after: String(preview.after.stitchCount) },
        { label: '普通针', before: String(preview.before.normalStitches), after: String(preview.after.normalStitches) },
        { label: '剪线', before: String(preview.before.trimCount), after: String(preview.after.trimCount) },
        { label: '换色', before: String(preview.before.colorChanges), after: String(preview.after.colorChanges) },
        { label: '颜色块', before: String(preview.before.colorBlocks), after: String(preview.after.colorBlocks) },
        {
          label: '估算耗时',
          before: formatSeconds(preview.before.estimatedSeconds),
          after: formatSeconds(preview.after.estimatedSeconds),
        },
      ]
    : [];

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="简化设计">
      <div className="modal modal--wide">
        <header className="modal-head">
          <div>
            <h3>Simplify Design — 设计简化预览</h3>
            <p>预览会基于真实制版器计算简化前后的针数、剪线、换色与估算耗时；应用后生成版本并需重新制版。</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <Icon name="cross" />
          </button>
        </header>

        <div className="modal-body simplify-layout">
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
              <p className="muted small">取消同色近距离对象之间的剪线（不会跨越停机或换色）；是连接顺序优化，不是几何布尔合并。</p>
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
            <div className="button-row">
              <Button variant="gold" onClick={() => void buildPreview()} disabled={busy}>
                <Icon name="refresh" /> {busy ? '计算中…' : preview ? '重新生成预览' : '生成预览'}
              </Button>
              <Button variant="ghost" onClick={onClose} disabled={busy}>取消</Button>
            </div>
            {error ? <p className="inline-error">{error}</p> : null}
          </div>

          <div className="simplify-preview">
            {preview ? (
              <>
                <div className="simplify-stats-table">
                  <div className="simplify-row simplify-row--head">
                    <span>指标</span><span>简化前</span><span>简化后</span>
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
            ) : (
              <div className="simplify-empty">
                <Icon name="refresh" size={28} />
                <p>设置简化选项后点击“生成预览”。</p>
                <p className="muted small">预览不修改当前项目；确认应用后才会写入版本并标记针迹过期。</p>
              </div>
            )}
          </div>
        </div>

        <footer className="modal-foot">
          <span className="muted small">支持预览、取消、确认应用；应用后可撤销并从版本面板回退。</span>
          <Button variant="ghost" onClick={onClose} disabled={busy}>关闭</Button>
          <Button variant="gold" onClick={apply} disabled={busy || !preview}>
            <Icon name="check" /> 应用简化
          </Button>
        </footer>
      </div>
    </div>
  );
}
