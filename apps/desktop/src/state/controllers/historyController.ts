import { useCallback, useMemo } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { ProjectSnapshot } from '@aemb/core';
import {
  MAX_HISTORY_VERSIONS,
  cloneProjectLight,
  createLightweightSnapshot,
  createProjectVersion,
  restoreLightweightSnapshot,
} from '../../application/index';
import { reconcileSourcesWithProject } from '../artworkState';
import type { WorkspaceControllerContext, WorkspaceCommitOptions } from '../workspaceControllerContext';
import type { Snapshot, WorkspaceInternalState } from '../workspaceController';

export const MAX_PROJECT_VERSIONS = MAX_HISTORY_VERSIONS;

/** Lightweight undo snapshot: structure + asset refs, no base64 payload or versions. */
export function snapshotOfState(
  state: Pick<WorkspaceInternalState, 'project' | 'quality' | 'run' | 'warnings' | 'validation'>,
): Snapshot {
  return {
    project: createLightweightSnapshot(state.project),
    quality: state.quality,
    run: state.run,
    warnings: [...state.warnings],
    validation: [...state.validation],
  };
}

/** Append a project version using the single HistoryService implementation. */
export function pushProjectVersion(project: ProjectSnapshot, label: string, now?: string): void {
  const version = createProjectVersion({ project, label, now });
  project.versions = [...(project.versions ?? []), version].slice(-MAX_PROJECT_VERSIONS);
}

/** Ensure a newly created/opened project has an initial version. */
export function ensureProjectVersion(project: ProjectSnapshot, label: string, now?: string): ProjectSnapshot {
  if (project.versions && project.versions.length > 0) return project;
  return {
    ...project,
    versions: [createProjectVersion({ project, label, now })],
  };
}

type HistoryHookInput = {
  stateRef: MutableRefObject<WorkspaceInternalState>;
  setState: Dispatch<SetStateAction<WorkspaceInternalState>>;
};

/**
 * Unified history entry for every domain controller: commit(), undo(), redo()
 * and version writes all flow through this hook. No other controller owns
 * past/future stacks or project.versions.
 */
export function useHistoryController({ stateRef, setState }: HistoryHookInput): WorkspaceControllerContext['history'] {
  const snapshotOf = useCallback((state: WorkspaceInternalState): Snapshot => snapshotOfState(state), []);

  const pushVersion = useCallback((project: ProjectSnapshot, label: string): void => {
    pushProjectVersion(project, label);
  }, []);

  const ensureInitialVersion = useCallback((project: ProjectSnapshot, label: string): ProjectSnapshot => {
    return ensureProjectVersion(project, label);
  }, []);

  const commit = useCallback(
    (mutate: (draft: ProjectSnapshot) => void, options: WorkspaceCommitOptions = {}): void => {
      setState((prev) => {
        const history = options.history ?? true;
        const draft = cloneProjectLight(prev.project);
        mutate(draft);
        // Revision is for display/audit; freshness is always derived from inputDigest.
        draft.design.revision = (draft.design.revision ?? 0) + 1;
        pushProjectVersion(draft, options.label ?? '编辑');
        draft.design.metadata.modifiedAt = new Date().toISOString();
        const snapshot = history ? snapshotOfState(prev) : null;
        const nextSelection = options.selection === undefined ? prev.selectedId : options.selection;
        return {
          ...prev,
          project: draft,
          past: snapshot ? [...prev.past, snapshot].slice(-MAX_PROJECT_VERSIONS) : prev.past,
          future: history ? [] : prev.future,
          dirty: true,
          selectedId: nextSelection,
          selectedIds:
            options.selection === undefined ? prev.selectedIds : nextSelection ? [nextSelection] : [],
        };
      });
    },
    [setState],
  );

  const undo = useCallback((): void => {
    setState((prev) => {
      const previous = prev.past[prev.past.length - 1];
      if (!previous) return prev;
      const currentSnapshot = snapshotOfState(prev);
      const { project: restored } = restoreLightweightSnapshot(
        previous.project,
        prev.project.design.assets,
        { keepVersionsFrom: prev.project.versions },
      );
      pushProjectVersion(restored, '撤销');
      // Freshness is never written here: planStatus derives from inputDigest, so
      // undoing back to the planned input naturally restores fresh and redoing
      // stales it again.
      return {
        ...prev,
        past: prev.past.slice(0, -1),
        future: [currentSnapshot, ...prev.future].slice(0, MAX_PROJECT_VERSIONS),
        project: restored,
        artworkSources: reconcileSourcesWithProject(prev.artworkSources, restored),
        lastAdoption: null,
        quality: previous.quality,
        run: previous.run,
        warnings: previous.warnings,
        validation: previous.validation,
        dirty: true,
        selectedId: previous.project.design.objects.some((item) => item.id === prev.selectedId)
          ? prev.selectedId
          : null,
        selectedIds: prev.selectedIds.filter((id) =>
          previous.project.design.objects.some((item) => item.id === id),
        ),
        selectedStitchIds: [],
      };
    });
  }, [setState]);

  const redo = useCallback((): void => {
    setState((prev) => {
      const next = prev.future[0];
      if (!next) return prev;
      const currentSnapshot = snapshotOfState(prev);
      const { project: restored } = restoreLightweightSnapshot(next.project, prev.project.design.assets, {
        keepVersionsFrom: prev.project.versions,
      });
      pushProjectVersion(restored, '重做');
      return {
        ...prev,
        past: [...prev.past, currentSnapshot],
        future: prev.future.slice(1),
        project: restored,
        artworkSources: reconcileSourcesWithProject(prev.artworkSources, restored),
        lastAdoption: null,
        quality: next.quality,
        run: next.run,
        warnings: next.warnings,
        validation: next.validation,
        dirty: true,
        selectedId: next.project.design.objects.some((item) => item.id === prev.selectedId) ? prev.selectedId : null,
        selectedIds: prev.selectedIds.filter((id) =>
          next.project.design.objects.some((item) => item.id === id),
        ),
        selectedStitchIds: [],
      };
    });
  }, [setState]);

  return useMemo(
    () => ({ snapshotOf, pushVersion, ensureInitialVersion, commit, undo, redo }),
    [snapshotOf, pushVersion, ensureInitialVersion, commit, undo, redo],
  );
}
