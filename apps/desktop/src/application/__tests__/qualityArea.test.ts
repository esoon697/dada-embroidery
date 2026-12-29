import { createElement, type SetStateAction } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createEmptyProject, decodeProject, encodeDst, encodeProject, type ProjectSnapshot } from '@aemb/core';
import { useHistoryController } from '../../state/controllers/historyController';
import { useEmbroideryController } from '../../state/controllers/embroideryController';
import { useQualityController } from '../../state/controllers/qualityController';
import type { WorkspaceInternalState } from '../../state/workspaceController';
import type { WorkspaceControllerContext } from '../../state/workspaceControllerContext';
import { selectWorkspacePlan } from '../../state/selectors';
import {
  activateRawMachineDocument, buildExportReport, DigitizeJobCoordinator, evaluateExportReadiness,
  ExportService, importMachineFileIntoProject, StitchEditingService, VerificationService,
} from '../index';
import { workbenchWorkflow } from '../WorkbenchWorkflow';

function rawDesign() {
  // A 108 mm line fits the 120 mm canvas but not a 100 mm hoop.
  const project = createEmptyProject({ id: 'area', name: 'area', appVersion: '0.2.0', widthMm: 120, heightMm: 120 });
  const bytes = encodeDst([
    { x: 0, y: 0, kind: 'jump' },
    ...Array.from({ length: 54 }, (_, i) => ({ x: 2 * (i + 1), y: 1, kind: 'normal' as const })),
    { x: 108, y: 1, kind: 'end' },
  ]);
  const imported = importMachineFileIntoProject(project, {
    fileName: 'area.dst', format: 'dst', bytes, canvasWidthMm: 120, canvasHeightMm: 120,
  });
  return activateRawMachineDocument(imported.project, imported.document.id).project;
}

describe('quality report fit area', () => {
  it('keeps the active hoop, machine and export history across canvas undo and redo', async () => {
    const project = rawDesign();
    project.runtime!.quality = VerificationService.run({ project });
    const stateRef = { current: {
      project, quality: project.runtime!.quality, past: [], future: [], selectedIds: [],
      artworkSources: [], warnings: [], validation: [],
    } as unknown as WorkspaceInternalState };
    const setState = (next: SetStateAction<WorkspaceInternalState>) => {
      stateRef.current = typeof next === 'function' ? next(stateRef.current) : next;
    };
    const ctx = { stateRef, setState } as WorkspaceControllerContext;
    let embroidery!: ReturnType<typeof useEmbroideryController>;
    function Harness() {
      ctx.history = useHistoryController(ctx);
      embroidery = useEmbroideryController(ctx);
      return null;
    }
    renderToString(createElement(Harness));
    ctx.history.commit(draft => { draft.manifest.name = 'second'; });
    const current = stateRef.current.project;
    const service = new ExportService({ download: { download: () => 'area.dst' } });
    const { record } = await service.exportDstInMemory({ project: current, finalDocument: current.stitchEditing!.finalDocument });
    current.runtime!.exports = [record!];
    embroidery.setSelectedHoop('hoop_100x100');
    embroidery.setMachineName('Rose');
    ctx.history.undo();
    expect(stateRef.current.project.manifest.name).toBe('area');
    expect(stateRef.current.project.runtime).toMatchObject({
      selectedHoopId: 'hoop_100x100', machineName: 'Rose', quality: null, exports: [record],
    });
    expect(stateRef.current.quality).toBeNull();
    expect(selectWorkspacePlan(stateRef.current).exportReadiness.ready).toBe(false);
    expect(VerificationService.run({ project: stateRef.current.project }).passed).toBe(false);
    embroidery.setSelectedHoop('hoop_120x120');
    embroidery.setMachineName('Lily');
    ctx.history.redo();
    const reopened = decodeProject(encodeProject(stateRef.current.project)).project;
    expect(reopened.manifest.name).toBe('second');
    expect(reopened.runtime).toMatchObject({ selectedHoopId: 'hoop_120x120', machineName: 'Lily', quality: null, exports: [record] });
  });

  it('keeps original copies and earlier stitch revisions out of the current edited DST report', async () => {
    const project = rawDesign();
    project.runtime!.quality = VerificationService.run({ project });
    const service = new ExportService({ download: { download: () => 'area.dst' } });
    const request = { project, finalDocument: project.stitchEditing!.finalDocument };
    const original = (await service.exportRawMachineInMemory(request)).record!;
    const before = (await service.exportDstInMemory(request)).record!;
    expect(before.reportId).toBe(project.runtime!.quality.id);
    project.runtime!.exports = [original, before, { ...before, id: 'legacy', reportId: undefined }];
    const row = request.finalDocument.stitches[10]!;
    const moved = StitchEditingService.move(project.stitchEditing!, [{ stitchId: row.id, x: row.x + 0.5, y: row.y }]);
    if (!moved.ok) throw new Error(moved.message);
    const edited = StitchEditingService.applyToProject(project, moved.editing);
    edited.runtime!.quality = VerificationService.run({ project: edited });
    const report = buildExportReport({ project: edited });
    expect(report.gate.ready).toBe(true);
    expect(report.export).toBeNull();
    expect(report.exportHistory).toHaveLength(3);
    const after = (await service.exportDstInMemory({ project: edited, finalDocument: moved.finalDocument })).record!;
    edited.runtime!.exports!.push(after);
    const reopened = decodeProject(encodeProject(edited)).project;
    expect(buildExportReport({ project: reopened }).export).toEqual(after);
  });

  it('requires a new check after shrinking a machine canvas while allowing the original file to be copied', async () => {
    const project = rawDesign();
    const quality = VerificationService.run({ project });
    expect(quality.passed).toBe(true);
    project.runtime!.quality = quality;
    project.design.canvas.widthMm = 50;
    const { currentQuality, exportReadiness } = selectWorkspacePlan({ project, quality });
    expect(currentQuality).toBeNull();
    expect(buildExportReport({ project }).quality).toBeNull();
    expect(exportReadiness.reason).toBe('not-verified');
    expect(workbenchWorkflow({ project, exportReadiness, progress: 0 })).toMatchObject({
      fresh: true, canCopyOriginal: true, fixStage: 'quality',
    });
    const download = vi.fn(() => 'area.dst');
    const service = new ExportService({ download: { download } });
    const request = { project, finalDocument: project.stitchEditing!.finalDocument };
    await expect(service.exportDstInMemory(request)).rejects.toThrow('重新运行质检');
    expect(download).not.toHaveBeenCalled();
    expect((await service.exportRawMachineInMemory(request)).verified).toBe(true);
    project.runtime!.quality = VerificationService.run({ project });
    expect(evaluateExportReadiness(project).blockers.some(b => b.checkId === 'fit-area')).toBe(true);
    expect(evaluateExportReadiness(project).reason).toBe('blocking-checks');
  });

  it('requires a known area and distinguishes a hoop from a canvas of equal size', () => {
    const project = rawDesign();
    const quality = VerificationService.run({ project });
    expect(evaluateExportReadiness({ project, quality: { ...quality, fitArea: undefined } }).reason).toBe('not-verified');
    project.runtime!.selectedHoopId = 'hoop_120x120';
    expect(evaluateExportReadiness({ project, quality }).reason).toBe('not-verified');
    project.runtime!.quality = VerificationService.run({ project });
    expect(evaluateExportReadiness(project).ready).toBe(true);
  });

  it('discards a late result for the previous hoop and permits a fresh check', async () => {
    const project = rawDesign();
    const stateRef = { current: { project, quality: null, jobs: { active: null, progress: 0 } } as WorkspaceInternalState };
    const setState = (next: SetStateAction<WorkspaceInternalState>) => {
      stateRef.current = typeof next === 'function' ? next(stateRef.current) : next;
    };
    const ctx = {
      stateRef, setState, notify: vi.fn(), coordinatorRef: { current: new DigitizeJobCoordinator() },
      ports: { engine: { quality: async (input: Parameters<typeof VerificationService.check>[0]) =>
        VerificationService.check(input) } },
    } as unknown as WorkspaceControllerContext;
    let controller!: ReturnType<typeof useQualityController>;
    function Harness() {
      controller = useQualityController(ctx);
      return null;
    }
    renderToString(createElement(Harness));
    const pending = controller.runQuality(false);
    const updated: ProjectSnapshot = { ...project, runtime: { ...project.runtime!, selectedHoopId: 'hoop_100x100' } };
    setState(prev => ({ ...prev, project: updated }));
    await pending;
    expect(stateRef.current.quality).toBeNull();
    expect(stateRef.current.jobs.active).toBeNull();
    expect(evaluateExportReadiness(stateRef.current.project).reason).toBe('not-verified');
    await controller.runQuality(false);
    expect(stateRef.current.quality?.fitArea?.hoopId).toBe('hoop_100x100');
    expect(evaluateExportReadiness(stateRef.current.project).reason).toBe('blocking-checks');
  });
});
