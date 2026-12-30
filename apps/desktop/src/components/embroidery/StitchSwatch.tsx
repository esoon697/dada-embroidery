import { useId } from 'react';
import { DEFAULT_OUTLINE_WIDTH_MM, isOutlineStitch, type EmbroideryObject } from '@aemb/core';

/** A 16 mm sample with room for wide decorative outlines. */
export function StitchSwatch({ object, color }: { object: EmbroideryObject; color: string }) {
  const pattern = useId();
  const p = object.parameters;
  const running = isOutlineStitch(object.stitchType);
  const satin = object.stitchType === 'satin';
  const spacing = running ? p.runningStitchLengthMm : satin ? p.satinSpacingMm : p.densityMm;
  const angle = running ? 0 : p.angleDeg;
  const step = Math.max(0.1, spacing);
  const width = p.outlineWidthMm ?? DEFAULT_OUTLINE_WIDTH_MM;
  const wide = ['zigzag', 'blanket', 'stem'].includes(object.stitchType);
  const title = running ? '针距 ' + spacing + ' mm' + (wide ? ' · 宽 ' + width + ' mm' : '')
    : '行距 ' + spacing + ' mm · ' + angle + '°';
  const height = wide ? Math.max(5, width + 1) : 5;
  const low = (height + width) / 2;
  const high = (height - width) / 2;
  const repeat = object.stitchType === 'sculpture' ? 2 * step : step;
  const outline = () => {
    switch (object.stitchType) {
      case 'zigzag': return `M0 ${height / 2} L${step / 4} ${low} L${step * 0.75} ${high} L${step} ${height / 2}`;
      case 'blanket': return `M0 ${high}H${step} M${step / 2} ${high}V${low}`;
      case 'stem': return `M0 ${low}L${step / 2} ${high}L${2 * step} ${low} M${-step / 2} ${high}L${step} ${low}`;
      case 'sculpture': return `M0 2.5H${repeat} M0 2.38H${step} M0 2.62H${step}`;
      default: return 'M0.06 2.5H' + (step - 0.06);
    }
  };
  const lean = 3 * Math.tan((p.satinLeanDeg ?? 0) * Math.PI / 180);
  return (
    <figure className="stitch-swatch" data-testid="stitch-swatch">
      <svg viewBox={`0 0 16 ${height}`} role="img" aria-label={'参数示意 · ' + title}>
        <defs>
          <pattern id={pattern} patternUnits="userSpaceOnUse" width={running ? repeat : satin ? 5 : 4}
            height={running ? height : satin ? 2 * step : step} patternTransform={'rotate(' + angle + ' 8 2.5)'}>
            <path d={running ? outline()
              : satin ? 'M' + (1 - lean / 2) + ' 0L' + (4 + lean / 2) + ' ' + step + 'L' + (1 - lean / 2) + ' ' + step * 2
              : 'M0 ' + step / 2 + 'h4'} fill="none" stroke={color}
              strokeWidth={object.stitchType === 'bean' ? 0.38 : object.stitchType === 'doubleRun' ? 0.3 : 0.19} />
          </pattern>
        </defs>
        <rect width="16" height={height} fill={'url(#' + pattern + ')'} />
      </svg>
      <figcaption><span>参数示意</span><strong>{title}</strong></figcaption>
    </figure>
  );
}
