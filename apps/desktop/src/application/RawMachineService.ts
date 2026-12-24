import {
  machineBounds,
  machineDocumentThreadColorId,
  machineDocumentToStitchData,
  refreshManifest,
  type ImportedMachineDocument,
  type ProjectSnapshot,
  type StitchEditingState,
  type StitchPlanMeta,
} from '@aemb/core';
import { cloneProjectLight } from './HistoryService';
import { StitchEditingService } from './StitchEditingService';
import { StitchPlanService } from './StitchPlanService';

export type RawMachineSourceResult = {
  project: ProjectSnapshot;
  plan: StitchPlanMeta;
  editing: StitchEditingState;
};

/**
 * Make an imported machine document the current raw stitch source.
 *
 * The raw stream is projected directly into BaseStitchPlan/FinalStitchDocument:
 * coordinates, stitch kinds, jump/trim/color-change/stop/end records and their
 * order are preserved. No vector objects are created and no digitizing engine
 * runs. The project's existing design/embroidery objects are left intact so a
 * later explicit conversion/redigitize path can still be used.
 */
export function activateRawMachineDocument(
  project: ProjectSnapshot,
  documentId: string,
  now = new Date().toISOString(),
): RawMachineSourceResult {
  const document = project.machineDocuments?.[documentId];
  if (!document) throw new Error('找不到要使用的原始机器文档。');
  // Placement translation only: center the original stitch stream in the
  // project canvas while preserving every relative coordinate, stitch length,
  // event record and its order. Raw file export still returns original bytes.
  const bounds = machineBounds(document.stitches);
  const offsetX = project.design.canvas.widthMm / 2 - (bounds.minX + bounds.maxX) / 2;
  const offsetY = project.design.canvas.heightMm / 2 - (bounds.minY + bounds.maxY) / 2;
  const { stitches, colorBlocks } = machineDocumentToStitchData(document, { offsetX, offsetY });
  if (stitches.length === 0) throw new Error('原始机器文档没有可用的针迹记录。');

  const draft = cloneProjectLight(project);
  const existingThreads = new Set(draft.embroidery.threadPalette.map((thread) => thread.id));
  const machineThreads = document.colorSegments
    .map((segment) => ({
      id: machineDocumentThreadColorId(document.id, segment.index),
      name: `原始色 ${segment.index + 1}`,
      hex: segment.colorHex,
      catalog: '',
    }))
    .filter((thread) => !existingThreads.has(thread.id));
  if (machineThreads.length > 0) {
    draft.embroidery = {
      ...draft.embroidery,
      threadPalette: [...draft.embroidery.threadPalette, ...machineThreads],
    };
  }

  const plan = StitchPlanService.createMachinePlan({
    project: draft,
    document,
    stitches,
    colorBlocks,
    revision: draft.design.revision ?? 0,
    createdAt: now,
  });
  const editing = StitchEditingService.createFromPlan({
    plan,
    stitches,
    colorBlocks,
    now,
  });
  draft.stitchEditing = editing;
  draft.stitches = editing.finalDocument.stitches;
  draft.colorBlocks = editing.finalDocument.colorBlocks;
  draft.runtime = {
    ...(draft.runtime ?? {
      schemaVersion: 2,
      run: null,
      quality: null,
      validation: [],
      warnings: [],
      plan: null,
      exports: [],
    }),
    run: null,
    quality: null,
    validation: [],
    warnings: [...document.warnings],
    plan,
    exports: draft.runtime?.exports ?? [],
  };
  return { project: refreshManifest(draft), plan, editing };
}

/** True when the project's current fresh plan is the given raw machine document. */
export function isRawMachinePlanActive(project: ProjectSnapshot, documentId?: string): boolean {
  const plan = project.runtime?.plan ?? null;
  if (!plan || plan.source?.kind !== 'machine-document') return false;
  if (documentId && plan.source.documentId !== documentId) return false;
  return StitchPlanService.status(project, plan).fresh;
}

/** Raw machine document referenced by the current plan, if any. */
export function activeRawMachineDocument(project: ProjectSnapshot): ImportedMachineDocument | null {
  const plan = project.runtime?.plan ?? null;
  if (!plan || plan.source?.kind !== 'machine-document') return null;
  return project.machineDocuments?.[plan.source.documentId] ?? null;
}

/**
 * Vector design/embroidery adoption invalidates a raw machine-document plan:
 * the project is moving to editable objects/redigitizing, while the original
 * machine document and raw file asset stay untouched in the project.
 */
export function clearRawMachinePlanForVectorDesign(project: ProjectSnapshot): void {
  if (project.runtime?.plan?.source?.kind !== 'machine-document') return;
  project.runtime = {
    ...project.runtime,
    plan: null,
    quality: null,
    run: null,
  };
  delete project.stitchEditing;
  project.stitches = [];
  project.colorBlocks = [];
}
