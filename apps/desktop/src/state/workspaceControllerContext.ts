import type { ArtworkReviewOptions } from '../application/ArtworkCommitService';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { ProjectSnapshot } from '@aemb/core';
import type { DigitizeJobCoordinator, ProjectLifecycleService } from '../application/index';
import type { ArtworkSource } from './artworkTypes';
import type { WorkspaceHostPorts } from './workspacePorts';
import type { NoticeKind, Snapshot, WorkspaceInternalState } from './workspaceController';

export type WorkspaceCommitOptions = {
  history?: boolean;
  selection?: string | null;
  stitches?: boolean;
  label?: string;
};

export type CommitArtworkSource = (
  sourceId: string,
  mode: 'append' | 'replace' | 'update',
  options?: ArtworkReviewOptions,
  sourceOverride?: ArtworkSource,
) => boolean;

/**
 * Shared controller context. The Provider owns the single React state; each
 * domain controller receives this context, owns only its documented state
 * slice/actions, and mutates project data through the unified history entry.
 */
export type WorkspaceControllerContext = {
  stateRef: MutableRefObject<WorkspaceInternalState>;
  setState: Dispatch<SetStateAction<WorkspaceInternalState>>;
  ports: WorkspaceHostPorts;
  notify(kind: NoticeKind, text: string): void;
  ensureEditable(ids: readonly string[], action?: string): boolean;
  coordinatorRef: MutableRefObject<DigitizeJobCoordinator | null>;
  lifecycleRef: MutableRefObject<ProjectLifecycleService | null>;
  clearRecovery(): Promise<void>;
  confirmDiscardIfDirty(actionLabel: string): boolean;
  history: {
    snapshotOf(state: WorkspaceInternalState): Snapshot;
    pushVersion(project: ProjectSnapshot, label: string): void;
    ensureInitialVersion(project: ProjectSnapshot, label: string): ProjectSnapshot;
    commit(mutate: (draft: ProjectSnapshot) => void, options?: WorkspaceCommitOptions): void;
    undo(): void;
    redo(): void;
  };
  commitSourceRef: MutableRefObject<CommitArtworkSource | null>;
};
