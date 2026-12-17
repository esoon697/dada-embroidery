import type {
  ExportReadiness,
  PlanStatus,
  ProjectSnapshot,
  QualityReport,
  StitchPlanMeta,
} from '@aemb/core';
import { evaluateExportReadiness, StitchPlanService, VerificationService } from '../application/index';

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
  const planStatus = StitchPlanService.status(project, input.planOverride);
  const exportReadiness = evaluateExportReadiness({
    project,
    plan: planStatus.plan,
    quality,
  });
  const currentQuality = selectCurrentQuality(project, quality);
  return {
    planStatus,
    exportReadiness,
    currentQuality,
    stitchStale: planStatus.stale,
  };
}

export { VerificationService };
