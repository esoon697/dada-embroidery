import { findHoop, type ProjectSnapshot, type ThreadColor } from '@aemb/core';
import { StitchPlanService } from './StitchPlanService';
import { designReference } from './DesignReference';
import { measuredHex, spoolKey, type Spool } from './ThreadChart';
import { matchStatus, stockIndex, type ThreadMatch } from './ThreadMatch';

type ThreadStep = ThreadMatch & {
  action: '起绣' | '换色' | '停机' | '核对线色';
  thread?: ThreadColor;
  count: number;
};

function size(width: number, height: number) {
  return `${Number(width.toFixed(1))} × ${Number(height.toFixed(1))} mm`;
}

/** Follow actual commands, not object boundaries. Independent objects may share a spool. */
export function buildThreadSheet(project: ProjectSnapshot, stock: Spool[] | null = []) {
  const stitches = StitchPlanService.effectiveStitches(project);
  const blocks = StitchPlanService.effectiveColorBlocks(project);
  const palette = new Map(project.embroidery.threadPalette.map(thread => [thread.id, thread]));
  const steps: ThreadStep[] = [];
  let row: ThreadStep = { action: '起绣', count: 0 };
  let blockIndex = 0;
  let threadId: string | undefined;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  let normal = 0;
  for (const [index, stitch] of stitches.entries()) {
    if (stitch.kind === 'color-change' || stitch.kind === 'stop') {
      if (row.count || row.action !== '起绣') steps.push(row);
      row = { action: stitch.kind === 'stop' ? '停机' : '换色', count: 0 };
      continue;
    }
    if (stitch.kind !== 'normal') continue;
    while (blockIndex < blocks.length && blocks[blockIndex]!.endStitch < index) blockIndex++;
    const block = blocks[blockIndex];
    const id = block && block.startStitch <= index ? block.threadColorId : undefined;
    if (row.count && id !== threadId) {
      // Changing thread metadata without a machine command needs operator review.
      steps.push(row);
      row = { action: '核对线色', count: 0 };
    }
    if (!row.count) {
      threadId = id;
      row.thread = id ? palette.get(id) : undefined;
    }
    row.count++;
    normal++;
    left = Math.min(left, stitch.x);
    top = Math.min(top, stitch.y);
    right = Math.max(right, stitch.x);
    bottom = Math.max(bottom, stitch.y);
  }
  if (row.count || row.action !== '起绣') steps.push(row);
  const hoop = findHoop(project.runtime?.selectedHoopId);
  const area = hoop ?? project.design.canvas;
  const target = `${hoop ? '绣框' : '画布'} ${size(area.widthMm, area.heightMm)}`;
  const footprint = normal ? size(right - left, bottom - top) : '—';
  const review = steps.some(step => step.action === '核对线色' || (step.count && !step.thread));
  const inventory = stock && stockIndex(stock);
  type Supply = Omit<ThreadStep, 'action'> & { steps: number[] };
  const bySpool = new Map<string, Supply>();
  steps.forEach((step, index) => {
    if (!step.count) return;
    const { thread } = step;
    const match = thread ? matchStatus(thread, inventory) : { stockNote: '线色待确认' };
    Object.assign(step, match);
    // Keep differing references for the same number visible for reconciliation.
    const key = step.assignment ? spoolKey(step.assignment) + JSON.stringify([step.assignment.hex.toLowerCase(), step.assignment.name, step.assignment.measured])
      : thread ? 'design:' + thread.id : 'unknown:' + index;
    let supply = bySpool.get(key);
    if (!supply) {
      supply = { thread, ...match, count: 0, steps: [] };
      bySpool.set(key, supply);
    }
    supply.steps.push(index + 1);
    supply.count += step.count;
  });
  return { widthMm: normal ? right - left : 0, heightMm: normal ? bottom - top : 0, steps, supplies: [...bySpool.values()], normal, target, footprint, review,
    reference: normal ? designReference(project) : '' };
}

export type ThreadSheet = ReturnType<typeof buildThreadSheet>;

export function threadName(thread: ThreadColor) {
  // Sampled thread names contain the original hex value, which can change during editing.
  return thread.name.replace(/\s*#[a-f\d]{6}$/i, '').trim() || '自定义';
}

export function threadSheetText(sheet: ThreadSheet, name: string, status: string) {
  const clean = (value: string) => value.replace(/[\t\r\n]+/g, ' ').replace(/^(?=\s*[=+@\-＝＋＠－])/, "'");
  return [
    `${clean(name)} · 上机换线单`,
    ...(sheet.reference ? ['绣版号 ' + sheet.reference] : []),
    `实际绣幅 ${sheet.footprint} · ${sheet.target} · 普通针 ${sheet.normal}`,
    status,
    '顺序\t操作\t设计色\t普通针\t实物线色\t备线提示',
    ...sheet.steps.map(({ action, thread, count, assignment, stockNote }, index) =>
      [index + 1, action, thread ? clean(threadName(thread) + ' ' + thread.hex) : count ? '线色待确认' : '—', count,
        assignment ? clean([assignment.brand, assignment.code, assignment.name, measuredHex(assignment), assignment.measured && '实测批号 ' + assignment.measured.lot].filter(Boolean).join(' ')) : '—',
        stockNote ?? (assignment ? '有货' : '—')].join('\t')),
    ...(sheet.review ? ['有线色缺失或未找到对应换色指令，请核对后再上机。'] : []),
    'DST 不保存实际线色。请按实物线卡核对，先用目标面料试绣。',
  ].join('\n');
}
