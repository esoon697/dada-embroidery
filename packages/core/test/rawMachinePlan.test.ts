import { describe, expect, it } from 'vitest';
import {
  MACHINE_SOURCE_ENGINE_ID,
  advancePlaybackCursor,
  buildPlaybackIndex,
  computeStatistics,
  createBaseStitchPlan,
  createEmptyProject,
  createImportedMachineDocument,
  createMachineStitchPlanMeta,
  createStitchEditingState,
  decodeProject,
  encodeProject,
  evaluatePlanStatus,
  machineDocumentToStitchData,
  parseEmbroideryFile,
  type ImportedMachineDocument,
} from '../src/index.js';
import { buildDstWithEvents } from './machineFixtures.js';

function rawDocument(): { document: ImportedMachineDocument; bytes: Uint8Array } {
  const bytes = buildDstWithEvents();
  const parsed = parseEmbroideryFile('dst', bytes);
  const document = createImportedMachineDocument({
    parsed,
    bytes,
    fileName: 'raw-events.dst',
    assetId: 'asset_raw_events',
    id: 'mdoc_raw_events',
    now: '2026-12-22T00:00:00.000Z',
  });
  return { document, bytes };
}

describe('raw machine document stitch source', () => {
  it('maps original machine records 1:1 into Stitch data without resampling or conversion', () => {
    const { document } = rawDocument();
    const { stitches, colorBlocks } = machineDocumentToStitchData(document);
    expect(stitches).toHaveLength(document.stitches.length);
    for (let index = 0; index < document.stitches.length; index += 1) {
      const raw = document.stitches[index]!;
      const stitch = stitches[index]!;
      expect(stitch.x).toBe(raw.x);
      expect(stitch.y).toBe(raw.y);
      expect(stitch.kind).toBe(raw.kind === 'stitch' ? 'normal' : raw.kind);
    }
    // Event kinds survive in original order.
    expect(stitches.some((stitch) => stitch.kind === 'jump')).toBe(true);
    expect(stitches.some((stitch) => stitch.kind === 'trim')).toBe(true);
    expect(stitches.some((stitch) => stitch.kind === 'color-change')).toBe(true);
    expect(stitches.some((stitch) => stitch.kind === 'stop')).toBe(true);
    expect(stitches.some((stitch) => stitch.kind === 'end')).toBe(true);
    expect(colorBlocks).toHaveLength(document.colorSegments.length);
    expect(colorBlocks[0]!.startStitch).toBe(0);
    expect(colorBlocks[colorBlocks.length - 1]!.endStitch).toBe(stitches.length - 1);
    for (let index = 1; index < colorBlocks.length; index += 1) {
      expect(colorBlocks[index]!.startStitch).toBe(colorBlocks[index - 1]!.endStitch + 1);
    }
    expect(colorBlocks.reduce((sum, block) => sum + block.stitchCount, 0)).toBe(document.statistics.normalStitches);
  });

  it('creates a fresh raw plan tied to the machine document hash and round-trips through project persistence', () => {
    const { document, bytes } = rawDocument();
    const { stitches, colorBlocks } = machineDocumentToStitchData(document);
    const project = createEmptyProject({
      id: 'prj_raw_plan',
      name: 'Raw plan',
      appVersion: '0.2.0',
      widthMm: 120,
      heightMm: 120,
      now: '2026-12-22T00:00:00.000Z',
    });
    project.machineDocuments = { [document.id]: document };
    project.design.assets[document.sourceAssetId] = {
      id: document.sourceAssetId,
      kind: 'import-embroidery',
      mime: 'application/vnd.aemb.embroidery.dst',
      dataBase64: Buffer.from(bytes).toString('base64'),
      widthPx: 0,
      heightPx: 0,
      contentHash: document.sourceContentHash,
      fileName: document.sourceFileName,
      createdAt: document.importedAt,
    };
    const plan = createMachineStitchPlanMeta({
      projectId: project.manifest.id,
      revision: 0,
      document,
      stitches,
      colorBlocks,
      id: 'plan_raw',
      createdAt: '2026-12-22T00:00:00.000Z',
    });
    expect(plan.engine.id).toBe(MACHINE_SOURCE_ENGINE_ID);
    expect(plan.engine.version).toBe(document.parser.version);
    expect(plan.source).toEqual({
      kind: 'machine-document',
      documentId: document.id,
      sourceAssetId: document.sourceAssetId,
      sourceContentHash: document.sourceContentHash,
      format: 'dst',
      parserId: document.parser.id,
      parserVersion: document.parser.version,
    });
    expect(plan.parameterSnapshot).toBeUndefined();
    expect(plan.inputDigest).toMatch(/^[0-9a-f]{16}$/);

    const basePlan = createBaseStitchPlan({ plan, stitches, colorBlocks });
    const editing = createStitchEditingState(basePlan, '2026-12-22T00:00:00.000Z');
    expect(editing.finalDocument.edited).toBe(false);
    expect(editing.finalDocument.stitches).toHaveLength(stitches.length);
    expect(editing.finalDocument.stitches.every((stitch) => typeof stitch.id === 'string')).toBe(true);
    expect(computeStatistics(editing.finalDocument.stitches, editing.finalDocument.colorBlocks).normal).toBe(
      document.statistics.normalStitches,
    );
    const playback = buildPlaybackIndex(editing.finalDocument.stitches, editing.finalDocument.colorBlocks);
    expect(playback.total).toBe(stitches.length);
    expect(advancePlaybackCursor(0, 100, { baseDurationMs: 1000, speed: 1, totalStitches: stitches.length }, stitches.length)).toBeGreaterThan(0);

    project.stitches = editing.finalDocument.stitches;
    project.colorBlocks = editing.finalDocument.colorBlocks;
    project.stitchEditing = editing;
    project.runtime = {
      ...project.runtime!,
      plan,
      run: null,
      quality: null,
    };
    expect(evaluatePlanStatus(project).fresh).toBe(true);

    const reopened = decodeProject(encodeProject(project)).project;
    expect(reopened.runtime?.plan?.source?.kind).toBe('machine-document');
    expect(reopened.runtime?.plan?.id).toBe(plan.id);
    expect(reopened.stitchEditing?.finalDocument.edited).toBe(false);
    expect(evaluatePlanStatus(reopened).fresh).toBe(true);
    expect(reopened.machineDocuments?.[document.id]?.sourceContentHash).toBe(document.sourceContentHash);
  });

  it('marks the raw plan stale when its machine document changes or disappears', () => {
    const { document } = rawDocument();
    const { stitches, colorBlocks } = machineDocumentToStitchData(document);
    const project = createEmptyProject({
      id: 'prj_raw_stale',
      name: 'Raw stale',
      appVersion: '0.2.0',
      widthMm: 120,
      heightMm: 120,
    });
    project.machineDocuments = { [document.id]: document };
    const plan = createMachineStitchPlanMeta({
      projectId: project.manifest.id,
      document,
      stitches,
      colorBlocks,
    });
    project.runtime = { ...project.runtime!, plan };
    expect(evaluatePlanStatus(project).fresh).toBe(true);

    const changed = {
      ...project,
      machineDocuments: {
        [document.id]: { ...document, sourceContentHash: '0000000000000000' },
      },
    };
    expect(evaluatePlanStatus(changed).fresh).toBe(false);
    expect(evaluatePlanStatus({ ...project, machineDocuments: {} }).fresh).toBe(false);
  });
});
