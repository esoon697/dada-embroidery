import type { QualityReport } from '@aemb/core';
import type { WorkspaceDerived, WorkspaceInternalState } from './workspaceController';
import { selectJobsDerived } from './jobsSlice';
import { selectPlanSlice } from './planSlice';

/** Pure selector composition for all derived workbench status. */
export function selectWorkspaceDerived(
  state: Omit<WorkspaceInternalState, 'busy'> & {
    quality: QualityReport | null;
    busy: WorkspaceInternalState['busy'];
  },
): WorkspaceDerived {
  const jobs = selectJobsDerived(state.jobs, state.busy);
  const plan = selectPlanSlice({
    project: state.project,
    quality: state.quality ?? state.project.runtime?.quality ?? null,
    activeJob: state.jobs.active,
  });
  return {
    planStatus: plan.planStatus,
    exportReadiness: plan.exportReadiness,
    stitchStale: plan.stitchStale,
    busy: jobs.busy,
    progress: jobs.progress,
    qualityBusy: jobs.qualityBusy,
    currentQuality: plan.currentQuality,
    activeJob: jobs.activeJob,
    activeSource: state.activeSourceId
      ? state.artworkSources.find((source) => source.id === state.activeSourceId) ?? null
      : null,
  };
}
