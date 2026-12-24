import type { DesignDocument } from './design.js';
import { objectBounds } from './design.js';
import type { EmbroideryDocument, EmbroideryObject } from './embroidery.js';

export type SewingPlanResult = {
  orderedEmbroideryIds: string[];
  colorChanges: number;
  constraints: number;
  groupedColors: number;
};

export type SewingRow = Pick<EmbroideryObject, 'id' | 'designObjectId' | 'sequence' | 'threadColorId' | 'startPoint' | 'endPoint' | 'stopAfter'>;
export type SewingGeometry = { bounds: ReturnType<typeof objectBounds>; zOrder: number; locked: boolean };

export function sewingGeometry(design: DesignDocument) {
  const paths = new Map<string, SewingGeometry>();
  for (const object of design.objects) {
    if (object.type === 'path') paths.set(object.id, { bounds: objectBounds(object), zOrder: object.zOrder, locked: object.locked });
  }
  return paths;
}

/**
 * Baseline sewing planner (Phase 5):
 * 1. Build overlap precedence constraints from z-order: if two path bounding
 *    boxes overlap, the lower-z object must be sewn before the upper one.
 * 2. Topologically order objects; while preserving those constraints, prefer
 *    the previous thread colour to reduce colour changes, then lower z-order.
 *
 * Bounding boxes are a conservative overlap test: they may add extra ordering
 * constraints when shapes' boxes overlap without their contours touching, but
 * they never allow an upper layer to be sewn before a lower overlapping layer.
 */
export function planSewingOrder(
  design: DesignDocument,
  embroidery: EmbroideryDocument,
  options: { preferShortTravel?: boolean } = {},
): SewingPlanResult {
  return planSewingRows(embroidery.objects, sewingGeometry(design), options);
}

/** Reuse measured geometry for multiple candidate sequences without sending contours to a worker. */
export function planSewingRows(
  rows: readonly SewingRow[],
  pathById: ReadonlyMap<string, SewingGeometry>,
  options: { preferShortTravel?: boolean } = {},
): SewingPlanResult {
  const nodes = rows.filter(object => pathById.has(object.designObjectId));
  const geometry = nodes.map(row => pathById.get(row.designObjectId)!);
  const adjacency: number[][] = nodes.map(() => []);
  const indegree: number[] = nodes.map(() => 0);
  const bounds = geometry.map(path => path.bounds);
  const centers = bounds.map(box => ({ x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 }));

  let constraints = 0;
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = bounds[i]!;
      const b = bounds[j]!;
      const overlap = a.minX < b.maxX - 1e-6 && a.maxX > b.minX + 1e-6 && a.minY < b.maxY - 1e-6 && a.maxY > b.minY + 1e-6;
      if (!overlap) continue;
      const za = geometry[i]!.zOrder;
      const zb = geometry[j]!.zOrder;
      if (za === zb) continue;
      const from = za < zb ? i : j;
      const to = za < zb ? j : i;
      adjacency[from]!.push(to);
      indegree[to] = (indegree[to] ?? 0) + 1;
      constraints += 1;
    }
  }

  const remaining = new Set<number>(nodes.map((_, index) => index));
  const ordered: SewingRow[] = [];
  let previousThread: string | null = null;
  let previousEnd: { x: number; y: number } | undefined;
  while (remaining.size > 0) {
    // Choose the minimum in one pass instead of sorting every available node on every step.
    let chosen = -1;
    let bestColor = Infinity;
    let bestDistance = Infinity;
    let bestZ = Infinity;
    for (const index of remaining) {
      if (indegree[index] !== 0) continue;
      const item = nodes[index]!;
      const color = previousThread !== null && item.threadColorId === previousThread ? 0 : 1;
      const start = item.startPoint ?? centers[index]!;
      const distance = options.preferShortTravel && previousEnd
        ? (previousEnd.x - start.x) ** 2 + (previousEnd.y - start.y) ** 2 : 0;
      const z = geometry[index]!.zOrder;
      if (chosen >= 0) {
        const best = nodes[chosen]!;
        const comparison = color - bestColor || distance - bestDistance || z - bestZ ||
          item.sequence - best.sequence || item.id.localeCompare(best.id);
        if (comparison >= 0) continue;
      }
      chosen = index;
      bestColor = color;
      bestDistance = distance;
      bestZ = z;
    }
    if (chosen < 0) {
      // Constraints are derived from z-order and should be acyclic; keep a
      // deterministic fallback if a malformed document still produces a cycle.
      const fallback = [...remaining].sort(
        (a, b) => nodes[a]!.sequence - nodes[b]!.sequence || nodes[a]!.id.localeCompare(nodes[b]!.id),
      );
      for (const index of fallback) ordered.push(nodes[index]!);
      break;
    }
    remaining.delete(chosen);
    const node = nodes[chosen]!;
    ordered.push(node);
    previousThread = node.threadColorId;
    previousEnd = node.endPoint ?? centers[chosen];
    for (const target of adjacency[chosen] ?? []) {
      indegree[target] = Math.max(0, (indegree[target] ?? 0) - 1);
    }
  }

  let colorChanges = 0;
  let groupedColors = 0;
  for (let i = 0; i < ordered.length; i += 1) {
    if (i > 0 && ordered[i]!.threadColorId !== ordered[i - 1]!.threadColorId) colorChanges += 1;
    if (i > 0 && ordered[i]!.threadColorId === ordered[i - 1]!.threadColorId) groupedColors += 1;
  }
  return {
    orderedEmbroideryIds: ordered.map((object) => object.id),
    colorChanges,
    constraints,
    groupedColors,
  };
}
