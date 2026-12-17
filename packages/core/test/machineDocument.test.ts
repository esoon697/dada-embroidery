import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, zipSync } from 'fflate';
import {
  MACHINE_CONVERSION_METHOD,
  MACHINE_CONVERSION_TOOL_VERSION,
  MACHINE_DOCUMENT_SCHEMA_VERSION,
  PROJECT_ENTRY,
  PROJECT_MACHINE_FILE_SCHEMA_VERSION,
  PROJECT_SCHEMA_VERSION,
  appendConversionRecord,
  base64ToBytes,
  buildProjectFiles,
  bytesToBase64,
  computeStitchInputDigest,
  convertMachineDocumentToObjects,
  createAsset,
  createEmbroideryObject,
  createEmptyArtworkCatalog,
  createEmptyProject,
  createImportedMachineDocument,
  createPathObject,
  decodeDst,
  decodeProject,
  digitize,
  encodeDst,
  encodeDstRecord,
  encodeProject,
  embroideryFileMime,
  fnv1a64,
  machineDocumentPreviewSvg,
  parseEmbroideryFile,
  refreshManifest,
  upsertArtworkSourceRecord,
  verifyDstRoundTrip,
  type ImportedMachineDocument,
  type Stitch,
} from '../src/index.js';
import { MACHINE_FIXTURES, buildDstWithEvents } from './machineFixtures.js';

function projectWithMachine(fixture: (typeof MACHINE_FIXTURES)[number]) {
  const now = '2026-12-17T00:00:00.000Z';
  const project = createEmptyProject({
    id: 'prj_machine',
    name: 'Machine fidelity',
    appVersion: '0.4.0',
    widthMm: 120,
    heightMm: 120,
    now,
  });
  const parsed = parseEmbroideryFile(fixture.format, fixture.bytes);
  const asset = createAsset({
    kind: 'import-embroidery',
    mime: embroideryFileMime(fixture.format),
    dataBase64: bytesToBase64(fixture.bytes),
    widthPx: 0,
    heightPx: 0,
    fileName: fixture.fileName,
    provenance: { format: fixture.format, parser: 'phase1@1' },
  });
  const doc = createImportedMachineDocument({
    parsed,
    bytes: fixture.bytes,
    fileName: fixture.fileName,
    assetId: asset.id,
    id: 'mdoc_fixture',
    now,
  });
  project.design.assets[asset.id] = asset;
  project.machineDocuments = { [doc.id]: doc };
  const converted = convertMachineDocumentToObjects(doc, {
    canvasWidthMm: 120,
    canvasHeightMm: 120,
    marginMm: 4,
    sourceName: 'fixture',
  });
  project.design.objects.push(...converted.objects);
  project.embroidery.objects.push(
    ...converted.objects.map((object, index) =>
      createEmbroideryObject(object.id, 'th_black', 'running', index, {
        underlay: 'none',
        pullCompensationMm: 0,
        runningStitchLengthMm: 1,
      }),
    ),
  );
  const sourceId = 'src_machine';
  const catalog = upsertArtworkSourceRecord(createEmptyArtworkCatalog(), {
    id: sourceId,
    name: fixture.fileName,
    kind: 'embroidery',
    role: 'production',
    status: 'ready',
    createdAt: now,
    updatedAt: now,
    machineDocumentId: doc.id,
    sourceAssetId: asset.id,
    fileName: fixture.fileName,
  });
  const { catalog: withConversion, record } = appendConversionRecord(catalog, {
    sourceId,
    sourceName: fixture.fileName,
    sourceRevisionId: `${sourceId}_r0`,
    mode: 'append',
    createdObjectIds: converted.objects.map((object) => object.id),
    updatedObjectIds: [],
    removedObjectIds: [],
    manualAffectedObjectIds: [],
    toolVersion: MACHINE_CONVERSION_TOOL_VERSION,
    machineDocumentId: doc.id,
    sourceAssetId: asset.id,
    sourceFormat: fixture.format,
    conversionMethod: MACHINE_CONVERSION_METHOD,
    lossInfo: converted.conversion?.lossInfo,
  });
  for (const object of converted.objects) {
    if (object.machineConversion) object.machineConversion.conversionRecordId = record.id;
  }
  project.design.artworkCatalog = withConversion;
  return { project: refreshManifest(project), parsed, asset, doc, objects: converted.objects, record, sourceId };
}

describe('ImportedMachineDocument raw fidelity', () => {
  it('stores exact parsed stitch counts, colour segments and raw preview for all five formats', () => {
    for (const fixture of MACHINE_FIXTURES) {
      const parsed = parseEmbroideryFile(fixture.format, fixture.bytes);
      const doc = createImportedMachineDocument({
        parsed,
        bytes: fixture.bytes,
        fileName: fixture.fileName,
        assetId: `ast_${fixture.format}`,
        id: `mdoc_${fixture.format}`,
        now: '2026-12-17T00:00:00.000Z',
      });
      expect(doc.schemaVersion).toBe(MACHINE_DOCUMENT_SCHEMA_VERSION);
      expect(doc.stitches).toEqual(parsed.stitches);
      expect(doc.statistics.totalStitches).toBe(parsed.stitches.length);
      expect(doc.statistics.normalStitches).toBe(parsed.stitchCount);
      expect(doc.sourceByteLength).toBe(fixture.bytes.length);
      expect(doc.sourceContentHash).toBe(fnv1a64(fixture.bytes));
      expect(doc.palette).toEqual(parsed.palette);
      const countKind = (kind: string): number => doc.stitches.filter((stitch) => stitch.kind === kind).length;
      expect(doc.statistics.normalStitches).toBe(countKind('stitch'));
      expect(doc.statistics.jumpCount).toBe(countKind('jump'));
      expect(doc.statistics.trimCount).toBe(countKind('trim'));
      expect(doc.statistics.colorChangeCount).toBe(countKind('color-change'));
      expect(doc.statistics.stopCount).toBe(countKind('stop'));
      expect(doc.statistics.endCount).toBe(countKind('end'));
      // Colour segments cover every raw record exactly once, in order.
      let cursor = 0;
      for (const segment of doc.colorSegments) {
        expect(segment.startStitch).toBe(cursor);
        expect(segment.endStitch).toBeGreaterThan(segment.startStitch);
        cursor = segment.endStitch;
      }
      expect(cursor).toBe(doc.stitches.length);
      const preview = machineDocumentPreviewSvg(doc, { widthMm: 120, heightMm: 120 });
      expect(preview).toContain(`data-machine-document-id="${doc.id}"`);
      expect(preview).toContain('<svg');
    }
  });

  it('preserves jump, trim, colour-change, stop and end events for DST', () => {
    const bytes = buildDstWithEvents();
    const parsed = parseEmbroideryFile('dst', bytes);
    const doc = createImportedMachineDocument({
      parsed,
      bytes,
      fileName: 'events.dst',
      assetId: 'ast_events',
      id: 'mdoc_events',
    });
    const kinds = doc.stitches.map((stitch) => stitch.kind);
    expect(kinds).toContain('jump');
    expect(kinds).toContain('trim');
    expect(kinds).toContain('color-change');
    expect(kinds).toContain('stop');
    expect(kinds).toContain('end');
    expect(doc.statistics.trimCount).toBe(1);
    expect(doc.statistics.colorChangeCount).toBe(1);
    expect(doc.statistics.stopCount).toBe(1);
    expect(doc.statistics.endCount).toBe(1);
    expect(doc.colorSegments).toHaveLength(3);
    expect(doc.colorSegments.map((segment) => segment.startedBy)).toEqual(['start', 'color-change', 'stop']);

    const preview = machineDocumentPreviewSvg(doc, { widthMm: 120, heightMm: 120 });
    expect(preview).toContain('data-event="trim"');
    expect(preview).toContain('data-event="color-change"');
    expect(preview).toContain('data-event="stop"');
    // Raw preview is read-only and does not create converted objects.
    expect(doc.stitches).toEqual(parsed.stitches);
  });

  it('converts a machine document into provenance-bearing editable paths without mutating the raw document', () => {
    const fixture = MACHINE_FIXTURES[0]!;
    const parsed = parseEmbroideryFile(fixture.format, fixture.bytes);
    const doc = createImportedMachineDocument({
      parsed,
      bytes: fixture.bytes,
      fileName: fixture.fileName,
      assetId: 'ast_dst',
      id: 'mdoc_dst',
    });
    const before = JSON.stringify(doc);
    const converted = convertMachineDocumentToObjects(doc, {
      canvasWidthMm: 120,
      canvasHeightMm: 120,
      marginMm: 4,
      sourceName: 'events',
    });
    expect(JSON.stringify(doc)).toBe(before);
    expect(converted.objects).toHaveLength(3);
    expect(converted.conversion?.method).toBe(MACHINE_CONVERSION_METHOD);
    expect(converted.conversion?.lossInfo.some((loss) => loss.code === 'original-stitch-type-not-preserved')).toBe(true);
    for (const object of converted.objects) {
      expect(object.openContours).toBe(true);
      expect(object.sourceRef).toMatchObject({
        kind: 'machine-embroidery',
        assetId: 'ast_dst',
        machineDocumentId: 'mdoc_dst',
        format: 'dst',
        fileName: fixture.fileName,
      });
      expect(object.machineConversion).toMatchObject({
        documentId: 'mdoc_dst',
        sourceAssetId: 'ast_dst',
        sourceFileName: fixture.fileName,
        sourceFormat: 'dst',
        method: MACHINE_CONVERSION_METHOD,
        toolVersion: MACHINE_CONVERSION_TOOL_VERSION,
      });
      expect(object.machineConversion?.sourceStitchRange.endStitch).toBeGreaterThan(
        object.machineConversion?.sourceStitchRange.startStitch ?? 0,
      );
      expect(object.machineConversion?.lossInfo.length).toBeGreaterThanOrEqual(3);
    }
    expect(converted.objects.map((object) => object.machineConversion?.colorSegmentIndex)).toEqual([0, 1, 2]);
  });

  it('keeps converted paths editable and re-digitizable after changing stitch settings', () => {
    const fixture = MACHINE_FIXTURES[0]!;
    const { project } = projectWithMachine(fixture);
    const beforeDigest = computeStitchInputDigest(project);
    const beforeRun = digitize({ design: project.design, embroidery: project.embroidery });
    expect(beforeRun.stitches.some((stitch) => stitch.kind === 'normal')).toBe(true);

    const edited = structuredClone(project);
    const first = edited.embroidery.objects[0]!;
    first.stitchType = 'running';
    first.parameters.runningStitchLengthMm = 2.5;
    first.manuallyEdited = true;
    const afterDigest = computeStitchInputDigest(edited);
    expect(afterDigest).not.toBe(beforeDigest);
    const afterRun = digitize({ design: edited.design, embroidery: edited.embroidery });
    expect(afterRun.stitches.some((stitch) => stitch.kind === 'normal')).toBe(true);
    expect(edited.embroidery.objects[0]!.manuallyEdited).toBe(true);
    expect(afterRun.stitches).not.toEqual(beforeRun.stitches);
  });
});

describe('aemb v3 machine persistence', () => {
  it('round-trips raw machine assets, parsed documents, source records, conversion records and object links', () => {
    const fixture = MACHINE_FIXTURES[0]!;
    const { project, asset, doc, objects, record, sourceId } = projectWithMachine(fixture);
    const bytes = encodeProject(project);
    const loaded = decodeProject(bytes);
    expect(loaded.sourceSchemaVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.files).toContain(PROJECT_ENTRY.machines);
    expect(loaded.project.manifest.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(loaded.project.manifest.machineDocumentCount).toBe(1);
    expect(loaded.project.manifest.machineAssetCount).toBe(1);

    const restoredDoc = loaded.project.machineDocuments?.[doc.id];
    expect(restoredDoc).toBeDefined();
    expect(restoredDoc).toEqual(doc);
    const restoredAsset = loaded.project.design.assets[asset.id];
    expect(restoredAsset?.kind).toBe('import-embroidery');
    expect(bytesToBase64(base64ToBytes(restoredAsset!.dataBase64!))).toBe(bytesToBase64(fixture.bytes));
    expect(base64ToBytes(restoredAsset!.dataBase64!)).toEqual(fixture.bytes);

    expect(loaded.project.design.objects).toHaveLength(objects.length);
    for (const object of loaded.project.design.objects) {
      if (object.type !== 'path') continue;
      expect(object.machineConversion).toMatchObject({
        documentId: doc.id,
        sourceAssetId: asset.id,
        conversionRecordId: record.id,
      });
      expect(object.sourceRef.kind).toBe('machine-embroidery');
    }
    const catalog = loaded.project.design.artworkCatalog!;
    expect(catalog.sources.find((source) => source.id === sourceId)).toMatchObject({
      machineDocumentId: doc.id,
      sourceAssetId: asset.id,
      kind: 'embroidery',
    });
    expect(catalog.conversions.find((item) => item.id === record.id)).toMatchObject({
      machineDocumentId: doc.id,
      sourceAssetId: asset.id,
      sourceFormat: 'dst',
      conversionMethod: MACHINE_CONVERSION_METHOD,
    });
    expect(catalog.conversions.find((item) => item.id === record.id)?.lossInfo?.length).toBeGreaterThan(0);

    const again = decodeProject(encodeProject(loaded.project));
    expect(again.project.machineDocuments?.[doc.id]).toEqual(doc);
    expect(again.project.design.artworkCatalog?.conversions).toHaveLength(1);
  });

  it('keeps raw assets and parsed machine data after converted objects and the source record are deleted', () => {
    const fixture = MACHINE_FIXTURES[2]!;
    const { project, asset, doc, sourceId } = projectWithMachine(fixture);
    project.design.objects = [];
    project.embroidery.objects = [];
    if (project.design.artworkCatalog) {
      project.design.artworkCatalog = {
        ...project.design.artworkCatalog,
        sources: project.design.artworkCatalog.sources.filter((source) => source.id !== sourceId),
      };
    }
    const loaded = decodeProject(encodeProject(refreshManifest(project)));
    expect(loaded.project.design.objects).toHaveLength(0);
    expect(loaded.project.machineDocuments?.[doc.id]).toEqual(doc);
    expect(loaded.project.design.assets[asset.id]?.dataBase64).toBeDefined();
    expect(base64ToBytes(loaded.project.design.assets[asset.id]!.dataBase64!)).toEqual(fixture.bytes);
    expect(loaded.project.design.artworkCatalog?.conversions).toHaveLength(1);
  });

  it('migrates v2 projects to v3 without fabricating raw machine documents or assets', () => {
    const now = '2026-12-17T00:00:00.000Z';
    const project = createEmptyProject({
      id: 'prj_legacy_v2',
      name: 'Legacy v2',
      appVersion: '0.3.0',
      widthMm: 120,
      heightMm: 120,
      now,
    });
    const legacyPath = createPathObject({
      name: 'legacy.dst · 色 1',
      rings: [[{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 30 }]],
      fillColor: '#111111',
      sourceRef: { kind: 'manual', tool: 'import-dst' },
      zOrder: 0,
    });
    legacyPath.openContours = true;
    project.design.objects.push(legacyPath);
    project.embroidery.objects.push(
      createEmbroideryObject(legacyPath.id, 'th_black', 'running', 0, { underlay: 'none', pullCompensationMm: 0 }),
    );
    delete project.machineDocuments;
    const files = buildProjectFiles(project);
    delete files[PROJECT_ENTRY.machines];
    delete files[PROJECT_ENTRY.checksums];
    const manifest = JSON.parse(strFromU8(files[PROJECT_ENTRY.manifest]!)) as Record<string, unknown>;
    manifest.schemaVersion = 2;
    delete manifest.machineDocumentCount;
    delete manifest.machineAssetCount;
    files[PROJECT_ENTRY.manifest] = strToU8(JSON.stringify(manifest));
    const planFile = JSON.parse(strFromU8(files[PROJECT_ENTRY.plan]!)) as Record<string, unknown>;
    planFile.schemaVersion = 2;
    files[PROJECT_ENTRY.plan] = strToU8(JSON.stringify(planFile));

    const loaded = decodeProject(zipSync(files));
    expect(loaded.sourceSchemaVersion).toBe(2);
    expect(loaded.warnings.some((warning) => warning.code === 'legacy-schema-v2')).toBe(true);
    expect(loaded.project.machineDocuments).toBeUndefined();
    expect(Object.values(loaded.project.design.assets).some((asset) => asset.kind === 'import-embroidery')).toBe(false);
    const object = loaded.project.design.objects[0]!;
    expect(object.type).toBe('path');
    if (object.type === 'path') {
      expect(object.machineConversion).toBeUndefined();
      expect(object.sourceRef.kind).toBe('manual');
    }

    const resaved = decodeProject(encodeProject(loaded.project));
    expect(resaved.sourceSchemaVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(resaved.project.manifest.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(resaved.warnings.some((warning) => warning.code === 'legacy-schema-v2')).toBe(false);
    expect(resaved.project.machineDocuments).toEqual({});
    expect(Object.values(resaved.project.design.assets).some((asset) => asset.kind === 'import-embroidery')).toBe(false);
  });

  it('rejects unknown project, machines.json and machine-document schema versions', () => {
    const { project } = projectWithMachine(MACHINE_FIXTURES[0]!);
    const files = buildProjectFiles(project);

    const newerProject = { ...files };
    const manifest = JSON.parse(strFromU8(files[PROJECT_ENTRY.manifest]!)) as Record<string, unknown>;
    manifest.schemaVersion = PROJECT_SCHEMA_VERSION + 1;
    newerProject[PROJECT_ENTRY.manifest] = strToU8(JSON.stringify(manifest));
    expect(() => decodeProject(zipSync(newerProject))).toThrow(/newer/i);

    const newerMachines = { ...files };
    const machineFile = JSON.parse(strFromU8(files[PROJECT_ENTRY.machines]!)) as Record<string, unknown>;
    machineFile.schemaVersion = PROJECT_MACHINE_FILE_SCHEMA_VERSION + 1;
    newerMachines[PROJECT_ENTRY.machines] = strToU8(JSON.stringify(machineFile));
    expect(() => decodeProject(zipSync(newerMachines))).toThrow(/machines\.json schemaVersion 2 is unsupported/i);

    const newerDocument = { ...files };
    const machineDocumentFile = JSON.parse(strFromU8(files[PROJECT_ENTRY.machines]!)) as {
      schemaVersion: number;
      documents: ImportedMachineDocument[];
    };
    machineDocumentFile.documents[0]!.schemaVersion = MACHINE_DOCUMENT_SCHEMA_VERSION + 1;
    newerDocument[PROJECT_ENTRY.machines] = strToU8(JSON.stringify(machineDocumentFile));
    expect(() => decodeProject(zipSync(newerDocument))).toThrow(/schemaVersion 2 is unsupported/i);
  });
});

describe('DST stop roundtrip regression', () => {
  it('encodes and decodes stop separately from color-change and verifies both', () => {
    expect(Array.from(encodeDstRecord(0, 0, 'stop'))).toEqual([0, 0, 0]);
    const stitches: Stitch[] = [
      { x: 0, y: 0, kind: 'jump' },
      { x: 10, y: 10, kind: 'normal' },
      { x: 20, y: 10, kind: 'normal' },
      { x: 20, y: 10, kind: 'trim' },
      { x: 30, y: 10, kind: 'normal' },
      { x: 30, y: 10, kind: 'color-change' },
      { x: 35, y: 15, kind: 'normal' },
      { x: 35, y: 15, kind: 'stop' },
      { x: 40, y: 20, kind: 'normal' },
      { x: 40, y: 20, kind: 'end' },
    ];
    const bytes = encodeDst(stitches, { name: 'STOP-CHECK' });
    const decoded = decodeDst(bytes);
    expect(decoded.stitches.filter((stitch) => stitch.kind === 'stop')).toHaveLength(1);
    expect(decoded.stitches.filter((stitch) => stitch.kind === 'color-change')).toHaveLength(1);
    const report = verifyDstRoundTrip(bytes, stitches);
    expect(report.ok).toBe(true);
    expect(report.source).toMatchObject({ colorChanges: 1, stops: 1, markerEvents: 2 });
    expect(report.decoded).toMatchObject({ colorChanges: 1, stops: 1 });
  });
});
