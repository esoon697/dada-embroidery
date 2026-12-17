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

export function pruneSelection(selection: SelectionState, project: ProjectSnapshot): SelectionState {
  const existing = new Set(project.design.objects.map((object) => object.id));
  const selectedIds = selection.selectedIds.filter((id) => existing.has(id));
  return {
    selectedIds,
    selectedId: selection.selectedId && existing.has(selection.selectedId) ? selection.selectedId : null,
  };
}
