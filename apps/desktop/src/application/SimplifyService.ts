import { applySimplify, computeStitchMetrics, digitize, type SimplifyOptions } from '@aemb/core';
import type { SimplifyMetrics, SimplifyPreviewPayload, SimplifyPreviewResult } from '../shared/contracts';

function metricsFor(
  stitches: readonly import('@aemb/core').Stitch[],
  colorBlocks: readonly import('@aemb/core').ColorBlock[],
  warnings: string[],
  objectCount: number,
  threadCount: number,
): SimplifyMetrics {
  const unified = computeStitchMetrics(stitches, colorBlocks);
  return {
    stitchCount: unified.total,
    normalStitches: unified.normal,
    trimCount: unified.trimCount,
    colorChanges: unified.colorChanges,
    colorBlocks: unified.colorBlocks,
    estimatedSeconds: Math.round(unified.estimatedSeconds * 10) / 10,
    objectCount,
    threadCount,
    warnings,
  };
}

/** Pure simplify preview shared by Electron and browser hosts. */
export function buildSimplifyPreview(payload: SimplifyPreviewPayload): SimplifyPreviewResult {
  if (!payload?.design || !payload?.embroidery) throw new Error('简化预览缺少设计或刺绣数据。');
  const options: Partial<SimplifyOptions> = payload.options ?? {};
  const simplified = applySimplify(payload.design, payload.embroidery, options);
  const beforeRun = digitize({ design: payload.design, embroidery: payload.embroidery });
  const afterRun = digitize({ design: simplified.design, embroidery: simplified.embroidery });
  return {
    design: simplified.design,
    embroidery: simplified.embroidery,
    summary: simplified.summary,
    before: metricsFor(
      beforeRun.stitches,
      beforeRun.colorBlocks,
      beforeRun.warnings,
      payload.design.objects.length,
      payload.embroidery.threadPalette.length,
    ),
    after: metricsFor(
      afterRun.stitches,
      afterRun.colorBlocks,
      afterRun.warnings,
      simplified.design.objects.length,
      simplified.embroidery.threadPalette.length,
    ),
  };
}
