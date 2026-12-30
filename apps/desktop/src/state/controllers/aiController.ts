import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import {
  aiPromptHash,
  aiRequestDigest,
  createAsset,
  intentSupportedByCapabilities,
  newId,
  type AiCandidate,
  type AiGenerationRequest,
  type Asset,
  type ProjectSnapshot,
} from '@aemb/core';
import {
  AiCandidateService,
  AiJobCoordinator,
  AiSessionService,
  buildGenerationRequest,
  candidateDigestOf,
  cleanupCutoutOutput,
  cloneProjectLight,
  composeTurnPrompt,
  createOrReuseAiOutputAsset,
  importSvgDesign,
  resolveOutputSize,
} from '../../application/index';
import type {
  AiConfigurePayload,
  AiModelListPayload,
  ImageSourcePayload,
  AiProviderConfigStatus,
  AiProviderStatus,
} from '../../shared/contracts';
import {
  RASTER_MIME, aiRetryBlockReason, aiServiceId, draftIntent, imageProvider,
  patchAiDraft, pictureFrom, shouldFollowAiResult, switchAiSession, type AiDraftState,
} from '../aiDraftSlice';
import {
  DEFAULT_TRACE_OPTIONS,
  aiPreviewDataUrl,
  newArtworkCandidateId,
  newArtworkSourceId,
  type ArtworkCandidate,
  type ArtworkSource,
} from '../artworkTypes';
import { base64ToUtf8 } from '../../application/ai/base64';
import { errorText } from '../workspaceHelpers';
import type { WorkspaceControllerContext } from '../workspaceControllerContext';

export type AiControllerDeps = {
  openImageDraft(source: ArtworkSource, inAi?: boolean): void;
  handoff(source: ArtworkSource): void;
  addSources(sources: ArtworkSource[], activateFirst?: boolean): void;
};

const LOCAL_PROVIDER_ID = 'local';
const LOCAL_BG_MODEL_ID = 'local-bg-v1';

// Preserve the edited backdrop or existing cutout when starting a new trial.
function initialImageOptions(candidate: AiCandidate, options = DEFAULT_TRACE_OPTIONS) {
  return candidate.baseAssetId || candidate.requestSnapshot.baseAssetId
    ? { ...options, removeBackground: false } : options;
}

function liveSourceForAdoptedCandidate(
  project: ProjectSnapshot,
  sourceRecord: { id: string; name: string },
  candidate: AiCandidate,
  asset: Asset,
): ArtworkSource {
  const now = new Date().toISOString();
  const synthetic = candidate.provenance?.synthetic === true;
  const providerLabel = synthetic ? '演示模型' : candidate.modelId;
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
      prompt: candidate.requestSnapshot.instruction ?? candidate.prompt,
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
    traceOptions: initialImageOptions(candidate),
    candidate: null,
    adopted: null,
    prompt: candidate.requestSnapshot.instruction ?? candidate.prompt,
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
 * AI domain controller (schema v2).
 * Owns: AI draft and preview selection, provider config, persisted sessions/turns/versions,
 * job coordination, local remove-background preview/apply, multi-turn generation and
 * shared preprocessing and artwork handoff. Image binaries live in design.assets.
 */
export function useAiController(ctx: WorkspaceControllerContext, deps: AiControllerDeps, projectEpoch: number) {
  const { stateRef, setState, ports, notify } = ctx;
  const { openImageDraft, handoff } = deps;
  const addSources = deps.addSources;
  const coordinator = useMemo(() => new AiJobCoordinator({ concurrency: 2, retainCompleted: false }), [projectEpoch]);
  const localJob = useRef<AbortController | null>(null);
  useEffect(() => () => localJob.current?.abort(), []);
  useEffect(() => {
    if (!stateRef.current.aiLocalBusy) localJob.current?.abort();
  });

  useLayoutEffect(() => {
    let initial = true;
    const unsubscribe = coordinator.subscribe((jobs) => {
      // The project switch already starts with an empty queue. Avoid a synchronous
      // layout update while the initial image import is being staged.
      if (initial && !jobs.length) return;
      setState((prev) => prev.projectEpoch !== projectEpoch ? prev : ({
        ...prev,
        aiJobs: jobs,
        aiBusy: jobs.some(
          (job) =>
            job.projectId === prev.project.manifest.id &&
            (job.status === 'queued' || job.status === 'running'),
        ),
      }));
    });
    initial = false;
    return () => {
      unsubscribe();
      coordinator.dispose();
    };
  }, [coordinator, projectEpoch, setState]);

  const applyProviderStatus = useCallback((status: AiProviderConfigStatus, reset = false, listed = false) => {
    setState(prev => {
      const current = imageProvider(prev.aiProviderStatus);
      const next = imageProvider(status);
      const changed = reset || current?.id !== next?.id || current?.modelId !== next?.modelId || current?.endpoint !== next?.endpoint;
      const verified = changed ? {} : prev.aiVerified;
      return {
        ...prev, aiProviderStatus: status, aiVerified: listed ? { ...verified, models: true } : verified,
        aiDraft: changed && prev.aiDraft.followTurnId ? patchAiDraft(prev.aiDraft, {}) : prev.aiDraft,
      };
    });
  }, [setState]);

  const refreshAiConfig = useCallback(async () => {
    try {
      applyProviderStatus(await ports.ai.config());
    } catch (error) {
      notify('warn', `读取模型配置失败：${errorText(error)}`);
    }
  }, [applyProviderStatus, notify, ports]);

  useEffect(() => {
    void refreshAiConfig();
  }, [refreshAiConfig]);

  const updateAiDraft = useCallback((patch: Partial<AiDraftState>) => {
    setState((prev) => ({
      ...prev,
      aiDraft: patchAiDraft(prev.aiDraft, patch),
      ...('picture' in patch ? { aiLocalPreview: null, aiLocalBusy: false } : {}),
    }));
  }, [setState]);

  const suggestCraft = useCallback(async (request:import('../../application/CraftAssistant').CraftRequest) => {
    if (!ports.ai.suggestCraft) throw new Error('当前版本未接入文本服务。');
    return ports.ai.suggestCraft(request);
  },[ports]);
  const listAiModels = useCallback((payload: AiModelListPayload) => ports.ai.listModels(payload), [ports]);

  const saveAiProviderConfig = useCallback(async (payload: AiConfigurePayload | null, listed = false) => {
    if (coordinator.getJobs().some(job => job.status === 'queued' || job.status === 'running')) {
      return '图片生成中，请先取消或等待生成结束再保存设置。';
    }
    try {
      if (payload === null) {
        if (!ports.ai.clearSession) return '此功能仅适用于网页版。';
        applyProviderStatus(await ports.ai.clearSession(), true);
        notify('success', '已清除本页密钥，恢复演示模式。');
        return null;
      }
      const status = await ports.ai.configure(payload);
      const configured = status.providers.find(provider => provider.id === payload.providerId);
      applyProviderStatus(status, !!payload.apiKey, listed && configured?.endpoint === payload.endpoint);
      if (!configured?.configured) return '模型尚未配置完成，请检查服务地址、模型名和密钥。';
      if (configured.modelId !== payload.model || configured.endpoint !== payload.endpoint) {
        return '配置已保存，但服务地址或模型被 AEMB_AI 环境变量覆盖。请修改环境变量后重启应用。';
      }
      notify('success', '模型配置已保存。');
      return null;
    } catch (error) {
      return '保存失败，请检查配置。' + errorText(error);
    }
  }, [applyProviderStatus, coordinator, notify, ports]);

  const newAiSession = useCallback(() => {
    setState(prev => ({ ...prev, ...switchAiSession(prev) }));
  }, [setState]);

  const selectAiSession = useCallback((sessionId: string) => {
    setState(prev => ({ ...prev, ...switchAiSession(prev, sessionId) }));
  }, [setState]);

  const selectAiCandidate = useCallback((candidateId: string | null) => {
    setState((prev) => ({
      ...prev,
      aiActiveCandidateId: candidateId,
      aiPreviewAssetId: null,
      aiLocalPreview: null, aiLocalBusy: false,
      aiDraft: patchAiDraft(prev.aiDraft, {}),
    }));
  }, [setState]);

  const applyJobOutcome = useCallback(
    (
      outcome: Awaited<ReturnType<AiJobCoordinator['submit']>>,
      candidateId: string,
      projectId: string,
      requestDigest: string,
      cleanupApplied = false,
    ) => {
      setState((prev) => {
        if (prev.projectEpoch !== projectEpoch || prev.project.manifest.id !== projectId) return prev;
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
          if (cleanupApplied) candidate.editSpec = { ...(candidate.editSpec ?? {}), cleanup: 'edge-background' };
          AiCandidateService.completeCandidate(project, candidate.id, outcome.result, assets, provenance);
          AiSessionService.appendMessage(project, candidate.sessionId, {
            role: 'assistant',
            text: `已生成 ${assets.length} 个版本。`,
            candidateIds: [candidate.id],
          });
          // A batch follows its first successful result only. Editing or browsing detaches it.
          const follow = shouldFollowAiResult(prev, candidate);
          if (follow) AiSessionService.getSession(project, candidate.sessionId)!.activeCandidateId = candidate.id;
          const verified = candidate.baseAssetId ? 'editing' : 'generation';
          return {
            ...prev, project, dirty: true,
            aiVerified: outcome.result.synthetic ? prev.aiVerified : { ...prev.aiVerified, [verified]: true },
            ...(follow ? {
              aiLocalPreview: null, aiLocalBusy: false, aiActiveCandidateId: candidate.id, aiPreviewAssetId: null,
              aiDraft: patchAiDraft(prev.aiDraft, { prompt: '', picture: pictureFrom(candidate) }),
            } : {}),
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
            text: `生成失败：${error.message}`,
            candidateIds: [candidate.id],
          });
        }
        // Keep the live draft, including any changes made while this job was running.
        return { ...prev, project, dirty: true };
      });
    },
    [projectEpoch, setState],
  );

  const startCandidateJob = useCallback(
    async (
      candidate: AiCandidate,
      projectSnapshot: ProjectSnapshot,
      provider: AiProviderStatus,
    ): Promise<void> => {
      const requestDigest = aiRequestDigest(candidate.requestSnapshot);
      let request: AiGenerationRequest;
      try {
        request = buildGenerationRequest(candidate, projectSnapshot);
      } catch (error) {
        setState((prev) => {
          if (prev.projectEpoch !== projectEpoch || prev.project.manifest.id !== candidate.projectId) return prev;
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
      let cleanupApplied = false;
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
          if (signal.aborted || stateRef.current.projectEpoch !== projectEpoch ||
              stateRef.current.project.manifest.id !== candidate.projectId) {
            throw new DOMException('项目已切换。', 'AbortError');
          }
          setState((prev) => {
            if (prev.projectEpoch !== projectEpoch || prev.project.manifest.id !== candidate.projectId) return prev;
            const project = cloneProjectLight(prev.project);
            const current = AiCandidateService.getCandidate(project, candidate.id);
            if (!current || current.status === 'cancelled' || current.status === 'adopted') return prev;
            AiCandidateService.setCandidateGenerating(project, candidate.id);
            return { ...prev, project, dirty: true };
          });
          const onAbort = (): void => {
            void ports.ai.cancel(jobId).catch(() => undefined);
          };
          signal.addEventListener('abort', onAbort, { once: true });
          try {
            let result = await ports.ai.generate({ requestId: jobId, request });
            if (candidate.requestSnapshot.intent === 'cutout') {
              const outputs = [];
              let cleanedAny = false;
              for (const output of result.outputs) {
                const cleaned = await cleanupCutoutOutput(output, input => ports.imageEdit.removeBackground(input, signal));
                outputs.push(cleaned.output);
                if (cleaned.cleaned) cleanedAny = true;
              }
              if (cleanedAny) {
                cleanupApplied = true;
                result = {
                  ...result,
                  outputs,
                  notes: [...(result.notes ?? []), '已自动去除统一底色'],
                };
              }
            }
            onProgress?.(1);
            return result;
          } finally {
            signal.removeEventListener('abort', onAbort);
          }
        },
      });
      applyJobOutcome(outcome, candidate.id, candidate.projectId, requestDigest, cleanupApplied);
    },
    [applyJobOutcome, coordinator, ports, projectEpoch, setState, stateRef],
  );

  const hasPendingJob = useCallback((projectId: string) => coordinator.getJobs().some(job =>
    job.projectId === projectId && (job.status === 'queued' || job.status === 'running')), [coordinator]);

  const generateAi = useCallback(async () => {
    const current = stateRef.current;
    const draft = current.aiDraft;
    const text = draft.prompt.trim();
    if (!text || hasPendingJob(current.project.manifest.id) || current.aiLocalBusy || current.aiLocalPreview) return;
    const provider = imageProvider(current.aiProviderStatus);
    if (!provider?.modelId) {
      notify('error', '请先在 AI 设置中选择图片模型。');
      return;
    }
    const intent = draftIntent(draft);
    const baseAssetId = draft.picture?.assetId;
    const parentId = draft.picture?.candidateId;
    const asset = baseAssetId ? current.project.design.assets[baseAssetId] : undefined;
    if (draft.picture && (!asset?.dataBase64 || !RASTER_MIME.test(asset.mime))) {
      notify('warn', '图片不可用，请重新选择或移除图片。');
      return;
    }
    if (!intentSupportedByCapabilities(provider.capabilities, intent)) {
      notify('error', '当前模型不支持修改图片，请检查 AI 设置，或移除图片后重新生成。');
      return;
    }
    const project = cloneProjectLight(current.project);
    let batch: ReturnType<typeof AiCandidateService.createCandidates>;
    try {
      batch = AiCandidateService.createCandidates(project, {
        sessionId: AiSessionService.activeSession(project)?.id,
        prompt: composeTurnPrompt(intent, text), instruction: text, intent, baseAssetId, parentCandidateId: parentId,
        outputSize: resolveOutputSize(intent, asset, draft.ratio, provider.capabilities),
        count: draft.count, providerId: provider.id, modelId: provider.modelId,
        providerParameters: { serviceId: aiServiceId(provider) },
      });
    } catch (error) {
      notify('error', `创建版本失败：${errorText(error)}`);
      return;
    }
    setState(prev => ({
      ...prev, project, dirty: true, aiBusy: true,
      aiDraft: { ...prev.aiDraft, followTurnId: batch.turn.id },
      shell: { ...prev.shell, overlay: null },
    }));
    await Promise.all(batch.candidates.map(candidate => startCandidateJob(candidate, project, provider)));
  }, [hasPendingJob, notify, setState, startCandidateJob, stateRef]);

  const cancelAi = useCallback(async () => {
    const current = stateRef.current;
    const jobs = current.aiJobs.filter(
      (job) =>
        job.projectId === current.project.manifest.id &&
        (job.status === 'queued' || job.status === 'running'),
    );
    if (jobs.length === 0) {
      notify('info', '没有正在运行的生成任务。');
      return;
    }
    let cancelled = 0;
    for (const job of jobs) {
      const result = coordinator.cancel(job.id);
      if (result.cancelled) cancelled += 1;
      else if (result.reason) notify('warn', result.reason);
    }
    if (cancelled > 0) notify('info', `已取消 ${cancelled} 个任务。`);
  }, [coordinator, notify, stateRef]);

  const retryAiCandidate = useCallback(
    async (candidateId: string, preserveDraft = false) => {
      const current = stateRef.current;
      if (hasPendingJob(current.project.manifest.id) || current.aiLocalBusy || current.aiLocalPreview) return;
      const original = AiCandidateService.getCandidate(current.project, candidateId);
      if (!original) {
        notify('warn', '找不到要重试的版本。');
        return;
      }
      const provider = imageProvider(current.aiProviderStatus);
      const blocked = aiRetryBlockReason(current.project, original, provider);
      if (blocked || !provider) {
        notify('warn', blocked ?? '请先设置图片模型。');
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
        if (prev.projectEpoch !== current.projectEpoch || prev.project.manifest.id !== current.project.manifest.id) return prev;
        return { ...prev, project, dirty: true, aiBusy: true,
          aiDraft: preserveDraft ? patchAiDraft(prev.aiDraft, {}) : { ...prev.aiDraft, followTurnId: retry.turnId } };
      });
      await startCandidateJob(retry, project, provider);
    },
    [hasPendingJob, notify, setState, startCandidateJob, stateRef],
  );

  const adoptAiCandidate = useCallback(
    (candidateId: string) => {
      const current = stateRef.current;
      const original = AiCandidateService.getCandidate(current.project, candidateId);
      if (!original) {
        notify('warn', '找不到要加入的版本。');
        return;
      }
      if (original.status !== 'completed' && original.status !== 'adopted') {
        notify('warn', '只有已完成的版本可以加入画布。');
        return;
      }
      let project: ProjectSnapshot;
      let result: ReturnType<typeof AiCandidateService.adoptCandidate>;
      try {
        project = cloneProjectLight(current.project);
        result = AiCandidateService.adoptCandidate(project, candidateId);
      } catch (error) {
        notify('error', `加入画布失败：${errorText(error)}`);
        return;
      }
      let source: ArtworkSource;
      try {
        source = liveSourceForAdoptedCandidate(project, result.sourceRecord, result.candidate, result.asset);
      } catch (error) {
        notify('error', `构建来源失败：${errorText(error)}`);
        return;
      }
      if (current.artworkSources.some(entry => entry.id === source.id)) {
        setState(prev => ({ ...prev, activeSourceId: source.id }));
      } else {
        source.adopted = result.sourceRecord.adopted ?? null;
        source.traceOptions = result.sourceRecord.traceOptions ?? source.traceOptions;
        addSources([source], true);
      }
      setState((prev) => {
        if (prev.project.manifest.id !== current.project.manifest.id) return prev;
        return {
          ...prev,
          project,
          dirty: true,
          aiActiveCandidateId: result.candidate.id, aiPreviewAssetId: null,
          aiLocalPreview: null, aiLocalBusy: false,
        };
      });
      notify('success', '已保存为来源。');
    },
    [addSources, notify, setState, stateRef],
  );

  const joinAiCandidate = useCallback(
    async (candidateId: string, previewOnly = false) => {
      const current = stateRef.current;
      const original = AiCandidateService.getCandidate(current.project, candidateId);
      if (!original) {
        notify('warn', '找不到要加入的版本。');
        return;
      }
      if (original.status !== 'completed' && original.status !== 'adopted') {
        notify('warn', '只有已完成的版本可以加入画布。');
        return;
      }
      const asset = current.project.design.assets[original.outputAssetIds[0] ?? ''];
      if (!asset?.dataBase64) {
        notify('warn', '版本缺少原始图片，请重新生成。');
        return;
      }
      const previous = current.artworkSources.find(s => s.aiCandidateId === candidateId);
      const draft = current.importDraft.items.find(item => item.aiSource?.aiCandidateId === candidateId);
      const id = original.artworkSourceId ?? previous?.id ?? draft?.sourceId ?? newArtworkSourceId();
      const record = current.project.design.artworkCatalog?.sources.find(s => s.id === id);
      const name = previous?.name ?? record?.name ?? ('AI ' + (original.requestSnapshot.instruction ?? original.prompt).slice(0, 20));
      try {
        const source = liveSourceForAdoptedCandidate(current.project, { id, name }, original, asset);
        source.adopted = previous?.adopted ?? record?.adopted ?? null;
        source.createdAt = previous?.createdAt ?? record?.createdAt ?? source.createdAt;
        source.sourceRevisionId = previous?.sourceRevisionId ?? source.sourceRevisionId;
        if (source.image) {
          source.traceOptions = previous?.traceOptions ?? record?.traceOptions ??
            initialImageOptions(original, current.aiDraft.traceOptions);
          openImageDraft(source, previewOnly);
        } else if (!previewOnly) {
          handoff(source);
        }
      } catch (error) {
        notify('error', `读取版本失败：${errorText(error)}`);
      }
    },
    [handoff, notify, openImageDraft, stateRef],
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
        return { ...prev, project, dirty: true, aiActiveCandidateId: active,
          aiDraft: prev.aiDraft.picture?.candidateId && result.removedCandidateIds.includes(prev.aiDraft.picture.candidateId)
            ? patchAiDraft(prev.aiDraft, { picture: null }) : prev.aiDraft };
      });
      notify('info', '已删除版本。');
    },
    [notify, setState, stateRef],
  );

  const previewAiRemoveBackground = useCallback(
    async (tolerance = 18) => {
      const current = stateRef.current;
      const baseAssetId = current.aiDraft.picture?.assetId;
      const baseCandidateId = current.aiDraft.picture?.candidateId;
      const asset = baseAssetId ? current.project.design.assets[baseAssetId] : undefined;
      if (!asset || !RASTER_MIME.test(asset.mime) || !asset.dataBase64) {
        notify('warn', '请先上传或选择一张位图。');
        return;
      }
      localJob.current?.abort();
      const job = new AbortController();
      localJob.current = job;
      setState((prev) => ({ ...prev, aiLocalBusy: true }));
      try {
        const result = await ports.imageEdit.removeBackground({
          mime: asset.mime,
          dataBase64: asset.dataBase64,
          widthPx: asset.widthPx,
          heightPx: asset.heightPx,
          tolerance,
        }, job.signal);
        if (job.signal.aborted) return;
        setState((prev) => !prev.aiLocalBusy || job.signal.aborted ? prev : ({
          ...prev,
          aiLocalBusy: false,
          aiLocalPreview: {
            baseCandidateId,
            baseAssetId: asset.id,
            tolerance: result.stats.tolerance,
            mime: result.mime,
            dataBase64: result.dataBase64,
            widthPx: result.widthPx,
            heightPx: result.heightPx,
            stats: result.stats,
          },
        }));
      } catch (error) {
        if (job.signal.aborted) return;
        setState((prev) => ({ ...prev, aiLocalBusy: false }));
        notify('error', `去背景失败：${errorText(error)}`);
      }
    },
    [notify, ports, setState, stateRef],
  );

  const cancelAiLocalPreview = useCallback(() => {
    localJob.current?.abort();
    setState((prev) => ({ ...prev, aiLocalPreview: null, aiLocalBusy: false }));
  }, [setState]);

  const applyAiRemoveBackground = useCallback(async () => {
    const current = stateRef.current;
    const preview = current.aiLocalPreview;
    if (!preview || current.aiLocalBusy || preview.baseAssetId !== current.aiDraft.picture?.assetId) return;
    const parent = preview.baseCandidateId
      ? AiCandidateService.getCandidate(current.project, preview.baseCandidateId)
      : undefined;
    const project = cloneProjectLight(current.project);
    try {
      const created = AiCandidateService.createCandidates(project, {
        sessionId: parent?.sessionId ?? AiSessionService.activeSession(current.project)?.id,
        prompt: '去除背景',
        instruction: '去除背景',
        intent: 'remove-background',
        baseAssetId: preview.baseAssetId,
        baseCandidateId: parent?.id,
        parentCandidateId: parent?.id,
        count: 1,
        providerId: LOCAL_PROVIDER_ID,
        modelId: LOCAL_BG_MODEL_ID,
        execution: 'local',
        editSpec: { preset: 'remove-background', tolerance: preview.tolerance },
      });
      const candidate = created.candidates[0]!;
      const output = {
        mime: preview.mime,
        dataBase64: preview.dataBase64,
        widthPx: preview.widthPx,
        heightPx: preview.heightPx,
        fileName: `remove-bg-${candidate.id}.png`,
      };
      const createdAsset = createOrReuseAiOutputAsset(project, output, {
        sessionId: candidate.sessionId,
        candidateId: candidate.id,
        providerId: LOCAL_PROVIDER_ID,
        modelId: LOCAL_BG_MODEL_ID,
        synthetic: false,
      });
      if (!createdAsset.reused) project.design.assets[createdAsset.asset.id] = createdAsset.asset;
      const now = new Date().toISOString();
      const result = {
        outputType: 'raster' as const,
        outputs: [output],
        providerId: LOCAL_PROVIDER_ID,
        providerName: '本机去背景',
        modelId: LOCAL_BG_MODEL_ID,
        synthetic: false,
        notes: ['本机去背景，输出透明 PNG。'],
        createdAt: now,
      };
      AiCandidateService.completeCandidate(project, candidate.id, result, [createdAsset.asset], {
        providerId: LOCAL_PROVIDER_ID,
        providerName: '本机去背景',
        modelId: LOCAL_BG_MODEL_ID,
        synthetic: false,
        promptHash: aiPromptHash(candidate.prompt),
        requestDigest: aiRequestDigest(candidate.requestSnapshot),
        createdAt: now,
        notes: result.notes,
      });
      created.session.activeCandidateId = candidate.id;
      setState((prev) => {
        if (prev.project.manifest.id !== current.project.manifest.id) return prev;
        return {
          ...prev,
          project,
          dirty: true,
          aiLocalPreview: null,
          aiLocalBusy: false,
          aiActiveCandidateId: candidate.id,
          aiPreviewAssetId: null,
          aiDraft: patchAiDraft(prev.aiDraft, { picture: pictureFrom(candidate) }),
        };
      });
      notify('success', '已应用去背景。');
    } catch (error) {
      notify('error', `应用去背景失败：${errorText(error)}`);
    }
  }, [notify, setState, stateRef]);

  // Selecting a file changes the single base image, never the active conversation or text.
  const openAiForAsset = useCallback((assetId: string, fallback?: ImageSourcePayload) => {
    const current = stateRef.current;
    let asset = current.project.design.assets[assetId];
    if (!asset && fallback) {
      asset = Object.values(current.project.design.assets).find(a =>
        a.fileName === fallback.fileName && a.mime === fallback.mime && a.dataBase64 === fallback.dataBase64) ??
        createAsset({ ...fallback, kind: 'import-image', provenance: { role: 'ai-base' } });
    }
    if (!asset?.dataBase64 || !RASTER_MIME.test(asset.mime)) {
      notify('warn', '请选择一张可读取的图片。');
      return;
    }
    const picture = { assetId: asset.id };
    const added = !current.project.design.assets[asset.id];
    const project = added ? cloneProjectLight(current.project) : current.project;
    if (added) project.design.assets[asset.id] = asset;
    setState(prev => ({
      ...prev, ...(added ? { project, dirty: true } : {}), aiActiveCandidateId: null, aiPreviewAssetId: picture.assetId,
      aiLocalPreview: null, aiLocalBusy: false,
      aiDraft: patchAiDraft(prev.aiDraft, { picture }),
      shell: { ...prev.shell, screen: 'workbench', creationOpen: true, creationModule: 'ai', overlay: null },
    }));
  }, [notify, setState, stateRef]);

  return {
    refreshAiConfig,
    updateAiDraft,
    suggestCraft,
    listAiModels,
    saveAiProviderConfig,
    newAiSession,
    selectAiSession,
    selectAiCandidate,
    generateAi,
    cancelAi,
    retryAiCandidate,
    adoptAiCandidate,
    joinAiCandidate,
    deleteAiCandidate,
    previewAiRemoveBackground,
    applyAiRemoveBackground,
    cancelAiLocalPreview,
    openAiForAsset,
  };
}
