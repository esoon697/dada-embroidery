import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import type { DesignDocument } from './design.js';
import {
  DESIGN_SCHEMA_VERSION,
  createDesignDocument,
  stripDesignAssetPayloads,
  assetMetadataOf,
} from './design.js';
import type { EmbroideryDocument } from './embroidery.js';
import { EMBROIDERY_SCHEMA_VERSION, createEmbroideryDocument } from './embroidery.js';
import type { ColorBlock, Stitch, StitchKind } from './stitch.js';
import { computeStatistics } from './stitch.js';
import { fnv1a64 } from './ids.js';
import type { EngineRunMeta, ValidationIssue } from './engine.js';
import type { QualityReport } from './quality.js';
import type { ExportRecord, PlanStatus, StitchPlanMeta } from './plan.js';
import { CURRENT_HASH_VERSION, evaluatePlanStatus } from './plan.js';

export const PROJECT_FORMAT = 'aemb-project';
export const PROJECT_SCHEMA_VERSION = 2;
export const PROJECT_LEGACY_SCHEMA_VERSION = 1;
export const PROJECT_RUNTIME_SCHEMA_VERSION = 2;
export const PROJECT_VERSION_SCHEMA_VERSION = 1;
export const STITCH_FILE_SCHEMA_VERSION = 1;

export const PROJECT_ENTRY = {
  manifest: 'manifest.json',
  design: 'design.json',
  embroidery: 'embroidery.json',
  stitches: 'stitches.json',
  plan: 'plan.json',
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
  colorChanges?: number;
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
  schemaVersion: number;
  run: EngineRunMeta | null;
  quality: QualityReport | null;
  validation: ValidationIssue[];
  warnings: string[];
  /** Derived compatibility flag from old projects only; never used for freshness. */
  stitchesStale?: boolean;
  /** Authoritative current stitch plan identity. */
  plan?: StitchPlanMeta | null;
  /** Current-plan and historical export records. */
  exports?: ExportRecord[];
  /** Selected hoop / machine frame for fit-area checks (optional). */
  selectedHoopId?: string | null;
  machineName?: string | null;
};

/**
 * Lightweight design/embroidery snapshot for rollback. Asset payloads and
 * stitches are intentionally not duplicated: versions only keep asset
 * references and deterministic stitches are regenerated from parameters.
 */
export type ProjectVersion = {
  schemaVersion: typeof PROJECT_VERSION_SCHEMA_VERSION;
  id: string;
  label: string;
  createdAt: string;
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  assetRefs?: string[];
};

export type ProjectSnapshot = {
  manifest: ProjectManifest;
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  stitches: Stitch[];
  colorBlocks: ColorBlock[];
  reports: QualityReportFile[];
  runtime?: ProjectRuntimeState;
  versions?: ProjectVersion[];
};

export type ProjectWarning = { code: string; message: string };

export type LoadedProject = {
  project: ProjectSnapshot;
  warnings: ProjectWarning[];
  files: string[];
  /** Schema version actually read from the package (1 = legacy, 2 = current). */
  sourceSchemaVersion?: number;
};

export type ProjectPlanFile = {
  schemaVersion: number;
  plan: StitchPlanMeta | null;
  qualityReportId: string | null;
  exports: ExportRecord[];
};

const STITCH_KINDS: StitchKind[] = ['normal', 'jump', 'trim', 'color-change', 'stop', 'end'];
const LEGACY_STITCH_KINDS: StitchKind[] = STITCH_KINDS;

function base64ToBytes(base64: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  return new Uint8Array(Buffer.from(base64, 'base64'));
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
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
    schemaVersion: STITCH_FILE_SCHEMA_VERSION,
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
  // Version 1 files used a different kind order (color-change before trim);
  // tolerate it so legacy .aemb packages keep decoding correctly.
  const kinds = file.kinds && file.kinds.length > 0 ? file.kinds : LEGACY_STITCH_KINDS;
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

function lightweightVersion(version: ProjectVersion): ProjectVersion {
  const design = stripDesignAssetPayloads(version.design);
  design.revision = version.design.revision ?? 0;
  return {
    schemaVersion: PROJECT_VERSION_SCHEMA_VERSION,
    id: version.id,
    label: version.label,
    createdAt: version.createdAt,
    design,
    embroidery: structuredClone(version.embroidery),
    assetRefs: version.assetRefs ?? Object.keys(version.design.assets ?? {}).sort(),
  };
}

export function buildProjectFiles(project: ProjectSnapshot): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  const design = stripDesignAssetPayloads(project.design);
  design.revision = project.design.revision ?? 0;
  // Binary payloads are written once, under assets/<id>.<ext>.
  for (const asset of Object.values(project.design.assets)) {
    if (asset.dataBase64 === undefined) continue;
    const bytes = base64ToBytes(asset.dataBase64);
    files[`${PROJECT_ENTRY.assetsDir}${asset.id}.${extensionForMime(asset.mime)}`] = bytes;
  }
  const stats = computeStatistics(project.stitches, project.colorBlocks);
  const manifest: ProjectManifest = {
    ...project.manifest,
    schemaVersion: PROJECT_SCHEMA_VERSION,
    assetCount: Object.keys(project.design.assets).length,
    objectCount: project.design.objects.length,
    stitchCount: stats.normal,
    colorBlocks: stats.colorBlocks,
    colorChanges: stats.colorChanges,
  };
  files[PROJECT_ENTRY.manifest] = strToU8(JSON.stringify(manifest, null, 2));
  const designFile = { ...design, assetRefs: Object.keys(design.assets).sort() };
  files[PROJECT_ENTRY.design] = strToU8(JSON.stringify(designFile, null, 2));
  files[PROJECT_ENTRY.embroidery] = strToU8(JSON.stringify(project.embroidery, null, 2));
  files[PROJECT_ENTRY.stitches] = strToU8(
    JSON.stringify(
      encodeStitchFile(project.stitches, project.colorBlocks, {
        id: project.runtime?.run?.engineId ?? project.runtime?.plan?.engine.id ?? 'builtin-digitizer',
        version: project.runtime?.run?.engineVersion ?? project.runtime?.plan?.engine.version ?? '0.2.0',
        fingerprint: project.runtime?.plan?.fingerprint ?? project.runtime?.run?.fingerprint ?? project.manifest.id,
      }),
    ),
  );
  const planFile: ProjectPlanFile = {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    plan: project.runtime?.plan ?? null,
    qualityReportId: project.runtime?.quality?.id ?? null,
    exports: project.runtime?.exports ?? [],
  };
  files[PROJECT_ENTRY.plan] = strToU8(JSON.stringify(planFile, null, 2));
  if (project.runtime) {
    const { plan: _plan, exports: _exports, ...runtimeRest } = project.runtime;
    files[PROJECT_ENTRY.runtime] = strToU8(
      JSON.stringify({ ...runtimeRest, schemaVersion: PROJECT_RUNTIME_SCHEMA_VERSION }, null, 2),
    );
  }
  const versions = (project.versions ?? []).slice(-60).map(lightweightVersion);
  if (versions.length > 0) {
    files[PROJECT_ENTRY.versions] = strToU8(JSON.stringify(versions, null, 2));
  }
  for (const report of project.reports.slice(-20)) {
    files[`${PROJECT_ENTRY.reportsDir}${report.id}.json`] = strToU8(JSON.stringify(report, null, 2));
  }
  files[PROJECT_ENTRY.readme] = strToU8(
    [
      'AI Embroidery project package',
      `format=${PROJECT_FORMAT} schemaVersion=${PROJECT_SCHEMA_VERSION}`,
      `name=${project.manifest.name}`,
      `created=${project.manifest.createdAt}`,
      '',
      'This package stores editable design objects, embroidery parameters, the current stitch plan and generated stitches.',
      'Binary assets are stored once under assets/<id>.<ext>; design.json and history/versions.json only keep asset references.',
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

function legacyPlanFromRuntime(
  manifest: ProjectManifest,
  runtime: ProjectRuntimeState,
  design: DesignDocument,
  stitches: readonly Stitch[],
  colorBlocks: readonly ColorBlock[],
): StitchPlanMeta | null {
  if (runtime.plan) return runtime.plan;
  const run = runtime.run;
  if (!run) return null;
  return {
    id: `plan_legacy_${manifest.id}`,
    projectId: manifest.id,
    revision: design.revision ?? 0,
    hashVersion: 1,
    inputDigest: run.inputDigest || run.fingerprint || 'legacy',
    fingerprint: run.fingerprint || run.inputDigest || 'legacy',
    engine: { id: run.engineId || 'builtin-digitizer', version: run.engineVersion || '0.1.0' },
    createdAt: run.startedAt || new Date().toISOString(),
    counts: {
      total: stitches.length,
      normal: stitches.filter((stitch) => stitch.kind === 'normal').length,
      colorBlocks: colorBlocks.length,
      colorChanges: stitches.filter((stitch) => stitch.kind === 'color-change').length,
    },
    durationMs: run.durationMs,
    legacy: true,
  };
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
  if (manifest.schemaVersion < PROJECT_LEGACY_SCHEMA_VERSION) {
    throw new Error(
      `Project schemaVersion ${manifest.schemaVersion} is invalid or too old; no migration path is registered for it.`,
    );
  }
  const sourceSchemaVersion = manifest.schemaVersion;
  if (sourceSchemaVersion === PROJECT_LEGACY_SCHEMA_VERSION) {
    warnings.push({
      code: 'legacy-schema-v1',
      message: 'Project was saved with schema v1; it can be edited and will be saved as v2 (legacy stitch plan requires re-digitizing before export).',
    });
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
  if (design.schemaVersion !== DESIGN_SCHEMA_VERSION) {
    throw new Error(`Design schemaVersion ${String(design.schemaVersion)} is unsupported by this app (${DESIGN_SCHEMA_VERSION}).`);
  }
  if (embroidery.schemaVersion !== EMBROIDERY_SCHEMA_VERSION) {
    throw new Error(
      `Embroidery schemaVersion ${String(embroidery.schemaVersion)} is unsupported by this app (${EMBROIDERY_SCHEMA_VERSION}).`,
    );
  }
  if (stitchFile.schemaVersion !== 1 && stitchFile.schemaVersion !== PROJECT_SCHEMA_VERSION) {
    throw new Error(`Stitch schemaVersion ${String(stitchFile.schemaVersion)} is unsupported by this app.`);
  }
  design.revision = Number.isInteger(design.revision) ? design.revision : 0;
  for (const [id, asset] of Object.entries(design.assets)) {
    const metadata = assetMetadataOf(asset);
    design.assets[id] = { ...metadata, ...(asset.dataBase64 !== undefined ? { dataBase64: asset.dataBase64 } : {}) } as typeof asset;
  }
  const { stitches, colorBlocks } = decodeStitchFile(stitchFile);

  // Recover binary payloads from assets/<id>.* when design.json only has refs (v2).
  for (const asset of Object.values(design.assets)) {
    if (typeof asset.dataBase64 === 'string' && asset.dataBase64.length > 0) continue;
    const memberPrefix = `${PROJECT_ENTRY.assetsDir}${asset.id}.`;
    const member = files.find((path) => path.startsWith(memberPrefix));
    const data = member ? unzipped[member] : undefined;
    if (data) {
      asset.dataBase64 = bytesToBase64(data);
      if (sourceSchemaVersion === PROJECT_SCHEMA_VERSION) {
        // Expected v2 path: payload lives solely in the binary member.
      } else {
        warnings.push({ code: 'asset-recovered', message: `Asset ${asset.id} recovered from package member ${member}.` });
      }
    } else {
      warnings.push({ code: 'asset-missing-data', message: `Asset ${asset.id} has no inline payload.` });
    }
  }
  // Fail closed on orphaned asset members? They are harmless; keep a warning for audit.
  const referencedAssetIds = new Set(Object.keys(design.assets));
  for (const path of files) {
    if (!path.startsWith(PROJECT_ENTRY.assetsDir)) continue;
    const name = path.slice(PROJECT_ENTRY.assetsDir.length);
    const id = name.replace(/\.[^.]+$/, '');
    if (!referencedAssetIds.has(id)) {
      warnings.push({ code: 'orphan-asset', message: `Package asset member ${path} is not referenced by design.json.` });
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
          .slice(-60)
          .map(lightweightVersion);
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
      if (parsed && typeof parsed === 'object' && (parsed.schemaVersion === 1 || parsed.schemaVersion === 2 || parsed.schemaVersion === PROJECT_RUNTIME_SCHEMA_VERSION)) {
        runtime = {
          schemaVersion: PROJECT_RUNTIME_SCHEMA_VERSION,
          run: parsed.run ?? null,
          quality: parsed.quality ?? null,
          validation: Array.isArray(parsed.validation) ? parsed.validation : [],
          warnings: Array.isArray(parsed.warnings) ? parsed.warnings.filter((item) => typeof item === 'string') : [],
          stitchesStale: parsed.stitchesStale === true ? true : undefined,
          plan: parsed.plan ?? null,
          exports: Array.isArray(parsed.exports) ? parsed.exports : [],
          ...(parsed.selectedHoopId !== undefined ? { selectedHoopId: parsed.selectedHoopId } : {}),
          ...(parsed.machineName !== undefined ? { machineName: parsed.machineName } : {}),
        };
      } else {
        warnings.push({ code: 'bad-runtime', message: 'runtime.json has an unsupported schema; runtime metadata ignored.' });
      }
    } catch {
      warnings.push({ code: 'bad-runtime', message: 'runtime.json is not valid JSON; runtime metadata ignored.' });
    }
  }
  if (!runtime) {
    runtime = {
      schemaVersion: PROJECT_RUNTIME_SCHEMA_VERSION,
      run: null,
      quality: null,
      validation: [],
      warnings: [],
      plan: null,
      exports: [],
    };
  }

  const planBytes = unzipped[PROJECT_ENTRY.plan];
  if (planBytes) {
    try {
      const parsed = JSON.parse(strFromU8(planBytes)) as Partial<ProjectPlanFile>;
      if (parsed && typeof parsed === 'object') {
        if (parsed.plan && typeof parsed.plan === 'object') runtime.plan = parsed.plan;
        if (Array.isArray(parsed.exports)) runtime.exports = parsed.exports;
        if (!runtime.quality && parsed.qualityReportId) {
          // Quality report will be attached below after reports are loaded.
        }
      }
    } catch {
      warnings.push({ code: 'bad-plan', message: 'plan.json is not valid JSON; plan identity ignored.' });
    }
  }
  // Legacy v1 packages have no plan.json; synthesize a legacy plan from runtime.run.
  if (!runtime.plan && runtime.run) {
    runtime.plan = legacyPlanFromRuntime(manifest, runtime, design, stitches, colorBlocks);
  } else if (runtime.plan && runtime.plan.hashVersion !== CURRENT_HASH_VERSION) {
    runtime.plan = { ...runtime.plan, legacy: true };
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
  if (!runtime.quality && planBytes) {
    try {
      const parsedPlan = JSON.parse(strFromU8(planBytes)) as Partial<ProjectPlanFile>;
      if (parsedPlan.qualityReportId) {
        const file = reports.find((entry) => entry.id === parsedPlan.qualityReportId);
        if (file && file.report && typeof file.report === 'object') {
          runtime.quality = file.report as QualityReport;
        }
      }
    } catch {
      // already reported above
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
      runtime,
      ...(versions && versions.length > 0 ? { versions } : {}),
    },
    warnings,
    files,
    sourceSchemaVersion,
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
      colorChanges: 0,
    },
    design,
    embroidery: createEmbroideryDocument(),
    stitches: [],
    colorBlocks: [],
    reports: [],
    runtime: {
      schemaVersion: PROJECT_RUNTIME_SCHEMA_VERSION,
      run: null,
      quality: null,
      validation: [],
      warnings: [],
      plan: null,
      exports: [],
    },
    versions: [],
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
      colorChanges: stats.colorChanges,
    },
  };
}

export function projectStatistics(project: ProjectSnapshot): ReturnType<typeof computeStatistics> {
  return computeStatistics(project.stitches, project.colorBlocks);
}

export function projectPlanStatus(project: ProjectSnapshot): PlanStatus {
  return evaluatePlanStatus(project);
}

export { base64ToBytes, bytesToBase64 };
