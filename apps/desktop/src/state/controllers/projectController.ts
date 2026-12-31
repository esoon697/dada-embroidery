import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createAsset,
  decodeProject,
  createEmptyArtworkCatalog,
  PROJECT_SCHEMA_VERSION,
  type ProjectSnapshot,
} from '@aemb/core';
import {
  AiSessionService,
  StitchEditingService,
  cloneProjectLight,
  restoreProjectVersion,
} from '../../application/index';
import { createInitialAiDraft } from '../aiDraftSlice';
import { createInitialImportDraft, type ImportDraftItem } from '../importDraftSlice';
import { canvasSaveWarning, pendingImports } from '../pendingImports';
import { buildStarterObjects } from '../../lib/starter';
import { artworkSourceRecordOf } from '../artworkTypes';
import { reconcileCandidateAdoptions } from './historyController';
import { hydrateSourcesFromCatalog } from '../artworkState';
import { createBlankProject } from '../projectSlice';
import { errorText } from '../workspaceHelpers';
import type { WorkspaceControllerContext } from '../workspaceControllerContext';
import type { WorkspaceInternalState } from '../workspaceController';

type Opened = { project: ProjectSnapshot; filePath: string | null; warnings: { code?: string; message: string }[] };

/** A migration or partial recovery must not bind Ctrl+S to the source file. */
export function projectOpenPolicy(opened: Opened) {
  const version = opened.project.manifest.schemaVersion;
  const legacy = version < PROJECT_SCHEMA_VERSION;
  const issues = opened.warnings.filter(row => !['legacy-schema-v1', 'legacy-schema-v2', 'asset-recovered',
    'ai-jobs-interrupted'].includes(row.code ?? ''));
  const detached = legacy || issues.length > 0;
  const message = issues.length ? '项目有 ' + issues.length + ' 条完整性警告，保存时请另存副本。'
    : legacy ? '已读取 v' + version + ' 项目。首次保存将另存为 v' + PROJECT_SCHEMA_VERSION + '，请保留原件。'
    : opened.warnings.length ? opened.warnings[0].message : '已打开「' + opened.project.manifest.name + '」。';
  return { filePath: detached ? null : opened.filePath, message, warn: detached || !!opened.warnings.length };
}

function emptyProject(name = '未命名设计'): ProjectSnapshot {
  return createBlankProject(name);
}

/** Recovery and manual saves share the same source metadata, without worker payloads. */
export function projectForStorage(current: Pick<WorkspaceInternalState, 'project' | 'artworkSources'>, recovery = false) {
  const project = cloneProjectLight(recovery ? { ...current.project, versions: [] } : current.project);
  const catalog = project.design.artworkCatalog ?? createEmptyArtworkCatalog();
  const sources = new Map(current.artworkSources.map(source => [source.id, artworkSourceRecordOf(source)]));
  project.design.artworkCatalog = {
    ...catalog, sources: [...sources.values()], revision: catalog.revision + current.artworkSources.length,
    updatedAt: new Date().toISOString(),
  };
  return project;
}

/**
 * Project domain controller.
 * Owns: project lifecycle (new/open/save/close/recent), recovery draft actions,
 * version rollback and clear-canvas. All project mutations go through the
 * unified history entry; host file/dialog access goes through ctx.ports.
 */
export function useProjectController(ctx: WorkspaceControllerContext, state: WorkspaceInternalState,
  requestSaveName?: (name: string, saveAs: boolean) => Promise<string | null>) {
  const { stateRef, setState, ports, notify, coordinatorRef, lifecycleRef, clearRecovery, confirmDiscardIfDirty, history } = ctx;
  const { commit, ensureInitialVersion } = history;
  // Menu, keyboard and window events can arrive before React renders the busy flag.
  const saving = useRef<{ closeAfterSave: boolean } | null>(null);
  const [savedForClose, setSavedForClose] = useState<{
    epoch: number;
    discard: Map<string, ImportDraftItem>;
  } | null>(null);
  const canSwitchProject = useCallback((action: string) => {
    if (saving.current || stateRef.current.busy === 'save') {
      notify('info', '项目正在保存，请在保存完成后重试。');
      return false;
    }
    return confirmDiscardIfDirty(action);
  }, [confirmDiscardIfDirty, notify, stateRef]);

  const applyStarter = useCallback(
    (project: ProjectSnapshot): ProjectSnapshot => {
      const draft = cloneProjectLight(project);
      const starter = buildStarterObjects(draft.design.canvas.widthMm, draft.design.canvas.heightMm);
      for (const item of starter) {
        draft.design.objects.push(item.design);
        draft.embroidery.objects.push(item.embroidery);
      }
      draft.design.revision = (draft.design.revision ?? 0) + 1;
      draft.design.metadata.modifiedAt = new Date().toISOString();
      return draft;
    },
    [],
  );

  const applyOpenedProject = useCallback(
    (opened: Opened) => {
      const policy = projectOpenPolicy(opened);
      const hydrated = StitchEditingService.hydrateProject(ensureInitialVersion(opened.project, '打开项目'));
      AiSessionService.hydrateProject(hydrated);
      const project = hydrated;
      const runtime = project.runtime;
      const activeSession = AiSessionService.activeSession(project);
      setState((prev) => ({
        ...prev,
        project,
        projectEpoch: prev.projectEpoch + 1,
        hasOpenProject: true,
        filePath: policy.filePath,
        dirty: false,
        past: [],
        future: [],
        quality: runtime?.quality ?? null,
        run: runtime?.run ?? null,
        warnings: [...(runtime?.warnings ?? []), ...opened.warnings.map((warning) => warning.message)],
        validation: runtime?.validation ?? [],
        selectedId: null,
        selectedIds: [],
        selectedStitchIds: [],
        shell: {
          ...prev.shell,
          screen: 'workbench',
          workspace: project.embroidery.objects.length > 0 ? 'embroidery' : 'artwork',
          embroideryPanel: 'properties',
          overlay: null,
          creationOpen: false,
        },
        busy: null,
        jobs: { active: null, progress: 0 },
        aiJobs: [],
        aiBusy: false,
        aiActiveCandidateId: activeSession?.activeCandidateId ?? null,
        aiPreviewAssetId: null,
        aiDraft: createInitialAiDraft(),
        aiLocalPreview: null,
        aiLocalBusy: false,
        importDraft: createInitialImportDraft(),
        pendingAdoptSource: null,
        artworkSources: hydrateSourcesFromCatalog(project),
        activeSourceId: null,
        pendingImageImport: null,
        lastAdoption: null,
        lastExport: null,
        recoveryOffer: null,
        focusedStitchIndex: null,
      }));
      notify(policy.warn ? 'warn' : 'success', policy.message);
    },
    [notify],
  );

  const createProject = useCallback(
    async (
      options: { name: string; widthMm: number; heightMm: number },
      withStarter: boolean,
      startMode: 'blank' | 'ai' | 'import' = 'blank',
      launch?: WorkspaceInternalState['launch'],
    ) => {
      if (!canSwitchProject('新建项目')) return;
      try {
        await lifecycleRef.current!.runExclusive('new', async () => {
          setState((prev) => ({ ...prev, busy: 'open' }));
          try {
            const created = await ports.project.create(options);
            const project = ensureInitialVersion(
              withStarter ? applyStarter(created) : created,
              withStarter ? '示例图案' : '空白画布',
            );
            const aiDraft = createInitialAiDraft();
            if (launch?.reference) {
              const asset = createAsset({ ...launch.reference, kind: 'import-image', provenance: { role: 'ai-base' } });
              project.design.assets[asset.id] = asset;
              aiDraft.picture = { assetId: asset.id };
            }
            aiDraft.prompt = launch?.prompt ?? '';
            await clearRecovery();
            setState((prev) => ({
              ...prev,
              launch,
              notice: null,
              project,
              projectEpoch: prev.projectEpoch + 1,
              hasOpenProject: true,
              filePath: null,
              dirty: withStarter || !!launch?.reference,
              past: [],
              future: [],
              quality: null,
              run: null,
              warnings: [],
              validation: [],
              selectedId: null,
              selectedIds: [],
              selectedStitchIds: [],
              shell: {
                ...prev.shell,
                screen: 'workbench',
                workspace: withStarter ? 'embroidery' : 'artwork',
                embroideryPanel: 'properties',
                overlay: null,
                creationOpen: startMode !== 'blank',
                creationModule: startMode === 'import' ? 'import' : 'ai',
              },
              busy: null,
              jobs: { active: null, progress: 0 },
              aiJobs: [],
              aiBusy: false,
              aiActiveCandidateId: null,
              aiPreviewAssetId: aiDraft.picture?.assetId ?? null,
              aiDraft,
              aiLocalPreview: null,
              aiLocalBusy: false,
              importDraft: createInitialImportDraft(),
              pendingAdoptSource: null,
              artworkSources: [],
              activeSourceId: null,
              pendingImageImport: null,
              lastAdoption: null,
              lastExport: null,
              recoveryOffer: null,
              focusedStitchIndex: null,
            }));

          } catch (error) {
            setState((prev) => ({ ...prev, busy: null }));
            notify('error', `新建项目失败：${errorText(error)}`);
          }
        });
      } catch (error) {
        notify('error', `新建项目失败：${errorText(error)}`);
      }
    },
    [applyStarter, clearRecovery, canSwitchProject, notify],
  );

  const loadStarter = useCallback(() => {
    let total = 0;
    commit((draft) => {
      const starter = buildStarterObjects(draft.design.canvas.widthMm, draft.design.canvas.heightMm);
      for (const item of starter) {
        draft.design.objects.push(item.design);
        draft.embroidery.objects.push(item.embroidery);
      }
      total = draft.design.objects.length;
    }, { label: '添加示例图案' });
    notify('success', `已加入示例图形（当前共 ${total} 个对象）。`);
  }, [commit, notify]);

  const openProject = useCallback(async (dropped?: File) => {
    if (!canSwitchProject('打开其他项目')) return;
    try {
      await lifecycleRef.current!.runExclusive('open', async () => {
        setState((prev) => ({ ...prev, busy: 'open' }));
        try {
          const opened = dropped
            ? { ...decodeProject(new Uint8Array(await dropped.arrayBuffer())), filePath: null }
            : await ports.project.open();
          if (!opened) {
            setState((prev) => ({ ...prev, busy: null }));
            return;
          }
          await clearRecovery();
          applyOpenedProject(opened);
          if (dropped) setState(prev => ({ ...prev, dirty: true }));
        } catch (error) {
          setState((prev) => ({ ...prev, busy: null }));
          notify('error', `打开项目失败：${errorText(error)}`);
        }
      });
    } catch (error) {
      notify('error', `打开项目失败：${errorText(error)}`);
    }
  }, [applyOpenedProject, clearRecovery, canSwitchProject, notify]);

  const openRecent = useCallback(
    async (filePath: string) => {
      if (!canSwitchProject('打开其他项目')) return;
      try {
        await lifecycleRef.current!.runExclusive('open', async () => {
          setState((prev) => ({ ...prev, busy: 'open' }));
          try {
            const opened = await ports.project.openPath(filePath);
            await clearRecovery();
            applyOpenedProject(opened);
          } catch (error) {
            setState((prev) => ({ ...prev, busy: null }));
            notify('error', `打开项目失败：${errorText(error)}`);
          }
        });
      } catch (error) {
        notify('error', `打开项目失败：${errorText(error)}`);
      }
    },
    [applyOpenedProject, clearRecovery, canSwitchProject, notify],
  );

  const removeRecent = useCallback(async (filePath: string) => {
    try {
      const recent = await ports.project.removeRecent(filePath);
      setState((prev) => ({ ...prev, recent }));
    } catch {
      // Removing a recent entry is best-effort.
    }
  }, []);

  const renameProject = useCallback((input: string) => {
    const name = input.trim().slice(0, 80);
    if (!name || name === stateRef.current.project.design.metadata.name) return;
    commit(draft => {
      draft.design.metadata.name = name;
      draft.manifest.name = name;
    }, { label: '重命名项目' });
  }, [commit, stateRef]);

  const refreshRecent = useCallback(async () => {
    try {
      const recent = await ports.project.recent();
      setState((prev) => ({ ...prev, recent }));
    } catch {
      // Recent list is optional.
    }
  }, [ports, setState]);

  useEffect(() => {
    if (state.shell.screen === 'launcher' && state.projectEpoch > 0) void refreshRecent();
  }, [state.shell.screen, state.projectEpoch, refreshRecent]);

  const saveProject = useCallback(
    async (saveAs = false, closeAfterSave = false): Promise<boolean> => {
      if (saving.current) {
        if (closeAfterSave) saving.current.closeAfterSave = true;
        return false;
      }
      let current = stateRef.current;
      if (current.shell.overlay === 'simplify') {
        notify('warn', '请先应用或取消简化预览，再保存项目。');
        return false;
      }
      if (!current.hasOpenProject || current.busy || lifecycleRef.current?.pendingCount) return false;
      const previews = pendingImports(current);
      if (previews.length && !closeAfterSave && !window.confirm(
        `${canvasSaveWarning(current.project, previews)}\n\n确定仅保存当前画布吗？选择“取消”可返回处理预览。`,
      )) return false;
      saving.current = { closeAfterSave };
      try {
        let name: string | undefined;
        if (requestSaveName && (saveAs || !current.filePath)) {
          name = (await requestSaveName(current.project.design.metadata.name || current.project.manifest.name, saveAs))?.trim().slice(0, 80);
          if (!name || stateRef.current.projectEpoch !== current.projectEpoch) return false;
          // A background plan can finish while the name field has focus.
          current = stateRef.current;
        }
        setState((prev) => ({ ...prev, busy: 'save' }));
        const projectToSave = projectForStorage(current);
        // The native file picker may still be cancelled. Only publish the
        // requested name to the live project after a successful write.
        if (name) {
          projectToSave.design.metadata.name = name;
          projectToSave.manifest.name = name;
        }
        const result = await ports.project.save(projectToSave, saveAs, current.filePath);
        if (stateRef.current.projectEpoch !== current.projectEpoch) return false;
        if (!result.saved) {
          setState((prev) => ({ ...prev, busy: null }));
          notify('info', '已取消保存。');
          return false;
        }
        const unchanged = (value: WorkspaceInternalState) =>
          value.project === current.project && value.artworkSources === current.artworkSources;
        if (unchanged(stateRef.current)) await clearRecovery();
        if (stateRef.current.projectEpoch !== current.projectEpoch) return false;
        const clean = unchanged(stateRef.current);
        setState(prev => {
          if (prev.projectEpoch !== current.projectEpoch) return prev;
          let project = prev.project;
          if (unchanged(prev)) project = projectToSave;
          else if (name && project.design.metadata.name === current.project.design.metadata.name) {
            // Keep concurrent edits without reverting the name on the next Ctrl+S.
            project = { ...project, manifest: { ...project.manifest, name },
              design: { ...project.design, metadata: { ...project.design.metadata, name } } };
          }
          return {
            ...prev, busy: null, filePath: result.filePath, dirty: !unchanged(prev),
            project,
          };
        });
        // Only the explicit save-and-close button authorizes discarding previews.
        // A window close event during a normal save must still ask after the write.
        if (saving.current.closeAfterSave) setSavedForClose({
          epoch: current.projectEpoch, discard: new Map(closeAfterSave ? previews.map(item => [item.id, item]) : []),
        });
        const remaining = pendingImports(stateRef.current).length;
        notify('success', !clean ? '已保存之前的版本，新的修改仍待保存。'
          : remaining ? `画布已保存，另有 ${remaining} 个预览未保存。` : '项目已保存。');
        void refreshRecent();
        return clean;
      } catch (error) {
        if (stateRef.current.projectEpoch !== current.projectEpoch) return false;
        setState((prev) => ({ ...prev, busy: null }));
        notify('error', `保存失败（原文件未被覆盖）：${errorText(error)}`);
        return false;
      } finally {
        saving.current = null;
      }
    },
    [clearRecovery, lifecycleRef, notify, ports, refreshRecent, requestSaveName, setState, stateRef],
  );

  const closeProject = useCallback(async () => {
    if (!canSwitchProject('关闭项目')) return;
    try {
      await lifecycleRef.current!.runExclusive('close', async () => {
        await clearRecovery();
        const fresh = emptyProject();
        setState((prev) => ({
          ...prev,
          project: fresh,
          projectEpoch: prev.projectEpoch + 1,
          hasOpenProject: false,
          filePath: null,
          dirty: false,
          past: [],
          future: [],
          quality: null,
          run: null,
          warnings: [],
          validation: [],
          selectedId: null,
          selectedIds: [],
          selectedStitchIds: [],
          shell: { screen: 'launcher', workspace: 'artwork', embroideryPanel: 'properties', overlay: null, creationOpen: false, creationModule: 'ai' },
          busy: null,
          jobs: { active: null, progress: 0 },
          aiJobs: [],
          aiBusy: false,
          aiActiveCandidateId: null,
          aiPreviewAssetId: null,
          aiDraft: createInitialAiDraft(),
          aiLocalPreview: null,
          aiLocalBusy: false,
          importDraft: createInitialImportDraft(),
          pendingAdoptSource: null,
          artworkSources: [],
          activeSourceId: null,
          pendingImageImport: null,
          lastAdoption: null,
          lastExport: null,
          recoveryOffer: null,
          focusedStitchIndex: null,
          closePromptOpen: false,
        }));
        notify('success', '已关闭项目。');
      });
    } catch (error) {
      setState((prev) => ({ ...prev, busy: null }));
      notify('error', `关闭项目失败：${errorText(error)}`);
    }
  }, [clearRecovery, canSwitchProject, notify]);

  const clearCanvas = useCallback(() => {
    if (!window.confirm('确定清空当前画布上的全部设计对象和针迹吗？')) return;
    if (!window.confirm('二次确认：清空操作会生成一个版本记录，之后可通过版本面板回退。继续清空？')) return;
    commit(
      (draft) => {
        draft.design.objects = [];
        draft.embroidery.objects = [];
        draft.stitches = [];
        draft.colorBlocks = [];
        delete draft.stitchEditing;
        draft.runtime = {
          schemaVersion: 2,
          run: null,
          quality: null,
          validation: [],
          warnings: [],
          plan: null,
          exports: draft.runtime?.exports ?? [],
          ...(draft.runtime?.selectedHoopId !== undefined ? { selectedHoopId: draft.runtime.selectedHoopId } : {}),
          ...(draft.runtime?.machineName !== undefined ? { machineName: draft.runtime.machineName } : {}),
        };
      },
      { label: '清空画布', selection: null },
    );
    setState((prev) => ({
      ...prev,
      selectedId: null,
      selectedIds: [],
      selectedStitchIds: [],
      quality: null,
      run: null,
      warnings: [],
      validation: [],
      lastExport: null,
      focusedStitchIndex: null,
      lastAdoption: null,
      activeSourceId: null,
    }));
    notify('success', '图案已清空；素材与版本保留，需要时可在“版本记录”中回退。');
  }, [commit, notify]);

  const restoreVersion = useCallback(
    (versionId: string) => {
      const version = stateRef.current.project.versions?.find((entry) => entry.id === versionId);
      if (!version) {
        notify('warn', '找不到该版本，可能已被清理。');
        return;
      }
      const current = stateRef.current.project;
      const warning = current.stitchEditing?.finalDocument.edited || current.runtime?.plan?.source?.kind === 'machine-document'
        ? '当前的机器针迹和手修结果会从画布移除。建议先另存项目。' : '';
      if (!window.confirm(`回退到版本「${version.label}」？当前图形和工艺参数会被替换，需重新制版。${warning}`)) return;
      let firstId: string | null = null;
      let missingAssetIds: string[] = [];
      commit(
        (draft) => {
          const restored = restoreProjectVersion(version, draft.design.assets);
          missingAssetIds = restored.missingAssetIds;
          draft.design = restored.design;
          reconcileCandidateAdoptions(draft);
          draft.manifest.name = restored.design.metadata.name;
          draft.embroidery = restored.embroidery;
          draft.stitches = [];
          draft.colorBlocks = [];
          delete draft.stitchEditing;
          draft.runtime = {
            schemaVersion: 2,
            run: null,
            quality: null,
            validation: [],
            warnings: [],
            plan: null,
            exports: draft.runtime?.exports ?? [],
            ...(draft.runtime?.selectedHoopId !== undefined ? { selectedHoopId: draft.runtime.selectedHoopId } : {}),
            ...(draft.runtime?.machineName !== undefined ? { machineName: draft.runtime.machineName } : {}),
          };
          firstId = draft.design.objects[0]?.id ?? null;
        },
        { label: `回退到：${version.label}`, selection: null },
      );
      setState((prev) => ({
        ...prev,
        selectedId: null,
        selectedIds: [],
        selectedStitchIds: [],
        quality: null,
        run: null,
        warnings: missingAssetIds.length > 0 ? [`版本引用的资产缺失：${missingAssetIds.join(', ')}`] : [],
        validation: [],
        lastExport: null,
        artworkSources: hydrateSourcesFromCatalog(prev.project),
        activeSourceId: null,
        lastAdoption: null,
        focusedStitchIndex: null,
      }));
      notify(
        missingAssetIds.length > 0 ? 'warn' : 'success',
        missingAssetIds.length > 0
          ? `已回退到「${version.label}」，但 ${missingAssetIds.length} 个资产引用缺失。`
          : `已回退到「${version.label}」，并生成新的回退版本。需要重新制版后导出。`,
      );
    },
    [commit, notify],
  );

  const restoreRecovery = useCallback(() => {
    const entry = stateRef.current.recoveryOffer;
    if (!entry) return;
    entry.project = StitchEditingService.hydrateProject(ensureInitialVersion(entry.project, '恢复草稿'));
    AiSessionService.hydrateProject(entry.project);
    const runtime = entry.project.runtime;
    const activeSession = AiSessionService.activeSession(entry.project);
    setState((prev) => ({
      ...prev,
      project: entry.project,
      projectEpoch: prev.projectEpoch + 1,
      hasOpenProject: true,
      // The original file may have changed since this draft was captured.
      filePath: null,
      dirty: true,
      past: [],
      future: [],
      quality: runtime?.quality ?? null,
      run: runtime?.run ?? null,
      warnings: runtime?.warnings ?? [],
      validation: runtime?.validation ?? [],
      selectedId: null,
      selectedIds: [],
      selectedStitchIds: [],
      shell: {
        screen: 'workbench',
        workspace: entry.project.embroidery.objects.length > 0 ? 'embroidery' : 'artwork',
        embroideryPanel: 'properties',
        overlay: null,
        creationOpen: false,
        creationModule: 'ai',
      },
      busy: null,
      jobs: { active: null, progress: 0 },
      aiJobs: [],
      aiBusy: false,
      aiActiveCandidateId: activeSession?.activeCandidateId ?? null,
      aiPreviewAssetId: null,
      aiDraft: createInitialAiDraft(),
      aiLocalPreview: null,
      aiLocalBusy: false,
      importDraft: createInitialImportDraft(),
      pendingAdoptSource: null,
      artworkSources: hydrateSourcesFromCatalog(entry.project),
      activeSourceId: null,
      lastAdoption: null,
      lastExport: null,
      recoveryOffer: null,
      closePromptOpen: false,
      focusedStitchIndex: null,
    }));
    notify('success', `已恢复 ${new Date(entry.savedAt).toLocaleString('zh-CN')} 的自动保存草稿，请确认后保存。`);
  }, [notify]);

  const discardRecovery = useCallback(() => {
    void clearRecovery();
    setState((prev) => ({ ...prev, recoveryOffer: null }));
    notify('info', '已丢弃自动恢复草稿。');
  }, [clearRecovery, notify]);

  const confirmCloseSave = useCallback(async () => {
    await saveProject(false, true);
  }, [saveProject]);

  // Wait for React to commit the save and any edits queued during the write.
  useEffect(() => {
    if (savedForClose === null) return;
    setSavedForClose(null);
    if (state.projectEpoch !== savedForClose.epoch || saving.current) return;
    const newPreview = pendingImports(state).some(item => {
      const approved = savedForClose.discard.get(item.id);
      if (approved === item) return false;
      // Completing the same trace is not a new edit. A retrace or recolor is.
      return approved?.status !== 'processing' || !approved.traceRequest ||
        approved.traceRequest !== item.traceRequest || approved.colorOverrides !== item.colorOverrides ||
        approved.regions!==item.regions || approved.placement!==item.placement;
    });
    if (state.dirty || newPreview) {
      setState(prev => ({ ...prev, closePromptOpen: true }));
      return;
    }
    setState(prev => ({ ...prev, closePromptOpen: false }));
    void ports.app.closeWindow().catch(() => undefined);
  }, [savedForClose, state, ports, setState]);

  const confirmCloseDiscard = useCallback(() => {
    if (saving.current) return;
    void clearRecovery();
    setState((prev) => ({ ...prev, closePromptOpen: false }));
    void ports.app.closeWindow().catch(() => undefined);
  }, [clearRecovery]);

  const cancelClosePrompt = useCallback(() => {
    if (saving.current) return;
    setState((prev) => ({ ...prev, closePromptOpen: false }));
  }, []);

  // Host bootstrapping and recovery/close lifecycle effects. Keeping them here
  // makes ProjectController the single owner of project lifecycle state
  // (ready/appInfo/recent/recoveryOffer/closePromptOpen).
  useEffect(() => {
    let cancelled = false;
    const boot = async () => {
      try {
        const [info, recent, created, recovery] = await Promise.all([
          ports.app.info(),
          ports.project.recent().catch(() => []),
          ports.project.create({ name: '未命名设计', widthMm: 120, heightMm: 120 }),
          ports.recovery.load().catch(() => null),
        ]);
        if (cancelled) return;
        setState((prev) => ({
          ...prev,
          appInfo: info,
          recent,
          project: created,
          recoveryOffer: recovery,
          ready: true,
        }));
      } catch (error) {
        if (cancelled) return;
        setState((prev) => ({ ...prev, ready: true }));
        notify('error', `初始化失败：${errorText(error)}`);
      }
    };
    void boot();
    return () => {
      cancelled = true;
    };
  }, [notify, ports, setState]);

  // Debounced crash-recovery draft for unsaved changes: current project + one
  // copy of each asset, no versions and no undo stack.
  useEffect(() => {
    if (!state.ready || !state.dirty || state.recoveryOffer || state.busy === 'save' || state.shell.overlay === 'simplify') return undefined;
    const timer = window.setTimeout(() => {
      const current = stateRef.current;
      if (!current.ready || !current.dirty || current.recoveryOffer || current.shell.overlay === 'simplify') return;
      const draft = projectForStorage(current, true);
      void ports.recovery
        .save({
          savedAt: new Date().toISOString(),
          name: current.project.design.metadata.name || current.project.manifest.name || '未命名设计',
          filePath: current.filePath,
          project: draft,
        })
        .catch(() => undefined);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [ports, state.ready, state.dirty, state.recoveryOffer, state.project, state.artworkSources, state.filePath, state.busy, state.shell.overlay, stateRef]);

  useEffect(() => {
    const unsubscribe = ports.events.onCloseRequest(() => {
      if (stateRef.current.shell.overlay === 'simplify') {
        notify('warn', '请先应用或取消简化预览，再关闭应用。');
        return;
      }
      if (saving.current) {
        saving.current.closeAfterSave = true;
        return;
      }
      const current = stateRef.current;
      if (!current.dirty && !pendingImports(current).length) {
        void ports.app.closeWindow().catch(() => undefined);
        return;
      }
      setState((prev) => ({ ...prev, closePromptOpen: true }));
    });
    return unsubscribe;
  }, [notify, ports, setState, stateRef]);

  useEffect(() => {
    if (stateRef.current.appInfo?.platform !== 'browser') return undefined;
    // Headless smoke runs should not hang on a browser confirmation prompt; recovery still protects data.
    if (navigator.webdriver) return undefined;
    const handler = (event: BeforeUnloadEvent): void => {
      if (!stateRef.current.dirty && !pendingImports(stateRef.current).length) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [state.ready, stateRef]);

  return {
    applyOpenedProject,
    createProject,
    loadStarter,
    openProject,
    openRecent,
    removeRecent,
    renameProject,
    saveProject,
    refreshRecent,
    closeProject,
    clearCanvas,
    restoreVersion,
    restoreRecovery,
    discardRecovery,
    confirmCloseSave,
    confirmCloseDiscard,
    cancelClosePrompt,
  };
}
