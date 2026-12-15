import { describe, expect, it } from 'vitest';
import {
  PROJECT_ENTRY,
  PROJECT_RUNTIME_SCHEMA_VERSION,
  PROJECT_SCHEMA_VERSION,
  PROJECT_VERSION_SCHEMA_VERSION,
  buildProjectFiles,
  createEmptyProject,
  decodeProject,
  digitize,
  encodeProject,
  refreshManifest,
  type ProjectSnapshot,
} from '../src/index.js';
import { strToU8, zipSync } from 'fflate';
import { buildScene } from './fixtures.js';

function sealedProject(): ProjectSnapshot {
  const scene = buildScene({ densityMm: 0.6 });
  const result = digitize({ design: scene.design, embroidery: scene.embroidery });
  const snapshot = createEmptyProject({
    id: 'prj_test',
    name: 'Round trip',
    appVersion: '0.1.0',
    widthMm: 120,
    heightMm: 120,
    now: '2026-01-01T00:00:00.000Z',
  });
  snapshot.design = scene.design;
  snapshot.embroidery = scene.embroidery;
  snapshot.stitches = result.stitches;
  snapshot.colorBlocks = result.colorBlocks;
  return refreshManifest(snapshot);
}

describe('project container', () => {
  it('round-trips design, embroidery and stitches', () => {
    const original = sealedProject();
    const bytes = encodeProject(original);
    const loaded = decodeProject(bytes);

    expect(loaded.warnings).toEqual([]);
    expect(loaded.project.manifest.id).toBe('prj_test');
    expect(loaded.project.manifest.objectCount).toBe(original.design.objects.length);
    expect(loaded.project.stitches.length).toBe(original.stitches.length);
    expect(loaded.project.colorBlocks.length).toBe(original.colorBlocks.length);
    expect(loaded.project.design.objects[0]!.id).toBe(original.design.objects[0]!.id);
    expect(loaded.files).toContain(PROJECT_ENTRY.manifest);
    expect(loaded.files).toContain(PROJECT_ENTRY.stitches);

    // Re-encoding the loaded project yields the same file set (byte stability).
    const again = encodeProject(loaded.project);
    expect(again.length).toBe(bytes.length);
  });

  it('reports checksum mismatches instead of trusting tampered payloads', () => {
    const files = buildProjectFiles(sealedProject());
    const stitches = files[PROJECT_ENTRY.stitches]!;
    // Whitespace-only JSON edit: still parses, but the digest no longer matches.
    const text = new TextDecoder().decode(stitches).replace('"units":"mm"', '"units": "mm"');
    const tampered = zipSync({
      ...files,
      [PROJECT_ENTRY.stitches]: strToU8(text),
    });
    const loaded = decodeProject(tampered);
    expect(loaded.warnings.some((warning) => warning.code === 'checksum-mismatch')).toBe(true);
  });

  it('refuses projects written by a newer schema', () => {
    const files = buildProjectFiles(sealedProject());
    const manifest = JSON.parse(new TextDecoder().decode(files[PROJECT_ENTRY.manifest]!)) as Record<string, unknown>;
    manifest.schemaVersion = PROJECT_SCHEMA_VERSION + 1;
    const future = zipSync({ ...files, [PROJECT_ENTRY.manifest]: strToU8(JSON.stringify(manifest)) });
    expect(() => decodeProject(future)).toThrow(/newer/i);
  });

  it('rejects non-project bytes', () => {
    expect(() => decodeProject(strToU8('not a zip'))).toThrow(/readable project package/i);
  });

  it('round-trips runtime metadata and quality reports', () => {
    const original = sealedProject();
    original.runtime = {
      schemaVersion: PROJECT_RUNTIME_SCHEMA_VERSION,
      run: {
        engineId: 'builtin-digitizer',
        engineVersion: '0.1.0',
        startedAt: '2026-01-01T00:00:00.000Z',
        durationMs: 12.3,
        inputDigest: 'digest',
        parameterSnapshot: { densityMm: 0.4 },
        warnings: ['sample warning'],
        fingerprint: 'fingerprint',
        paramsHash: 'params',
      },
      quality: null,
      validation: [{ code: 'sample', severity: 'warning', message: 'sample issue' }],
      warnings: ['sample warning'],
    };
    original.reports = [{ id: 'rep_1', createdAt: '2026-01-01T00:00:00.000Z', report: { score: 100 } }];
    original.versions = [
      {
        schemaVersion: PROJECT_VERSION_SCHEMA_VERSION,
        id: 'ver_1',
        label: '导入 SVG',
        createdAt: '2026-01-01T00:00:00.000Z',
        design: original.design,
        embroidery: original.embroidery,
      },
    ];
    const loaded = decodeProject(encodeProject(original));
    expect(loaded.project.runtime?.run?.fingerprint).toBe('fingerprint');
    expect(loaded.project.runtime?.validation[0]?.code).toBe('sample');
    expect(loaded.project.reports).toHaveLength(1);
    expect(loaded.project.versions?.[0]?.label).toBe('导入 SVG');
    expect(loaded.files).toContain(PROJECT_ENTRY.runtime);
    expect(loaded.files).toContain(PROJECT_ENTRY.versions);
  });

  it('refuses invalid older schema versions instead of guessing a migration', () => {
    const files = buildProjectFiles(sealedProject());
    const manifest = JSON.parse(new TextDecoder().decode(files[PROJECT_ENTRY.manifest]!)) as Record<string, unknown>;
    manifest.schemaVersion = 0;
    const invalid = zipSync({ ...files, [PROJECT_ENTRY.manifest]: strToU8(JSON.stringify(manifest)) });
    expect(() => decodeProject(invalid)).toThrow(/too old|invalid/i);
  });
});
