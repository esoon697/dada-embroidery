import type { AssetStore, ProjectSnapshot, QualityReport, ValidationIssue } from '@aemb/core';
import { createLightweightSnapshot, restoreLightweightSnapshot } from '../application/index';

export type HistorySnapshot = {
  project: ProjectSnapshot;
  quality: QualityReport | null;
  run: NonNullable<ProjectSnapshot['runtime']>['run'];
  warnings: string[];
  validation: ValidationIssue[];
};

export function createHistorySnapshot(input: {
  project: ProjectSnapshot;
  quality: QualityReport | null;
  run: NonNullable<ProjectSnapshot['runtime']>['run'];
  warnings: string[];
  validation: ValidationIssue[];
}): HistorySnapshot {
  return {
    project: createLightweightSnapshot(input.project),
    quality: input.quality,
    run: input.run,
    warnings: [...input.warnings],
    validation: [...input.validation],
  };
}

export function pushHistorySnapshot(stack: readonly HistorySnapshot[], snapshot: HistorySnapshot, limit = 60): HistorySnapshot[] {
  return [...stack, snapshot].slice(-limit);
}

export function restoreHistorySnapshot(
  snapshot: HistorySnapshot,
  currentProject: ProjectSnapshot,
  options: { keepVersions?: ProjectSnapshot['versions'] } = {},
): HistorySnapshot {
  const { project } = restoreLightweightSnapshot(snapshot.project, currentProject.design.assets as AssetStore | Record<string, never>, {
    keepVersionsFrom: options.keepVersions ?? currentProject.versions,
  });
  return {
    project,
    quality: snapshot.quality,
    run: snapshot.run,
    warnings: [...snapshot.warnings],
    validation: [...snapshot.validation],
  };
}
