import { MACHINE_RHYTHM } from './metrics.js';

/** Measurements from a single completed run. Keep separate from software quality reports. */
export type SewOutTarget = {
  reference: string;
  setup: string;
  fabric: string;
  hoop: string;
  normal: number;
  trims: number;
  changes: number;
  width: number;
  height: number;
  estimatedSeconds: number;
};

export const SEW_OUT_DEFECTS = ['起皱', '露底', '套色偏移', '线色偏差', '浮线', '剪线异常', '轮廓失真', '其他'] as const;
export type SewOutMeasurement = {
  machine: string;
  material: string;
  backing: string;
  thread: string;
  speed: number;
  seconds: number;
  breaks: number;
  width: number;
  height: number;
  defects: string[];
  notes: string;
  verdict: 'accept' | 'rework';
};
export type SewOut = { id: string; createdAt: string; target: SewOutTarget; actual: SewOutMeasurement };

function text(value: unknown, length: number, optional = false) {
  return typeof value === 'string' && value.length <= length && (optional || !!value.trim());
}

function range(value: number, max: number, zero = false) {
  return Number.isFinite(value) && value <= max && (zero ? value >= 0 : value > 0);
}

export function validSewOut(row: SewOut): boolean {
  const t = row?.target, a = row?.actual;
  return !!t && !!a && text(row.id, 80) && text(row.createdAt, 40) && Number.isFinite(Date.parse(row.createdAt)) &&
    typeof t.reference === 'string' && /^[A-F0-9]{4}(-[A-F0-9]{4}){2}$/.test(t.reference) &&
    typeof t.setup === 'string' && /^[0-9a-f]{16}$/.test(t.setup) &&
    text(t.fabric, 100) && text(t.hoop, 100) && Number.isSafeInteger(t.normal) && t.normal > 0 &&
    [t.trims, t.changes].every(n => Number.isSafeInteger(n) && n >= 0) &&
    range(t.estimatedSeconds, 1e9) && [t.width, t.height].every(n => range(n, 100000, true)) &&
    [a.machine, a.material, a.backing, a.thread].every(v => text(v, 120)) &&
    text(a.notes, 500, true) && range(a.speed, 10000) && range(a.seconds, 1e8) &&
    Number.isSafeInteger(a.breaks) && range(a.breaks, 1000000, true) &&
    range(a.width, 100000, t.width === 0) && range(a.height, 100000, t.height === 0) &&
    Array.isArray(a.defects) && a.defects.length <= SEW_OUT_DEFECTS.length &&
    new Set(a.defects).size === a.defects.length && a.defects.every(d => SEW_OUT_DEFECTS.some(v => v === d)) &&
    (a.verdict === 'rework' || (a.verdict === 'accept' && !a.defects.length));
}

export function sewOutMetrics({ target: t, actual: a }: SewOut) {
  const overhead = Math.max(0, t.estimatedSeconds - t.normal / MACHINE_RHYTHM.normalStitchesPerSecond);
  const predicted = t.normal * 60 / a.speed + overhead;
  const throughput = t.normal * 60 / a.seconds;
  return {
    predicted, throughput, utilization: throughput / a.speed,
    timeError: (a.seconds - predicted) / predicted,
    widthError: a.width - t.width, heightError: a.height - t.height,
    breaksPer10k: a.breaks * 10000 / t.normal,
  };
}
