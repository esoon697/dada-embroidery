import { version as appVersion } from '../../package.json';
import {
  computeStitchMetrics,
  type ExportReadiness,
  type ExportRecord,
  type ProjectSnapshot,
  type QualityReport,
  type StitchPlanMeta,
} from '@aemb/core';
import { evaluateExportReadiness } from './ExportPolicy';
import { StitchPlanService } from './StitchPlanService';

export type ReportAppInfo = {
  name?: string;
  version?: string;
  electron?: string | null;
  node?: string | null;
};

export type ReportBuilderInput = {
  project: ProjectSnapshot;
  plan?: StitchPlanMeta | null;
  quality?: QualityReport | null;
  exports?: ExportRecord[] | null;
  app?: ReportAppInfo;
  filePath?: string | null;
  generatedAt?: string;
};

export type AuditReport = {
  schemaVersion: 2;
  kind: 'aemb-quality-export-report';
  generatedAt: string;
  app: ReportAppInfo;
  project: {
    id: string;
    name: string;
    filePath: string | null;
    canvasMm: { widthMm: number; heightMm: number };
    objectCount: number;
    schemaVersions: {
      design: number;
      embroidery: number;
      project: number;
    };
  };
  planId: string | null;
  inputDigest: string | null;
  fingerprint: string | null;
  plan: StitchPlanMeta | null;
  gate: ExportReadiness;
  quality: QualityReport | null;
  export: ExportRecord | null;
  exportHistory: ExportRecord[];
  statistics: ReturnType<typeof computeStitchMetrics>;
  validation: ProjectSnapshot['runtime'] extends infer R ? (R extends { validation: infer V } ? V : never) : never;
  warnings: string[];
};

/**
 * Builds the audit report from one authoritative plan. Quality and current
 * export are only included when they belong to the current plan; older
 * exports are listed separately as history and never masquerade as current.
 */
export function buildExportReport(input: ReportBuilderInput): AuditReport {
  const { project } = input;
  const plan =
    input.plan !== undefined ? input.plan : project.runtime?.plan ?? null;
  const quality =
    input.quality !== undefined ? input.quality : project.runtime?.quality ?? null;
  const exports =
    input.exports !== undefined ? input.exports ?? [] : project.runtime?.exports ?? [];
  const readiness = evaluateExportReadiness({ project, plan, quality, exports });
  const currentPlan = readiness.currentPlan;
  const boundQuality = readiness.reason === 'ready' || readiness.reason === 'blocking-checks' ? quality : null;
  // Without a matching quality report there is no current export in the report.
  const currentExport = boundQuality ? readiness.currentExport : null;
  const history = exports
    .filter((record) => !currentExport || record.id !== currentExport.id)
    .map((record) => ({ ...record, verification: [...record.verification] }));
  return {
    schemaVersion: 2,
    kind: 'aemb-quality-export-report',
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    app: {
      name: input.app?.name ?? 'DaDaStitch（哒哒）',
      version: input.app?.version ?? appVersion,
      electron: input.app?.electron ?? null,
      node: input.app?.node ?? null,
    },
    project: {
      id: project.manifest.id,
      name: project.design.metadata.name || project.manifest.name,
      filePath: input.filePath ?? null,
      canvasMm: { ...project.design.canvas },
      objectCount: project.design.objects.length,
      schemaVersions: {
        design: project.design.schemaVersion,
        embroidery: project.embroidery.schemaVersion,
        project: project.manifest.schemaVersion,
      },
    },
    planId: currentPlan?.id ?? null,
    inputDigest: currentPlan?.inputDigest ?? null,
    fingerprint: currentPlan?.fingerprint ?? null,
    plan: currentPlan,
    gate: readiness,
    quality: boundQuality,
    export: currentExport,
    exportHistory: history,
    statistics: computeStitchMetrics(
      StitchPlanService.effectiveStitches(project),
      StitchPlanService.effectiveColorBlocks(project),
    ),
    validation: project.runtime?.validation ?? [],
    warnings: project.runtime?.warnings ?? [],
  };
}

export function buildExportReportJson(input: ReportBuilderInput): string {
  return JSON.stringify(buildExportReport(input), null, 2);
}
