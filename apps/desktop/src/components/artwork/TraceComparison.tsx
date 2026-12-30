import { useId, useMemo, useState } from 'react';
import { fitImageToCanvas, type ProjectSnapshot } from '@aemb/core';
import type { ImageSourcePayload, ImportImageResult } from '../../shared/contracts';
import { createOverlayRenderer } from '../../lib/stitchOverlay';
import { Fabric, ThreadLayer } from '../StitchSurface';

// Both halves share the embroidery canvas in mm. Use the actual rounded crop
// and working dimensions so even a scaled, off-centre crop stays registered.
export function TraceComparison({ project, source, trace, linen }: {
  project: ProjectSnapshot;
  source: ImageSourcePayload;
  trace: ImportImageResult;
  linen: boolean;
}) {
  const clip = useId().replaceAll(':', '') + '-source';
  const [split, setSplit] = useState(50);
  const [zoom, setZoom] = useState(1);
  const [focus, setFocus] = useState({ x: 0.5, y: 0.5 });
  const { widthMm: width, heightMm: height } = project.design.canvas;
  const { options, croppedWidthPx, croppedHeightPx } = trace;
  const w = trace.analysis?.width ?? croppedWidthPx;
  const h = trace.analysis?.height ?? croppedHeightPx;
  const scale = fitImageToCanvas(w, h, width, height, options.marginMm).mmPerPixel * options.scalePercent / 100;
  const cropX = Math.min(source.widthPx - 1, Math.round(options.crop.x * source.widthPx));
  const cropY = Math.min(source.heightPx - 1, Math.round(options.crop.y * source.heightPx));
  const overlay = useMemo(() => createOverlayRenderer(project, 'thread')({points:false}), [project]);
  const start = (f: number) => Math.max(0, Math.min(1 - 1 / zoom, f - 0.5 / zoom));
  const x = width * start(focus.x), y = height * start(focus.y);
  const divider = x + split * width / (100 * zoom);
  return <div className="trace-comparison">
    <div className="creation-preview">
      <svg className="sample-surface" aria-label="原图和实际针迹对照" data-testid="trace-comparison"
        style={{width: 'min(100cqw, ' + (100 * width / height) + 'cqh)', height:'auto', aspectRatio:width / height}}
        viewBox={[x, y, width / zoom, height / zoom].join(' ')}
        onClick={event => {
          const matrix = event.currentTarget.getScreenCTM();
          if (!matrix) return;
          const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
          if (p.x < 0 || p.y < 0 || p.x > width || p.y > height) return;
          setFocus({ x:p.x/width, y:p.y/height });
          if (zoom === 1) setZoom(2);
        }}>
        <defs>
          <clipPath id={clip}><rect width={divider} height={height}/></clipPath>
        </defs>
        <Fabric width={width} height={height} linen={linen}/>
        <ThreadLayer blocks={overlay.blocks} project={project}/>
        <g clipPath={'url(#' + clip + ')'}>
          <rect width={width} height={height} fill="var(--linen)"/>
          <svg x={(width-w*scale)/2} y={(height-h*scale)/2} width={w*scale} height={h*scale}
            viewBox={[cropX, cropY, croppedWidthPx, croppedHeightPx].join(' ')}
            preserveAspectRatio="none" overflow="hidden">
            <image width={source.widthPx} height={source.heightPx}
              href={'data:' + source.mime + ';base64,' + source.dataBase64}/>
          </svg>
        </g>
        {split > 0 && split < 100 && <line x1={divider} x2={divider} y1={0} y2={height}
          vectorEffect="non-scaling-stroke" stroke="var(--gold-strong)" strokeWidth={2}/>}
      </svg>
    </div>
    <div className="trace-comparison-controls">
      原图
      <input type="range" min="0" max="100" value={split} aria-label="原图显示比例"
        onChange={event => setSplit(Number(event.target.value))}/>
      绣效
      <div className="segmented" role="group" aria-label="对照倍率">
        {[1,2,4,8].map(n => <button key={n} type="button" className={'segmented-item' + (zoom===n?' is-active':'')}
          aria-pressed={zoom===n} onClick={() => {setZoom(n); if (n===1) setFocus({x:0.5, y:0.5});}}>
          {n===1?'全图':n+'×'}
        </button>)}
      </div>
    </div>
    <small>点击画面定位细节，拖动滑杆对照原图与针迹。</small>
  </div>;
}
