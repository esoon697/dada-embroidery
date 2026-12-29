import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StitchEditingService } from '../application/StitchEditingService';
import { StitchPlanService } from '../application/StitchPlanService';
import { createBlankProject } from '../state/projectSlice';
import { useWorkspace, type Workspace } from '../state/workspace';
import { CustomerProof, type ProofDraft } from './CustomerProof';

vi.mock('../state/workspace', () => ({ useWorkspace: vi.fn() }));
vi.mock('react-dom', () => ({ createPortal: (content: ReactNode) => content }));
afterEach(() => { vi.unstubAllGlobals(); });

function renderProof(options: {
  draft?: Partial<ProofDraft>; stale?: boolean; inactive?: boolean; native?: boolean; underlay?: boolean;
} = {}) {
  vi.stubGlobal('document', { body: {} });
  const project = createBlankProject('私有项目.dst');
  const spool = { brand: '私有厂商', code: '私有货号', name: '私有线色', hex: '#BEBEBE' };
  project.embroidery.threadPalette = ['#b02020', '#297690', '#AADD22'].map((hex, index) => ({
    id: 'color-' + index, name: '私有名称', hex, catalog: '私有库存', assignment: { ...spool, designHex: hex },
  }));
  // Only the final document has stitches. Negative machine coordinates must still fit in the picture.
  const stitches = [
    { kind: 'normal', x: -18, y: -16 }, { kind: 'normal', x: -9, y: -8 },
    { kind: 'color-change', x: -9, y: -8 },
    { kind: 'normal', x: -8, y: -7 }, { kind: 'normal', x: -6, y: -5 },
    { kind: 'color-change', x: -6, y: -5 },
    { kind: 'normal', x: -7, y: -6 }, { kind: 'end', x: -7, y: -6 },
  ] satisfies typeof project.stitches;
  const colorBlocks = [
    { index: 0, threadColorId: 'color-0', startStitch: 0, endStitch: 2, stitchCount: 2 },
    { index: 1, threadColorId: 'color-1', startStitch: 3, endStitch: 5, stitchCount: 2 },
    { index: 2, threadColorId: 'color-0', startStitch: 6, endStitch: 7, stitchCount: 1 },
  ];
  const plan = StitchPlanService.createPlan({ project, stitches, colorBlocks });
  project.stitchEditing = StitchEditingService.createFromPlan({ plan, stitches, colorBlocks });
  if (options.underlay) {
    for (const row of project.stitchEditing.finalDocument.stitches) if (row.kind === 'normal') row.role = 'underlay';
  }
  vi.mocked(useWorkspace).mockReturnValue({
    project, planStatus: { fresh: !options.stale }, closePromptOpen: options.inactive,
    actions: options.native ? { saveProofPdf: vi.fn() } : {},
    filePath: 'C:/私有路径.aemb', importDraft: { items: [{ status: 'pending', fileName: '私有预览.png' }] },
    exportReadiness: {
      ready: false, reason: 'blocking-checks',
      currentPlan: { source: { kind: 'machine-document', format: 'dst' } },
      blockers: [{ detail: '私有阻断' }], warnings: [{ detail: '私有警告' }],
    },
  } as unknown as Workspace);
  const draft = { title: '', placement: '', quantity: '', notes: '', ...options.draft };
  return renderToStaticMarkup(<CustomerProof draft={draft} reference="DEAD-CAFE-1234" onChange={vi.fn()} onBack={vi.fn()} />);
}

describe('customer proof', () => {
  it('uses the final stitch bounds and distinct active design colors without exposing production information', () => {
    const html = renderProof();
    expect(html).toContain('data-testid="proof-page"');
    expect(html).toContain('viewBox="0 0 13.2 12.2"');
    expect(html).toContain('12 × 11 mm');
    expect(html).toContain('stroke="#B02020"');
    expect(html).toContain('DEAD-CAFE-1234');
    expect(html.match(/>#B02020</g)).toHaveLength(1);
    expect(html).toContain('>#297690<');
    expect(html).not.toMatch(/私有|#AADD22|#BEBEBE|机型|质检|已签|可生产|生产备注|备线|换线|普通针|save-proof/);
    expect(html).toContain('未采用的预览');
    const paper = html.slice(html.indexOf('<article'));
    expect(paper).not.toMatch(/未采用|签样备注|刺绣位置|数量|页眉|输入|textarea|button/);
    expect(paper).toContain('客户签名');
    expect(paper).toContain('日期');
    expect(paper).toContain('需要修改');
  });

  it('prints only explicit customer fields, escaping text and keeping newlines', () => {
    const html = renderProof({ native: true, draft: {
      title: '林 & 海', placement: '左胸', quantity: '12', notes: '绣字\n<检查>',
    } });
    expect(html).toContain('data-testid="save-proof"');
    const paper = html.slice(html.indexOf('<article'));
    expect(paper).toContain('林 &amp; 海');
    expect(paper).toContain('左胸');
    expect(paper).toContain('12 件');
    expect(paper).toContain('绣字\n&lt;检查&gt;');
  });

  it.each([{ stale: true }, { inactive: true }, { underlay: true }, { draft: { quantity: '1.5' } },
    { draft: { quantity: '0' } }, { draft: { quantity: '-1' } }])('prevents printing and native saving for %o', opts => {
    const html = renderProof({ native: true, ...opts });
    expect(html).not.toContain('data-testid="proof-page"');
    expect(html).toMatch(/data-testid="print-proof" disabled/);
    expect(html).toMatch(/data-testid="save-proof" disabled/);
  });
});
