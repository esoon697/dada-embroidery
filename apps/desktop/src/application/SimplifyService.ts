import {
  applySimplify,
  computeStitchMetrics,
  type CanonicalStitchPlan,
  type ColorBlock,
  type DesignDocument,
  type EmbroideryDocument,
  type SimplifyOptions,
} from '@aemb/core';
import type { SimplifyMetrics, SimplifyPreviewPayload, SimplifyPreviewResult } from '../shared/contracts';

export type SimplifyMeasureInput = {
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  colorBlocks?: readonly ColorBlock[];
};

/** Host-supplied measurement callback (Rust engine in Electron, dev adapter in browser preview). */
export type SimplifyMeasure = (input: SimplifyMeasureInput) => Promise<SimplifyMetrics> | SimplifyMetrics;

function roundOne(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Derive neutral preview metrics from a canonical engine plan. */
export function metricsFromPlan(
  plan: Pick<CanonicalStitchPlan, 'stitches' | 'colorBlocks' | 'diagnostics'>,
  objectCount: number,
  threadCount: number,
): SimplifyMetrics {
  const unified = computeStitchMetrics(plan.stitches, plan.colorBlocks);
  return {
    stitchCount: unified.total,
    normalStitches: unified.normal,
    trimCount: unified.trimCount,
    colorChanges: unified.colorChanges,
    colorBlocks: unified.colorBlocks,
    estimatedSeconds: roundOne(unified.estimatedSeconds),
    objectCount,
    threadCount,
    warnings: plan.diagnostics
      .filter((diagnostic) => diagnostic.severity !== 'info')
      .map((diagnostic) => diagnostic.message),
  };
}

/** Derive metrics from a legacy run result without invoking any engine. */
export function metricsFromRun(
  run: {
    stitches: readonly import('@aemb/core').Stitch[];
    colorBlocks: readonly ColorBlock[];
    warnings?: readonly string[];
  },
  objectCount: number,
  threadCount: number,
): SimplifyMetrics {
  const unified = computeStitchMetrics(run.stitches, run.colorBlocks);
  return {
    stitchCount: unified.total,
    normalStitches: unified.normal,
    trimCount: unified.trimCount,
    colorChanges: unified.colorChanges,
    colorBlocks: unified.colorBlocks,
    estimatedSeconds: roundOne(unified.estimatedSeconds),
    objectCount,
    threadCount,
    warnings: [...(run.warnings ?? [])],
  };
}

/**
 * Pure simplify preview shared by Electron and browser hosts.
 * It applies only the neutral design simplification and delegates before/after
 * measurement to the host callback; it never imports or invokes Builtin digitize.
 */
export async function buildSimplifyPreview(
  payload: SimplifyPreviewPayload,
  measure: SimplifyMeasure,
): Promise<SimplifyPreviewResult> {
  if (!payload?.design || !payload?.embroidery) throw new Error('简化预览缺少设计或刺绣数据。');
  if (typeof measure !== 'function') throw new Error('简化预览缺少宿主引擎测量回调。');
  const options: Partial<SimplifyOptions> = payload.options ?? {};
  const simplified = applySimplify(payload.design, payload.embroidery, options);
  const before = await measure({
    design: payload.design,
    embroidery: payload.embroidery,
    ...(payload.colorBlocks ? { colorBlocks: payload.colorBlocks } : {}),
  });
  const after = await measure({
    design: simplified.design,
    embroidery: simplified.embroidery,
  });
  return {
    design: simplified.design,
    embroidery: simplified.embroidery,
    summary: simplified.summary,
    before,
    after,
  };
}
