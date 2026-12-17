import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { objectBounds } from '@aemb/core';
import type { ImageTraceOptions, ImportImageResult } from '../shared/contracts';
import { useWorkspace } from '../state/workspace';
import { Button, NumberField, Toggle } from './Controls';
import { Icon } from './Icons';
import { ringsToPathD } from '../lib/format';

type PreviewSourceMode = 'traced' | 'original';
type PreviewStyle = 'shape' | 'photo';

function unionBounds(objects: ImportImageResult['objects']): { width: number; height: number } | null {
  if (objects.length === 0) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const object of objects) {
    const bounds = objectBounds(object);
    minX = Math.min(minX, bounds.minX);
    minY = Math.min(minY, bounds.minY);
    maxX = Math.max(maxX, bounds.maxX);
    maxY = Math.max(maxY, bounds.maxY);
  }
  return { width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
}

/**
 * Preprocessing dialog for bitmap imports. Mirrors ZigZag's "描摹图像" step:
 * choose colour count / width / detail / speck filtering, inspect traced vs
 * original preview with a photo underlay, then "置入" to commit directly to canvas.
 */
export function ImageTraceModal(): JSX.Element | null {
  const workspace = useWorkspace();
  const { actions, pendingImageImport, project } = workspace;
  const pending = pendingImageImport;
  const [options, setOptions] = useState<ImageTraceOptions>(() => ({
    ...(pending?.options ?? {
      maxColors: 8,
      removeBackground: true,
      backgroundTolerance: 18,
      crop: { x: 0, y: 0, width: 1, height: 1 },
      marginMm: 5,
      scalePercent: 100,
      detail: 60,
      ignoreSpecksMm: 1,
      useBrotherColors: false,
      thinLinesToStitches: false,
    }),
  }));
  const [autoColors, setAutoColors] = useState(true);
  const [previewSourceMode, setPreviewSourceMode] = useState<PreviewSourceMode>('traced');
  const [previewStyle, setPreviewStyle] = useState<PreviewStyle>('shape');
  const [result, setResult] = useState<ImportImageResult | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  // A new picked image starts a new preprocessing session.
  useEffect(() => {
    if (!pending) return;
    requestRef.current += 1;
    setOptions({
      ...pending.options,
      crop: { ...pending.options.crop },
    });
    setAutoColors(true);
    setPreviewSourceMode('traced');
    setPreviewStyle('shape');
    setResult(null);
    setError(null);
    setBusy(true);
  }, [pending?.source.dataBase64]);

  useEffect(() => {
    if (!pending) return undefined;
    const request = ++requestRef.current;
    setBusy(true);
    setError(null);
    const timer = window.setTimeout(() => {
      void actions
        .previewImageTrace(options)
        .then((next) => {
          if (request !== requestRef.current) return;
          setResult(next);
          setBusy(false);
        })
        .catch((err) => {
          if (request !== requestRef.current) return;
          setError((err as Error).message);
          setBusy(false);
        });
    }, 140);
    return () => window.clearTimeout(timer);
  }, [actions, options, pending]);

  const cancel = useCallback(() => {
    requestRef.current += 1;
    actions.cancelImageTrace();
  }, [actions]);

  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [cancel]);

  const dimensions = useMemo(() => (result ? unionBounds(result.objects) : null), [result]);
  const previewWidth = dimensions ? Math.round(dimensions.width * 10) / 10 : 0;
  const originalUrl = pending ? `data:${pending.source.mime};base64,${pending.source.dataBase64}` : '';
  const objects = result?.objects ?? [];

  const update = (patch: Partial<ImageTraceOptions>): void => {
    setOptions((prev) => ({ ...prev, ...patch }));
  };

  const changeWidth = (nextWidth: number): void => {
    if (!dimensions || dimensions.width <= 0) return;
    const factor = Math.max(0.1, Math.min(1, options.scalePercent / 100));
    const baseWidth = dimensions.width / factor;
    const nextScale = Math.max(10, Math.min(100, Math.round((nextWidth / baseWidth) * 1000) / 10));
    update({ scalePercent: nextScale });
  };

  if (!pending) return null;

  const canPlace = Boolean(result && result.objects.length > 0) && !busy && !error;
  const colorCount = result?.palette.length ?? 0;
  const shapeCount = result?.objects.length ?? 0;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) cancel();
      }}
    >
      <section className="modal trace-modal" role="dialog" aria-modal="true" aria-label="描摹图像" data-testid="image-trace-modal">
        <header className="modal-head trace-modal-head">
          <div>
            <span className="studio-kicker">图片预处理 · 先描摹，再置入</span>
            <h3>描摹图像</h3>
            <p>普通位图会先在这里去背景、分色与描摹；确认预览后点击“置入”直接进入画布，原图与参数继续保留在“素材”里。</p>
          </div>
          <button type="button" className="icon-btn" onClick={cancel} aria-label="关闭描摹图像">
            <Icon name="cross" />
          </button>
        </header>

        <div className="modal-body trace-layout">
          <div className="trace-preview-column">
            <div className="trace-preview-toolbar">
              <div className="trace-segmented" role="tablist" aria-label="预览内容">
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewSourceMode === 'traced'}
                  className={previewSourceMode === 'traced' ? 'is-active' : ''}
                  onClick={() => setPreviewSourceMode('traced')}
                >
                  已描摹
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewSourceMode === 'original'}
                  className={previewSourceMode === 'original' ? 'is-active' : ''}
                  onClick={() => setPreviewSourceMode('original')}
                >
                  原始
                </button>
              </div>
              <div className="trace-segmented" role="tablist" aria-label="描摹显示样式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewStyle === 'shape'}
                  className={previewStyle === 'shape' ? 'is-active' : ''}
                  disabled={previewSourceMode === 'original'}
                  onClick={() => setPreviewStyle('shape')}
                >
                  形状
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewStyle === 'photo'}
                  className={previewStyle === 'photo' ? 'is-active' : ''}
                  disabled={previewSourceMode === 'original'}
                  onClick={() => setPreviewStyle('photo')}
                >
                  照片
                </button>
              </div>
            </div>

            <div className="trace-preview-frame">
              {previewSourceMode === 'original' ? (
                <img className="trace-preview-photo" src={originalUrl} alt={pending.source.fileName} />
              ) : (
                <>
                  {previewStyle === 'photo' ? (
                    <img className="trace-preview-photo trace-preview-photo--underlay" src={originalUrl} alt="" aria-hidden />
                  ) : null}
                  <svg
                    className={previewStyle === 'photo' ? 'trace-preview-svg is-over-photo' : 'trace-preview-svg'}
                    viewBox={`0 0 ${project.design.canvas.widthMm} ${project.design.canvas.heightMm}`}
                    role="img"
                    aria-label="已描摹预览"
                  >
                    <rect x={0} y={0} width={project.design.canvas.widthMm} height={project.design.canvas.heightMm} className="canvas-fabric" />
                    {objects.map((object) => (
                      <path
                        key={object.id}
                        d={ringsToPathD(object.rings)}
                        fill={object.fillColor}
                        fillRule="evenodd"
                        stroke="rgba(255,255,255,0.16)"
                        strokeWidth={0.1}
                      />
                    ))}
                  </svg>
                </>
              )}
              {busy ? (
                <div className="trace-preview-busy" role="status">
                  <span className="studio-spinner" /> 正在更新描摹…
                </div>
              ) : null}
            </div>

            <div className="trace-preview-summary">
              <div className="trace-preview-counts">
                <strong>{colorCount} 种颜色</strong>
                <span>·</span>
                <strong>{shapeCount} 个形状</strong>
                <span>· 扁平标志</span>
                {previewWidth > 0 ? <span>· 宽 {previewWidth.toFixed(1)} mm</span> : null}
              </div>
              <div className="trace-palette-row" aria-label="描摹色板">
                {(result?.palette ?? []).map((color, index) => (
                  <span key={`${color}-${index}`} className="trace-palette-dot" style={{ background: color }} title={color} />
                ))}
              </div>
            </div>
            {error ? <p className="inline-error" role="alert">{error}</p> : null}
            {!error && result && result.warnings.length > 0 && !busy ? (
              <p className="muted small trace-warning-line">{result.warnings[result.warnings.length - 1]}</p>
            ) : null}
          </div>

          <div className="trace-settings">
            <div className="trace-setting-row">
              <label className="trace-setting-label" htmlFor="trace-color-mode">颜色</label>
              <select
                id="trace-color-mode"
                className="input select trace-color-select"
                value={autoColors ? 'auto' : String(options.maxColors)}
                onChange={(event) => {
                  if (event.target.value === 'auto') {
                    setAutoColors(true);
                    update({ maxColors: 8 });
                  } else {
                    setAutoColors(false);
                    update({ maxColors: Number(event.target.value) });
                  }
                }}
              >
                <option value="auto">自动（最多 8 色）</option>
                {[2, 3, 4, 5, 6, 7, 8, 10, 12, 16].map((count) => (
                  <option key={count} value={count}>{count} 色</option>
                ))}
              </select>
            </div>

            <div className="trace-setting-row">
              <span className="trace-setting-label">宽度</span>
              <div className="trace-width-field">
                <NumberField
                  label=""
                  value={previewWidth || Math.max(1, project.design.canvas.widthMm - options.marginMm * 2)}
                  min={1}
                  max={500}
                  step={1}
                  unit="mm"
                  onChange={changeWidth}
                  disabled={!dimensions || busy}
                />
                <small className="muted">mm</small>
                {dimensions ? <small className="muted">高 {dimensions.height.toFixed(1)} mm</small> : null}
              </div>
            </div>

            <div className="trace-setting-row trace-setting-row--stack">
              <span className="trace-setting-label">细节</span>
              <input
                className="trace-detail-range"
                type="range"
                min={0}
                max={100}
                step={1}
                value={options.detail ?? 60}
                onChange={(event) => update({ detail: Number(event.target.value) })}
                aria-label="细节"
              />
              <small className="muted">{options.detail ?? 60}% · 越高保留轮廓点越多</small>
            </div>

            <div className="trace-setting-row trace-setting-row--stack">
              <span className="trace-setting-label">忽略杂点</span>
              <NumberField
                label=""
                value={options.ignoreSpecksMm ?? 1}
                min={0}
                max={20}
                step={0.5}
                unit="mm"
                onChange={(value) => update({ ignoreSpecksMm: value })}
              />
              <small className="muted">最长边小于该值的碎块不会出现在描摹结果中</small>
            </div>

            <div className="trace-checkboxes">
              <Toggle
                checked={options.removeBackground}
                onChange={(value) => update({ removeBackground: value })}
                label="去除白色背景"
              />
              <Toggle
                checked={options.useBrotherColors === true}
                onChange={(value) => update({ useBrotherColors: value })}
                label="使用 Brother 绣线颜色"
              />
              <Toggle
                checked={options.thinLinesToStitches === true}
                onChange={(value) => update({ thinLinesToStitches: value })}
                label="细线绣成线条"
              />
            </div>
            <p className="muted small trace-tip">
              扁平标志的描摹效果较好：少量纯色、边缘清晰。照片会被色调整理成色块；细线开启后会保留更多小区域并默认建议平针。
            </p>
          </div>
        </div>

        <footer className="modal-foot trace-modal-foot">
          <span className="muted small">置入后会直接加入当前画布并选中；“素材”里仍保留原图与参数，可继续微调。</span>
          <Button variant="ghost" onClick={cancel}>取消</Button>
          <Button
            variant="gold"
            disabled={!canPlace}
            onClick={() => {
              if (result) actions.placeImageTrace(result, result.options ?? options);
            }}
          >
            <Icon name="check" /> 置入
          </Button>
        </footer>
      </section>
    </div>
  );
}
