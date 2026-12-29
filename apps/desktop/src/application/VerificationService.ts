import {
  findHoop,
  runQualityChecks,
  type HoopProfile,
  type ProjectSnapshot,
  type QualityCheck,
  type QualityReport,
  type StitchPlanMeta,
} from '@aemb/core';
import { StitchPlanService } from './StitchPlanService';

export type VerificationRunInput = {
  project: ProjectSnapshot;
  plan?: StitchPlanMeta | null;
  hoop?: HoopProfile | null;
  checkDeterminism?: boolean;
  expectedFingerprint?: string;
  stitches?: ProjectSnapshot['stitches'];
  colorBlocks?: ProjectSnapshot['colorBlocks'];
  determinismRerun?: import('@aemb/core').QualityDeterminismRerun;
};

export type QualityIssueRow = {
  id: string;
  checkId: string;
  status: QualityCheck['status'];
  title: string;
  detail: string;
  objectId?: string;
  stitchIndex?: number;
};

/**
 * Verification service owns quality report binding, ownership checks and the
 * issue view model. Reports produced for an old plan stay historical.
 */
export type QualityCheckRequest = {
  design: ProjectSnapshot['design'];
  embroidery: ProjectSnapshot['embroidery'];
  stitches: ProjectSnapshot['stitches'];
  colorBlocks: ProjectSnapshot['colorBlocks'];
  engine?: { id: string; version: string };
  checkDeterminism: boolean;
  determinismRerun?: import('@aemb/core').QualityDeterminismRerun;
  expectedFingerprint?: string;
  machineAreaMm?: { width: number; height: number };
  hoop?: HoopProfile;
  planId?: string;
  inputDigest?: string;
};

export class VerificationService {
  /** Host adapter entry: validates and computes a bound quality report. */
  static check(input: QualityCheckRequest): QualityReport {
    return runQualityChecks({ ...input });
  }

  static run(input: VerificationRunInput): QualityReport {
    const { project } = input;
    const plan = input.plan !== undefined ? input.plan : project.runtime?.plan ?? null;
    const hoops = input.hoop ? [input.hoop] : undefined;
    const selectedHoop = input.hoop ?? (hoops ? undefined : findHoop(project.runtime?.selectedHoopId));
    const report = runQualityChecks({
      design: project.design,
      embroidery: project.embroidery,
      stitches: input.stitches ?? StitchPlanService.effectiveStitches(project),
      colorBlocks: input.colorBlocks ?? StitchPlanService.effectiveColorBlocks(project),
      ...(plan ? { engine: plan.engine } : {}),
      checkDeterminism: input.checkDeterminism ?? false,
      ...(input.determinismRerun ? { determinismRerun: input.determinismRerun } : {}),
      expectedFingerprint: input.expectedFingerprint ?? plan?.fingerprint ?? project.runtime?.run?.fingerprint,
      ...(selectedHoop
        ? { hoop: { id: selectedHoop.id, name: selectedHoop.name, widthMm: selectedHoop.widthMm, heightMm: selectedHoop.heightMm } }
        : {}),
      ...(plan ? { planId: plan.id, inputDigest: plan.inputDigest } : {}),
    });
    return plan ? StitchPlanService.bindQualityReport(report, plan) : report;
  }

  /** Raw plans keep their identity when the canvas changes. The fit check does not. */
  static matchesFitArea(project: ProjectSnapshot, report: QualityReport): boolean {
    const area = report.fitArea;
    if (!area) return false;
    const hoop = findHoop(project.runtime?.selectedHoopId);
    const target = hoop ?? project.design.canvas;
    return area.source === (hoop ? 'hoop' : 'canvas') && area.hoopId === hoop?.id &&
      area.widthMm === target.widthMm && area.heightMm === target.heightMm;
  }

  static reportForCurrentPlan(project: ProjectSnapshot, report?: QualityReport | null): QualityReport | null {
    const plan = project.runtime?.plan ?? null;
    const candidate = report !== undefined ? report : project.runtime?.quality ?? null;
    return candidate && StitchPlanService.qualityBelongsToPlan(candidate, plan) &&
      this.matchesFitArea(project, candidate) ? candidate : null;
  }

  static historyReports(project: ProjectSnapshot): QualityReport[] {
    const current = VerificationService.reportForCurrentPlan(project);
    return project.reports
      .map((entry) => entry.report as QualityReport)
      .filter((report) => report && (!current || report.id !== current.id));
  }

  static issues(report: QualityReport | null | undefined): QualityIssueRow[] {
    if (!report) return [];
    const rows: QualityIssueRow[] = [];
    for (const check of report.checks) {
      if (check.status === 'pass') continue;
      if (check.locations && check.locations.length > 0) {
        check.locations.forEach((location, index) => {
          rows.push({
            id: `${check.id}-${index}`,
            checkId: check.id,
            status: check.status,
            title: check.label,
            detail: location.note ? `${check.detail} · ${location.note}` : check.detail,
            ...(location.objectId ? { objectId: location.objectId } : {}),
            ...(location.stitchIndex !== undefined ? { stitchIndex: location.stitchIndex } : {}),
          });
        });
      } else {
        rows.push({
          id: check.id,
          checkId: check.id,
          status: check.status,
          title: check.label,
          detail: check.detail,
        });
      }
    }
    return rows;
  }

  static attachReport(project: ProjectSnapshot, report: QualityReport): ProjectSnapshot {
    const plan = project.runtime?.plan ?? null;
    const bound = plan ? StitchPlanService.bindQualityReport(report, plan) : report;
    const reports = [
      ...project.reports.filter((entry) => entry.id !== bound.id),
      { id: bound.id, createdAt: bound.createdAt, report: bound as unknown },
    ].slice(-20);
    return {
      ...project,
      reports,
      runtime: {
        ...(project.runtime ?? {
          schemaVersion: 2,
          run: null,
          quality: null,
          validation: [],
          warnings: [],
          plan: null,
          exports: [],
        }),
        quality: bound,
      },
    };
  }
}
