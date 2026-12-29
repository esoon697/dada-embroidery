import type {
  ExportBlocker,
  ExportReadiness,
  ExportRecord,
  ExportWarning,
  PlanStatus,
  ProjectSnapshot,
  QualityReport,
  StitchPlanMeta,
} from '@aemb/core';
import { StitchPlanService } from './StitchPlanService';
import { VerificationService } from './VerificationService';

export type ExportPolicyInput = {
  project: ProjectSnapshot;
  plan?: StitchPlanMeta | null;
  quality?: QualityReport | null;
  exports?: ExportRecord[] | null;
};

function resolveCurrentExport(
  exports: readonly ExportRecord[],
  plan: StitchPlanMeta,
  project: ProjectSnapshot,
  quality: QualityReport,
): ExportRecord | null {
  const final = project.stitchEditing?.finalDocument;
  // Moving a single stitch keeps the base plan ID and input digest unchanged.
  for (let i = exports.length - 1; i >= 0; i--) {
    const record = exports[i]!;
    if (record.planId !== plan.id || record.inputDigest !== plan.inputDigest) continue;
    if (record.rawMachine) {
      if (plan.source?.kind === 'machine-document' && record.format === plan.source.format &&
          final?.basePlanId === plan.id && !final.edited && final.operationCount === 0) return record;
      continue;
    }
    // Older versions did not write reportId. Only retain that fallback for a pristine plan.
    if (record.reportId ? record.reportId === quality.id : !StitchPlanService.hasManualStitchEdits(project)) {
      return record;
    }
  }
  return null;
}

/**
 * Single export gate shared by the UI button, export service and reports.
 * Hard-blocks every failed quality check; warnings/info are non-blocking.
 */
export function evaluateExportReadiness(input: ExportPolicyInput | ProjectSnapshot): ExportReadiness {
  return evaluatePlanAndExport(input).exportReadiness;
}

/** One snapshot for both displays. Actual export always evaluates the input again. */
export function evaluatePlanAndExport(input: ExportPolicyInput | ProjectSnapshot) {
  const project = 'project' in input ? input.project : input;
  const plan =
    'project' in input
      ? input.plan !== undefined
        ? input.plan
        : project.runtime?.plan ?? null
      : project.runtime?.plan ?? null;
  const quality =
    'project' in input
      ? input.quality !== undefined
        ? input.quality
        : project.runtime?.quality ?? null
      : project.runtime?.quality ?? null;
  const exports =
    'project' in input
      ? input.exports !== undefined
        ? input.exports ?? []
        : project.runtime?.exports ?? []
      : project.runtime?.exports ?? [];

  const planStatus = StitchPlanService.status(project, plan);
  return { planStatus, exportReadiness: readinessForStatus(project, planStatus, quality, exports) };
}

function readinessForStatus(project: ProjectSnapshot, status: PlanStatus, quality: QualityReport | null, exports: ExportRecord[]): ExportReadiness {
  const plan = status.plan;
  if (!plan) {
    return {
      ready: false,
      reason: 'no-plan',
      blockers: [{ checkId: 'no-plan', detail: '请先生成针迹，再进行质检。' }],
      warnings: [],
      currentPlan: null,
      currentExport: null,
    };
  }

  if (!status.fresh) {
    const detail = status.legacy
      ? '旧版计划，需重新制版后导出。'
      : '设计或参数已修改，针迹计划已过期，请重新制版。';
    return {
      ready: false,
      reason: 'stale-plan',
      blockers: [{ checkId: status.legacy ? 'legacy-plan' : 'stale-plan', detail }],
      warnings: [],
      currentPlan: plan,
      currentExport: null,
    };
  }

  const warnings: ExportWarning[] = [];
  if (!quality || !StitchPlanService.qualityBelongsToPlan(quality, plan) ||
      !Array.isArray(quality.checks) || !quality.checks.length) {
    return {
      ready: false,
      reason: 'not-verified',
      blockers: [{ checkId: 'not-verified', detail: '当前针迹缺少有效的质检报告，请运行质检。' }],
      warnings,
      currentPlan: plan,
      currentExport: null,
    };
  }
  if (!VerificationService.matchesFitArea(project, quality)) {
    return {
      ready: false,
      reason: 'not-verified',
      blockers: [{ checkId: 'fit-area', detail: '请按当前绣框或画布尺寸重新运行质检。' }],
      warnings,
      currentPlan: plan,
      currentExport: null,
    };
  }
  const blockers: ExportBlocker[] = [];
  for (const check of quality.checks) {
    if (check.status === 'fail') {
      const location = check.locations?.[0];
      blockers.push({
        checkId: check.id,
        detail: check.detail,
        ...(location?.objectId ? { objectId: location.objectId } : {}),
        ...(location?.stitchIndex !== undefined ? { stitchIndex: location.stitchIndex } : {}),
      });
    } else if (check.status === 'warn') {
      warnings.push({ checkId: check.id, detail: check.detail });
    }
  }
  const currentExport = resolveCurrentExport(exports, plan, project, quality);
  if (blockers.length > 0) {
    return {
      ready: false,
      reason: 'blocking-checks',
      blockers,
      warnings,
      currentPlan: plan,
      currentExport,
    };
  }
  // A failed summary without corresponding failed checks cannot be used for production.
  if (quality.passed !== true) {
    return {
      ready: false,
      reason: 'not-verified',
      blockers: [{ checkId: 'not-verified', detail: '质检结论与检查明细不一致，请重新运行质检。' }],
      warnings: [],
      currentPlan: plan,
      currentExport: null,
    };
  }
  return {
    ready: true,
    reason: 'ready',
    blockers: [],
    warnings,
    currentPlan: plan,
    currentExport,
  };
}

export function assertExportReady(readiness: ExportReadiness): void {
  if (readiness.ready) return;
  const detail = readiness.blockers.map((blocker) => blocker.detail).join('；');
  const error = new Error(`导出被阻断（${readiness.reason}）：${detail}`);
  error.name = 'ExportBlockedError';
  throw error;
}
