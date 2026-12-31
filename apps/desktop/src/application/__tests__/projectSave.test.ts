import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAsset, createPathObject } from '@aemb/core';
import { AiCandidateService } from '../AiCandidateService';
import type { SaveProjectResult } from '../../shared/contracts';
import { projectForStorage, useProjectController } from '../../state/controllers/projectController';
import { ensureProjectVersion } from '../../state/controllers/historyController';
import { DEFAULT_TRACE_OPTIONS, type ArtworkSource } from '../../state/artworkTypes';
import { createImportDraftItem, createInitialImportDraft } from '../../state/importDraftSlice';
import { confirmProjectSwitch, pendingImports } from '../../state/pendingImports';
import { createBlankProject } from '../../state/projectSlice';
import { createInitialShellState } from '../../state/shellSlice';
import type { WorkspaceInternalState } from '../../state/workspaceController';
import type { WorkspaceControllerContext } from '../../state/workspaceControllerContext';

// Node tests drive the controller's commit effects explicitly so a pending write
// and an edit between the write and React's next commit are distinct events.
const hooks = vi.hoisted(() => ({
  saving: { current: null },
  savedForClose: null as unknown,
}));
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useCallback: (callback: unknown) => callback,
  useRef: () => hooks.saving,
  useState: () => [hooks.savedForClose, (value: unknown) => { hooks.savedForClose = value; }],
  useEffect: (effect: () => void) => { effect(); },
}));

afterEach(() => { vi.unstubAllGlobals(); });

function setup(requestName?: (name: string, saveAs: boolean) => Promise<string | null>) {
  hooks.saving.current = null;
  hooks.savedForClose = null;
  const project = createBlankProject('山茶花');
  const initial: Partial<WorkspaceInternalState> = {
    project, projectEpoch: 1, hasOpenProject: true, artworkSources: [], dirty: true, importDraft: createInitialImportDraft(),
    shell: createInitialShellState({ screen: 'workbench' }),
    filePath: 'original.aemb', busy: null, closePromptOpen: false, ready: false,
  };
  const stateRef = { current: initial as WorkspaceInternalState };
  let finish!: (result: SaveProjectResult) => void;
  const save = vi.fn((_project: WorkspaceInternalState['project']) => new Promise<SaveProjectResult>(resolve => { finish = resolve; }));
  const closeWindow = vi.fn(async () => {});
  const clearRecovery = vi.fn(async () => {});
  const notify = vi.fn();
  const runExclusive = vi.fn();
  let requestClose!: () => void;
  const ctx = {
    stateRef,
    setState: (update: (prev: WorkspaceInternalState) => WorkspaceInternalState) => {
      stateRef.current = update(stateRef.current);
    },
    ports: {
      app: { info: () => new Promise(() => {}), closeWindow },
      recovery: { load: async () => null },
      project: { create: () => project, save, recent: async () => { throw new Error('recent unavailable'); } },
      events: { onCloseRequest: (handler: () => void) => { requestClose = handler; } },
    },
    lifecycleRef: { current: { pendingCount: 0, runExclusive } },
    confirmDiscardIfDirty: (action: string) => confirmProjectSwitch(stateRef.current, action),
    notify, clearRecovery,
    history: { ensureInitialVersion: () => project },
  } as unknown as WorkspaceControllerContext;
  const render = () => useProjectController(ctx, stateRef.current, requestName);
  const actions = render();
  return {
    actions, render, stateRef, save, closeWindow, clearRecovery, notify, runExclusive,
    requestClose: () => requestClose(),
    finish: (saved = true) => finish({ saved, filePath: saved ? 'saved.aemb' : null, warnings: [] }),
  };
}

function stagePreview() {
  const app = setup();
  const item = createImportDraftItem({ id: 'leaf', fileName: 'leaf.svg', kind: 'svg', svgText: '<svg/>' });
  app.stateRef.current.importDraft = { items: [item], activeId: item.id };
  app.stateRef.current.dirty = false;
  return { ...app, item };
}

describe('unadopted import previews', () => {
  it('counts processing files and undone adoptions, excluding adopted items still linked to the design', () => {
    const { stateRef, item } = stagePreview();
    const { project, importDraft } = stateRef.current;
    const image = createImportDraftItem({ id: 'rose', fileName: 'rose.png', kind: 'image' });
    importDraft.items.push(image);
    item.status = 'done';
    project.design.objects.push(createPathObject({
      name: 'leaf', rings: [[{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 5 }]], fillColor: '#113355',
      sourceRef: { kind: 'manual', tool: 'test', artworkSourceId: item.sourceId }, zOrder: 0,
    }));
    expect(pendingImports(stateRef.current)).toEqual([image]);
    project.design.objects = [];
    expect(pendingImports(stateRef.current)).toEqual([item, image]);
  });

  it('excludes automatic AI previews only when their original can be restored without losing adjustments', () => {
    const { stateRef } = setup();
    const { project, importDraft } = stateRef.current;
    const candidate = AiCandidateService.createCandidates(project, {
      prompt: '花', count: 1, providerId: 'synthetic', modelId: 'm',
    }).candidates[0]!;
    const asset = createAsset({ kind: 'ai-image', mime: 'image/png', dataBase64: 'AQID', widthPx: 1, heightPx: 1 });
    project.design.assets[asset.id] = asset;
    candidate.status = 'completed';
    candidate.outputAssetIds = [asset.id];
    const item = createImportDraftItem({ id: 'rose', fileName: 'rose.png', kind: 'image' });
    item.aiSource = {
      id: item.id, name: item.fileName, kind: 'ai', role: 'production', status: 'ready',
      createdAt: '', updatedAt: '', sourceRevisionId: 'r1', candidate: null,
      aiCandidateId: candidate.id, candidateAssetId: asset.id, traceOptions: DEFAULT_TRACE_OPTIONS,
    };
    importDraft.items.push(item);
    expect(pendingImports(stateRef.current)).toEqual([]);
    item.status = 'ready';
    item.traceOptions = { ...DEFAULT_TRACE_OPTIONS, maxColors: 4 };
    expect(pendingImports(stateRef.current)).toEqual([item]);
    item.traceOptions = DEFAULT_TRACE_OPTIONS;
    item.colorOverrides = { '#FFFFFF': '#AAAAAA' };
    expect(pendingImports(stateRef.current)).toEqual([item]);
    item.colorOverrides = {};
    item.regions = { petal: {angleDeg:30} };
    expect(pendingImports(stateRef.current)).toEqual([item]);
    item.regions = {};
    item.placement = {id:item.id,angle:0,dx:1,dy:2,scale:1};
    expect(pendingImports(stateRef.current)).toEqual([item]);
    item.placement = undefined;
    item.draftCanvas = { ...project.design.canvas, widthMm: 240 };
    expect(pendingImports(stateRef.current)).toEqual([item]);
    item.draftCanvas = undefined;
    expect(pendingImports(stateRef.current)).toEqual([]);
    delete project.design.assets[asset.id];
    expect(pendingImports(stateRef.current)).toEqual([item]);
  });

  it('lets the user cancel an empty canvas save and explicitly save as without storing or clearing the preview', async () => {
    const app = stagePreview();
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.stubGlobal('window', { confirm });
    expect(await app.actions.saveProject()).toBe(false);
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/1 个预览.*画布为空[\s\S]*仅保存当前画布/));
    expect(app.save).not.toHaveBeenCalled();
    expect(app.clearRecovery).not.toHaveBeenCalled();
    const pending = app.actions.saveProject(true);
    expect(app.save).toHaveBeenCalledWith(expect.anything(), true, 'original.aemb');
    expect(app.save.mock.calls[0]![0]).not.toHaveProperty('importDraft');
    app.finish();
    expect(await pending).toBe(true);
    expect(pendingImports(app.stateRef.current)).toEqual([app.item]);
    expect(app.notify).toHaveBeenCalledWith('success', expect.stringContaining('预览未保存'));
  });

  it('protects even a clean canvas on close, new, open and recent project switches', async () => {
    const app = stagePreview();
    const confirm = vi.fn(() => false);
    vi.stubGlobal('window', { confirm });
    await app.actions.closeProject();
    await app.actions.createProject({ name: '新图案', widthMm: 120, heightMm: 120 }, false);
    await app.actions.openProject();
    app.stateRef.current.dirty = true;
    await app.actions.openRecent('other.aemb');
    expect(confirm).toHaveBeenCalledTimes(4);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('关闭项目会丢失 1 个尚未加入画布的预览'));
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('未保存的项目修改和 1 个'));
    expect(app.runExclusive).not.toHaveBeenCalled();
    expect(app.clearRecovery).not.toHaveBeenCalled();
  });

  it('offers return, explicit discard, or canvas-only save and close without prompting twice', async () => {
    const app = stagePreview();
    app.requestClose();
    expect(app.stateRef.current.closePromptOpen).toBe(true);
    app.actions.cancelClosePrompt();
    expect(app.stateRef.current.closePromptOpen).toBe(false);
    expect(app.closeWindow).not.toHaveBeenCalled();
    app.requestClose();
    const pending = app.actions.confirmCloseSave();
    app.finish();
    await pending;
    app.render();
    expect(app.closeWindow).toHaveBeenCalledTimes(1);
    const discard = stagePreview();
    discard.requestClose();
    discard.actions.confirmCloseDiscard();
    expect(discard.closeWindow).toHaveBeenCalledTimes(1);
    expect(discard.save).not.toHaveBeenCalled();
  });

  it('does not interpret a window close during ordinary save as permission to discard previews', async () => {
    const app = stagePreview();
    vi.stubGlobal('window', { confirm: () => true });
    const pending = app.actions.saveProject();
    app.requestClose();
    app.finish();
    await pending;
    app.render();
    expect(app.stateRef.current).toMatchObject({ dirty: false, closePromptOpen: true });
    expect(app.closeWindow).not.toHaveBeenCalled();
  });

  it('checks for new previews after an explicit save and close', async () => {
    const app = stagePreview();
    app.requestClose();
    const pending = app.actions.confirmCloseSave();
    app.finish();
    await pending;
    app.stateRef.current.importDraft.items.push(createImportDraftItem({ id: 'next', kind: 'image', fileName: 'next.png' }));
    app.render();
    expect(app.stateRef.current.closePromptOpen).toBe(true);
    expect(app.closeWindow).not.toHaveBeenCalled();
  });

  it('does not ask twice when the same pending trace finishes during an explicit save and close', async () => {
    const app = setup();
    const item = createImportDraftItem({ id: 'rose', fileName: 'rose.png', kind: 'image' });
    item.traceRequest = { token: 1, projectId: app.stateRef.current.project.manifest.id, widthMm: 120, heightMm: 120 };
    app.stateRef.current.importDraft.items = [item];
    app.requestClose();
    const pending = app.actions.confirmCloseSave();
    app.stateRef.current.importDraft.items = [{ ...item, status: 'ready' }];
    app.finish();
    await pending;
    app.render();
    expect(app.closeWindow).toHaveBeenCalledTimes(1);
  });
});

describe('project save and window close', () => {
  it('only publishes a new project name after the user accepts both dialogs and the write succeeds', async () => {
    const request = vi.fn(async (): Promise<string | null> => '  牡丹  ');
    const app = setup(request);
    app.stateRef.current.filePath = null;
    request.mockResolvedValueOnce(null);
    expect(await app.actions.saveProject()).toBe(false);
    expect(app.save).not.toHaveBeenCalled();
    const cancelled = app.actions.saveProject();
    await vi.waitFor(() => expect(app.save).toHaveBeenCalledTimes(1));
    expect(app.save.mock.calls[0]![0].manifest.name).toBe('牡丹');
    app.finish(false);
    expect(await cancelled).toBe(false);
    expect(app.stateRef.current.project.design.metadata.name).toBe('山茶花');
    const first = app.actions.saveProject();
    await vi.waitFor(() => expect(app.save).toHaveBeenCalledTimes(2));
    app.finish();
    expect(await first).toBe(true);
    expect(app.stateRef.current.project.design.metadata.name).toBe('牡丹');
    expect(app.stateRef.current.project.manifest.name).toBe('牡丹');
    request.mockClear();
    const quick = app.actions.saveProject();
    app.finish();
    expect(await quick).toBe(true);
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValueOnce('牡丹副本');
    const copy = app.actions.saveProject(true);
    await vi.waitFor(() => expect(app.save).toHaveBeenCalledTimes(4));
    expect(request).toHaveBeenCalledWith('牡丹', true);
    app.finish();
    expect(await copy).toBe(true);
    expect(app.stateRef.current.project.manifest.name).toBe('牡丹副本');
  });

  it('keeps edits made during a named save without reverting the name on the next save', async () => {
    const app = setup(async () => '新项目');
    const writing = app.actions.saveProject(true);
    await vi.waitFor(() => expect(app.save).toHaveBeenCalledTimes(1));
    const original = app.stateRef.current.project;
    app.stateRef.current = { ...app.stateRef.current, project: { ...original,
      design: { ...original.design, canvas: { ...original.design.canvas, widthMm: 180 } } } };
    app.finish();
    expect(await writing).toBe(false);
    expect(app.stateRef.current.dirty).toBe(true);
    const next = app.actions.saveProject();
    expect(app.save.mock.calls[1]![0].design).toMatchObject({ metadata: { name: '新项目' }, canvas: { widthMm: 180 } });
    app.finish();
    expect(await next).toBe(true);
  });

  it('stores the same live source metadata in recovery and manual saves without copying preview images', () => {
    const project = ensureProjectVersion(createBlankProject('山茶花'), '初始画布');
    const source: ArtworkSource = {
      id: 'leaf', name: 'leaf', role: 'production', kind: 'image', status: 'ready',
      createdAt: '2026-12-28', updatedAt: '2026-12-28', sourceRevisionId: 'r1', candidate: null,
      image: { fileName: 'leaf.png', mime: 'image/png', dataBase64: 'AQID', widthPx: 1, heightPx: 1 },
    };
    const current = { project, artworkSources: [source, { ...source, name: '绿叶' }] };
    const saved = projectForStorage(current);
    const recovery = projectForStorage(current, true);
    expect(saved.versions).toHaveLength(1);
    expect(recovery.versions).toEqual([]);
    expect(recovery.design.artworkCatalog?.sources).toEqual(saved.design.artworkCatalog?.sources);
    expect(recovery.design.artworkCatalog?.sources).toHaveLength(1);
    expect(recovery.design.artworkCatalog?.sources[0]?.name).toBe('绿叶');
    expect(recovery.design.artworkCatalog?.sources[0]).not.toHaveProperty('image');
    expect(projectForStorage({ project: saved, artworkSources: [] }, true).design.artworkCatalog?.sources).toEqual([]);
  });

  it('keeps uncommitted simplification out of ordinary saves and window close', async () => {
    const app = setup();
    app.stateRef.current.shell.overlay = 'simplify';
    app.requestClose();
    expect(app.stateRef.current.closePromptOpen).toBe(false);
    await app.actions.confirmCloseSave();
    expect(app.save).not.toHaveBeenCalled();
    expect(app.closeWindow).not.toHaveBeenCalled();
    expect(app.clearRecovery).not.toHaveBeenCalled();
    expect(app.notify).toHaveBeenCalledWith('warn', expect.stringContaining('应用或取消'));
  });

  it('coalesces requests, prevents project switches and closes only after a successful write', async () => {
    const app = setup();
    const pending = app.actions.saveProject();
    app.requestClose();
    app.requestClose();
    await app.actions.saveProject(true);
    await app.actions.openProject();
    await app.actions.closeProject();
    expect(app.save).toHaveBeenCalledTimes(1);
    expect(app.clearRecovery).not.toHaveBeenCalled();
    expect(app.closeWindow).not.toHaveBeenCalled();
    app.finish();
    expect(await pending).toBe(true);
    app.render();
    expect(app.stateRef.current).toMatchObject({ filePath: 'saved.aemb', dirty: false });
    expect(app.closeWindow).toHaveBeenCalledTimes(1);
    expect(app.notify).toHaveBeenLastCalledWith('success', '项目已保存。');
  });

  it('keeps new edits and their recovery draft when the user closes during a slow write', async () => {
    const app = setup();
    const pending = app.actions.saveProject();
    app.requestClose();
    app.stateRef.current.project = createBlankProject('新编辑');
    app.finish();
    expect(await pending).toBe(false);
    app.render();
    expect(app.stateRef.current).toMatchObject({ dirty: true, closePromptOpen: true });
    expect(app.clearRecovery).not.toHaveBeenCalled();
    expect(app.closeWindow).not.toHaveBeenCalled();
  });

  it('checks dirty state again after saving from the close prompt', async () => {
    const app = setup();
    app.requestClose();
    const pending = app.actions.confirmCloseSave();
    app.finish();
    await pending;
    app.stateRef.current.dirty = true;
    app.render();
    expect(app.stateRef.current.closePromptOpen).toBe(true);
    expect(app.closeWindow).not.toHaveBeenCalled();
  });

  it('ignores a late result after reopening another copy with the same project ID', async () => {
    const app = setup();
    const pending = app.actions.confirmCloseSave();
    app.actions.applyOpenedProject({ project: createBlankProject(), filePath: 'copy.aemb', warnings: [] });
    app.finish();
    await pending;
    app.render();
    expect(app.stateRef.current).toMatchObject({ filePath: 'copy.aemb', projectEpoch: 2, busy: null });
    expect(app.clearRecovery).not.toHaveBeenCalled();
    expect(app.closeWindow).not.toHaveBeenCalled();
  });

  it('never exits on cancellation or failure, and releases the lock for retry', async () => {
    const app = setup();
    const pending = app.actions.saveProject();
    app.requestClose();
    app.finish(false);
    expect(await pending).toBe(false);
    app.render();
    app.save.mockRejectedValueOnce(new Error('disk full'));
    await app.actions.confirmCloseSave();
    app.render();
    expect(app.save).toHaveBeenCalledTimes(2);
    expect(app.stateRef.current).toMatchObject({ filePath: 'original.aemb', dirty: true, busy: null });
    expect(app.closeWindow).not.toHaveBeenCalled();
    expect(app.clearRecovery).not.toHaveBeenCalled();
  });

  it('does not save the launcher placeholder or reuse the original path after recovery', async () => {
    const app = setup();
    app.stateRef.current.hasOpenProject = false;
    expect(await app.actions.saveProject()).toBe(false);
    expect(app.save).not.toHaveBeenCalled();
    app.stateRef.current.recoveryOffer = {
      project: app.stateRef.current.project, filePath: 'original.aemb',
      name: '山茶花', savedAt: new Date().toISOString(),
    };
    app.actions.restoreRecovery();
    expect(app.stateRef.current).toMatchObject({ filePath: null, hasOpenProject: true, dirty: true });
    const pending = app.actions.saveProject();
    expect(app.save).toHaveBeenCalledWith(expect.anything(), false, null);
    app.finish();
    await pending;
  });
});
