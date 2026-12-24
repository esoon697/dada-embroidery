import { describe, expect, it } from 'vitest';
import {
  buildPlaybackIndex,
  createDesignDocument,
  createEmbroideryDocument,
  createEmbroideryObject,
  createEmptyProject,
  createPathObject,
  createStitchPlanMeta,
  decodeDst,
  decodeProject,
  digitize,
  encodeProject,
  refreshManifest,
  runQualityChecks,
  verifyDstRoundTrip,
  type ProjectSnapshot,
  type QualityReport,
  type StitchPlanMeta,
} from '@aemb/core';
import {
  ExportService,
  StitchEditingService,
  StitchEditConflictError,
  StitchPlanService,
  VerificationService,
  evaluateExportReadiness,
  applyArtworkCommit,
  cloneProjectLight,
  convertMachineDocumentRecord,
  createLightweightSnapshot,
  importMachineFileIntoProject,
  restoreLightweightSnapshot,
} from '../index';
import { buildDstWithEvents } from './machineFixtures';

function square(x: number, y: number, size: number) {
  return [
    { x, y },
    { x: x + size, y },
    { x: x + size, y: y + size },
    { x, y: y + size },
  ];
}

function makeReadyProject(): { project: ProjectSnapshot; plan: StitchPlanMeta; report: QualityReport } {
  const design = createDesignDocument({ widthMm: 120, heightMm: 120 }, 'stitch edit app');
  const path = createPathObject({
    name: 'Square',
    rings: [square(20, 20, 40)],
    fillColor: '#cc2222',
    sourceRef: { kind: 'manual', tool: 'test' },
    zOrder: 0,
  });
  design.objects.push(path);
  const embroidery = createEmbroideryDocument();
  const emb = createEmbroideryObject(path.id, 'th_red', 'fill', 0, { densityMm: 0.6 });
  embroidery.objects.push(emb);
  const project = createEmptyProject({
    id: 'prj_stitch_app',
    name: 'Stitch edit app test',
    appVersion: '0.4.0',
    widthMm: 120,
    heightMm: 120,
    now: '2026-12-17T00:00:00.000Z',
  });
  project.design = design;
  project.embroidery = embroidery;
  const run = digitize({ design, embroidery });
  const plan = createStitchPlanMeta({
    project,
    stitches: run.stitches,
    colorBlocks: run.colorBlocks,
    id: 'plan_stitch_app',
    createdAt: '2026-12-17T00:00:00.000Z',
  });
  const editing = StitchEditingService.createFromPlan({
    plan,
    stitches: run.stitches,
    colorBlocks: run.colorBlocks,
    now: '2026-12-17T00:00:00.000Z',
  });
  let ready = StitchEditingService.applyToProject(
    {
      ...project,
      runtime: {
        schemaVersion: 2,
        run: null,
        quality: null,
        validation: [],
        warnings: [],
        plan,
        exports: [],
      },
    },
    editing,
    { clearQuality: false, now: '2026-12-17T00:00:00.000Z' },
  );
  const rawQuality = runQualityChecks({
    design: ready.design,
    embroidery: ready.embroidery,
    stitches: ready.stitches,
    colorBlocks: ready.colorBlocks,
    planId: plan.id,
    inputDigest: plan.inputDigest,
  });
  const report = StitchPlanService.bindQualityReport(rawQuality, plan);
  ready = {
    ...ready,
    runtime: { ...ready.runtime!, quality: report },
    reports: [{ id: report.id, createdAt: report.createdAt, report }],
  };
  return { project: refreshManifest(ready), plan, report };
}

describe('StitchEditingService', () => {
  it('shares sealed plan rows but isolates edits, design geometry and restored history', () => {
    const { project } = makeReadyProject();
    const original = project.stitchEditing!;
    const target = original.finalDocument.stitches.find(row => row.kind === 'normal')!;
    const before = createLightweightSnapshot(project);
    const draft = cloneProjectLight(project);
    const snapshot = createLightweightSnapshot(draft);
    expect(snapshot.stitches).toBe(before.stitches);
    expect(snapshot.stitches).toBe(snapshot.stitchEditing!.finalDocument.stitches);
    expect(snapshot.colorBlocks).toBe(before.colorBlocks);
    expect(snapshot.stitchEditing!.basePlan.stitches).toBe(original.basePlan.stitches);
    expect(() => { draft.stitches[0].x += 10; }).toThrow();
    expect(() => { draft.colorBlocks.pop(); }).toThrow();
    expect(() => { draft.stitchEditing!.basePlan.colorBlocks[0].stitchCount++; }).toThrow();
    const moved = StitchEditingService.move(draft.stitchEditing!, [
      { stitchId: target.id, x: target.x + 1, y: target.y },
    ]);
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    const edited = StitchEditingService.applyToProject(draft, moved.editing);
    const after = createLightweightSnapshot(edited);
    expect(after.stitches).not.toBe(before.stitches);
    expect(after.stitchEditing!.basePlan.stitches).toBe(before.stitchEditing!.basePlan.stitches);
    const restored = restoreLightweightSnapshot(after, project.design.assets).project;
    expect(restored.stitches).toBe(after.stitches);
    const undone = StitchEditingService.undo(restored.stitchEditing!);
    expect(undone.ok && undone.finalDocument.digest).toBe(original.finalDocument.digest);
    if (!undone.ok) return;
    const redone = StitchEditingService.redo(undone.editing);
    expect(redone.ok && redone.finalDocument.digest).toBe(after.stitchEditing!.finalDocument.digest);
    restored.stitchEditing!.editLayer.operations.length = 0;
    restored.design.objects.length = 0;
    expect(after.stitchEditing!.editLayer.operations).toHaveLength(1);
    expect(before.stitchEditing!.editLayer.operations).toHaveLength(0);
    expect(after.design.objects).toHaveLength(1);
    expect(decodeProject(encodeProject(edited)).project.stitchEditing!.finalDocument.digest)
      .toBe(moved.finalDocument.digest);
  });

  it('preserves independent mutable stitch data in older and unlinked projects', () => {
    const { project } = makeReadyProject();
    project.stitches = structuredClone(project.stitches);
    project.stitches[0].x = 7;
    const snapshot = createLightweightSnapshot(project);
    project.stitches[0].x = 8;
    expect(snapshot.stitches[0].x).toBe(7);
    delete project.stitchEditing;
    const legacy = createLightweightSnapshot(project);
    project.stitches[0].x = 9;
    expect(legacy.stitches[0].x).toBe(8);
  });

  it('blocks background digitizing even if a manual edit arrived after scheduling', () => {
    const { project } = makeReadyProject();
    expect(StitchPlanService.canAutoDigitize(project)).toBe(true);
    const editing = project.stitchEditing!;
    const first = editing.basePlan.stitches.find(s => s.kind === 'normal')!;
    const moved = StitchEditingService.move(editing, [{ stitchId: first.id, x: first.x + 1, y: first.y }]);
    if (!moved.ok) throw new Error('manual edit failed');
    const changed = StitchEditingService.applyToProject(project, moved.editing);
    expect(StitchPlanService.canAutoDigitize(changed)).toBe(false);
    expect(StitchEditingService.redigitizeConflict(changed).hasConflict).toBe(true);
    const replacement = createPathObject({
      name: 'new', zOrder: 0, fillColor: '#226622', sourceRef: { kind: 'manual', tool: 'test' },
      rings: [[{ x: 1, y: 1 }, { x: 10, y: 1 }, { x: 10, y: 10 }]],
    });
    const replaced = applyArtworkCommit(changed, {
      sourceId: 'new', sourceName: 'new', objects: [replacement], mode: 'replace',
      candidateRevisionId: 'new_r1', confirmManual: true,
    }).project;
    expect(StitchPlanService.canAutoDigitize(replaced)).toBe(false);
    expect(replaced.stitchEditing?.finalDocument.digest).toBe(moved.finalDocument.digest);
    expect(replaced.stitches).toEqual(moved.finalDocument.stitches);
    expect(StitchPlanService.status(replaced).fresh).toBe(false);
  });

  it('performs move / insert / delete / change-kind with undo/redo and rejects invalid edits', () => {
    const { project } = makeReadyProject();
    const editing = project.stitchEditing!;
    const first = editing.basePlan.stitches.find((stitch) => stitch.kind === 'normal')!;
    const second = editing.basePlan.stitches.filter((stitch) => stitch.kind === 'normal')[1]!;

    const moved = StitchEditingService.move(editing, [
      { stitchId: first.id, x: first.x + 2, y: first.y + 1 },
      { stitchId: second.id, x: second.x + 3, y: second.y - 1 },
    ]);
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.finalDocument.stitches.find((stitch) => stitch.id === first.id)).toMatchObject({ x: first.x + 2, y: first.y + 1 });
    expect(moved.finalDocument.stitches.find((stitch) => stitch.id === second.id)).toMatchObject({ x: second.x + 3, y: second.y - 1 });

    const inserted = StitchEditingService.insert(moved.editing, { afterStitchId: first.id, x: 41.5, y: 41.5, kind: 'normal', id: 'st_app_insert' });
    expect(inserted.ok).toBe(true);
    if (!inserted.ok) return;
    expect(inserted.finalDocument.stitches.some((stitch) => stitch.id === 'st_app_insert')).toBe(true);

    const changed = StitchEditingService.changeKind(inserted.editing, [{ stitchId: 'st_app_insert', kind: 'jump' }]);
    expect(changed.ok).toBe(true);
    if (!changed.ok) return;
    expect(changed.finalDocument.stitches.find((stitch) => stitch.id === 'st_app_insert')?.kind).toBe('jump');

    const deleted = StitchEditingService.delete(changed.editing, ['st_app_insert']);
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.finalDocument.stitches.some((stitch) => stitch.id === 'st_app_insert')).toBe(false);

    const undone = StitchEditingService.undo(deleted.editing);
    expect(undone.ok).toBe(true);
    if (!undone.ok) return;
    expect(undone.finalDocument.stitches.some((stitch) => stitch.id === 'st_app_insert')).toBe(true);
    const redone = StitchEditingService.redo(undone.editing);
    expect(redone.ok).toBe(true);
    if (!redone.ok) return;
    expect(redone.finalDocument.digest).toBe(deleted.finalDocument.digest);

    const invalid = StitchEditingService.move(editing, [{ stitchId: 'st_missing', x: 1, y: 2 }]);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.message).toContain('找不到');
    const invalidDelete = StitchEditingService.delete(editing, editing.basePlan.stitches.map((stitch) => stitch.id));
    expect(invalidDelete.ok).toBe(false);
  });

  it('keeps manual stitch edits separate from EmbroideryObject.manuallyEdited and preserves them in undo snapshots', () => {
    const { project } = makeReadyProject();
    expect(project.embroidery.objects.every((item) => item.manuallyEdited === undefined)).toBe(true);
    const editing = project.stitchEditing!;
    const target = editing.basePlan.stitches.find((stitch) => stitch.kind === 'normal')!;
    const beforeSnapshot = createLightweightSnapshot(project);
    const moved = StitchEditingService.move(editing, [{ stitchId: target.id, x: target.x + 1.5, y: target.y + 1.5 }]);
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    const edited = StitchEditingService.applyToProject(project, moved.editing, { bumpRevision: true });
    expect(edited.embroidery.objects.every((item) => item.manuallyEdited === undefined)).toBe(true);
    expect(edited.runtime?.quality).toBeNull();
    expect(StitchEditingService.hasManualEdits(edited)).toBe(true);

    const afterSnapshot = createLightweightSnapshot(edited);
    expect(afterSnapshot.stitchEditing?.finalDocument.digest).toBe(moved.finalDocument.digest);
    const restoredBefore = restoreLightweightSnapshot(beforeSnapshot, edited.design.assets);
    expect(restoredBefore.project.stitchEditing?.editLayer.operations).toHaveLength(0);
    expect(restoredBefore.project.stitches.find((stitch) => (stitch as { id?: string }).id === target.id)).toMatchObject({ x: target.x, y: target.y });
    const restoredAfter = restoreLightweightSnapshot(afterSnapshot, edited.design.assets);
    expect(restoredAfter.project.stitchEditing?.finalDocument.digest).toBe(moved.finalDocument.digest);
    expect(restoredAfter.project.stitches.find((stitch) => (stitch as { id?: string }).id === target.id)).toMatchObject({ x: target.x + 1.5, y: target.y + 1.5 });
    const cloned = cloneProjectLight(edited);
    expect(cloned.stitchEditing?.finalDocument.digest).toBe(edited.stitchEditing?.finalDocument.digest);
  });

  it('round-trips edits through .aemb and keeps IDs/playback aligned with FinalStitchDocument', () => {
    const { project } = makeReadyProject();
    const editing = project.stitchEditing!;
    const first = editing.basePlan.stitches.find((stitch) => stitch.kind === 'normal')!;
    const moved = StitchEditingService.move(editing, [{ stitchId: first.id, x: first.x + 2, y: first.y + 2 }]);
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    const inserted = StitchEditingService.insert(moved.editing, { afterStitchId: first.id, x: first.x + 1, y: first.y + 1, kind: 'normal', id: 'st_reload' });
    expect(inserted.ok).toBe(true);
    if (!inserted.ok) return;
    const edited = StitchEditingService.applyToProject(project, inserted.editing, { bumpRevision: true });
    const loadedResult = decodeProject(encodeProject(refreshManifest(edited)));
    const loaded = loadedResult.project;
    expect(loadedResult.warnings).toEqual([]);
    expect(loaded.stitchEditing?.finalDocument.digest).toBe(inserted.finalDocument.digest);
    expect(loaded.stitches.map((stitch) => (stitch as { id?: string }).id)).toEqual(
      inserted.finalDocument.stitches.map((stitch) => stitch.id),
    );
    expect(loaded.stitches.some((stitch) => (stitch as { id?: string }).id === 'st_reload')).toBe(true);
    const playback = buildPlaybackIndex(StitchPlanService.effectiveStitches(loaded), StitchPlanService.effectiveColorBlocks(loaded));
    expect(playback.total).toBe(loaded.stitchEditing!.finalDocument.stitches.length);
    expect(playback.stitches).toEqual(loaded.stitchEditing!.finalDocument.stitches);
  });

  it('uses FinalStitchDocument for quality checks and DST export after manual edits', () => {
    const { project, plan } = makeReadyProject();
    expect(evaluateExportReadiness(project).ready).toBe(true);
    const editing = project.stitchEditing!;
    const normal = editing.basePlan.stitches.find((stitch) => stitch.kind === 'normal')!;
    const inserted = StitchEditingService.insert(editing, {
      afterStitchId: normal.id,
      x: normal.x + 0.5,
      y: normal.y + 0.5,
      kind: 'normal',
      id: 'st_quality_export',
    });
    expect(inserted.ok).toBe(true);
    if (!inserted.ok) return;
    const edited = StitchEditingService.applyToProject(project, inserted.editing, { bumpRevision: true });
    expect(edited.runtime?.quality).toBeNull();
    expect(evaluateExportReadiness(edited)).toMatchObject({ ready: false, reason: 'not-verified' });
    const finalNormalCount = edited.stitches.filter((stitch) => stitch.kind === 'normal').length;
    expect(finalNormalCount).toBe(editing.basePlan.stitches.filter((stitch) => stitch.kind === 'normal').length + 1);

    const report = VerificationService.run({ project: edited, plan, checkDeterminism: false });
    const verified: ProjectSnapshot = {
      ...edited,
      runtime: { ...edited.runtime!, quality: report },
      reports: [...edited.reports, { id: report.id, createdAt: report.createdAt, report }],
    };
    expect(report.metrics.stitchCount).toBe(finalNormalCount);
    expect(evaluateExportReadiness(verified).ready).toBe(true);

    let downloaded: Uint8Array | null = null;
    const service = new ExportService({
      download: {
        download: async (_fileName, _mime, bytes) => {
          downloaded = bytes;
          return 'memory://stitch-edit.dst';
        },
      },
    });
    return service
      .exportDstInMemory({
        project: verified,
        plan,
        quality: report,
        finalDocument: verified.stitchEditing!.finalDocument,
        suggestedName: 'stitch-edit',
      })
      .then((outcome) => {
      expect(outcome.saved).toBe(true);
      expect(outcome.record?.stitchCount).toBe(finalNormalCount);
      expect(downloaded).not.toBeNull();
      const decoded = decodeDst(downloaded!);
      expect(decoded.stitches.filter((stitch) => stitch.kind === 'normal')).toHaveLength(finalNormalCount);
      expect(verifyDstRoundTrip(downloaded!, StitchPlanService.effectiveStitches(verified)).ok).toBe(true);
    });
  });

  it('detects re-digitize conflicts and only replaces manual edits after explicit confirmation', () => {
    const { project, plan } = makeReadyProject();
    const editing = project.stitchEditing!;
    expect(StitchEditingService.redigitizeConflict(project)).toMatchObject({ hasConflict: false, operationCount: 0 });
    const target = editing.basePlan.stitches.find((stitch) => stitch.kind === 'normal')!;
    const moved = StitchEditingService.move(editing, [{ stitchId: target.id, x: target.x + 1, y: target.y + 1 }]);
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    const edited = StitchEditingService.applyToProject(project, moved.editing, { bumpRevision: true });
    const conflict = StitchEditingService.redigitizeConflict(edited);
    expect(conflict).toMatchObject({ hasConflict: true, operationCount: 1 });
    expect(conflict.message).toContain('手工针迹编辑');
    expect(() => StitchEditingService.assertRedigitizeAllowed(edited, false)).toThrow(StitchEditConflictError);
    expect(() => StitchEditingService.assertRedigitizeAllowed(edited, true)).not.toThrow();

    // A new base plan replaces the layer only when the caller explicitly decides to.
    const fresh = StitchEditingService.createFromPlan({
      plan,
      stitches: editing.basePlan.stitches,
      colorBlocks: editing.basePlan.colorBlocks,
      now: '2026-12-17T00:10:00.000Z',
    });
    expect(fresh.editLayer.operations).toHaveLength(0);
    expect(fresh.finalDocument.edited).toBe(false);
    expect(fresh.finalDocument.digest).toBe(editing.finalDocument.digest);
  });

  it('does not overwrite raw imported machine documents when stitch edits are applied', () => {
    const base = createEmptyProject({
      id: 'prj_machine_edit',
      name: 'Machine edit safety',
      appVersion: '0.4.0',
      widthMm: 120,
      heightMm: 120,
    });
    const imported = importMachineFileIntoProject(base, {
      fileName: 'events.dst',
      format: 'dst',
      bytes: buildDstWithEvents(),
      canvasWidthMm: 120,
      canvasHeightMm: 120,
      sourceId: 'src_machine_edit',
    });
    const conversion = convertMachineDocumentRecord(imported.project, imported.document.id, {
      canvasWidthMm: 120,
      canvasHeightMm: 120,
      sourceName: 'events',
    });
    const applied = applyArtworkCommit(imported.project, {
      sourceId: imported.sourceRecord.id,
      sourceName: imported.sourceRecord.name,
      candidateRevisionId: `${imported.sourceRecord.id}_r0`,
      objects: conversion.converted.objects,
      mode: 'append',
      machine: {
        documentId: imported.document.id,
        sourceAssetId: imported.asset.id,
        sourceFileName: imported.document.sourceFileName,
        format: 'dst',
      },
    });
    const run = digitize({ design: applied.project.design, embroidery: applied.project.embroidery });
    const plan = createStitchPlanMeta({ project: applied.project, stitches: run.stitches, colorBlocks: run.colorBlocks });
    const editing = StitchEditingService.createFromPlan({ plan, stitches: run.stitches, colorBlocks: run.colorBlocks });
    const withPlan = StitchEditingService.applyToProject(
      {
        ...applied.project,
        runtime: { schemaVersion: 2, run: null, quality: null, validation: [], warnings: [], plan, exports: [] },
      },
      editing,
      { clearQuality: false },
    );
    const target = editing.basePlan.stitches.find((stitch) => stitch.kind === 'normal')!;
    const moved = StitchEditingService.move(editing, [{ stitchId: target.id, x: target.x + 0.5, y: target.y + 0.5 }]);
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    const edited = StitchEditingService.applyToProject(withPlan, moved.editing);
    expect(edited.machineDocuments?.[imported.document.id]).toEqual(imported.document);
    expect(edited.design.assets[imported.asset.id]?.dataBase64).toBe(imported.asset.dataBase64);
    expect(edited.stitchEditing?.finalDocument.stitches.find((stitch) => stitch.id === target.id)).toMatchObject({
      x: target.x + 0.5,
      y: target.y + 0.5,
    });
  });
});
