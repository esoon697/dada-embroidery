import { objectArea, type DesignDocument } from './design.js';
import { DEFAULT_OUTLINE_WIDTH_MM, STITCH_TYPES, type EmbroideryDocument } from './embroidery.js';
import type { ColorBlock, Stitch } from './stitch.js';
import { computeStatistics } from './stitch.js';
import { encodeDst, parseDstHeader, verifyDstPath, verifyDstRoundTrip } from './dst.js';
import { fnv1a64, newId } from './ids.js';
import { pointInRings, ringsPerimeter } from './geometry.js';
import { mmToDst, type Vec2 } from './units.js';
import { computeStitchMetrics, trimsOutlastSewing } from './metrics.js';
import type { HoopProfile } from './hoop.js';

export type QualityStatus = 'pass' | 'warn' | 'fail' | 'info';

export type QualityLocation = {
  objectId?: string;
  stitchIndex?: number;
  note?: string;
};

export type QualityCheck = {
  id: string;
  label: string;
  status: QualityStatus;
  detail: string;
  metrics?: Record<string, number | string | boolean>;
  /** First few offending objects/stitches so the UI can point at actionable locations. */
  locations?: QualityLocation[];
};

export type QualityReport = {
  id: string;
  createdAt: string;
  name: string;
  /** Plan identity this report was produced for (absent only in legacy reports). */
  planId?: string;
  inputDigest?: string;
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
    /** Unified StitchMetrics values (same source as export/simplify/simulator). */
    normalPathMm?: number;
    jumpTravelMm?: number;
    estimatedThreadMm?: number;
    estimatedSeconds?: number;
  };
  /** Area used by fit-area and whether it came from a hoop, explicit area or the canvas. */
  fitArea?: {
    source: 'hoop' | 'canvas' | 'machine';
    widthMm: number;
    heightMm: number;
    hoopId?: string;
  };
  score: number;
  passed: boolean;
  notes: string[];
};

export type QualityDeterminismRerun = {
  stitches: readonly Stitch[];
  /** Fingerprint produced by the same-engine rerun (canonical plan input digest). */
  fingerprint?: string;
  engine?: { id: string; version: string };
};

export type QualityInput = {
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  stitches: readonly Stitch[];
  colorBlocks?: readonly ColorBlock[];
  name?: string;
  /** Engine identity that produced the current stitches (reported in the quality report). */
  engine?: { id: string; version: string };
  /** When true, compares the current stitches with a caller-provided same-engine rerun. */
  checkDeterminism?: boolean;
  /** Same-engine rerun supplied by the host; quality never invokes an engine directly. */
  determinismRerun?: QualityDeterminismRerun;
  /** Fingerprint recorded by the engine run that produced the current stitches. */
  expectedFingerprint?: string;
  /** Optional hoop/machine area override in millimetres. */
  machineAreaMm?: { width: number; height: number };
  /** Selected hoop/machine frame for fit-area; absent means canvas fallback (areaSource='canvas'). */
  hoop?: HoopProfile;
  /** When bound to a StitchPlanMeta, the report is written against that identity. */
  planId?: string;
  inputDigest?: string;
};

function stitchSequenceDigest(stitches: readonly Stitch[]): string {
  return fnv1a64(
    JSON.stringify(stitches.map((stitch) => [stitch.x, stitch.y, stitch.kind, stitch.sourceObjectId ?? ''])),
  );
}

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
  const unified = computeStitchMetrics(stitches, colorBlocks);
  const checks: QualityCheck[] = [];
  const bounds = sewingBounds(stitches);
  const embroideryByDesignId = new Map(embroidery.objects.map((object) => [object.designObjectId, object]));
  const maxStitchLength = embroidery.objects.reduce(
    (max, object) => Math.max(max, object.parameters.maxStitchLengthMm),
    7,
  );
  const longStitchLocations: QualityLocation[] = [];
  const tinyStitchLocations: QualityLocation[] = [];
  let longStitches = 0;
  let tinyStitches = 0;
  const perObjectThresholds: Array<{ objectId: string; maxStitchLengthMm: number; minStitchLengthMm: number }> = [];
  for (const object of embroidery.objects) {
    perObjectThresholds.push({
      objectId: object.designObjectId,
      maxStitchLengthMm: object.parameters.maxStitchLengthMm,
      minStitchLengthMm: object.parameters.minStitchLengthMm,
    });
  }
  stitches.forEach((stitch, index) => {
    if (stitch.kind !== 'normal') return;
    const previous = stitches[neighborSewingIndex(stitches, index, -1)];
    if (!previous) return;
    const object = stitch.sourceObjectId ? embroideryByDesignId.get(stitch.sourceObjectId) : undefined;
    const maxThreshold = object?.parameters.maxStitchLengthMm ?? maxStitchLength;
    const minThreshold = object?.parameters.minStitchLengthMm ?? 0.4;
    const length = Math.hypot(stitch.x - previous.x, stitch.y - previous.y);
    const lengthStatus = classifyStitchLength(length, minThreshold, maxThreshold);
    if (lengthStatus === 'long') {
      longStitches += 1;
      if (longStitchLocations.length < 8) {
        longStitchLocations.push({
          stitchIndex: index,
          objectId: stitch.sourceObjectId,
          note: `stitch ${index} · ${length.toFixed(2)} mm > ${maxThreshold.toFixed(2)} mm`,
        });
      }
    }
    if (lengthStatus === 'short') {
      tinyStitches += 1;
      if (tinyStitchLocations.length < 8) {
        tinyStitchLocations.push({
          stitchIndex: index,
          objectId: stitch.sourceObjectId,
          note: `stitch ${index} · ${length.toFixed(2)} mm < ${minThreshold.toFixed(2)} mm`,
        });
      }
    }
  });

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
    ...(densityWarnings.length > 0
      ? {
          locations: densityWarnings.slice(0, 8).map((object) => ({
            objectId: object.designObjectId,
            note: `${object.parameters.densityMm.toFixed(2)} mm`,
          })),
        }
      : {}),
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
    ...(longStitchLocations.length > 0 ? { locations: longStitchLocations } : {}),
  });

  const minThresholdSummary = perObjectThresholds.length > 0
    ? Math.min(...perObjectThresholds.map((row) => row.minStitchLengthMm))
    : 0.4;
  checks.push({
    id: 'tiny-stitches',
    label: '过短针迹检查',
    status: tinyStitches === 0 ? 'pass' : tinyStitches > stats.normal * 0.05 ? 'warn' : 'pass',
    detail:
      tinyStitches === 0
        ? `没有低于对象最小针长阈值（最小 ${minThresholdSummary.toFixed(2)} mm）的碎针`
        : `存在 ${tinyStitches} 个低于对象最小针长阈值的过短针迹（可能造成针孔密集）`,
    metrics: {
      tinyStitches,
      minStitchLengthMm: minThresholdSummary,
      perObjectThresholds: JSON.stringify(perObjectThresholds),
    },
    ...(tinyStitchLocations.length > 0 ? { locations: tinyStitchLocations } : {}),
  });

  const jumpRuns = countJumpRuns(stitches);
  const fragmented = trimsOutlastSewing(unified) && design.objects.some(o => o.sourceRef.rasterRecipe);
  checks.push({
    id: 'trim-coverage',
    label: '跳针/剪线检查',
    status: fragmented || jumpRuns.longestWithoutTrim > 40 ? 'warn' : 'pass',
    detail: `共 ${jumpRuns.runs} 段跳针，最长未剪线 ${jumpRuns.longestWithoutTrim} 针` +
      (fragmented ? `。${stats.trim} 次剪线预计比缝制更耗时，建议减少颜色或细节后重新试算。` : ''),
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

  // ---- Phase 5 professional Issue checks (all derived from geometry/parameters/stitches) ----
  const designById = new Map(design.objects.map((object) => [object.id, object]));

  const unsupportedTypes = embroidery.objects.filter((object) => !STITCH_TYPES.includes(object.stitchType));
  checks.push({
    id: 'unsupported-stitch-type',
    label: '针法类型支持检查',
    status: unsupportedTypes.length === 0 ? 'pass' : 'fail',
    detail:
      unsupportedTypes.length === 0
        ? '所有对象使用的针法均由内置引擎支持'
        : `${unsupportedTypes.length} 个对象使用了内置引擎尚未支持的针法`,
    ...(unsupportedTypes.length > 0
      ? {
          locations: unsupportedTypes.slice(0, 8).map((object) => ({
            objectId: object.designObjectId,
            note: String(object.stitchType),
          })),
        }
      : {}),
  });

  const narrowFills: QualityLocation[] = [];
  const wideSatins: QualityLocation[] = [];
  const shapeStats = new Map<string, { area: number; perimeter: number; meanWidth: number }>();
  for (const object of embroidery.objects) {
    const source = designById.get(object.designObjectId);
    if (!source || source.type !== 'path') continue;
    const area = objectArea(source);
    const perimeter = ringsPerimeter(source.rings);
    const meanWidth = perimeter > 0 ? (2 * area) / perimeter : 0;
    shapeStats.set(object.designObjectId, { area, perimeter, meanWidth });
    if ((object.stitchType === 'fill' || object.stitchType === 'tatami') && meanWidth > 0 && meanWidth < 0.8) {
      narrowFills.push({ objectId: object.designObjectId, note: `平均宽度 ${meanWidth.toFixed(2)} mm` });
    }
    if (object.stitchType === 'satin' && meanWidth > 7.5) {
      wideSatins.push({ objectId: object.designObjectId, note: `缎面平均宽度 ${meanWidth.toFixed(2)} mm（建议 ≤ 7 mm）` });
    }
  }
  checks.push({
    id: 'narrow-fill',
    label: '填充区域过窄检查',
    status: narrowFills.length === 0 ? 'pass' : 'warn',
    detail:
      narrowFills.length === 0
        ? '没有平均宽度低于 0.8 mm 的填充/榻榻米区域'
        : `${narrowFills.length} 个填充区域平均宽度低于 0.8 mm，容易堆针`,
    ...(narrowFills.length > 0 ? { locations: narrowFills.slice(0, 8) } : {}),
  });
  checks.push({
    id: 'wide-satin',
    label: '缎面柱过宽检查',
    status: wideSatins.length === 0 ? 'pass' : 'warn',
    detail:
      wideSatins.length === 0
        ? '缎面区域宽度在建议范围内'
        : `${wideSatins.length} 个缎面区域平均宽度超过 7.5 mm，容易松线/勾丝`,
    ...(wideSatins.length > 0 ? { locations: wideSatins.slice(0, 8) } : {}),
  });

  // Stitch containment: points outside the source outline beyond pull compensation tolerance.
  let outsideStitchCount = 0;
  const openIndex = new Map<string, ReturnType<typeof indexOpenPaths>>();
  const containmentLocations: QualityLocation[] = [];
  for (let i = 0; i < stitches.length; i += 1) {
    const stitch = stitches[i]!;
    if (stitch.kind !== 'normal' || !stitch.sourceObjectId) continue;
    const source = designById.get(stitch.sourceObjectId);
    const object = embroideryByDesignId.get(stitch.sourceObjectId);
    if (!source || source.type !== 'path' || !object) continue;
    const point: Vec2 = { x: stitch.x, y: stitch.y };
    const inside = !source.openContours && pointInRings(point, source.rings);
    if (!inside) {
      const width = object.parameters.outlineWidthMm ?? DEFAULT_OUTLINE_WIDTH_MM;
      const extension = object.stitchType === 'blanket' ? width :
        object.stitchType === 'stem' || object.stitchType === 'zigzag' ? width / 2 : 0;
      const pull = source.openContours ? 0 : object.parameters.pullCompensationMm;
      const tolerance = Math.max(0.6, pull + 0.35) + extension;
      let distance: number;
      if (source.openContours && source.rings.length > 32) {
        let index = openIndex.get(source.id);
        if (!index) {
          index = indexOpenPaths(source.rings);
          openIndex.set(source.id, index);
        }
        distance = index(point,tolerance);
      } else {
        distance = pointToRingsDistance(point, source.rings, source.openContours);
      }
      if (distance > tolerance) {
        outsideStitchCount += 1;
        if (containmentLocations.length < 8) {
          containmentLocations.push({
            objectId: stitch.sourceObjectId,
            stitchIndex: i,
            note: `针迹超出轮廓 ${distance.toFixed(2)} mm`,
          });
        }
      }
    }
  }
  checks.push({
    id: 'stitch-containment',
    label: '针迹超出轮廓检查',
    status: outsideStitchCount === 0 ? 'pass' : outsideStitchCount > stats.normal * 0.02 ? 'warn' : 'warn',
    detail:
      outsideStitchCount === 0
        ? '普通针迹均在轮廓容差内（含收缩补偿和针迹宽度）'
        : `${outsideStitchCount} 个普通针迹超出对应轮廓容差`,
    metrics: { outsideStitchCount },
    ...(containmentLocations.length > 0 ? { locations: containmentLocations } : {}),
  });

  // Needle crowding: more than 5 normal stitch points in one 0.3 mm cell.
  const crowdCell = 0.3;
  const crowdMap = new Map<string, { count: number; indices: number[] }>();
  let crowdedPoints = 0;
  for (let i = 0; i < stitches.length; i += 1) {
    const stitch = stitches[i]!;
    if (stitch.kind !== 'normal' || stitch.role === 'underlay') continue;
    const key = `${Math.floor(stitch.x / crowdCell)},${Math.floor(stitch.y / crowdCell)}`;
    const cell = crowdMap.get(key);
    if (cell) {
      cell.count += 1;
      if (cell.indices.length < 4) cell.indices.push(i);
    } else {
      crowdMap.set(key, { count: 1, indices: [i] });
    }
  }
  const crowdedLocations: QualityLocation[] = [];
  for (const cell of crowdMap.values()) {
    if (cell.count > 5) {
      crowdedPoints += cell.count;
      if (crowdedLocations.length < 8) {
        const index = cell.indices[0]!;
        crowdedLocations.push({
          stitchIndex: index,
          objectId: stitches[index]?.sourceObjectId,
          note: `0.3 mm 单元内 ${cell.count} 个针点`,
        });
      }
    }
  }
  checks.push({
    id: 'needle-crowding',
    label: '针点过度拥挤检查',
    status: crowdedPoints === 0 ? 'pass' : crowdedPoints > stats.normal * 0.01 ? 'warn' : 'warn',
    detail:
      crowdedPoints === 0
        ? '没有发现 0.3 mm 单元内超过 5 个面线针点的拥挤区域'
        : `${crowdedPoints} 个面线针点位于过度拥挤的 0.3 mm 单元中`,
    metrics: { crowdedPoints },
    ...(crowdedLocations.length > 0 ? { locations: crowdedLocations } : {}),
  });

  // Coverage estimate: top-stitch path length × row spacing should roughly match area.
  const perObject = new Map<string, { normal: number; length: number }>();
  for (let i = 0; i < stitches.length; i += 1) {
    const stitch = stitches[i]!;
    if (stitch.kind !== 'normal' || stitch.role === 'underlay' || !stitch.sourceObjectId) continue;
    const bucket = perObject.get(stitch.sourceObjectId) ?? { normal: 0, length: 0 };
    bucket.normal += 1;
    const previous = stitches[neighborSewingIndex(stitches, i, -1)];
    if (previous) bucket.length += Math.hypot(stitch.x - previous.x, stitch.y - previous.y);
    perObject.set(stitch.sourceObjectId, bucket);
  }
  const coverageIssues: QualityLocation[] = [];
  let toneLayers = 0;
  let assessed = 0;
  for (const object of embroidery.objects) {
    const source = designById.get(object.designObjectId);
    const mode = source?.sourceRef.rasterRecipe?.mode;
    if (source?.type === 'path' && source.openContours && (mode === 'tone' || mode === 'fur')) {
      toneLayers++;
      continue;
    }
    if (object.stitchType !== 'fill' && object.stitchType !== 'tatami' && object.stitchType !== 'satin') continue;
    const statsForShape = shapeStats.get(object.designObjectId);
    if (!statsForShape || statsForShape.area < 0.5) continue;
    assessed++;
    const bucket = perObject.get(object.designObjectId) ?? { normal: 0, length: 0 };
    const spacing =
      object.stitchType === 'satin' ? object.parameters.satinSpacingMm : object.parameters.densityMm;
    const coverage = bucket.normal === 0 ? 0 : (bucket.length * spacing) / statsForShape.area;
    if (coverage < 0.45) {
      coverageIssues.push({
        objectId: object.designObjectId,
        note: coverage === 0 ? '没有生成面线针迹' : `估算覆盖率 ${(coverage * 100).toFixed(0)}%`,
      });
    }
  }
  const toneOnly = toneLayers > 0 && !assessed;
  const areaReport = toneOnly ? '' : coverageIssues.length === 0
    ? '填充/榻榻米/缎面对象的面线覆盖估算充分'
    : `${coverageIssues.length} 个对象的面线覆盖估算不足（低于面积/针距估算的 45%）`;
  checks.push({
    id: 'coverage',
    label: '覆盖充分性检查',
    status: toneOnly ? 'info' : coverageIssues.length === 0 ? 'pass' : 'warn',
    detail: toneLayers ? areaReport + (areaReport ? '。' : '') +
      `${toneLayers} 个照片色层使用开放针路，未估算面积覆盖。请局部试绣检查露底。` : areaReport,
    ...(coverageIssues.length > 0 ? { locations: coverageIssues.slice(0, 8) } : {}),
  });

  // Visible connection lines: long jump runs between objects without an adjacent trim.
  const visibleConnectionLocations: QualityLocation[] = [];
  let visibleConnections = 0;
  let seenNormalBefore = false;
  let index = 0;
  while (index < stitches.length) {
    const stitch = stitches[index]!;
    if (stitch.kind === 'normal') {
      seenNormalBefore = true;
      index += 1;
      continue;
    }
    if (stitch.kind !== 'jump') {
      index += 1;
      continue;
    }
    const runStart = index;
    let previous: Vec2 = index > 0 ? { x: stitches[index - 1]!.x, y: stitches[index - 1]!.y } : { x: stitch.x, y: stitch.y };
    let length = 0;
    while (index < stitches.length && stitches[index]!.kind === 'jump') {
      const current = stitches[index]!;
      length += Math.hypot(current.x - previous.x, current.y - previous.y);
      previous = { x: current.x, y: current.y };
      index += 1;
    }
    const trimAdjacent =
      (runStart > 0 &&
        (stitches[runStart - 1]?.kind === 'trim' || stitches[runStart - 1]?.kind === 'color-change')) ||
      stitches[index]?.kind === 'trim' ||
      stitches[index]?.kind === 'color-change';
    const beforeObject = runStart > 0 ? stitches[runStart - 1]?.sourceObjectId : undefined;
    const afterObject = stitches[index]?.sourceObjectId;
    const internalSameObject = Boolean(beforeObject && afterObject && beforeObject === afterObject);
    if (seenNormalBefore && length > 4 && !trimAdjacent && !internalSameObject) {
      visibleConnections += 1;
      if (visibleConnectionLocations.length < 8) {
        visibleConnectionLocations.push({
          stitchIndex: runStart,
          objectId: stitches[runStart]?.sourceObjectId,
          note: `未剪线连接 ${length.toFixed(1)} mm`,
        });
      }
    }
  }
  checks.push({
    id: 'visible-connections',
    label: '可见连接线检查',
    status: visibleConnections === 0 ? 'pass' : 'warn',
    detail:
      visibleConnections === 0
        ? '没有跨对象且未剪线的长连接跳针'
        : `${visibleConnections} 段长连接未剪线（> 4 mm），可能形成可见浮线`,
    metrics: { visibleConnections },
    ...(visibleConnectionLocations.length > 0 ? { locations: visibleConnectionLocations } : {}),
  });

  // Redundant trims: more than one trim without a normal stitch in between.
  let trimsSinceNormal = 0;
  let redundantTrims = 0;
  const redundantTrimLocations: QualityLocation[] = [];
  for (let i = 0; i < stitches.length; i += 1) {
    const stitch = stitches[i]!;
    if (stitch.kind === 'normal') {
      trimsSinceNormal = 0;
    } else if (stitch.kind === 'trim') {
      trimsSinceNormal += 1;
      if (trimsSinceNormal > 1) {
        redundantTrims += 1;
        if (redundantTrimLocations.length < 8) {
          redundantTrimLocations.push({ stitchIndex: i, objectId: stitch.sourceObjectId, note: '连续剪线，中间没有面线针迹' });
        }
      }
    }
  }
  checks.push({
    id: 'redundant-trims',
    label: '不必要剪线检查',
    status: redundantTrims === 0 ? 'pass' : 'warn',
    detail: redundantTrims === 0 ? '没有发现连续无针迹的多余剪线' : `${redundantTrims} 次剪线发生在没有新面线针迹的情况下`,
    metrics: { redundantTrims },
    ...(redundantTrimLocations.length > 0 ? { locations: redundantTrimLocations } : {}),
  });

  const areaSource: 'hoop' | 'machine' | 'canvas' = input.hoop ? 'hoop' : input.machineAreaMm ? 'machine' : 'canvas';
  const area =
    input.hoop
      ? { width: input.hoop.widthMm, height: input.hoop.heightMm }
      : input.machineAreaMm ?? {
          width: design.canvas.widthMm,
          height: design.canvas.heightMm,
        };
  const areaLabel =
    areaSource === 'hoop'
      ? `绣框「${input.hoop!.name}」`
      : areaSource === 'machine'
        ? '指定机器区域'
        : '画布（未绑定机型）';
  const inside =
    bounds.count === 0 ||
    (bounds.minX >= -0.01 &&
      bounds.minY >= -0.01 &&
      bounds.maxX <= area.width + 0.01 &&
      bounds.maxY <= area.height + 0.01);
  const fitCheck: QualityCheck = {
    id: 'fit-area',
    label: '绣框范围检查',
    status: inside ? 'pass' : 'fail',
    detail: inside
      ? `图案 ${round(bounds.maxX - bounds.minX, 1)}×${round(bounds.maxY - bounds.minY, 1)} mm 在 ${areaLabel} ${area.width}×${area.height} mm 范围内`
      : `图案 ${round(bounds.maxX - bounds.minX, 1)}×${round(bounds.maxY - bounds.minY, 1)} mm 超出 ${areaLabel} ${area.width}×${area.height} mm 范围`,
    metrics: {
      widthMm: round(bounds.maxX - bounds.minX, 1),
      heightMm: round(bounds.maxY - bounds.minY, 1),
      areaWidthMm: area.width,
      areaHeightMm: area.height,
      areaSource,
    },
  };
  checks.push(fitCheck);

  if (input.checkDeterminism && embroidery.objects.length > 0) {
    const rerun = input.determinismRerun;
    if (!rerun) {
      checks.push({
        id: 'determinism',
        label: '制版可重复性',
        status: 'info',
        detail: '未提供同引擎重算结果，本次跳过确定性复检。',
        metrics: { skipped: true },
      });
    } else {
      const currentDigest = stitchSequenceDigest(stitches);
      const rerunDigest = stitchSequenceDigest(rerun.stitches);
      const sameStitches = currentDigest === rerunDigest;
      const rerunFingerprint = rerun.fingerprint ?? '';
      const sameFingerprint = input.expectedFingerprint
        ? rerunFingerprint === input.expectedFingerprint
        : true;
      const sameEngine =
        !input.engine || !rerun.engine
          ? true
          : input.engine.id === rerun.engine.id && input.engine.version === rerun.engine.version;
      const confirmed = sameStitches && sameFingerprint && sameEngine;
      checks.push({
        id: 'determinism',
        label: '制版可重复性',
        status: confirmed ? 'pass' : 'fail',
        detail: confirmed
          ? `同引擎重新制版与当前针迹一致（指纹 ${rerunFingerprint || '—'}，针迹摘要 ${currentDigest}）`
          : !sameEngine
            ? `重算引擎 ${rerun.engine?.id ?? '—'}@${rerun.engine?.version ?? '—'} 与当前引擎 ${input.engine?.id ?? '—'}@${input.engine?.version ?? '—'} 不一致`
            : !sameStitches
              ? '相同输入重新制版得到的针迹与当前针迹不一致，请重新生成后再导出'
              : `重新制版指纹 ${rerunFingerprint || '—'} 与已记录的 ${input.expectedFingerprint ?? '—'} 不一致`,
        metrics: {
          fingerprint: rerunFingerprint,
          expectedFingerprint: input.expectedFingerprint ?? '',
          stitchDigest: currentDigest,
          ...(input.engine ? { engineId: input.engine.id, engineVersion: input.engine.version } : {}),
          ...(rerun.engine ? { rerunEngineId: rerun.engine.id, rerunEngineVersion: rerun.engine.version } : {}),
        },
        ...(!confirmed
          ? {
              locations: [
                {
                  note: !sameEngine
                    ? `当前引擎 ${input.engine?.id ?? '—'}@${input.engine?.version ?? '—'} / 重算引擎 ${rerun.engine?.id ?? '—'}@${rerun.engine?.version ?? '—'}`
                    : !sameStitches
                      ? `当前摘要 ${currentDigest} / 重算摘要 ${rerunDigest}`
                      : `当前指纹 ${input.expectedFingerprint ?? '—'} / 重算指纹 ${rerunFingerprint || '—'}`,
                },
              ],
            }
          : {}),
      });
    }
  }

  if (stats.normal > 0) {
    try {
      const bytes = encodeDst(stitches, { name: input.name ?? 'QUALITY' });
      // The writer's extents include every jump and the three trim movements.
      // Keep reported design dimensions based on normal stitches alone.
      if (inside && embroidery.objects.some(row => row.startPoint || row.endPoint)) {
        const travel = parseDstHeader(bytes)!.bounds;
        const width = mmToDst(area.width), height = mmToDst(area.height);
        if (travel.minX < 0 || travel.maxY > 0 || travel.maxX > width || -travel.minY > height) {
          fitCheck.status = 'fail';
          fitCheck.detail = `DST 移动范围（含跳针和剪线）超出 ${areaLabel} ${area.width}×${area.height} mm，请调整起终点并留出边距。`;
          const index = stitches.findIndex(s => s.kind === 'jump' &&
            (mmToDst(s.x) < 0 || mmToDst(s.y) < 0 || mmToDst(s.x) > width || mmToDst(s.y) > height));
          if (index >= 0) {
            const jump = stitches[index]!;
            fitCheck.locations = [{ stitchIndex: index, objectId: jump.sourceObjectId,
              note: `跳针位置 (${round(jump.x, 1)}, ${round(jump.y, 1)}) mm` }];
          }
        }
      }
      const counts = verifyDstRoundTrip(bytes, stitches);
      const problems = counts.ok ? verifyDstPath(bytes, stitches) : counts.problems;
      const verification = { ...counts, problems, ok: counts.ok && !problems.length };
      checks.push({
        id: 'dst-roundtrip',
        label: 'DST 回读校验',
        status: verification.ok ? 'pass' : 'fail',
        detail: verification.ok
          ? `导出 ${bytes.length} 字节；回读 ${verification.decoded.normal} 针、${verification.decoded.trim} 次剪线、${verification.decoded.colorChanges} 次换色、${verification.decoded.stops} 次停机，逐针位置和指令顺序一致`
          : `DST 回读存在 ${verification.problems.length} 项差异：${verification.problems[0] ?? '未知差异'}`,
        metrics: {
          bytes: bytes.length,
          decoded: verification.decoded.normal,
          sourceTrims: verification.source.trim,
          decodedTrims: verification.decoded.trim,
          decodedColorChanges: verification.decoded.colorChanges,
          decodedStops: verification.decoded.stops,
        },
        ...(verification.ok
          ? {}
          : { locations: verification.problems.slice(0, 4).map((problem) => ({ note: problem })) }),
      });
    } catch (error) {
      checks.push({
        id: 'dst-roundtrip',
        label: 'DST 回读校验',
        status: 'fail',
        detail: `DST 编码/回读失败：${(error as Error).message}`,
        locations: [{ note: (error as Error).message }],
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
    ...(input.planId ? { planId: input.planId } : {}),
    ...(input.inputDigest ? { inputDigest: input.inputDigest } : {}),
    engine: input.engine ?? input.determinismRerun?.engine ?? { id: 'unknown', version: '0.0.0' },
    checks,
    metrics: {
      stitchCount: stats.normal,
      jumpCount: stats.jump,
      trimCount: stats.trim,
      colorChanges: stats.colorChanges,
      colorBlocks: stats.colorBlocks,
      maxStitchMm: round(stats.normalLength.max, 2),
      tinyStitches,
      longStitches,
      estimatedThreadM: round(unified.estimatedThreadMm / 1000, 2),
      durationS: round(unified.estimatedSeconds, 1),
      widthMm: round(bounds.maxX - bounds.minX, 1),
      heightMm: round(bounds.maxY - bounds.minY, 1),
      normalPathMm: unified.normalPathMm,
      jumpTravelMm: unified.jumpTravelMm,
      estimatedThreadMm: unified.estimatedThreadMm,
      estimatedSeconds: unified.estimatedSeconds,
    },
    fitArea: {
      source: areaSource,
      widthMm: area.width,
      heightMm: area.height,
      ...(input.hoop ? { hoopId: input.hoop.id } : {}),
    },
    score,
    passed: errors === 0,
    notes: [
      '自动检查不能替代试绣；上机前请确认面料、衬纸、张力和针型。',
      stats.normal > 20000 ? '针数较多，建议拆分或降低密度以控制断线风险。' : '针数在常见家用机范围内。',
    ],
  };
}

/** Use the same boundaries and rounding tolerance for quality and live position previews. */
export function neighborSewingIndex(stitches: readonly Stitch[], index: number, direction: -1 | 1): number {
  for (let i = index + direction; i >= 0 && i < stitches.length; i += direction) {
    const candidate = stitches[i]!;
    if (candidate.kind === 'normal') return i;
    if (candidate.kind === 'color-change' || candidate.kind === 'trim' || candidate.kind === 'jump') break;
  }
  return -1;
}

export function classifyStitchLength(mm: number, min: number, max: number): 'short' | 'long' | 'ok' {
  return mm > max + 0.05 ? 'long' : mm < min - 1e-6 ? 'short' : 'ok';
}

function pointSegmentDistance(point: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(point.x - a.x, point.y - a.y);
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lenSq));
  return Math.hypot(point.x - (a.x + dx * t), point.y - (a.y + dy * t));
}

// Search the Y strips intersecting the tolerance disk, then filter on X.
// Distances beyond tolerance are only used to report the offending stitch.
function indexOpenPaths(rings: Vec2[][]) {
  const bins = new Map<number, [Vec2, Vec2][]>();
  const long: [Vec2,Vec2][] = [];
  for (const ring of rings) for (let i=0; i<Math.max(1,ring.length-1) && ring.length; i++) {
    const a=ring[i]!, b=ring[i+1] ?? a;
    const min=Math.floor(Math.min(a.y,b.y)), max=Math.floor(Math.max(a.y,b.y));
    if (max-min>32) {long.push([a,b]);continue;}
    for(let y=min;y<=max;y++) {
      const bucket=bins.get(y) ?? [];
      bucket.push([a,b]);
      bins.set(y,bucket);
    }
  }
  return (p:Vec2, tolerance:number) => {
    const hit = ([a,b]:[Vec2,Vec2]) => Math.min(a.x,b.x)<=p.x+tolerance && Math.max(a.x,b.x)>=p.x-tolerance &&
      pointSegmentDistance(p,a,b)<=tolerance;
    for(let y=Math.floor(p.y-tolerance);y<=p.y+tolerance;y++) if (bins.get(y)?.some(hit)) return 0;
    if (long.some(hit)) return 0;
    return pointToRingsDistance(p,rings,true);
  };
}

function pointToRingsDistance(point: Vec2, rings: readonly (readonly Vec2[])[], open = false): number {
  let best = Number.POSITIVE_INFINITY;
  for (const ring of rings) {
    const segments = open && ring.length > 1 ? ring.length - 1 : ring.length;
    for (let i = 0; i < segments; i += 1) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      let distanceToSegment: number;
      if (ring.length === 1) {
        distanceToSegment = Math.hypot(point.x - a.x, point.y - a.y);
      } else {
        distanceToSegment = pointSegmentDistance(point, a, b);
      }
      if (distanceToSegment < best) best = distanceToSegment;
    }
  }
  return best;
}

function countJumpRuns(stitches: readonly Stitch[]): { runs: number; longestWithoutTrim: number } {
  let runs = 0;
  let jumps = 0;
  let longest = 0;
  for (const stitch of stitches) {
    if (stitch.kind === 'jump') {
      // Most jumps end with the first normal stitch, not a trailing trim.
      if (jumps === 0) runs += 1;
      jumps += 1;
    } else {
      jumps = 0;
    }
    longest = Math.max(longest, jumps);
  }
  return { runs, longestWithoutTrim: longest };
}
