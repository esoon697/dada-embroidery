import type { DesignDocument } from './design.js';
import type { EmbroideryDocument } from './embroidery.js';
import type { ColorBlock, Stitch } from './stitch.js';
import { computeStatistics } from './stitch.js';
import { decodeDst, encodeDst } from './dst.js';
import { digitize } from './digitize.js';
import { newId } from './ids.js';

export type QualityStatus = 'pass' | 'warn' | 'fail' | 'info';

export type QualityCheck = {
  id: string;
  label: string;
  status: QualityStatus;
  detail: string;
  metrics?: Record<string, number | string | boolean>;
};

export type QualityReport = {
  id: string;
  createdAt: string;
  name: string;
  engine: { id: string; version: string };
  checks: QualityCheck[];
  metrics: {
    stitchCount: number;
    jumpCount: number;
    trimCount: number;
    colorChanges: number;
    colorBlocks: number;
    maxStitchMm: number;
    tinyStitches: number;
    longStitches: number;
    estimatedThreadM: number;
    durationS: number;
    widthMm: number;
    heightMm: number;
  };
  score: number;
  passed: boolean;
  notes: string[];
};

export type QualityInput = {
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  stitches: readonly Stitch[];
  colorBlocks?: readonly ColorBlock[];
  name?: string;
  /** When true, re-digitizes the input and compares fingerprints. */
  checkDeterminism?: boolean;
  /** Optional hoop/machine area override in millimetres. */
  machineAreaMm?: { width: number; height: number };
};

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function sewingBounds(stitches: readonly Stitch[]): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  count: number;
} {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let count = 0;
  for (const stitch of stitches) {
    if (stitch.kind !== 'normal') continue;
    count += 1;
    if (stitch.x < minX) minX = stitch.x;
    if (stitch.y < minY) minY = stitch.y;
    if (stitch.x > maxX) maxX = stitch.x;
    if (stitch.y > maxY) maxY = stitch.y;
  }
  if (count === 0) return { minX: 0, maxX: 0, minY: 0, maxY: 0, count: 0 };
  return { minX, maxX, minY, maxY, count };
}

function estimateThreadMetres(stitches: readonly Stitch[]): number {
  let length = 0;
  let previous: Stitch | null = null;
  for (const stitch of stitches) {
    if (stitch.kind === 'normal') {
      if (previous) length += Math.hypot(stitch.x - previous.x, stitch.y - previous.y);
      previous = stitch;
    } else if (stitch.kind === 'jump' || stitch.kind === 'trim' || stitch.kind === 'color-change') {
      previous = null;
    }
  }
  // Upper-thread consumption is approximated as 1.6x the embroidery path.
  return round((length / 1000) * 1.6, 1);
}

export function runQualityChecks(input: QualityInput): QualityReport {
  const { design, embroidery, stitches } = input;
  const colorBlocks = input.colorBlocks ?? [];
  const stats = computeStatistics(stitches, colorBlocks);
  const checks: QualityCheck[] = [];
  const bounds = sewingBounds(stitches);
  const maxStitchLength = embroidery.objects.reduce(
    (max, object) => Math.max(max, object.parameters.maxStitchLengthMm),
    7,
  );
  const longStitches = stitches.filter((stitch, index) => {
    if (stitch.kind !== 'normal') return false;
    const previous = findPreviousSewing(stitches, index);
    if (!previous) return false;
    return Math.hypot(stitch.x - previous.x, stitch.y - previous.y) > maxStitchLength + 0.5;
  }).length;
  const tinyStitches = stitches.filter((stitch, index) => {
    if (stitch.kind !== 'normal') return false;
    const previous = findPreviousSewing(stitches, index);
    if (!previous) return false;
    return Math.hypot(stitch.x - previous.x, stitch.y - previous.y) < 0.4;
  }).length;

  checks.push({
    id: 'stitches-present',
    label: '缝制针迹存在',
    status: stats.normal > 0 ? 'pass' : 'fail',
    detail: stats.normal > 0 ? `生成 ${stats.normal} 个缝制针迹` : '没有缝制针迹，无法导出上机文件',
    metrics: { normal: stats.normal },
  });

  const densityWarnings = embroidery.objects.filter(
    (object) => object.parameters.densityMm < 0.2 || object.parameters.densityMm > 1.2,
  );
  checks.push({
    id: 'density-range',
    label: '针迹密度在工艺范围',
    status: densityWarnings.length === 0 ? 'pass' : 'warn',
    detail:
      densityWarnings.length === 0
        ? '所有对象密度在 0.2–1.2 mm'
        : `${densityWarnings.length} 个对象密度超出推荐范围：${densityWarnings
            .map((object) => object.parameters.densityMm.toFixed(2))
            .join(', ')} mm`,
  });

  checks.push({
    id: 'stitch-length',
    label: '单针长度检查',
    status: longStitches === 0 ? 'pass' : longStitches > stats.normal * 0.05 ? 'fail' : 'warn',
    detail:
      longStitches === 0
        ? `没有超过 ${maxStitchLength.toFixed(1)} mm 的单针`
        : `${longStitches} 针超过 ${maxStitchLength.toFixed(1)} mm（可能勾丝/断线）`,
    metrics: { longStitches, maxStitchLengthMm: maxStitchLength },
  });

  checks.push({
    id: 'tiny-stitches',
    label: '过短针迹检查',
    status: tinyStitches === 0 ? 'pass' : tinyStitches > stats.normal * 0.05 ? 'warn' : 'pass',
    detail: tinyStitches === 0 ? '没有 0.4 mm 以下的碎针' : `存在 ${tinyStitches} 个过短针迹（可能造成针孔密集）`,
    metrics: { tinyStitches },
  });

  const jumpRuns = countJumpRuns(stitches);
  checks.push({
    id: 'trim-coverage',
    label: '跳针/剪线检查',
    status: jumpRuns.longestWithoutTrim > 40 ? 'warn' : 'pass',
    detail: `共 ${jumpRuns.runs} 段跳针，最长未剪线 ${jumpRuns.longestWithoutTrim} 针`,
    metrics: { runs: jumpRuns.runs, longestWithoutTrim: jumpRuns.longestWithoutTrim, trims: stats.trim },
  });

  // A colour change record is only expected where the thread actually changes;
  // a trim inside one thread run starts a new block without a colour change.
  const expectedColorChanges = colorBlocks.reduce(
    (total, block, index) =>
      index > 0 && block.threadColorId !== colorBlocks[index - 1]!.threadColorId ? total + 1 : total,
    0,
  );
  checks.push({
    id: 'color-sequence',
    label: '换色顺序检查',
    status: stats.colorBlocks > 0 && stats.colorChanges === expectedColorChanges ? 'pass' : 'warn',
    detail: `${stats.colorBlocks} 个色块，${stats.colorChanges} 次换色`,
    metrics: { colorBlocks: stats.colorBlocks, colorChanges: stats.colorChanges },
  });

  const area = input.machineAreaMm ?? {
    width: Math.min(design.canvas.widthMm, 400),
    height: Math.min(design.canvas.heightMm, 400),
  };
  const inside =
    bounds.count === 0 ||
    (bounds.minX >= -0.01 &&
      bounds.minY >= -0.01 &&
      bounds.maxX <= area.width + 0.01 &&
      bounds.maxY <= area.height + 0.01);
  checks.push({
    id: 'fit-area',
    label: '绣框范围检查',
    status: inside ? 'pass' : 'fail',
    detail: inside
      ? `图案 ${round(bounds.maxX - bounds.minX, 1)}×${round(bounds.maxY - bounds.minY, 1)} mm 在 ${area.width}×${area.height} mm 范围内`
      : `图案超出 ${area.width}×${area.height} mm 绣框范围`,
    metrics: {
      widthMm: round(bounds.maxX - bounds.minX, 1),
      heightMm: round(bounds.maxY - bounds.minY, 1),
    },
  });

  if (input.checkDeterminism && embroidery.objects.length > 0) {
    const first = digitize({ design, embroidery });
    const second = digitize({ design, embroidery });
    const same =
      first.meta.fingerprint === second.meta.fingerprint && first.stitches.length === second.stitches.length;
    checks.push({
      id: 'determinism',
      label: '制版可重复性',
      status: same ? 'pass' : 'fail',
      detail: same ? `两次制版指纹一致 (${first.meta.fingerprint})` : '相同输入产生不同结果，违反确定性要求',
      metrics: { fingerprint: first.meta.fingerprint },
    });
  }

  if (stats.normal > 0) {
    try {
      const bytes = encodeDst(stitches, { name: input.name ?? 'QUALITY' });
      const decoded = decodeDst(bytes);
      const decodedStitches = decoded.stitches.filter((stitch) => stitch.kind === 'normal').length;
      const ok = decodedStitches === stats.normal && decoded.warnings.length === 0;
      checks.push({
        id: 'dst-roundtrip',
        label: 'DST 回读校验',
        status: ok ? 'pass' : 'fail',
        detail: ok
          ? `导出 ${bytes.length} 字节，回读 ${decodedStitches} 针一致`
          : `回读针数 ${decodedStitches} 与源 ${stats.normal} 不一致${
              decoded.warnings.length ? `（${decoded.warnings[0]}）` : ''
            }`,
        metrics: { bytes: bytes.length, decoded: decodedStitches },
      });
    } catch (error) {
      checks.push({
        id: 'dst-roundtrip',
        label: 'DST 回读校验',
        status: 'fail',
        detail: `DST 编码/回读失败：${(error as Error).message}`,
      });
    }
  }

  const errors = checks.filter((check) => check.status === 'fail').length;
  const warnings = checks.filter((check) => check.status === 'warn').length;
  const score = Math.max(0, Math.round(100 - errors * 30 - warnings * 8));
  return {
    id: newId('rep'),
    createdAt: new Date().toISOString(),
    name: input.name ?? design.metadata.name ?? 'Untitled',
    engine: { id: 'builtin-digitizer', version: '0.1.0' },
    checks,
    metrics: {
      stitchCount: stats.normal,
      jumpCount: stats.jump,
      trimCount: stats.trim,
      colorChanges: stats.colorChanges,
      colorBlocks: stats.colorBlocks,
      maxStitchMm: round(maxStitchLength, 2),
      tinyStitches,
      longStitches,
      estimatedThreadM: estimateThreadMetres(stitches),
      durationS: round((stats.normal / 850) * 60, 1),
      widthMm: round(bounds.maxX - bounds.minX, 1),
      heightMm: round(bounds.maxY - bounds.minY, 1),
    },
    score,
    passed: errors === 0,
    notes: [
      '自动检查不能替代试绣；上机前请确认面料、衬纸、张力和针型。',
      stats.normal > 20000 ? '针数较多，建议拆分或降低密度以控制断线风险。' : '针数在常见家用机范围内。',
    ],
  };
}

function findPreviousSewing(stitches: readonly Stitch[], index: number): Stitch | null {
  for (let i = index - 1; i >= 0; i -= 1) {
    const candidate = stitches[i]!;
    if (candidate.kind === 'normal') return candidate;
    if (candidate.kind === 'color-change' || candidate.kind === 'trim' || candidate.kind === 'jump') return null;
  }
  return null;
}

function countJumpRuns(stitches: readonly Stitch[]): { runs: number; longestWithoutTrim: number } {
  let runs = 0;
  let jumps = 0;
  let longest = 0;
  for (const stitch of stitches) {
    if (stitch.kind === 'jump') {
      jumps += 1;
    } else if (stitch.kind === 'trim' || stitch.kind === 'color-change') {
      if (jumps > 0) {
        runs += 1;
        jumps = 0;
      }
    } else if (stitch.kind === 'normal') {
      jumps = 0;
    }
    longest = Math.max(longest, jumps);
  }
  return { runs, longestWithoutTrim: longest };
}
