import type { ReactNode } from 'react';
import { fitImageToCanvas, type CanvasSettings } from '@aemb/core';
import type { Placement } from '../../application/Motif';
import type { ImageSourcePayload, ImportImageResult } from '../../shared/contracts';

// Reserve the same opening even on tabs that don't draw the decorative frame.
export function PreviewCanvas({ canvas, full, round, children }: {
  canvas: CanvasSettings; full: boolean; round?: boolean; children: ReactNode;
}) {
  return !full && canvas.widthMm === canvas.heightMm
    ? <div className={round ? 'sample-frame sample-hoop' : 'sample-frame'}>{children}</div>
    : <>{children}</>;
}

export function placementTransform(p?: Placement) {
  return p && `translate(${p.dx} ${p.dy}) rotate(${p.angle}) scale(${p.scale})`;
}

// The raster worker rounds the crop and may downsample before tracing. Map
// the original pixels to exactly those millimetres in both comparison modes.
export function OriginalLayer({ canvas, source, trace, placement, alt, testId }: {
  canvas: CanvasSettings; source: ImageSourcePayload; trace: ImportImageResult;
  placement?: Placement; alt: string; testId?: string;
}) {
  const { widthMm: width, heightMm: height } = canvas;
  const { options, croppedWidthPx, croppedHeightPx } = trace;
  const w = trace.analysis?.width ?? croppedWidthPx;
  const h = trace.analysis?.height ?? croppedHeightPx;
  const scale = fitImageToCanvas(w, h, width, height, options.marginMm).mmPerPixel * options.scalePercent / 100;
  const cropX = Math.min(source.widthPx - 1, Math.round(options.crop.x * source.widthPx));
  const cropY = Math.min(source.heightPx - 1, Math.round(options.crop.y * source.heightPx));
  return <g transform={placementTransform(placement)}>
    <svg x={(width-w*scale)/2} y={(height-h*scale)/2} width={w*scale} height={h*scale}
      viewBox={[cropX, cropY, croppedWidthPx, croppedHeightPx].join(' ')}
      preserveAspectRatio="none" overflow="hidden">
      <foreignObject width={source.widthPx} height={source.heightPx}>
        <img width={source.widthPx} height={source.heightPx} alt={alt} data-testid={testId}
          src={'data:'+source.mime+';base64,'+source.dataBase64}/>
      </foreignObject>
    </svg>
  </g>;
}
