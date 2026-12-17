import { useCallback, useEffect, useRef } from 'react';
import {
  aiPromptHash,
  aiRequestDigest,
  createAsset,
  modeRequiresReference,
  modeSupportedByCapabilities,
  newId,
  type AiCandidate,
  type AiGenerationMode,
  type AiGenerationRequest,
  type AiProviderCapabilities,
} from '@aemb/core';
import {
  AiCandidateService,
  AiJobCoordinator,
  AiSessionService,
  candidateDigestOf,
  cloneProjectLight,
  createOrReuseAiOutputAsset,
  importSvgDesign,
  resolveAiReferenceAssets,
} from '../../application/index';
import type {
  AiConfigurePayload,
  AiProviderConfigStatus,
  AiProviderStatus,
} from '../../shared/contracts';
import { patchAiDraft, type AiDraftState } from '../aiDraftSlice';
import {
  DEFAULT_TRACE_OPTIONS,
  aiPreviewDataUrl,
  newArtworkCandidateId,
  type ArtworkCandidate,
  type ArtworkSource,
} from '../artworkTypes';
import { base64ToUtf8 } from '../../application/ai/base64';
import { errorText } from '../workspaceHelpers';
import type { WorkspaceControllerContext } from '../workspaceControllerContext';

export type AiControllerDeps = {
  /** ArtworkController owns artworkSources/activeSourceId; AI only registers adopted sources. */
  addSources(sources: ArtworkSource[], activateFirst?: boolean): void;
};

const RASTER_MIME = /^image\/(png|jpe?g|webp|bmp)$/i;

function chooseMode(
  explicit: AiGenerationMode | undefined,
  parent: AiCandidate | undefined,
  referenceCount: number,
  capabilities: AiProviderCapabilities,
): AiGenerationMode | undefined {
  if (explicit) return explicit;
  if (parent && parent.outputAssetIds.length > 0) {
    if (capabilities.imageEdit) return 'image-edit';
    if (capabilities.imageToImage) return 'image-to-image';
    if (capabilities.imageToSvg) return 'image-to-svg';
  }
  if (referenceCount > 0) {
    if (capabilities.imageEdit) return 'image-edit';
    if (capabilities.imageToImage) return 'image-to-image';
    if (capabilities.imageToSvg) return 'image-to-svg';
  }
  if (capabilities.textToImage) return 'text-to-image';
  if (capabilities.textToSvg) return 'text-to-svg';
  return undefined;
}

function validateReferenceMimes(mode: AiGenerationMode, project: Parameters<typeof resolveAiReferenceAssets>[0], assetIds: readonly string[]): void {
  if (mode === 'image-to-image' || mode === 'image-edit') {
    for (const assetId of assetIds) {
      const asset = project.design.assets[assetId];
      if (!asset || !RASTER_MIME.test(asset.mime)) {
        throw new Error('图像编辑模式需要位图参考图（PNG/JPEG/WebP/BMP）。');
      }
    }
  }
}

function buildGenerationRequest(candidate: AiCandidate, project: Parameters<typeof resolveAiReferenceAssets>[0]): AiGenerationRequest {
  const snapshot = candidate.requestSnapshot;
  return {
    projectId: candidate.projectId,
    sessionId: candidate.sessionId,
    candidateId: candidate.id,
    mode: snapshot.mode,
    prompt: snapshot.prompt,
    negativePrompt: snapshot.negativePrompt,
    referenceAssets: resolveAiReferenceAssets(project, snapshot.referenceAssetIds),
    width: snapshot.width,
    height: snapshot.height,
    style: snapshot.style,
    maxColors: snapshot.maxColors,
    seed: snapshot.seed,
    variation: snapshot.variation,
    providerId: candidate.providerId,
    modelId: candidate.modelId,
    providerParameters: snapshot.providerParameters,
  };
}

function liveSourceForAdoptedCandidate(
  project: Parameters<typeof resolveAiReferenceAssets>[0],
  sourceRecord: { id: string; name: string },
  candidate: AiCandidate,
  asset: { id: string; mime: string; dataBase64?: string; widthPx: number; heightPx: number; fileName?: string },
): ArtworkSource {
  const now = new Date().toISOString();
  const synthetic = candidate.provenance?.synthetic === true;
  const providerLabel = synthetic ? 'Mock 演示' : candidate.modelId;
  const outputType = candidate.outputType === 'svg' || asset.mime === 'image/svg+xml' ? 'svg' : 'raster';
  if (outputType === 'svg') {
    const svgText = base64ToUtf8(asset.dataBase64 ?? '');
    const imported = importSvgDesign({
      text: svgText,
      fileName: asset.fileName ?? `ai-${candidate.id}.svg`,
      canvasWidthMm: project.design.canvas.widthMm,
      canvasHeightMm: project.design.canvas.heightMm,
    });
    const palette = [...new Set(imported.objects.map((object) => object.fillColor.toUpperCase()))];
    const liveCandidate: ArtworkCandidate = {
      id: newArtworkCandidateId(),
      kind: 'ai-svg',
      objects: imported.objects,
      palette,
      warnings: imported.warnings,
      digest: candidateDigestOf(imported.objects, candidate.id),
      createdAt: now,
      asset: asset as ArtworkCandidate['asset'],
      previewSvg: svgText,
      previewDataUrl: aiPreviewDataUrl(svgText),
      providerLabel,
      synthetic,
    };
    return {
      id: sourceRecord.id,
      name: sourceRecord.name,
      kind: 'ai',
      role: 'production',
      status: 'ready',
      createdAt: now,
      updatedAt: now,
      sourceRevisionId: `${sourceRecord.id}_r0`,
      candidate: liveCandidate,
      adopted: null,
      prompt: candidate.prompt,
      style: candidate.requestSnapshot.style,
      promptHash: candidate.provenance?.promptHash ?? aiPromptHash(candidate.prompt, candidate.negativePrompt),
      provider: candidate.providerId,
      model: candidate.modelId,
      synthetic,
      fileName: asset.fileName ?? `ai-${candidate.id}.svg`,
      aiCandidateId: candidate.id,
      candidateAssetId: asset.id,
      candidateOutputType: 'svg',
    };
  }
  return {
    id: sourceRecord.id,
    name: sourceRecord.name,
    kind: 'ai',
    role: 'production',
    status: 'ready',
    createdAt: now,
    updatedAt: now,
    sourceRevisionId: `${sourceRecord.id}_r0`,
    image: {
      fileName: asset.fileName ?? `ai-${candidate.id}.png`,
      mime: asset.mime,
      dataBase64: asset.dataBase64 ?? '',
      widthPx: asset.widthPx,
      heightPx: asset.heightPx,
    },
    traceOptions: DEFAULT_TRACE_OPTIONS,
    candidate: null,
    adopted: null,
    prompt: candidate.prompt,
    style: candidate.requestSnapshot.style,
    promptHash: candidate.provenance?.promptHash ?? aiPromptHash(candidate.prompt, candidate.negativePrompt),
    provider: candidate.providerId,
    model: candidate.modelId,
    synthetic,
    fileName: asset.fileName ?? `ai-${candidate.id}.png`,
    aiCandidateId: candidate.id,
    candidateAssetId: asset.id,
    candidateOutputType: 'raster',
  };
}

/**
 * AI domain controller (Phase 4).
 * Owns: AI draft/reference selection, provider config, persisted sessions/candidates,
 * job coordination and candidate adoption. Image binaries live in design.assets;
 * candidates never become Artwork Sources until explicitly adopted.
 */
export function useAiController(ctx: WorkspaceControllerContext, deps: AiControllerDeps) {
  const { stateRef, setState, ports, notify, history } = ctx;
  const addSources = deps.addSources;
  const coordinatorRef = useRef<AiJobCoordinator | null>(null);
  if (!coordinatorRef.current) coordinatorRef.current = new AiJobCoordinator({ concurrency: 2 });
  const coordinator = coordinatorRef.current;

  useEffect(() => {
    const unsubscribe = coordinator.subscribe((jobs) => {
      setState((prev) => ({
        ...prev,
        aiJobs: jobs,
        aiBusy: jobs.some(
          (job) =>
            job.projectId === prev.project.manifest.id &&
            (job.status === 'queued' || job.status === 'running'),
        ),
      }));
    });
    return unsubscribe;
  }, [coordinator, setState]);

  useEffect(
    () => () => {
      coordinator.dispose();
    },
    [coordinator],
  );

  const applyProviderStatus = useCallback((status: AiProviderConfigStatus) => {
    setState((prev) => {
      const selected = prev.aiSelectedProviderId && status.providers.some((provider) => provider.id === prev.aiSelectedProviderId)
        ? prev.aiSelectedProviderId
        : status.defaultProviderId;
      return {
        ...prev,
        aiProviderStatus: status,
        aiSelectedProviderId: selected,
        aiDraft: patchAiDraft(prev.aiDraft, { providerId: selected }),
      };
    });
  }, [setState]);

  const refreshAiConfig = useCallback(async () => {
    try {
      applyProviderStatus(await ports.ai.config());
    } catch (error) {
      notify('warn', `读取 AI Provider 配置失败：${errorText(error)}`);
    }
  }, [applyProviderStatus, notify, ports]);

  useEffect(() => {
    void refreshAiConfig();
  }, [refreshAiConfig]);

  const setAiPrompt = useCallback((prompt: string) => {
    setState((prev) => ({ ...prev, aiDraft: patchAiDraft(prev.aiDraft, { prompt }) }));
  }, [setState]);

  const updateAiDraft = useCallback((patch: Partial<AiDraftState>) => {
    setState((prev) => ({ ...prev, aiDraft: patchAiDraft(prev.aiDraft, patch) }));
  }, [setState]);

  const setAiProvider = useCallback((providerId: string) => {
    setState((prev) => ({
      ...prev,
      aiSelectedProviderId: providerId,
      aiDraft: patchAiDraft(prev.aiDraft, { providerId }),
    }));
  }, [setState]);

  const saveAiProviderConfig = useCallback(async (payload: AiConfigurePayload) => {
    try {
      const status = await ports.ai.configure(payload);
      applyProviderStatus(status);
      notify('success', 'AI Provider 配置已安全保存；API Key 不会进入项目文件或界面。');
    } catch (error) {
      notify('error', `保存 AI Provider 配置失败：${errorText(error)}`);
    }
  }, [applyProviderStatus, notify, ports]);

  const toggleAiReferenceAsset = useCallback((assetId: string) => {
    setState((prev) => {
      if (!prev.project.design.assets[assetId]) return prev;
      const selected = prev.aiReferenceAssetIds.includes(assetId);
      return {
        ...prev,
        aiReferenceAssetIds: selected
          ? prev.aiReferenceAssetIds.filter((id) => id !== assetId)
          : [...prev.aiReferenceAssetIds, assetId],
      };
    });
  }, [setState]);

  const addAiReferenceImage = useCallback(async () => {
    try {
      const picked = await ports.design.pickImageSource();
      if (!picked) return;
      const asset = createAsset({
        kind: 'import-image',
        mime: picked.mime,
        dataBase64: picked.dataBase64,
        widthPx: picked.widthPx,
        heightPx: picked.heightPx,
        fileName: picked.fileName,
        provenance: { role: 'ai-reference' },
      });
      setState((prev) => {
        const project = cloneProjectLight(prev.project);
        project.design.assets[asset.id] = asset;
        return {
          ...prev,
          project,
          dirty: true,
          aiReferenceAssetIds: [...prev.aiReferenceAssetIds, asset.id],
        };
      });
      notify('info', `已添加参考图「${picked.fileName}」。`);
    } catch (error) {
      notify('error', `添加 AI 参考图失败：${errorText(error)}`);
    }
  }, [notify, ports, setState]);

  const selectAiCandidate = useCallback((candidateId: string | null) => {
    setState((prev) => ({ ...prev, aiActiveCandidateId: candidateId }));
  }, [setState]);

  const applyJobOutcome = useCallback(
    (
      outcome: Awaited<ReturnType<AiJobCoordinator['submit']>>,
      candidateId: string,
      projectId: string,
      requestDigest: string,
    ) => {
      setState((prev) => {
        if (prev.project.manifest.id !== projectId) return prev; // old project result must not leak
        const project = cloneProjectLight(prev.project);
        const candidate = AiCandidateService.getCandidate(project, candidateId);
        if (!candidate || aiRequestDigest(candidate.requestSnapshot) !== requestDigest) return prev;
        if (candidate.status === 'cancelled' || candidate.status === 'adopted') return prev;
        if (outcome.result) {
          const assets = [];
          for (const output of outcome.result.outputs) {
            const created = createOrReuseAiOutputAsset(project, output, {
              sessionId: candidate.sessionId,
              candidateId: candidate.id,
              providerId: outcome.result.providerId,
              modelId: outcome.result.modelId,
              synthetic: outcome.result.synthetic,
            });
            if (!created.reused) project.design.assets[created.asset.id] = created.asset;
            assets.push(created.asset);
          }
          const provenance = {
            providerId: outcome.result.providerId,
            ...(outcome.result.providerName ? { providerName: outcome.result.providerName } : {}),
            modelId: outcome.result.modelId,
            synthetic: outcome.result.synthetic,
            promptHash: aiPromptHash(candidate.prompt, candidate.negativePrompt),
            requestDigest,
            createdAt: outcome.result.createdAt,
            ...(outcome.result.notes && outcome.result.notes.length > 0 ? { notes: outcome.result.notes } : {}),
          };
          AiCandidateService.completeCandidate(project, candidate.id, outcome.result, assets, provenance);
          const modelLabel = outcome.result.synthetic
            ? 'Mock 演示'
            : outcome.result.providerName ?? outcome.result.modelId;
          AiSessionService.appendMessage(project, candidate.sessionId, {
            role: 'assistant',
            text: `已生成 ${assets.length} 个输出（${modelLabel}）。候选已保存到项目；采用后才会成为 Artwork Source。`,
            candidateIds: [candidate.id],
          });
          const active =
            !prev.aiActiveCandidateId ||
            prev.aiActiveCandidateId === candidate.id ||
            prev.aiActiveCandidateId === candidate.parentCandidateId;
          return {
            ...prev,
            project,
            dirty: true,
            ...(active ? { aiActiveCandidateId: candidate.id } : {}),
          };
        }
        const error = outcome.error ?? { code: 'provider-error', message: '生成失败。', retryable: true };
        if (outcome.job.status === 'cancelled' || error.code === 'cancelled') {
          AiCandidateService.cancelCandidate(project, candidate.id);
          AiSessionService.appendMessage(project, candidate.sessionId, {
            role: 'error',
            text: '生成已取消。',
            candidateIds: [candidate.id],
          });
        } else {
          AiCandidateService.failCandidate(project, candidate.id, error);
          AiSessionService.appendMessage(project, candidate.sessionId, {
            role: 'error',
            text: `生成失败（${error.code}）：${error.message}`,
            candidateIds: [candidate.id],
          });
        }
        return { ...prev, project, dirty: true };
      });
    },
    [setState],
  );

  const startCandidateJob = useCallback(
    async (
      candidate: AiCandidate,
      projectSnapshot: Parameters<typeof resolveAiReferenceAssets>[0],
      provider: AiProviderStatus,
    ): Promise<void> => {
      const requestDigest = aiRequestDigest(candidate.requestSnapshot);
      let request: AiGenerationRequest;
      try {
        request = buildGenerationRequest(candidate, projectSnapshot);
      } catch (error) {
        setState((prev) => {
          if (prev.project.manifest.id !== candidate.projectId) return prev;
          const project = cloneProjectLight(prev.project);
          AiCandidateService.failCandidate(project, candidate.id, {
            code: 'invalid-request',
            message: errorText(error),
            retryable: false,
          });
          return { ...prev, project, dirty: true };
        });
        return;
      }
      const jobId = newId('aij');
      const outcome = await coordinator.submit({
        id: jobId,
        projectId: candidate.projectId,
        sessionId: candidate.sessionId,
        candidateId: candidate.id,
        requestDigest,
        providerId: candidate.providerId,
        modelId: candidate.modelId,
        supportsCancellation: provider.capabilities.supportsCancellation,
        run: async (signal, onProgress) => {
          setState((prev) => {
            if (prev.project.manifest.id !== candidate.projectId) return prev;
            const project = cloneProjectLight(prev.project);
            const current = AiCandidateService.getCandidate(project, candidate.id);
            if (!current || current.status === 'cancelled' || current.status === 'adopted') return prev;
            current.status = 'generating';
            current.error = undefined;
            return { ...prev, project, dirty: true };
          });
          const onAbort = (): void => {
            void ports.ai.cancel(jobId).catch(() => undefined);
          };
          signal.addEventListener('abort', onAbort, { once: true });
          try {
            const result = await ports.ai.generate({ requestId: jobId, request });
            onProgress?.(1);
            return result;
          } finally {
            signal.removeEventListener('abort', onAbort);
          }
        },
      });
      applyJobOutcome(outcome, candidate.id, candidate.projectId, requestDigest);
    },
    [applyJobOutcome, coordinator, ports, setState],
  );

  const generateAi = useCallback(
    async (
      prompt: string,
      options: {
        style?: string;
        count?: number;
        maxColors?: number;
        negativePrompt?: string;
        mode?: AiGenerationMode;
        referenceAssetIds?: string[];
        providerId?: string;
      } = {},
    ) => {
      const current = stateRef.current;
      const draft = current.aiDraft;
      const resolvedPrompt = prompt.trim() || draft.prompt.trim();
      if (!resolvedPrompt) {
        notify('warn', '请先描述想要的设计。');
        return;
      }
      let status = current.aiProviderStatus;
      if (!status) {
        try {
          status = await ports.ai.config();
          applyProviderStatus(status);
        } catch (error) {
          notify('error', `读取 AI Provider 配置失败：${errorText(error)}`);
          return;
        }
      }
      const providerId = options.providerId ?? current.aiSelectedProviderId ?? draft.providerId ?? status.defaultProviderId;
      const provider = status.providers.find((item) => item.id === providerId);
      if (!provider || !provider.configured) {
        notify('error', `AI Provider「${providerId}」未配置，请选择已配置的 Provider 或 Mock 演示。`);
        return;
      }
      const parent = current.aiActiveCandidateId
        ? AiCandidateService.getCandidate(current.project, current.aiActiveCandidateId)
        : undefined;
      let referenceAssetIds = [...(options.referenceAssetIds ?? current.aiReferenceAssetIds)];
      const mode = chooseMode(options.mode ?? draft.mode, parent, referenceAssetIds.length, provider.capabilities);
      if (!mode) {
        notify('error', `Provider「${provider.name}」没有可用的生成模式。`);
        return;
      }
      if (parent && modeRequiresReference(mode) && parent.outputAssetIds[0] && !referenceAssetIds.includes(parent.outputAssetIds[0])) {
        referenceAssetIds = [parent.outputAssetIds[0], ...referenceAssetIds];
      }
      if (!modeSupportedByCapabilities(provider.capabilities, mode)) {
        notify('error', `Provider「${provider.name}」不支持模式 ${mode}。`);
        return;
      }
      if (modeRequiresReference(mode) && referenceAssetIds.length === 0) {
        notify('warn', '当前模式需要参考图，请先选择或上传参考图。');
        return;
      }
      try {
        validateReferenceMimes(mode, current.project, referenceAssetIds);
        resolveAiReferenceAssets(current.project, referenceAssetIds);
      } catch (error) {
        notify('warn', errorText(error));
        return;
      }
      const negativePrompt = (options.negativePrompt ?? draft.negativePrompt).trim();
      if (negativePrompt && !provider.capabilities.supportsNegativePrompt) {
        notify('error', `Provider「${provider.name}」不支持负向提示词。`);
        return;
      }
      if (draft.seed !== undefined && !provider.capabilities.supportsSeed) {
        notify('error', `Provider「${provider.name}」不支持指定 seed。`);
        return;
      }
      const style = (options.style ?? draft.style).trim();
      const count = Math.max(1, Math.min(4, Math.round(options.count ?? draft.count ?? 3)));
      const maxColors = Math.max(3, Math.min(8, Math.round(options.maxColors ?? draft.maxColors ?? 6)));
      const project = cloneProjectLight(current.project);
      let created: AiCandidate[] = [];
      try {
        const result = AiCandidateService.createCandidates(project, {
          sessionId: parent?.sessionId,
          prompt: resolvedPrompt,
          negativePrompt: negativePrompt || undefined,
          mode,
          referenceAssetIds,
          width: current.project.design.canvas.widthMm,
          height: current.project.design.canvas.heightMm,
          style,
          maxColors,
          seed: draft.seed,
          count,
          providerId: provider.id,
          modelId: provider.modelId ?? status.defaultModelId,
          parentCandidateId: parent?.id,
        });
        created = result.candidates;
      } catch (error) {
        notify('error', `创建 AI 候选失败：${errorText(error)}`);
        return;
      }
      setState((prev) => {
        if (prev.project.manifest.id !== current.project.manifest.id) return prev;
        return {
          ...prev,
          project,
          dirty: true,
          aiDraft: patchAiDraft(prev.aiDraft, {
            prompt: resolvedPrompt,
            style,
            count,
            maxColors,
            negativePrompt,
            providerId: provider.id,
            mode,
          }),
          aiActiveCandidateId: created[0]?.id ?? prev.aiActiveCandidateId,
          aiReferenceAssetIds: referenceAssetIds,
          aiBusy: true,
          shell: { ...prev.shell, workspace: 'artwork', overlay: null },
        };
      });
      await Promise.all(created.map((candidate) => startCandidateJob(candidate, project, provider)));
    },
    [applyProviderStatus, notify, ports, setState, startCandidateJob, stateRef],
  );

  const cancelAi = useCallback(async () => {
    const current = stateRef.current;
    const jobs = current.aiJobs.filter(
      (job) =>
        job.projectId === current.project.manifest.id &&
        (job.status === 'queued' || job.status === 'running'),
    );
    if (jobs.length === 0) {
      notify('info', '没有正在运行的 AI 任务。');
      return;
    }
    let cancelled = 0;
    for (const job of jobs) {
      const result = coordinator.cancel(job.id);
      if (result.cancelled) cancelled += 1;
      else if (result.reason) notify('warn', result.reason);
    }
    if (cancelled > 0) notify('info', `已取消 ${cancelled} 个 AI 任务。`);
  }, [coordinator, notify, stateRef]);

  const retryAiCandidate = useCallback(
    async (candidateId: string) => {
      const current = stateRef.current;
      const original = AiCandidateService.getCandidate(current.project, candidateId);
      if (!original) {
        notify('warn', '找不到要重试的候选。');
        return;
      }
      const status = current.aiProviderStatus;
      const provider = status?.providers.find((item) => item.id === original.providerId);
      if (!provider || !provider.configured) {
        notify('error', '原 Provider 未配置，无法重试；请重新选择 Provider 后生成新候选。');
        return;
      }
      const project = cloneProjectLight(current.project);
      let retry: AiCandidate;
      try {
        retry = AiCandidateService.createRetryCandidate(project, candidateId);
      } catch (error) {
        notify('error', `重试失败：${errorText(error)}`);
        return;
      }
      setState((prev) => {
        if (prev.project.manifest.id !== current.project.manifest.id) return prev;
        return { ...prev, project, dirty: true, aiActiveCandidateId: retry.id, aiBusy: true };
      });
      await startCandidateJob(retry, project, provider);
    },
    [notify, setState, startCandidateJob, stateRef],
  );

  const adoptAiCandidate = useCallback(
    (candidateId: string) => {
      const current = stateRef.current;
      const original = AiCandidateService.getCandidate(current.project, candidateId);
      if (!original) {
        notify('warn', '找不到要采用的候选。');
        return;
      }
      if (original.status !== 'completed' && original.status !== 'adopted') {
        notify('warn', '只有已完成的候选可以采为 Artwork Source。');
        return;
      }
      let project;
      let result;
      try {
        project = cloneProjectLight(current.project);
        result = AiCandidateService.adoptCandidate(project, candidateId);
      } catch (error) {
        notify('error', `采用候选失败：${errorText(error)}`);
        return;
      }
      let source: ArtworkSource;
      try {
        source = liveSourceForAdoptedCandidate(project, result.sourceRecord, result.candidate, result.asset);
      } catch (error) {
        notify('error', `构建 Artwork Source 失败：${errorText(error)}`);
        return;
      }
      AiSessionService.appendMessage(project, result.candidate.sessionId, {
        role: 'assistant',
        text: `已将候选 ${result.candidate.id.slice(-6)} 采用为 Artwork Source「${result.sourceRecord.name}」。${result.sourceRecord.candidateOutputType === 'raster' ? '原始位图已保留，请继续栅格描摹。' : '可在编辑器中继续调整或加入画布。'}`,
        candidateIds: [result.candidate.id],
      });
      deps.addSources([source], true);
      setState((prev) => {
        if (prev.project.manifest.id !== current.project.manifest.id) return prev;
        const snapshot = history.snapshotOf(prev);
        return {
          ...prev,
          project,
          dirty: true,
          aiActiveCandidateId: result.candidate.id,
          past: [...prev.past, snapshot].slice(-60),
          future: [],
          shell: { ...prev.shell, workspace: 'artwork', overlay: null },
        };
      });
      notify('success', `已采用为 Artwork Source；候选状态已更新。`);
    },
    [addSources, history, notify, setState, stateRef],
  );

  const deleteAiCandidate = useCallback(
    (candidateId: string) => {
      const current = stateRef.current;
      const project = cloneProjectLight(current.project);
      const result = AiCandidateService.deleteCandidate(project, candidateId);
      if (result.removedCandidateIds.length === 0) return;
      const active = current.aiActiveCandidateId && result.removedCandidateIds.includes(current.aiActiveCandidateId)
        ? (AiSessionService.activeSession(project)?.activeCandidateId ?? null)
        : current.aiActiveCandidateId;
      setState((prev) => {
        if (prev.project.manifest.id !== current.project.manifest.id) return prev;
        return { ...prev, project, dirty: true, aiActiveCandidateId: active };
      });
      notify('info', `已删除候选${result.removedAssetIds.length > 0 ? '并清理未引用输出素材' : '；仍被引用的素材已保留'}。`);
    },
    [notify, setState, stateRef],
  );

  return {
    refreshAiConfig,
    setAiPrompt,
    updateAiDraft,
    setAiProvider,
    saveAiProviderConfig,
    toggleAiReferenceAsset,
    addAiReferenceImage,
    selectAiCandidate,
    generateAi,
    cancelAi,
    retryAiCandidate,
    adoptAiCandidate,
    deleteAiCandidate,
  };
}
