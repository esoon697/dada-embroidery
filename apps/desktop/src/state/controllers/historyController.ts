import { useCallback, useMemo } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { ProjectSnapshot } from '@aemb/core';
import {
  MAX_HISTORY_VERSIONS,
  VerificationService,
  cloneProjectLight,
  createLightweightSnapshot,
  createProjectVersion,
  restoreLightweightSnapshot,
} from '../../application/index';
import { pruneSelection } from '../selectionSlice';
import { reconcileSourcesWithProject } from '../artworkState';
import type { WorkspaceControllerContext, WorkspaceCommitOptions } from '../workspaceControllerContext';
import type { Snapshot, WorkspaceInternalState } from '../workspaceController';

export const MAX_PROJECT_VERSIONS = MAX_HISTORY_VERSIONS;

/** Lightweight undo snapshot: structure + asset refs, no base64 payload or versions. */
export function snapshotOfState(
  state: Pick<WorkspaceInternalState, 'project' | 'quality' | 'run' | 'warnings' | 'validation'>,
): Snapshot {
  return {
    // Image jobs and conversations progress independently of canvas edits.
    project: createLightweightSnapshot({ ...state.project, aiWorkspace: undefined }),
    quality: state.quality,
    run: state.run,
    warnings: [...state.warnings],
    validation: [...state.validation],
  };
}

export function restoreCanvasSnapshot(snapshot: ProjectSnapshot, current: ProjectSnapshot): ProjectSnapshot {
  const { project } = restoreLightweightSnapshot(snapshot, current.design.assets, {
    keepVersionsFrom: current.versions, keepMachinesFrom: current.machineDocuments,
  });
  // Machine settings and files already written do not participate in canvas undo.
  if (current.runtime) {
    project.runtime = {
      ...(project.runtime ?? { schemaVersion: 2, run: null, quality: null, validation: [], warnings: [], plan: null }),
      selectedHoopId: current.runtime.selectedHoopId,
      machineName: current.runtime.machineName,
      exports: current.runtime.exports,
    };
    project.runtime.quality = VerificationService.reportForCurrentPlan(project);
    project.reports = current.reports;
  }
  project.sewOuts = current.sewOuts;
  project.aiWorkspace = structuredClone(current.aiWorkspace);
  reconcileCandidateAdoptions(project);
  return project;
}

/** Only adoption follows the restored design. Keep all other image job state live. */
export function reconcileCandidateAdoptions(project: ProjectSnapshot): void {
  if (!project.aiWorkspace) return;
  const sources = new Map(project.design.artworkCatalog?.sources.filter(source => source.aiCandidateId)
    .map(source => [source.aiCandidateId, source]));
  for (const candidate of project.aiWorkspace.candidates) {
    if (candidate.status !== 'adopted' && candidate.status !== 'completed') continue;
    const source = sources.get(candidate.id);
    if (source) {
      candidate.status = 'adopted';
      candidate.artworkSourceId = source.id;
      candidate.adoptedAt = source.adopted?.adoptedAt ?? source.createdAt;
    } else if (candidate.status === 'adopted') {
      candidate.status = 'completed';
      delete candidate.artworkSourceId;
      delete candidate.adoptedAt;
    }
  }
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
      const restored = restoreCanvasSnapshot(previous.project, prev.project);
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
        quality: restored.runtime?.quality ?? null,
        run: previous.run,
        warnings: previous.warnings,
        validation: previous.validation,
        dirty: true,
        ...pruneSelection(prev, restored),
        selectedStitchIds: [],
      };
    });
  }, [setState]);

  const redo = useCallback((): void => {
    setState((prev) => {
      const next = prev.future[0];
      if (!next) return prev;
      const currentSnapshot = snapshotOfState(prev);
      const restored = restoreCanvasSnapshot(next.project, prev.project);
      pushProjectVersion(restored, '重做');
      return {
        ...prev,
        past: [...prev.past, currentSnapshot],
        future: prev.future.slice(1),
        project: restored,
        artworkSources: reconcileSourcesWithProject(prev.artworkSources, restored),
        lastAdoption: null,
        quality: restored.runtime?.quality ?? null,
        run: next.run,
        warnings: next.warnings,
        validation: next.validation,
        dirty: true,
        ...pruneSelection(prev, restored),
        selectedStitchIds: [],
      };
    });
  }, [setState]);

  return useMemo(
    () => ({ snapshotOf, pushVersion, ensureInitialVersion, commit, undo, redo }),
    [snapshotOf, pushVersion, ensureInitialVersion, commit, undo, redo],
  );
}
