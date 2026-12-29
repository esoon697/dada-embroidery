import {
  candidateDescendantIds,
  createAiSessionRecord,
  emptyAiWorkspace,
  interruptPendingAiCandidates,
  newId,
  type AiCandidate,
  type AiSession,
  type AiSessionMessage,
  type AiWorkspaceState,
  type ProjectSnapshot,
} from '@aemb/core';
import { deleteUnreferencedCandidateAssets } from './AiAssetService';

export class AiSessionService {
  /** Mutate a project draft to ensure aiWorkspace exists. */
  static ensureWorkspace(project: ProjectSnapshot): AiWorkspaceState {
    if (!project.aiWorkspace) {
      project.aiWorkspace = emptyAiWorkspace();
    }
    if (!Array.isArray(project.aiWorkspace.turns)) project.aiWorkspace.turns = [];
    return project.aiWorkspace;
  }

  /** Mutate a project draft: create a new active session and make it active. */
  static createSession(project: ProjectSnapshot, title?: string): AiSession {
    const workspace = AiSessionService.ensureWorkspace(project);
    const session = createAiSessionRecord({ projectId: project.manifest.id, title });
    workspace.sessions.push(session);
    workspace.activeSessionId = session.id;
    return session;
  }

  static getSession(project: ProjectSnapshot, sessionId: string): AiSession | undefined {
    return project.aiWorkspace?.sessions.find((session) => session.id === sessionId);
  }

  static activeSession(project: ProjectSnapshot): AiSession | undefined {
    const workspace = project.aiWorkspace;
    if (!workspace) return undefined;
    return (
      workspace.sessions.find((session) => session.id === workspace.activeSessionId) ??
      workspace.sessions.find((session) => session.status === 'active') ??
      workspace.sessions[workspace.sessions.length - 1]
    );
  }

  static setActiveSession(project: ProjectSnapshot, sessionId: string): void {
    const workspace = AiSessionService.ensureWorkspace(project);
    if (!workspace.sessions.some((session) => session.id === sessionId)) throw new Error('AI 会话不存在。');
    workspace.activeSessionId = sessionId;
  }

  /** Old projects may point at a failed, interrupted or missing first result. */
  static previewCandidate(project: ProjectSnapshot, session: AiSession, preferred = session.activeCandidateId): AiCandidate | undefined {
    let latest: AiCandidate | undefined;
    for (const candidate of project.aiWorkspace?.candidates ?? []) {
      if (candidate.sessionId !== session.id || (candidate.status !== 'completed' && candidate.status !== 'adopted')) continue;
      const assetId = candidate.outputAssetIds[0];
      if (!assetId || !project.design.assets[assetId]?.dataBase64) continue;
      if (candidate.id === preferred) return candidate;
      latest = candidate;
    }
    return latest;
  }

  static appendMessage(project: ProjectSnapshot, sessionId: string, message: Omit<AiSessionMessage, 'id' | 'createdAt'> & { id?: string; createdAt?: string }): void {
    const session = AiSessionService.getSession(project, sessionId);
    if (!session) return;
    const entry: AiSessionMessage = {
      id: message.id ?? newId('msg'),
      role: message.role,
      text: message.text,
      createdAt: message.createdAt ?? new Date().toISOString(),
      ...(message.candidateIds && message.candidateIds.length > 0 ? { candidateIds: [...message.candidateIds] } : {}),
    };
    session.messages = [...(session.messages ?? []), entry].slice(-80);
    session.updatedAt = entry.createdAt;
  }

  static archiveSession(project: ProjectSnapshot, sessionId: string): void {
    const session = AiSessionService.getSession(project, sessionId);
    if (!session) return;
    session.status = 'archived';
    session.updatedAt = new Date().toISOString();
    const workspace = project.aiWorkspace!;
    if (workspace.activeSessionId === sessionId) {
      const next = workspace.sessions.find((item) => item.status === 'active');
      workspace.activeSessionId = next?.id;
    }
  }

  /** Mark queued/generating candidates failed after reload (never resume fake work). */
  static hydrateProject(project: ProjectSnapshot): string[] {
    if (!project.aiWorkspace) return [];
    const result = interruptPendingAiCandidates(project.aiWorkspace);
    if (result.interruptedIds.length > 0) project.aiWorkspace = result.workspace;
    const active = AiSessionService.activeSession(project);
    if (active) active.activeCandidateId = AiSessionService.previewCandidate(project, active)?.id;
    return result.interruptedIds;
  }

  /**
   * Delete a session and its candidate subtree. Candidate output assets are removed
   * only when no remaining candidate/object/catalog/machine document references them.
   */
  static deleteSession(project: ProjectSnapshot, sessionId: string): { removedCandidateIds: string[]; removedAssetIds: string[] } {
    const workspace = AiSessionService.ensureWorkspace(project);
    const session = workspace.sessions.find((item) => item.id === sessionId);
    if (!session) return { removedCandidateIds: [], removedAssetIds: [] };
    const candidates = workspace.candidates.filter((candidate) => candidate.sessionId === sessionId);
    const removedCandidateIds = candidates.map((candidate) => candidate.id);
    const removedSet = new Set(removedCandidateIds);
    workspace.sessions = workspace.sessions.filter((item) => item.id !== sessionId);
    workspace.candidates = workspace.candidates.filter((candidate) => candidate.sessionId !== sessionId);
    workspace.turns = (workspace.turns ?? []).filter((turn) => turn.sessionId !== sessionId);
    if (workspace.activeSessionId === sessionId) {
      workspace.activeSessionId = workspace.sessions.find((item) => item.status === 'active')?.id ?? workspace.sessions[0]?.id;
    }
    const removedAssetIds: string[] = [];
    const remainingCandidateIds = workspace.candidates.map((candidate) => candidate.id);
    for (const candidate of candidates) {
      for (const assetId of candidate.outputAssetIds) {
        if (removedSet.has(candidate.id)) {
          removedAssetIds.push(
            ...deleteUnreferencedCandidateAssets(project, candidate.id, [assetId], remainingCandidateIds),
          );
        }
      }
    }
    return { removedCandidateIds, removedAssetIds: [...new Set(removedAssetIds)] };
  }

  /**
   * Delete one candidate (and descendants) while keeping its asset if any other
   * project object/candidate/catalog record still references it.
   */
  static deleteCandidate(project: ProjectSnapshot, candidateId: string): { removedCandidateIds: string[]; removedAssetIds: string[] } {
    const workspace = AiSessionService.ensureWorkspace(project);
    const target = workspace.candidates.find((candidate) => candidate.id === candidateId);
    if (!target) return { removedCandidateIds: [], removedAssetIds: [] };
    const descendantIds = candidateDescendantIds(workspace.candidates, candidateId);
    const removeIds = new Set([candidateId, ...descendantIds]);
    const removedCandidates = workspace.candidates.filter((candidate) => removeIds.has(candidate.id));
    workspace.candidates = workspace.candidates.filter((candidate) => !removeIds.has(candidate.id));
    workspace.turns = (workspace.turns ?? [])
      .map((turn) => ({ ...turn, candidateIds: turn.candidateIds.filter((id) => !removeIds.has(id)) }))
      .filter((turn) => turn.candidateIds.length > 0);
    for (const session of workspace.sessions) {
      if (session.candidateIds.some((id) => removeIds.has(id))) {
        session.candidateIds = session.candidateIds.filter((id) => !removeIds.has(id));
        if (session.activeCandidateId && removeIds.has(session.activeCandidateId)) {
          session.activeCandidateId = AiSessionService.previewCandidate(project, session)?.id;
        }
        session.updatedAt = new Date().toISOString();
      }
    }
    const remainingCandidateIds = workspace.candidates.map((candidate) => candidate.id);
    const removedAssetIds: string[] = [];
    for (const candidate of removedCandidates) {
      for (const assetId of candidate.outputAssetIds) {
        removedAssetIds.push(...deleteUnreferencedCandidateAssets(project, candidate.id, [assetId], remainingCandidateIds));
      }
    }
    return { removedCandidateIds: [...removeIds], removedAssetIds: [...new Set(removedAssetIds)] };
  }
}
