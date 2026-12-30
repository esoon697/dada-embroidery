import { intentRequiresBase, intentSupportedByCapabilities, type AiCandidate, type ProjectSnapshot } from '@aemb/core';
import { AiSessionService } from '../application/AiSessionService';
import { CUTOUT_PROMPT } from '../application/ai/AiRequestBuilder';
import { imageServiceId } from '../application/ai/openAiEndpoints';
import type { AiProviderConfigStatus, AiProviderStatus, ImageTraceOptions } from '../shared/contracts';
import { DEFAULT_TRACE_OPTIONS } from './artworkTypes';
import type { WorkspaceInternalState } from './workspaceController';

export type AiPicture = { assetId: string; candidateId?: string };

type DraftFields = {
  prompt: string;
  cutout?: boolean;
  /** Null is an explicit text-only request, even while previewing a version. */
  picture: AiPicture | null;
  count: number;
  ratio: string;
  traceOptions: ImageTraceOptions;
};

type SavedDraft = {
  draft: DraftFields;
  candidateId: string | null;
  previewAssetId: string | null;
};

export type AiDraftState = DraftFields & {
  /** Other sessions in this open project only. Never copied into the project or a request. */
  saved?: ReadonlyMap<string, SavedDraft>;
  /** Only the first success of this turn can take over an untouched draft. */
  followTurnId?: string;
};

export function createInitialAiDraft(): AiDraftState {
  return { prompt: '', picture: null, count: 1, ratio: '1:1', traceOptions: { ...DEFAULT_TRACE_OPTIONS } };
}

export function patchAiDraft(state: AiDraftState, patch: Partial<AiDraftState>): AiDraftState {
  const count = patch.count !== undefined && Number.isFinite(patch.count)
    ? Math.max(1, Math.min(4, Math.round(patch.count))) : state.count;
  const next = { ...state, ...patch, count, followTurnId: undefined };
  const replaced = next.picture?.assetId !== state.picture?.assetId;
  if (state.cutout && replaced && patch.prompt === undefined) {
    next.prompt = next.prompt.replace(CUTOUT_PROMPT, '').replace(/，\s*$/, '').trim();
  }
  next.cutout = !!next.picture && !!next.cutout && next.prompt.includes(CUTOUT_PROMPT) && !replaced;
  return next;
}

export const RASTER_MIME = /^image\/(png|jpe?g|webp|bmp)$/i;

export function pictureFrom(candidate: AiCandidate | undefined) {
  const assetId = candidate?.outputAssetIds[0];
  return candidate && assetId && candidate.outputType !== 'svg' ? { assetId, candidateId: candidate.id } : null;
}

type SessionState = Pick<WorkspaceInternalState, 'project' | 'aiDraft' | 'aiActiveCandidateId' | 'aiPreviewAssetId' | 'dirty'>;

/** Enter an existing session, or start a fresh one. An explicit canvas source overrides only the target picture. */
export function switchAiSession(current: SessionState, sessionId?: string, source?: AiCandidate) {
  const active = AiSessionService.activeSession(current.project);
  const { saved, followTurnId: _follow, ...draft } = current.aiDraft;
  const hasInput = !!(draft.prompt.trim() || draft.picture || current.aiPreviewAssetId || draft.count !== 1 || draft.ratio !== '1:1');
  if (sessionId && !AiSessionService.getSession(current.project, sessionId)) return current;
  if (sessionId && sessionId === active?.id && !source) return current;
  if (!sessionId && active && !active.candidateIds.length && !hasInput) return current;

  const project = { ...current.project, aiWorkspace: structuredClone(current.project.aiWorkspace) };
  const drafts = new Map(saved);
  // There is no session until the first submission. Give a pending draft a place in the rail.
  const leaving = active ?? (hasInput ? AiSessionService.createSession(project, '新对话') : undefined);
  if (leaving && (hasInput || leaving.candidateIds.length)) drafts.set(leaving.id, {
    draft, candidateId: current.aiActiveCandidateId, previewAssetId: current.aiPreviewAssetId,
  });
  const target = sessionId ? AiSessionService.getSession(project, sessionId)!
    : project.aiWorkspace?.sessions.find(session => session.id !== leaving?.id &&
      session.status === 'active' && !session.candidateIds.length && session.title === '新对话' && !drafts.has(session.id))
      ?? AiSessionService.createSession(project, '新对话');
  AiSessionService.setActiveSession(project, target.id);
  const prior = drafts.get(target.id);
  drafts.delete(target.id);
  const localId = prior?.previewAssetId;
  const previewAssetId = !source && localId && project.design.assets[localId]?.dataBase64 ? localId : null;
  const candidate = previewAssetId ? undefined
    : AiSessionService.previewCandidate(project, target, source?.id ?? prior?.candidateId ?? target.activeCandidateId);
  const selected = pictureFrom(candidate);
  const picture = source || !prior ? selected : prior.draft.picture;
  const asset = picture && project.design.assets[picture.assetId];
  const aiDraft: AiDraftState = {
    ...(prior?.draft ?? createInitialAiDraft()),
    picture: asset?.dataBase64 && RASTER_MIME.test(asset.mime) ? picture : null,
    saved: drafts,
  };
  if (aiDraft.cutout && prior?.draft.picture?.assetId !== aiDraft.picture?.assetId) {
    aiDraft.cutout = false;
    aiDraft.prompt = aiDraft.prompt.replace(CUTOUT_PROMPT, '').replace(/，\s*$/, '').trim();
  }
  return {
    project, aiDraft, aiActiveCandidateId: candidate?.id ?? null, aiPreviewAssetId: previewAssetId,
    aiLocalPreview: null, aiLocalBusy: false,
    dirty: current.dirty || project.aiWorkspace!.sessions.length !== (current.project.aiWorkspace?.sessions.length ?? 0),
  };
}

export function shouldFollowAiResult(state: Pick<WorkspaceInternalState, 'aiDraft' | 'project' | 'shell'>, candidate: AiCandidate) {
  const { shell } = state;
  return shell.screen === 'workbench' && shell.creationOpen && shell.creationModule === 'ai' &&
    !!candidate.turnId && state.aiDraft.followTurnId === candidate.turnId &&
    AiSessionService.activeSession(state.project)?.id === candidate.sessionId;
}

/** All compatible services use one provider ID. Compare normalized destinations without storing URLs. */
export function aiServiceId(provider: AiProviderStatus): string | undefined {
  if (!provider.endpoint) return provider.synthetic ? provider.id : undefined;
  try {
    return imageServiceId(provider.endpoint);
  } catch {
    return undefined;
  }
}

export function aiRetryBlockReason(project: ProjectSnapshot, candidate: AiCandidate, provider?: AiProviderStatus): string | undefined {
  if (candidate.projectId !== project.manifest.id || candidate.sessionId !== AiSessionService.activeSession(project)?.id)
    return '请回到原对话后重试。';
  if (candidate.status !== 'cancelled' && (candidate.status !== 'failed' || candidate.error?.retryable === false))
    return '请检查设置或调整描述后重新提交。';
  const snapshot = candidate.requestSnapshot;
  if (!provider?.configured || !provider.modelId || provider.id !== candidate.providerId || provider.modelId !== candidate.modelId)
    return '请切换回原图片模型，或沿用描述重新提交。';
  const serviceId = aiServiceId(provider);
  if (!serviceId || serviceId !== snapshot.providerParameters?.serviceId)
    return '无法确认原服务地址一致，请沿用描述重新提交。';
  if (candidate.execution === 'local' || !intentSupportedByCapabilities(provider.capabilities, snapshot.intent) ||
      snapshot.intent.endsWith('-svg') || snapshot.referenceAssetIds?.length || snapshot.maskAssetId)
    return '无法直接重试此操作，请重新选择图片和描述。';
  const baseId = candidate.baseAssetId ?? snapshot.baseAssetId;
  const asset = baseId && project.design.assets[baseId];
  if (intentRequiresBase(snapshot.intent) ? !asset || !asset.dataBase64 || !RASTER_MIME.test(asset.mime) : !!baseId)
    return '原底图不可用，请重新选择图片。';
  return undefined;
}

export function imageProvider(status: AiProviderConfigStatus | null) {
  const providers = status?.providers.filter(p => p.configured && p.capabilities.textToImage) ?? [];
  return providers.find(p => !p.synthetic) ?? providers.find(p => p.id === status?.defaultProviderId);
}

export { CUTOUT_PROMPT };

export function draftIntent(draft: AiDraftState) {
  if (!draft.picture) return 'text-to-image';
  return draft.cutout ? 'cutout' : 'image-edit';
}
