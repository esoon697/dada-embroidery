import { version as appVersion } from '../../package.json';
import { createEmptyProject, type ProjectSnapshot } from '@aemb/core';

export function createBlankProject(name = '未命名设计'): ProjectSnapshot {
  return createEmptyProject({
    id: 'pending',
    name,
    appVersion,
    widthMm: 120,
    heightMm: 120,
  });
}
