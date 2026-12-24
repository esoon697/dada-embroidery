import { fnv1a64, newId } from './ids.js';
import type { StitchPlanMeta } from './plan.js';
import type { ColorBlock, Stitch, StitchKind, StitchRole, StitchStatistics } from './stitch.js';
import { computeStatistics } from './stitch.js';

export const STITCH_EDIT_SCHEMA_VERSION = 1;

export type StitchId = string;

/** A stitch with a persisted identity. Array position is never the identity. */
export type IdentifiedStitch = Stitch & { id: string };

export type BaseStitchPlan = {
  schemaVersion: typeof STITCH_EDIT_SCHEMA_VERSION;
  planId: string;
  projectId: string;
  inputDigest: string;
  fingerprint: string;
  engine: { id: string; version: string };
  createdAt: string;
  /** Deterministic digitizer output with stable IDs, never mutated by edits. */
  stitches: IdentifiedStitch[];
  colorBlocks: ColorBlock[];
};

export type StitchMoveTarget = { stitchId: string; x: number; y: number };
export type StitchKindTarget = { stitchId: string; kind: StitchKind };

export type StitchEditOperation =
  | {
      id: string;
      type: 'move';
      targets: StitchMoveTarget[];
      createdAt: string;
    }
  | {
      id: string;
      type: 'insert';
      stitch: IdentifiedStitch;
      afterStitchId: string | null;
      createdAt: string;
    }
  | {
      id: string;
      type: 'delete';
      stitchIds: string[];
      createdAt: string;
    }
  | {
      id: string;
      type: 'change-kind';
      targets: StitchKindTarget[];
      createdAt: string;
    };

export type StitchEditLayer = {
  schemaVersion: typeof STITCH_EDIT_SCHEMA_VERSION;
  basePlanId: string;
  baseInputDigest: string;
  baseFingerprint: string;
  /** Applied operations, in order. Replay on BaseStitchPlan yields FinalStitchDocument. */
  operations: StitchEditOperation[];
  /** Undone operations available for redo (stack: last item is next redo). */
  redo: StitchEditOperation[];
  revision: number;
  updatedAt: string;
};

export type FinalStitchDocument = {
  schemaVersion: typeof STITCH_EDIT_SCHEMA_VERSION;
  basePlanId: string;
  baseInputDigest: string;
  baseFingerprint: string;
  revision: number;
  edited: boolean;
  operationCount: number;
  updatedAt: string;
  stitches: IdentifiedStitch[];
  colorBlocks: ColorBlock[];
  statistics: StitchStatistics;
  /** Content digest of final stitches + color blocks (stable across undo/redo round trips). */
  digest: string;
};

export type StitchEditingState = {
  schemaVersion: typeof STITCH_EDIT_SCHEMA_VERSION;
  basePlan: BaseStitchPlan;
  editLayer: StitchEditLayer;
  finalDocument: FinalStitchDocument;
};

export type StitchEditValidationIssue = {
  code: string;
  message: string;
  stitchId?: string;
  operationId?: string;
};

export type StitchEditResult =
  | {
      ok: true;
      editing: StitchEditingState;
      finalDocument: FinalStitchDocument;
      operation: StitchEditOperation;
    }
  | {
      ok: false;
      issues: StitchEditValidationIssue[];
    };

export type StitchEditStackResult =
  | {
      ok: true;
      editing: StitchEditingState;
      finalDocument: FinalStitchDocument;
      changed: boolean;
    }
  | {
      ok: false;
      issues: StitchEditValidationIssue[];
    };

export type RestoreStitchEditingResult =
  | { ok: true; editing: StitchEditingState }
  | { ok: false; issues: StitchEditValidationIssue[] };

const STITCH_KINDS = new Set<string>(['normal', 'jump', 'trim', 'color-change', 'stop', 'end']);
const MAX_ABS_COORD_MM = 100_000;

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function roundCoord(value: number): number {
  return normalizeZero(Math.round(value * 100) / 100);
}

function validCoord(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_ABS_COORD_MM;
}

export function isStitchKind(value: unknown): value is StitchKind {
  return typeof value === 'string' && STITCH_KINDS.has(value);
}

function cloneStitch(stitch: Stitch, id: string): IdentifiedStitch {
  const result: IdentifiedStitch = {
    id,
    x: normalizeZero(stitch.x),
    y: normalizeZero(stitch.y),
    kind: stitch.kind,
  };
  if (stitch.sourceObjectId) result.sourceObjectId = stitch.sourceObjectId;
  if (stitch.role === 'underlay' || stitch.role === 'top') result.role = stitch.role;
  return result;
}

function baseStitchId(planId: string, index: number): string {
  return `st_${planId}_${index.toString(36)}`;
}

function cloneColorBlocks(blocks: readonly ColorBlock[]): ColorBlock[] {
  return blocks.map((block) => ({ ...block }));
}

/**
 * Create the immutable base plan from a deterministic digitize result. Existing
 * stitch IDs are preserved; missing IDs get a deterministic plan-scoped ID.
 */
export function createBaseStitchPlan(input: {
  plan: Pick<StitchPlanMeta, 'id' | 'projectId' | 'inputDigest' | 'fingerprint' | 'engine' | 'createdAt'>;
  stitches: readonly Stitch[];
  colorBlocks: readonly ColorBlock[];
}): BaseStitchPlan {
  const used = new Set<string>();
  const stitches = input.stitches.map((stitch, index) => {
    const existing = typeof stitch.id === 'string' && stitch.id.length > 0 ? stitch.id : '';
    let id = existing && !used.has(existing) ? existing : baseStitchId(input.plan.id, index);
    while (used.has(id)) id = newId('st');
    used.add(id);
    return cloneStitch(stitch, id);
  });
  return {
    schemaVersion: STITCH_EDIT_SCHEMA_VERSION,
    planId: input.plan.id,
    projectId: input.plan.projectId,
    inputDigest: input.plan.inputDigest,
    fingerprint: input.plan.fingerprint,
    engine: { id: input.plan.engine.id, version: input.plan.engine.version },
    createdAt: input.plan.createdAt,
    stitches,
    colorBlocks: cloneColorBlocks(input.colorBlocks),
  };
}

export function createEmptyStitchEditLayer(basePlan: BaseStitchPlan, now = new Date().toISOString()): StitchEditLayer {
  return {
    schemaVersion: STITCH_EDIT_SCHEMA_VERSION,
    basePlanId: basePlan.planId,
    baseInputDigest: basePlan.inputDigest,
    baseFingerprint: basePlan.fingerprint,
    operations: [],
    redo: [],
    revision: 0,
    updatedAt: now,
  };
}

function issue(code: string, message: string, extra: { stitchId?: string; operationId?: string } = {}): StitchEditValidationIssue {
  return { code, message, ...(extra.stitchId ? { stitchId: extra.stitchId } : {}), ...(extra.operationId ? { operationId: extra.operationId } : {}) };
}

function validateOperationShape(operation: unknown): StitchEditValidationIssue[] {
  if (!operation || typeof operation !== 'object') {
    return [issue('invalid-operation', '针迹编辑操作不是对象。')];
  }
  const op = operation as Partial<StitchEditOperation> & { type?: string; id?: string };
  if (typeof op.id !== 'string' || op.id.length === 0) {
    return [issue('invalid-operation-id', '针迹编辑操作缺少有效 id。')];
  }
  if (typeof op.createdAt !== 'string') {
    return [issue('invalid-operation-time', '针迹编辑操作缺少 createdAt。', { operationId: op.id })];
  }
  if (op.type === 'move') {
    const targets = (operation as Extract<StitchEditOperation, { type: 'move' }>).targets;
    if (!Array.isArray(targets) || targets.length === 0) {
      return [issue('empty-targets', '移动操作没有目标针迹。', { operationId: op.id })];
    }
    const seen = new Set<string>();
    for (const target of targets) {
      if (!target || typeof target.stitchId !== 'string' || !target.stitchId) {
        return [issue('invalid-target', '移动操作包含无效针迹 id。', { operationId: op.id })];
      }
      if (seen.has(target.stitchId)) {
        return [issue('duplicate-target', `移动操作重复指定针迹 ${target.stitchId}。`, { stitchId: target.stitchId, operationId: op.id })];
      }
      seen.add(target.stitchId);
      if (!validCoord(target.x) || !validCoord(target.y)) {
        return [issue('invalid-coordinate', `针迹 ${target.stitchId} 的坐标不是有效毫米值。`, { stitchId: target.stitchId, operationId: op.id })];
      }
    }
    return [];
  }
  if (op.type === 'insert') {
    const insert = operation as Extract<StitchEditOperation, { type: 'insert' }>;
    const stitch = insert.stitch;
    if (!stitch || typeof stitch !== 'object' || typeof stitch.id !== 'string' || stitch.id.length === 0) {
      return [issue('invalid-insert-stitch', '插入操作缺少有效的针迹对象。', { operationId: op.id })];
    }
    if (!isStitchKind(stitch.kind)) {
      return [issue('invalid-kind', `插入针迹 ${stitch.id} 的类型无效。`, { stitchId: stitch.id, operationId: op.id })];
    }
    if (!validCoord(stitch.x) || !validCoord(stitch.y)) {
      return [issue('invalid-coordinate', `插入针迹 ${stitch.id} 的坐标无效。`, { stitchId: stitch.id, operationId: op.id })];
    }
    if (insert.afterStitchId !== null && (typeof insert.afterStitchId !== 'string' || insert.afterStitchId.length === 0)) {
      return [issue('invalid-anchor', '插入操作缺少有效的锚点针迹 id。', { operationId: op.id })];
    }
    return [];
  }
  if (op.type === 'delete') {
    const del = operation as Extract<StitchEditOperation, { type: 'delete' }>;
    if (!Array.isArray(del.stitchIds) || del.stitchIds.length === 0) {
      return [issue('empty-targets', '删除操作没有目标针迹。', { operationId: op.id })];
    }
    const seen = new Set<string>();
    for (const stitchId of del.stitchIds) {
      if (typeof stitchId !== 'string' || !stitchId) {
        return [issue('invalid-target', '删除操作包含无效针迹 id。', { operationId: op.id })];
      }
      if (seen.has(stitchId)) {
        return [issue('duplicate-target', `删除操作重复指定针迹 ${stitchId}。`, { stitchId, operationId: op.id })];
      }
      seen.add(stitchId);
    }
    return [];
  }
  if (op.type === 'change-kind') {
    const change = operation as Extract<StitchEditOperation, { type: 'change-kind' }>;
    if (!Array.isArray(change.targets) || change.targets.length === 0) {
      return [issue('empty-targets', '类型修改操作没有目标针迹。', { operationId: op.id })];
    }
    const seen = new Set<string>();
    for (const target of change.targets) {
      if (!target || typeof target.stitchId !== 'string' || !target.stitchId) {
        return [issue('invalid-target', '类型修改操作包含无效针迹 id。', { operationId: op.id })];
      }
      if (seen.has(target.stitchId)) {
        return [issue('duplicate-target', `类型修改操作重复指定针迹 ${target.stitchId}。`, { stitchId: target.stitchId, operationId: op.id })];
      }
      seen.add(target.stitchId);
      if (!isStitchKind(target.kind)) {
        return [issue('invalid-kind', `针迹 ${target.stitchId} 的类型无效。`, { stitchId: target.stitchId, operationId: op.id })];
      }
    }
    return [];
  }
  return [issue('invalid-operation-type', `未知针迹编辑操作类型：${String(op.type)}。`, { operationId: op.id })];
}

function applyOperationToStitches(
  stitches: readonly IdentifiedStitch[],
  operation: StitchEditOperation,
): { ok: true; stitches: IdentifiedStitch[] } | { ok: false; issues: StitchEditValidationIssue[] } {
  const shapeIssues = validateOperationShape(operation);
  if (shapeIssues.length > 0) return { ok: false, issues: shapeIssues };
  const ids = new Set(stitches.map((stitch) => stitch.id));
  if (operation.type === 'move') {
    const targets = new Map(operation.targets.map((target) => [target.stitchId, target]));
    const missing = [...targets.keys()].filter((id) => !ids.has(id));
    if (missing.length > 0) {
      return {
        ok: false,
        issues: missing.map((id) => issue('stitch-not-found', `找不到要移动的针迹 ${id}。`, { stitchId: id, operationId: operation.id })),
      };
    }
    return {
      ok: true,
      stitches: stitches.map((stitch) => {
        const target = targets.get(stitch.id);
        if (!target) return { ...stitch };
        return { ...stitch, x: roundCoord(target.x), y: roundCoord(target.y) };
      }),
    };
  }
  if (operation.type === 'insert') {
    if (ids.has(operation.stitch.id)) {
      return {
        ok: false,
        issues: [issue('duplicate-stitch-id', `针迹 id ${operation.stitch.id} 已存在。`, { stitchId: operation.stitch.id, operationId: operation.id })],
      };
    }
    let insertIndex = 0;
    if (operation.afterStitchId !== null) {
      const anchorIndex = stitches.findIndex((stitch) => stitch.id === operation.afterStitchId);
      if (anchorIndex < 0) {
        return {
          ok: false,
          issues: [issue('anchor-not-found', `找不到插入锚点针迹 ${operation.afterStitchId}。`, { stitchId: operation.afterStitchId, operationId: operation.id })],
        };
      }
      if (stitches[anchorIndex]!.kind === 'end') {
        return {
          ok: false,
          issues: [issue('insert-after-end', '不能在结束针迹之后插入针迹。', { stitchId: operation.afterStitchId, operationId: operation.id })],
        };
      }
      insertIndex = anchorIndex + 1;
    }
    const inserted = cloneStitch(operation.stitch, operation.stitch.id);
    const next = [...stitches.slice(0, insertIndex), inserted, ...stitches.slice(insertIndex)];
    return { ok: true, stitches: next };
  }
  if (operation.type === 'delete') {
    const missing = operation.stitchIds.filter((id) => !ids.has(id));
    if (missing.length > 0) {
      return {
        ok: false,
        issues: missing.map((id) => issue('stitch-not-found', `找不到要删除的针迹 ${id}。`, { stitchId: id, operationId: operation.id })),
      };
    }
    const remove = new Set(operation.stitchIds);
    const next = stitches.filter((stitch) => !remove.has(stitch.id));
    if (next.length === 0) {
      return {
        ok: false,
        issues: [issue('empty-document', '不能删除全部针迹；最终针迹文档至少需要保留一条记录。', { operationId: operation.id })],
      };
    }
    return { ok: true, stitches: next };
  }
  const targets = new Map(operation.targets.map((target) => [target.stitchId, target.kind]));
  const missing = [...targets.keys()].filter((id) => !ids.has(id));
  if (missing.length > 0) {
    return {
      ok: false,
      issues: missing.map((id) => issue('stitch-not-found', `找不到要修改类型的针迹 ${id}。`, { stitchId: id, operationId: operation.id })),
    };
  }
  return {
    ok: true,
    stitches: stitches.map((stitch) => {
      const kind = targets.get(stitch.id);
      return kind ? { ...stitch, kind } : { ...stitch };
    }),
  };
}

function buildThreadMap(basePlan: BaseStitchPlan): { byStitchId: Map<string, string>; fallback: string } {
  const fallback = basePlan.colorBlocks[0]?.threadColorId ?? 'th_black';
  const byStitchId = new Map<string, string>();
  for (const stitch of basePlan.stitches) byStitchId.set(stitch.id, fallback);
  for (const block of basePlan.colorBlocks) {
    const start = Math.max(0, block.startStitch);
    const end = Math.min(basePlan.stitches.length - 1, block.endStitch);
    for (let index = start; index <= end; index += 1) {
      const stitch = basePlan.stitches[index];
      if (stitch) byStitchId.set(stitch.id, block.threadColorId);
    }
  }
  return { byStitchId, fallback };
}

function rebuildColorBlocks(basePlan: BaseStitchPlan, stitches: readonly IdentifiedStitch[]): ColorBlock[] {
  const { byStitchId, fallback } = buildThreadMap(basePlan);
  const threadByIndex: string[] = [];
  for (let index = 0; index < stitches.length; index += 1) {
    const stitch = stitches[index]!;
    const known = byStitchId.get(stitch.id);
    if (known) {
      threadByIndex.push(known);
      continue;
    }
    let inherited = fallback;
    for (let previous = index - 1; previous >= 0; previous -= 1) {
      const thread = byStitchId.get(stitches[previous]!.id);
      if (thread) {
        inherited = thread;
        break;
      }
    }
    if (inherited === fallback) {
      for (let next = index + 1; next < stitches.length; next += 1) {
        const thread = byStitchId.get(stitches[next]!.id);
        if (thread) {
          inherited = thread;
          break;
        }
      }
    }
    threadByIndex.push(inherited);
  }
  const blocks: ColorBlock[] = [];
  let start = 0;
  while (start < stitches.length) {
    let end = start;
    while (end + 1 < stitches.length && threadByIndex[end + 1] === threadByIndex[start]) end += 1;
    let stitchCount = 0;
    for (let index = start; index <= end; index += 1) {
      if (stitches[index]!.kind === 'normal') stitchCount += 1;
    }
    blocks.push({
      index: blocks.length,
      threadColorId: threadByIndex[start]!,
      startStitch: start,
      endStitch: end,
      stitchCount,
    });
    start = end + 1;
  }
  return blocks;
}

export function finalStitchDigest(
  basePlanId: string,
  stitches: readonly IdentifiedStitch[],
  colorBlocks: readonly ColorBlock[],
): string {
  return fnv1a64(
    JSON.stringify({
      basePlanId,
      stitches: stitches.map((stitch) => [
        stitch.id,
        stitch.x,
        stitch.y,
        stitch.kind,
        stitch.sourceObjectId ?? '',
        stitch.role ?? '',
      ]),
      colorBlocks: colorBlocks.map((block) => [
        block.index,
        block.threadColorId,
        block.startStitch,
        block.endStitch,
        block.stitchCount,
      ]),
    }),
  );
}

function buildFinalFromLayer(
  basePlan: BaseStitchPlan,
  layer: StitchEditLayer,
): { ok: true; finalDocument: FinalStitchDocument } | { ok: false; issues: StitchEditValidationIssue[] } {
  if (layer.basePlanId !== basePlan.planId || layer.baseInputDigest !== basePlan.inputDigest) {
    return {
      ok: false,
      issues: [issue('base-plan-mismatch', '针迹编辑层与基础针迹计划不匹配。')],
    };
  }
  let stitches = basePlan.stitches.map((stitch) => cloneStitch(stitch, stitch.id));
  const seenOperationIds = new Set<string>();
  for (const operation of layer.operations) {
    if (seenOperationIds.has(operation.id)) {
      return { ok: false, issues: [issue('duplicate-operation-id', `针迹编辑操作 id 重复：${operation.id}。`, { operationId: operation.id })] };
    }
    seenOperationIds.add(operation.id);
    const applied = applyOperationToStitches(stitches, operation);
    if (!applied.ok) return { ok: false, issues: applied.issues };
    stitches = applied.stitches;
  }
  const colorBlocks = rebuildColorBlocks(basePlan, stitches);
  const statistics = computeStatistics(stitches, colorBlocks);
  const finalDocument: FinalStitchDocument = {
    schemaVersion: STITCH_EDIT_SCHEMA_VERSION,
    basePlanId: basePlan.planId,
    baseInputDigest: basePlan.inputDigest,
    baseFingerprint: basePlan.fingerprint,
    revision: layer.revision,
    edited: layer.operations.length > 0,
    operationCount: layer.operations.length,
    updatedAt: layer.updatedAt,
    stitches,
    colorBlocks,
    statistics,
    digest: finalStitchDigest(basePlan.planId, stitches, colorBlocks),
  };
  return { ok: true, finalDocument };
}

export function buildFinalStitchDocument(
  basePlan: BaseStitchPlan,
  editLayer: StitchEditLayer,
): { ok: true; finalDocument: FinalStitchDocument } | { ok: false; issues: StitchEditValidationIssue[] } {
  return buildFinalFromLayer(basePlan, editLayer);
}

export function createStitchEditingState(basePlan: BaseStitchPlan, now = new Date().toISOString()): StitchEditingState {
  const editLayer = createEmptyStitchEditLayer(basePlan, now);
  const built = buildFinalFromLayer(basePlan, editLayer);
  if (!built.ok) throw new Error(`Base stitch plan is invalid: ${built.issues[0]?.message ?? 'unknown error'}`);
  return {
    schemaVersion: STITCH_EDIT_SCHEMA_VERSION,
    basePlan,
    editLayer,
    finalDocument: built.finalDocument,
  };
}

function commitOperation(
  editing: StitchEditingState,
  operation: StitchEditOperation,
  now: string,
): StitchEditResult {
  const nextLayer: StitchEditLayer = {
    ...editing.editLayer,
    operations: [...editing.editLayer.operations, operation],
    redo: [],
    revision: editing.editLayer.revision + 1,
    updatedAt: now,
  };
  const built = buildFinalFromLayer(editing.basePlan, nextLayer);
  if (!built.ok) return { ok: false, issues: built.issues };
  const nextEditing: StitchEditingState = {
    ...editing,
    editLayer: nextLayer,
    finalDocument: built.finalDocument,
  };
  return { ok: true, editing: nextEditing, finalDocument: built.finalDocument, operation };
}

function operationBase(now: string, id?: string): { id: string; createdAt: string } {
  return { id: id ?? newId('sop'), createdAt: now };
}

export function moveStitches(
  editing: StitchEditingState,
  targets: readonly StitchMoveTarget[],
  options: { id?: string; now?: string } = {},
): StitchEditResult {
  const now = options.now ?? new Date().toISOString();
  const operation: StitchEditOperation = {
    ...operationBase(now, options.id),
    type: 'move',
    targets: targets.map((target) => ({ stitchId: target.stitchId, x: target.x, y: target.y })),
  };
  return commitOperation(editing, operation, now);
}

export function insertStitch(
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
  options: { id?: string; now?: string } = {},
): StitchEditResult {
  const now = options.now ?? new Date().toISOString();
  const stitch: IdentifiedStitch = {
    id: input.id ?? newId('st'),
    x: input.x,
    y: input.y,
    kind: input.kind ?? 'normal',
  };
  if (input.sourceObjectId) stitch.sourceObjectId = input.sourceObjectId;
  if (input.role === 'underlay' || input.role === 'top') stitch.role = input.role;
  const operation: StitchEditOperation = {
    ...operationBase(now, options.id),
    type: 'insert',
    stitch,
    afterStitchId: input.afterStitchId,
  };
  return commitOperation(editing, operation, now);
}

export function deleteStitches(
  editing: StitchEditingState,
  stitchIds: readonly string[],
  options: { id?: string; now?: string } = {},
): StitchEditResult {
  const now = options.now ?? new Date().toISOString();
  const operation: StitchEditOperation = {
    ...operationBase(now, options.id),
    type: 'delete',
    stitchIds: [...stitchIds],
  };
  return commitOperation(editing, operation, now);
}

export function changeStitchKinds(
  editing: StitchEditingState,
  targets: readonly StitchKindTarget[],
  options: { id?: string; now?: string } = {},
): StitchEditResult {
  const now = options.now ?? new Date().toISOString();
  const operation: StitchEditOperation = {
    ...operationBase(now, options.id),
    type: 'change-kind',
    targets: targets.map((target) => ({ stitchId: target.stitchId, kind: target.kind })),
  };
  return commitOperation(editing, operation, now);
}

export function undoStitchEdit(editing: StitchEditingState, options: { now?: string } = {}): StitchEditStackResult {
  const operations = editing.editLayer.operations;
  if (operations.length === 0) {
    return { ok: true, editing, finalDocument: editing.finalDocument, changed: false };
  }
  const operation = operations[operations.length - 1]!;
  const nextLayer: StitchEditLayer = {
    ...editing.editLayer,
    operations: operations.slice(0, -1),
    redo: [...editing.editLayer.redo, operation],
    revision: editing.editLayer.revision + 1,
    updatedAt: options.now ?? new Date().toISOString(),
  };
  const built = buildFinalFromLayer(editing.basePlan, nextLayer);
  if (!built.ok) return { ok: false, issues: built.issues };
  const nextEditing: StitchEditingState = { ...editing, editLayer: nextLayer, finalDocument: built.finalDocument };
  return { ok: true, editing: nextEditing, finalDocument: built.finalDocument, changed: true };
}

export function redoStitchEdit(editing: StitchEditingState, options: { now?: string } = {}): StitchEditStackResult {
  const redo = editing.editLayer.redo;
  if (redo.length === 0) {
    return { ok: true, editing, finalDocument: editing.finalDocument, changed: false };
  }
  const operation = redo[redo.length - 1]!;
  const nextLayer: StitchEditLayer = {
    ...editing.editLayer,
    operations: [...editing.editLayer.operations, operation],
    redo: redo.slice(0, -1),
    revision: editing.editLayer.revision + 1,
    updatedAt: options.now ?? new Date().toISOString(),
  };
  const built = buildFinalFromLayer(editing.basePlan, nextLayer);
  if (!built.ok) return { ok: false, issues: built.issues };
  const nextEditing: StitchEditingState = { ...editing, editLayer: nextLayer, finalDocument: built.finalDocument };
  return { ok: true, editing: nextEditing, finalDocument: built.finalDocument, changed: true };
}

/**
 * Validate a persisted base plan + edit layer and replay it into a final
 * document. Never mutates inputs.
 */
export function restoreStitchEditingState(input: {
  basePlan: BaseStitchPlan;
  editLayer: StitchEditLayer;
  now?: string;
}): RestoreStitchEditingResult {
  const { basePlan, editLayer } = input;
  if (!basePlan || basePlan.schemaVersion !== STITCH_EDIT_SCHEMA_VERSION) {
    return { ok: false, issues: [issue('unsupported-base-schema', '基础针迹计划 schema 版本不受支持。')] };
  }
  if (!editLayer || editLayer.schemaVersion !== STITCH_EDIT_SCHEMA_VERSION) {
    return { ok: false, issues: [issue('unsupported-layer-schema', '针迹编辑层 schema 版本不受支持。')] };
  }
  if (!Array.isArray(basePlan.stitches) || basePlan.stitches.length === 0) {
    return { ok: false, issues: [issue('empty-base', '基础针迹计划没有针迹。')] };
  }
  const ids = new Set<string>();
  for (const stitch of basePlan.stitches) {
    if (!stitch || typeof stitch.id !== 'string' || stitch.id.length === 0) {
      return { ok: false, issues: [issue('invalid-base-stitch', '基础针迹计划包含缺少 id 的针迹。')] };
    }
    if (ids.has(stitch.id)) {
      return { ok: false, issues: [issue('duplicate-base-stitch-id', `基础针迹计划包含重复 id：${stitch.id}。`, { stitchId: stitch.id })] };
    }
    if (!isStitchKind(stitch.kind) || !validCoord(stitch.x) || !validCoord(stitch.y)) {
      return { ok: false, issues: [issue('invalid-base-stitch', `基础针迹 ${stitch.id} 的坐标或类型无效。`, { stitchId: stitch.id })] };
    }
    ids.add(stitch.id);
  }
  if (!Array.isArray(editLayer.operations) || !Array.isArray(editLayer.redo)) {
    return { ok: false, issues: [issue('invalid-layer', '针迹编辑层缺少 operations/redo 数组。')] };
  }
  if (!Number.isInteger(editLayer.revision) || editLayer.revision < 0) {
    return { ok: false, issues: [issue('invalid-layer-revision', '针迹编辑层 revision 无效。')] };
  }
  const built = buildFinalFromLayer(basePlan, editLayer);
  if (!built.ok) return { ok: false, issues: built.issues };
  if (editLayer.redo.length === 0) {
    return { ok: true, editing: { schemaVersion: STITCH_EDIT_SCHEMA_VERSION, basePlan, editLayer, finalDocument: built.finalDocument } };
  }
  // Redo is a stack. Later operations may depend on a stitch inserted by the next redo.
  const probe: StitchEditLayer = {
    ...editLayer,
    operations: [...editLayer.operations, ...[...editLayer.redo].reverse()],
    redo: [],
    revision: editLayer.revision + editLayer.redo.length,
  };
  const redoProbe = buildFinalFromLayer(basePlan, probe);
  if (!redoProbe.ok) return { ok: false, issues: redoProbe.issues };
  const editing: StitchEditingState = {
    schemaVersion: STITCH_EDIT_SCHEMA_VERSION,
    basePlan,
    editLayer,
    finalDocument: built.finalDocument,
  };
  return { ok: true, editing };
}

export function findIdentifiedStitch(stitches: readonly IdentifiedStitch[], stitchId: string): IdentifiedStitch | null {
  return stitches.find((stitch) => stitch.id === stitchId) ?? null;
}
