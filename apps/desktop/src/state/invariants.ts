import type { ProjectSnapshot } from '@aemb/core';

export type EditableCheck = {
  allowed: boolean;
  lockedIds: string[];
  message: string | null;
};

/** Pure action-layer lock invariant shared by commands and tests (LC-11). */
export function checkEditable(
  project: ProjectSnapshot,
  ids: readonly string[],
  action = '编辑',
): EditableCheck {
  const unique = [...new Set(ids)];
  const lockedIds = unique.filter(
    (id) => project.design.objects.find((object) => object.id === id)?.locked === true,
  );
  return {
    allowed: lockedIds.length === 0,
    lockedIds,
    message: lockedIds.length > 0 ? `对象已锁定，${action}被驳回：${lockedIds.join(', ')}` : null,
  };
}
