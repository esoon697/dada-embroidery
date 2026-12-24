import {
  createAsset,
  type AiGenerationOutput,
  type AiReferenceAsset,
  type Asset,
  type ProjectSnapshot,
} from '@aemb/core';

export type AiOutputAssetMeta = {
  sessionId: string;
  candidateId: string;
  providerId: string;
  modelId: string;
  synthetic: boolean;
  role?: 'ai-output';
};

/** Create (or reuse by content hash) an AI output Asset inside the single project asset store. */
export function createOrReuseAiOutputAsset(
  project: ProjectSnapshot,
  output: AiGenerationOutput,
  meta: AiOutputAssetMeta,
): { asset: Asset; reused: boolean } {
  const candidate = createAsset({
    kind: 'ai-image',
    mime: output.mime,
    dataBase64: output.dataBase64,
    widthPx: Math.max(1, Math.round(output.widthPx || 1)),
    heightPx: Math.max(1, Math.round(output.heightPx || 1)),
    fileName: output.fileName,
    provenance: {
      role: meta.role ?? 'ai-output',
      sessionId: meta.sessionId,
      candidateId: meta.candidateId,
      providerId: meta.providerId,
      modelId: meta.modelId,
      synthetic: String(meta.synthetic),
    },
  });
  const existing = Object.values(project.design.assets).find(
    (asset) =>
      asset.kind === 'ai-image' &&
      asset.mime === candidate.mime &&
      asset.contentHash === candidate.contentHash,
  );
  if (existing) return { asset: existing, reused: true };
  return { asset: candidate, reused: false };
}

/** Resolve candidate reference asset ids into provider-ready payloads. */
export function resolveAiReferenceAssets(project: ProjectSnapshot, assetIds: readonly string[]): AiReferenceAsset[] {
  const refs: AiReferenceAsset[] = [];
  for (const assetId of [...new Set(assetIds)]) {
    const asset = project.design.assets[assetId];
    if (!asset) throw new Error(`参考素材不存在：${assetId}`);
    if (!asset.dataBase64) throw new Error(`参考素材缺少图片数据：${assetId}`);
    if (!/^(image\/(png|jpe?g|webp|svg\+xml|bmp))$/i.test(asset.mime)) {
      throw new Error(`参考素材类型不支持：${asset.mime}`);
    }
    refs.push({
      assetId: asset.id,
      mime: asset.mime,
      dataBase64: asset.dataBase64,
      ...(asset.fileName ? { fileName: asset.fileName } : {}),
    });
  }
  return refs;
}

/** True when an asset is still referenced by project objects, candidates, catalog or machine docs. */
export function isAssetReferenced(project: ProjectSnapshot, assetId: string, ignore?: { candidateId?: string }): boolean {
  if (project.aiWorkspace) {
    for (const candidate of project.aiWorkspace.candidates) {
      if (candidate.id === ignore?.candidateId) continue;
      if (candidate.outputAssetIds.includes(assetId)) return true;
      if (candidate.requestSnapshot.referenceAssetIds.includes(assetId)) return true;
      if (candidate.requestSnapshot.baseAssetId === assetId || candidate.baseAssetId === assetId) return true;
      if (candidate.requestSnapshot.maskAssetId === assetId) return true;
    }
    for (const turn of project.aiWorkspace.turns ?? []) {
      if (turn.baseAssetId === assetId || turn.maskAssetId === assetId || turn.referenceAssetIds.includes(assetId)) return true;
    }
  }
  for (const object of project.design.objects) {
    if (object.type === 'image' && object.assetId === assetId) return true;
    const ref = object.sourceRef;
    if (ref && 'assetId' in ref && ref.assetId === assetId) return true;
  }
  const catalog = project.design.artworkCatalog;
  if (catalog) {
    for (const source of catalog.sources) {
      if (source.sourceAssetId === assetId || source.candidateAssetId === assetId) return true;
    }
  }
  for (const doc of Object.values(project.machineDocuments ?? {})) {
    if (doc.sourceAssetId === assetId) return true;
  }
  return false;
}

/** Delete only unreferenced candidate output assets. Shared/referenced assets are always kept. */
export function deleteUnreferencedCandidateAssets(
  project: ProjectSnapshot,
  candidateId: string,
  candidateOutputAssetIds: readonly string[],
  remainingCandidateIds: readonly string[],
): string[] {
  const remaining = new Set(remainingCandidateIds);
  const removed: string[] = [];
  for (const assetId of candidateOutputAssetIds) {
    if (isAssetReferenced(project, assetId)) continue;
    // Also keep assets referenced by a candidate that remains.
    const referencedByRemaining = project.aiWorkspace?.candidates.some(
      (candidate) => remaining.has(candidate.id) && candidate.outputAssetIds.includes(assetId),
    );
    if (referencedByRemaining) continue;
    delete project.design.assets[assetId];
    removed.push(assetId);
  }
  return removed;
}
