import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, zipSync } from 'fflate';
import {
  MACHINE_CONVERSION_METHOD,
  PROJECT_ENTRY,
  PROJECT_SCHEMA_VERSION,
  base64ToBytes,
  buildProjectFiles,
  bytesToBase64,
  computeStitchInputDigest,
  createEmbroideryObject,
  createEmptyProject,
  createPathObject,
  decodeProject,
  digitize,
  encodeDst,
  encodeProject,
  parseEmbroideryFile,
  refreshManifest,
  runQualityChecks,
  verifyDstRoundTrip,
  type ProjectSnapshot,
} from '@aemb/core';
import {
  StitchPlanService,
  applyArtworkCommit,
  cloneProjectLight,
  convertMachineDocumentRecord,
  createLightweightSnapshot,
  createProjectVersion,
  evaluateExportReadiness,
  importMachineFileIntoProject,
  machinePreviewSvgForProject,
  orphanMachineSourceRecords,
  restoreLightweightSnapshot,
  restoreProjectVersion,
} from '../index';
import { APP_MACHINE_FIXTURES, buildDstWithEvents } from './machineFixtures';

function blankProject(): ProjectSnapshot {
  return createEmptyProject({
    id: 'prj_machine_app',
    name: 'Machine fidelity app test',
    appVersion: '0.4.0',
    widthMm: 120,
    heightMm: 120,
    now: '2026-12-17T00:00:00.000Z',
  });
}

function importDstProject() {
  const imported = importMachineFileIntoProject(blankProject(), {
    fileName: 'events.dst',
    format: 'dst',
    bytes: buildDstWithEvents(),
    canvasWidthMm: 120,
    canvasHeightMm: 120,
    sourceId: 'src_events',
    now: '2026-12-17T00:00:00.000Z',
  });
  const conversion = convertMachineDocumentRecord(imported.project, imported.document.id, {
    canvasWidthMm: 120,
    canvasHeightMm: 120,
    marginMm: 4,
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
  return { imported, conversion, applied };
}

describe('machine import application service', () => {
  it('retains the original bytes across undo, redo, version rollback and project reload', () => {
    const blank = blankProject();
    const initial = createProjectVersion({ project: blank, label: '空白' });
    const { imported } = importDstProject();
    const redo = createLightweightSnapshot(imported.project);
    const undone = restoreLightweightSnapshot(createLightweightSnapshot(blank), imported.project.design.assets, {
      keepMachinesFrom: imported.project.machineDocuments,
    }).project;
    expect(undone.machineDocuments?.[imported.document.id]).toBe(imported.document);
    expect(undone.stitches).toHaveLength(0);
    const restored = restoreLightweightSnapshot(redo, undone.design.assets);
    expect(restored.missingAssetIds).toEqual([]);
    const old = restoreProjectVersion(initial, restored.project.design.assets);
    expect(old.design.assets[imported.asset.id]?.dataBase64).toBe(imported.asset.dataBase64);
    expect(initial.design.assets).toEqual({});
    expect(redo.design.assets[imported.asset.id]?.dataBase64).toBeUndefined();
    const reopened = decodeProject(encodeProject(restored.project));
    expect(reopened.warnings).toEqual([]);
    expect(base64ToBytes(reopened.project.design.assets[imported.asset.id]!.dataBase64!)).toEqual(buildDstWithEvents());
  });

  it('imports all five formats without auto-converting and reopens with byte-identical raw assets and parsed documents', () => {
    for (const fixture of APP_MACHINE_FIXTURES) {
      const imported = importMachineFileIntoProject(blankProject(), {
        fileName: fixture.fileName,
        format: fixture.format,
        bytes: fixture.bytes,
        canvasWidthMm: 120,
        canvasHeightMm: 120,
        now: '2026-12-17T00:00:00.000Z',
      });
      const parsed = parseEmbroideryFile(fixture.format, fixture.bytes);
      // Raw import is not conversion: no design/embroidery objects are created.
      expect(imported.project.design.objects).toHaveLength(0);
      expect(imported.project.embroidery.objects).toHaveLength(0);
      expect(imported.parsed.stitches).toHaveLength(parsed.stitches.length);
      expect(imported.document.statistics.totalStitches).toBe(parsed.stitches.length);
      expect(imported.document.statistics.normalStitches).toBe(parsed.stitchCount);
      expect(imported.project.design.assets[imported.asset.id]).toBeDefined();
      expect(imported.project.machineDocuments?.[imported.document.id]).toEqual(imported.document);
      expect(imported.previewSvg).toContain('data-machine-document-id');

      const reopened = decodeProject(encodeProject(imported.project));
      expect(reopened.sourceSchemaVersion).toBe(PROJECT_SCHEMA_VERSION);
      expect(reopened.warnings).toEqual([]);
      expect(reopened.project.machineDocuments?.[imported.document.id]).toEqual(imported.document);
      const restoredBytes = base64ToBytes(reopened.project.design.assets[imported.asset.id]!.dataBase64!);
      expect(restoredBytes).toEqual(fixture.bytes);
      expect(bytesToBase64(restoredBytes)).toBe(bytesToBase64(fixture.bytes));
      expect(reopened.project.design.artworkCatalog?.sources[0]).toMatchObject({
        id: imported.sourceRecord.id,
        kind: 'embroidery',
        machineDocumentId: imported.document.id,
        sourceAssetId: imported.asset.id,
      });
    }
  });

  it('preserves DST jump, trim, colour-change and stop events through project save/reopen', () => {
    const imported = importMachineFileIntoProject(blankProject(), {
      fileName: 'events.dst',
      format: 'dst',
      bytes: buildDstWithEvents(),
      canvasWidthMm: 120,
      canvasHeightMm: 120,
      sourceId: 'src_events',
    });
    const reopened = decodeProject(encodeProject(imported.project)).project;
    const document = reopened.machineDocuments?.[imported.document.id]!;
    const kinds = document.stitches.map((stitch) => stitch.kind);
    expect(kinds).toEqual(expect.arrayContaining(['jump', 'trim', 'color-change', 'stop', 'end']));
    expect(document.statistics).toMatchObject({
      totalStitches: document.stitches.length,
      normalStitches: 5,
      jumpCount: 1,
      trimCount: 1,
      colorChangeCount: 1,
      stopCount: 1,
      endCount: 1,
      colorBlockCount: 3,
    });
    expect(document.colorSegments.map((segment) => segment.startedBy)).toEqual(['start', 'color-change', 'stop']);
  });

  it('keeps raw preview separate from explicit conversion, then links converted objects and supports re-digitizing', () => {
    const { imported, conversion, applied } = importDstProject();
    // Preview and conversion are separate operations.
    expect(imported.project.design.objects).toHaveLength(0);
    expect(conversion.document.id).toBe(imported.document.id);
    expect(imported.project.design.objects).toHaveLength(0);
    expect(conversion.converted.objects).toHaveLength(3);
    expect(conversion.converted.conversion?.method).toBe(MACHINE_CONVERSION_METHOD);

    const project = applied.project;
    expect(project.design.objects).toHaveLength(3);
    expect(project.embroidery.objects).toHaveLength(3);
    for (const object of project.design.objects) {
      expect(object.type).toBe('path');
      if (object.type !== 'path') continue;
      expect(object.openContours).toBe(true);
      expect(object.sourceRef).toMatchObject({
        kind: 'machine-embroidery',
        machineDocumentId: imported.document.id,
        assetId: imported.asset.id,
      });
      expect(object.machineConversion).toMatchObject({
        documentId: imported.document.id,
        sourceAssetId: imported.asset.id,
        sourceFormat: 'dst',
        method: MACHINE_CONVERSION_METHOD,
        conversionRecordId: applied.conversion.id,
      });
      expect(object.machineConversion?.lossInfo.length).toBeGreaterThanOrEqual(3);
    }
    expect(applied.conversion).toMatchObject({
      sourceId: imported.sourceRecord.id,
      machineDocumentId: imported.document.id,
      sourceAssetId: imported.asset.id,
      sourceFormat: 'dst',
      conversionMethod: MACHINE_CONVERSION_METHOD,
    });
    expect(applied.conversion.lossInfo?.some((loss) => loss.code === 'original-stitch-type-not-preserved')).toBe(true);
    // Raw data remains untouched after conversion and adoption.
    expect(project.machineDocuments?.[imported.document.id]).toEqual(imported.document);
    expect(base64ToBytes(project.design.assets[imported.asset.id]!.dataBase64!)).toEqual(
      base64ToBytes(imported.asset.dataBase64!),
    );

    // Converted objects remain editable and can be re-digitized with changed stitch settings.
    const beforeRun = digitize({ design: project.design, embroidery: project.embroidery });
    expect(beforeRun.stitches.some((stitch) => stitch.kind === 'normal')).toBe(true);
    const edited = cloneProjectLight(project);
    const first = edited.embroidery.objects[0]!;
    first.stitchType = 'running';
    first.parameters.runningStitchLengthMm = 2.5;
    first.manuallyEdited = true;
    expect(computeStitchInputDigest(edited)).not.toBe(computeStitchInputDigest(project));
    const afterRun = digitize({ design: edited.design, embroidery: edited.embroidery });
    expect(afterRun.stitches.some((stitch) => stitch.kind === 'normal')).toBe(true);
    expect(afterRun.stitches).not.toEqual(beforeRun.stitches);
    expect(edited.embroidery.objects[0]!.manuallyEdited).toBe(true);
    const plan = StitchPlanService.createPlan({
      project: edited,
      stitches: afterRun.stitches,
      colorBlocks: afterRun.colorBlocks,
    });
    expect(StitchPlanService.isFresh(edited, plan)).toBe(true);
  });

  it('keeps raw assets and machine documents after deleting converted objects and the source record, including history snapshots', () => {
    const { imported, applied } = importDstProject();
    const project = cloneProjectLight(applied.project);
    project.design.objects = [];
    project.embroidery.objects = [];
    if (project.design.artworkCatalog) {
      project.design.artworkCatalog = {
        ...project.design.artworkCatalog,
        sources: project.design.artworkCatalog.sources.filter((source) => source.id !== imported.sourceRecord.id),
      };
    }
    const reopened = decodeProject(encodeProject(refreshManifest(project))).project;
    expect(reopened.design.objects).toHaveLength(0);
    expect(reopened.design.artworkCatalog?.sources).toHaveLength(0);
    expect(reopened.machineDocuments?.[imported.document.id]).toEqual(imported.document);
    expect(base64ToBytes(reopened.design.assets[imported.asset.id]!.dataBase64!)).toEqual(
      base64ToBytes(imported.asset.dataBase64!),
    );
    expect(reopened.design.artworkCatalog?.conversions).toHaveLength(1);
    // Reopening re-exposes the raw document even though its source record was removed.
    const orphanRecords = orphanMachineSourceRecords(
      reopened,
      (reopened.design.artworkCatalog?.sources ?? [])
        .map((source) => source.machineDocumentId)
        .filter((id): id is string => typeof id === 'string'),
    );
    expect(orphanRecords).toHaveLength(1);
    expect(orphanRecords[0]).toMatchObject({
      kind: 'embroidery',
      machineDocumentId: imported.document.id,
      sourceAssetId: imported.asset.id,
    });
    expect(machinePreviewSvgForProject(reopened, imported.document.id)).toContain('data-machine-document-id');

    const snapshot = createLightweightSnapshot(applied.project);
    const restored = restoreLightweightSnapshot(snapshot, applied.project.design.assets);
    expect(restored.project.machineDocuments?.[imported.document.id]).toEqual(imported.document);
    expect(restored.project.design.objects).toHaveLength(3);
  });

  it('migrates v2 projects to v3 without fabricating raw machine data, then supports new machine imports', () => {
    const legacy = blankProject();
    const legacyPath = createPathObject({
      name: 'legacy.dst · 色 1',
      rings: [[{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 30 }]],
      fillColor: '#111111',
      sourceRef: { kind: 'manual', tool: 'import-dst' },
      zOrder: 0,
    });
    legacyPath.openContours = true;
    legacy.design.objects.push(legacyPath);
    legacy.embroidery.objects.push(
      createEmbroideryObject(legacyPath.id, 'th_black', 'running', 0, {
        underlay: 'none',
        pullCompensationMm: 0,
        runningStitchLengthMm: 1,
      }),
    );
    delete legacy.machineDocuments;
    const files = buildProjectFiles(legacy);
    delete files[PROJECT_ENTRY.machines];
    delete files[PROJECT_ENTRY.checksums];
    const manifest = JSON.parse(strFromU8(files[PROJECT_ENTRY.manifest]!)) as Record<string, unknown>;
    manifest.schemaVersion = 2;
    delete manifest.machineDocumentCount;
    delete manifest.machineAssetCount;
    files[PROJECT_ENTRY.manifest] = strToU8(JSON.stringify(manifest));
    const loaded = decodeProject(zipSync(files));
    expect(loaded.sourceSchemaVersion).toBe(2);
    expect(loaded.warnings.some((warning) => warning.code === 'legacy-schema-v2')).toBe(true);
    expect(loaded.project.machineDocuments).toBeUndefined();
    expect(Object.values(loaded.project.design.assets).some((asset) => asset.kind === 'import-embroidery')).toBe(false);

    const imported = importMachineFileIntoProject(loaded.project, {
      fileName: 'events.dst',
      format: 'dst',
      bytes: buildDstWithEvents(),
      canvasWidthMm: 120,
      canvasHeightMm: 120,
      sourceId: 'src_after_migration',
    });
    const reopened = decodeProject(encodeProject(imported.project));
    expect(reopened.sourceSchemaVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(reopened.warnings.some((warning) => warning.code === 'legacy-schema-v2')).toBe(false);
    expect(Object.keys(reopened.project.machineDocuments ?? {})).toEqual([imported.document.id]);
  });

  it('keeps DST export and the quality gate working for converted machine objects', () => {
    const { applied } = importDstProject();
    const project = cloneProjectLight(applied.project);
    const run = digitize({ design: project.design, embroidery: project.embroidery });
    const plan = StitchPlanService.createPlan({
      project,
      stitches: run.stitches,
      colorBlocks: run.colorBlocks,
      engine: { id: 'builtin-digitizer', version: '0.2.0' },
      durationMs: 1,
    });
    const rawQuality = runQualityChecks({
      design: project.design,
      embroidery: project.embroidery,
      stitches: run.stitches,
      colorBlocks: run.colorBlocks,
      planId: plan.id,
      inputDigest: plan.inputDigest,
    });
    const report = StitchPlanService.bindQualityReport(rawQuality, plan);
    project.stitches = run.stitches;
    project.colorBlocks = run.colorBlocks;
    project.runtime = {
      ...(project.runtime ?? {
        schemaVersion: 2,
        run: null,
        quality: null,
        validation: [],
        warnings: [],
        plan: null,
        exports: [],
      }),
      plan,
      quality: report,
    };
    project.reports = [{ id: report.id, createdAt: report.createdAt, report }];

    expect(evaluateExportReadiness(project).ready).toBe(true);
    const bytes = encodeDst(project.stitches, { name: 'MACHINE' });
    const verification = verifyDstRoundTrip(bytes, project.stitches);
    expect(verification.ok).toBe(true);
    expect(verification.decoded.normal).toBeGreaterThan(0);
  });
});
