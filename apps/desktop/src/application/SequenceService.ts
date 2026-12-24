import { planSewingRows, sewingGeometry, type SewingRow, type ProjectSnapshot } from '@aemb/core';

export function sewingRows(project: ProjectSnapshot) {
  return [...project.embroidery.objects].sort((a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id));
}

export function moveInOrder(order: readonly string[], moving: readonly string[], target: string, after: boolean) {
  const group = new Set(moving);
  if (!group.size || group.has(target) || !order.includes(target)) return order;
  const rows = order.filter(id => group.has(id));
  if (rows.length !== group.size) return order;
  const remaining = order.filter(id => !group.has(id));
  remaining.splice(remaining.indexOf(target) + Number(after), 0, ...rows);
  return remaining;
}

/** Drag/drop uses embroidery IDs. Layer order and the actual stitch document are independent. */
export function validateOrder(project: ProjectSnapshot, ids: readonly string[]) {
  const rows = sewingRows(project);
  const positions = new Map(ids.map((id, index) => [id, index]));
  if (ids.length !== rows.length || positions.size !== rows.length || rows.some(row => !positions.has(row.id))) {
    return { changed: false, error: '绣序列表已变化，请重新排序。' };
  }
  const locked = new Set(project.design.objects.filter(item => item.locked).map(item => item.id));
  const changed = rows.filter((row, i) => ids[i] !== row.id);
  if (changed.some(row => locked.has(row.designObjectId))) {
    return { changed: false, error: '调整会改变锁定对象的绣序，请先解锁。' };
  }
  return { changed: changed.length > 0, error: '' };
}

export function applyOrder(draft: ProjectSnapshot, ids: readonly string[]) {
  const byId = new Map(draft.embroidery.objects.map(item => [item.id, item]));
  draft.embroidery.objects = ids.map((id, sequence) => {
    const row = byId.get(id)!;
    if (row.sequence !== sequence) row.status = 'stale';
    row.sequence = sequence;
    return row;
  });
}

/** Only fixed-size metadata per object crosses the worker boundary. */
export function sequenceInput(project: ProjectSnapshot) {
  const rows = sewingRows(project).map(({ id, designObjectId, sequence, threadColorId, startPoint, endPoint, stopAfter }) =>
    ({ id, designObjectId, sequence, threadColorId, startPoint, endPoint, stopAfter }));
  return { rows, paths: sewingGeometry(project.design) };
}

export function previewSequence(project: ProjectSnapshot) {
  return planSequence(sequenceInput(project));
}

/** Compare two overlap-safe candidates. Never optimize across a lock, stop or missing path. */
export function planSequence({ rows, paths }: ReturnType<typeof sequenceInput>) {
  const centers = new Map([...paths].map(([id, path]) => {
    const box = path.bounds;
    return [id, { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 }];
  }));
  function score(items: SewingRow[]) {
    let changes = 0;
    let distance = 0;
    for (let i = 1; i < items.length; i++) {
      const prev = items[i - 1]!;
      const current = items[i]!;
      if (prev.threadColorId !== current.threadColorId) changes++;
      const end = prev.endPoint ?? centers.get(prev.designObjectId);
      const start = current.startPoint ?? centers.get(current.designObjectId);
      if (start && end) distance += Math.hypot(start.x - end.x, start.y - end.y);
    }
    return { changes, distance };
  }

  const before = score(rows);
  const byId = new Map(rows.map(row => [row.id, row]));
  const groups: SewingRow[][] = [];
  let group: SewingRow[] = [];
  let fixed = 0;
  for (const row of rows) {
    const path = paths.get(row.designObjectId);
    if (!path || path.locked || row.stopAfter) {
      if (group.length) groups.push(group);
      groups.push([row]);
      group = [];
      fixed++;
    } else group.push(row);
  }
  if (group.length) groups.push(group);

  function candidate(preferShortTravel: boolean) {
    const ordered = groups.flatMap(objects => {
      if (objects.length < 2) return objects;
      const plan = planSewingRows(objects, paths, { preferShortTravel });
      return plan.orderedEmbroideryIds.map(id => byId.get(id)!);
    });
    return { ids: ordered.map(row => row.id), after: score(ordered) };
  }

  const choices = [candidate(false), candidate(true)];
  choices.sort((a, b) => a.after.changes - b.after.changes || a.after.distance - b.after.distance);
  const best = choices[0]!;
  const improved = best.after.changes < before.changes ||
    (best.after.changes === before.changes && best.after.distance < before.distance - 0.05);
  return { before, after: improved ? best.after : before, improved, fixed,
    ids: improved ? best.ids : rows.map(row => row.id) };
}
