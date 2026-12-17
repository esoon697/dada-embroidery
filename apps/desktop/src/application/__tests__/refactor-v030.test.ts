import { describe, expect, it } from 'vitest';
import {
  createEmbroideryObject,
  createEmptyProject,
  createPathObject,
  decodeProject,
  encodeProject,
  type EngineCapabilities,
  type PathObject,
  type ProjectSnapshot,
  type QualityReport,
} from '@aemb/core';
import {
  applyArtworkCommit,
  candidateDigestOf,
  previewArtworkCommit,
  prepareCandidateObjects,
} from '../ArtworkCommitService';
import { cloneProjectLight } from '../HistoryService';
import { parameterSpecsFor, supportedStitchTypes, availableEngineChoices } from '../EngineCapabilityService';
import { issueCounts, presentIssues } from '../ValidationPresentation';
import { StitchPlanService } from '../StitchPlanService';
import { createInitialShellState, shellReducer, shellStateFromSearch } from '../../state/shellSlice';

function square(x: number, y: number, size: number) {
  return [
    { x, y },
    { x: x + size, y },
    { x: x + size, y: y + size },
    { x, y: y + size },
  ];
}

function candidate(name: string, x = 20): PathObject {
  return createPathObject({
    name,
    rings: [square(x, 20, 30)],
    fillColor: '#c62828',
    sourceRef: { kind: 'manual', tool: 'test' },
    zOrder: 0,
  });
}

function blankProject(): ProjectSnapshot {
  return createEmptyProject({
    id: 'prj_test',
    name: 'Artwork commit test',
    appVersion: '0.3.0',
    widthMm: 120,
    heightMm: 120,
  });
}

function builtinEngine(overrides: Partial<EngineCapabilities> = {}): EngineCapabilities {
  return {
    id: 'builtin-digitizer',
    displayName: 'Built-in Digitizer',
    version: '0.2.0',
    stitchTypes: ['fill', 'tatami', 'satin', 'running'],
    exportFormats: ['dst'],
    importFormats: ['svg'],
    supportsUnderlay: true,
    supportsPullCompensation: true,
    supportsAngle: true,
    maxDesignMm: { width: 200, height: 200 },
    minDensityMm: 0.2,
    maxDensityMm: 1.2,
    notes: ['deterministic'],
    ...overrides,
  };
}

describe('unified editor shell contract', () => {
  it('models the inspector panel and modal overlay as UI state of one editor workspace (no page routing)', () => {
    const base = createInitialShellState();
    expect(base).toMatchObject({ screen: 'launcher', workspace: 'artwork', overlay: null, embroideryPanel: 'properties' });
    const workbench = shellReducer(base, { type: 'enter-workbench' });
    const issues = shellReducer(workbench, { type: 'set-embroidery-panel', panel: 'issues' });
    expect(issues).toMatchObject({ workspace: 'artwork', embroideryPanel: 'issues' });
    const exported = shellReducer(issues, { type: 'open-overlay', overlay: 'export' });
    expect(exported.overlay).toBe('export');
    expect(shellReducer(exported, { type: 'close-overlay' })).toMatchObject({
      workspace: 'artwork',
      embroideryPanel: 'issues',
      overlay: null,
    });
    expect(shellStateFromSearch('?workspace=embroidery&panel=craft')).toMatchObject({
      screen: 'workbench',
      embroideryPanel: 'craft',
    });
  });
});

describe('Artwork source -> candidate -> pattern commit chain', () => {
  it('appends candidate objects with stable source links and a conversion record', () => {
    const project = blankProject();
    const objects = [candidate('A'), candidate('B', 60)];
    const digest = candidateDigestOf(objects);
    const preview = previewArtworkCommit(project, { sourceId: 'src_1', objects, mode: 'append' });
    expect(preview).toMatchObject({ added: 2, updated: 0, unchanged: 0, removed: 0, requiresManualConfirmation: false });

    const prepared = prepareCandidateObjects(objects, 'src_1');
    expect(prepared.map((item) => item.sourceRef.regionKey)).toEqual(['region_0', 'region_1']);

    const result = applyArtworkCommit(project, {
      sourceId: 'src_1',
      sourceName: 'Test source',
      candidateRevisionId: 'src_1_r0',
      objects,
      mode: 'append',
    });
    expect(result.adoptedObjectIds).toHaveLength(2);
    expect(result.project.design.objects).toHaveLength(2);
    expect(result.project.embroidery.objects).toHaveLength(2);
    expect(result.project.design.objects.every((object) => object.sourceRef.artworkSourceId === 'src_1')).toBe(true);
    expect(result.project.design.objects.map((object) => object.sourceRef.regionKey)).toEqual(['region_0', 'region_1']);
    expect(result.project.design.artworkCatalog?.conversions).toHaveLength(1);
    expect(result.project.design.artworkCatalog?.conversions[0]).toMatchObject({
      sourceId: 'src_1',
      mode: 'append',
      toolVersion: 'artwork-commit@0.3.0',
    });
    expect(candidateDigestOf(prepared)).toBe(digest);
  });

  it('update re-uses stable object ids/settings, adds new regions, removes unmatched regions, and protects manual edits', () => {
    const project = blankProject();
    const initial = applyArtworkCommit(project, {
      sourceId: 'src_1',
      sourceName: 'Base',
      candidateRevisionId: 'src_1_r0',
      objects: [candidate('A', 20), candidate('B', 60)],
      mode: 'append',
    }).project;
    // User adjusts A's stitch settings and manually edits B.
    const embA = initial.embroidery.objects.find((item) => item.designObjectId === initial.design.objects[0]!.id)!;
    embA.stitchType = 'satin';
    embA.parameters.densityMm = 0.55;
    embA.manuallyEdited = true;
    const embB = initial.embroidery.objects.find((item) => item.designObjectId === initial.design.objects[1]!.id)!;
    embB.manuallyEdited = true;
    const oldAId = initial.design.objects[0]!.id;
    const oldBId = initial.design.objects[1]!.id;

    // New candidate: A changes geometry, B identical, C is new.
    const changedA = candidate('A', 20);
    changedA.rings[0]![0]!.x += 4;
    const updateObjects = [changedA, candidate('B', 60), candidate('C', 80)];
    const preview = previewArtworkCommit(initial, {
      sourceId: 'src_1',
      objects: updateObjects,
      mode: 'update',
      adoptedIdsFallback: [oldAId, oldBId],
    });
    expect(preview).toMatchObject({ added: 1, updated: 1, unchanged: 1, removed: 0, manualAffected: 1 });
    expect(preview.requiresManualConfirmation).toBe(true);

    expect(() =>
      applyArtworkCommit(initial, {
        sourceId: 'src_1',
        sourceName: 'Base',
        candidateRevisionId: 'src_1_r1',
        objects: updateObjects,
        mode: 'update',
      }),
    ).toThrow(/确认/);

    const updated = applyArtworkCommit(initial, {
      sourceId: 'src_1',
      sourceName: 'Base',
      candidateRevisionId: 'src_1_r1',
      objects: updateObjects,
      mode: 'update',
      confirmManual: true,
    }).project;
    expect(updated.design.objects).toHaveLength(3);
    expect(updated.design.objects[0]!.id).toBe(oldAId);
    expect(updated.design.objects[0]!.name).toBe('A');
    expect((updated.design.objects[0] as PathObject).rings[0]![0]!.x).toBeCloseTo(24);
    expect(updated.design.objects[1]!.id).toBe(oldBId);
    const updatedEmbA = updated.embroidery.objects.find((item) => item.designObjectId === oldAId)!;
    expect(updatedEmbA.stitchType).toBe('satin');
    expect(updatedEmbA.parameters.densityMm).toBe(0.55);
    expect(updatedEmbA.manuallyEdited).toBe(true);
    expect(updated.embroidery.objects.find((item) => item.designObjectId === oldBId)?.manuallyEdited).toBe(true);
    const addedDesign = updated.design.objects.find((object) => object.name === 'C')!;
    expect(addedDesign.sourceRef.regionKey).toBe('region_2');
    expect(updated.embroidery.objects.find((item) => item.designObjectId === addedDesign.id)?.manuallyEdited).toBeUndefined();
    const lastConversion = updated.design.artworkCatalog!.conversions.at(-1)!;
    expect(lastConversion).toMatchObject({ mode: 'update', sourceId: 'src_1' });
    expect(lastConversion.manualAffectedObjectIds).toContain(oldAId);
  });

  it('persists artwork catalog conversion records through the project container roundtrip', () => {
    const project = blankProject();
    const result = applyArtworkCommit(project, {
      sourceId: 'src_1',
      sourceName: 'Roundtrip source',
      candidateRevisionId: 'src_1_r0',
      objects: [candidate('A', 20)],
      mode: 'append',
    }).project;
    const bytes = encodeProject(result);
    const decoded = decodeProject(bytes).project;
    expect(decoded.design.artworkCatalog?.schemaVersion).toBe(1);
    expect(decoded.design.artworkCatalog?.conversions).toHaveLength(1);
    expect(decoded.design.artworkCatalog?.conversions[0]).toMatchObject({
      sourceId: 'src_1',
      sourceName: 'Roundtrip source',
      mode: 'append',
      toolVersion: 'artwork-commit@0.3.0',
    });
    expect(decoded.design.objects[0]!.sourceRef.artworkSourceId).toBe('src_1');
  });

  it('replace requires confirmation for manual edits and replaces the whole pattern explicitly', () => {
    const project = blankProject();
    const first = applyArtworkCommit(project, {
      sourceId: 'src_1',
      sourceName: 'Base',
      candidateRevisionId: 'src_1_r0',
      objects: [candidate('A', 20)],
      mode: 'append',
    }).project;
    first.embroidery.objects[0]!.manuallyEdited = true;
    const replacement = [candidate('Replacement', 30), candidate('Replacement 2', 50)];
    const preview = previewArtworkCommit(first, { sourceId: 'src_2', objects: replacement, mode: 'replace' });
    expect(preview).toMatchObject({ added: 2, removed: 1, manualAffected: 1, requiresManualConfirmation: true });
    expect(() =>
      applyArtworkCommit(first, {
        sourceId: 'src_2',
        sourceName: 'New',
        candidateRevisionId: 'src_2_r0',
        objects: replacement,
        mode: 'replace',
      }),
    ).toThrow(/确认/);
    const replaced = applyArtworkCommit(first, {
      sourceId: 'src_2',
      sourceName: 'New',
      candidateRevisionId: 'src_2_r0',
      objects: replacement,
      mode: 'replace',
      confirmManual: true,
    }).project;
    expect(replaced.design.objects.map((object) => object.name)).toEqual(['Replacement', 'Replacement 2']);
    expect(replaced.design.objects.every((object) => object.sourceRef.artworkSourceId === 'src_2')).toBe(true);
    expect(replaced.embroidery.objects).toHaveLength(2);
  });
});

describe('Engine capability presentation', () => {
  it('renders only engine-declared stitch types and marks unavailable parameters with reasons', () => {
    const engine = builtinEngine({ stitchTypes: ['fill', 'running'], supportsAngle: false, supportsUnderlay: false });
    expect(supportedStitchTypes(engine)).toEqual(['fill', 'running']);
    const fillSpecs = parameterSpecsFor(engine, 'fill');
    const angle = fillSpecs.find((spec) => spec.key === 'angleDeg')!;
    const underlay = fillSpecs.find((spec) => spec.key === 'underlay')!;
    expect(angle.engineSupport).toBe('unavailable');
    expect(angle.reason).toContain('未声明角度');
    expect(underlay.engineSupport).toBe('unavailable');
    expect(fillSpecs.some((spec) => spec.key === 'satinSpacingMm')).toBe(false);
    const satinSpecs = parameterSpecsFor(engine, 'satin');
    expect(satinSpecs.find((spec) => spec.key === 'satinSpacingMm')?.engineSupport).toBe('native');
    expect(availableEngineChoices(engine)).toHaveLength(1);
    expect(availableEngineChoices(null)).toEqual([]);
  });
});

describe('Validation presentation', () => {
  it('groups checks into stitch, design and machine categories and keeps the plan summary', () => {
    const project = blankProject();
    const path = createPathObject({
      name: 'Overflow',
      rings: [square(0, 0, 30)],
      fillColor: '#c62828',
      sourceRef: { kind: 'manual', tool: 'test' },
      zOrder: 0,
    });
    project.design.objects.push(path);
    project.embroidery.objects.push(createEmbroideryObject(path.id, 'th_red', 'fill', 0));
    const planDigest = StitchPlanService.computeInputDigest(project);
    project.runtime = {
      schemaVersion: 2,
      run: null,
      quality: null,
      validation: [],
      warnings: [],
      plan: {
        id: 'plan_test',
        projectId: project.manifest.id,
        revision: project.design.revision,
        hashVersion: 2,
        inputDigest: planDigest,
        fingerprint: 'fp',
        engine: { id: 'builtin-digitizer', version: '0.2.0' },
        createdAt: new Date().toISOString(),
        counts: { total: 10, normal: 10, colorBlocks: 1, colorChanges: 0 },
        durationMs: 1,
      },
      exports: [],
    };
    const report: QualityReport = {
      id: 'rep_test',
      createdAt: new Date().toISOString(),
      name: 'test',
      planId: 'plan_test',
      inputDigest: planDigest,
      engine: { id: 'builtin-digitizer', version: '0.2.0' },
      checks: [
        { id: 'fit-area', label: '绣框适配', status: 'fail', detail: '超出绣框', locations: [{ stitchIndex: 4, note: '越界' }] },
        { id: 'stitch-length', label: '针长', status: 'warn', detail: '部分针过长', locations: [{ objectId: path.id, stitchIndex: 2 }] },
        { id: 'stitches-present', label: '针迹存在', status: 'pass', detail: 'ok' },
      ],
      metrics: {
        stitchCount: 10, jumpCount: 0, trimCount: 0, colorChanges: 0, colorBlocks: 1,
        maxStitchMm: 3, tinyStitches: 0, longStitches: 1, estimatedThreadM: 1, durationS: 1,
        widthMm: 10, heightMm: 10,
      },
      score: 60,
      passed: false,
      notes: [],
    };
    const issues = presentIssues(project, report);
    expect(issues.find((issue) => issue.checkId === 'fit-area')?.category).toBe('machine');
    expect(issues.find((issue) => issue.checkId === 'stitch-length')?.category).toBe('stitch');
    expect(issues.find((issue) => issue.checkId === 'stitch-length')?.objectId).toBe(path.id);
    expect(issues.find((issue) => issue.checkId === 'stitches-present')).toBeUndefined();
    const counts = issueCounts(issues);
    expect(counts.fail).toBeGreaterThanOrEqual(1);
    expect(counts.byCategory.machine).toBe(1);
    expect(counts.byCategory.stitch).toBe(1);

    // Once the pattern changes, the old quality report is history only: its checks
    // stop appearing as current issues while the plan-stale design reminder appears.
    const stale = cloneProjectLight(project);
    (stale.design.objects[0] as PathObject).rings[0]![0]!.x += 2;
    const staleIssues = presentIssues(stale, report);
    expect(staleIssues.find((issue) => issue.checkId === 'fit-area')).toBeUndefined();
    expect(staleIssues.find((issue) => issue.checkId === 'stitch-length')).toBeUndefined();
    expect(staleIssues.find((issue) => issue.id === 'plan-stale')).toBeDefined();
  });
});
