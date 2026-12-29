import { booleanRings } from './boolean.js';
import { colorDistance, hexToRgb } from './color.js';
import { objectArea, objectBounds, type DesignDocument, type PathObject } from './design.js';
import type { EmbroideryDocument, EmbroideryObject } from './embroidery.js';
import { boundsOfRings } from './geometry.js';
import { planSewingOrder } from './planning.js';

export type SimplifyOptions = {
  /** Merge threads whose RGB distance is within colorThreshold. */
  mergeSimilarColors: boolean;
  /** Maximum RGB distance for colour merging (0..441). */
  colorThreshold: number;
  /** Remove tiny path objects below minAreaMm2. */
  removeSmallDetails: boolean;
  minAreaMm2: number;
  /** Cancel trims between same-thread objects whose bounding boxes are close. */
  connectShortJumps: boolean;
  maxConnectDistanceMm: number;
  /** Reorder objects by the coverage-aware thread-group planner. */
  autoSort: boolean;
  /** Union touching/overlapping objects that share thread, stitch type, parameters and fill colour. */
  mergeCompatibleObjects: boolean;
};

export type SimplifySummary = {
  before: { objects: number; threads: number; embroideryObjects: number };
  after: { objects: number; threads: number; embroideryObjects: number };
  removedObjectIds: string[];
  mergedThreads: Array<{ from: string; to: string; fromName: string; toName: string; distance: number }>;
  connectedObjectIds: string[];
  mergedObjectCount: number;
  mergedObjectIds: string[];
  reordered: boolean;
  constraints: number;
  colorChanges: number;
  notes: string[];
};

export type SimplifyResult = {
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  summary: SimplifySummary;
};

export const DEFAULT_SIMPLIFY_OPTIONS: SimplifyOptions = {
  mergeSimilarColors: true,
  colorThreshold: 55,
  removeSmallDetails: true,
  minAreaMm2: 1.5,
  connectShortJumps: true,
  maxConnectDistanceMm: 3,
  autoSort: true,
  mergeCompatibleObjects: true,
};

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function normalizeSimplifyOptions(options?: Partial<SimplifyOptions>): SimplifyOptions {
  const input = options ?? {};
  return {
    mergeSimilarColors: input.mergeSimilarColors !== false,
    colorThreshold: clampNumber(input.colorThreshold, DEFAULT_SIMPLIFY_OPTIONS.colorThreshold, 0, 441),
    removeSmallDetails: input.removeSmallDetails !== false,
    minAreaMm2: clampNumber(input.minAreaMm2, DEFAULT_SIMPLIFY_OPTIONS.minAreaMm2, 0.01, 100),
    connectShortJumps: input.connectShortJumps !== false,
    maxConnectDistanceMm: clampNumber(input.maxConnectDistanceMm, DEFAULT_SIMPLIFY_OPTIONS.maxConnectDistanceMm, 0.1, 50),
    autoSort: input.autoSort !== false,
    mergeCompatibleObjects: input.mergeCompatibleObjects !== false,
  };
}

function boxGap(a: ReturnType<typeof objectBounds>, b: ReturnType<typeof objectBounds>): number {
  const dx = Math.max(0, Math.max(a.minX, b.minX) - Math.min(a.maxX, b.maxX));
  const dy = Math.max(0, Math.max(a.minY, b.minY) - Math.min(a.maxY, b.maxY));
  return Math.hypot(dx, dy);
}

/**
 * Phase 5 design simplification. Pure and deterministic for a fixed input:
 * - remove tiny vector details below minAreaMm2
 * - merge similar thread colours (most-used thread survives)
 * - reorder by coverage-aware planner (if enabled)
 * - cancel trims between close same-thread objects (never across stops or thread changes)
 */
export function applySimplify(
  sourceDesign: DesignDocument,
  sourceEmbroidery: EmbroideryDocument,
  rawOptions?: Partial<SimplifyOptions>,
): SimplifyResult {
  const options = normalizeSimplifyOptions(rawOptions);
  const design = structuredClone(sourceDesign);
  const embroidery = structuredClone(sourceEmbroidery);
  const notes: string[] = [];
  const before = {
    objects: design.objects.length,
    threads: embroidery.threadPalette.length,
    embroideryObjects: embroidery.objects.length,
  };

  // 1. Remove tiny details.
  const removedObjectIds: string[] = [];
  if (options.removeSmallDetails) {
    const kept = [];
    for (const object of design.objects) {
      if (object.type === 'path' && !object.lettering && objectArea(object) < options.minAreaMm2) {
        removedObjectIds.push(object.id);
      } else {
        kept.push(object);
      }
    }
    if (removedObjectIds.length > 0) {
      const removedSet = new Set(removedObjectIds);
      design.objects = kept;
      embroidery.objects = embroidery.objects.filter((object) => !removedSet.has(object.designObjectId));
      notes.push(`删除 ${removedObjectIds.length} 个面积小于 ${options.minAreaMm2} mm² 的细节对象。`);
    }
  }

  // 2. Merge similar thread colours.
  const mergedThreads: SimplifySummary['mergedThreads'] = [];
  if (options.mergeSimilarColors && embroidery.threadPalette.length > 1) {
    const usage = new Map<string, number>();
    for (const object of embroidery.objects) {
      usage.set(object.threadColorId, (usage.get(object.threadColorId) ?? 0) + 1);
    }
    const palette = embroidery.threadPalette;
    const order = [...palette.keys()].sort((a, b) => {
      const usageDiff = (usage.get(palette[b]!.id) ?? 0) - (usage.get(palette[a]!.id) ?? 0);
      return usageDiff !== 0 ? usageDiff : a - b;
    });
    const representativeBySource = new Map<string, string>();
    const representatives: string[] = [];
    for (const paletteIndex of order) {
      const thread = palette[paletteIndex]!;
      const rgb = hexToRgb(thread.hex);
      let bestTarget: string | null = null;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const candidateId of representatives) {
        const candidate = palette.find((item) => item.id === candidateId);
        if (!candidate) continue;
        const distance = colorDistance(rgb, hexToRgb(candidate.hex));
        if (distance <= options.colorThreshold && distance < bestDistance) {
          bestDistance = distance;
          bestTarget = candidateId;
        }
      }
      if (bestTarget) {
        representativeBySource.set(thread.id, bestTarget);
        const target = palette.find((item) => item.id === bestTarget)!;
        mergedThreads.push({
          from: thread.id,
          to: bestTarget,
          fromName: thread.name,
          toName: target.name,
          distance: Math.round(bestDistance * 10) / 10,
        });
      } else {
        representatives.push(thread.id);
      }
    }
    if (mergedThreads.length > 0) {
      const targetBySource = new Map(mergedThreads.map((item) => [item.from, item.to]));
      for (const object of embroidery.objects) {
        const target = targetBySource.get(object.threadColorId);
        if (target) object.threadColorId = target;
      }
      const keptIds = new Set(representatives);
      embroidery.threadPalette = palette.filter((thread) => keptIds.has(thread.id));
      notes.push(`合并 ${mergedThreads.length} 个相近线程颜色（RGB 阈值 ${options.colorThreshold}）。`);
    }
  }

  // 3. Merge compatible touching/overlapping objects (union geometry).
  let mergedObjectCount = 0;
  const mergedObjectIds: string[] = [];
  if (options.mergeCompatibleObjects) {
    const groups = new Map<string, PathObject[]>();
    for (const object of design.objects) {
      if (object.type !== 'path') continue;
      // Open machine-stitch runs are polylines, not fill outlines: boolean union
      // would turn them into polygons, so never group them as merge-compatible fills.
      if (object.openContours || object.lettering) continue;
      const objectEmbroidery = embroidery.objects.find((item) => item.designObjectId === object.id);
      if (!objectEmbroidery) continue;
      const key = [
        objectEmbroidery.threadColorId,
        objectEmbroidery.stitchType,
        object.fillColor.toLowerCase(),
        JSON.stringify(objectEmbroidery.parameters),
      ].join('|');
      const list = groups.get(key);
      if (list) list.push(object);
      else groups.set(key, [object]);
    }
    const removeObjectIds = new Set<string>();
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      let remaining = [...group];
      while (remaining.length >= 2) {
        const base = remaining[0]!;
        let currentRings = base.rings.map((ring) => ring.map((point) => ({ ...point })));
        let currentBounds = objectBounds(base);
        const merged: PathObject[] = [base];
        for (const candidate of remaining.slice(1)) {
          const candidateBounds = objectBounds(candidate);
          if (boxGap(currentBounds, candidateBounds) > 0.05) continue;
          const union = booleanRings(currentRings, candidate.rings, 'unite');
          if (union.length !== 1) continue;
          currentRings = union[0]!;
          const mergedBounds = boundsOfRings(currentRings);
          currentBounds = {
            minX: Math.min(currentBounds.minX, mergedBounds.minX),
            minY: Math.min(currentBounds.minY, mergedBounds.minY),
            maxX: Math.max(currentBounds.maxX, mergedBounds.maxX),
            maxY: Math.max(currentBounds.maxY, mergedBounds.maxY),
          };
          merged.push(candidate);
        }
        if (merged.length > 1) {
          const baseEmb = embroidery.objects.find((item) => item.designObjectId === base.id)!;
          const mergedEmbs = merged
            .map((object) => embroidery.objects.find((item) => item.designObjectId === object.id))
            .filter((item): item is EmbroideryObject => Boolean(item));
          base.rings = currentRings;
          base.name = `${base.name} 合并`;
          base.zOrder = Math.max(...merged.map((object) => object.zOrder));
          base.updatedAt = new Date().toISOString();
          baseEmb.sequence = Math.min(...mergedEmbs.map((item) => item.sequence));
          baseEmb.status = 'stale';
          for (const other of merged.slice(1)) {
            removeObjectIds.add(other.id);
            mergedObjectIds.push(other.id);
          }
          mergedObjectCount += merged.length - 1;
          remaining = remaining.filter((object) => !merged.includes(object));
        } else {
          remaining.shift();
        }
      }
    }
    if (removeObjectIds.size > 0) {
      design.objects = design.objects.filter((object) => !removeObjectIds.has(object.id));
      embroidery.objects = embroidery.objects.filter((object) => !removeObjectIds.has(object.designObjectId));
      notes.push(`合并 ${mergedObjectCount} 个同线程/同针法/同参数且接触或重叠的兼容对象（布尔联合）。`);
    }
  }

  // 4. Coverage-aware ordering / thread grouping.
  let reordered = false;
  let constraints = 0;
  let colorChanges = 0;
  const beforeOrder = [...embroidery.objects]
    .sort((a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id))
    .map((object) => object.id)
    .join('|');
  if (options.autoSort) {
    const plan = planSewingOrder(design, embroidery);
    const byId = new Map(embroidery.objects.map((object) => [object.id, object]));
    const ordered: EmbroideryObject[] = [];
    for (const id of plan.orderedEmbroideryIds) {
      const object = byId.get(id);
      if (object) ordered.push(object);
    }
    for (const object of embroidery.objects) {
      if (!plan.orderedEmbroideryIds.includes(object.id)) ordered.push(object);
    }
    ordered.forEach((object, sequence) => {
      object.sequence = sequence;
    });
    embroidery.objects = ordered;
    constraints = plan.constraints;
    colorChanges = plan.colorChanges;
    reordered = ordered.map((object) => object.id).join('|') !== beforeOrder;
    if (reordered) notes.push(`按覆盖约束与线程分组重新排序，保留 ${constraints} 条叠放先后约束。`);
  } else {
    colorChanges = embroidery.objects.reduce((count, object, index, list) => {
      if (index === 0) return 0;
      return count + (list[index - 1]!.threadColorId !== object.threadColorId ? 1 : 0);
    }, 0);
  }
  embroidery.objects.sort((a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id));
  embroidery.objects.forEach((object, sequence) => {
    object.sequence = sequence;
  });

  // 5. Connect short same-thread jumps by cancelling trims.
  const connectedObjectIds: string[] = [];
  if (options.connectShortJumps) {
    const designById = new Map(design.objects.map((object) => [object.id, object]));
    const ordered = [...embroidery.objects].sort((a, b) => a.sequence - b.sequence);
    for (let i = 1; i < ordered.length; i += 1) {
      const previous = ordered[i - 1]!;
      const current = ordered[i]!;
      if (previous.threadColorId !== current.threadColorId) continue;
      if (previous.stopAfter) continue;
      const previousDesign = designById.get(previous.designObjectId);
      const currentDesign = designById.get(current.designObjectId);
      if (!previousDesign || !currentDesign) continue;
      const gap = boxGap(objectBounds(previousDesign), objectBounds(currentDesign));
      if (gap > options.maxConnectDistanceMm) continue;
      let changed = false;
      if (previous.trimAfter) {
        previous.trimAfter = false;
        changed = true;
      }
      if (current.trimBefore !== false) {
        current.trimBefore = false;
        changed = true;
      }
      if (changed) connectedObjectIds.push(current.id);
    }
    if (connectedObjectIds.length > 0) {
      notes.push(`取消 ${connectedObjectIds.length} 对同色近距离对象之间的剪线（≤ ${options.maxConnectDistanceMm} mm）。`);
    }
  }

  notes.push('曲线简化与轮廓节点修复未在本轮实现；几何合并仅作用于同线程、同针法、同参数、同填充色且接触/重叠的兼容路径。');
  return {
    design,
    embroidery,
    summary: {
      before,
      after: {
        objects: design.objects.length,
        threads: embroidery.threadPalette.length,
        embroideryObjects: embroidery.objects.length,
      },
      removedObjectIds,
      mergedThreads,
      connectedObjectIds,
      mergedObjectCount,
      mergedObjectIds,
      reordered,
      constraints,
      colorChanges,
      notes,
    },
  };
}
