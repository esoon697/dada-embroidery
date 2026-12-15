import type { DesignDocument, PathObject } from './design.js';
import { objectBounds } from './design.js';
import type { EmbroideryDocument, EmbroideryObject } from './embroidery.js';

export type SewingPlanResult = {
  orderedEmbroideryIds: string[];
  colorChanges: number;
  constraints: number;
  groupedColors: number;
};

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
export function planSewingOrder(design: DesignDocument, embroidery: EmbroideryDocument): SewingPlanResult {
  const pathById = new Map<string, PathObject>();
  for (const object of design.objects) {
    if (object.type === 'path') pathById.set(object.id, object);
  }
  const nodes = embroidery.objects.filter((object) => pathById.has(object.designObjectId));
  const adjacency: number[][] = nodes.map(() => []);
  const indegree: number[] = nodes.map(() => 0);
  const bounds = nodes.map((object) => objectBounds(pathById.get(object.designObjectId)!));

  let constraints = 0;
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = bounds[i]!;
      const b = bounds[j]!;
      const overlap = a.minX < b.maxX - 1e-6 && a.maxX > b.minX + 1e-6 && a.minY < b.maxY - 1e-6 && a.maxY > b.minY + 1e-6;
      if (!overlap) continue;
      const za = pathById.get(nodes[i]!.designObjectId)!.zOrder;
      const zb = pathById.get(nodes[j]!.designObjectId)!.zOrder;
      if (za === zb) continue;
      const from = za < zb ? i : j;
      const to = za < zb ? j : i;
      adjacency[from]!.push(to);
      indegree[to] = (indegree[to] ?? 0) + 1;
      constraints += 1;
    }
  }

  const remaining = new Set<number>(nodes.map((_, index) => index));
  const ordered: EmbroideryObject[] = [];
  let previousThread: string | null = null;
  while (remaining.size > 0) {
    const ready = [...remaining].filter((index) => (indegree[index] ?? 0) === 0);
    if (ready.length === 0) {
      // Constraints are derived from z-order and should be acyclic; keep a
      // deterministic fallback if a malformed document still produces a cycle.
      const fallback = [...remaining].sort(
        (a, b) => nodes[a]!.sequence - nodes[b]!.sequence || nodes[a]!.id.localeCompare(nodes[b]!.id),
      );
      for (const index of fallback) ordered.push(nodes[index]!);
      break;
    }
    ready.sort((a, b) => {
      const nodeA = nodes[a]!;
      const nodeB = nodes[b]!;
      const sameThreadA = previousThread !== null && nodeA.threadColorId === previousThread ? 0 : 1;
      const sameThreadB = previousThread !== null && nodeB.threadColorId === previousThread ? 0 : 1;
      if (sameThreadA !== sameThreadB) return sameThreadA - sameThreadB;
      const zA = pathById.get(nodeA.designObjectId)!.zOrder;
      const zB = pathById.get(nodeB.designObjectId)!.zOrder;
      if (zA !== zB) return zA - zB;
      return nodeA.sequence - nodeB.sequence || nodeA.id.localeCompare(nodeB.id);
    });
    const chosen = ready[0]!;
    remaining.delete(chosen);
    const node = nodes[chosen]!;
    ordered.push(node);
    previousThread = node.threadColorId;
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
