import type { WorkspaceDerived, WorkspaceInternalState } from './workspaceController';
import { selectJobsDerived } from './jobsSlice';
import { selectPlanSlice } from './planSlice';

type PlanInput = Pick<WorkspaceInternalState, 'project' | 'quality'>;
type SelectorInput = PlanInput & Pick<WorkspaceInternalState, 'jobs' | 'busy' | 'activeSourceId' | 'artworkSources'>;

export function selectWorkspacePlan({ project, quality }: PlanInput) {
  return selectPlanSlice({ project, quality: quality ?? project.runtime?.quality ?? null });
}

export function selectWorkspaceDerived(state: SelectorInput, plan = selectWorkspacePlan(state)): WorkspaceDerived {
  const jobs = selectJobsDerived(state.jobs, state.busy);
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
