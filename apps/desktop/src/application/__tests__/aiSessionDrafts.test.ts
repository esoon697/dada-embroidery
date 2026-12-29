import { describe, expect, it } from 'vitest';
import { createAsset, createEmptyProject, decodeProject, encodeProject, type AiCandidate, type ProjectSnapshot } from '@aemb/core';
import { AiCandidateService } from '../AiCandidateService';
import { AiSessionService } from '../AiSessionService';
import { buildGenerationRequest } from '../ai/AiRequestBuilder';
import { buildAiProviderStatuses } from '../ai/providerFactory';
import {
  aiRetryBlockReason, aiServiceId, createInitialAiDraft, imageProvider, pictureFrom,
  shouldFollowAiResult, switchAiSession,
} from '../../state/aiDraftSlice';
import { createInitialShellState } from '../../state/shellSlice';

const provider = imageProvider(buildAiProviderStatuses({
  openaiImage: { endpoint: 'https://service.test/v1/images/edits', model: 'image' },
}))!;
const input = {
  prompt: '提交要求和制版建议', instruction: '画蓝色五瓣花', count: 2,
  providerId: provider.id, modelId: provider.modelId!, providerParameters: { serviceId: aiServiceId(provider) },
};

function initial() {
  const project = createEmptyProject({ id: 'prj_draft', name: 'draft', appVersion: '0.2.0', widthMm: 120, heightMm: 120 });
  return { project, dirty: false, aiDraft: createInitialAiDraft(), aiActiveCandidateId: null, aiPreviewAssetId: null };
}

function addImage(project: ProjectSnapshot, candidate?: AiCandidate) {
  const asset = createAsset({
    kind: candidate ? 'ai-image' : 'import-image', mime: 'image/png', dataBase64: 'AAAA', widthPx: 32, heightPx: 32,
  });
  project.design.assets[asset.id] = asset;
  if (candidate) {
    candidate.status = 'completed';
    candidate.outputAssetIds = [asset.id];
    candidate.outputType = 'raster';
  }
  return asset.id;
}

describe('AI session drafts', () => {
  it('protects unsent text and a local photo before the first turn and reuses an empty conversation', () => {
    const state = initial();
    const assetId = addImage(state.project);
    const draft = { ...state.aiDraft, prompt: '未提交的草稿', picture: { assetId }, count: 3, ratio: '2:3' };
    const fresh = switchAiSession({ ...state, aiDraft: draft, aiPreviewAssetId: assetId });
    const [first, second] = fresh.project.aiWorkspace!.sessions;
    expect(fresh.aiDraft).toMatchObject({ prompt: '', picture: null, count: 1, ratio: '1:1' });
    expect(JSON.stringify(fresh.project)).not.toContain(draft.prompt);
    expect(switchAiSession(fresh)).toBe(fresh);
    const restored = switchAiSession(fresh, first.id);
    expect(restored.aiDraft).toMatchObject(draft);
    expect(restored.aiPreviewAssetId).toBe(assetId);
    expect(switchAiSession(restored).project.aiWorkspace!.activeSessionId).toBe(second.id);
    const reopened = switchAiSession({ ...initial(), project: fresh.project }, first.id);
    expect(reopened.aiDraft).toMatchObject({ prompt: '', picture: null, count: 1 });
    expect(reopened.aiPreviewAssetId).toBeNull();
  });

  it('keeps the viewed version separate from the input, including a deliberately removed picture', () => {
    const state = initial();
    const session = AiSessionService.createSession(state.project, '新对话');
    const [a, b] = AiCandidateService.createCandidates(state.project, { ...input, sessionId: session.id }).candidates;
    expect(session.title).toBe('AI · 画蓝色五瓣花');
    addImage(state.project, a);
    addImage(state.project, b);
    const draft = { ...state.aiDraft, prompt: '加叶子', picture: pictureFrom(b) };
    const fresh = switchAiSession({ ...state, aiActiveCandidateId: a.id, aiDraft: draft });
    const restored = switchAiSession(fresh, session.id);
    expect(restored.aiActiveCandidateId).toBe(a.id);
    expect(restored.aiDraft).toMatchObject(draft);
    const detached = switchAiSession({ ...restored, aiDraft: { ...restored.aiDraft, picture: null } });
    expect(switchAiSession(detached, session.id).aiDraft.picture).toBeNull();
    const fromCanvas = switchAiSession(detached, session.id, a);
    expect(fromCanvas.aiDraft).toMatchObject({ prompt: draft.prompt, picture: pictureFrom(a) });
  });

  it('never follows a late result on the launcher or after switching away and back', () => {
    const state = initial();
    const { turn, session, candidates } = AiCandidateService.createCandidates(state.project, input);
    state.aiDraft.followTurnId = turn.id;
    const shell = createInitialShellState({ screen: 'workbench', creationOpen: true });
    expect(shouldFollowAiResult({ ...state, shell }, candidates[0])).toBe(true);
    expect(shouldFollowAiResult({ ...state, shell: { ...shell, screen: 'launcher' } }, candidates[0])).toBe(false);
    const revisited = switchAiSession(switchAiSession(state), session.id);
    expect(shouldFollowAiResult({ ...revisited, shell }, candidates[0])).toBe(false);
  });

  it('falls back to a real output on reopen when the preferred version failed or lost its data', () => {
    const { project } = initial();
    const { session, candidates: [bad, good, missing] } = AiCandidateService.createCandidates(project, { ...input, count: 3 });
    session.activeCandidateId = bad.id;
    addImage(project, good);
    delete project.design.assets[addImage(project, missing)];
    expect(AiSessionService.hydrateProject(project)).toEqual([bad.id]);
    expect(session.id).toBe(AiSessionService.activeSession(project)?.id);
    expect(AiSessionService.activeSession(project)?.activeCandidateId).toBe(good.id);
  });
});

describe('single version retry', () => {
  it('can retry an interrupted request after reopening but rejects non-retryable failures', () => {
    const { project } = initial();
    AiCandidateService.createCandidates(project, { ...input, count: 1 });
    const reopened = decodeProject(encodeProject(project)).project;
    AiSessionService.hydrateProject(reopened);
    const interrupted = reopened.aiWorkspace!.candidates[0];
    expect(interrupted.error?.code).toBe('interrupted');
    expect(aiRetryBlockReason(reopened, interrupted, provider)).toBeUndefined();
    AiCandidateService.failCandidate(reopened, interrupted.id, { code: 'auth', message: '权限不足', retryable: false });
    expect(aiRetryBlockReason(reopened, interrupted, provider)).toContain('设置');
  });

  it('replays only the failed member of a mixed batch without selecting it or changing its request', () => {
    const { project } = initial();
    const { session, candidates: [good, failed] } = AiCandidateService.createCandidates(project, {
      ...input, intent: 'image-edit', baseAssetId: addImage(project), outputSize: { widthPx: 1536, heightPx: 1024 },
    });
    addImage(project, good);
    session.activeCandidateId = good.id;
    AiCandidateService.failCandidate(project, failed.id, { code: 'timeout', message: '超时', retryable: true });
    expect(aiRetryBlockReason(project, good, provider)).toBeTruthy();
    expect(aiRetryBlockReason(project, failed, { ...provider, endpoint: 'https://service.test/v1/' })).toBeUndefined();
    const retry = AiCandidateService.createRetryCandidate(project, failed.id);
    expect(session.activeCandidateId).toBe(good.id);
    expect(session.candidateIds).toHaveLength(3);
    expect(buildGenerationRequest(retry, project)).toEqual({ ...buildGenerationRequest(failed, project), candidateId: retry.id });
  });

  it('blocks changed services, models, unverified legacy destinations and missing originals', () => {
    const { project } = initial();
    const baseAssetId = addImage(project);
    const [candidate] = AiCandidateService.createCandidates(project, { ...input, intent: 'image-edit', baseAssetId }).candidates;
    AiCandidateService.cancelCandidate(project, candidate.id);
    expect(aiRetryBlockReason(project, candidate, provider)).toBeUndefined();
    expect(JSON.stringify(project)).not.toContain('service.test');
    expect(aiRetryBlockReason(project, candidate, { ...provider, endpoint: 'https://other.test/v1' })).toContain('服务地址');
    expect(aiRetryBlockReason(project, candidate, { ...provider, modelId: 'other' })).toContain('模型');
    delete project.design.assets[baseAssetId];
    expect(aiRetryBlockReason(project, candidate, provider)).toContain('底图');
    candidate.requestSnapshot.providerParameters = {};
    expect(aiRetryBlockReason(project, candidate, provider)).toContain('服务地址');
  });
});
