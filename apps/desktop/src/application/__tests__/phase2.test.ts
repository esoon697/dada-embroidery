import { describe, expect, it, vi } from 'vitest';
import {
  createDesignDocument,
  createEmbroideryDocument,
  createEmbroideryObject,
  createEmptyProject,
  createPathObject,
  createAsset,
  digitize,
  encodeDst,
  evaluatePlanStatus,
  runQualityChecks,
  verifyDstRoundTrip,
  type ColorBlock,
  type DesignDocument,
  type EmbroideryDocument,
  type ExportRecord,
  type ProjectSnapshot,
  type QualityReport,
  type Stitch,
  type StitchPlanMeta,
} from '@aemb/core';
import {
  DigitizeJobCoordinator,
  ExportService,
  ProjectLifecycleService,
  StitchEditingService,
  StitchPlanService,
  VerificationService,
  buildExportReport,
  cloneProjectLight,
  createLightweightSnapshot,
  createProjectVersion,
  evaluateExportReadiness,
  restoreProjectVersion,
  type ExportFilePort,
} from '../index';
import { checkEditable } from '../../state/invariants';
import { shellReducer, createInitialShellState, shellStateFromSearch } from '../../state/shellSlice';
import { imageTracePreviewKey, isPreviewFresh } from '../../lib/imageTrace';
import { directionOverlayLine } from '../../lib/overlayGeometry';

function square(x: number, y: number, size: number) {
  return [
    { x, y },
    { x: x + size, y },
    { x: x + size, y: y + size },
    { x, y: y + size },
  ];
}

function makeScene(options: { densityMm?: number; fillColor?: string; stitchType?: 'fill' | 'satin' } = {}) {
  const design = createDesignDocument({ widthMm: 120, heightMm: 120 }, 'phase2');
  const path = createPathObject({
    name: 'Square',
    rings: [square(20, 20, 40)],
    fillColor: options.fillColor ?? '#cc2222',
    sourceRef: { kind: 'manual', tool: 'tests' },
    zOrder: 0,
  });
  design.objects.push(path);
  const embroidery = createEmbroideryDocument();
  const emb = createEmbroideryObject(path.id, 'th_red', options.stitchType ?? 'fill', 0, {
    densityMm: options.densityMm ?? 0.4,
  });
  embroidery.objects.push(emb);
  return { design, embroidery, path, emb };
}

function makeProject(seed = 'a'): {
  project: ProjectSnapshot;
  run: ReturnType<typeof digitize>;
  plan: StitchPlanMeta;
  report: QualityReport;
} {
  const scene = makeScene();
  const project = createEmptyProject({
    id: `prj_${seed}`,
    name: 'Test project',
    appVersion: '0.2.0',
    widthMm: 120,
    heightMm: 120,
  });
  project.design = scene.design;
  project.embroidery = scene.embroidery;
  const run = digitize({ design: project.design, embroidery: project.embroidery });
  const plan = StitchPlanService.createPlan({
    project,
    stitches: run.stitches,
    colorBlocks: run.colorBlocks,
    engine: { id: 'builtin-digitizer', version: '0.2.0' },
    durationMs: 4,
  });
  const raw = runQualityChecks({
    design: project.design,
    embroidery: project.embroidery,
    stitches: run.stitches,
    colorBlocks: run.colorBlocks,
    planId: plan.id,
    inputDigest: plan.inputDigest,
  });
  const report = StitchPlanService.bindQualityReport(raw, plan);
  const editing = StitchEditingService.createFromPlan({
    plan,
    stitches: run.stitches,
    colorBlocks: run.colorBlocks,
  });
  project.stitchEditing = editing;
  project.stitches = editing.finalDocument.stitches;
  project.colorBlocks = editing.finalDocument.colorBlocks;
  project.runtime = {
    schemaVersion: 2,
    run: {
      engineId: 'builtin-digitizer',
      engineVersion: '0.2.0',
      startedAt: new Date().toISOString(),
      durationMs: 4,
      inputDigest: run.meta.inputDigest,
      parameterSnapshot: run.stitchDocument?.parameterSnapshot ?? {},
      warnings: run.warnings,
      fingerprint: run.meta.fingerprint,
      paramsHash: run.meta.paramsHash,
    },
    quality: report,
    validation: [],
    warnings: [],
    plan,
    exports: [],
  };
  project.reports = [{ id: report.id, createdAt: report.createdAt, report }];
  return { project, run, plan, report };
}

function corruptPlanReport(project: ProjectSnapshot, mutate: (report: QualityReport) => void): void {
  const report = structuredClone(project.runtime!.quality!);
  mutate(report);
  project.runtime = { ...project.runtime!, quality: report };
}

describe('T01 plan freshness and undo/redo derivation', () => {
  it('derives fresh/stale from digest only and restores fresh after undo, stale after redo', () => {
    const { project, plan, report } = makeProject();
    expect(StitchPlanService.status(project).fresh).toBe(true);
    expect(evaluateExportReadiness(project).ready).toBe(true);

    const before = JSON.stringify(project.design.objects[0]);
    const edited = cloneProjectLight(project);
    const path = edited.design.objects[0] as any;
    path.rings[0][0].x += 2;
    const status = StitchPlanService.status(edited);
    expect(status.state).toBe('stale');
    expect(status.stale).toBe(true);
    expect(evaluateExportReadiness(edited).reason).toBe('stale-plan');

    // Undo back to the exact planned input: digest matches again without any hardcoded flag.
    const undone = cloneProjectLight(edited);
    undone.design.objects = [JSON.parse(before)];
    expect(StitchPlanService.status(undone).fresh).toBe(true);
    expect(evaluateExportReadiness(undone).ready).toBe(true);

    // Redo the edit: stale again.
    const redone = cloneProjectLight(undone);
    (redone.design.objects[0] as any).rings[0][0].x += 2;
    expect(StitchPlanService.status(redone).state).toBe('stale');
    expect(report.planId).toBe(plan.id);
  });
});

describe('T02 async job coordination and lifecycle lock', () => {
  it('discards superseded, cancelled and digest-mismatched results without clearing the new job', async () => {
    const coordinator = new DigitizeJobCoordinator({
      createJobId: (() => {
        let n = 0;
        return () => `job_${++n}`;
      })(),
    });
    let releaseA!: () => void;
    const a = coordinator.run(
      { projectId: 'p1', kind: 'digitize', inputDigest: 'digest-a' },
      async () => {
        await new Promise<void>((resolve) => {
          releaseA = resolve;
        });
        return 'A';
      },
    );
    expect(coordinator.activeJob?.jobId).toBe('job_1');
    let releaseB!: () => void;
    const b = coordinator.run(
      { projectId: 'p1', kind: 'digitize', inputDigest: 'digest-b' },
      async () => {
        await new Promise<void>((resolve) => {
          releaseB = resolve;
        });
        return 'B';
      },
    );
    expect(coordinator.activeJob?.jobId).toBe('job_2');
    await Promise.resolve();
    await Promise.resolve();
    releaseB();
    expect(await b).toMatchObject({ status: 'completed', value: 'B' });
    releaseA();
    const resultA = await a;
    expect(resultA.status).toBe('stale');
    expect(coordinator.activeJob).toBeNull();

    const stale = await coordinator.run(
      { projectId: 'p1', kind: 'quality', inputDigest: 'plan-digest' },
      async () => ({ changedDigest: 'other' }),
      { validate: (value) => ({ projectId: 'p1', inputDigest: value.changedDigest }) },
    );
    expect(stale.status).toBe('stale');
    expect(stale.status === 'stale' && stale.reason).toBe('stale-input');

    const wrongProject = await coordinator.run(
      { projectId: 'p1', kind: 'simplify', inputDigest: 'd' },
      async () => 'ok',
      { validate: () => ({ projectId: 'p2', inputDigest: 'd' }) },
    );
    expect(wrongProject.status).toBe('stale');
    expect(coordinator.isBusy).toBe(false);
  });

  it('cancels and waits for the in-flight task before a lifecycle switch touches state', async () => {
    const coordinator = new DigitizeJobCoordinator({ createJobId: () => 'job_long' });
    const lifecycle = new ProjectLifecycleService(coordinator);
    let release!: () => void;
    let finished = false;
    const long = coordinator.run(
      { projectId: 'p1', kind: 'digitize', inputDigest: 'd' },
      async (_ctx, signal) => {
        expect(signal.aborted).toBe(false);
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        finished = true;
        return 'late';
      },
    );
    const order: string[] = [];
    await Promise.resolve();
    await Promise.resolve();
    const switched = lifecycle.runExclusive('open', async () => {
      order.push('switched');
      return 'project2';
    });
    await Promise.resolve();
    expect(lifecycle.isLocked).toBe(true);
    await Promise.resolve();
    expect(order).toEqual([]);
    release();
    expect(await switched).toBe('project2');
    expect(finished).toBe(true);
    expect(order).toEqual(['switched']);
    expect((await long).status).toBe('stale');
    expect(lifecycle.isLocked).toBe(false);
  });
});

describe('T03/T05 export policy, binding and report ownership', () => {
  it('blocks every fail, ignores warn, and distinguishes no-plan/stale/not-verified', () => {
    const { project, report, plan } = makeProject();

    const warnProject = cloneProjectLight(project);
    corruptPlanReport(warnProject, (copy) => {
      copy.checks.push({ id: 'warning-only', label: 'warn', status: 'warn', detail: 'non-blocking' });
    });
    const warnPolicy = evaluateExportReadiness(warnProject);
    expect(warnPolicy.ready).toBe(true);
    expect(warnPolicy.warnings.some((warning) => warning.checkId === 'warning-only')).toBe(true);

    const failProject = cloneProjectLight(project);
    corruptPlanReport(failProject, (copy) => {
      copy.checks.push({
        id: 'stitches-present',
        label: 'fail',
        status: 'fail',
        detail: '缺针',
        locations: [{ objectId: 'obj_x', stitchIndex: 3 }],
      });
      copy.passed = false;
    });
    const failPolicy = evaluateExportReadiness(failProject);
    expect(failPolicy.ready).toBe(false);
    expect(failPolicy.reason).toBe('blocking-checks');
    expect(failPolicy.blockers[0]).toMatchObject({ checkId: 'stitches-present', objectId: 'obj_x', stitchIndex: 3 });

    const noQuality = cloneProjectLight(project);
    noQuality.runtime = { ...noQuality.runtime!, quality: null };
    expect(evaluateExportReadiness(noQuality).reason).toBe('not-verified');

    const oldQuality = cloneProjectLight(project);
    oldQuality.runtime = {
      ...oldQuality.runtime!,
      plan: { ...plan, id: 'plan_new' },
    };
    expect(evaluateExportReadiness(oldQuality).reason).toBe('not-verified');

    const noPlan = cloneProjectLight(project);
    noPlan.runtime = { ...noPlan.runtime!, plan: null };
    expect(evaluateExportReadiness(noPlan).reason).toBe('no-plan');
    expect(report.planId).toBe(plan.id);
  });

  it('binds report fields to the current plan and keeps older exports as history', () => {
    const { project, plan, report } = makeProject();
    const oldRecord: ExportRecord = {
      id: 'exp_old',
      planId: plan.id,
      inputDigest: plan.inputDigest,
      format: 'dst',
      filePath: '/old/path.dst',
      bytes: 100,
      stitchCount: 10,
      verified: true,
      verification: ['ok'],
      exportedAt: '2026-01-01T00:00:00.000Z',
    };
    const withExport = cloneProjectLight(project);
    withExport.runtime = { ...withExport.runtime!, exports: [oldRecord] };
    const before = buildExportReport({
      project: withExport,
      plan,
      quality: report,
      exports: [oldRecord],
      generatedAt: '2026-01-02T00:00:00.000Z',
    });
    expect(before.planId).toBe(plan.id);
    expect(before.export?.id).toBe('exp_old');
    expect(before.quality?.planId).toBe(plan.id);

    const rep = cloneProjectLight(withExport);
    (rep.design.objects[0] as any).rings[0][0].y += 1;
    const newPlan = StitchPlanService.createPlan({
      project: rep,
      stitches: rep.stitches,
      colorBlocks: rep.colorBlocks,
    });
    const noQuality = buildExportReport({
      project: rep,
      plan: newPlan,
      quality: report,
      exports: [oldRecord],
    });
    expect(noQuality.quality).toBeNull();
    expect(noQuality.export).toBeNull();
    expect(noQuality.exportHistory).toHaveLength(1);
    expect(noQuality.gate.reason).toBe('not-verified');
    expect(noQuality.planId).toBe(newPlan.id);

    // A report for a new plan with the previous export only lists it as history.
    const newReport = StitchPlanService.bindQualityReport(
      runQualityChecks({
        design: rep.design,
        embroidery: rep.embroidery,
        stitches: rep.stitches,
        colorBlocks: rep.colorBlocks,
        planId: newPlan.id,
        inputDigest: newPlan.inputDigest,
      }),
      newPlan,
    );
    const reportNew = buildExportReport({ project: rep, plan: newPlan, quality: newReport, exports: [oldRecord] });
    expect(reportNew.export).toBeNull();
    expect(reportNew.exportHistory[0]?.planId).toBe(plan.id);
    expect(reportNew.gate.currentPlan?.id).toBe(newPlan.id);
    expect(reportNew.quality?.planId).toBe(newPlan.id);
  });
});

class MemoryFiles implements ExportFilePort {
  files = new Map<string, Uint8Array>();
  removed: string[] = [];
  async chooseSavePath(): Promise<string | null> {
    return '/out/test.dst';
  }
  async readBytes(path: string): Promise<Uint8Array> {
    const data = this.files.get(path);
    if (!data) throw new Error(`ENOENT ${path}`);
    return new Uint8Array(data);
  }
  async writeFile(path: string, data: Uint8Array | string): Promise<void> {
    this.files.set(path, typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data));
  }
  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }
  async copyFile(source: string, target: string): Promise<void> {
    const data = this.files.get(source);
    if (!data) throw new Error(`ENOENT ${source}`);
    this.files.set(target, new Uint8Array(data));
  }
  async rename(from: string, to: string): Promise<void> {
    const data = this.files.get(from);
    if (!data) throw new Error(`ENOENT ${from}`);
    this.files.set(to, data);
    this.files.delete(from);
  }
  async remove(path: string): Promise<void> {
    this.removed.push(path);
    this.files.delete(path);
  }
  tempFiles(): string[] {
    return [...this.files.keys()].filter((path) => path.endsWith('.tmp'));
  }
}

describe('T04 DST staging, verification and atomic replace', () => {
  it('rejects changed movement bytes despite unchanged counters and can retry the same path', async () => {
    const { project } = makeProject();
    const files = new MemoryFiles();
    const target = '/out/test.dst';
    const original = Uint8Array.of(7, 8), backup = Uint8Array.of(4, 5);
    files.files.set(target, original);
    files.files.set(target + '.bak', backup);
    const request = { project, finalDocument: project.stitchEditing!.finalDocument };
    const write = files.writeFile.bind(files);
    vi.spyOn(files, 'writeFile').mockImplementationOnce(async (path, data) => {
      if (typeof data === 'string') throw Error('binary DST expected');
      data[512] ^= 1;
      expect(verifyDstRoundTrip(data, request.finalDocument.stitches).ok).toBe(true);
      await write(path, data);
    });
    const service = new ExportService({ files });
    await expect(service.exportDstFile(request)).rejects.toMatchObject({ name: 'ExportVerificationError' });
    expect(files.files.get(target)).toEqual(original);
    expect(files.files.get(target + '.bak')).toEqual(backup);
    expect(files.tempFiles()).toEqual([]);
    await expect(service.exportDstFile(request)).resolves.toMatchObject({ saved: true, verified: true });
    expect(files.files.get(target)).toEqual(encodeDst(request.finalDocument.stitches, { name: project.manifest.name }));
    expect(files.files.get(target + '.bak')).toEqual(original);
  });

  it('serializes overlapping saves from separate IPC services even in the same millisecond', async () => {
    const { project } = makeProject();
    const files = new MemoryFiles();
    const write = vi.spyOn(files, 'writeFile');
    const request = { project, finalDocument: project.stitchEditing!.finalDocument };
    const second = { ...project, manifest: { ...project.manifest, name: 'Second' } };
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1730000000000);
    try {
      const outcomes = await Promise.all([
        new ExportService({ files }).exportDstFile(request),
        new ExportService({ files }).exportDstFile({ ...request, project: second }),
      ]);
      expect(outcomes.every(row => row.verified)).toBe(true);
    } finally { clock.mockRestore(); }
    expect(new Set(write.mock.calls.map(([path]) => path)).size).toBe(2);
    expect(files.files.get('/out/test.dst.bak')).toEqual(encodeDst(request.finalDocument.stitches, { name: project.manifest.name }));
    expect(files.files.get('/out/test.dst')).toEqual(encodeDst(request.finalDocument.stitches, { name: 'Second' }));
    expect(files.tempFiles()).toEqual([]);
  });

  it('writes temp first, backs up the old target and replaces only after read-back verification', async () => {
    const { project } = makeProject();
    const files = new MemoryFiles();
    files.files.set('/out/test.dst.bak', new Uint8Array([1, 2, 3]));
    files.files.set('/out/test.dst', new TextEncoder().encode('OLD-TARGET'));
    const service = new ExportService({ files });
    const outcome = await service.exportDstFile({
      project,
      finalDocument: project.stitchEditing!.finalDocument,
      suggestedName: 'test',
    });
    expect(outcome.saved).toBe(true);
    expect(outcome.verified).toBe(true);
    expect(outcome.record?.planId).toBe(project.runtime!.plan!.id);
    expect(outcome.record?.inputDigest).toBe(project.runtime!.plan!.inputDigest);
    expect(outcome.record?.reportId).toBe(project.runtime!.quality!.id);
    expect(files.tempFiles()).toEqual([]);
    expect(new TextDecoder().decode(files.files.get('/out/test.dst.bak')!)).toBe('OLD-TARGET');
    expect(new TextDecoder().decode(files.files.get('/out/test.dst')!)).not.toBe('OLD-TARGET');
  });

  it('keeps the original target and cleans the temp file when verification fails', async () => {
    const { project } = makeProject();
    const files = new MemoryFiles();
    files.files.set('/out/test.dst', new TextEncoder().encode('OLD-TARGET'));
    let calls = 0;
    const service = new ExportService({
      files,
      verify: ((bytes: Uint8Array) => {
        calls += 1;
        // Verification runs after the staged temp file has been fully read back.
        expect(files.tempFiles().length).toBe(1);
        return {
          ok: false,
          problems: ['simulated read-back mismatch'],
          warnings: [],
          bytes: bytes.length,
          header: null,
          source: { normal: 0, trim: 0, colorChanges: 0, markerEvents: 0 },
          decoded: { normal: 0, trim: 0, colorChanges: 0 },
        };
      }) as any,
    });
    await expect(
      service.exportDstFile({
        project,
        finalDocument: project.stitchEditing!.finalDocument,
        suggestedName: 'test',
      }),
    ).rejects.toThrow(/回读校验失败/);
    expect(new TextDecoder().decode(files.files.get('/out/test.dst')!)).toBe('OLD-TARGET');
    expect(files.tempFiles()).toEqual([]);
    expect(files.removed.some((path) => path.endsWith('.tmp'))).toBe(true);

    // New target: failure must leave no final .dst at all.
    const emptyFiles = new MemoryFiles();
    const second = new ExportService({
      files: emptyFiles,
      verify: ((bytes: Uint8Array) => ({
        ok: false,
        problems: ['bad'],
        warnings: [],
        bytes: bytes.length,
      })) as any,
    });
    await expect(
      second.exportDstFile({
        project,
        finalDocument: project.stitchEditing!.finalDocument,
        suggestedName: 'test',
      }),
    ).rejects.toThrow();
    expect(emptyFiles.files.has('/out/test.dst')).toBe(false);
    expect(emptyFiles.tempFiles()).toEqual([]);
  });

  it('rejects export through the service when readiness is not met (UI and host share policy)', async () => {
    const { project } = makeProject();
    const bad = cloneProjectLight(project);
    corruptPlanReport(bad, (copy) => {
      copy.checks.push({ id: 'blocker', label: 'blocker', status: 'fail', detail: 'blocked' });
      copy.passed = false;
    });
    const files = new MemoryFiles();
    const service = new ExportService({ files });
    await expect(
      service.exportDstFile({
        project: bad,
        finalDocument: bad.stitchEditing!.finalDocument,
        suggestedName: 'x',
      }),
    ).rejects.toThrow(/导出被阻断/);
    expect(files.files.size).toBe(0);
  });
});

describe('history/assets, lock invariant, shell, preview and action decisions', () => {
  it('keeps undo/version snapshots lightweight and rehydrates assets from the live catalog', () => {
    const { project } = makeProject();
    const asset = createAsset({
      kind: 'import-image',
      mime: 'image/png',
      dataBase64: 'A'.repeat(200_000),
      widthPx: 10,
      heightPx: 10,
    });
    project.design.assets[asset.id] = asset;
    const snapshot = createLightweightSnapshot(project);
    expect(snapshot.design.assets[asset.id]?.dataBase64).toBeUndefined();
    expect(snapshot.versions).toBeUndefined();
    const version = createProjectVersion({ project, label: '导入' });
    expect(version.design.assets[asset.id]?.dataBase64).toBeUndefined();
    expect(version.assetRefs).toContain(asset.id);
    const restored = restoreProjectVersion(version, project.design.assets);
    expect(restored.design.assets[asset.id]?.dataBase64?.length).toBe(200_000);
    expect(restored.missingAssetIds).toEqual([]);
  });

  it('rejects all writes to locked objects at the action layer', () => {
    const { project } = makeProject();
    const id = project.design.objects[0]!.id;
    expect(checkEditable(project, [id], '删除对象').allowed).toBe(true);
    project.design.objects[0]!.locked = true;
    const blocked = checkEditable(project, [id], '删除对象');
    expect(blocked.allowed).toBe(false);
    expect(blocked.lockedIds).toEqual([id]);
    expect(blocked.message).toContain('已锁定');
    project.design.objects[0]!.locked = false;
    expect(checkEditable(project, [id]).allowed).toBe(true);
  });

  it('models shell as artwork/embroidery workspaces, embroidery panel and overlay only (no page view)', () => {
    const initial = createInitialShellState();
    expect(initial.screen).toBe('launcher');
    expect(initial.workspace).toBe('artwork');
    const workbench = shellReducer(initial, { type: 'enter-workbench' });
    expect(workbench.screen).toBe('workbench');
    expect(workbench.workspace).toBe('artwork');
    const listing = shellReducer(workbench, { type: 'set-embroidery-panel', panel: 'issues' });
    // Unified editor: the right panel is UI state of one workspace, not workspace navigation.
    expect(listing.workspace).toBe('artwork');
    expect(listing.embroideryPanel).toBe('issues');
    const exporting = shellReducer(listing, { type: 'open-overlay', overlay: 'export' });
    expect(exporting.overlay).toBe('export');
    expect(exporting.workspace).toBe('artwork');
    const closed = shellReducer(exporting, { type: 'close-overlay' });
    expect(closed.overlay).toBeNull();
    expect(closed.embroideryPanel).toBe('issues');
    expect(shellReducer(closed, { type: 'set-workspace', workspace: 'artwork' }).workspace).toBe('artwork');
    expect(shellStateFromSearch('?workspace=embroidery&panel=machine')).toMatchObject({
      screen: 'workbench',
      embroideryPanel: 'properties',
    });
  });

  it('invalidates stale image-trace previews whenever options or source change', () => {
    const source = { fileName: 'a.png', mime: 'image/png', dataBase64: 'AAAA', widthPx: 10, heightPx: 10 };
    const options = {
      maxColors: 8,
      removeBackground: true,
      backgroundTolerance: 18,
      crop: { x: 0, y: 0, width: 1, height: 1 },
      marginMm: 5,
      scalePercent: 100,
    };
    const key = imageTracePreviewKey({ source, options, canvasWidthMm: 120, canvasHeightMm: 120 });
    expect(isPreviewFresh(key, key, false)).toBe(true);
    expect(isPreviewFresh(key, key, true)).toBe(false);
    const changed = imageTracePreviewKey({
      source,
      options: { ...options, maxColors: 4 },
      canvasWidthMm: 120,
      canvasHeightMm: 120,
    });
    expect(changed).not.toBe(key);
    expect(isPreviewFresh(key, changed, false)).toBe(false);
  });

  it('shares direction overlay geometry only for fill/tatami and reads directionCenterMm', () => {
    const { project } = makeProject();
    const path = project.design.objects[0]!;
    const emb = project.embroidery.objects[0]!;
    expect(directionOverlayLine(project, path.id)).not.toBeNull();
    emb.parameters.directionCenterMm = { x: 33, y: 44 };
    const line = directionOverlayLine(project, path.id)!;
    expect(line.center).toEqual({ x: 33, y: 44 });
    emb.stitchType = 'satin';
    expect(directionOverlayLine(project, path.id)).toBeNull();
  });

  it('derives plan/export state without a global next-best-action router; failures and stale plans still gate export', () => {
    const { project, plan, report } = makeProject();
    const fresh = StitchPlanService.status(project);
    const ready = evaluateExportReadiness(project);
    expect(fresh.fresh).toBe(true);
    expect(ready.ready).toBe(true);
    expect(plan.id).toBeTruthy();

    const fail = cloneProjectLight(project);
    corruptPlanReport(fail, (copy) => {
      copy.checks.push({ id: 'x', label: 'x', status: 'fail', detail: 'blocked' });
      copy.passed = false;
    });
    expect(evaluateExportReadiness(fail).reason).toBe('blocking-checks');
    expect(evaluateExportReadiness(fail).ready).toBe(false);

    const stale = cloneProjectLight(project);
    (stale.design.objects[0] as any).rings[0][0].x += 1;
    expect(StitchPlanService.status(stale).fresh).toBe(false);
    expect(evaluateExportReadiness(stale).reason).toBe('stale-plan');
    expect(report.planId).toBe(plan.id);
  });

  it('VerificationService binds reports to the current plan and treats mismatches as history', () => {
    const { project, plan } = makeProject();
    const report = VerificationService.run({ project, checkDeterminism: false });
    expect(report.planId).toBe(plan.id);
    expect(report.inputDigest).toBe(plan.inputDigest);
    const attached = VerificationService.attachReport(project, report);
    expect(VerificationService.reportForCurrentPlan(attached, report)?.id).toBe(report.id);
    expect(VerificationService.reportForCurrentPlan(attached, { ...report, planId: 'plan_old' })).toBeNull();
  });
});
