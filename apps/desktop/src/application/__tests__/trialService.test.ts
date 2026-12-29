import { createEmbroideryObject, createEmptyProject, decodeDst, encodeDst, type ProjectSnapshot, type Stitch } from '@aemb/core';
import { describe, expect, it } from 'vitest';
import { ExportService } from '../ExportService';
import { evaluateExportReadiness } from '../ExportPolicy';
import { importMachineFileIntoProject } from '../MachineImportService';
import { activateRawMachineDocument } from '../RawMachineService';
import { StitchEditingService } from '../StitchEditingService';
import { StitchPlanService } from '../StitchPlanService';
import { checkedTrial, prepareTrial, trialEngine } from '../TrialService';
import { VerificationService } from '../VerificationService';

const area = { x: 10, y: 8, width: 10, height: 7 };
const normal = (x: number): Stitch => ({ kind: 'normal', x, y: 10 });
const blank = () => createEmptyProject({ id: 'source', name: '小花', appVersion: '0.2.0', widthMm: 120, heightMm: 120 });

function sourceProject(xs = [11, 13, 16, 19]) {
  const project = blank();
  project.embroidery.threadPalette = [
    { id: 'a', name: '红', catalog: '', hex: '#C03236',
      assignment: { brand: 'A', code: '001', name: '朱红', hex: '#C13336', designHex: '#C03236' } },
    { id: 'b', name: '绿', catalog: '', hex: '#189460' },
  ];
  const last = xs[xs.length - 1];
  const stitches: Stitch[] = [
    { kind: 'jump', x: xs[0], y: 10 }, ...xs.map(normal),
    { ...normal(last), kind: 'color-change' }, { ...normal(26), kind: 'jump' },
    normal(26), normal(28), { ...normal(28), kind: 'end' },
  ];
  const colorBlocks = [
    { index: 0, startStitch: 0, endStitch: xs.length + 1, threadColorId: 'a', stitchCount: xs.length },
    { index: 1, startStitch: xs.length + 2, endStitch: stitches.length - 1, threadColorId: 'b', stitchCount: 2 },
  ];
  const plan = StitchPlanService.createPlan({ project, stitches, colorBlocks });
  project.runtime!.plan = plan;
  const editing = StitchEditingService.createFromPlan({ plan, stitches, colorBlocks });
  return StitchEditingService.applyToProject(project, editing);
}

function moveSecond(project: ProjectSnapshot) {
  const editing = project.stitchEditing!;
  const moved = StitchEditingService.move(editing, [{ stitchId: editing.finalDocument.stitches[2].id, x: 14.25, y: 11 }]);
  if (!moved.ok) throw new Error(moved.message);
  return StitchEditingService.applyToProject(project, moved.editing);
}

describe('trial production preview', () => {
  it('uses the edited final document and checks a separate project without modifying the source', () => {
    const edited = moveSecond(sourceProject());
    const source = VerificationService.attachReport(edited, VerificationService.run({ project: edited }));
    const before = structuredClone(source);
    const preview = prepareTrial(source, area);
    expect(preview.blockers).toEqual([]);
    const trial = checkedTrial(source, preview);
    expect(source).toEqual(before);
    expect(source.stitchEditing!.finalDocument.edited).toBe(true);
    expect(source.stitchEditing!.basePlan.stitches[2].x).toBe(13);
    expect(trial.manifest.id).not.toBe(source.manifest.id);
    expect(trial.manifest.name).toContain('试绣');
    expect(trial.manifest).toMatchObject({ stitchCount: 4, colorBlocks: 1, colorChanges: 0 });
    expect(trial.design.canvas).toEqual({ widthMm: 10, heightMm: 7 });
    expect(trial.stitchEditing!.finalDocument.edited).toBe(false);
    expect(trial.stitches.filter(s => s.kind === 'normal').map(s => [s.x, s.y])).toEqual([[1, 2], [4.25, 3], [6, 2], [9, 2]]);
    expect(trial.runtime!.plan).toMatchObject({ projectId: trial.manifest.id, engine: trialEngine });
    expect(trial.runtime!.plan!.id).not.toBe(source.runtime!.plan!.id);
    expect(trial.runtime!.quality!.id).not.toBe(source.runtime!.quality!.id);
    expect(trial.runtime!.quality).toMatchObject({
      planId: trial.runtime!.plan!.id, inputDigest: trial.runtime!.plan!.inputDigest,
      metrics: { stitchCount: 4 }, fitArea: { source: 'canvas', widthMm: 10, heightMm: 7 },
    });
    expect(trial.runtime!.exports).toEqual([]);
    expect(trial.reports).toEqual([]);
    expect(trial.embroidery.fabric).toEqual(source.embroidery.fabric);
    expect(trial.embroidery.fabric).not.toBe(source.embroidery.fabric);
    expect(trial.embroidery.threadPalette).toEqual([source.embroidery.threadPalette[0]]);
    expect(trial.embroidery.threadPalette[0].assignment).not.toBe(source.embroidery.threadPalette[0].assignment);
    expect(preview.warnings.join(' ')).toContain('略去 1 次');
  });

  it('crops an activated original machine document and downloads only the selected final stream', async () => {
    const bytes = encodeDst([
      { ...normal(0), kind: 'jump' }, normal(0), normal(2), { ...normal(2), kind: 'stop' },
      normal(4), normal(6), normal(8), { ...normal(8), kind: 'end' },
    ]);
    const imported = importMachineFileIntoProject(blank(), {
      format: 'dst', fileName: '原件.dst', bytes, canvasWidthMm: 120, canvasHeightMm: 120,
    });
    const source = activateRawMachineDocument(imported.project, imported.document.id).project;
    const before = structuredClone(source);
    const preview = prepareTrial(source, { x: 55, y: 59, width: 8, height: 3 });
    const trial = checkedTrial(source, preview);
    expect(StitchPlanService.isRawMachinePlan(source.runtime!.plan)).toBe(true);
    expect(StitchPlanService.isRawMachinePlan(trial.runtime!.plan)).toBe(false);
    expect(trial.machineDocuments).toEqual({});
    expect(trial.design.assets).toEqual({});
    expect(preview.statistics).toMatchObject({ normal: 4, stops: 1, colorChanges: 0 });
    expect(trial.colorBlocks.map(block => block.threadColorId)).toEqual(source.colorBlocks.map(block => block.threadColorId));
    let download!: Uint8Array;
    const service = new ExportService({ download: { download: (name, _type, data) => {
      download = data;
      return name;
    } } });
    const outcome = await service.exportDstInMemory({ project: trial, finalDocument: trial.stitchEditing!.finalDocument });
    expect(outcome).toMatchObject({ saved: true, verified: true, stitchCount: 4 });
    expect(outcome.record?.planId).toBe(trial.runtime!.plan!.id);
    expect(outcome.record?.reportId).toBe(trial.runtime!.quality!.id);
    expect(decodeDst(download).stitches.map(row => row.kind)).toEqual([
      'jump', 'normal', 'normal', 'stop', 'jump', 'normal', 'normal', 'end',
    ]);
    expect(source).toEqual(before);
  });

  it('rejects invalid frame dimensions, an empty region and ambiguous thread palette entries', () => {
    const source = sourceProject();
    expect(() => prepareTrial(source, { ...area, width: 0.09 })).toThrow(/0.1/);
    expect(() => prepareTrial(source, { ...area, height: 601 })).toThrow(/600/);
    expect(() => prepareTrial(source, { ...area, x: 60 })).toThrow(/没有落针/);
    const thread = source.embroidery.threadPalette.shift()!;
    expect(() => prepareTrial(source, area)).toThrow(/线色/);
    source.embroidery.threadPalette.push(thread, { ...thread });
    expect(() => prepareTrial(source, area)).toThrow(/线色/);
  });

  it('warns on isolated landings, permits a remaining real segment and flags the whole design', () => {
    const source = sourceProject([11, 21, 14, 16]);
    const preview = prepareTrial(source, area);
    expect(preview.cuts).toBe(1);
    expect(preview.warnings.join(' ')).toContain('1 段只落一针');
    expect(checkedTrial(source, preview)).toBe(preview.project);
    const full = prepareTrial(source, { ...area, width: 25 });
    expect(full.warnings.join(' ')).toContain('全部落针');
  });

  it.each([[11], [11, 21, 13], [11, 11.01]])('blocks a crop with no continuous segment after DST quantization (%#)', (...xs) => {
    const source = sourceProject(xs);
    const preview = prepareTrial(source, area);
    expect(preview.blockers.join(' ')).toContain('连续缝制');
    expect(() => checkedTrial(source, preview)).toThrow(/连续缝制/);
  });

  it('blocks a normal movement that the DST encoder would split into jumps', () => {
    const source = sourceProject([11, 25]);
    const preview = prepareTrial(source, { ...area, width: 15 });
    expect(preview.blockers.join(' ')).toContain('DST 单步范围');
    expect(() => checkedTrial(source, preview)).toThrow(/DST 单步范围/);
  });

  it('uses only retained object settings for stitch length without checking whole-object coverage', () => {
    const source = sourceProject();
    source.embroidery.objects = [
      createEmbroideryObject('selected', 'a', 'fill', 0, { maxStitchLengthMm: 2 }),
      createEmbroideryObject('other', 'b', 'fill', 1),
    ];
    const stitches = source.stitches.map(s => ({ ...s, sourceObjectId: s.x < 20 ? 'selected' : 'other' }));
    const colorBlocks = source.colorBlocks;
    const plan = StitchPlanService.createPlan({ project: source, stitches, colorBlocks });
    source.runtime!.plan = plan;
    const prepared = StitchEditingService.applyToProject(source, StitchEditingService.createFromPlan({ plan, stitches, colorBlocks }));
    const preview = prepareTrial(prepared, area);
    expect(preview.project.embroidery.objects.map(o => o.designObjectId)).toEqual(['selected']);
    expect(preview.project.design.objects).toEqual([]);
    expect(evaluateExportReadiness(preview.project).blockers.map(b => b.checkId)).toEqual(['stitch-length']);
  });

  it('checks the actual DST trim excursion at a selected hoop edge', () => {
    const source = sourceProject([12, 10, 4, 12, 13]);
    source.runtime!.selectedHoopId = 'hoop_100x100';
    const edge = prepareTrial(source, area);
    expect(edge.blockers.join(' ')).toContain('移动范围');
    expect(() => checkedTrial(source, edge)).toThrow(/移动范围/);
    expect(prepareTrial(source, { ...area, x: 9.5 }).blockers).toEqual([]);
  });

  it('uses the selected hoop and machine, respecting absolute positions inside the crop', () => {
    const source = sourceProject([101, 103, 105]);
    source.runtime!.machineName = '机台 2';
    source.runtime!.selectedHoopId = 'hoop_100x100';
    const wide = prepareTrial(source, { ...area, x: 0, width: 110 });
    expect(wide.project.runtime!.quality!.fitArea).toMatchObject({ source: 'hoop', hoopId: 'hoop_100x100', widthMm: 100 });
    expect(evaluateExportReadiness(wide.project).blockers.some(b => b.checkId === 'fit-area')).toBe(true);
    expect(() => checkedTrial(source, wide)).toThrow(/超出/);
    const fit = prepareTrial(source, { ...area, x: 100 });
    expect(checkedTrial(source, fit).runtime!.machineName).toBe('机台 2');
    source.runtime!.selectedHoopId = 'hoop_120x120';
    expect(() => checkedTrial(source, fit)).toThrow(/重新预览/);
  });

  it('rejects missing, mismatched and stale source documents before preparing a preview', () => {
    expect(() => prepareTrial(blank(), area)).toThrow(/过期/);
    const source = sourceProject();
    source.design.canvas.widthMm++;
    expect(() => prepareTrial(source, area)).toThrow(/过期/);
    const mismatch = sourceProject();
    mismatch.stitchEditing!.finalDocument.basePlanId = 'wrong-plan';
    expect(() => prepareTrial(mismatch, area)).toThrow(/过期/);
  });

  it('invalidates an earlier preview after manual edits, assignment changes or a machine switch', () => {
    const source = sourceProject();
    const preview = prepareTrial(source, area);
    expect(() => checkedTrial(moveSecond(source), preview)).toThrow(/重新预览/);
    const changed = structuredClone(source);
    changed.stitchEditing!.finalDocument.stitches[2].x++;
    expect(() => checkedTrial(changed, preview)).toThrow(/重新预览/);
    const reassigned = structuredClone(source);
    reassigned.embroidery.threadPalette[0].assignment!.code = '002';
    expect(() => checkedTrial(reassigned, preview)).toThrow(/重新预览/);
    source.runtime!.machineName = '新机台';
    expect(() => checkedTrial(source, preview)).toThrow(/重新预览/);
  });

  it('rechecks trial geometry, thread blocks, and report ownership at export time', () => {
    const source = sourceProject();
    const preview = prepareTrial(source, area);
    const moved = structuredClone(preview);
    moved.project.stitchEditing!.finalDocument.stitches[2].x++;
    expect(() => checkedTrial(source, moved)).toThrow(/重新预览/);
    const changed = structuredClone(preview);
    changed.project.stitchEditing!.finalDocument.colorBlocks[0].threadColorId = 'wrong';
    expect(() => checkedTrial(source, changed)).toThrow(/重新预览/);
    preview.project.runtime!.quality = VerificationService.run({ project: source });
    expect(() => checkedTrial(source, preview)).toThrow(/质检/);
  });
});
