import { useCallback, useEffect, useState } from 'react';
import type { ImportImageResult, ImageSourcePayload, ImageTraceOptions } from '../shared/contracts';
import { ringsToPathD } from '../lib/format';
import { Button, NumberField, Panel, Toggle } from './Controls';
import { Icon } from './Icons';

const DEFAULT_OPTIONS: ImageTraceOptions = {
  maxColors: 8,
  removeBackground: true,
  backgroundTolerance: 18,
  crop: { x: 0, y: 0, width: 1, height: 1 },
  marginMm: 5,
  scalePercent: 100,
};

export function ImageTraceDialog({
  canvasWidthMm,
  canvasHeightMm,
  onApply,
  onClose,
  notify,
}: {
  canvasWidthMm: number;
  canvasHeightMm: number;
  onApply: (result: ImportImageResult) => void;
  onClose: () => void;
  notify: (kind: 'info' | 'success' | 'warn' | 'error', text: string) => void;
}): JSX.Element {
  const [source, setSource] = useState<ImageSourcePayload | null>(null);
  const [options, setOptions] = useState<ImageTraceOptions>(DEFAULT_OPTIONS);
  const [preview, setPreview] = useState<ImportImageResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateOptions = useCallback((patch: Partial<ImageTraceOptions>) => {
    setOptions((prev) => ({ ...prev, ...patch }));
  }, []);

  const updateCrop = useCallback((patch: Partial<ImageTraceOptions['crop']>) => {
    setOptions((prev) => ({ ...prev, crop: { ...prev.crop, ...patch } }));
  }, []);

  const trace = useCallback(
    async (payloadSource: ImageSourcePayload, nextOptions: ImageTraceOptions) => {
      setBusy(true);
      setError(null);
      try {
        const result = await window.aemb.design.traceImage({
          source: payloadSource,
          canvasWidthMm,
          canvasHeightMm,
          options: nextOptions,
        });
        setPreview(result);
        if (result.objects.length === 0) {
          setError(`没有可矢量化的色块。${result.warnings[0] ?? '请调整裁切、颜色数或背景阈值。'}`);
        }
      } catch (err) {
        setPreview(null);
        setError((err as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [canvasHeightMm, canvasWidthMm],
  );

  const pick = useCallback(async () => {
    setError(null);
    try {
      const picked = await window.aemb.design.pickImageSource();
      if (!picked) return;
      setSource(picked);
      await trace(picked, options);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [options, trace]);

  useEffect(() => {
    setPreview(null);
    setSource(null);
    setOptions(DEFAULT_OPTIONS);
  }, [canvasHeightMm, canvasWidthMm]);

  const apply = (): void => {
    if (!preview || preview.objects.length === 0) {
      notify('warn', '当前预览没有可应用的对象，请调整参数后刷新预览。');
      return;
    }
    onApply(preview);
    onClose();
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="位图预处理">
      <div className="modal modal--wide">
        <header className="modal-head">
          <div>
            <h3>位图预处理与矢量化预览</h3>
            <p>原始图片会作为隐藏参考图层保存；以下参数在本机确定性执行，应用后可撤销。</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <Icon name="cross" />
          </button>
        </header>

        <div className="modal-body trace-layout">
          <div className="trace-controls">
            <Panel title="源图与裁切" subtitle={source ? `${source.fileName} · ${source.widthPx}×${source.heightPx}px` : '尚未选择图片'}>
              <div className="stack">
                <Button variant="secondary" onClick={() => void pick()} disabled={busy}>
                  <Icon name="image" /> {source ? '重新选择图片' : '选择 PNG / JPEG（浏览器另支持 WebP）'}
                </Button>
                <div className="trace-crop-grid">
                  <NumberField
                    label="裁切 X"
                    value={options.crop.x}
                    min={0}
                    max={0.98}
                    step={0.01}
                    onChange={(value) => updateCrop({ x: value })}
                  />
                  <NumberField
                    label="裁切 Y"
                    value={options.crop.y}
                    min={0}
                    max={0.98}
                    step={0.01}
                    onChange={(value) => updateCrop({ y: value })}
                  />
                  <NumberField
                    label="裁切宽"
                    value={options.crop.width}
                    min={0.02}
                    max={1}
                    step={0.01}
                    onChange={(value) => updateCrop({ width: value })}
                  />
                  <NumberField
                    label="裁切高"
                    value={options.crop.height}
                    min={0.02}
                    max={1}
                    step={0.01}
                    onChange={(value) => updateCrop({ height: value })}
                  />
                </div>
                <p className="muted small">裁切值使用 0–1 归一化坐标。例如 X=0.1、宽=0.8 表示去掉左右各 10%。</p>
              </div>
            </Panel>

            <Panel title="量化与背景" subtitle="颜色数越多细节越多，但制版与换色成本越高">
              <div className="stack">
                <NumberField
                  label="最多颜色数"
                  value={options.maxColors}
                  min={2}
                  max={16}
                  step={1}
                  onChange={(value) => updateOptions({ maxColors: Math.round(value) })}
                />
                <NumberField
                  label="画布留白"
                  value={options.marginMm}
                  min={0}
                  max={30}
                  step={1}
                  unit="mm"
                  onChange={(value) => updateOptions({ marginMm: value })}
                />
                <NumberField
                  label="图案缩放"
                  value={options.scalePercent}
                  min={10}
                  max={100}
                  step={5}
                  unit="%"
                  onChange={(value) => updateOptions({ scalePercent: value })}
                />
                <Toggle
                  checked={options.removeBackground}
                  onChange={(value) => updateOptions({ removeBackground: value })}
                  label="移除边框连通的近似背景色"
                />
                <NumberField
                  label="背景容差"
                  value={options.backgroundTolerance}
                  min={0}
                  max={120}
                  step={2}
                  unit="RGB 距离"
                  onChange={(value) => updateOptions({ backgroundTolerance: value })}
                />
                <Button
                  variant="primary"
                  onClick={() => {
                    if (!source) {
                      notify('warn', '请先选择图片。');
                      return;
                    }
                    void trace(source, options);
                  }}
                  disabled={busy || !source}
                >
                  <Icon name="refresh" /> {busy ? '描摹中…' : '刷新预览'}
                </Button>
              </div>
            </Panel>
          </div>

          <section className="trace-preview">
            <Panel
              title="矢量化预览"
              subtitle={preview ? `${preview.objects.length} 个对象 · ${preview.palette.length} 色 · 裁切 ${preview.croppedWidthPx}×${preview.croppedHeightPx}px` : '选择图片后生成预览'}
              actions={preview ? <Button size="sm" variant="gold" onClick={apply} disabled={busy}>应用到画布</Button> : undefined}
            >
              <div className="trace-preview-stage">
                {preview && preview.objects.length > 0 ? (
                  <svg
                    viewBox={`0 0 ${canvasWidthMm} ${canvasHeightMm}`}
                    className="trace-preview-svg"
                    role="img"
                    aria-label="位图矢量预览"
                  >
                    <rect x={0} y={0} width={canvasWidthMm} height={canvasHeightMm} className="canvas-fabric" />
                    {preview.objects.map((object) => (
                      <path
                        key={object.id}
                        d={ringsToPathD(object.rings)}
                        fill={object.fillColor}
                        fillRule="evenodd"
                        stroke="rgba(255,255,255,0.12)"
                        strokeWidth={0.12}
                      />
                    ))}
                  </svg>
                ) : (
                  <div className="trace-empty">
                    <Icon name="image" size={32} />
                    <p>{busy ? '正在量化并描摹…' : source ? '调整参数后点击“刷新预览”' : '先选择一张图片'}</p>
                  </div>
                )}
              </div>
              {error ? <p className="inline-error">{error}</p> : null}
              {preview ? (
                <>
                  <div className="swatch-inline">
                    {preview.palette.map((color) => (
                      <span key={color} title={color} style={{ background: color }} />
                    ))}
                  </div>
                  {preview.warnings.length > 0 ? (
                    <ul className="note-list note-list--warn">
                      {preview.warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                      ))}
                    </ul>
                  ) : null}
                </>
              ) : null}
              {source ? (
                <div className="modal-actions">
                  <Button variant="secondary" onClick={() => void trace(source, options)} disabled={busy}>
                    <Icon name="refresh" /> 重新描摹
                  </Button>
                  <Button variant="gold" onClick={apply} disabled={busy || !preview || preview.objects.length === 0}>
                    <Icon name="check" /> 应用 {preview ? `${preview.objects.length} 个对象` : ''}
                  </Button>
                </div>
              ) : null}
            </Panel>
          </section>
        </div>

        <footer className="modal-foot">
          <span className="muted small">处理全部在本机完成；应用后原始图片与矢量对象都会写入项目。</span>
          <Button variant="ghost" onClick={onClose}>取消</Button>
        </footer>
      </div>
    </div>
  );
}
