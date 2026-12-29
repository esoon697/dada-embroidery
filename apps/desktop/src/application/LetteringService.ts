import {
  boundsOfRings, createEmbroideryObject, createPathObject, newId, nextZOrder,
  findHoop, objectBounds, pathParts, validLettering,
  type EmbroideryObject, type LetteringSettings, type PathObject, type ProjectSnapshot, type Vec2,
} from '@aemb/core';
import { StitchPlanService } from './StitchPlanService';

type Matrix = [number, number, number, number];
const identity: Matrix = [1, 0, 0, 1];

/** Store the linear part only. Translation is recovered from the current ink bounds. */
export function transformLettering(path: PathObject, [a,b,c,d]: Matrix) {
  if (!path.lettering) return;
  const [e,f,g,h] = path.lettering.matrix ?? identity;
  path.lettering = { ...path.lettering, matrix: [a*e+b*g, a*f+b*h, c*e+d*g, c*f+d*h] };
}

export function letteringLimit(project: ProjectSnapshot, { minX, minY, maxX, maxY }: ReturnType<typeof boundsOfRings>) {
  const canvas = project.design.canvas;
  const hoop = findHoop(project.runtime?.selectedHoopId);
  const exceeds = (area: typeof canvas) => minX < -1e-6 || minY < -1e-6 ||
    maxX > area.widthMm + 1e-6 || maxY > area.heightMm + 1e-6;
  return exceeds(canvas) ? { label: '画布', ...canvas } :
    hoop && exceeds(hoop) ? { label: '绣框', ...hoop } : null;
}

export function placeLettering(parts: Vec2[][][], project: ProjectSnapshot, target: PathObject | null) {
  const [a,b,c,d] = target?.lettering?.matrix ?? identity;
  const map = (input: Vec2[][][], fn: (pt: Vec2) => Vec2) =>
    input.map(part => part.map(ring => ring.map(fn)));
  const oriented = map(parts, ({ x, y }) => ({ x: a*x + b*y, y: c*x + d*y }));
  const bounds = boundsOfRings(oriented.flat());
  const prev = target && objectBounds(target);
  const canvas = project.design.canvas;
  const hoop = findHoop(project.runtime?.selectedHoopId) ?? canvas;
  const dx = ((prev ? prev.minX + prev.maxX : Math.min(canvas.widthMm, hoop.widthMm)) - bounds.minX - bounds.maxX) / 2;
  const dy = ((prev ? prev.minY + prev.maxY : Math.min(canvas.heightMm, hoop.heightMm)) - bounds.minY - bounds.maxY) / 2;
  return map(oriented, ({ x,y }) => ({ x: x + dx, y: y + dy }));
}

export type LetteringInput = {
  target: PathObject | null;
  settings: LetteringSettings;
  parts: Vec2[][][];
  threadId: string;
};

function editableLine(project: ProjectSnapshot, target: PathObject) {
  const path = project.design.objects.find(o => o.id === target.id);
  const row = project.embroidery.objects.find(o => o.designObjectId === target.id);
  if (!path || path.type !== 'path' || !row || path.updatedAt !== target.updatedAt || !validLettering(path)) {
    throw new Error('绣字对象已变化，请重新选择。');
  }
  if (path.locked) throw new Error('请先解锁绣字对象。');
  return { path, row };
}

function checkSource(project: ProjectSnapshot) {
  if (StitchPlanService.isRawMachinePlan(project.runtime?.plan)) {
    throw new Error('原始机器针迹无法直接合入绣字，请先在素材中转换为图形。');
  }
}

/** Resolve IDs and validate before entering history. Returning null avoids empty undo entries. */
export function prepareLettering(project: ProjectSnapshot, input: LetteringInput) {
  checkSource(project);
  const { target, settings, parts, threadId } = input;
  const existing = target && editableLine(project, target);
  const thread = project.embroidery.threadPalette.find(item => item.id === threadId);
  if (!thread) throw new Error('找不到所选绣线，请重新选色。');
  const name = '绣字 · ' + settings.text;
  const rings = parts.flat();
  if (!rings.length || rings.some(ring => ring.length < 3 || ring.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y)))) {
    throw new Error('文字轮廓无效，请更换字体或内容。');
  }
  const limit = letteringLimit(project, boundsOfRings(rings));
  if (limit) throw new Error('绣字超出' + limit.label + '，请缩小字高或字距。');
  const path = existing ? { ...existing.path, updatedAt: new Date().toISOString() } : createPathObject({
    name, rings, fillColor: thread.hex, sourceRef: { kind: 'manual', tool: 'lettering' }, zOrder: nextZOrder(project.design),
  });
  const prev = existing?.path.lettering;
  const sameText = prev && prev.text === settings.text && prev.heightMm === settings.heightMm &&
    prev.spacingMm === settings.spacingMm && prev.font === settings.font;
  if (sameText && existing?.row.threadColorId === threadId) return null;
  if (!sameText) {
    if (prev) {
      const oldName = '绣字 · ' + prev.text;
      const suffix = path.name.slice(oldName.length);
      if (path.name.startsWith(oldName) && /^( 副本)*$/.test(suffix)) path.name = name + suffix;
    }
    path.rings = rings;
    path.lettering = {
      text: settings.text, font: settings.font, heightMm: settings.heightMm, spacingMm: settings.spacingMm,
      ringCounts: parts.map(part => part.length), ...(prev?.matrix && { matrix: prev.matrix }),
    };
  }
  if (!validLettering(path)) throw new Error('请检查文字、字体、字高和字距。');
  path.fillColor = thread.hex;
  const sequence = project.embroidery.objects.reduce((next, item) => Math.max(next, item.sequence + 1), 0);
  const row: EmbroideryObject = existing
    ? { ...existing.row, threadColorId: threadId, status: 'stale' }
    : createEmbroideryObject(path.id, threadId, 'tatami', sequence);
  return { id: path.id, apply(draft: ProjectSnapshot) {
    if (existing) {
      draft.design.objects = draft.design.objects.map(obj => obj.id === path.id ? path : obj);
      draft.embroidery.objects = draft.embroidery.objects.map(obj => obj.id === row.id ? row : obj);
    } else {
      draft.design.objects.push(path);
      draft.embroidery.objects.push(row);
    }
  } };
}

/** Release every connected outline as a regular path, with its own holes and sewing row. */
export function prepareOutlineConversion(project: ProjectSnapshot, target: PathObject) {
  checkSource(project);
  const { path, row } = editableLine(project, target);
  const parts = pathParts(path);
  const paths = parts.map((rings, index) => {
    const next: PathObject = { ...path, id: index ? newId('obj') : path.id,
      name: path.name + ' · 轮廓 ' + (index + 1), rings, zOrder: path.zOrder + index,
      sourceRef: { kind: 'manual', tool: 'outline' }, updatedAt: new Date().toISOString() };
    delete next.lettering;
    return next;
  });
  const rows = paths.map((part, index) => {
    const next = structuredClone(row);
    next.id = index ? newId('emb') : row.id;
    next.designObjectId = part.id;
    next.sequence = row.sequence + index;
    next.status = 'stale';
    delete next.provenance;
    if (index) { delete next.startPoint; next.trimBefore = true; }
    if (index < parts.length - 1) { delete next.endPoint; next.trimAfter = false; next.stopAfter = false; }
    return next;
  });
  return (draft: ProjectSnapshot) => {
    const offset = paths.length - 1;
    for (const obj of draft.design.objects) if (obj.zOrder > path.zOrder) obj.zOrder += offset;
    for (const obj of draft.embroidery.objects) if (obj.sequence > row.sequence) obj.sequence += offset;
    draft.design.objects = draft.design.objects.flatMap<import('@aemb/core').DesignObject>(obj => obj.id === path.id ? paths : [obj]);
    draft.embroidery.objects = draft.embroidery.objects.flatMap(obj => obj.id === row.id ? rows : [obj]);
  };
}
