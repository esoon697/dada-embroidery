import type { AiCandidate, ProjectSnapshot } from '@aemb/core';
import { AiSessionService } from '../application/AiSessionService';
import type { AiJobSnapshot } from '../application/AiJobCoordinator';

export function assetUrl(project: ProjectSnapshot, assetId?: string) {
  const asset = assetId && project.design.assets[assetId];
  return asset && asset.dataBase64 ? 'data:' + asset.mime + ';base64,' + asset.dataBase64 : null;
}

export function aiHistory(project: ProjectSnapshot) {
  const workspace = project.aiWorkspace;
  const active = AiSessionService.activeSession(project);
  const candidates = workspace?.candidates.filter(candidate => candidate.sessionId === active?.id) ?? [];
  const byId = new Map(candidates.map((candidate, i) => [candidate.id, { candidate, number: i + 1 }]));
  const version = (id?: string) => id ? byId.get(id)?.number ?? 0 : 0;
  const saved = (workspace?.turns ?? []).filter(turn => turn.sessionId === active?.id).sort((a, b) => a.index - b.index);
  // A legacy session can contain loose versions alongside newly created turns.
  const listed = new Set(saved.flatMap(turn => turn.candidateIds));
  const legacy = candidates.filter(candidate => !listed.has(candidate.id)).map(candidate => ({
    id: candidate.id, candidateIds: [candidate.id], intent: candidate.requestSnapshot.intent,
    instruction: candidate.requestSnapshot.instruction ?? candidate.prompt,
    baseAssetId: candidate.baseAssetId ?? candidate.requestSnapshot.baseAssetId,
    baseCandidateId: candidate.parentCandidateId,
  }));
  const turns = [...legacy, ...saved].reverse().map(turn => ({
    ...turn, versions: turn.candidateIds.flatMap(id => byId.get(id) ?? []),
  }));
  return { active, candidates, turns, byId, version };
}

/** The coordinator drops completed jobs. Count outcomes from the persisted turn, even in a different conversation. */
export function runningBatch(project: ProjectSnapshot, jobs: AiJobSnapshot[]) {
  const job = jobs.find(item => item.projectId === project.manifest.id && (item.status === 'queued' || item.status === 'running'));
  if (!job) return;
  const workspace = project.aiWorkspace;
  const first = workspace?.candidates.find(candidate => candidate.id === job.candidateId);
  const batch = first?.turnId ? workspace!.candidates.filter(candidate => candidate.turnId === first.turnId) : [];
  const done = batch.filter(candidate => candidate.status !== 'queued' && candidate.status !== 'generating');
  return {
    sessionId: job.sessionId, title: workspace?.sessions.find(session => session.id === job.sessionId)?.title,
    total: batch.length || 1, finished: done.length,
    failed: done.filter(candidate => candidate.status === 'failed').length,
    editing: !!first?.baseAssetId,
  };
}

export function versionError(candidate: AiCandidate) {
  if (candidate.status === 'cancelled') return '已取消生成';
  return candidate.error?.message || '未能生成图片，请检查设置或调整描述。';
}

export function previewCounts({ stitches, colorBlocks }: Pick<ProjectSnapshot, 'stitches' | 'colorBlocks'>) {
  let needles = 0;
  let index = 0;
  const colors = new Set<string>();
  for (let i = 0; i < stitches.length; i++) {
    if (stitches[i]!.kind !== 'normal') continue;
    needles++;
    while (colorBlocks[index] && colorBlocks[index]!.endStitch < i) index++;
    const block = colorBlocks[index];
    if (block && block.startStitch <= i) colors.add(block.threadColorId);
  }
  return { needles, colors: colors.size };
}
