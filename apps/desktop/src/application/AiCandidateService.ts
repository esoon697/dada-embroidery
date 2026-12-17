import {
  aiRequestDigest,
  createAiCandidateRecord,
  createEmptyArtworkCatalog,
  newId,
  upsertArtworkSourceRecord,
  type AiCandidate,
  type AiGenerationMode,
  type AiGenerationResult,
  type AiProvenance,
  type AiSession,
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
  mode: AiGenerationMode;
  referenceAssetIds?: string[];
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
};

export class AiCandidateService {
  static getCandidate(project: ProjectSnapshot, candidateId: string): AiCandidate | undefined {
    return project.aiWorkspace?.candidates.find((candidate) => candidate.id === candidateId);
  }

  static deleteCandidate(project: ProjectSnapshot, candidateId: string): { removedCandidateIds: string[]; removedAssetIds: string[] } {
    return AiSessionService.deleteCandidate(project, candidateId);
  }

  /** Mutate a project draft: create a session (if needed) and N queued child candidates. */
  static createCandidates(
    project: ProjectSnapshot,
    input: CreateAiCandidatesInput,
  ): { session: AiSession; candidates: AiCandidate[] } {
    const prompt = input.prompt.trim();
    if (!prompt) throw new Error('请输入生成或修改要求。');
    const count = Math.max(1, Math.min(4, Math.round(input.count || 1)));
    let parent: AiCandidate | undefined;
    if (input.parentCandidateId) {
      parent = AiCandidateService.getCandidate(project, input.parentCandidateId);
      if (!parent) throw new Error('父候选不存在，可能已被删除。');
    }
    let session: AiSession | undefined;
    if (input.sessionId) session = AiSessionService.getSession(project, input.sessionId);
    if (!session && parent) session = AiSessionService.getSession(project, parent.sessionId);
    if (!session) {
      session = AiSessionService.createSession(project, input.title ?? `AI · ${prompt.slice(0, 18)}`);
    } else {
      AiSessionService.setActiveSession(project, session.id);
    }
    if (parent && parent.sessionId !== session.id) {
      throw new Error('父候选不属于当前 AI 会话。');
    }
    const workspace = AiSessionService.ensureWorkspace(project);
    const baseVariation = input.variation ?? (typeof input.seed === 'number' ? input.seed : 0);
    const candidates: AiCandidate[] = [];
    for (let index = 0; index < count; index += 1) {
      const candidate = createAiCandidateRecord({
        sessionId: session.id,
        projectId: project.manifest.id,
        parentCandidateId: parent?.id,
        requestSnapshot: {
          prompt,
          negativePrompt: input.negativePrompt,
          mode: input.mode,
          referenceAssetIds: input.referenceAssetIds ?? [],
          width: input.width,
          height: input.height,
          style: input.style,
          maxColors: input.maxColors,
          seed: input.seed,
          variation: baseVariation + index,
          providerId: input.providerId,
          modelId: input.modelId,
          providerParameters: input.providerParameters ?? {},
        },
      });
      workspace.candidates.push(candidate);
      session.candidateIds.push(candidate.id);
      candidates.push(candidate);
    }
    session.updatedAt = new Date().toISOString();
    if (!session.activeCandidateId) session.activeCandidateId = candidates[0]?.id;
    AiSessionService.appendMessage(project, session.id, {
      role: 'user',
      text: parent
        ? `基于候选 ${parent.id.slice(-6)} 继续修改：${prompt}`
        : prompt,
      candidateIds: candidates.map((candidate) => candidate.id),
    });
    return { session, candidates };
  }

  /** Create a new queued candidate reusing a failed/cancelled candidate's request snapshot. */
  static createRetryCandidate(project: ProjectSnapshot, candidateId: string): AiCandidate {
    const original = AiCandidateService.getCandidate(project, candidateId);
    if (!original) throw new Error('找不到要重试的候选。');
    const session = AiSessionService.getSession(project, original.sessionId);
    if (!session) throw new Error('候选所属的 AI 会话不存在。');
    const workspace = AiSessionService.ensureWorkspace(project);
    const candidate = createAiCandidateRecord({
      sessionId: original.sessionId,
      projectId: project.manifest.id,
      parentCandidateId: original.parentCandidateId,
      requestSnapshot: {
        ...original.requestSnapshot,
        providerId: original.providerId,
        modelId: original.modelId,
      },
    });
    workspace.candidates.push(candidate);
    session.candidateIds.push(candidate.id);
    session.activeCandidateId = candidate.id;
    session.updatedAt = candidate.createdAt;
    AiSessionService.appendMessage(project, session.id, {
      role: 'system',
      text: `重试候选 ${original.id.slice(-6)}：${original.prompt}`,
      candidateIds: [candidate.id],
    });
    return candidate;
  }

  static setCandidateGenerating(project: ProjectSnapshot, candidateId: string): void {
    const candidate = AiCandidateService.getCandidate(project, candidateId);
    if (!candidate || candidate.status === 'cancelled' || candidate.status === 'adopted') return;
    candidate.status = 'generating';
    candidate.error = undefined;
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
    const sourceRecord: ArtworkSourceRecord = {
      id: newId('src'),
      name: `AI ${candidate.prompt.slice(0, 20)}${candidate.prompt.length > 20 ? '…' : ''}`,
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
