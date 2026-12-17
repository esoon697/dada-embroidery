import { createEmptyProject, type ProjectSnapshot } from '@aemb/core';

export function createBlankProject(name = '未命名设计'): ProjectSnapshot {
  return createEmptyProject({
    id: 'pending',
    name,
    appVersion: '0.2.0',
    widthMm: 120,
    heightMm: 120,
  });
}
