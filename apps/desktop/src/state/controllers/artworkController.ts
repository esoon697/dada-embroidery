import { utf8ToBase64 } from '../../application/ai/base64';
import { EmbroideryPreviewService } from '../../application/EmbroideryPreviewService';
import { placedPaths, projectPlacement } from '../../application/Motif';
import type { ArtworkReviewOptions } from '../../application/ArtworkCommitService';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
  createAsset,
  createEmptyArtworkCatalog,
  decodeBase64ToBytes,
  upsertArtworkSourceRecord,
} from '@aemb/core';
import {
  activateRawMachineDocument,
  applyArtworkCommit,
  AiCandidateService,
  StitchPlanService,
  candidateDigestOf,
  cloneProjectLight,
  convertMachineDocumentRecord,
  importMachineFileIntoProject,
  planCreationHandoff,
} from '../../application/index';
import { normalizeTraceOptions } from '../../application/DesignImportService';
import { switchAiSession } from '../aiDraftSlice';
import { buildStarterObjects } from '../../lib/starter';
import {
  changeDraft, rememberDraft, savedRegionEdits, regionKey, type CraftOperation,
  coloredTrace,
  canJoinDraft,
  createImportDraftItem,
  finishTrace,
  traceFitsCanvas,
  patchImportItem,
  recolorImportItem,
  type ImportDraftItem,
} from '../importDraftSlice';
import type {
  ImageTraceOptions,
  ImportImageResult,
  PickedDesignFile,
} from '../../shared/contracts';
import {
  DEFAULT_TRACE_OPTIONS,
  artworkSourceRecordOf,
  newArtworkCandidateId,
  newArtworkSourceId,
  type ArtworkCandidate,
  type ArtworkSource,
} from '../artworkTypes';
import { normalizeSelection } from '../selectionSlice';
import { errorText } from '../workspaceHelpers';
import type { WorkspaceInternalState } from '../workspaceController';
import type { WorkspaceControllerContext } from '../workspaceControllerContext';

/**
 * Artwork domain controller.
 * Owns: artworkSources, activeSourceId, pendingImageImport, lastAdoption and
 * the source/candidate import, trace, machine-conversion and adoption flow.
 * Project mutations caused by adoption go through the shared history entry.
 */
export function useArtworkController(ctx: WorkspaceControllerContext, state: WorkspaceInternalState) {
  const { stateRef, setState, ports, notify, history, commitSourceRef } = ctx;
  const sourceJobsRef = useRef(new Map<string, AbortController>());
  const importJobsRef = useRef(new Map<string, AbortController>());
  const previewJob = useRef<AbortController | null>(null);
  const importJobCounter = useRef(0);
  const importTimers = useRef(new Map<string, number>());
  const reviewing=useRef<{source:ArtworkSource;project:WorkspaceInternalState['project'];item?:ImportDraftItem}>();
  const lastSubmission = useRef<ImportDraftItem | null>(null);
  const cancelImport = useCallback((id: string) => {
    window.clearTimeout(importTimers.current.get(id));
    importTimers.current.delete(id);
    importJobsRef.current.get(id)?.abort();
    importJobsRef.current.delete(id);
  }, []);
  const cancelImportTrace = useCallback((itemId: string) => {
    cancelImport(itemId);
    setState(prev => {
      const item = prev.importDraft.items.find(entry => entry.id === itemId);
      if (item?.status !== 'processing') return prev;
      return {
        ...prev,
        importDraft: patchImportItem(prev.importDraft, itemId, {
          status: 'cancelled', traceResult: undefined, error: undefined,
        }),
      };
    });
  }, [cancelImport, setState]);
  // An unrelated layout can commit after the worker starts but before its draft
  // is visible. Only reconcile on changes that can invalidate a trace.
  const { widthMm, heightMm } = state.project.design.canvas;
  const hasArtwork = !!(state.project.design.objects.length || state.project.stitches.length);
  useLayoutEffect(() => {
    const { importDraft, project } = stateRef.current;
    for (const id of importJobsRef.current.keys()) {
      const item = importDraft.items.find(entry => entry.id === id);
      if (!item) cancelImport(id);
      else if (item.traceRequest && !traceFitsCanvas(item, project)) cancelImportTrace(id);
    }
  }, [state.importDraft.items, state.projectEpoch, widthMm, heightMm, hasArtwork, cancelImport, cancelImportTrace, stateRef]);
  useLayoutEffect(() => {
    const { artworkSources, pendingImageImport } = stateRef.current;
    if (!stateRef.current.pendingAdoptSource) reviewing.current=undefined;
    if (!pendingImageImport) previewJob.current?.abort();
    for (const [id, job] of sourceJobsRef.current) {
      if (!artworkSources.some(source => source.id === id && source.status === 'processing')) job.abort();
    }
  });
  useEffect(() => () => {
    previewJob.current?.abort();
    for (const job of sourceJobsRef.current.values()) job.abort();
    for (const id of importJobsRef.current.keys()) cancelImport(id);
  }, [cancelImport]);

  const addSources = useCallback((sources: ArtworkSource[], activateFirst = false) => {
    if (sources.length === 0) return;
    setState((prev) => ({
      ...prev,
      artworkSources: [...prev.artworkSources, ...sources],
      activeSourceId: activateFirst ? sources[0]!.id : prev.activeSourceId,
      lastAdoption: null,
    }));
  }, [setState]);

  const selectArtworkSource = useCallback((sourceId: string | null) => {
    setState((prev) => ({
      ...prev,
      activeSourceId: sourceId,
      shell: { ...prev.shell, workspace: 'artwork', overlay: null },
    }));
  }, [setState]);

  const dismissAdoption = useCallback(() => {
    setState((prev) => ({ ...prev, lastAdoption: null }));
  }, [setState]);

  const removeArtworkSource = useCallback(
    (sourceId: string) => {
      const source = stateRef.current.artworkSources.find((item) => item.id === sourceId);
      if (!source) return;
      if (source.adopted && !window.confirm(`「${source.name}」已经采用到图案。移除素材记录会保留当前图案与版本，确定移除这条素材吗？`)) {
        return;
      }
      sourceJobsRef.current.get(sourceId)?.abort();
      setState((prev) => ({
        ...prev,
        artworkSources: prev.artworkSources.filter((item) => item.id !== sourceId),
        dirty: true,
        activeSourceId: prev.activeSourceId === sourceId ? null : prev.activeSourceId,
        lastAdoption:
          prev.lastAdoption?.sourceId === sourceId ? null : prev.lastAdoption,
      }));
      notify(
        'info',
        source.machineDocumentId
          ? '已移除素材记录；原始机器文件、解析针迹与已加入画布的对象仍保留在项目中。'
          : source.adopted
            ? '已移除素材记录；已采用图案保持不变。'
            : '已移除素材。',
      );
    },
    [notify, setState, stateRef],
  );

  const traceArtworkSourceInternal = useCallback(
    async (
      sourceId: string,
      options: ImageTraceOptions,
      providedSource?: ArtworkSource,
    ): Promise<{ ok: boolean; source?: ArtworkSource }> => {
      const current = stateRef.current;
      const source = providedSource ?? current.artworkSources.find((item) => item.id === sourceId);
      // A freshly added source may only exist in the queued state update; callers can
      // pass the fully built source explicitly instead of waiting for stateRef.
      if (!source?.image) {
        const message = '找不到可描摹的图片素材，请重新添加图片。';
        setState((prev) => ({
          ...prev,
          artworkSources: prev.artworkSources.map((item) =>
            item.id === sourceId
              ? { ...item, status: 'error', error: message, candidate: null, updatedAt: new Date().toISOString() }
              : item,
          ),
        }));
        notify('error', message);
        return { ok: false };
      }
      const image = source.image;
      sourceJobsRef.current.get(sourceId)?.abort();
      const job = new AbortController();
      sourceJobsRef.current.set(sourceId, job);
      const startedSource: ArtworkSource = {
        ...source,
        image,
        status: 'processing',
        error: undefined,
        updatedAt: new Date().toISOString(),
      };
      setState((prev) => ({
        ...prev,
        artworkSources: prev.artworkSources.some((item) => item.id === sourceId)
          ? prev.artworkSources.map((item) => (item.id === sourceId ? startedSource : item))
          : [...prev.artworkSources, startedSource],
      }));
      try {
        const result = await ports.design.traceImage({
          source: image,
          canvasWidthMm: current.project.design.canvas.widthMm,
          canvasHeightMm: current.project.design.canvas.heightMm,
          options,
        }, job.signal);
        if (job.signal.aborted) return { ok: false };
        const candidate: ArtworkCandidate = {
          id: newArtworkCandidateId(),
          kind: 'raster-trace',
          objects: result.objects,
          palette: result.palette.length > 0 ? result.palette : [...new Set(result.objects.map((object) => object.fillColor))],
          warnings: result.warnings,
          digest: candidateDigestOf(result.objects, JSON.stringify(options)),
          createdAt: new Date().toISOString(),
          asset: result.asset,
          traceResult: result,
          traceOptions: options,
        };
        const readySource: ArtworkSource = {
          ...startedSource,
          status: 'ready',
          error: undefined,
          traceOptions: options,
          candidate,
          updatedAt: new Date().toISOString(),
        };
        setState((prev) => ({
          ...prev,
          artworkSources: prev.artworkSources.some((item) => item.id === sourceId)
            ? prev.artworkSources.map((item) => (item.id === sourceId ? readySource : item))
            : [...prev.artworkSources, readySource],
        }));
        return { ok: true, source: readySource };
      } catch (error) {
        if (job.signal.aborted) return { ok: false };
        const text = errorText(error);
        setState((prev) => ({
          ...prev,
          artworkSources: prev.artworkSources.map((item) =>
            item.id === sourceId
              ? {
                  ...item,
                  status: 'error',
                  error: text,
                  candidate: null,
                  traceOptions: options,
                  updatedAt: new Date().toISOString(),
                }
              : item,
          ),
        }));
        notify('error', `图片描摹失败：${text}`);
        return { ok: false };
      } finally {
        if (sourceJobsRef.current.get(sourceId) === job) sourceJobsRef.current.delete(sourceId);
      }
    },
    [notify, ports, setState, stateRef],
  );

  const retraceArtworkSource = useCallback(
    async (sourceId: string, options: ImageTraceOptions) => {
      await traceArtworkSourceInternal(sourceId, options);
    },
    [traceArtworkSourceInternal],
  );

  const importSvgPayload = useCallback(async (picked: { fileName: string; text: string }) => {
    try {
      const imported = await ports.design.importSvg({
        ...picked,
        canvasWidthMm: stateRef.current.project.design.canvas.widthMm,
        canvasHeightMm: stateRef.current.project.design.canvas.heightMm,
      });
      if (imported.objects.length === 0) {
        notify('warn', `SVG 中没有可采用的填充图形。${imported.warnings[0] ?? ''}`);
        return;
      }
      const now = new Date().toISOString();
      const sourceId = newArtworkSourceId();
      const palette = [...new Set(imported.objects.map((object) => object.fillColor.toUpperCase()))];
      const candidate: ArtworkCandidate = {
        id: newArtworkCandidateId(),
        kind: 'svg',
        objects: imported.objects,
        palette,
        warnings: imported.warnings,
        digest: candidateDigestOf(imported.objects, picked.text.slice(0, 256)),
        createdAt: now,
        svgText: picked.text,
        previewSvg: picked.text,
      };
      const source: ArtworkSource = {
        id: sourceId,
        name: picked.fileName,
        kind: 'svg',
        role: 'production',
        status: 'ready',
        createdAt: now,
        updatedAt: now,
        sourceRevisionId: `${sourceId}_r0`,
        candidate,
        adopted: null,
        fileName: picked.fileName,
      };
      // Direct-to-canvas for import; the source stays in the 素材 tab for later
      // preview, replacement or update.
      commitSourceRef.current?.(sourceId, 'append', { confirmManual: false }, source);
    } catch (error) {
      notify('error', `导入 SVG 失败：${errorText(error)}`);
    }
  }, [commitSourceRef, notify, ports, stateRef]);

  const importSvgSource = useCallback(async () => {
    const picked = await ports.design.pickSvg();
    if (picked) await importSvgPayload(picked);
  }, [importSvgPayload, ports]);

  const importEmbroideryPicked = useCallback(
    (picked: Extract<PickedDesignFile, { kind: 'embroidery' }>) => {
      try {
        const current = stateRef.current;
        if (StitchPlanService.hasManualStitchEdits(current.project) &&
            !window.confirm('切换到导入文件的原始针迹会移除当前手工修针。确认继续？')) return;
        const bytes = decodeBase64ToBytes(picked.dataBase64);
        const imported = importMachineFileIntoProject(current.project, {
          fileName: picked.fileName,
          format: picked.format,
          bytes,
          canvasWidthMm: current.project.design.canvas.widthMm,
          canvasHeightMm: current.project.design.canvas.heightMm,
          marginMm: 4,
        });
        const source: ArtworkSource = {
          id: imported.sourceRecord.id,
          name: imported.sourceRecord.name,
          kind: 'embroidery',
          role: 'production',
          status: 'ready',
          createdAt: imported.sourceRecord.createdAt,
          updatedAt: imported.sourceRecord.updatedAt,
          sourceRevisionId: `${imported.sourceRecord.id}_r0`,
          candidate: null,
          adopted: null,
          fileName: picked.fileName,
          machineDocumentId: imported.document.id,
          sourceAssetId: imported.asset.id,
          machinePreviewSvg: imported.previewSvg,
        };
        const project = cloneProjectLight(activateRawMachineDocument(imported.project, imported.document.id).project);
        history.pushVersion(project, `导入刺绣原始文件「${picked.fileName}」`);
        const snapshot = history.snapshotOf(current);
        setState((prev) => ({
          ...prev,
          project,
          artworkSources: [...prev.artworkSources.filter((item) => item.id !== source.id), source],
          activeSourceId: null,
          selectedId: null,
          selectedIds: [],
          selectedStitchIds: [],
          quality: null,
          run: null,
          warnings: project.runtime?.warnings ?? [],
          validation: [],
          past: [...prev.past, snapshot].slice(-60),
          future: [],
          dirty: true,
          lastAdoption: null,
          lastExport: null,
          focusedStitchIndex: null,
          shell: { ...prev.shell, workspace: 'artwork', embroideryPanel: 'properties', creationOpen: false, overlay: null },
        }));
        notify(
          'success',
          `已保留 ${picked.format.toUpperCase()} 原件，可直接导出。`,
        );
      } catch (error) {
        notify('error', `导入刺绣文件失败：${errorText(error)}`);
      }
    },
    [history, notify, setState, stateRef],
  );

  const useRawMachineSource = useCallback(
    (sourceId: string): boolean => {
      const current = stateRef.current;
      const source = current.artworkSources.find((item) => item.id === sourceId);
      if (!source?.machineDocumentId) {
        notify('warn', '找不到可用的原始机器文档。');
        return false;
      }
      try {
        if (StitchPlanService.hasManualStitchEdits(current.project) &&
            !window.confirm('切换到原始针迹会移除当前手工修针。确认继续？')) return false;
        const result = activateRawMachineDocument(current.project, source.machineDocumentId);
        const project = cloneProjectLight(result.project);
        history.pushVersion(project, `使用原始针迹「${source.name}」`);
        const snapshot = history.snapshotOf(current);
        setState((prev) => ({
          ...prev,
          project,
          activeSourceId: sourceId,
          selectedId: null,
          selectedIds: [],
          selectedStitchIds: [],
          quality: null,
          run: null,
          warnings: project.runtime?.warnings ?? [],
          validation: [],
          past: [...prev.past, snapshot].slice(-60),
          future: [],
          dirty: true,
          lastAdoption: null,
          lastExport: null,
          focusedStitchIndex: null,
          shell: { ...prev.shell, workspace: 'artwork', overlay: null },
        }));
        notify('success', `已切换到「${source.name}」原始针迹模式；未转换对象、未重新制版。`);
        return true;
      } catch (error) {
        notify('error', `启用原始针迹失败：${errorText(error)}`);
        return false;
      }
    },
    [history, notify, setState, stateRef],
  );

  const convertMachineSource = useCallback(
    (sourceId: string): boolean => {
      const current = stateRef.current;
      const source = current.artworkSources.find((item) => item.id === sourceId);
      if (!source || !source.machineDocumentId) {
        notify('warn', '找不到可转换的原始机器文档。');
        return false;
      }
      try {
        const result = convertMachineDocumentRecord(current.project, source.machineDocumentId, {
          canvasWidthMm: current.project.design.canvas.widthMm,
          canvasHeightMm: current.project.design.canvas.heightMm,
          marginMm: 4,
          sourceName: source.name.replace(/\.[^.]+$/, ''),
        });
        if (result.converted.objects.length === 0) {
          notify('warn', `「${source.name}」没有可编辑的连续针迹段。${result.converted.warnings[0] ?? ''}`);
          return false;
        }
        const now = new Date().toISOString();
        const document = result.document;
        const candidate: ArtworkCandidate = {
          id: newArtworkCandidateId(),
          kind: 'embroidery',
          objects: result.converted.objects,
          palette: [...new Set(result.converted.objects.map((object) => object.fillColor.toUpperCase()))],
          warnings: [
            `已按 ${document.format.toUpperCase()} 原始文档转换：${document.statistics.totalStitches} 条记录 / ${document.statistics.normalStitches} 针 → ${result.converted.objects.length} 个开放平针对象；原始针法类型与机器事件不保留为可编辑对象。`,
            ...result.converted.warnings,
          ],
          digest: result.digest,
          createdAt: now,
          previewSvg: result.converted.previewSvg,
        };
        const updatedSource: ArtworkSource = {
          ...source,
          updatedAt: now,
          candidate,
          sourceRevisionId: `${source.id}_r${(source.adopted?.revision ?? 0) + 1}`,
        };
        setState((prev) => ({
          ...prev,
          artworkSources: prev.artworkSources.some((item) => item.id === sourceId)
            ? prev.artworkSources.map((item) => (item.id === sourceId ? updatedSource : item))
            : [...prev.artworkSources, updatedSource],
        }));
        return true;
      } catch (error) {
        notify('error', `转换刺绣文件失败：${errorText(error)}`);
        return false;
      }
    },
    [notify, setState, stateRef],
  );

  const traceImportItem = useCallback(
    (itemId: string, source: ImportDraftItem['source'], raw: ImageTraceOptions, delay = 0, size?: import('@aemb/core').CanvasSettings, reviewOnly = false, autoSetup = false): void => {
      if (!source) return;
      cancelImport(itemId);
      const token = ++importJobCounter.current;
      const options = normalizeTraceOptions(raw);
      const project = stateRef.current.project;
      const { widthMm, heightMm } = project.design.canvas;
      const traceRequest = { token, projectId: project.manifest.id, widthMm, heightMm, reviewOnly, autoSetup };
      const previous = stateRef.current.importDraft.items.find(item => item.id === itemId);
      const draftCanvas = project.design.objects.length || project.stitches.length ? undefined : size ?? previous?.draftCanvas;
      const area = draftCanvas ?? project.design.canvas;
      // Invalidate before debouncing. Even a result arriving during the delay is obsolete.
      const job = new AbortController();
      importJobsRef.current.set(itemId, job);
      setState(prev => ({
        ...prev,
        importDraft: patchImportItem(prev.importDraft, itemId, {
          status: 'processing', traceRequest, draftCanvas, traceOptions: options, traceResult: undefined, error: undefined,
        }),
      }));
      const run = async () => {
        importTimers.current.delete(itemId);
        if (job.signal.aborted) return;
        try {
          const result = await ports.design.traceImage(
            { source, canvasWidthMm: area.widthMm, canvasHeightMm: area.heightMm, options, ...(autoSetup?{autoSetup}:{}) }, job.signal,
          );
          if (job.signal.aborted) return;
          setState(prev => ({ ...prev, importDraft: finishTrace(prev.importDraft, itemId, token, { result }) }));
        } catch (error) {
          if (job.signal.aborted) return;
          const message = errorText(error);
          setState(prev => ({ ...prev, importDraft: finishTrace(prev.importDraft, itemId, token, { error: message }) }));
        } finally {
          if (importJobsRef.current.get(itemId) === job) importJobsRef.current.delete(itemId);
        }
      };
      if (delay) importTimers.current.set(itemId, window.setTimeout(run, delay));
      else void run();
    },
    [cancelImport, ports, setState, stateRef],
  );

  const openImageDraft = useCallback((source: ArtworkSource, inAi = false, background = false) => {
    if (!source.image) return;
    const current = stateRef.current;
    const prior = current.importDraft.items.find(item => item.sourceId === source.id);
    if (prior && prior.status!=='done' && traceFitsCanvas(prior,current.project)) {
      if (!background) setState(prev=>({...prev, importDraft:{...prev.importDraft,activeId:prior.id},
        shell:{...prev.shell,creationOpen:true,creationModule:inAi?'ai':'import',overlay:null}}));
      return;
    }
    const id = prior?.id ?? newArtworkSourceId();
    const options = prior?.traceOptions ?? source.traceOptions ?? DEFAULT_TRACE_OPTIONS;
    const item: ImportDraftItem = {
      ...createImportDraftItem({
        id, fileName: source.name, kind: 'image', source: source.image, traceOptions: options,
        sourceId: source.id, adopted: !!source.adopted,
      }),
      colorOverrides: prior?.colorOverrides,
      placement: prior?.placement,
      regions:prior?.regions ?? savedRegionEdits(current.project,source.id),
      aiSource: source.kind === 'ai' ? source : undefined,
    };
    setState(prev => ({
      ...prev,
      importDraft: { items: [...prev.importDraft.items.filter(entry => entry.id !== id), item], activeId: background ? prev.importDraft.activeId ?? id : id },
      shell: { ...prev.shell, screen: 'workbench', creationOpen: true, creationModule: inAi ? 'ai' : 'import', overlay: null },
    }));
    // Opening a saved AI version for preview must not offer a fresh adoption.
    traceImportItem(id, source.image, options, 0, undefined, inAi && !!source.adopted, !prior && !source.adopted);
  }, [setState, stateRef, traceImportItem]);

  const stageLocalBitmap = useCallback((image: NonNullable<ImportDraftItem['source']>, inAi = false, background = false) => {
    const current = stateRef.current;
    const same = (other?: ImportDraftItem['source']) =>
      other?.mime === image.mime && (!inAi || other.fileName === image.fileName) && other.dataBase64 === image.dataBase64;
    const prior = current.importDraft.items.find(entry => !entry.aiSource && same(entry.source));
    const saved = current.artworkSources.find(source => source.kind === 'image' && same(source.image));
    if (prior && prior.status !== 'done' && traceFitsCanvas(prior, current.project)) {
      if (!background) setState(prev => ({ ...prev, importDraft: {...prev.importDraft,activeId:prior.id},
        shell:{...prev.shell,creationOpen:true,creationModule:inAi?'ai':'import',overlay:null} }));
      return;
    }
    if (saved) {
      openImageDraft(saved, inAi, background);
      return;
    }
    const now = new Date().toISOString();
    const id = prior?.sourceId ?? newArtworkSourceId();
    openImageDraft({
      id, name: image.fileName, kind: 'image', image, role: 'production', status: 'ready',
      traceOptions: prior?.traceOptions ?? DEFAULT_TRACE_OPTIONS, createdAt: now, updatedAt: now,
      candidate: null, adopted: null, sourceRevisionId: id + '_r0',
    }, inAi, background);
  }, [openImageDraft, setState, stateRef]);

  const importImageSource = useCallback(async () => {
    const projectId = stateRef.current.project.manifest.id;
    const picked = await ports.design.pickImageSource();
    if (picked && stateRef.current.project.manifest.id === projectId) stageLocalBitmap(picked);
  }, [ports, stageLocalBitmap, stateRef]);

  const startImportPick = useCallback(async (provided?: PickedDesignFile, signal?: AbortSignal, background = false) => {
    try {
      const projectId = stateRef.current.project.manifest.id;
      const picked = provided ?? await ports.design.pickDesignFile();
      if (!picked || signal?.aborted || stateRef.current.project.manifest.id !== projectId) return;
      if (picked.kind === 'embroidery') {
        const { project } = stateRef.current;
        if ((project.design.objects.length || project.stitches.length) && !StitchPlanService.hasManualStitchEdits(project) &&
          !window.confirm('将切换到机器文件的原始针迹，当前画布图案不会合并。可撤销此操作。继续打开？')) return;
        importEmbroideryPicked(picked);
        return;
      }
      if (picked.kind === 'image') {
        stageLocalBitmap(picked, false, background);
        return true;
      }
      const prior = stateRef.current.importDraft.items.find(item => item.kind==='svg' && item.svgText===picked.text);
      if (prior) {
        if (!background) setState(prev=>({...prev, importDraft:{...prev.importDraft,activeId:prior.id},
          shell:{...prev.shell,creationOpen:true,creationModule:'import',overlay:null}}));
        return true;
      }
      const saved = stateRef.current.artworkSources.find(s=>s.kind==='svg' && s.candidate?.svgText===picked.text);
      const id = saved?.id ?? newArtworkSourceId();
      const linked = !!saved && stateRef.current.project.design.objects.some(o=>o.sourceRef.artworkSourceId===id);
      // Parse raw SVG only. Saved candidate geometry can already include placement.
      const canvas = stateRef.current.project.design.canvas;
      const imported = await ports.design.importSvg({
        fileName: picked.fileName,
        text: picked.text,
        canvasWidthMm: canvas.widthMm,
        canvasHeightMm: canvas.heightMm,
      });
      if (signal?.aborted || stateRef.current.project.manifest.id !== projectId) return;
      const palette = [...new Set(imported.objects.map((object) => object.fillColor.toUpperCase()))];
      const candidate: ArtworkCandidate = {
        id: newArtworkCandidateId(),
        kind: 'svg',
        objects: imported.objects,
        palette,
        warnings: imported.warnings,
        digest: candidateDigestOf(imported.objects, picked.text.slice(0, 256)),
        createdAt: new Date().toISOString(),
        asset:saved?.candidate?.asset ?? createAsset({kind:'import-svg',mime:'image/svg+xml',fileName:picked.fileName,
          dataBase64:utf8ToBase64(picked.text),widthPx:0,heightPx:0}),
        svgText: picked.text,
        previewSvg: picked.text,
      };
      const item: ImportDraftItem = {
        ...createImportDraftItem({ id, fileName: picked.fileName, kind: 'svg', svgText: picked.text }),
        status: linked ? 'done' : imported.objects.length > 0 ? 'ready' : 'error',
        error: imported.objects.length > 0 ? undefined : 'SVG 中没有可加入画布的填充图形。',
        svgCandidate: candidate,
        svgWarnings: imported.warnings,
      };
      setState((prev) => ({
        ...prev,
        importDraft: { items: [...prev.importDraft.items, item], activeId: background ? prev.importDraft.activeId ?? id : id },
        shell: { ...prev.shell, creationOpen: true, creationModule: 'import', overlay: null },
      }));
      return imported.objects.length > 0;
    } catch (error) {
      if (provided && signal && !signal.aborted) throw error;
      if (!signal?.aborted) notify('error', `导入失败：${errorText(error)}`);
    }
  }, [importEmbroideryPicked, notify, ports, setState, stageLocalBitmap, stateRef]);

  const updateImportOptions = useCallback(
    (patch: Partial<ImageTraceOptions>, size?: import('@aemb/core').CanvasSettings) => {
      const current = stateRef.current;
      const activeId = current.importDraft.activeId;
      const item = current.importDraft.items.find((entry) => entry.id === activeId);
      if (!item || item.kind !== 'image' || !item.source) return;
      const nextOptions: ImageTraceOptions = { ...(item.traceOptions ?? DEFAULT_TRACE_OPTIONS), ...patch };
      if (item.status!=='processing') {
        setState(prev=>({...prev,importDraft:patchImportItem(prev.importDraft,item.id,rememberDraft(item))}));
      }
      traceImportItem(item.id, item.source, nextOptions, 240, size);
    },
    [stateRef, setState, traceImportItem],
  );

  const adjustCraft = useCallback((op:CraftOperation) => {
    const current=stateRef.current;
    const item=current.importDraft.items.find(o=>o.id===current.importDraft.activeId);
    if (!item || item.status==='processing') return;
    const patch=changeDraft(item,op);
    if (!patch) return;
    const next={...item,...patch};
    setState(prev=>({...prev,importDraft:patchImportItem(prev.importDraft,item.id,patch)}));
    if (item.source && (!item.traceResult || next.traceOptions!==item.traceOptions || next.draftCanvas!==item.draftCanvas)) {
      traceImportItem(item.id,item.source,next.traceOptions??DEFAULT_TRACE_OPTIONS,0,next.draftCanvas??current.project.design.canvas);
    }
  },[stateRef,setState,traceImportItem]);

  const selectImportItem = useCallback((itemId: string) => {
    setState((prev) => ({ ...prev, importDraft: { ...prev.importDraft, activeId: itemId } }));
  }, [setState]);

  const retryImportTrace = useCallback(() => {
    const current = stateRef.current;
    const item = current.importDraft.items.find((entry) => entry.id === current.importDraft.activeId);
    if (item?.kind === 'image' && item.source) {
      traceImportItem(item.id, item.source, item.traceOptions ?? DEFAULT_TRACE_OPTIONS, 0, undefined, item.traceRequest?.reviewOnly);
    }
  }, [stateRef, traceImportItem]);

  const removeImportItem = useCallback((itemId: string) => {
    cancelImport(itemId);
    setState((prev) => {
      const items = prev.importDraft.items.filter((entry) => entry.id !== itemId);
      return {
        ...prev,
        importDraft: {
          items,
          activeId: prev.importDraft.activeId === itemId ? (items[items.length - 1]?.id ?? null) : prev.importDraft.activeId,
        },
      };
    });
  }, [cancelImport, setState]);

  const handoff = useCallback((source: ArtworkSource) => {
    const current = stateRef.current;
    const plan = planCreationHandoff(current.project, source);
    if (!plan) {
      notify('warn', '当前版本还没有可加入画布的内容。');
      return;
    }
    const adopted = current.project.design.artworkCatalog?.sources.find(record => record.id === source.id)?.adopted;
    if (plan.mode === 'update' && adopted && source.candidate?.digest === adopted.candidateDigest) {
      // Reusing an identical preview must not reset subsequent canvas edits.
      const item = current.importDraft.items.find(entry => entry.sourceId === source.id);
      setState(prev => ({
        ...prev,
        ...normalizeSelection(prev.project.design.objects.filter(o=>o.sourceRef.artworkSourceId===source.id).map(o=>o.id)),
        importDraft: item ? patchImportItem(prev.importDraft, item.id, { status: 'done', adopted: true, draftCanvas: undefined }) : prev.importDraft,
        shell: { ...prev.shell, creationOpen: false, overlay: null },
      }));
      notify('info', '该版本已加入画布，已保留画布上的编辑。');
      return;
    }
    if (plan.requiresConfirmation || StitchPlanService.hasManualStitchEdits(current.project)) {
      // Cancelling the review leaves the adopted source and the project untouched.
      reviewing.current={source,project:current.project,item:current.importDraft.items.find(i=>i.sourceId===source.id)};
      setState(prev => ({ ...prev, pendingAdoptSource: source }));
      return;
    }
    commitSourceRef.current?.(source.id, plan.mode, { confirmManual: false }, source);
  }, [commitSourceRef, notify, setState, stateRef]);

  const sourceForItem = useCallback((item: ImportDraftItem) => {
    const current = stateRef.current;
    const now = new Date().toISOString();
    const sourceId = item.sourceId ?? item.id;
    const existing = current.artworkSources.find(entry => entry.id === sourceId);
    let source: ArtworkSource;
    if (item.kind === 'image') {
      const trace = coloredTrace(item);
      if (!item.source || !trace) return;
      const assetId = item.aiSource?.candidateAssetId ?? existing?.candidateAssetId;
      const original = assetId ? current.project.design.assets[assetId] : undefined;
      const result = original ? {
        ...trace, asset: original, assetId: original.id,
        objects: trace.objects.map(object => ({
          ...object, sourceRef: { ...object.sourceRef, assetId: original.id },
        })),
      } : trace;
      const options = result.options;
      const candidate: ArtworkCandidate = {
        id: newArtworkCandidateId(),
        kind: 'raster-trace',
        objects: result.objects,
        palette: [...new Set(result.objects.map(object => object.fillColor.toUpperCase()))],
        warnings: result.warnings,
        digest: candidateDigestOf(result.objects, JSON.stringify(options)),
        createdAt: now,
        asset: result.asset,
        traceResult: result,
        traceOptions: result.options,
        traceToken: item.traceRequest?.token,
        draftCanvas: item.draftCanvas,
      };
      source = {
        ...item.aiSource,
        id: sourceId,
        name: item.fileName,
        kind: item.aiSource ? 'ai' : 'image',
        candidateAssetId: result.asset.id,
        candidateOutputType: 'raster',
        role: 'production',
        status: 'ready',
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        sourceRevisionId: existing?.sourceRevisionId ?? `${sourceId}_r0`,
        image: item.source,
        traceOptions: result.options,
        candidate,
        adopted: existing?.adopted ?? null,
        fileName: item.source.fileName,
      };
    } else {
      if (!item.svgCandidate || item.svgCandidate.objects.length === 0) {
        notify('warn', '当前文件没有可加入画布的图形。');
        return;
      }
      source = {
        id: sourceId,
        name: item.fileName,
        kind: 'svg',
        role: 'production',
        status: 'ready',
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        sourceRevisionId: existing?.sourceRevisionId ?? `${sourceId}_r0`,
        candidate: item.svgCandidate,
        candidateAssetId:item.svgCandidate.asset?.id,
        candidateOutputType:'svg',
        adopted: existing?.adopted ?? null,
        fileName: item.fileName,
      };
    }
    const candidate = source.candidate!;
    const placement = item.placement ?? projectPlacement(current.project, sourceId);
    const objects = placedPaths(candidate.objects, placement);
    objects.forEach((path,index) => {
      if(path.sourceRef.rasterRecipe?.edit) path.sourceRef.localRegionKey=regionKey(candidate.objects[index]);
    });
    // Both the speculative plan and the eventual commit use these exact coordinates.
    return {...source,candidate:{...candidate,objects,
      digest:candidateDigestOf(objects,candidate.digest)}};
  }, [stateRef, notify]);

  const previewImport = useCallback(async (item: ImportDraftItem, signal: AbortSignal, solo = false,
    review?:import('../../application/EmbroideryPreviewService').ReviewTrial) => {
    const base = stateRef.current;
    const source = sourceForItem(item);
    if (!source || !canJoinDraft(item, base.project)) return null;
    const service = new EmbroideryPreviewService(ctx.coordinatorRef.current!, ports.engine);
    const previewBase = solo ? {...base.project,design:{...base.project.design,objects:[]},
      embroidery:{...base.project.embroidery,objects:[]},runtime:undefined,stitchEditing:undefined,stitches:[],colorBlocks:[]} : base.project;
    return service.render(previewBase, source, signal, () => {
      const live = stateRef.current;
      return live.shell.creationOpen && live.project === base.project && live.importDraft.items.includes(item);
    },review);
  }, [ctx.coordinatorRef, ports.engine, sourceForItem, stateRef]);

  const recolorDraft = useCallback((from: string, to: string) => {
    setState(prev => {
      const importDraft = recolorImportItem(prev.importDraft, from, to);
      return importDraft === prev.importDraft ? prev : { ...prev, importDraft };
    });
  }, [setState]);

  const joinImportDraft = useCallback(async (expected:ImportDraftItem, project:WorkspaceInternalState['project']) => {
    const current = stateRef.current;
    const item = current.importDraft.items.find(entry => entry.id === current.importDraft.activeId);
    if (!item || item !== expected || current.project !== project || current.pendingAdoptSource || item === lastSubmission.current) return;
    if (importJobsRef.current.has(item.id) || !canJoinDraft(item, current.project)) {
      notify('warn', '请先完成当前画布的分区预览，确认有可加入的对象。');
      return;
    }
    const source = sourceForItem(item);
    if (!source) return;
    lastSubmission.current = item;
    try {
      handoff(source);
    } finally {
      queueMicrotask(() => { lastSubmission.current = null; });
    }
  }, [handoff, notify, stateRef, sourceForItem]);

  const continueSourceInCreation = useCallback(
    (sourceId: string) => {
      const current = stateRef.current;
      const source = current.artworkSources.find((entry) => entry.id === sourceId);
      if (!source) return;
      if (source.kind === 'ai' && source.aiCandidateId) {
        const candidate = current.project.aiWorkspace?.candidates.find((entry) => entry.id === source.aiCandidateId);
        if (candidate && current.project.design.assets[candidate.outputAssetIds[0] ?? '']?.dataBase64) {
          setState((prev) => ({
            ...prev,
            ...switchAiSession(prev, candidate.sessionId, candidate),
            shell: { ...prev.shell, screen: 'workbench', creationOpen: true, creationModule: 'ai', overlay: null },
          }));
          return;
        }
      }
      if (source.kind === 'image' && source.image) {
        openImageDraft(source);
        return;
      }
      if (source.kind === 'svg' && source.candidate?.previewSvg) {
        const prior = current.importDraft.items.find(item => item.sourceId === source.id);
        const id = prior?.id ?? newArtworkSourceId();
        const linked = current.project.design.objects.some(object => object.sourceRef.artworkSourceId === source.id);
        const item: ImportDraftItem = {
          ...createImportDraftItem({
            id,
            fileName: source.name,
            kind: 'svg',
            svgText: source.candidate.svgText ?? source.candidate.previewSvg ?? '',
            sourceId: source.id,
            adopted: Boolean(source.adopted),
          }),
          status: linked ? 'done' : 'ready',
          svgCandidate: prior?.svgCandidate ?? source.candidate,
          svgWarnings: source.candidate.warnings,
        };
        setState((prev) => ({
          ...prev,
          importDraft: { items: [...prev.importDraft.items.filter(entry => entry.id !== id), item], activeId: id },
          shell: { ...prev.shell, screen: 'workbench', creationOpen: true, creationModule: 'import', overlay: null },
        }));
        return;
      }
      if (source.kind === 'svg' || source.kind === 'image' || source.kind === 'ai') {
        notify('warn', `「${source.name}」缺少原稿，无法继续预览。画布上的对象仍可编辑，如需重新处理，请重新导入原文件。`);
        return;
      }
      setState((prev) => ({
        ...prev,
        shell: { ...prev.shell, screen: 'workbench', creationOpen: true, creationModule: 'import', overlay: null },
      }));
    },
    [notify, openImageDraft, setState, stateRef],
  );

  const importDesignFile = useCallback(async () => {
    await startImportPick();
  }, [startImportPick]);

  const previewImageTrace = useCallback(
    async (options: ImageTraceOptions): Promise<ImportImageResult> => {
      const pending = stateRef.current.pendingImageImport;
      if (!pending) throw new Error('没有等待预处理的图片，请重新选择文件。');
      const canvas = stateRef.current.project.design.canvas;
      previewJob.current?.abort();
      previewJob.current = new AbortController();
      return ports.design.traceImage({
        source: pending.source,
        canvasWidthMm: canvas.widthMm,
        canvasHeightMm: canvas.heightMm,
        options,
      }, previewJob.current.signal);
    },
    [ports, stateRef],
  );

  const cancelImageTrace = useCallback(() => {
    previewJob.current?.abort();
    setState((prev) => ({
      ...prev,
      pendingImageImport: null,
      shell: { ...prev.shell, overlay: prev.shell.overlay },
    }));
  }, [setState]);

  const placeImageTrace = useCallback((result: ImportImageResult, options: ImageTraceOptions) => {
    const pending = stateRef.current.pendingImageImport;
    if (!pending) return;
    if (result.objects.length === 0) {
      notify('warn', '当前参数没有描摹出可置入的图形，请调整颜色数、细节或杂点参数。');
      return;
    }
    const now = new Date().toISOString();
    const sourceId = newArtworkSourceId();
    const candidate: ArtworkCandidate = {
      id: newArtworkCandidateId(),
      kind: 'raster-trace',
      objects: result.objects,
      palette: result.palette,
      warnings: result.warnings,
      digest: candidateDigestOf(result.objects, JSON.stringify(options)),
      createdAt: now,
      asset: result.asset,
      traceResult: result,
      traceOptions: result.options,
    };
    const source: ArtworkSource = {
      id: sourceId,
      name: pending.source.fileName,
      kind: 'image',
      role: 'production',
      status: 'ready',
      createdAt: now,
      updatedAt: now,
      sourceRevisionId: `${sourceId}_r0`,
      image: pending.source,
      traceOptions: result.options,
      candidate,
      adopted: null,
      fileName: pending.source.fileName,
    };
    const ok = commitSourceRef.current?.(sourceId, 'append', { confirmManual: false }, source) ?? false;
    if (ok) {
      setState((prev) => ({
        ...prev,
        pendingImageImport: null,
        shell: { ...prev.shell, overlay: prev.shell.overlay },
      }));
    }
  }, [commitSourceRef, notify, setState, stateRef]);

  const addSampleSource = useCallback(() => {
    const current = stateRef.current;
    const starter = buildStarterObjects(current.project.design.canvas.widthMm, current.project.design.canvas.heightMm);
    const objects = starter.map((item) => item.design);
    const now = new Date().toISOString();
    const sourceId = newArtworkSourceId();
    const candidate: ArtworkCandidate = {
      id: newArtworkCandidateId(),
      kind: 'sample',
      objects,
      palette: [...new Set(objects.map((object) => object.fillColor.toUpperCase()))],
      warnings: [],
      digest: candidateDigestOf(objects, 'starter-sample'),
      createdAt: now,
    };
    const source: ArtworkSource = {
      id: sourceId,
      name: '示例图案',
      kind: 'sample',
      role: 'production',
      status: 'ready',
      createdAt: now,
      updatedAt: now,
      sourceRevisionId: `${sourceId}_r0`,
      candidate,
      adopted: null,
    };
    commitSourceRef.current?.(sourceId, 'append', { confirmManual: false }, source);
  }, [commitSourceRef, stateRef]);

  const commitArtworkSource = useCallback(
    (
      sourceId: string,
      mode: 'append' | 'replace' | 'update',
      options: ArtworkReviewOptions = {},
      sourceOverride?: ArtworkSource,
    ): boolean => {
      const current = stateRef.current;
      const pending = current.pendingAdoptSource;
      const source = sourceOverride ?? (pending?.id === sourceId ? pending : current.artworkSources.find(item => item.id === sourceId));
      const fromCreation = current.shell.creationOpen && (!!sourceOverride || pending?.id === sourceId);
      const item = current.importDraft.items.find(entry => entry.sourceId === sourceId);
      const expected=reviewing.current;
      if (pending && expected?.source===pending && (expected.project!==current.project || expected.item!==item)) {
        notify('warn','画布或预览已变化，请关闭核对面板后重新试算。');
        return false;
      }
      const token = source?.candidate?.traceToken;
      if (fromCreation && ((token !== undefined && token !== item?.traceRequest?.token) ||
          (item && (!canJoinDraft(item, current.project) || importJobsRef.current.has(item.id))))) {
        notify('warn', '分区预览已过期，请重新预览。');
        return false;
      }
      if (source?.aiCandidateId && fromCreation) {
        const ai = AiCandidateService.getCandidate(current.project, source.aiCandidateId);
        if (!ai || !['completed', 'adopted'].includes(ai.status) || ai.outputAssetIds[0] !== source.candidateAssetId) {
          notify('warn', 'AI 版本已变化，请重新选择。');
          return false;
        }
      }
      if (!source) {
        notify('warn', '找不到要采用的素材。');
        return false;
      }
      if (!source.candidate || source.candidate.objects.length === 0) {
        notify('warn', source.status === 'processing' ? '候选仍在计算，请等待预览完成。' : '当前素材还没有可采用的矢量候选。');
        return false;
      }
      if (source.kind === 'reference' || source.role === 'reference') {
        notify('warn', '参考图只用于对照，不进入图案与制版。');
        return false;
      }
      if (source.status === 'processing') {
        notify('warn', '候选正在重新计算，请等待最新预览后再采用。');
        return false;
      }
      if (StitchPlanService.isRawMachinePlan(current.project.runtime?.plan) &&
          StitchPlanService.hasManualStitchEdits(current.project) &&
          !window.confirm('加入矢量对象会结束原始针迹模式，并移除当前手工修针。确认继续？')) return false;
      const machineDocument = source.machineDocumentId
        ? current.project.machineDocuments?.[source.machineDocumentId]
        : undefined;
      let applied;
      try {
        applied = applyArtworkCommit(current.project, {
          sourceId,
          sourceName: source.name,
          candidateRevisionId: source.sourceRevisionId,
          objects: source.candidate.objects,
          mode,
          sampledColors: source.candidate.kind === 'raster-trace' ? source.candidate.palette : undefined,
          draftCanvas: fromCreation ? source.candidate.draftCanvas : undefined,
          confirmManual: options.confirmManual === true,
          regionLinks: options.regionLinks,
          ...(source.candidate.asset ? { asset: source.candidate.asset } : {}),
          adoptedIdsFallback: source.adopted?.objectIds,
          ...(machineDocument
            ? {
                machine: {
                  documentId: machineDocument.id,
                  sourceAssetId: machineDocument.sourceAssetId,
                  sourceFileName: machineDocument.sourceFileName,
                  format: machineDocument.format,
                },
              }
            : {}),
        });
      } catch (error) {
        notify('warn', errorText(error));
        return false;
      }
      const adoptedAt = new Date().toISOString();
      const updatedSource: ArtworkSource = {
        ...source,
        updatedAt: adoptedAt,
        adopted: {
          revisionId: applied.conversion.id,
          revision: applied.project.design.revision,
          objectIds: applied.adoptedObjectIds,
          candidateDigest: source.candidate.digest,
          adoptedAt,
        },
        sourceRevisionId: `${sourceId}_r${(source.adopted?.revision ?? 0) + 1}`,
      };
      const project = applied.project;
      if (source.aiCandidateId) AiCandidateService.setCandidateArtworkSource(project, source.aiCandidateId, source.id);
      const catalogBase = project.design.artworkCatalog ?? createEmptyArtworkCatalog();
      project.design.artworkCatalog = upsertArtworkSourceRecord(catalogBase, artworkSourceRecordOf(updatedSource));
      history.pushVersion(
        project,
        mode === 'update'
          ? `更新采用「${source.name}」`
          : mode === 'replace'
            ? `替换图案为「${source.name}」`
            : `追加采用「${source.name}」`,
      );
      project.design.metadata.modifiedAt = adoptedAt;
      const snapshot = history.snapshotOf(current);
      setState((prev) => ({
        ...prev,
        project,
        artworkSources: prev.artworkSources.some((item) => item.id === sourceId)
          ? prev.artworkSources.map((item) => (item.id === sourceId ? updatedSource : item))
          : [...prev.artworkSources, updatedSource],
        activeSourceId: null,
        ...normalizeSelection(applied.adoptedObjectIds),
        selectedStitchIds: [],
        past: [...prev.past, snapshot].slice(-60),
        future: [],
        dirty: true,
        lastAdoption: {
          sourceId,
          sourceName: source.name,
          mode: applied.conversion.mode,
          objectIds: applied.adoptedObjectIds,
          added: applied.preview.added,
          updated: applied.preview.updated,
          manualAffected: applied.preview.manualAffected,
          at: adoptedAt,
        },
        pendingAdoptSource: null,
        focusedStitchIndex: null,
        importDraft: item && fromCreation
          ? patchImportItem(prev.importDraft, item.id, {
              status: 'done', adopted: true, draftCanvas: undefined, placement:undefined, past:undefined, future:undefined,
              traceRequest: item.traceRequest && item.draftCanvas
                ? { ...item.traceRequest, widthMm: project.design.canvas.widthMm, heightMm: project.design.canvas.heightMm }
                : item.traceRequest,
            })
          : prev.importDraft,
        shell: {
          ...prev.shell,
          workspace: 'artwork',
          overlay: null,
          embroideryPanel: 'properties',
          creationOpen: fromCreation ? false : prev.shell.creationOpen,
        },
        // plan digest now differs from the last digitize input; derived state handles stale
      }));
      notify('success', (mode === 'update' ? '已更新 · ' : '已加入 · ') + source.name);
      return true;
    },
    [history, notify, setState, stateRef],
  );
  // Later-defined import helpers call this ref from async callbacks, avoiding TDZ
  // in their dependency arrays while still using the latest commit implementation.
  commitSourceRef.current = commitArtworkSource;

  const addReferenceSource = useCallback(async () => {
    try {
      const projectId = stateRef.current.project.manifest.id;
      const picked = await ports.design.pickImageSource();
      if (!picked || stateRef.current.project.manifest.id !== projectId) return;
      const now = new Date().toISOString();
      const sourceId = newArtworkSourceId();
      const source: ArtworkSource = {
        id: sourceId,
        name: picked.fileName,
        kind: 'reference',
        role: 'reference',
        status: 'ready',
        createdAt: now,
        updatedAt: now,
        sourceRevisionId: `${sourceId}_r0`,
        image: picked,
        candidate: null,
        adopted: null,
        fileName: picked.fileName,
      };
      setState((prev) => ({
        ...prev,
        artworkSources: [...prev.artworkSources, source],
        activeSourceId: sourceId,
        shell: { ...prev.shell, workspace: 'artwork', overlay: null },
      }));
    } catch (error) {
      notify('error', `添加参考图失败：${errorText(error)}`);
    }
  }, [notify, ports, setState, stateRef]);

  return {
    addSources,
    selectArtworkSource,
    dismissAdoption,
    removeArtworkSource,
    traceArtworkSourceInternal,
    retraceArtworkSource,
    importImageSource,
    importSvgPayload,
    importSvgSource,
    importEmbroideryPicked,
    useRawMachineSource,
    convertMachineSource,
    importDesignFile,
    startImportPick,
    stageLocalBitmap,
    updateImportOptions,
    selectImportItem,
    handoff,
    openImageDraft,
    retryImportTrace,
    cancelImportTrace,
    removeImportItem,
    joinImportDraft,
    previewImport,
    adjustCraft,
    recolorDraft,
    continueSourceInCreation,
    previewImageTrace,
    cancelImageTrace,
    placeImageTrace,
    addSampleSource,
    commitArtworkSource,
    addReferenceSource,
  };
}
