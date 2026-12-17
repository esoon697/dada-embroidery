import type { ProjectSnapshot, QualityReport, ValidationIssue } from '@aemb/core';
import { StitchPlanService } from './StitchPlanService';

export type IssueCategory = 'stitch' | 'design' | 'machine';
export type PresentedIssue = {
  id: string;
  category: IssueCategory;
  severity: 'fail' | 'warn' | 'info';
  title: string;
  detail: string;
  objectId?: string;
  stitchIndex?: number;
  checkId?: string;
  synthetic?: boolean;
};

const MACHINE_CHECKS = new Set(['fit-area', 'dst-roundtrip']);
const DESIGN_CHECKS = new Set(['determinism', 'unsupported-stitch-type']);

function categoryOf(checkId: string): IssueCategory {
  if (MACHINE_CHECKS.has(checkId)) return 'machine';
  if (DESIGN_CHECKS.has(checkId)) return 'design';
  return 'stitch';
}

function severityOf(status: string): PresentedIssue['severity'] {
  return status === 'fail' ? 'fail' : status === 'warn' ? 'warn' : 'info';
}

function planStatusIssues(project: ProjectSnapshot, quality: QualityReport | null): PresentedIssue[] {
  const issues: PresentedIssue[] = [];
  const mapped = new Set(project.embroidery.objects.map((item) => item.designObjectId));
  const unmapped = project.design.objects.filter((object) => object.type === 'path' && object.visible && !mapped.has(object.id));
  for (const object of unmapped.slice(0, 8)) {
    issues.push({
      id: `design-unmapped-${object.id}`,
      category: 'design',
      severity: 'warn',
      title: '未转换为刺绣对象',
      detail: `图案对象「${object.name}」尚未进入刺绣对象列表，重新采用/制版前请检查。`,
      objectId: object.id,
      synthetic: true,
    });
  }
  const status = StitchPlanService.status(project);
  if (project.design.objects.length > 0 && !status.plan) {
    issues.push({
      id: 'design-no-plan',
      category: 'design',
      severity: 'info',
      title: '尚未生成针迹',
      detail: '图案已就绪；点击“生成针迹”后会按当前对象自动生成针迹并自动质检。',
      synthetic: true,
    });
  } else if (status.stale) {
    issues.push({
      id: status.legacy ? 'plan-legacy' : 'plan-stale',
      category: 'design',
      severity: 'warn',
      title: status.legacy ? '旧版计划待更新' : '图案或参数有修改，针迹待更新',
      detail: '当前针迹计划与最新输入不一致；回放与导出被锁定，请更新针迹。',
      synthetic: true,
    });
  } else if (status.fresh && !quality) {
    issues.push({
      id: 'quality-pending',
      category: 'design',
      severity: 'info',
      title: '当前计划尚未质检',
      detail: '针迹计划已同步，但还没有绑定该计划的质量报告。请运行检测。',
      synthetic: true,
    });
  }
  return issues;
}

/**
 * Presentation model for the in-workbench issue panel: current quality checks
 * grouped into stitch / design / machine categories plus design-completeness
 * reminders derived from the current plan. Blocking remains owned by ExportPolicy.
 */
export function presentIssues(
  project: ProjectSnapshot,
  quality: QualityReport | null,
  validation: readonly ValidationIssue[] = [],
): PresentedIssue[] {
  const status = StitchPlanService.status(project);
  // A stale plan keeps its old report only as history; its checks must not look
  // like current quality results while the pattern/parameters await update.
  const currentQuality = status.fresh && StitchPlanService.qualityBelongsToPlan(quality, status.plan) ? quality : null;
  const rows: PresentedIssue[] = [...planStatusIssues(project, currentQuality)];

  if (currentQuality) {
    for (const check of currentQuality.checks) {
      if (check.status !== 'fail' && check.status !== 'warn' && check.status !== 'info') continue;
      const category = categoryOf(check.id);
      const locations = check.locations ?? [];
      if (locations.length > 0) {
        locations.slice(0, 6).forEach((location, index) => {
          rows.push({
            id: `${check.id}-${index}-${location.stitchIndex ?? location.objectId ?? 'x'}`,
            category,
            severity: severityOf(check.status),
            title: check.label,
            detail: location.note ?? check.detail,
            ...(location.objectId ? { objectId: location.objectId } : {}),
            ...(location.stitchIndex !== undefined ? { stitchIndex: location.stitchIndex } : {}),
            checkId: check.id,
          });
        });
      } else {
        rows.push({
          id: check.id,
          category,
          severity: severityOf(check.status),
          title: check.label,
          detail: check.detail,
          checkId: check.id,
        });
      }
    }
  }

  for (const issue of validation) {
    if (issue.severity !== 'error' && issue.severity !== 'warning') continue;
    rows.push({
      id: `validation-${issue.code}-${issue.objectId ?? 'all'}`,
      category: 'design',
      severity: issue.severity === 'error' ? 'fail' : 'warn',
      title: '输入校验',
      detail: issue.message,
      ...(issue.objectId ? { objectId: issue.objectId } : {}),
      synthetic: true,
    });
  }

  const order: Record<PresentedIssue['severity'], number> = { fail: 0, warn: 1, info: 2 };
  return rows.sort((a, b) => order[a.severity] - order[b.severity]);
}

export function issueCounts(issues: readonly PresentedIssue[]): {
  fail: number;
  warn: number;
  info: number;
  byCategory: Record<IssueCategory, number>;
} {
  const byCategory: Record<IssueCategory, number> = { stitch: 0, design: 0, machine: 0 };
  let fail = 0;
  let warn = 0;
  let info = 0;
  for (const issue of issues) {
    byCategory[issue.category] += 1;
    if (issue.severity === 'fail') fail += 1;
    else if (issue.severity === 'warn') warn += 1;
    else info += 1;
  }
  return { fail, warn, info, byCategory };
}
