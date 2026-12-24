import {
  createMachineStitchPlanMeta,
  createStitchPlanMeta,
  evaluatePlanStatus,
  fresh,
  computeStitchInputDigest,
  newId,
  type ColorBlock,
  type EngineRunMeta,
  type ExportRecord,
  type FinalStitchDocument,
  type ImportedMachineDocument,
  type PlanStatus,
  type ProjectSnapshot,
  type QualityReport,
  type Stitch,
  type StitchPlanMeta,
} from '@aemb/core';

/**
 * Single owner of stitch-plan identity and freshness. UI, export gate, player
 * and machine simulator must read plan status through this service/selector
 * instead of maintaining their own stale booleans.
 */
export class StitchPlanService {
  static computeInputDigest(
    project: ProjectSnapshot | { design: ProjectSnapshot['design']; embroidery: ProjectSnapshot['embroidery'] },
    engine?: { id: string; version: string },
  ): string {
    return computeStitchInputDigest(engine ? { ...project, engine } : project);
  }

  static createPlan(input: {
    project: ProjectSnapshot;
    stitches: readonly Stitch[];
    colorBlocks: readonly ColorBlock[];
    engine?: { id: string; version: string };
    run?: EngineRunMeta | null;
    revision?: number;
    durationMs?: number;
    id?: string;
    createdAt?: string;
  }): StitchPlanMeta {
    const engine = input.engine ?? {
      id: input.run?.engineId ?? 'builtin-digitizer',
      version: input.run?.engineVersion ?? '0.2.0',
    };
    return createStitchPlanMeta({
      project: input.project,
      engine,
      revision: input.revision ?? input.project.design.revision ?? 0,
      stitches: input.stitches,
      colorBlocks: input.colorBlocks,
      durationMs: input.durationMs ?? input.run?.durationMs,
      id: input.id,
      createdAt: input.createdAt,
    });
  }

  /** Raw imported machine file used directly as the current stitch source (no digitizing engine). */
  static createMachinePlan(input: {
    project: ProjectSnapshot;
    document: ImportedMachineDocument;
    stitches: readonly Stitch[];
    colorBlocks: readonly ColorBlock[];
    revision?: number;
    id?: string;
    createdAt?: string;
  }): StitchPlanMeta {
    return createMachineStitchPlanMeta({
      projectId: input.project.manifest.id,
      revision: input.revision ?? input.project.design.revision ?? 0,
      document: input.document,
      stitches: input.stitches,
      colorBlocks: input.colorBlocks,
      id: input.id,
      createdAt: input.createdAt,
    });
  }

  static isRawMachinePlan(plan: StitchPlanMeta | null | undefined): boolean {
    return plan?.source?.kind === 'machine-document';
  }

  static status(project: ProjectSnapshot, explicitPlan?: StitchPlanMeta | null): PlanStatus {
    return evaluatePlanStatus(project, explicitPlan);
  }

  static isFresh(project: ProjectSnapshot, plan?: StitchPlanMeta | null): boolean {
    return fresh(plan === undefined ? project.runtime?.plan ?? null : plan, project);
  }

  /** FinalStitchDocument is authoritative for playback, quality and export. */
  static finalDocument(project: ProjectSnapshot): FinalStitchDocument | null {
    return project.stitchEditing?.finalDocument ?? null;
  }

  static effectiveStitches(project: ProjectSnapshot): Stitch[] {
    return project.stitchEditing?.finalDocument.stitches ?? project.stitches;
  }

  static effectiveColorBlocks(project: ProjectSnapshot): ProjectSnapshot['colorBlocks'] {
    return project.stitchEditing?.finalDocument.colorBlocks ?? project.colorBlocks;
  }

  static hasManualStitchEdits(project: ProjectSnapshot): boolean {
    const layer = project.stitchEditing?.editLayer;
    return !!layer && (layer.operations.length > 0 || layer.redo.length > 0);
  }

  static canAutoDigitize(project: ProjectSnapshot): boolean {
    return !this.hasManualStitchEdits(project) && !this.isRawMachinePlan(project.runtime?.plan);
  }

  static stitchEditCount(project: ProjectSnapshot): number {
    return project.stitchEditing?.editLayer.operations.length ?? 0;
  }

  static bindQualityReport<T extends QualityReport>(report: T, plan: StitchPlanMeta): T {
    return { ...report, planId: plan.id, inputDigest: plan.inputDigest };
  }

  static qualityBelongsToPlan(report: QualityReport | null | undefined, plan: StitchPlanMeta | null | undefined): boolean {
    if (!report || !plan) return false;
    if (!report.planId || !report.inputDigest) return false;
    return report.planId === plan.id && report.inputDigest === plan.inputDigest;
  }

  static createExportRecord(input: {
    plan: StitchPlanMeta;
    filePath: string;
    bytes: number;
    stitchCount: number;
    verified: boolean;
    verification: string[];
    reportId?: string;
    exportedAt?: string;
    id?: string;
    format?: ExportRecord['format'];
    rawMachine?: boolean;
  }): ExportRecord {
    return {
      id: input.id ?? newId('exp'),
      planId: input.plan.id,
      inputDigest: input.plan.inputDigest,
      format: input.format ?? 'dst',
      ...(input.rawMachine ? { rawMachine: true } : {}),
      filePath: input.filePath,
      bytes: input.bytes,
      stitchCount: input.stitchCount,
      verified: input.verified,
      verification: [...input.verification],
      exportedAt: input.exportedAt ?? new Date().toISOString(),
      ...(input.reportId ? { reportId: input.reportId } : {}),
    };
  }
}
