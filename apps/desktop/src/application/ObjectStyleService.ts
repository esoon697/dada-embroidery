import { isOutlineStitch, type EmbroideryObject, type ProjectSnapshot, type StitchType } from '@aemb/core';

export type ObjectStylePatch = { threadColorId?: string; stitchType?: StitchType };

/** Validate the entire selection before writing any style. Never silently skip a locked row. */
export function planObjectStyle(
  project: ProjectSnapshot,
  ids: readonly string[],
  patch: ObjectStylePatch,
  supported: readonly StitchType[],
) {
  const selected = new Set(ids);
  const paths = project.design.objects.filter(item => selected.has(item.id));
  const rows = project.embroidery.objects.filter(item => selected.has(item.designObjectId));
  const thread = project.embroidery.threadPalette.find(item => item.id === patch.threadColorId);
  let error = '';
  if (!selected.size || paths.length !== selected.size || paths.some(item => item.type !== 'path') ||
      new Set(rows.map(item => item.designObjectId)).size !== selected.size) {
    error = '请只选择带针法的图案对象。';
  } else if (paths.some(item => item.locked)) {
    error = '选区含锁定对象，请先排除或解锁。';
  } else if (patch.threadColorId !== undefined && !thread) {
    error = '目标绣线已不存在，请重新选择。';
  } else if (patch.stitchType !== undefined && !supported.includes(patch.stitchType)) {
    error = '当前引擎不支持此针法。';
  } else if (patch.stitchType && !isOutlineStitch(patch.stitchType)
      && paths.some(item => item.type === 'path' && item.openContours)) {
    error = '选区含开放路径，请选择轮廓针法。';
  }
  const changes = new Map<string, Pick<EmbroideryObject, 'threadColorId' | 'stitchType'>>();
  if (!error) {
    for (const row of rows) {
      const threadColorId = patch.threadColorId ?? row.threadColorId;
      const stitchType = patch.stitchType ?? row.stitchType;
      if (threadColorId !== row.threadColorId || stitchType !== row.stitchType) {
        changes.set(row.id, { threadColorId, stitchType });
      }
    }
  }
  return { error, changes, thread };
}

export function applyObjectStyle(draft: ProjectSnapshot, plan: ReturnType<typeof planObjectStyle>) {
  const designs = new Map(draft.design.objects.map(item => [item.id, item]));
  const now = new Date().toISOString();
  for (const row of draft.embroidery.objects) {
    const change = plan.changes.get(row.id);
    if (!change) continue;
    const design = designs.get(row.designObjectId);
    if (design?.type === 'path' && plan.thread && row.threadColorId !== change.threadColorId) {
      design.fillColor = plan.thread.hex;
      design.updatedAt = now;
    }
    Object.assign(row, change, { status: 'stale', manuallyEdited: true });
  }
}
