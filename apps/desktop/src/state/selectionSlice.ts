import type { ProjectSnapshot } from '@aemb/core';

export type SelectionState = {
  selectedId: string | null;
  selectedIds: string[];
};

export function normalizeSelection(ids: readonly string[]): SelectionState {
  const unique = [...new Set(ids)];
  return {
    selectedIds: unique,
    selectedId: unique.length === 1 ? unique[0]! : null,
  };
}

export function extendSelection(
  current: readonly string[], id: string, additive: boolean,
  range?: { order: readonly string[]; anchor: string },
): string[] {
  if (range) {
    const a = range.order.indexOf(range.anchor);
    const b = range.order.indexOf(id);
    if (a >= 0 && b >= 0) {
      const slice = range.order.slice(Math.min(a, b), Math.max(a, b) + 1);
      return additive ? [...new Set([...current, ...slice])] : slice;
    }
  }
  if (!additive) return [id];
  return current.includes(id) ? current.filter(item => item !== id) : [...current, id];
}

export function pruneSelection(selection: SelectionState, project: ProjectSnapshot): SelectionState {
  const existing = new Set(project.design.objects.map((object) => object.id));
  const selectedIds = selection.selectedIds.filter((id) => existing.has(id));
  return normalizeSelection(selectedIds);
}
