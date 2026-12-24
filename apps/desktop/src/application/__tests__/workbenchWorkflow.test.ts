import { describe, expect, it, vi } from 'vitest';
import {
  createEmbroideryObject, createEmptyProject, createPathObject, createStitchPlanMeta, digitize,
  type ProjectSnapshot,
} from '@aemb/core';
import { selectWorkspacePlan } from '../../state/selectors';
import { evaluateExportReadiness } from '../ExportPolicy';
import { StitchPlanService } from '../StitchPlanService';
import { StitchEditingService } from '../StitchEditingService';
import { VerificationService } from '../VerificationService';
import { presentIssues } from '../ValidationPresentation';
import { workbenchWorkflow } from '../WorkbenchWorkflow';

function blank() {
  return createEmptyProject({ id: 'flow', name: 'flow', appVersion: '0.2.0', widthMm: 120, heightMm: 120 });
}

function artwork() {
  const project = blank();
  const path = createPathObject({ name: '方形', zOrder: 0, fillColor: '#c62828', sourceRef: { kind: 'manual', tool: 'test' },
    rings: [[{ x: 10, y: 10 }, { x: 35, y: 10 }, { x: 35, y: 35 }, { x: 10, y: 35 }]] });
  project.design.objects.push(path);
  project.embroidery.objects.push(createEmbroideryObject(path.id, 'th_red', 'fill', 0));
  return project;
}

function prepared() {
  const project = artwork();
  const result = digitize({ design: project.design, embroidery: project.embroidery });
  const plan = createStitchPlanMeta({ project, stitches: result.stitches, colorBlocks: result.colorBlocks });
  const quality = StitchPlanService.bindQualityReport(VerificationService.check({
    design: project.design, embroidery: project.embroidery, stitches: result.stitches, colorBlocks: result.colorBlocks,
    engine: plan.engine, checkDeterminism: false,
  }), plan);
  quality.checks = [{ id: 'stitch-length', label: '针长', status: 'warn', detail: '部分针过长' }];
  quality.passed = true;
  project.runtime = { schemaVersion: 2, plan, run: null, quality, validation: [], warnings: [], exports: [] };
  const editing = StitchEditingService.createFromPlan({ plan, ...result });
  return StitchEditingService.applyToProject(project, editing, { clearQuality: false });
}

function flow(project: ProjectSnapshot, kind?: 'quality' | 'digitize') {
  return workbenchWorkflow({ project, exportReadiness: evaluateExportReadiness(project),
    activeJob: kind && { kind }, progress: .35 });
}

describe('workbench stages and shared export gate', () => {
  it('distinguishes an empty canvas from objects waiting for their first stitch plan', () => {
    const empty = flow(blank());
    expect(Object.keys(empty.disabled)).toEqual(['objects', 'stitches', 'quality']);
    expect(empty.fixStage).toBe('import');
    const pending = flow(artwork());
    expect(Object.keys(pending.disabled)).toEqual(['quality']);
    expect(pending.fixStage).toBe('stitches');
  });

  it('counts warning classes without blocking export but never trusts a contradictory passed flag', () => {
    const project = prepared();
    expect(flow(project)).toMatchObject({ canExport: true, status: { tone: 'warn' } });
    project.runtime!.quality!.checks[0]!.status = 'fail';
    expect(flow(project)).toMatchObject({ canExport: false, fixStage: 'quality', status: { tone: 'fail' } });
    project.runtime!.quality!.planId = 'different';
    expect(flow(project)).toMatchObject({ canExport: false, fixStage: 'quality', status: { label: '待质检' } });
  });

  it('requires a new check when the report has no checks or fails without details', () => {
    const project = prepared();
    const report = project.runtime!.quality!;
    report.passed = false;
    expect(flow(project)).toMatchObject({ canExport: false, fixStage: 'quality', status: { label: '待质检' } });
    report.passed = true;
    report.checks = [];
    expect(selectWorkspacePlan({ project, quality: report })).toMatchObject({
      currentQuality: null, exportReadiness: { ready: false, reason: 'not-verified' },
    });
  });

  it('does not present an older report as exportable during a job', () => {
    const project = prepared();
    expect(flow(project, 'quality')).toMatchObject({ canExport: false, verifying: true });
    expect(flow(project, 'digitize')).toMatchObject({ canExport: false, status: { label: '制版中 35%' } });
    expect(flow(project, 'digitize').disabled.quality).toBeTruthy();
    expect(flow(project).canExport).toBe(true);
  });

  it('routes stale redo-only history to the protected rework choice', () => {
    const project = prepared();
    const editing = project.stitchEditing!;
    const stitch = editing.finalDocument.stitches.find(s => s.kind === 'normal')!;
    const move = StitchEditingService.move(editing, [{ stitchId: stitch.id, x: stitch.x + .5, y: stitch.y }]);
    if (!move.ok) throw Error(move.message);
    const undo = StitchEditingService.undo(move.editing);
    if (!undo.ok) throw Error(undo.message);
    const changed = StitchEditingService.applyToProject(project, undo.editing);
    changed.embroidery.objects[0]!.threadColorId = 'th_black';
    expect(flow(changed)).toMatchObject({ hasHistory: true, canExport: false, fixStage: 'stitches', status: { label: '手修待核对' } });
  });

  it('derives navigation, export and issues with a single plan check and rechecks on actual export', () => {
    const project = prepared();
    const status = vi.spyOn(StitchPlanService, 'status');
    try {
      const plan = selectWorkspacePlan({ project, quality: null });
      const ui = workbenchWorkflow({ project, progress: 0, exportReadiness: plan.exportReadiness });
      presentIssues(project, plan.currentQuality, [], plan.planStatus);
      expect(status).toHaveBeenCalledTimes(1);
      expect(ui.canExport).toBe(true);
      project.design.canvas.widthMm++;
      expect(evaluateExportReadiness(project).reason).toBe('stale-plan');
      expect(status).toHaveBeenCalledTimes(2);
    } finally { status.mockRestore(); }
  });
});
