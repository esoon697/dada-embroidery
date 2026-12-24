import { describe, expect, it } from 'vitest';
import {
  createDesignDocument,
  createEmbroideryDocument,
  createEmbroideryObject,
  createPathObject,
  type CanonicalStitchPlan,
} from '@aemb/core';
import { buildSimplifyPreview, metricsFromPlan, type SimplifyMeasure } from '../SimplifyService';
import type { SimplifyMetrics, SimplifyPreviewPayload } from '../../shared/contracts';

function payload(): SimplifyPreviewPayload {
  const design = createDesignDocument({ widthMm: 120, heightMm: 120 }, 'simplify-preview');
  const path = createPathObject({
    name: 'Square',
    rings: [
      [
        { x: 20, y: 20 },
        { x: 50, y: 20 },
        { x: 50, y: 50 },
        { x: 20, y: 50 },
      ],
    ],
    fillColor: '#c62828',
    sourceRef: { kind: 'manual', tool: 'test' },
    zOrder: 0,
  });
  design.objects.push(path);
  const embroidery = createEmbroideryDocument();
  embroidery.objects.push(createEmbroideryObject(path.id, 'th_red', 'fill', 0));
  return { design, embroidery, colorBlocks: [], options: {} };
}

function metrics(stitchCount: number): SimplifyMetrics {
  return {
    stitchCount,
    normalStitches: stitchCount - 1,
    trimCount: 0,
    colorChanges: 0,
    colorBlocks: 1,
    estimatedSeconds: 1,
    objectCount: 1,
    threadCount: 1,
    warnings: [],
  };
}

describe('P5.8 SimplifyService neutral preview', () => {
  it('delegates both before/after measurements to the host callback', async () => {
    const source = payload();
    const calls: Array<{ objects: number; hasColorBlocks: boolean }> = [];
    const measure: SimplifyMeasure = async (input) => {
      calls.push({ objects: input.design.objects.length, hasColorBlocks: Boolean(input.colorBlocks) });
      return metrics(calls.length === 1 ? 100 : 40);
    };
    const result = await buildSimplifyPreview(source, measure);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.hasColorBlocks).toBe(true);
    expect(calls[1]!.hasColorBlocks).toBe(false);
    expect(result.before.stitchCount).toBe(100);
    expect(result.after.stitchCount).toBe(40);
    expect(result.summary.before.objects).toBe(1);
    expect(result.design.objects).toHaveLength(1);
    expect(result.embroidery.objects).toHaveLength(1);
  });

  it('derives preview metrics from a canonical plan and filters info diagnostics', () => {
    const plan = {
      stitches: [
        { x: 0, y: 0, kind: 'jump', sourceObjectId: 'obj', role: 'top' },
        { x: 2, y: 0, kind: 'normal', sourceObjectId: 'obj', role: 'top' },
        { x: 2, y: 0, kind: 'end', sourceObjectId: 'obj', role: 'top' },
      ],
      colorBlocks: [{ index: 0, threadColorId: 'th_red', startStitch: 0, endStitch: 2, stitchCount: 1 }],
      diagnostics: [
        { code: 'density-out-of-recommended-range', severity: 'warning', message: 'density warning' },
        { code: 'planner-summary', severity: 'info', message: 'summary' },
      ],
    } as Pick<CanonicalStitchPlan, 'stitches' | 'colorBlocks' | 'diagnostics'>;
    const derived = metricsFromPlan(plan, 2, 3);
    expect(derived.stitchCount).toBe(3);
    expect(derived.normalStitches).toBe(1);
    expect(derived.objectCount).toBe(2);
    expect(derived.threadCount).toBe(3);
    expect(derived.warnings).toEqual(['density warning']);
  });
});
