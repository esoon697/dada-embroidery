import type { ProjectSnapshot } from '@aemb/core';
import { candidateDigestOf, importSvgDesign, machinePreviewSvgForProject, orphanMachineSourceRecords } from '../application/index';
import {
  DEFAULT_TRACE_OPTIONS,
  aiPreviewDataUrl,
  newArtworkCandidateId,
  type ArtworkSource,
} from './artworkTypes';
import { base64ToUtf8 } from '../application/ai/base64';

/**
 * Keep live source adoption badges aligned with the objects that still exist
 * after undo/redo or project restore.
 */
export function reconcileSourcesWithProject(sources: ArtworkSource[], project: ProjectSnapshot): ArtworkSource[] {
  const linked = new Map<string, string[]>();
  for (const object of project.design.objects) {
    const sourceId = object.sourceRef.artworkSourceId;
    if (!sourceId) continue;
    const list = linked.get(sourceId) ?? [];
    list.push(object.id);
    linked.set(sourceId, list);
  }
  return sources.map((source) => {
    const objectIds = linked.get(source.id) ?? [];
    if (objectIds.length === 0) {
      return source.adopted ? { ...source, adopted: null } : source;
    }
    if (!source.adopted) {
      return {
        ...source,
        adopted: {
          revisionId: `recovered:${source.id}`,
          revision: project.design.revision,
          objectIds,
          candidateDigest: source.candidate?.digest ?? '',
          adoptedAt: source.updatedAt,
        },
      };
    }
    const existing = new Set(objectIds);
    const kept = source.adopted.objectIds.filter((id) => existing.has(id));
    if (kept.length === source.adopted.objectIds.length) return source;
    return kept.length === 0
      ? { ...source, adopted: null }
      : { ...source, adopted: { ...source.adopted, objectIds: kept } };
  });
}

/** Restore artwork source metadata from design.artworkCatalog after open/recovery. */
export function hydrateSourcesFromCatalog(project: ProjectSnapshot): ArtworkSource[] {
  const records = project.design.artworkCatalog?.sources ?? [];
  const sources: ArtworkSource[] = records.map((record) => {
    const machinePreviewSvg = record.machineDocumentId
      ? machinePreviewSvgForProject(project, record.machineDocumentId)
      : undefined;
    const aiAsset = record.candidateAssetId ? project.design.assets[record.candidateAssetId] : undefined;
    let aiCandidate: ArtworkSource['candidate'] = null;
    let aiImage: ArtworkSource['image'];
    if ((record.kind === 'ai' || record.kind === 'image' || record.kind === 'svg') && aiAsset?.dataBase64) {
      if (record.candidateOutputType === 'raster' || !record.candidateOutputType) {
        if (!aiAsset.mime.includes('svg')) {
          aiImage = {
            fileName: aiAsset.fileName ?? record.fileName ?? `${record.id}.png`,
            mime: aiAsset.mime,
            dataBase64: aiAsset.dataBase64,
            widthPx: aiAsset.widthPx,
            heightPx: aiAsset.heightPx,
          };
        }
      }
      if (record.candidateOutputType === 'svg' || aiAsset.mime.includes('svg')) {
        try {
          const svgText = base64ToUtf8(aiAsset.dataBase64);
          const imported = importSvgDesign({
            text: svgText,
            fileName: aiAsset.fileName ?? `${record.id}.svg`,
            canvasWidthMm: project.design.canvas.widthMm,
            canvasHeightMm: project.design.canvas.heightMm,
          });
          aiCandidate = {
            id: newArtworkCandidateId(),
            kind: record.kind==='svg'?'svg':'ai-svg',
            svgText,
            objects: imported.objects,
            palette: [...new Set(imported.objects.map((object) => object.fillColor.toUpperCase()))],
            warnings: imported.warnings,
            digest: record.kind==='svg' && record.candidateDigest ? record.candidateDigest :
              candidateDigestOf(imported.objects, record.aiCandidateId ?? record.id),
            createdAt: record.updatedAt,
            asset: aiAsset,
            previewSvg: svgText,
            previewDataUrl: aiPreviewDataUrl(svgText),
            providerLabel: aiAsset.provenance?.synthetic === 'true' ? 'Mock 演示' : record.model ?? record.provider ?? 'AI',
            synthetic: aiAsset.provenance?.synthetic === 'true',
          };
        } catch {
          // Keep the record; the original asset remains available for re-adoption.
        }
      }
    }
    return {
      id: record.id,
      name: record.name,
      kind: record.kind,
      role: record.role,
      status: record.status === 'error' ? 'error' : 'ready',
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      sourceRevisionId: `${record.id}_r${record.adopted?.revision ?? 0}`,
      candidate: aiCandidate,
      adopted: record.adopted ?? null,
      ...(aiImage ? { image: aiImage, traceOptions: record.traceOptions
        ? { ...record.traceOptions, mode: record.traceOptions.mode ?? 'legacy' }
        : DEFAULT_TRACE_OPTIONS } : {}),
      promptHash: record.promptHash,
      provider: record.provider,
      model: record.model,
      fileName: record.fileName,
      ...(record.machineDocumentId ? { machineDocumentId: record.machineDocumentId } : {}),
      ...(record.sourceAssetId ? { sourceAssetId: record.sourceAssetId } : {}),
      ...(record.aiCandidateId ? { aiCandidateId: record.aiCandidateId } : {}),
      ...(record.candidateAssetId ? { candidateAssetId: record.candidateAssetId } : {}),
      ...(record.candidateOutputType ? { candidateOutputType: record.candidateOutputType } : {}),
      ...(machinePreviewSvg ? { machinePreviewSvg } : {}),
    };
  });
  // Raw machine documents are project-owned and survive removal of a source
  // record. Re-expose orphaned documents as raw-only sources after reopening.
  const referencedDocumentIds = records
    .map((record) => record.machineDocumentId)
    .filter((id): id is string => typeof id === 'string');
  for (const record of orphanMachineSourceRecords(project, referencedDocumentIds)) {
    const machinePreviewSvg = record.machineDocumentId
      ? machinePreviewSvgForProject(project, record.machineDocumentId)
      : undefined;
    sources.push({
      id: record.id,
      name: record.name,
      kind: record.kind,
      role: record.role,
      status: 'ready',
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      sourceRevisionId: `${record.id}_r0`,
      candidate: null,
      adopted: null,
      fileName: record.fileName,
      ...(record.machineDocumentId ? { machineDocumentId: record.machineDocumentId } : {}),
      ...(record.sourceAssetId ? { sourceAssetId: record.sourceAssetId } : {}),
      ...(machinePreviewSvg ? { machinePreviewSvg } : {}),
    });
  }
  return sources;
}
