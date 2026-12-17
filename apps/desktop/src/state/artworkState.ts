import type { ProjectSnapshot } from '@aemb/core';
import { machinePreviewSvgForProject, orphanMachineSourceRecords } from '../application/index';
import type { ArtworkSource } from './artworkTypes';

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
    return {
      id: record.id,
      name: record.name,
      kind: record.kind,
      role: record.role,
      status: record.status === 'error' ? 'error' : 'ready',
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      sourceRevisionId: `${record.id}_r${record.adopted?.revision ?? 0}`,
      candidate: null,
      adopted: record.adopted ?? null,
      promptHash: record.promptHash,
      provider: record.provider,
      model: record.model,
      fileName: record.fileName,
      ...(record.machineDocumentId ? { machineDocumentId: record.machineDocumentId } : {}),
      ...(record.sourceAssetId ? { sourceAssetId: record.sourceAssetId } : {}),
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
