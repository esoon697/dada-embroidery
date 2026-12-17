import type { EngineJobContext } from '@aemb/core';

export type JobsState = {
  active: EngineJobContext | null;
  progress: number;
};

export type JobsDerived = {
  activeJob: EngineJobContext | null;
  busy: 'digitize' | 'quality' | 'save' | 'open' | 'import' | null;
  progress: number;
  qualityBusy: boolean;
};

export function createInitialJobsState(): JobsState {
  return { active: null, progress: 0 };
}

export function selectJobsDerived(
  jobs: JobsState,
  nonEngineBusy: 'save' | 'open' | 'import' | null,
): JobsDerived {
  const activeJob = jobs.active;
  const busy: JobsDerived['busy'] =
    nonEngineBusy ??
    (activeJob
      ? activeJob.kind === 'digitize'
        ? 'digitize'
        : activeJob.kind === 'quality'
          ? 'quality'
          : 'import'
      : null);
  return {
    activeJob,
    busy,
    progress: jobs.progress,
    qualityBusy: activeJob?.kind === 'quality',
  };
}

export function beginJobState(context: EngineJobContext | null): JobsState {
  return { active: context, progress: 0 };
}

export function clearJobState(): JobsState {
  return { active: null, progress: 0 };
}

export function completeJobState(): JobsState {
  return { active: null, progress: 1 };
}

export function updateJobProgress(state: JobsState, progress: number): JobsState {
  if (!state.active) return state;
  return { ...state, progress: Math.max(0, Math.min(1, progress)) };
}
