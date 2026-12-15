import { describe, expect, it } from 'vitest';
import {
  createDesignDocument,
  createEmbroideryDocument,
  createEmbroideryObject,
  createPathObject,
  digitize,
  runQualityChecks,
  type Stitch,
} from '../src/index.js';

const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

describe('phase 5 quality issues', () => {
  it('flags narrow fill regions and overly wide satin columns with locations', () => {
    const design = createDesignDocument({ widthMm: 120, heightMm: 120 }, 'shape-issues');
    const embroidery = createEmbroideryDocument();
    embroidery.threadPalette = [
      { id: 'th_red', name: 'Red', hex: '#c62828', catalog: '' },
      { id: 'th_blue', name: 'Blue', hex: '#1565c0', catalog: '' },
    ];
    const narrow = createPathObject({
      name: 'Narrow',
      rings: [rect(10, 10, 10.4, 30)],
      fillColor: '#c62828',
      sourceRef: { kind: 'manual', tool: 'test' },
      zOrder: 0,
    });
    const wide = createPathObject({
      name: 'WideSatin',
      rings: [rect(40, 10, 52, 40)],
      fillColor: '#1565c0',
      sourceRef: { kind: 'manual', tool: 'test' },
      zOrder: 1,
    });
    design.objects.push(narrow, wide);
    embroidery.objects.push(
      createEmbroideryObject(narrow.id, 'th_red', 'fill', 0, { densityMm: 0.5 }),
      createEmbroideryObject(wide.id, 'th_blue', 'satin', 1, { satinSpacingMm: 0.45 }),
    );
    const run = digitize({ design, embroidery });
    const report = runQualityChecks({
      design,
      embroidery,
      stitches: run.stitches,
      colorBlocks: run.colorBlocks,
    });
    const narrowCheck = report.checks.find((check) => check.id === 'narrow-fill')!;
    const wideCheck = report.checks.find((check) => check.id === 'wide-satin')!;
    expect(narrowCheck.status).toBe('warn');
    expect(narrowCheck.locations?.[0]?.objectId).toBe(narrow.id);
    expect(wideCheck.status).toBe('warn');
    expect(wideCheck.locations?.[0]?.objectId).toBe(wide.id);
  });

  it('flags stitches outside the outline and redundant trims', () => {
    const design = createDesignDocument({ widthMm: 120, heightMm: 120 }, 'stitch-issues');
    const embroidery = createEmbroideryDocument();
    embroidery.threadPalette = [{ id: 'th_red', name: 'Red', hex: '#c62828', catalog: '' }];
    const square = createPathObject({
      name: 'Square',
      rings: [rect(20, 20, 60, 60)],
      fillColor: '#c62828',
      sourceRef: { kind: 'manual', tool: 'test' },
      zOrder: 0,
    });
    design.objects.push(square);
    const emb = createEmbroideryObject(square.id, 'th_red', 'fill', 0, { densityMm: 0.5 });
    embroidery.objects.push(emb);
    const stitches: Stitch[] = [
      { x: 30, y: 30, kind: 'normal', sourceObjectId: square.id },
      { x: 100, y: 100, kind: 'normal', sourceObjectId: square.id }, // far outside outline
      { x: 100, y: 100, kind: 'trim', sourceObjectId: square.id },
      { x: 100, y: 100, kind: 'trim', sourceObjectId: square.id },
      { x: 35, y: 35, kind: 'normal', sourceObjectId: square.id },
      { x: 35, y: 35, kind: 'end', sourceObjectId: square.id },
    ];
    const report = runQualityChecks({
      design,
      embroidery,
      stitches,
      colorBlocks: [{ index: 0, threadColorId: 'th_red', startStitch: 0, endStitch: 5, stitchCount: 3 }],
    });
    const containment = report.checks.find((check) => check.id === 'stitch-containment')!;
    expect(containment.status).toBe('warn');
    expect(containment.metrics?.outsideStitchCount).toBeGreaterThanOrEqual(1);
    expect(containment.locations?.some((location) => location.objectId === square.id)).toBe(true);
    const trims = report.checks.find((check) => check.id === 'redundant-trims')!;
    expect(trims.status).toBe('warn');
    expect(trims.metrics?.redundantTrims).toBe(1);
  });

  it('flags long same-thread jumps without trims as visible connections', () => {
    const design = createDesignDocument({ widthMm: 150, heightMm: 100 }, 'connections');
    const embroidery = createEmbroideryDocument();
    embroidery.threadPalette = [{ id: 'th_red', name: 'Red', hex: '#c62828', catalog: '' }];
    const first = createPathObject({
      name: 'First',
      rings: [rect(10, 20, 40, 50)],
      fillColor: '#c62828',
      sourceRef: { kind: 'manual', tool: 'test' },
      zOrder: 0,
    });
    const second = createPathObject({
      name: 'Second',
      rings: [rect(100, 20, 130, 50)],
      fillColor: '#c62828',
      sourceRef: { kind: 'manual', tool: 'test' },
      zOrder: 1,
    });
    design.objects.push(first, second);
    const e1 = createEmbroideryObject(first.id, 'th_red', 'fill', 0, { densityMm: 0.5, underlay: 'none' });
    const e2 = createEmbroideryObject(second.id, 'th_red', 'fill', 1, {
      densityMm: 0.5,
      underlay: 'none',
    });
    e2.trimBefore = false;
    embroidery.objects.push(e1, e2);
    const run = digitize({ design, embroidery });
    const report = runQualityChecks({
      design,
      embroidery,
      stitches: run.stitches,
      colorBlocks: run.colorBlocks,
    });
    const visible = report.checks.find((check) => check.id === 'visible-connections')!;
    expect(visible.status).toBe('warn');
    expect(visible.metrics?.visibleConnections).toBeGreaterThanOrEqual(1);
    expect(visible.locations?.length).toBeGreaterThan(0);
  });
});
