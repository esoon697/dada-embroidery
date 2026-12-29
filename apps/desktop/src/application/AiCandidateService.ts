import {
  aiRequestDigest,
  createAiCandidateRecord,
  createAiTurnRecord,
  createEmptyArtworkCatalog,
  intentRequiresBase,
  intentToMode,
  newId,
  normalizeAiRequestSnapshot,
  upsertArtworkSourceRecord,
  type AiCandidate,
  type AiCandidateEditSpec,
  type AiCandidateExecution,
  type AiGenerationMode,
  type AiGenerationResult,
  type AiIntent,
  type AiOutputSize,
  type AiProvenance,
  type AiSession,
  type AiTurn,
  type ArtworkSourceRecord,
  type Asset,
  type ProjectSnapshot,
} from '@aemb/core';
import { AiSessionService } from './AiSessionService';

export type CreateAiCandidatesInput = {
  sessionId?: string;
  title?: string;
  prompt: string;
  negativePrompt?: string;
  /** Legacy transport mode; new callers should pass `intent`. */
  mode?: AiGenerationMode;
  intent?: AiIntent;
  instruction?: string;
  baseAssetId?: string;
  baseCandidateId?: string;
  referenceAssetIds?: string[];
  maskAssetId?: string;
  outputSize?: AiOutputSize;
  width?: number;
  height?: number;
  style?: string;
  maxColors?: number;
  seed?: number;
  variation?: number;
  count: number;
  providerId: string;
  modelId: string;
  providerParameters?: Record<string, unknown>;
  parentCandidateId?: string;
  execution?: AiCandidateExecution;
  editSpec?: AiCandidateEditSpec;
};

export function refreshTurnStatus(project: ProjectSnapshot, turnId: string | undefined): void {
  if (!turnId) return;
  const workspace = project.aiWorkspace;
  const turn = workspace?.turns?.find((item) => item.id === turnId);
  if (!turn || !workspace) return;
  const candidates = turn.candidateIds
    .map((id) => workspace.candidates.find((candidate) => candidate.id === id))
    .filter((candidate): candidate is AiCandidate => Boolean(candidate));
  if (candidates.length === 0) return;
  if (candidates.some((candidate) => candidate.status === 'queued')) turn.status = 'queued';
  else if (candidates.some((candidate) => candidate.status === 'generating')) turn.status = 'running';
  else if (candidates.some((candidate) => candidate.status === 'completed' || candidate.status === 'adopted')) {
    turn.status = 'completed';
    turn.completedAt = new Date().toISOString();
  } else if (candidates.every((candidate) => candidate.status === 'cancelled')) {
    turn.status = 'cancelled';
    turn.completedAt = new Date().toISOString();
  } else {
    turn.status = 'failed';
    turn.completedAt = new Date().toISOString();
  }
}

export class AiCandidateService {
  static getCandidate(project: ProjectSnapshot, candidateId: string): AiCandidate | undefined {
    return project.aiWorkspace?.candidates.find((candidate) => candidate.id === candidateId);
  }

  static deleteCandidate(project: ProjectSnapshot, candidateId: string): { removedCandidateIds: string[]; removedAssetIds: string[] } {
    return AiSessionService.deleteCandidate(project, candidateId);
  }

  /** Mutate a project draft: create a session (if needed), one turn, and N queued candidate versions. */
  static createCandidates(
    project: ProjectSnapshot,
    input: CreateAiCandidatesInput,
  ): { session: AiSession; turn: AiTurn; candidates: AiCandidate[] } {
    const intent: AiIntent = input.intent ?? input.mode ?? 'text-to-image';
    const rawText = (input.instruction ?? input.prompt ?? '').trim();
    const fallbackText = intent === 'remove-background' ? '去除背景' : intent === 'cutout' ? '抠图，只保留主体' : '';
    const prompt = (input.prompt ?? '').trim() || fallbackText || rawText;
    if (!prompt && !rawText) throw new Error('请输入生成或修改要求。');
    const count = Math.max(1, Math.min(4, Math.round(input.count || 1)));
    const parentId = input.parentCandidateId ?? input.baseCandidateId;
    let parent: AiCandidate | undefined;
    if (parentId) {
      parent = AiCandidateService.getCandidate(project, parentId);
      if (!parent) throw new Error('父版本不存在，可能已被删除。');
    }
    let session: AiSession | undefined;
    if (input.sessionId) session = AiSessionService.getSession(project, input.sessionId);
    if (!session && parent) session = AiSessionService.getSession(project, parent.sessionId);
    const title = input.title ?? `AI · ${(rawText || prompt).replace(/\s+/g, ' ').slice(0, 18)}`;
    if (!session) {
      session = AiSessionService.createSession(project, title);
    } else {
      AiSessionService.setActiveSession(project, session.id);
    }
    if (parent && parent.sessionId !== session.id) {
      throw new Error('父版本不属于当前 AI 会话。');
    }
    const workspace = AiSessionService.ensureWorkspace(project);
    const baseAssetId = input.baseAssetId ?? (parent && intentRequiresBase(intent) ? parent.outputAssetIds[0] : undefined);
    if (intentRequiresBase(intent) && !baseAssetId && !parent) {
      throw new Error('当前操作需要一张底图。');
    }
    if (!session.candidateIds.length && session.title === '新对话') session.title = title;
    const turn = createAiTurnRecord({
      sessionId: session.id,
      projectId: project.manifest.id,
      index: (workspace.turns ?? []).filter((item) => item.sessionId === session.id).length,
      intent,
      instruction: rawText || prompt,
      baseCandidateId: parent?.id,
      baseAssetId,
      referenceAssetIds: input.referenceAssetIds ?? [],
      maskAssetId: input.maskAssetId,
      status: 'queued',
    });
    workspace.turns = [...(workspace.turns ?? []), turn];
    const baseVariation = input.variation ?? (typeof input.seed === 'number' ? input.seed : 0);
    const candidates: AiCandidate[] = [];
    for (let index = 0; index < count; index += 1) {
      const snapshot = normalizeAiRequestSnapshot({
        prompt,
        negativePrompt: input.negativePrompt,
        intent,
        mode: intentToMode(intent),
        instruction: rawText || undefined,
        baseAssetId,
        referenceAssetIds: input.referenceAssetIds ?? [],
        maskAssetId: input.maskAssetId,
        outputSize: input.outputSize,
        width: input.width,
        height: input.height,
        style: input.style,
        maxColors: input.maxColors,
        seed: input.seed,
        variation: baseVariation + index,
        providerId: input.providerId,
        modelId: input.modelId,
        providerParameters: input.providerParameters ?? {},
      });
      const candidate = createAiCandidateRecord({
        sessionId: session.id,
        projectId: project.manifest.id,
        parentCandidateId: parent?.id,
        turnId: turn.id,
        baseAssetId,
        execution: input.execution ?? 'provider',
        editSpec: input.editSpec,
        requestSnapshot: snapshot,
      });
      workspace.candidates.push(candidate);
      session.candidateIds.push(candidate.id);
      turn.candidateIds.push(candidate.id);
      candidates.push(candidate);
    }
    session.updatedAt = new Date().toISOString();
    AiSessionService.appendMessage(project, session.id, {
      role: 'user',
      text: rawText || prompt,
      candidateIds: candidates.map((candidate) => candidate.id),
    });
    return { session, turn, candidates };
  }

  /** Create a new queued candidate in a new turn reusing a failed/cancelled version's snapshot. */
  static createRetryCandidate(project: ProjectSnapshot, candidateId: string): AiCandidate {
    const original = AiCandidateService.getCandidate(project, candidateId);
    if (!original) throw new Error('找不到要重试的版本。');
    const session = AiSessionService.getSession(project, original.sessionId);
    if (!session) throw new Error('版本所属的 AI 会话不存在。');
    const workspace = AiSessionService.ensureWorkspace(project);
    const intent = original.requestSnapshot.intent;
    const baseAssetId = original.baseAssetId ?? original.requestSnapshot.baseAssetId;
    const turn = createAiTurnRecord({
      sessionId: original.sessionId,
      projectId: project.manifest.id,
      index: (workspace.turns ?? []).filter((item) => item.sessionId === original.sessionId).length,
      intent,
      instruction: original.requestSnapshot.instruction ?? original.prompt,
      baseCandidateId: original.parentCandidateId,
      baseAssetId,
      referenceAssetIds: original.requestSnapshot.referenceAssetIds ?? [],
      maskAssetId: original.requestSnapshot.maskAssetId,
      status: 'queued',
    });
    const candidate = createAiCandidateRecord({
      sessionId: original.sessionId,
      projectId: project.manifest.id,
      parentCandidateId: original.parentCandidateId,
      turnId: turn.id,
      baseAssetId,
      execution: original.execution ?? 'provider',
      editSpec: original.editSpec,
      requestSnapshot: {
        ...original.requestSnapshot,
        providerId: original.providerId,
        modelId: original.modelId,
      },
    });
    turn.candidateIds = [candidate.id];
    workspace.turns = [...(workspace.turns ?? []), turn];
    workspace.candidates.push(candidate);
    session.candidateIds.push(candidate.id);
    session.updatedAt = candidate.createdAt;
    AiSessionService.appendMessage(project, session.id, {
      role: 'system',
      text: `重试：${original.requestSnapshot.instruction ?? original.prompt}`,
      candidateIds: [candidate.id],
    });
    return candidate;
  }

  static setCandidateGenerating(project: ProjectSnapshot, candidateId: string): void {
    const candidate = AiCandidateService.getCandidate(project, candidateId);
    if (!candidate || candidate.status === 'cancelled' || candidate.status === 'adopted') return;
    candidate.status = 'generating';
    candidate.error = undefined;
    refreshTurnStatus(project, candidate.turnId);
  }

  static completeCandidate(
    project: ProjectSnapshot,
    candidateId: string,
    result: AiGenerationResult,
    assets: Asset[],
    provenance: AiProvenance,
  ): AiCandidate {
    const candidate = AiCandidateService.getCandidate(project, candidateId);
    if (!candidate) throw new Error('候选不存在。');
    if (candidate.status === 'cancelled' || candidate.status === 'adopted') return candidate;
    candidate.status = 'completed';
    candidate.outputAssetIds = assets.map((asset) => asset.id);
    candidate.outputType = result.outputType;
    candidate.provenance = provenance;
    candidate.error = undefined;
    candidate.completedAt = result.createdAt || new Date().toISOString();
    const session = AiSessionService.getSession(project, candidate.sessionId);
    if (session) {
      if (!session.activeCandidateId) session.activeCandidateId = candidate.id;
      session.updatedAt = candidate.completedAt;
    }
    refreshTurnStatus(project, candidate.turnId);
    return candidate;
  }

  static failCandidate(project: ProjectSnapshot, candidateId: string, error: { code: string; message: string; retryable: boolean }): AiCandidate | undefined {
    const candidate = AiCandidateService.getCandidate(project, candidateId);
    if (!candidate || candidate.status === 'cancelled' || candidate.status === 'adopted') return candidate;
    candidate.status = 'failed';
    candidate.error = error;
    candidate.completedAt = new Date().toISOString();
    const session = AiSessionService.getSession(project, candidate.sessionId);
    if (session) session.updatedAt = candidate.completedAt;
    refreshTurnStatus(project, candidate.turnId);
    return candidate;
  }

  static cancelCandidate(project: ProjectSnapshot, candidateId: string): AiCandidate | undefined {
    const candidate = AiCandidateService.getCandidate(project, candidateId);
    if (!candidate) return undefined;
    if (candidate.status === 'completed' || candidate.status === 'adopted') return candidate;
    candidate.status = 'cancelled';
    candidate.error = { code: 'cancelled', message: '生成已取消。', retryable: true };
    candidate.completedAt = new Date().toISOString();
    const session = AiSessionService.getSession(project, candidate.sessionId);
    if (session) session.updatedAt = candidate.completedAt;
    refreshTurnStatus(project, candidate.turnId);
    return candidate;
  }

  static setCandidateArtworkSource(project: ProjectSnapshot, candidateId: string, artworkSourceId: string): void {
    const candidate = AiCandidateService.getCandidate(project, candidateId);
    if (!candidate) return;
    candidate.status = 'adopted';
    candidate.adoptedAt = new Date().toISOString();
    candidate.artworkSourceId = artworkSourceId;
    const session = AiSessionService.getSession(project, candidate.sessionId);
    if (session) {
      session.activeCandidateId = candidate.id;
      session.updatedAt = candidate.adoptedAt;
    }
  }

  /**
   * Mutate a project draft: adopt a completed candidate as a formal Artwork Source.
   * Raster sources keep the untouched image asset and must be traced before objects exist;
   * SVG sources can be parsed immediately by the caller using the returned asset.
   */
  static adoptCandidate(
    project: ProjectSnapshot,
    candidateId: string,
  ): { sourceRecord: ArtworkSourceRecord; asset: Asset; candidate: AiCandidate; created: boolean } {
    const candidate = AiCandidateService.getCandidate(project, candidateId);
    if (!candidate) throw new Error('候选不存在。');
    if (candidate.outputAssetIds.length === 0) throw new Error('候选尚未生成完成，不能采用。');
    if (candidate.status !== 'completed' && candidate.status !== 'adopted') {
      throw new Error('只有已完成的候选可以采为素材。');
    }
    const asset = project.design.assets[candidate.outputAssetIds[0]!];
    if (!asset || !asset.dataBase64) throw new Error('候选输出 Asset 缺失。');
    const catalog = project.design.artworkCatalog ?? createEmptyArtworkCatalog();
    const existing = candidate.artworkSourceId
      ? catalog.sources.find((source) => source.id === candidate.artworkSourceId)
      : undefined;
    if (existing) {
      return { sourceRecord: existing, asset, candidate, created: false };
    }
    const now = new Date().toISOString();
    const description = candidate.requestSnapshot.instruction ?? candidate.prompt;
    const sourceRecord: ArtworkSourceRecord = {
      id: newId('src'),
      name: `AI ${description.slice(0, 20)}${description.length > 20 ? '…' : ''}`,
      kind: 'ai',
      role: 'production',
      status: 'ready',
      createdAt: now,
      updatedAt: now,
      candidateDigest: candidate.provenance?.requestDigest ?? aiRequestDigest(candidate.requestSnapshot),
      adopted: null,
      ...(candidate.provenance?.promptHash ? { promptHash: candidate.provenance.promptHash } : {}),
      provider: candidate.providerId,
      model: candidate.modelId,
      ...(asset.fileName ? { fileName: asset.fileName } : {}),
      aiCandidateId: candidate.id,
      candidateAssetId: asset.id,
      candidateOutputType: candidate.outputType === 'svg' ? 'svg' : 'raster',
    };
    project.design.artworkCatalog = upsertArtworkSourceRecord(catalog, sourceRecord);
    AiCandidateService.setCandidateArtworkSource(project, candidate.id, sourceRecord.id);
    return { sourceRecord, asset, candidate, created: true };
  }
}
