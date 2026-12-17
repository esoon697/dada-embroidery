import { createEmptyProject, type ProjectSnapshot } from '@aemb/core';
import { createProjectVersion } from '../application/index';

export function createBlankProject(name = '未命名设计'): ProjectSnapshot {
  return createEmptyProject({
    id: 'pending',
    name,
    appVersion: '0.2.0',
    widthMm: 120,
    heightMm: 120,
  });
}

export function appendVersion(project: ProjectSnapshot, label: string, maxVersions = 60): ProjectSnapshot {
  const version = createProjectVersion({ project, label });
  return { ...project, versions: [...(project.versions ?? []), version].slice(-maxVersions) };
}

export function ensureInitialVersion(project: ProjectSnapshot, label: string): ProjectSnapshot {
  if (!project.versions || project.versions.length === 0) return appendVersion(project, label);
  return project;
}
