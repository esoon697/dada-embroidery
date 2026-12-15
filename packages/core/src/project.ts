import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import type { DesignDocument } from './design.js';
import { createDesignDocument } from './design.js';
import type { EmbroideryDocument } from './embroidery.js';
import { EMBROIDERY_SCHEMA_VERSION, createEmbroideryDocument } from './embroidery.js';
import type { ColorBlock, Stitch, StitchKind } from './stitch.js';
import { computeStatistics } from './stitch.js';
import { fnv1a64 } from './ids.js';
import type { EngineRunMeta, ValidationIssue } from './engine.js';
import type { QualityReport } from './quality.js';

export const PROJECT_FORMAT = 'aemb-project';
export const PROJECT_SCHEMA_VERSION = 1;
export const PROJECT_RUNTIME_SCHEMA_VERSION = 1;
export const PROJECT_VERSION_SCHEMA_VERSION = 1;

export const PROJECT_ENTRY = {
  manifest: 'manifest.json',
  design: 'design.json',
  embroidery: 'embroidery.json',
  stitches: 'stitches.json',
  runtime: 'runtime.json',
  versions: 'history/versions.json',
  checksums: 'checksums.json',
  readme: 'README.txt',
  assetsDir: 'assets/',
  reportsDir: 'reports/',
} as const;

export type ProjectManifest = {
  format: typeof PROJECT_FORMAT;
  schemaVersion: number;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  appVersion: string;
  assetCount: number;
  objectCount: number;
  stitchCount: number;
  colorBlocks?: number;
};

export type StitchFile = {
  schemaVersion: number;
  engine: { id: string; version: string; fingerprint?: string };
  units: 'mm';
  origin: 'top-left';
  yAxis: 'down';
  kinds: StitchKind[];
  /** [x, y, kindIndex, sourceObjectId?, role?] tuples in millimetres. */
  data: Array<[number, number, number, string?, ('underlay' | 'top')?]>;
  blocks?: ColorBlock[];
};

export type QualityReportFile = {
  id: string;
  createdAt: string;
  report: unknown;
};

export type ProjectRuntimeState = {
  schemaVersion: typeof PROJECT_RUNTIME_SCHEMA_VERSION;
  run: EngineRunMeta | null;
  quality: QualityReport | null;
  validation: ValidationIssue[];
  warnings: string[];
  /** True when design/parameters were edited after the last successful digitize. */
  stitchesStale?: boolean;
};

/**
 * Design/embroidery snapshot for rollback. Stitches are intentionally not
 * duplicated here: the deterministic engine regenerates them from the version
 * parameters, keeping the file much smaller than full project snapshots.
 */
export type ProjectVersion = {
  schemaVersion: typeof PROJECT_VERSION_SCHEMA_VERSION;
  id: string;
  label: string;
  createdAt: string;
  design: DesignDocument;
  embroidery: EmbroideryDocument;
};

export type ProjectSnapshot = {
  manifest: ProjectManifest;
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  stitches: Stitch[];
  colorBlocks: ColorBlock[];
  reports: QualityReportFile[];
  /** Last engine/quality metadata, persisted in runtime.json so reopening a project does not lose audit data. */
  runtime?: ProjectRuntimeState;
  /** Design-level history used by the version panel; persisted in history/versions.json. */
  versions?: ProjectVersion[];
};

export type ProjectWarning = { code: string; message: string };

export type LoadedProject = {
  project: ProjectSnapshot;
  warnings: ProjectWarning[];
  files: string[];
};

const STITCH_KINDS: StitchKind[] = ['normal', 'jump', 'trim', 'color-change', 'stop', 'end'];

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function extensionForMime(mime: string): string {
  if (mime.includes('png')) return 'png';
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  if (mime.includes('svg')) return 'svg';
  if (mime.includes('webp')) return 'webp';
  return 'bin';
}

export function encodeStitchFile(
  stitches: readonly Stitch[],
  colorBlocks: readonly ColorBlock[],
  engine: StitchFile['engine'],
): StitchFile {
  const index = new Map<StitchKind, number>(STITCH_KINDS.map((kind, i) => [kind, i]));
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    engine,
    units: 'mm',
    origin: 'top-left',
    yAxis: 'down',
    kinds: STITCH_KINDS,
    data: stitches.map((stitch) => {
      const row: [number, number, number, string?, ('underlay' | 'top')?] = [
        round(stitch.x, 4),
        round(stitch.y, 4),
        index.get(stitch.kind) ?? 0,
      ];
      if (stitch.sourceObjectId || stitch.role) row[3] = stitch.sourceObjectId ?? '';
      if (stitch.role) row[4] = stitch.role;
      return row;
    }),
    blocks: colorBlocks.map((block) => ({ ...block })),
  };
}

export function decodeStitchFile(file: StitchFile): { stitches: Stitch[]; colorBlocks: ColorBlock[] } {
  const kinds = file.kinds && file.kinds.length > 0 ? file.kinds : STITCH_KINDS;
  const stitches = file.data.map((row) => {
    const [x, y, kindIndex, sourceObjectId, role] = row;
    const kind = kinds[kindIndex] ?? 'normal';
    const stitch: Stitch = { x: Number(x), y: Number(y), kind };
    if (sourceObjectId) stitch.sourceObjectId = sourceObjectId;
    if (role === 'underlay' || role === 'top') stitch.role = role;
    return stitch;
  });
  return { stitches, colorBlocks: file.blocks ?? [] };
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function buildProjectFiles(project: ProjectSnapshot): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  for (const asset of Object.values(project.design.assets)) {
    const bytes = base64ToBytes(asset.dataBase64);
    files[`${PROJECT_ENTRY.assetsDir}${asset.id}.${extensionForMime(asset.mime)}`] = bytes;
  }
  files[PROJECT_ENTRY.manifest] = strToU8(JSON.stringify(project.manifest, null, 2));
  files[PROJECT_ENTRY.design] = strToU8(JSON.stringify(project.design, null, 2));
  files[PROJECT_ENTRY.embroidery] = strToU8(JSON.stringify(project.embroidery, null, 2));
  files[PROJECT_ENTRY.stitches] = strToU8(
    JSON.stringify(
      encodeStitchFile(project.stitches, project.colorBlocks, {
        id: project.runtime?.run?.engineId ?? 'builtin-digitizer',
        version: project.runtime?.run?.engineVersion ?? '0.1.0',
        fingerprint: project.runtime?.run?.fingerprint ?? project.manifest.id,
      }),
    ),
  );
  if (project.runtime) {
    files[PROJECT_ENTRY.runtime] = strToU8(JSON.stringify(project.runtime, null, 2));
  }
  if (project.versions && project.versions.length > 0) {
    files[PROJECT_ENTRY.versions] = strToU8(JSON.stringify(project.versions, null, 2));
  }
  for (const report of project.reports) {
    files[`${PROJECT_ENTRY.reportsDir}${report.id}.json`] = strToU8(JSON.stringify(report, null, 2));
  }
  files[PROJECT_ENTRY.readme] = strToU8(
    [
      'AI Embroidery project package',
      `format=${PROJECT_FORMAT} schemaVersion=${PROJECT_SCHEMA_VERSION}`,
      `name=${project.manifest.name}`,
      `created=${project.manifest.createdAt}`,
      '',
      'This package stores editable design objects, embroidery parameters and generated stitches.',
      'Stitches are in millimetres with a top-left origin and Y pointing down.',
      'Unknown future schema versions are refused instead of silently converted.',
    ].join('\n'),
  );
  const checksums: Record<string, string> = {};
  for (const [path, bytes] of Object.entries(files)) {
    if (path === PROJECT_ENTRY.checksums) continue;
    checksums[path] = fnv1a64(bytes);
  }
  files[PROJECT_ENTRY.checksums] = strToU8(JSON.stringify(checksums, null, 2));
  return files;
}

export function encodeProject(project: ProjectSnapshot): Uint8Array {
  return zipSync(buildProjectFiles(project), { level: 6 });
}

export function decodeProject(bytes: Uint8Array): LoadedProject {
  const warnings: ProjectWarning[] = [];
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(bytes);
  } catch (error) {
    throw new Error(`Not a readable project package: ${(error as Error).message}`);
  }
  const files = Object.keys(unzipped).sort();
  const manifestBytes = unzipped[PROJECT_ENTRY.manifest];
  if (!manifestBytes) throw new Error('Project is missing manifest.json.');
  const manifest = JSON.parse(strFromU8(manifestBytes)) as ProjectManifest;
  if (manifest.format !== PROJECT_FORMAT) throw new Error(`Unexpected project format: ${String(manifest.format)}`);
  if (!Number.isInteger(manifest.schemaVersion)) throw new Error('Project manifest has no valid integer schemaVersion.');
  if (manifest.schemaVersion > PROJECT_SCHEMA_VERSION) {
    throw new Error(
      `Project schemaVersion ${manifest.schemaVersion} is newer than this app supports (${PROJECT_SCHEMA_VERSION}). Update the app instead of converting.`,
    );
  }
  if (manifest.schemaVersion < 1) {
    throw new Error(
      `Project schemaVersion ${manifest.schemaVersion} is invalid or too old; no migration path is registered for it.`,
    );
  }

  const checksumBytes = unzipped[PROJECT_ENTRY.checksums];
  if (checksumBytes) {
    try {
      const expected = JSON.parse(strFromU8(checksumBytes)) as Record<string, string>;
      for (const [path, digest] of Object.entries(expected)) {
        const data = unzipped[path];
        if (!data) {
          warnings.push({ code: 'missing-file', message: `Missing package file: ${path}` });
          continue;
        }
        const actual = fnv1a64(data);
        if (actual !== digest) warnings.push({ code: 'checksum-mismatch', message: `Checksum mismatch: ${path}` });
      }
    } catch {
      warnings.push({ code: 'bad-checksums', message: 'checksums.json is not valid JSON; integrity unchecked.' });
    }
  } else {
    warnings.push({ code: 'no-checksums', message: 'Package has no checksums.json; integrity unchecked.' });
  }

  const designBytes = unzipped[PROJECT_ENTRY.design];
  const embroideryBytes = unzipped[PROJECT_ENTRY.embroidery];
  const stitchBytes = unzipped[PROJECT_ENTRY.stitches];
  if (!designBytes) throw new Error('Project is missing design.json.');
  if (!embroideryBytes) throw new Error('Project is missing embroidery.json.');
  if (!stitchBytes) throw new Error('Project is missing stitches.json.');

  const design = JSON.parse(strFromU8(designBytes)) as DesignDocument;
  const embroidery = JSON.parse(strFromU8(embroideryBytes)) as EmbroideryDocument;
  const stitchFile = JSON.parse(strFromU8(stitchBytes)) as StitchFile;
  if (!design || !Array.isArray(design.objects) || !design.assets || typeof design.assets !== 'object') {
    throw new Error('Project design.json is malformed: objects/assets are missing.');
  }
  if (!embroidery || !Array.isArray(embroidery.objects) || !Array.isArray(embroidery.threadPalette)) {
    throw new Error('Project embroidery.json is malformed: objects/threadPalette are missing.');
  }
  if (!stitchFile || !Array.isArray(stitchFile.data)) {
    throw new Error('Project stitches.json is malformed: stitch data is missing.');
  }
  if (design.schemaVersion !== PROJECT_SCHEMA_VERSION) {
    throw new Error(`Design schemaVersion ${String(design.schemaVersion)} is unsupported by this app (${PROJECT_SCHEMA_VERSION}).`);
  }
  if (embroidery.schemaVersion !== EMBROIDERY_SCHEMA_VERSION) {
    throw new Error(
      `Embroidery schemaVersion ${String(embroidery.schemaVersion)} is unsupported by this app (${EMBROIDERY_SCHEMA_VERSION}).`,
    );
  }
  if (stitchFile.schemaVersion !== PROJECT_SCHEMA_VERSION) {
    throw new Error(`Stitch schemaVersion ${String(stitchFile.schemaVersion)} is unsupported by this app (${PROJECT_SCHEMA_VERSION}).`);
  }
  const { stitches, colorBlocks } = decodeStitchFile(stitchFile);
  // Assets are stored both inline (design.json) and as binary package members.
  // Older or hand-edited packages may only have the binary member; recover it when possible.
  for (const asset of Object.values(design.assets)) {
    if (typeof asset.dataBase64 === 'string' && asset.dataBase64.length > 0) continue;
    const memberPrefix = `${PROJECT_ENTRY.assetsDir}${asset.id}.`;
    const member = files.find((path) => path.startsWith(memberPrefix));
    const data = member ? unzipped[member] : undefined;
    if (data) {
      asset.dataBase64 = bytesToBase64(data);
      warnings.push({ code: 'asset-recovered', message: `Asset ${asset.id} recovered from package member ${member}.` });
    } else {
      warnings.push({ code: 'asset-missing-data', message: `Asset ${asset.id} has no inline payload.` });
    }
  }

  let versions: ProjectVersion[] | undefined;
  const versionBytes = unzipped[PROJECT_ENTRY.versions];
  if (versionBytes) {
    try {
      const parsed = JSON.parse(strFromU8(versionBytes)) as ProjectVersion[];
      if (Array.isArray(parsed)) {
        versions = parsed
          .filter(
            (version) =>
              version &&
              version.schemaVersion === PROJECT_VERSION_SCHEMA_VERSION &&
              typeof version.id === 'string' &&
              typeof version.label === 'string' &&
              version.design &&
              Array.isArray(version.design.objects) &&
              version.embroidery &&
              Array.isArray(version.embroidery.objects),
          )
          .slice(-60);
      } else {
        warnings.push({ code: 'bad-versions', message: 'history/versions.json is not an array; version history ignored.' });
      }
    } catch {
      warnings.push({ code: 'bad-versions', message: 'history/versions.json is not valid JSON; version history ignored.' });
    }
  }

  let runtime: ProjectRuntimeState | undefined;
  const runtimeBytes = unzipped[PROJECT_ENTRY.runtime];
  if (runtimeBytes) {
    try {
      const parsed = JSON.parse(strFromU8(runtimeBytes)) as ProjectRuntimeState;
      if (parsed && typeof parsed === 'object' && parsed.schemaVersion === PROJECT_RUNTIME_SCHEMA_VERSION) {
        runtime = {
          schemaVersion: PROJECT_RUNTIME_SCHEMA_VERSION,
          run: parsed.run ?? null,
          quality: parsed.quality ?? null,
          validation: Array.isArray(parsed.validation) ? parsed.validation : [],
          warnings: Array.isArray(parsed.warnings) ? parsed.warnings.filter((item) => typeof item === 'string') : [],
          stitchesStale: Boolean(parsed.stitchesStale),
        };
      } else {
        warnings.push({ code: 'bad-runtime', message: 'runtime.json has an unsupported schema; runtime metadata ignored.' });
      }
    } catch {
      warnings.push({ code: 'bad-runtime', message: 'runtime.json is not valid JSON; runtime metadata ignored.' });
    }
  }

  const reports: QualityReportFile[] = [];
  for (const path of files) {
    if (!path.startsWith(PROJECT_ENTRY.reportsDir) || !path.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(strFromU8(unzipped[path]!)) as QualityReportFile;
      if (parsed && typeof parsed.id === 'string') reports.push(parsed);
    } catch {
      warnings.push({ code: 'bad-report', message: `Unreadable report: ${path}` });
    }
  }

  return {
    project: {
      manifest,
      design,
      embroidery,
      stitches,
      colorBlocks,
      reports,
      ...(runtime ? { runtime } : {}),
      ...(versions && versions.length > 0 ? { versions } : {}),
    },
    warnings,
    files,
  };
}

export function createEmptyProject(input: {
  id: string;
  name: string;
  appVersion: string;
  widthMm: number;
  heightMm: number;
  now?: string;
}): ProjectSnapshot {
  const now = input.now ?? new Date().toISOString();
  const design = createDesignDocument({ widthMm: input.widthMm, heightMm: input.heightMm }, input.name);
  design.metadata.createdAt = now;
  design.metadata.modifiedAt = now;
  return {
    manifest: {
      format: PROJECT_FORMAT,
      schemaVersion: PROJECT_SCHEMA_VERSION,
      id: input.id,
      name: input.name,
      createdAt: now,
      updatedAt: now,
      appVersion: input.appVersion,
      assetCount: 0,
      objectCount: 0,
      stitchCount: 0,
      colorBlocks: 0,
    },
    design,
    embroidery: createEmbroideryDocument(),
    stitches: [],
    colorBlocks: [],
    reports: [],
  };
}

export function refreshManifest(project: ProjectSnapshot): ProjectSnapshot {
  const stats = computeStatistics(project.stitches, project.colorBlocks);
  return {
    ...project,
    manifest: {
      ...project.manifest,
      updatedAt: new Date().toISOString(),
      assetCount: Object.keys(project.design.assets).length,
      objectCount: project.design.objects.length,
      stitchCount: stats.normal,
      colorBlocks: stats.colorBlocks,
    },
  };
}

export function projectStatistics(project: ProjectSnapshot): ReturnType<typeof computeStatistics> {
  return computeStatistics(project.stitches, project.colorBlocks);
}

export { base64ToBytes, bytesToBase64 };
