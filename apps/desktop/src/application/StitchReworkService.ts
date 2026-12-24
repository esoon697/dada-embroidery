import {
  canonicalJson, createBaseStitchPlan, createEmptyStitchEditLayer, createStitchEditingState,
  restoreStitchEditingState, type BaseStitchPlan, type IdentifiedStitch, type ProjectSnapshot,
  type StitchEditOperation, type StitchEditingState, type StitchPlanMeta,
} from '@aemb/core';

type Result = { ok: true; editing: StitchEditingState } | { ok: false; reason: string };

function stitchGroups(base: BaseStitchPlan, affected: Set<string>) {
  const groups = new Map<string, IdentifiedStitch[]>();
  for (const stitch of base.stitches) {
    if (!stitch.sourceObjectId || !affected.has(stitch.sourceObjectId) || stitch.kind !== 'normal') continue;
    const group = groups.get(stitch.sourceObjectId);
    if (group) group.push(stitch);
    else groups.set(stitch.sourceObjectId, [stitch]);
  }
  return groups;
}

function targets(op: StitchEditOperation): (string | null)[] {
  switch (op.type) {
    case 'insert': return [op.afterStitchId];
    case 'delete': return op.stitchIds;
    default: return op.targets.map(target => target.stitchId);
  }
}

/** Reuse IDs only for verified normal stitches. Global travel events are replanned. */
export function prepareStitchRework(
  project: ProjectSnapshot,
  nextPlan: StitchPlanMeta,
  output: Pick<ProjectSnapshot, 'stitches' | 'colorBlocks'>,
  replace = false,
): Result {
  const basePlan = createBaseStitchPlan({ plan: nextPlan, stitches: output.stitches, colorBlocks: output.colorBlocks });
  const old = project.stitchEditing;
  if (replace || !old || (!old.editLayer.operations.length && !old.editLayer.redo.length)) {
    return { ok: true, editing: createStitchEditingState(basePlan, nextPlan.createdAt) };
  }
  const plan = project.runtime?.plan;
  const previous = plan?.parameterSnapshot;
  const next = nextPlan.parameterSnapshot;
  if (!previous || !next || !plan || plan.id !== old.basePlan.planId ||
      old.editLayer.basePlanId !== plan.id || old.editLayer.baseInputDigest !== plan.inputDigest ||
      plan.inputDigest !== old.basePlan.inputDigest || plan.projectId !== nextPlan.projectId ||
      nextPlan.projectId !== project.manifest.id || old.basePlan.projectId !== project.manifest.id ||
      previous.hashVersion !== next.hashVersion || canonicalJson(previous.engine) !== canonicalJson(next.engine) ||
      canonicalJson(previous.fabric) !== canonicalJson(next.fabric) || canonicalJson(previous.canvas) !== canonicalJson(next.canvas)) {
    return { ok: false, reason: '基础计划、引擎、面料或画布已变化，无法安全迁移手修。' };
  }

  const layer = old.editLayer;
  const operations = [...layer.operations, ...[...layer.redo].reverse()];
  const needed = new Set(operations.flatMap(targets));
  const owners = new Map<string, string>();
  for (const s of old.basePlan.stitches) {
    if (s.sourceObjectId && needed.has(s.id)) owners.set(s.id, s.sourceObjectId);
  }
  const affected = new Set(owners.values());
  const original = stitchGroups(old.basePlan, affected);
  const updated = stitchGroups(basePlan, affected);
  const priorRows = new Map(previous.objects.map(row => [row.designObjectId, row]));
  const nextRows = new Map(next.objects.map(row => [row.designObjectId, row]));
  if (priorRows.size !== previous.objects.length || nextRows.size !== next.objects.length) {
    return { ok: false, reason: '同一区域对应多个刺绣对象，无法确定手修归属。' };
  }

  const valid = new Map<string, string>();
  for (const [id, before] of original) {
    const after = updated.get(id);
    const a = priorRows.get(id);
    const b = nextRows.get(id);
    if (!after || !a || !b || before.length !== after.length) continue;
    // Position in the sequence may change. The object-local inputs must still agree.
    if (canonicalJson({ ...a, sequence: b.sequence, zOrder: b.zOrder }) !== canonicalJson(b)) continue;
    if (before.some((s, i) => s.x !== after[i]!.x || s.y !== after[i]!.y || s.role !== after[i]!.role)) continue;
    for (let i = 0; i < before.length; i++) {
      const priorId = before[i]!.id;
      after[i]!.id = priorId;
      if (needed.has(priorId)) valid.set(priorId, id);
    }
  }

  for (const op of operations) {
    for (const id of targets(op)) {
      const owner = id && valid.get(id);
      if (!owner) {
        const name = id && project.design.objects.find(obj => obj.id === owners.get(id))?.name;
        return { ok: false, reason: name ? '「' + name + '」的基础针迹或连接指令无法对应。' : '手修目标已删除或缺少可靠的区域对应。' };
      }
      if (op.type === 'insert') {
        if (op.stitch.sourceObjectId && op.stitch.sourceObjectId !== owner) {
          return { ok: false, reason: '插入针迹与定位点分属不同区域。' };
        }
        valid.set(op.stitch.id, owner);
      }
    }
  }
  const restored = restoreStitchEditingState({
    basePlan,
    editLayer: {
      ...createEmptyStitchEditLayer(basePlan, nextPlan.createdAt),
      operations: structuredClone(layer.operations),
      redo: structuredClone(layer.redo),
      revision: layer.revision,
    },
  });
  return restored.ok ? restored : { ok: false, reason: '新针迹无法完整回放现有手修记录。' };
}
