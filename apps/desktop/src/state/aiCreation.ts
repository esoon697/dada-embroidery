import { objectArea, ringsPerimeter, computeStitchMetrics, trimsOutlastSewing, type AiCandidate, type ProjectSnapshot } from '@aemb/core';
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
  let trims = 0;
  let changes = 0;
  let index = 0;
  const colors = new Set<string>();
  for (let i = 0; i < stitches.length; i++) {
    if (stitches[i]!.kind === 'trim') trims++;
    if (stitches[i]!.kind === 'color-change') changes++;
    if (stitches[i]!.kind !== 'normal') continue;
    needles++;
    while (colorBlocks[index] && colorBlocks[index]!.endStitch < i) index++;
    const block = colorBlocks[index];
    if (block && block.startStitch <= i) colors.add(block.threadColorId);
  }
  return { needles, colors: colors.size, trims, changes };
}

/** Quick on-canvas production indicators, before the full export checks. */
export function previewRisks(project: ProjectSnapshot) {
  const metrics = computeStitchMetrics(project.stitches, project.colorBlocks);
  const paths = new Map(project.design.objects.map(o => [o.id,o]));
  const length = new Map<string,number>();
  for (let i=1;i<project.stitches.length;i++) {
    const stitch=project.stitches[i]!, prev=project.stitches[i-1]!;
    if (stitch.kind!=='normal' || stitch.role==='underlay' || !stitch.sourceObjectId) continue;
    const id=stitch.sourceObjectId;
    length.set(id,(length.get(id)??0)+Math.hypot(stitch.x-prev.x,stitch.y-prev.y));
  }
  let narrow=0, sparse=0, missing=0;
  for (const object of project.embroidery.objects) {
    const path=paths.get(object.designObjectId);
    if (!path || !path.visible || path.type!=='path' || !path.sourceRef.rasterRecipe) continue;
    if (!length.has(path.id)) { missing++; continue; }
    if (!['fill','tatami'].includes(object.stitchType)) continue;
    const area=objectArea(path);
    if (area>0 && 2*area/ringsPerimeter(path.rings)<0.8) narrow++;
    if (area>=0.5 && length.get(path.id)!*object.parameters.densityMm < area*0.45) sparse++;
  }
  const fragmented = trimsOutlastSewing(metrics) && project.design.objects.some(o => o.sourceRef.rasterRecipe);
  const bent=project.embroidery.objects.some(o=>o.parameters.flowBendDeg && (o.stitchType==='fill' || o.stitchType==='tatami'));
  const risks = [
    fragmented && '预计剪线比缝制更耗时，建议减少颜色或细节',
    bent && '已启用弯曲填针，请核对转折短针与剪线',
    missing && missing+' 区无针迹', narrow && narrow+' 区过窄', sparse && sparse+' 区覆盖偏低',
  ].filter(Boolean);
  return {minutes:Math.ceil(metrics.estimatedSeconds/60), warning:risks.join(' · ')};
}
