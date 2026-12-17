import { describe, expect, it } from 'vitest';
import { createEmptyProject, type ProjectSnapshot, type ProjectVersion } from '@aemb/core';
import { HistoryService, createProjectVersion, createLightweightSnapshot } from '../index';
import {
  MAX_PROJECT_VERSIONS,
  ensureProjectVersion,
  pushProjectVersion,
  snapshotOfState,
} from '../../state/controllers/historyController';

function blankProject(): ProjectSnapshot {
  return createEmptyProject({
    id: 'prj_history_compare',
    name: 'History compare',
    appVersion: '0.4.0',
    widthMm: 120,
    heightMm: 120,
    now: '2026-12-17T00:00:00.000Z',
  });
}

function versionShape(version: ProjectVersion) {
  return {
    label: version.label,
    schemaVersion: version.schemaVersion,
    assetRefs: version.assetRefs,
    machineDocumentIds: version.machineDocumentIds,
    designName: version.design.metadata.name,
    designObjectCount: version.design.objects.length,
    embroideryObjectCount: version.embroidery.objects.length,
    assetPayloadsStripped: Object.values(version.design.assets).every((asset) => asset.dataBase64 === undefined),
  };
}

describe('history consolidation behavior comparison', () => {
  it('consolidated pushProjectVersion and HistoryService.pushVersion produce equivalent versions and 60-entry cap', () => {
    const base = blankProject();
    const consolidated = structuredClone(base);
    const history = structuredClone(base);
    for (let index = 0; index < 65; index += 1) {
      pushProjectVersion(consolidated, `编辑 ${index}`);
      history.versions = new HistoryService().pushVersion(history, `编辑 ${index}`).versions;
      expect(consolidated.versions).toHaveLength(Math.min(index + 1, 60));
      expect(history.versions).toHaveLength(Math.min(index + 1, 60));
      expect(versionShape(consolidated.versions!.at(-1)!)).toEqual(versionShape(history.versions!.at(-1)!));
      expect(consolidated.versions!.at(-1)!.label).toBe(`编辑 ${index}`);
    }
    expect(consolidated.versions!.map((version) => version.label)).toEqual(history.versions!.map((version) => version.label));
    expect(consolidated.versions![0]!.label).toBe('编辑 5');
    expect(consolidated.versions!.at(-1)!.label).toBe('编辑 64');
    expect(MAX_PROJECT_VERSIONS).toBe(60);
  });

  it('ensureProjectVersion initializes only empty histories and preserves existing versions', () => {
    const empty = blankProject();
    const initial = ensureProjectVersion(empty, '打开项目');
    expect(initial.versions).toHaveLength(1);
    expect(versionShape(initial.versions![0]!)).toMatchObject({
      label: '打开项目',
      assetRefs: [],
      assetPayloadsStripped: true,
    });
    expect(empty.versions).toEqual([]);

    const existing = structuredClone(initial);
    const unchanged = ensureProjectVersion(existing, '不应追加');
    expect(unchanged.versions).toHaveLength(1);
    expect(unchanged.versions![0]!.id).toBe(existing.versions![0]!.id);
  });

  it('createProjectVersion and HistoryService.pushVersion use the same lightweight version semantics', () => {
    const project = blankProject();
    const direct = createProjectVersion({ project, label: '直接', now: '2026-12-17T00:00:00.000Z', id: 'ver_fixed' });
    const viaService = new HistoryService().makeVersion(project, '直接', '2026-12-17T00:00:00.000Z');
    expect(versionShape(viaService)).toEqual(versionShape(direct));
    expect(viaService.id).not.toBe(direct.id);
    expect(versionShape(direct)).toMatchObject({
      label: '直接',
      assetRefs: [],
      assetPayloadsStripped: true,
    });
  });

  it('snapshotOfState keeps the same lightweight structure as the previous workspace snapshot helper', () => {
    const project = blankProject();
    const snapshot = snapshotOfState({
      project,
      quality: null,
      run: null,
      warnings: ['w'],
      validation: [],
    });
    expect(snapshot.project.versions).toBeUndefined();
    expect(snapshot.warnings).toEqual(['w']);
    expect(snapshot.project.design.metadata.name).toBe('History compare');
    expect(createLightweightSnapshot(project).design.assets).toEqual({});
  });
});
