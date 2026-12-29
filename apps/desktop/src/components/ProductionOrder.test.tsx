import { createPathObject } from '@aemb/core';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StitchEditingService } from '../application/StitchEditingService';
import { StitchPlanService } from '../application/StitchPlanService';
import { buildThreadSheet } from '../application/ThreadSheet';
import { createBlankProject } from '../state/projectSlice';
import { useWorkspace, type Workspace } from '../state/workspace';
import { ProductionOrder } from './ProductionOrder';

vi.mock('../state/workspace', () => ({ useWorkspace: vi.fn() }));
vi.mock('react-dom', () => ({ createPortal: (content: ReactNode) => content }));
afterEach(() => { vi.unstubAllGlobals(); });

function renderOrder(native = false) {
  vi.stubGlobal('document', { body: {} });
  const project = createBlankProject('小花');
  project.design.objects.push(createPathObject({
    name: '叶片', rings: [[{ x: 2, y: 1 }, { x: 4, y: 1 }, { x: 3, y: 4 }]],
    fillColor: '#f00', sourceRef: { kind: 'manual', tool: 'test' }, zOrder: 0,
  }));
  const spool = { brand: 'A&B', code: '0012', name: '朱红', hex: '#BE1313' };
  project.embroidery.threadPalette = [{
    id: 'rose', name: '红', hex: '#b02020', catalog: '', assignment: { ...spool, designHex: '#B02020' },
  }];
  const stitches = [
    { kind: 'normal', x: 10, y: 10 }, { kind: 'normal', x: 20, y: 20 },
    { kind: 'stop', x: 20, y: 20 }, { kind: 'color-change', x: 20, y: 20 },
    { kind: 'normal', x: 22, y: 21 }, { kind: 'end', x: 22, y: 21 },
  ] satisfies typeof project.stitches;
  const colorBlocks = [
    { index: 0, threadColorId: 'rose', startStitch: 0, endStitch: 2, stitchCount: 2 },
    { index: 1, threadColorId: 'rose', startStitch: 3, endStitch: 5, stitchCount: 1 },
  ];
  // The unedited project is empty. The entire order must use the final document.
  const plan = StitchPlanService.createPlan({ project, stitches, colorBlocks });
  project.stitchEditing = StitchEditingService.createFromPlan({ plan, stitches, colorBlocks });
  vi.mocked(useWorkspace).mockReturnValue({
    project, actions: native ? { saveOrderPdf: vi.fn() } : {}, importDraft: { items: [{ status: 'pending' }] },
    exportReadiness: {
      ready: false, reason: 'blocking-checks',
      currentPlan: { source: { kind: 'machine-document', format: 'dst' } },
      blockers: [{ stitchIndex: 1, detail: 'stitch 1 · 超出范围' }], warnings: [{ detail: '长跳针' }],
    },
  } as unknown as Workspace);
  const sheet = buildThreadSheet(project, [{ ...spool, inStock: false }]);
  return renderToStaticMarkup(<ProductionOrder sheet={sheet} onBack={vi.fn()} onNotes={vi.fn()} notes={'试绣\n<检查>'}/>);
}

describe('printable production order', () => {
  it('uses the same final stitches for the picture, command counts and physical spool totals', () => {
    const markup = renderOrder();
    expect(markup).toContain('stroke="#B02020"');
    expect(markup).toContain('viewBox="0 0 13.2 12.2"');
    expect(markup).toContain('12 × 11 mm');
    expect(markup).toContain('<dt>普通针</dt><dd>3</dd>');
    expect(markup).toContain('<dt>停机</dt><dd>1 次</dd>');
    expect(markup).toContain('<dt>换色</dt><dd>1 次</dd>');
    expect(markup.match(/A&amp;B · 0012/g)).toHaveLength(3);
    expect(markup.match(/缺货/g)).toHaveLength(3);
    expect(markup).toContain('<td>1、3</td>');
    expect(markup).toContain('class="order-print-notes">试绣\n&lt;检查&gt;</div>');
    expect(markup).not.toContain('data-testid="save-order"');
  });

  it('preserves production warnings and shows native PDF only when the bridge is available', () => {
    const markup = renderOrder(true);
    expect(markup).toContain('data-testid="save-order"');
    expect(markup).toContain('第 2 针 · 超出范围');
    expect(markup).toContain('长跳针');
    expect(markup).toContain('未包含画布上的图形对象');
    expect(markup).toContain('1 个预览未采用');
  });
});
