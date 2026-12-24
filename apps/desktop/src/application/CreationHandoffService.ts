import type { ProjectSnapshot } from '@aemb/core';
import type { ArtworkSource } from '../state/artworkTypes';
import { previewArtworkCommit, type ArtworkCommitPreview } from './ArtworkCommitService';

export function hasSourceObjects(project: ProjectSnapshot, source: ArtworkSource): boolean {
  const legacyIds = new Set(source.adopted?.objectIds);
  return project.design.objects.some(object => object.sourceRef.artworkSourceId === source.id ||
    (!object.sourceRef.artworkSourceId && legacyIds.has(object.id)));
}

export type CreationHandoffMode = 'append' | 'update' | 'replace';

export type CreationHandoffPlan = {
  mode: CreationHandoffMode;
  preview: ArtworkCommitPreview;
  requiresConfirmation: boolean;
};

/**
 * Shared handoff decision for AI versions and import drafts. The actual commit
 * still runs through the artwork controller so history and source records stay
 * in one place.
 */
export function planCreationHandoff(
  project: ProjectSnapshot,
  source: ArtworkSource,
  requestedMode?: CreationHandoffMode,
): CreationHandoffPlan | null {
  if (!source.candidate || source.candidate.objects.length === 0) return null;
  const mode: CreationHandoffMode = requestedMode ?? (hasSourceObjects(project, source) ? 'update' : 'append');
  const preview = previewArtworkCommit(project, {
    sourceId: source.id,
    objects: source.candidate.objects,
    mode,
    adoptedIdsFallback: source.adopted?.objectIds,
  });
  return { mode, preview, requiresConfirmation: preview.lockedAffected > 0 || preview.requiresManualConfirmation || !!preview.pairing };
}
