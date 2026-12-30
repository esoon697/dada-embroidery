import {
  canonicalJson, fnv1a64, sewOutMetrics, type ProjectSnapshot, type SewOut, type SewOutTarget, type StitchMetrics,
} from '@aemb/core';
import { FABRIC_LABELS } from '../lib/fabricLabels';
import type { ThreadSheet } from './ThreadSheet';

export function sewOutTarget(project: ProjectSnapshot, sheet: ThreadSheet, metrics: StitchMetrics): SewOutTarget {
  const profile = project.embroidery.fabric;
  // Same design can run with a different hoop or physical spool assignment.
  // Local availability does not change the actual sewn sample.
  const setup = fnv1a64(canonicalJson({
    fabric: profile.id, hoop: project.runtime?.selectedHoopId ?? null, area: sheet.target,
    machine: project.runtime?.machineName ?? null,
    steps: sheet.steps.map(step => step.assignment ?? null),
  }));
  return {
    reference: sheet.reference, setup,
    fabric: FABRIC_LABELS[profile.id]?.name ?? profile.name, hoop: sheet.target,
    normal: sheet.normal, trims: metrics.trimCount, changes: metrics.colorChanges,
    width: Number(sheet.widthMm.toFixed(2)), height: Number(sheet.heightMm.toFixed(2)),
    estimatedSeconds: metrics.estimatedSeconds,
  };
}

export function sameSetup(a: SewOutTarget, b: SewOutTarget) {
  return a.reference === b.reference && a.setup === b.setup;
}

export function latestSample(project: ProjectSnapshot, target: SewOutTarget) {
  const rows = project.sewOuts ?? [];
  for (let i = rows.length - 1; i >= 0; --i) if (sameSetup(rows[i].target, target)) return rows[i];
}

export function sewOutSummary(row?: SewOut) {
  if (!row) return '本版与当前配置暂无试绣记录';
  const a = row.actual, m = sewOutMetrics(row);
  return [
    a.verdict === 'accept' ? '操作员确认样件合格' : '样件需返工',
    a.machine, a.material, '衬料 ' + a.backing, '线材 ' + a.thread,
    '实耗 ' + a.seconds + ' 秒', Math.round(m.throughput) + ' 针/分', '断线 ' + a.breaks + ' 次',
    '宽高偏差 ' + m.widthError.toFixed(2) + ' / ' + m.heightError.toFixed(2) + ' mm',
    ...a.defects,
  ].join(' · ');
}

/** Compare repeat runs only when both the design setup and actual production conditions match. */
export function repeatRuns(rows: readonly SewOut[], latest: SewOut) {
  const condition = (row: SewOut) => {
    const { machine, material, backing, thread, speed } = row.actual;
    return JSON.stringify([machine, material, backing, thread, speed]);
  };
  const key = condition(latest);
  const same = rows.filter(row => sameSetup(row.target, latest.target) && condition(row) === key);
  if (same.length < 2) return;
  const seconds = same.map(row => row.actual.seconds).sort((a,b) => a-b);
  const mid = Math.floor(seconds.length / 2);
  const first = same[0].actual, last = latest.actual;
  return {
    count: same.length, medianSeconds: (seconds[mid] + seconds[Math.floor((seconds.length - 1) / 2)]) / 2,
    secondsDelta: last.seconds - first.seconds, breaksDelta: last.breaks - first.breaks,
    accepted: same.filter(row => row.actual.verdict === 'accept').length,
  };
}
