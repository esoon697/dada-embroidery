import { useEffect, useState } from 'react';
import { openRingsToPathD, ringsToPathD, formatNumber } from '../../lib/format';
import type { ArtworkSource } from '../../state/artworkTypes';
import { Badge, Button, Segmented } from '../Controls';
import { Icon } from '../Icons';
import { previewUrlOfSource } from '../../state/artworkTypes';

export type SourceViewMode = 'result' | 'original' | 'compare';

function SourceGlyph({ source }: { source: ArtworkSource }): JSX.Element {
  const src = previewUrlOfSource(source);
  if (source.image) {
    return <Icon name="image" size={16} />;
  }
  if (source.kind === 'ai') return <Icon name="sparkles" size={16} />;
  if (source.kind === 'svg') return <Icon name="pen" size={16} />;
  if (source.kind === 'reference') return <Icon name="pin" size={16} />;
  return <Icon name="layers" size={16} />;
}

export function sourceThumbnailUrl(source: ArtworkSource): string | null {
  return previewUrlOfSource(source);
}

export function ArtworkSourceCanvas({
  source,
  canvasWidthMm,
  canvasHeightMm,
  viewMode,
  onViewModeChange,
}: {
  source: ArtworkSource;
  canvasWidthMm: number;
  canvasHeightMm: number;
  viewMode: SourceViewMode;
  onViewModeChange: (mode: SourceViewMode) => void;
}): JSX.Element {
  const [showSplit, setShowSplit] = useState(true);
  const [machineView, setMachineView] = useState<'raw' | 'converted'>('raw');
  const hasRasterOriginal = Boolean(source.image) && source.role !== 'reference';
  const hasResult = Boolean(source.candidate && source.candidate.objects.length > 0);
  const isMachineSource = Boolean(source.machineDocumentId && source.machinePreviewSvg);
  const hasMachineCandidate = isMachineSource && hasResult;
  const effectiveMode: SourceViewMode = source.role === 'reference' || !hasRasterOriginal
    ? 'result'
    : viewMode === 'compare' && !hasRasterOriginal
      ? 'result'
      : viewMode;

  useEffect(() => {
    setShowSplit(true);
  }, [source.id]);

  useEffect(() => {
    setMachineView(source.candidate ? 'converted' : 'raw');
  }, [source.id, source.candidate?.digest]);

  const candidate = source.candidate;
  const originalUrl = source.image ? `data:${source.image.mime};base64,${source.image.dataBase64}` : null;
  const machineRawUrl = source.machinePreviewSvg
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source.machinePreviewSvg)}`
    : null;
  const objects = candidate?.objects ?? [];
  const renderPathElements = objects.map((object) => (
    <path
      key={object.id}
      d={object.openContours ? openRingsToPathD(object.rings) : ringsToPathD(object.rings)}
      fill={object.openContours ? 'none' : object.fillColor}
      fillRule="evenodd"
      stroke={object.openContours ? object.fillColor : 'rgba(255,255,255,0.14)'}
      strokeWidth={object.openContours ? 0.42 : 0.12}
      strokeLinecap={object.openContours ? 'round' : undefined}
      strokeLinejoin={object.openContours ? 'round' : undefined}
    />
  ));

  return (
    <div className="studio-source-canvas-wrap">
      <div className="studio-source-bar">
        <div className="button-row">
          <Badge tone={source.role === 'reference' ? 'neutral' : source.status === 'error' ? 'fail' : source.status === 'processing' ? 'warn' : 'info'}>
            {source.role === 'reference'
              ? '参考图 · 不进入制版'
              : source.status === 'processing'
                ? '候选计算中'
                : source.status === 'error'
                  ? '素材处理失败'
                  : isMachineSource
                    ? hasMachineCandidate
                      ? `原始针迹已保存 · 候选 ${formatNumber(objects.length)} 对象`
                      : '原始针迹 · 待转换为对象'
                    : candidate
                      ? `候选 · ${formatNumber(objects.length)} 对象 · ${formatNumber(candidate.palette.length)} 色`
                      : '尚无候选'}
          </Badge>
          {hasRasterOriginal && hasResult ? (
            <Segmented<SourceViewMode>
              value={effectiveMode}
              options={[
                { value: 'result', label: '结果' },
                { value: 'original', label: '原图' },
                { value: 'compare', label: '对比' },
              ]}
              onChange={onViewModeChange}
              ariaLabel="候选预览模式"
            />
          ) : null}
          {hasMachineCandidate ? (
            <Segmented<'raw' | 'converted'>
              value={machineView}
              options={[
                { value: 'raw', label: '原始针迹' },
                { value: 'converted', label: '转换对象' },
              ]}
              onChange={setMachineView}
              ariaLabel="机器原始针迹与转换对象预览"
            />
          ) : null}
        </div>
        <div className="button-row">
          {hasRasterOriginal && hasResult && effectiveMode === 'compare' ? (
            <Button size="sm" variant="ghost" onClick={() => setShowSplit((value) => !value)}>
              {showSplit ? '并排查看' : '分割对比'}
            </Button>
          ) : null}
          <span className="muted small">
            {isMachineSource
              ? hasMachineCandidate && machineView === 'converted'
                ? '转换后的可编辑对象预览'
                : '原始机器针迹预览（未转换为对象）'
              : effectiveMode === 'compare' && showSplit
                ? '左原图 / 右矢量候选'
                : effectiveMode === 'compare'
                  ? '左右并排'
                  : effectiveMode === 'original'
                    ? '原始位图修订'
                    : source.role === 'reference'
                      ? '参考图画面'
                      : '矢量化结果预览'}
          </span>
        </div>
      </div>

      <div className="studio-source-stage">
        {isMachineSource ? (
          hasMachineCandidate && machineView === 'converted' ? (
            <svg viewBox={`0 0 ${canvasWidthMm} ${canvasHeightMm}`} className="studio-source-svg" role="img" aria-label="机器文件转换对象预览">
              <rect x={0} y={0} width={canvasWidthMm} height={canvasHeightMm} className="canvas-fabric" />
              {renderPathElements}
            </svg>
          ) : machineRawUrl ? (
            <img className="studio-source-image" src={machineRawUrl} alt={`${source.name} 原始针迹`} />
          ) : (
            <div className="studio-empty">
              <Icon name="layers" size={32} />
              <h3>原始针迹预览不可用</h3>
              <p>原始机器文档仍保存在项目中；转换对象前请检查素材记录。</p>
            </div>
          )
        ) : source.role === 'reference' || (!hasResult && !hasRasterOriginal) ? (
          originalUrl ? (
            <img className="studio-source-image" src={originalUrl} alt={source.name} />
          ) : (
            <div className="studio-empty">
              <Icon name={source.kind === 'ai' ? 'sparkles' : 'image'} size={32} />
              <h3>{source.kind === 'ai' ? '在右侧对话框里描述图案' : '候选尚未生成'}</h3>
              <p>
                {source.status === 'error'
                  ? source.error ?? '素材处理失败，请调整参数后重试。'
                  : source.status === 'processing'
                    ? '正在计算候选与预览，完成后画布会自动更新；预览最新前“采用”保持锁定。'
                    : '选择素材或调整右侧参数后，这里会显示预览。'}
              </p>
            </div>
          )
        ) : effectiveMode === 'compare' && showSplit && originalUrl ? (
          <div className="studio-compare-grid">
            <div className="studio-compare-pane">
              <span className="studio-pane-label">原图</span>
              <svg viewBox={`0 0 ${canvasWidthMm} ${canvasHeightMm}`} className="studio-source-svg" role="img" aria-label="原图预览">
                <rect x={0} y={0} width={canvasWidthMm} height={canvasHeightMm} className="canvas-fabric" />
                <image href={originalUrl} x={0} y={0} width={canvasWidthMm} height={canvasHeightMm} preserveAspectRatio="xMidYMid meet" opacity={0.92} />
              </svg>
            </div>
            <div className="studio-compare-pane">
              <span className="studio-pane-label">矢量候选</span>
              <svg viewBox={`0 0 ${canvasWidthMm} ${canvasHeightMm}`} className="studio-source-svg" role="img" aria-label="矢量候选预览">
                <rect x={0} y={0} width={canvasWidthMm} height={canvasHeightMm} className="canvas-fabric" />
                {renderPathElements}
              </svg>
            </div>
          </div>
        ) : effectiveMode === 'compare' && originalUrl ? (
          <svg viewBox={`0 0 ${canvasWidthMm} ${canvasHeightMm}`} className="studio-source-svg" role="img" aria-label="原图与矢量候选对比">
            <defs>
              <clipPath id="source-compare-left">
                <rect x={0} y={0} width={canvasWidthMm / 2} height={canvasHeightMm} />
              </clipPath>
            </defs>
            <rect x={0} y={0} width={canvasWidthMm} height={canvasHeightMm} className="canvas-fabric" />
            <g clipPath="url(#source-compare-left)">
              <image href={originalUrl} x={0} y={0} width={canvasWidthMm} height={canvasHeightMm} preserveAspectRatio="xMidYMid meet" opacity={0.95} />
            </g>
            <g>
              {renderPathElements}
            </g>
            <line x1={canvasWidthMm / 2} y1={0} x2={canvasWidthMm / 2} y2={canvasHeightMm} stroke="rgba(232,177,90,0.95)" strokeWidth={0.35} />
            <rect x={canvasWidthMm / 2 - 12} y={canvasHeightMm / 2 - 4} width={24} height={8} rx={4} fill="rgba(15,19,25,0.9)" stroke="rgba(232,177,90,0.5)" strokeWidth={0.2} />
            <text x={canvasWidthMm / 2} y={canvasHeightMm / 2 + 1.2} textAnchor="middle" fontSize={2.8} fill="#f3c877">对比</text>
          </svg>
        ) : effectiveMode === 'original' && originalUrl ? (
          <img className="studio-source-image" src={originalUrl} alt={source.name} />
        ) : (
          <svg viewBox={`0 0 ${canvasWidthMm} ${canvasHeightMm}`} className="studio-source-svg" role="img" aria-label="矢量候选预览">
            <rect x={0} y={0} width={canvasWidthMm} height={canvasHeightMm} className="canvas-fabric" />
            {renderPathElements}
          </svg>
        )}

        {source.status === 'processing' ? (
          <div className="studio-busy-overlay" role="status">
            <span className="studio-spinner" />
            <span>正在重新计算候选…采用按钮已锁定</span>
          </div>
        ) : null}
      </div>

      {source.role === 'production' && candidate && candidate.warnings.length > 0 ? (
        <div className="studio-warning-strip">
          <Icon name="alert" size={14} />
          <span>{candidate.warnings.slice(0, 2).join('；')}{candidate.warnings.length > 2 ? `（另有 ${candidate.warnings.length - 2} 条）` : ''}</span>
        </div>
      ) : null}
      {source.role === 'reference' ? (
        <div className="studio-warning-strip studio-warning-strip--muted">
          <Icon name="info" size={14} />
          <span>参考图仅用于画面对照，不会参与描摹、采用或制版。</span>
        </div>
      ) : null}
    </div>
  );
}

export { SourceGlyph };
