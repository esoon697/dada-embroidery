import type {
  ExportReadiness,
  PlanStatus,
  ProjectSnapshot,
  QualityReport,
  StitchPlanMeta,
} from '@aemb/core';
import { StitchPlanService, VerificationService } from '../application/index';
import { evaluatePlanAndExport } from '../application/ExportPolicy';

export type PlanSlice = {
  planStatus: PlanStatus;
  exportReadiness: ExportReadiness;
  currentQuality: QualityReport | null;
  stitchStale: boolean;
};

export function selectPlanStatus(project: ProjectSnapshot): PlanStatus {
  return StitchPlanService.status(project);
}

export function selectCurrentQuality(project: ProjectSnapshot, quality: QualityReport | null): QualityReport | null {
  const plan = project.runtime?.plan ?? null;
  return StitchPlanService.qualityBelongsToPlan(quality, plan) ? quality : null;
}

export function selectPlanSlice(input: {
  project: ProjectSnapshot;
  quality: QualityReport | null;
  planOverride?: StitchPlanMeta | null;
  activeJob?: { kind: string; jobId?: string } | null;
}): PlanSlice {
  const { project, quality } = input;
  const { planStatus, exportReadiness } = evaluatePlanAndExport({ project, plan: input.planOverride, quality });
  const currentQuality = exportReadiness.reason === 'ready' || exportReadiness.reason === 'blocking-checks'
    ? quality : null;
  return {
    planStatus,
    exportReadiness,
    currentQuality,
    stitchStale: planStatus.stale,
  };
}

export { VerificationService };
