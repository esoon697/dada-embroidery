import {
  changeStitchKinds,
  createBaseStitchPlan,
  createStitchEditingState,
  deleteStitches,
  insertStitch,
  moveStitches,
  redoStitchEdit,
  restoreStitchEditingState,
  undoStitchEdit,
  type FinalStitchDocument,
  type StitchEditingState,
  type StitchEditLayer,
  type StitchEditResult,
  type StitchEditStackResult,
  type StitchEditValidationIssue,
  type StitchKindTarget,
  type StitchMoveTarget,
  type StitchKind,
  type StitchRole,
  type ColorBlock,
  type ProjectSnapshot,
  type Stitch,
  type StitchPlanMeta,
} from '@aemb/core';
import { cloneProjectLight } from './HistoryService';

export type StitchEditOutcome =
  | { ok: true; editing: StitchEditingState; finalDocument: FinalStitchDocument; changed: boolean }
  | { ok: false; message: string; issues: StitchEditValidationIssue[] };

export class StitchEditConflictError extends Error {
  readonly operationCount: number;

  constructor(message: string, operationCount: number) {
    super(message);
    this.name = 'StitchEditConflictError';
    this.operationCount = operationCount;
  }
}

export type RedigitizeConflict = {
  hasConflict: boolean;
  operationCount: number;
  message: string;
};

function wrapEditResult(result: StitchEditResult): StitchEditOutcome {
  if (result.ok) {
    return { ok: true, editing: result.editing, finalDocument: result.finalDocument, changed: true };
  }
  return {
    ok: false,
    issues: result.issues,
    message: result.issues.map((issue) => issue.message).join('；') || '针迹编辑无效。',
  };
}

function wrapStackResult(result: StitchEditStackResult): StitchEditOutcome {
  if (result.ok) {
    return { ok: true, editing: result.editing, finalDocument: result.finalDocument, changed: result.changed };
  }
  return {
    ok: false,
    issues: result.issues,
    message: result.issues.map((issue) => issue.message).join('；') || '针迹撤销/重做无效。',
  };
}

/**
 * Domain service for manual stitch editing. It owns the BaseStitchPlan /
 * StitchEditLayer / FinalStitchDocument boundary and never touches the
 * EmbroideryObject `manuallyEdited` flag or digitize parameters.
 */
export class StitchEditingService {
  static createFromPlan(input: {
    plan: Pick<StitchPlanMeta, 'id' | 'projectId' | 'inputDigest' | 'fingerprint' | 'engine' | 'createdAt'>;
    stitches: readonly Stitch[];
    colorBlocks: readonly ColorBlock[];
    now?: string;
  }): StitchEditingState {
    const basePlan = createBaseStitchPlan({
      plan: input.plan,
      stitches: input.stitches,
      colorBlocks: input.colorBlocks,
    });
    return createStitchEditingState(basePlan, input.now);
  }

  /** Create editing state for a legacy plan/project that predates stitch IDs. */
  static ensureForProject(project: ProjectSnapshot, now = new Date().toISOString()): StitchEditingState | null {
    if (project.stitchEditing) return project.stitchEditing;
    const plan = project.runtime?.plan;
    if (!plan || project.stitches.length === 0) return null;
    return StitchEditingService.createFromPlan({
      plan,
      stitches: project.stitches,
      colorBlocks: project.colorBlocks,
      now,
    });
  }

  /** Hydrate legacy projects and re-derive the final document from base + layer. */
  static hydrateProject(project: ProjectSnapshot, now = new Date().toISOString()): ProjectSnapshot {
    if (project.stitchEditing) {
      const restored = restoreStitchEditingState({
        basePlan: project.stitchEditing.basePlan,
        editLayer: project.stitchEditing.editLayer,
      });
      if (restored.ok) {
        return StitchEditingService.applyToProject(project, restored.editing, { clearQuality: false, now });
      }
      return project;
    }
    const editing = StitchEditingService.ensureForProject(project, now);
    if (!editing) return project;
    return StitchEditingService.applyToProject(project, editing, { clearQuality: false, now });
  }

  static applyToProject(
    project: ProjectSnapshot,
    editing: StitchEditingState,
    options: { clearQuality?: boolean; bumpRevision?: boolean; now?: string } = {},
  ): ProjectSnapshot {
    const draft = cloneProjectLight(project);
    draft.stitchEditing = editing;
    draft.stitches = editing.finalDocument.stitches;
    draft.colorBlocks = editing.finalDocument.colorBlocks;
    if (options.clearQuality !== false && draft.runtime) {
      draft.runtime = { ...draft.runtime, quality: null };
    }
    if (options.bumpRevision) {
      draft.design.revision = (draft.design.revision ?? 0) + 1;
    }
    if (options.now) draft.design.metadata.modifiedAt = options.now;
    return draft;
  }

  static move(
    editing: StitchEditingState,
    targets: readonly StitchMoveTarget[],
    options?: { id?: string; now?: string },
  ): StitchEditOutcome {
    return wrapEditResult(moveStitches(editing, targets, options));
  }

  static insert(
    editing: StitchEditingState,
    input: {
      afterStitchId: string | null;
      x: number;
      y: number;
      kind?: StitchKind;
      id?: string;
      sourceObjectId?: string;
      role?: StitchRole;
    },
    options?: { id?: string; now?: string },
  ): StitchEditOutcome {
    return wrapEditResult(insertStitch(editing, input, options));
  }

  static delete(
    editing: StitchEditingState,
    stitchIds: readonly string[],
    options?: { id?: string; now?: string },
  ): StitchEditOutcome {
    return wrapEditResult(deleteStitches(editing, stitchIds, options));
  }

  static changeKind(
    editing: StitchEditingState,
    targets: readonly StitchKindTarget[],
    options?: { id?: string; now?: string },
  ): StitchEditOutcome {
    return wrapEditResult(changeStitchKinds(editing, targets, options));
  }

  static undo(editing: StitchEditingState, options?: { now?: string }): StitchEditOutcome {
    return wrapStackResult(undoStitchEdit(editing, options));
  }

  static redo(editing: StitchEditingState, options?: { now?: string }): StitchEditOutcome {
    return wrapStackResult(redoStitchEdit(editing, options));
  }

  static validate(editing: StitchEditingState): StitchEditValidationIssue[] {
    const restored = restoreStitchEditingState({ basePlan: editing.basePlan, editLayer: editing.editLayer });
    return restored.ok ? [] : restored.issues;
  }

  static finalDocument(project: ProjectSnapshot): FinalStitchDocument | null {
    return project.stitchEditing?.finalDocument ?? null;
  }

  static editLayer(project: ProjectSnapshot): StitchEditLayer | null {
    return project.stitchEditing?.editLayer ?? null;
  }

  static hasManualEdits(project: ProjectSnapshot): boolean {
    return (project.stitchEditing?.editLayer.operations.length ?? 0) > 0;
  }

  static redigitizeConflict(project: ProjectSnapshot): RedigitizeConflict {
    const editing = project.stitchEditing ?? StitchEditingService.ensureForProject(project);
    const operationCount = (editing?.editLayer.operations.length ?? 0) + (editing?.editLayer.redo.length ?? 0);
    return {
      hasConflict: operationCount > 0,
      operationCount,
      message:
        operationCount > 0
          ? `当前针迹包含 ${operationCount} 条手工针迹编辑记录（含可重做记录）。`
          : '',
    };
  }

  /** Throws unless manual stitch edits may be replaced (explicit confirmation). */
  static assertRedigitizeAllowed(project: ProjectSnapshot, replaceManualEdits: boolean): void {
    const conflict = StitchEditingService.redigitizeConflict(project);
    if (conflict.hasConflict && !replaceManualEdits) {
      throw new StitchEditConflictError(conflict.message, conflict.operationCount);
    }
  }
}
