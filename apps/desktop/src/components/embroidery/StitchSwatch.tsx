import { useId } from 'react';
import type { EmbroideryObject } from '@aemb/core';

/** A fixed 16 × 5 mm sample, independent of digitization and export. */
export function StitchSwatch({ object, color }: { object: EmbroideryObject; color: string }) {
  const pattern = useId();
  const p = object.parameters;
  const running = object.stitchType === 'running' || object.stitchType === 'bean';
  const satin = object.stitchType === 'satin';
  const spacing = running ? p.runningStitchLengthMm : satin ? p.satinSpacingMm : p.densityMm;
  const angle = running ? 0 : p.angleDeg;
  const step = Math.max(0.1, spacing);
  const title = running ? '针长 ' + spacing + ' mm' : '行距 ' + spacing + ' mm · ' + angle + '°';
  const lean = 3 * Math.tan((p.satinLeanDeg ?? 0) * Math.PI / 180);
  return (
    <figure className="stitch-swatch" data-testid="stitch-swatch">
      <svg viewBox="0 0 16 5" role="img" aria-label={'参数示意 · ' + title}>
        <defs>
          <pattern id={pattern} patternUnits="userSpaceOnUse" width={running ? step : satin ? 5 : 4}
            height={running ? 5 : satin ? 2 * step : step} patternTransform={'rotate(' + angle + ' 8 2.5)'}>
            <path d={running ? 'M0.06 2.5H' + (step - 0.06)
              : satin ? 'M' + (1 - lean / 2) + ' 0L' + (4 + lean / 2) + ' ' + step + 'L' + (1 - lean / 2) + ' ' + step * 2
              : 'M0 ' + step / 2 + 'h4'} fill="none" stroke={color}
              strokeWidth={object.stitchType === 'bean' ? 0.38 : 0.19} />
          </pattern>
        </defs>
        <rect width="16" height="5" fill={'url(#' + pattern + ')'} />
      </svg>
      <figcaption><span>参数示意</span><strong>{title}</strong></figcaption>
    </figure>
  );
}
