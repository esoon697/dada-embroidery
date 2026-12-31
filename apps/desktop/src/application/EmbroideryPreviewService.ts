import type { ProjectSnapshot } from '@aemb/core';
import type { ArtworkSource } from '../state/artworkTypes';
import type { WorkspaceHostPorts } from '../state/workspacePorts';
import type { DigitizeJobCoordinator } from './DigitizeJobCoordinator';
import { applyArtworkCommit, type RegionLink } from './ArtworkCommitService';
import { planCreationHandoff } from './CreationHandoffService';
import { StitchPlanService } from './StitchPlanService';

export type ReviewTrial = { mode:import('./CreationHandoffService').CreationHandoffMode; regionLinks?:readonly RegionLink[] };
export type PreviewSession = {
  sourceId: string;
  inputDigest: string;
  project: ProjectSnapshot;
  needsReview: boolean;
};

export class EmbroideryPreviewService {
  constructor(private readonly jobs: DigitizeJobCoordinator,
    private readonly engine: Pick<WorkspaceHostPorts['engine'], 'digitize'>) {}

  async render(base: ProjectSnapshot, source: ArtworkSource, signal: AbortSignal,
    current: () => boolean, review?:ReviewTrial): Promise<PreviewSession | null> {
    const valid = () => !signal.aborted && current();
    // A speculative request must never supersede a user-initiated engine task.
    while (this.jobs.isBusy && valid()) await this.jobs.waitForIdle();
    if (!valid()) return null;
    const handoff = planCreationHandoff(base, source,review?.mode);
    if (!handoff || !source.candidate) throw new Error('没有可制版的图形。');
    const { project } = applyArtworkCommit(base, {
      mode: handoff.mode, regionLinks:review?.regionLinks, sourceId: source.id, sourceName: source.name,
      candidateRevisionId: source.sourceRevisionId, objects: source.candidate.objects,
      adoptedIdsFallback: source.adopted?.objectIds, asset: source.candidate.asset,
      draftCanvas: source.candidate.draftCanvas,
      sampledColors: source.candidate.kind === 'raster-trace' ? source.candidate.palette : undefined,
      confirmManual: true, // simulation only. The actual change still goes through review.
    });
    const inputDigest = StitchPlanService.computeInputDigest(project);
    const result = this.jobs.run({projectId: base.manifest.id, kind: 'digitize', inputDigest},
      async (_, active) => {
        if (active.aborted || !valid()) return null;
        return this.engine.digitize({design: project.design, embroidery: project.embroidery});
      },
      {validate: valid});
    const owner = this.jobs.activeJob?.jobId;
    const cancel = () => {
      if (owner && this.jobs.activeJob?.jobId === owner) this.jobs.cancelActive();
    };
    signal.addEventListener('abort', cancel, {once:true});
    try {
      const outcome = await result;
      if (!valid()) return null;
      if (outcome.status === 'failed') throw outcome.error;
      if (outcome.status !== 'completed' || !outcome.value) return null;
      const {stitches, colorBlocks, embroidery} = outcome.value;
      if (!stitches.some(s=>s.kind==='normal')) throw new Error('没有生成针迹，请调整尺寸或细节。');
      // Deliberately exclude production state, quality reports and export history.
      return {sourceId: source.id, inputDigest,
        needsReview: handoff.requiresConfirmation || !StitchPlanService.canAutoDigitize(base),
        project: {...project, stitches, colorBlocks, embroidery, runtime: undefined, stitchEditing: undefined, reports: []}};
    } finally { signal.removeEventListener('abort', cancel); }
  }
}
