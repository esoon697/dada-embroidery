import { useCallback, useEffect } from 'react';
import {
  createAsset,
  decodeProject,
  createEmptyArtworkCatalog,
  upsertArtworkSourceRecord,
  type ArtworkSourceRecord,
  type ProjectSnapshot,
} from '@aemb/core';
import {
  AiSessionService,
  StitchEditingService,
  cloneProjectLight,
  restoreProjectVersion,
} from '../../application/index';
import { createInitialAiDraft } from '../aiDraftSlice';
import { createInitialImportDraft } from '../importDraftSlice';
import { buildStarterObjects } from '../../lib/starter';
import { artworkSourceRecordOf, type ArtworkSource } from '../artworkTypes';
import { hydrateSourcesFromCatalog } from '../artworkState';
import { createBlankProject } from '../projectSlice';
import { errorText } from '../workspaceHelpers';
import type { WorkspaceControllerContext } from '../workspaceControllerContext';
import type { WorkspaceInternalState } from '../workspaceController';

function emptyProject(name = '未命名设计'): ProjectSnapshot {
  return createBlankProject(name);
}

/**
 * Project domain controller.
 * Owns: project lifecycle (new/open/save/close/recent), recovery draft actions,
 * version rollback and clear-canvas. All project mutations go through the
 * unified history entry; host file/dialog access goes through ctx.ports.
 */
export function useProjectController(ctx: WorkspaceControllerContext, state: WorkspaceInternalState) {
  const { stateRef, setState, ports, notify, coordinatorRef, lifecycleRef, clearRecovery, confirmDiscardIfDirty, history } = ctx;
  const { commit, ensureInitialVersion } = history;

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
    (opened: { project: ProjectSnapshot; filePath: string | null; warnings: { message: string }[] }) => {
      const hydrated = StitchEditingService.hydrateProject(ensureInitialVersion(opened.project, '打开项目'));
      AiSessionService.hydrateProject(hydrated);
      const project = hydrated;
      const runtime = project.runtime;
      const activeSession = AiSessionService.activeSession(project);
      setState((prev) => ({
        ...prev,
        project,
        filePath: opened.filePath,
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
        aiActiveCandidateId: activeSession?.activeCandidateId ?? null,
        aiReferenceAssetIds: [],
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
    },
    [],
  );

  const createProject = useCallback(
    async (
      options: { name: string; widthMm: number; heightMm: number },
      withStarter: boolean,
      startMode: 'blank' | 'ai' | 'import' = 'blank',
      launch?: WorkspaceInternalState['launch'],
    ) => {
      if (!confirmDiscardIfDirty('新建项目')) return;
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
              aiDraft.baseAssetId = asset.id;
              aiDraft.instruction = launch.prompt ?? '';
            } else aiDraft.prompt = launch?.prompt ?? '';
            await clearRecovery();
            setState((prev) => ({
              ...prev,
              launch,
              notice: null,
              project,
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
              aiActiveCandidateId: null,
              aiReferenceAssetIds: [],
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
    [applyStarter, clearRecovery, confirmDiscardIfDirty, notify],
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
    if (!confirmDiscardIfDirty('打开其他项目')) return;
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
          notify(
            opened.warnings.length > 0 ? 'warn' : 'success',
            opened.warnings.length > 0
              ? `已打开项目，但有 ${opened.warnings.length} 条完整性警告。`
              : `已打开「${opened.project.manifest.name}」。`,
          );
        } catch (error) {
          setState((prev) => ({ ...prev, busy: null }));
          notify('error', `打开项目失败：${errorText(error)}`);
        }
      });
    } catch (error) {
      notify('error', `打开项目失败：${errorText(error)}`);
    }
  }, [applyOpenedProject, clearRecovery, confirmDiscardIfDirty, notify]);

  const openRecent = useCallback(
    async (filePath: string) => {
      if (!confirmDiscardIfDirty('打开其他项目')) return;
      try {
        await lifecycleRef.current!.runExclusive('open', async () => {
          setState((prev) => ({ ...prev, busy: 'open' }));
          try {
            const opened = await ports.project.openPath(filePath);
            await clearRecovery();
            applyOpenedProject(opened);
            notify('success', `已打开「${opened.project.manifest.name}」。`);
          } catch (error) {
            setState((prev) => ({ ...prev, busy: null }));
            notify('error', `打开项目失败：${errorText(error)}`);
          }
        });
      } catch (error) {
        notify('error', `打开项目失败：${errorText(error)}`);
      }
    },
    [applyOpenedProject, clearRecovery, confirmDiscardIfDirty, notify],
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

  const saveProject = useCallback(
    async (saveAs = false): Promise<boolean> => {
      const current = stateRef.current;
      setState((prev) => ({ ...prev, busy: 'save' }));
      try {
        // Persist source metadata (no live candidate payload/base64 copies) beside
        // the design and conversion records; adopted payload assets remain in assets/.
        const projectToSave = cloneProjectLight(current.project);
        // Drop records for sources the user removed, keep conversion history, then
        // upsert the live metadata view.
        const existingCatalog = projectToSave.design.artworkCatalog ?? createEmptyArtworkCatalog();
        let catalog = { ...existingCatalog, sources: [] as ArtworkSourceRecord[] };
        for (const source of current.artworkSources) {
          catalog = upsertArtworkSourceRecord(catalog, artworkSourceRecordOf(source));
        }
        projectToSave.design.artworkCatalog = catalog;
        const result = await ports.project.save(projectToSave, saveAs, current.filePath);
        if (!result.saved) {
          setState((prev) => ({ ...prev, busy: null }));
          notify('info', '已取消保存。');
          return false;
        }
        if (stateRef.current.project.manifest.id !== current.project.manifest.id) return false;
        const unchanged = (value: WorkspaceInternalState) =>
          value.project === current.project && value.artworkSources === current.artworkSources;
        if (unchanged(stateRef.current)) await clearRecovery();
        const clean = unchanged(stateRef.current);
        setState(prev => {
          if (prev.project.manifest.id !== current.project.manifest.id) return prev;
          return {
            ...prev, busy: null, filePath: result.filePath, dirty: !unchanged(prev),
            project: unchanged(prev) ? projectToSave : prev.project,
          };
        });
        notify('success', clean ? '项目已保存。' : '已保存之前的版本，新的修改仍待保存。');
        const recent = await ports.project.recent();
        setState((prev) => ({ ...prev, recent }));
        return clean;
      } catch (error) {
        setState((prev) => ({ ...prev, busy: null }));
        notify('error', `保存失败（原文件未被覆盖）：${errorText(error)}`);
        return false;
      }
    },
    [clearRecovery, notify],
  );

  const refreshRecent = useCallback(async () => {
    try {
      const recent = await ports.project.recent();
      setState((prev) => ({ ...prev, recent }));
    } catch {
      // Recent list is optional.
    }
  }, []);

  const closeProject = useCallback(async () => {
    if (!confirmDiscardIfDirty('关闭项目')) return;
    try {
      await lifecycleRef.current!.runExclusive('close', async () => {
        await clearRecovery();
        const fresh = emptyProject();
        setState((prev) => ({
          ...prev,
          project: fresh,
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
          aiActiveCandidateId: null,
          aiReferenceAssetIds: [],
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
  }, [clearRecovery, confirmDiscardIfDirty, notify]);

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
      aiJobs: [],
      aiActiveCandidateId: null,
      aiReferenceAssetIds: [],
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
      if (!window.confirm(`回退到版本「${version.label}」？当前画布会被替换，针迹需要重新制版。`)) return;
      let firstId: string | null = null;
      let missingAssetIds: string[] = [];
      commit(
        (draft) => {
          const restored = restoreProjectVersion(version, draft.design.assets);
          missingAssetIds = restored.missingAssetIds;
          draft.design = restored.design;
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
        aiJobs: [],
        aiActiveCandidateId: null,
        aiReferenceAssetIds: [],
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
      filePath: entry.filePath,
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
      aiActiveCandidateId: activeSession?.activeCandidateId ?? null,
      aiReferenceAssetIds: [],
      aiDraft: createInitialAiDraft(),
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
    const saved = await saveProject(false);
    if (!saved) return;
    setState((prev) => ({ ...prev, closePromptOpen: false }));
    await ports.app.closeWindow().catch(() => undefined);
  }, [saveProject]);

  const confirmCloseDiscard = useCallback(() => {
    void clearRecovery();
    setState((prev) => ({ ...prev, closePromptOpen: false }));
    void ports.app.closeWindow().catch(() => undefined);
  }, [clearRecovery]);

  const cancelClosePrompt = useCallback(() => {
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
          ports.project.recent(),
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
    if (!state.ready || !state.dirty || state.recoveryOffer || state.busy === 'save') return undefined;
    const timer = window.setTimeout(() => {
      const current = stateRef.current;
      if (!current.ready || !current.dirty || current.recoveryOffer) return;
      const draft = cloneProjectLight(current.project);
      draft.versions = [];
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
  }, [ports, state.ready, state.dirty, state.recoveryOffer, state.project, state.filePath, state.busy, stateRef]);

  useEffect(() => {
    const unsubscribe = ports.events.onCloseRequest(() => {
      const current = stateRef.current;
      if (!current.dirty || current.busy === 'save') {
        void ports.app.closeWindow().catch(() => undefined);
        return;
      }
      setState((prev) => ({ ...prev, closePromptOpen: true }));
    });
    return unsubscribe;
  }, [ports, setState, stateRef]);

  useEffect(() => {
    if (stateRef.current.appInfo?.platform !== 'browser') return undefined;
    // Headless smoke runs should not hang on a browser confirmation prompt; recovery still protects data.
    if (navigator.webdriver) return undefined;
    const handler = (event: BeforeUnloadEvent): void => {
      if (!stateRef.current.dirty) return;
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
