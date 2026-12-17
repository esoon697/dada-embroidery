import { useCallback, useRef } from 'react';
import {
  createEmptyArtworkCatalog,
  decodeBase64ToBytes,
  upsertArtworkSourceRecord,
} from '@aemb/core';
import {
  applyArtworkCommit,
  candidateDigestOf,
  cloneProjectLight,
  convertMachineDocumentRecord,
  importMachineFileIntoProject,
} from '../../application/index';
import { buildStarterObjects } from '../../lib/starter';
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
import { IMAGE_TRACE_TIMEOUT_MS, errorText, withTimeout } from '../workspaceHelpers';
import type { WorkspaceControllerContext } from '../workspaceControllerContext';

/**
 * Artwork domain controller.
 * Owns: artworkSources, activeSourceId, pendingImageImport, lastAdoption and
 * the source/candidate import, trace, machine-conversion and adoption flow.
 * Project mutations caused by adoption go through the shared history entry.
 */
export function useArtworkController(ctx: WorkspaceControllerContext) {
  const { stateRef, setState, ports, notify, history, commitSourceRef } = ctx;
  const sourceJobsRef = useRef(new Map<string, number>());
  const sourceJobCounter = useRef(0);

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
      sourceJobsRef.current.delete(sourceId);
      setState((prev) => ({
        ...prev,
        artworkSources: prev.artworkSources.filter((item) => item.id !== sourceId),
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
      const token = ++sourceJobCounter.current;
      sourceJobsRef.current.set(sourceId, token);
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
        const result = await withTimeout(
          ports.design.traceImage({
            source: image,
            canvasWidthMm: current.project.design.canvas.widthMm,
            canvasHeightMm: current.project.design.canvas.heightMm,
            options,
          }),
          IMAGE_TRACE_TIMEOUT_MS,
          '图片描摹超时，请缩小图片或降低颜色数后重试。',
        );
        if (sourceJobsRef.current.get(sourceId) !== token) return { ok: false };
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
        if (sourceJobsRef.current.get(sourceId) !== token) return { ok: false };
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

  const importImageSource = useCallback(async () => {
    const picked = await ports.design.pickImageSource();
    if (!picked) return;
    const now = new Date().toISOString();
    const sourceId = newArtworkSourceId();
    const source: ArtworkSource = {
      id: sourceId,
      name: picked.fileName,
      kind: 'image',
      role: 'production',
      status: 'processing',
      createdAt: now,
      updatedAt: now,
      sourceRevisionId: `${sourceId}_r0`,
      image: picked,
      traceOptions: DEFAULT_TRACE_OPTIONS,
      candidate: null,
      adopted: null,
      fileName: picked.fileName,
    };
    setState((prev) => ({
      ...prev,
      artworkSources: [...prev.artworkSources, source],
      activeSourceId: sourceId,
      lastAdoption: null,
      shell: { ...prev.shell, overlay: null },
    }));
    notify('info', `正在读取并描摹「${picked.fileName}」；完成后会直接加入画布供编辑。`);
    const traced = await traceArtworkSourceInternal(sourceId, DEFAULT_TRACE_OPTIONS, source);
    if (traced.ok && traced.source) {
      // Direct-to-canvas: no separate adopt confirmation for a first-time import.
      // Undo and version history still cover the commit.
      commitSourceRef.current?.(sourceId, 'append', { confirmManual: false }, traced.source);
    }
  }, [commitSourceRef, notify, ports, setState, traceArtworkSourceInternal]);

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
        const project = cloneProjectLight(imported.project);
        history.pushVersion(project, `导入刺绣原始文件「${picked.fileName}」`);
        const snapshot = history.snapshotOf(current);
        setState((prev) => ({
          ...prev,
          project,
          artworkSources: [...prev.artworkSources.filter((item) => item.id !== source.id), source],
          activeSourceId: source.id,
          selectedId: null,
          selectedIds: [],
          selectedStitchIds: [],
          past: [...prev.past, snapshot].slice(-60),
          future: [],
          dirty: true,
          lastAdoption: null,
          lastExport: null,
          focusedStitchIndex: null,
          shell: { ...prev.shell, workspace: 'artwork', overlay: null },
        }));
        notify(
          'success',
          `已读取 ${picked.format.toUpperCase()} 原始针迹 ${imported.document.statistics.totalStitches} 条并保存原始文件；点“转换为可编辑对象”后才会生成路径。`,
        );
      } catch (error) {
        notify('error', `导入刺绣文件失败：${errorText(error)}`);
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
        notify(
          'success',
          `已将「${source.name}」的 ${document.statistics.totalStitches} 条原始针迹转换为 ${result.converted.objects.length} 个可编辑对象；确认预览后点“加入画布”。`,
        );
        return true;
      } catch (error) {
        notify('error', `转换刺绣文件失败：${errorText(error)}`);
        return false;
      }
    },
    [notify, setState, stateRef],
  );

  const importDesignFile = useCallback(async () => {
    try {
      const picked = await ports.design.pickDesignFile();
      if (!picked) return;
      if (picked.kind === 'image') {
        setState((prev) => ({
          ...prev,
          pendingImageImport: {
            source: {
              fileName: picked.fileName,
              mime: picked.mime,
              dataBase64: picked.dataBase64,
              widthPx: picked.widthPx,
              heightPx: picked.heightPx,
            },
            options: DEFAULT_TRACE_OPTIONS,
          },
          activeSourceId: null,
          lastAdoption: null,
          shell: { ...prev.shell, overlay: 'image-trace' },
        }));
        return;
      }
      if (picked.kind === 'svg') {
        await importSvgPayload(picked);
        return;
      }
      importEmbroideryPicked(picked);
    } catch (error) {
      notify('error', `导入失败：${errorText(error)}`);
    }
  }, [importEmbroideryPicked, importSvgPayload, notify, ports, setState]);

  const previewImageTrace = useCallback(
    async (options: ImageTraceOptions): Promise<ImportImageResult> => {
      const pending = stateRef.current.pendingImageImport;
      if (!pending) throw new Error('没有等待预处理的图片，请重新选择文件。');
      const canvas = stateRef.current.project.design.canvas;
      return ports.design.traceImage({
        source: pending.source,
        canvasWidthMm: canvas.widthMm,
        canvasHeightMm: canvas.heightMm,
        options,
      });
    },
    [ports, stateRef],
  );

  const cancelImageTrace = useCallback(() => {
    setState((prev) => ({
      ...prev,
      pendingImageImport: null,
      shell: { ...prev.shell, overlay: prev.shell.overlay === 'image-trace' ? null : prev.shell.overlay },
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
        shell: { ...prev.shell, overlay: prev.shell.overlay === 'image-trace' ? null : prev.shell.overlay },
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
      options: { confirmManual?: boolean } = {},
      sourceOverride?: ArtworkSource,
    ): boolean => {
      const current = stateRef.current;
      const source = sourceOverride ?? current.artworkSources.find((item) => item.id === sourceId);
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
          confirmManual: options.confirmManual === true,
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
      const project = cloneProjectLight(applied.project);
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
        selectedId: null,
        selectedIds: [],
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
        shell: { ...prev.shell, workspace: 'artwork', overlay: null },
        // plan digest now differs from the last digitize input; derived state handles stale
      }));
      const parts = [
        applied.preview.added > 0 ? `新增 ${applied.preview.added}` : '',
        applied.preview.updated > 0 ? `更新 ${applied.preview.updated}` : '',
        applied.preview.unchanged > 0 ? `不变 ${applied.preview.unchanged}` : '',
        applied.preview.removed > 0 ? `移除 ${applied.preview.removed}` : '',
      ].filter(Boolean);
      notify('success', `已采用「${source.name}」到图案：${parts.join(' · ') || '无变化'}。`);
      return true;
    },
    [history, notify, setState, stateRef],
  );
  // Later-defined import helpers call this ref from async callbacks, avoiding TDZ
  // in their dependency arrays while still using the latest commit implementation.
  commitSourceRef.current = commitArtworkSource;

  const addReferenceSource = useCallback(async () => {
    try {
      const picked = await ports.design.pickImageSource();
      if (!picked) return;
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
  }, [notify, ports, setState]);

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
    convertMachineSource,
    importDesignFile,
    previewImageTrace,
    cancelImageTrace,
    placeImageTrace,
    addSampleSource,
    commitArtworkSource,
    addReferenceSource,
  };
}
