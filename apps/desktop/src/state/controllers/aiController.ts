import { useCallback, useEffect, useRef } from 'react';
import {
  aiPromptHash,
  aiRequestDigest,
  createAsset,
  intentRequiresBase,
  intentSupportedByCapabilities,
  intentToMode,
  newId,
  type AiCandidate,
  type AiGenerationMode,
  type AiGenerationRequest,
  type AiIntent,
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
  resolveAiReferenceAssets,
  resolveOutputSize,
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

const RASTER_MIME = /^image\/(png|jpe?g|webp|bmp)$/i;
const LOCAL_PROVIDER_ID = 'local';
const LOCAL_BG_MODEL_ID = 'local-bg-v1';

function baseAssetIdFor(project: ProjectSnapshot, candidate: AiCandidate | undefined): string | undefined {
  if (!candidate) return undefined;
  return candidate.outputAssetIds[0] ?? candidate.baseAssetId ?? candidate.requestSnapshot.baseAssetId;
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
 * AI domain controller (schema v2).
 * Owns: AI draft/reference selection, provider config, persisted sessions/turns/versions,
 * job coordination, local remove-background preview/apply, multi-turn generation and
 * shared preprocessing and artwork handoff. Image binaries live in design.assets.
 */
export function useAiController(ctx: WorkspaceControllerContext, deps: AiControllerDeps) {
  const { stateRef, setState, ports, notify, history } = ctx;
  const { openImageDraft, handoff } = deps;
  const addSources = deps.addSources;
  const coordinatorRef = useRef<AiJobCoordinator | null>(null);
  if (!coordinatorRef.current) coordinatorRef.current = new AiJobCoordinator({ concurrency: 2 });
  const coordinator = coordinatorRef.current;
  const localJob = useRef<AbortController | null>(null);
  useEffect(() => () => localJob.current?.abort(), []);
  useEffect(() => {
    if (!stateRef.current.aiLocalBusy) localJob.current?.abort();
  });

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
      notify('warn', `读取模型配置失败：${errorText(error)}`);
    }
  }, [applyProviderStatus, notify, ports]);

  useEffect(() => {
    void refreshAiConfig();
  }, [refreshAiConfig]);

  const setAiPrompt = useCallback((prompt: string) => {
    setState((prev) => ({ ...prev, aiDraft: patchAiDraft(prev.aiDraft, { prompt, instruction: prompt }) }));
  }, [setState]);

  const updateAiDraft = useCallback((patch: Partial<AiDraftState>) => {
    setState((prev) => ({
      ...prev,
      aiDraft: patchAiDraft(prev.aiDraft, patch),
      ...(patch.baseCandidateId !== undefined || patch.baseAssetId !== undefined ? { aiLocalPreview: null, aiLocalBusy: false } : {}),
    }));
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
      const configured = status.providers.find((provider) => provider.id === payload.providerId);
      if (configured?.configured) {
        setState((prev) => ({
          ...prev,
          aiSelectedProviderId: configured.id,
          aiDraft: patchAiDraft(prev.aiDraft, { providerId: configured.id }),
        }));
      }
      if (!configured?.configured) return '模型尚未配置完成，请检查服务地址、模型名和密钥。';
      notify('success', '模型配置已保存。');
      return null;
    } catch (error) {
      return '保存失败，请检查配置。' + errorText(error);
    }
  }, [applyProviderStatus, notify, ports, setState]);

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
      const projectId = stateRef.current.project.manifest.id;
      const picked = await ports.design.pickImageSource();
      if (!picked || stateRef.current.project.manifest.id !== projectId) return;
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
      notify('error', `添加参考图失败：${errorText(error)}`);
    }
  }, [notify, ports, setState, stateRef]);

  const newAiSession = useCallback(() => {
    const current = stateRef.current;
    const project = cloneProjectLight(current.project);
    const session = AiSessionService.createSession(project, '新对话');
    setState((prev) => ({
      ...prev,
      project,
      dirty: true,
      aiActiveCandidateId: null,
      aiReferenceAssetIds: [],
      aiLocalPreview: null, aiLocalBusy: false,
      aiDraft: patchAiDraft(prev.aiDraft, {
        prompt: '',
        instruction: '',
        intent: undefined,
        baseCandidateId: undefined,
        baseAssetId: undefined,
      }),
    }));
    return session.id;
  }, [setState, stateRef]);

  const selectAiSession = useCallback((sessionId: string) => {
    const current = stateRef.current;
    const session = current.project.aiWorkspace?.sessions.find((item) => item.id === sessionId);
    if (!session) return;
    const project = cloneProjectLight(current.project);
    AiSessionService.setActiveSession(project, sessionId);
    const activeCandidateId =
      session.activeCandidateId ?? session.candidateIds[session.candidateIds.length - 1] ?? null;
    setState((prev) => ({
      ...prev,
      project,
      aiActiveCandidateId: activeCandidateId,
      aiLocalPreview: null, aiLocalBusy: false,
      aiDraft: patchAiDraft(prev.aiDraft, {
        instruction: '',
        intent: undefined,
        baseCandidateId: undefined,
        baseAssetId: undefined,
      }),
    }));
  }, [setState, stateRef]);

  const selectAiCandidate = useCallback((candidateId: string | null) => {
    setState((prev) => ({
      ...prev,
      aiActiveCandidateId: candidateId,
      aiLocalPreview: null, aiLocalBusy: false,
      aiDraft: patchAiDraft(prev.aiDraft, {
        baseAssetId: undefined,
        baseCandidateId: undefined,
        intent: undefined,
      }),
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
        if (prev.project.manifest.id !== projectId) return prev; // old project result must never leak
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
          const active =
            !prev.aiActiveCandidateId ||
            prev.aiActiveCandidateId === candidate.id ||
            prev.aiActiveCandidateId === candidate.parentCandidateId;
          return {
            ...prev,
            project,
            dirty: true,
            aiLocalPreview: null, aiLocalBusy: false,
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
            text: `生成失败：${error.message}`,
            candidateIds: [candidate.id],
          });
        }
        const request = candidate.requestSnapshot;
        const text = request.instruction || candidate.prompt;
        // A failed request must not overwrite new typing or a different turn.
        const restore = candidate.id === prev.aiActiveCandidateId && !prev.aiDraft.instruction &&
          (request.baseAssetId || !prev.aiDraft.prompt);
        return { ...prev, project, dirty: true, aiDraft: restore ? patchAiDraft(prev.aiDraft, {
          ...(request.baseAssetId ? { instruction:text } : { prompt:text }),
          baseAssetId: request.baseAssetId,
          baseCandidateId: candidate.parentCandidateId,
        }) : prev.aiDraft };
      });
    },
    [setState],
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
          setState((prev) => {
            if (prev.project.manifest.id !== candidate.projectId) return prev;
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
        intent?: AiIntent;
        instruction?: string;
        baseCandidateId?: string;
        baseAssetId?: string;
        referenceAssetIds?: string[];
        providerId?: string;
        ratio?: string;
      } = {},
    ) => {
      const current = stateRef.current;
      const draft = current.aiDraft;
      const text = (options.instruction ?? prompt ?? draft.instruction ?? draft.prompt).trim();
      if (!text) {
        notify('warn', '请先输入描述或修改要求。');
        return;
      }
      let status = current.aiProviderStatus;
      if (!status) {
        try {
          status = await ports.ai.config();
          applyProviderStatus(status);
        } catch (error) {
          notify('error', `读取模型配置失败：${errorText(error)}`);
          return;
        }
      }
      const providerId = options.providerId ?? current.aiSelectedProviderId ?? draft.providerId ?? status.defaultProviderId;
      const provider = status.providers.find((item) => item.id === providerId);
      if (!provider || !provider.configured) {
        notify('error', '尚未连接生图模型，请先配置模型。');
        return;
      }
      const explicitBaseCandidateId = options.baseCandidateId ?? draft.baseCandidateId;
      const parent = explicitBaseCandidateId
        ? AiCandidateService.getCandidate(current.project, explicitBaseCandidateId)
        : current.aiActiveCandidateId
          ? AiCandidateService.getCandidate(current.project, current.aiActiveCandidateId)
          : undefined;
      const baseAssetId =
        options.baseAssetId ??
        draft.baseAssetId ??
        (parent && intentRequiresBase(draft.editTab) ? parent.outputAssetIds[0] : undefined);
      const intent: AiIntent =
        options.intent ??
        (baseAssetId || parent
          ? draft.editTab === 'image-to-image'
            ? 'image-to-image'
            : 'image-edit'
          : provider.capabilities.textToImage
            ? 'text-to-image'
            : 'text-to-svg');
      if (intent === 'remove-background') {
        notify('info', '去背景由本机处理，请点击“去背景”。');
        return;
      }
      if (intentRequiresBase(intent) && !baseAssetId) {
        notify('warn', '请先上传或选择一张底图。');
        return;
      }
      if (!intentSupportedByCapabilities(provider.capabilities, intent)) {
        notify('error', `当前模型不支持${intent === 'cutout' ? '抠图' : intent === 'image-to-image' ? '图生图' : intent === 'image-edit' ? '指令修图' : '文生图'}。`);
        return;
      }
      const baseAsset = baseAssetId ? current.project.design.assets[baseAssetId] : undefined;
      if (baseAssetId && (!baseAsset || !RASTER_MIME.test(baseAsset.mime))) {
        notify('warn', '当前操作需要一张位图底图。');
        return;
      }
      const referenceAssetIds = (options.referenceAssetIds ?? current.aiReferenceAssetIds).filter((id) => id !== baseAssetId);
      if (referenceAssetIds.length > 0 && provider.capabilities.supportsReferenceImages !== true) {
        notify('error', '当前模型不支持额外参考图，请先移除参考图。');
        return;
      }
      try {
        resolveAiReferenceAssets(current.project, referenceAssetIds);
      } catch (error) {
        notify('warn', errorText(error));
        return;
      }
      const style = (options.style ?? draft.style).trim();
      const count = Math.max(1, Math.min(4, Math.round(options.count ?? draft.count ?? 2)));
      const outputSize = resolveOutputSize(
        intent,
        baseAsset ? { widthPx: baseAsset.widthPx, heightPx: baseAsset.heightPx } : undefined,
        options.ratio ?? draft.ratio,
        provider.capabilities,
      );
      const providerPrompt =
        intent === 'cutout'
          ? composeTurnPrompt('cutout', text)
          : intent === 'image-edit'
            ? composeTurnPrompt('image-edit', text)
            : intent === 'image-to-image'
              ? composeTurnPrompt('image-to-image', text, style)
              : composeTurnPrompt(intent, text, style);
      const project = cloneProjectLight(current.project);
      let created: AiCandidate[] = [];
      try {
        const result = AiCandidateService.createCandidates(project, {
          sessionId: parent?.sessionId ?? AiSessionService.activeSession(current.project)?.id,
          prompt: providerPrompt,
          instruction: text,
          intent,
          baseAssetId,
          baseCandidateId: parent?.id,
          parentCandidateId: parent?.id,
          referenceAssetIds,
          outputSize,
          style,
          count,
          providerId: provider.id,
          modelId: provider.modelId ?? status.defaultModelId,
        });
        created = result.candidates;
      } catch (error) {
        notify('error', `创建版本失败：${errorText(error)}`);
        return;
      }
      setState((prev) => {
        if (prev.project.manifest.id !== current.project.manifest.id) return prev;
        return {
          ...prev,
          project,
          dirty: true,
          aiLocalPreview: null, aiLocalBusy: false,
          aiDraft: patchAiDraft(prev.aiDraft, {
            instruction: '',
            prompt: intent === 'text-to-image' || intent === 'text-to-svg' ? '' : prev.aiDraft.prompt,
            style,
            count,
            negativePrompt: options.negativePrompt ?? prev.aiDraft.negativePrompt,
            providerId: provider.id,
            mode: intentToMode(intent),
            intent: undefined,
            baseCandidateId: undefined,
            baseAssetId: undefined,
          }),
          aiActiveCandidateId: created[0]?.id ?? prev.aiActiveCandidateId,
          aiReferenceAssetIds: referenceAssetIds,
          aiBusy: true,
          shell: { ...prev.shell, overlay: null },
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
    async (candidateId: string) => {
      const current = stateRef.current;
      const original = AiCandidateService.getCandidate(current.project, candidateId);
      if (!original) {
        notify('warn', '找不到要重试的版本。');
        return;
      }
      if (original.providerId === LOCAL_PROVIDER_ID) {
        notify('info', '本机去背景请重新执行。');
        return;
      }
      const status = current.aiProviderStatus;
      const provider = status?.providers.find((item) => item.id === original.providerId);
      if (!provider || !provider.configured) {
        notify('error', '原模型尚未配置，无法重试；请重新选择模型后生成新版本。');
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
        return { ...prev, project, dirty: true, aiActiveCandidateId: retry.id, aiBusy: true,
          aiDraft: patchAiDraft(prev.aiDraft, {prompt:'', instruction:'', baseAssetId:undefined, baseCandidateId:undefined}) };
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
          aiActiveCandidateId: result.candidate.id,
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
      const name = previous?.name ?? record?.name ?? ('AI ' + original.prompt.slice(0, 20));
      try {
        const source = liveSourceForAdoptedCandidate(current.project, { id, name }, original, asset);
        source.adopted = previous?.adopted ?? record?.adopted ?? null;
        source.createdAt = previous?.createdAt ?? record?.createdAt ?? source.createdAt;
        source.sourceRevisionId = previous?.sourceRevisionId ?? source.sourceRevisionId;
        if (source.image) {
          source.traceOptions = previous?.traceOptions ?? current.aiDraft.traceOptions;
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
        return { ...prev, project, dirty: true, aiActiveCandidateId: active };
      });
      notify('info', '已删除版本。');
    },
    [notify, setState, stateRef],
  );

  const previewAiRemoveBackground = useCallback(
    async (tolerance = 18) => {
      const current = stateRef.current;
      const parent = current.aiActiveCandidateId
        ? AiCandidateService.getCandidate(current.project, current.aiActiveCandidateId)
        : undefined;
      const baseAssetId = current.aiDraft.baseAssetId ?? baseAssetIdFor(current.project, parent);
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
            baseCandidateId: parent?.id,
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
    if (!preview) return;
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
      setState((prev) => {
        if (prev.project.manifest.id !== current.project.manifest.id) return prev;
        return {
          ...prev,
          project,
          dirty: true,
          aiLocalPreview: null,
          aiLocalBusy: false,
          aiActiveCandidateId: candidate.id,
          aiDraft: patchAiDraft(prev.aiDraft, { instruction: '', intent: undefined }),
        };
      });
      notify('success', '已应用去背景。');
    } catch (error) {
      notify('error', `应用去背景失败：${errorText(error)}`);
    }
  }, [notify, setState, stateRef]);

  const openAiForAsset = useCallback(
    (assetId: string, fallback?: { fileName: string; mime: string; dataBase64: string; widthPx: number; heightPx: number }) => {
      const current = stateRef.current;
      let resolvedAssetId = assetId;
      let asset = resolvedAssetId ? current.project.design.assets[resolvedAssetId] : undefined;
      if (!asset && fallback) {
        const created = createAsset({
          kind: 'import-image',
          mime: fallback.mime,
          dataBase64: fallback.dataBase64,
          widthPx: fallback.widthPx,
          heightPx: fallback.heightPx,
          fileName: fallback.fileName,
          provenance: { role: 'ai-base' },
        });
        resolvedAssetId = created.id;
        asset = created;
      }
      if (!asset || !RASTER_MIME.test(asset.mime)) {
        notify('warn', '请选择一张位图。');
        return;
      }
      const project = cloneProjectLight(current.project);
      if (!project.design.assets[resolvedAssetId]) project.design.assets[resolvedAssetId] = asset;
      const session = AiSessionService.createSession(project, `编辑 · ${asset.fileName ?? '图片'}`);
      setState((prev) => ({
        ...prev,
        project,
        dirty: true,
        aiActiveCandidateId: null,
        aiLocalPreview: null, aiLocalBusy: false,
        aiDraft: patchAiDraft(prev.aiDraft, {
          baseAssetId: resolvedAssetId,
          baseCandidateId: undefined,
          editTab: 'image-edit',
          instruction: '',
          prompt: '',
          intent: undefined,
        }),
        shell: { ...prev.shell, screen: 'workbench', creationOpen: true, creationModule: 'ai', overlay: null },
      }));
      return session.id;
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
