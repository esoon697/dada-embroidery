import { validSewOut, type SewOut } from './sewOut.js';
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import type { DesignDocument } from './design.js';
import {
  DESIGN_SCHEMA_VERSION,
  createDesignDocument,
  validLettering,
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
import type { ImportedMachineDocument } from './machineTypes.js';
import { MACHINE_DOCUMENT_SCHEMA_VERSION, isEmbroideryFileFormat } from './machineTypes.js';
import type { BaseStitchPlan, StitchEditLayer, StitchEditingState } from './stitchEditing.js';
import { STITCH_EDIT_SCHEMA_VERSION, restoreStitchEditingState } from './stitchEditing.js';
import type { AiWorkspaceState } from './aiSession.js';
import {
  AI_WORKSPACE_SCHEMA_VERSION,
  interruptPendingAiCandidates,
  validateAiWorkspaceState,
} from './aiSession.js';

export const PROJECT_FORMAT = 'aemb-project';
/** Current package schema: v3 adds machines.json + raw machine asset links. */
export const PROJECT_SCHEMA_VERSION = 3;
export const PROJECT_LEGACY_SCHEMA_VERSION = 1;
/** Older schemas with a registered automatic migration path (1, 2 -> 3). */
export const PROJECT_MIGRATABLE_SCHEMA_VERSIONS = [1, 2] as const;
export const PROJECT_MACHINE_FILE_SCHEMA_VERSION = 1;
export const PROJECT_STITCH_EDITS_SCHEMA_VERSION = STITCH_EDIT_SCHEMA_VERSION;
export const PROJECT_AI_SESSIONS_SCHEMA_VERSION = AI_WORKSPACE_SCHEMA_VERSION;
export const PROJECT_RUNTIME_SCHEMA_VERSION = 2;
export const PROJECT_VERSION_SCHEMA_VERSION = 1;
export const STITCH_FILE_SCHEMA_VERSION = 1;

export const PROJECT_ENTRY = {
  manifest: 'manifest.json',
  design: 'design.json',
  embroidery: 'embroidery.json',
  stitches: 'stitches.json',
  plan: 'plan.json',
  machines: 'machines.json',
  stitchEdits: 'stitch-edits.json',
  aiSessions: 'ai-sessions.json',
  runtime: 'runtime.json',
  versions: 'history/versions.json',
  sewOuts: 'history/sew-outs.json',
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
  /** v3: number of ImportedMachineDocument records stored in machines.json. */
  machineDocumentCount?: number;
  /** v3: number of untouched raw machine-file assets stored under assets/. */
  machineAssetCount?: number;
  /** Phase 2: number of applied manual stitch-edit operations in stitch-edits.json. */
  stitchEditCount?: number;
  /** Phase 4: AI session/candidate counts in ai-sessions.json. */
  aiSessionCount?: number;
  aiCandidateCount?: number;
};

export type ProjectAiSessionsFile = AiWorkspaceState;

export type ProjectMachineFile = {
  schemaVersion: number;
  documents: ImportedMachineDocument[];
};

export type ProjectStitchEditsFile = {
  schemaVersion: number;
  basePlan: BaseStitchPlan;
  editLayer: StitchEditLayer;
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
  /** v3: raw machine documents that existed when this version was recorded. */
  machineDocumentIds?: string[];
};

export type ProjectSnapshot = {
  manifest: ProjectManifest;
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  stitches: Stitch[];
  colorBlocks: ColorBlock[];
  reports: QualityReportFile[];
  sewOuts?: readonly SewOut[];
  runtime?: ProjectRuntimeState;
  versions?: ProjectVersion[];
  /** v3: raw machine imports keyed by ImportedMachineDocument.id (never fabricated for v1/v2). */
  machineDocuments?: Record<string, ImportedMachineDocument>;
  /** Phase 2: base plan + manual edit layer; stitches/colorBlocks mirror finalDocument. */
  stitchEditing?: StitchEditingState;
  /** Phase 4: AI sessions/candidates metadata; image binaries live in design.assets. */
  aiWorkspace?: AiWorkspaceState;
};

export type ProjectWarning = { code: string; message: string };

export type LoadedProject = {
  project: ProjectSnapshot;
  warnings: ProjectWarning[];
  files: string[];
  /** Schema version actually read before migration. */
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
const MACHINE_STITCH_KINDS = new Set(['stitch', 'jump', 'trim', 'color-change', 'stop', 'end']);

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

const MACHINE_EXTENSIONS = new Set(['dst', 'pes', 'pec', 'exp', 'jef']);

function extensionForAsset(asset: { kind: string; mime: string; fileName?: string }): string {
  if (asset.kind === 'import-embroidery') {
    const ext = (asset.fileName ?? '').split('.').pop()?.toLowerCase();
    if (ext && MACHINE_EXTENSIONS.has(ext)) return ext;
    const mimeExt = asset.mime.split('.').pop()?.toLowerCase();
    if (mimeExt && MACHINE_EXTENSIONS.has(mimeExt)) return mimeExt;
  }
  return extensionForMime(asset.mime);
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
  // Honor the stored mapping. Never reinterpret an unknown command as a needle drop.
  const kinds = file.kinds && file.kinds.length > 0 ? file.kinds : LEGACY_STITCH_KINDS;
  const stitches = file.data.map((row, i) => {
    if (!Array.isArray(row) || !Number.isFinite(row[0]) || !Number.isFinite(row[1])) {
      throw new Error('stitches.json 第 ' + (i + 1) + ' 条针迹坐标无效。');
    }
    const [x, y, kindIndex, sourceObjectId, role] = row;
    const kind = kinds[kindIndex];
    if (!Number.isInteger(kindIndex) || !kind || !STITCH_KINDS.includes(kind)) {
      throw new Error('stitches.json 第 ' + (i + 1) + ' 条针迹指令无效。');
    }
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
    ...(version.machineDocumentIds ? { machineDocumentIds: [...version.machineDocumentIds] } : {}),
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
    files[`${PROJECT_ENTRY.assetsDir}${asset.id}.${extensionForAsset(asset)}`] = bytes;
  }
  const stats = computeStatistics(project.stitches, project.colorBlocks);
  const machineDocuments = project.machineDocuments ?? {};
  const machineDocumentList = Object.values(machineDocuments);
  const manifest: ProjectManifest = {
    ...project.manifest,
    schemaVersion: PROJECT_SCHEMA_VERSION,
    assetCount: Object.keys(project.design.assets).length,
    objectCount: project.design.objects.length,
    stitchCount: stats.normal,
    colorBlocks: stats.colorBlocks,
    colorChanges: stats.colorChanges,
    machineDocumentCount: machineDocumentList.length,
    machineAssetCount: Object.values(project.design.assets).filter((asset) => asset.kind === 'import-embroidery').length,
    stitchEditCount: project.stitchEditing?.editLayer.operations.length ?? 0,
    aiSessionCount: project.aiWorkspace?.sessions.length ?? 0,
    aiCandidateCount: project.aiWorkspace?.candidates.length ?? 0,
  };
  files[PROJECT_ENTRY.manifest] = strToU8(JSON.stringify(manifest, null, 2));
  const designFile = { ...design, assetRefs: Object.keys(design.assets).sort() };
  files[PROJECT_ENTRY.design] = strToU8(JSON.stringify(designFile, null, 2));
  files[PROJECT_ENTRY.embroidery] = strToU8(JSON.stringify(project.embroidery, null, 2));
  const machineFile: ProjectMachineFile = {
    schemaVersion: PROJECT_MACHINE_FILE_SCHEMA_VERSION,
    documents: machineDocumentList,
  };
  files[PROJECT_ENTRY.machines] = strToU8(JSON.stringify(machineFile, null, 2));
  if (project.stitchEditing) {
    const stitchEditsFile: ProjectStitchEditsFile = {
      schemaVersion: PROJECT_STITCH_EDITS_SCHEMA_VERSION,
      basePlan: project.stitchEditing.basePlan,
      editLayer: project.stitchEditing.editLayer,
    };
    files[PROJECT_ENTRY.stitchEdits] = strToU8(JSON.stringify(stitchEditsFile, null, 2));
  }
  if (project.aiWorkspace) {
    files[PROJECT_ENTRY.aiSessions] = strToU8(JSON.stringify(project.aiWorkspace, null, 2));
  }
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
  if (project.sewOuts?.length) {
    if (!project.sewOuts.every(validSewOut) || new Set(project.sewOuts.map(row => row.id)).size !== project.sewOuts.length) throw new Error('试绣记录不完整，无法保存。');
    files[PROJECT_ENTRY.sewOuts] = strToU8(JSON.stringify({ schemaVersion: 1, rows: project.sewOuts }));
  }
  for (const report of project.reports.slice(-20)) {
    files[`${PROJECT_ENTRY.reportsDir}${report.id}.json`] = strToU8(JSON.stringify(report, null, 2));
  }
  files[PROJECT_ENTRY.readme] = strToU8(
    [
      'DaDaStitch project package',
      `format=${PROJECT_FORMAT} schemaVersion=${PROJECT_SCHEMA_VERSION}`,
      `name=${project.manifest.name}`,
      `created=${project.manifest.createdAt}`,
      '',
      'This package stores editable design objects, embroidery parameters, the current stitch plan and generated stitches.',
      'Binary assets are stored once under assets/<id>.<ext>; design.json and history/versions.json only keep asset references.',
      'Imported machine files keep their untouched original bytes under assets/ and their parsed raw stitch stream in machines.json (schema v3).',
      'Raw machine stitches and converted editable objects are separate; a plan whose source is {kind:"machine-document"} uses the original parsed stitch stream directly without digitizing, and raw machine export copies the original bytes when the final stitch document is unedited. Conversion provenance and loss notes live on PathObject.machineConversion.',
      'Manual stitch edits are stored separately from the deterministic base plan: stitch-edits.json holds BaseStitchPlan + StitchEditLayer; stitches.json mirrors the resulting FinalStitchDocument.',
      'AI sessions/candidates are stored in ai-sessions.json; generated images/SVG live in assets/ and are referenced by asset id. API keys are never stored in project files.',
      'Operator sew-out measurements, if recorded, are stored in history/sew-outs.json separately from software checks.',
      'Stitches are in millimetres with a top-left origin and Y pointing down.',
      'Unknown future schema versions are refused instead of silently converted.',
      'v1/v2 projects are migrated without fabricating raw machine documents that the old package did not contain.',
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
  if (![1, 2, 3].includes(manifest.schemaVersion)) {
    throw new Error(`Project schemaVersion ${manifest.schemaVersion} has no registered migration path.`);
  }
  const sourceSchemaVersion = manifest.schemaVersion;
  if (sourceSchemaVersion === PROJECT_LEGACY_SCHEMA_VERSION) {
    warnings.push({
      code: 'legacy-schema-v1',
      message: 'Project was saved with schema v1; it can be edited and will be saved as v3 (legacy stitch plan requires re-digitizing before export). No raw machine data was fabricated.',
    });
  } else if (sourceSchemaVersion === 2) {
    warnings.push({
      code: 'legacy-schema-v2',
      message: 'Project was saved with schema v2; it can be edited and will be saved as v3. Legacy projects contain no raw machine documents or raw machine assets, and none were fabricated.',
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
  let { stitches, colorBlocks } = decodeStitchFile(stitchFile);

  // Recover binary payloads from assets/<id>.* when design.json only has refs (v2/v3).
  for (const asset of Object.values(design.assets)) {
    if (typeof asset.dataBase64 === 'string' && asset.dataBase64.length > 0) continue;
    const memberPrefix = `${PROJECT_ENTRY.assetsDir}${asset.id}.`;
    const member = files.find((path) => path.startsWith(memberPrefix));
    const data = member ? unzipped[member] : undefined;
    if (data) {
      asset.dataBase64 = bytesToBase64(data);
      if (sourceSchemaVersion === PROJECT_SCHEMA_VERSION) {
        // Expected v3 path: payload lives solely in the binary member.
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

  // v3: parsed raw machine documents live in machines.json. They are kept
  // separate from editable design objects and reference untouched assets.
  let machineDocuments: Record<string, ImportedMachineDocument> | undefined;
  const machineBytes = unzipped[PROJECT_ENTRY.machines];
  if (machineBytes) {
    let parsedMachines: Partial<ProjectMachineFile>;
    try {
      parsedMachines = JSON.parse(strFromU8(machineBytes)) as Partial<ProjectMachineFile>;
    } catch {
      throw new Error('Project machines.json is not valid JSON.');
    }
    if (!parsedMachines || typeof parsedMachines !== 'object' || !Array.isArray(parsedMachines.documents)) {
      throw new Error('Project machines.json is malformed: documents[] is missing.');
    }
    if (parsedMachines.schemaVersion !== PROJECT_MACHINE_FILE_SCHEMA_VERSION) {
      throw new Error(
        `Project machines.json schemaVersion ${String(parsedMachines.schemaVersion)} is unsupported by this app (${PROJECT_MACHINE_FILE_SCHEMA_VERSION}).`,
      );
    }
    machineDocuments = {};
    for (const rawDocument of parsedMachines.documents) {
      const document = rawDocument as ImportedMachineDocument;
      if (!document || typeof document !== 'object' || typeof document.id !== 'string' || document.id.length === 0) {
        throw new Error('Project machines.json contains a document without a valid id.');
      }
      if (document.schemaVersion !== MACHINE_DOCUMENT_SCHEMA_VERSION) {
        throw new Error(
          `Machine document ${document.id} schemaVersion ${String(document.schemaVersion)} is unsupported by this app (${MACHINE_DOCUMENT_SCHEMA_VERSION}).`,
        );
      }
      if (!isEmbroideryFileFormat(document.format)) {
        throw new Error(`Machine document ${document.id} has unsupported format: ${String(document.format)}.`);
      }
      if (!Array.isArray(document.stitches) || !Array.isArray(document.colorSegments) || !Array.isArray(document.palette)) {
        throw new Error(`Machine document ${document.id} is malformed: stitches/colorSegments/palette are missing.`);
      }
      if (typeof document.sourceAssetId !== 'string' || typeof document.sourceContentHash !== 'string') {
        throw new Error(`Machine document ${document.id} is malformed: source asset metadata is missing.`);
      }
      for (const stitch of document.stitches) {
        if (
          !stitch ||
          typeof stitch !== 'object' ||
          !Number.isFinite(stitch.x) ||
          !Number.isFinite(stitch.y) ||
          !MACHINE_STITCH_KINDS.has(stitch.kind)
        ) {
          throw new Error(`Machine document ${document.id} contains an invalid stitch record.`);
        }
      }
      let recoveredAsset = design.assets[document.sourceAssetId];
      if (!recoveredAsset) {
        const memberPrefix = `${PROJECT_ENTRY.assetsDir}${document.sourceAssetId}.`;
        const member = files.find((path) => path.startsWith(memberPrefix));
        const data = member ? unzipped[member] : undefined;
        if (data) {
          const dataBase64 = bytesToBase64(data);
          recoveredAsset = {
            id: document.sourceAssetId,
            kind: 'import-embroidery',
            mime: `application/vnd.aemb.embroidery.${document.format}`,
            dataBase64,
            widthPx: 0,
            heightPx: 0,
            contentHash: fnv1a64(dataBase64),
            fileName: document.sourceFileName,
            createdAt: document.importedAt,
            provenance: { format: document.format, machineDocumentId: document.id },
          };
          design.assets[document.sourceAssetId] = recoveredAsset;
          warnings.push({
            code: 'machine-asset-recovered',
            message: `Machine asset ${document.sourceAssetId} was recovered from package member ${member}.`,
          });
        } else {
          warnings.push({
            code: 'machine-asset-missing',
            message: `Machine document ${document.id} references missing raw asset ${document.sourceAssetId}.`,
          });
        }
      }
      if (recoveredAsset?.dataBase64 !== undefined) {
        const rawBytes = base64ToBytes(recoveredAsset.dataBase64);
        if (rawBytes.length !== document.sourceByteLength) {
          warnings.push({
            code: 'machine-asset-length-mismatch',
            message: `Machine asset ${document.sourceAssetId} length ${rawBytes.length} differs from recorded ${document.sourceByteLength}.`,
          });
        }
        if (fnv1a64(rawBytes) !== document.sourceContentHash) {
          warnings.push({
            code: 'machine-asset-hash-mismatch',
            message: `Machine asset ${document.sourceAssetId} content hash does not match machine document ${document.id}.`,
          });
        }
      }
      const expectedTotal = document.statistics?.totalStitches;
      if (typeof expectedTotal === 'number' && expectedTotal !== document.stitches.length) {
        warnings.push({
          code: 'machine-stitch-count-mismatch',
          message: `Machine document ${document.id} statistics.totalStitches=${expectedTotal} differs from parsed records ${document.stitches.length}.`,
        });
      }
      for (const segment of document.colorSegments) {
        if (
          !segment ||
          typeof segment !== 'object' ||
          !Number.isInteger(segment.startStitch) ||
          !Number.isInteger(segment.endStitch) ||
          segment.startStitch < 0 ||
          segment.endStitch < segment.startStitch ||
          segment.endStitch > document.stitches.length
        ) {
          throw new Error(`Machine document ${document.id} contains an invalid color segment range.`);
        }
      }
      machineDocuments[document.id] = document;
    }
  } else if (sourceSchemaVersion >= PROJECT_SCHEMA_VERSION) {
    warnings.push({
      code: 'missing-machines',
      message: 'Project has no machines.json; no imported machine documents were restored.',
    });
  }

  // Phase 2: stitch-edits.json stores the deterministic base plan and the
  // manual operation layer. The final document is replayed from them and is
  // authoritative for stitches/colorBlocks.
  let stitchEditing: StitchEditingState | undefined;
  const stitchEditsBytes = unzipped[PROJECT_ENTRY.stitchEdits];
  if (stitchEditsBytes) {
    let parsedEdits: Partial<ProjectStitchEditsFile>;
    try {
      parsedEdits = JSON.parse(strFromU8(stitchEditsBytes)) as Partial<ProjectStitchEditsFile>;
    } catch {
      throw new Error('Project stitch-edits.json is not valid JSON.');
    }
    if (parsedEdits.schemaVersion !== PROJECT_STITCH_EDITS_SCHEMA_VERSION) {
      throw new Error(
        `Project stitch-edits.json schemaVersion ${String(parsedEdits.schemaVersion)} is unsupported by this app (${PROJECT_STITCH_EDITS_SCHEMA_VERSION}).`,
      );
    }
    if (!parsedEdits.basePlan || !parsedEdits.editLayer) {
      throw new Error('Project stitch-edits.json is malformed: basePlan/editLayer are missing.');
    }
    const restored = restoreStitchEditingState({
      basePlan: parsedEdits.basePlan,
      editLayer: parsedEdits.editLayer,
    });
    if (!restored.ok) {
      throw new Error(`Project stitch-edits.json is invalid: ${restored.issues.map((item) => item.message).join('；')}`);
    }
    stitchEditing = restored.editing;
    const finalDocument = stitchEditing.finalDocument;
    const stitchMismatch =
      stitches.length !== finalDocument.stitches.length ||
      stitches.some((stitch, index) => {
        const finalStitch = finalDocument.stitches[index]!;
        return (
          stitch.x !== finalStitch.x ||
          stitch.y !== finalStitch.y ||
          stitch.kind !== finalStitch.kind ||
          (stitch.sourceObjectId ?? '') !== (finalStitch.sourceObjectId ?? '') ||
          (stitch.role ?? '') !== (finalStitch.role ?? '')
        );
      });
    if (stitchMismatch) {
      warnings.push({
        code: 'stitch-edits-override-stitches',
        message: 'stitches.json differs from the replayed FinalStitchDocument; stitch-edits.json is authoritative.',
      });
    }
    stitches = finalDocument.stitches;
    colorBlocks = finalDocument.colorBlocks;
  }

  // Phase 4: AI sessions/candidates live in ai-sessions.json. Running jobs from a
  // previous process are marked interrupted (never silently resumed).
  let aiWorkspace: AiWorkspaceState | undefined;
  const aiSessionsBytes = unzipped[PROJECT_ENTRY.aiSessions];
  if (aiSessionsBytes) {
    let parsedAi: unknown;
    try {
      parsedAi = JSON.parse(strFromU8(aiSessionsBytes));
    } catch {
      throw new Error('Project ai-sessions.json is not valid JSON.');
    }
    const aiSchemaVersion = (parsedAi as { schemaVersion?: unknown } | null)?.schemaVersion;
    if (!parsedAi || typeof parsedAi !== 'object' || (aiSchemaVersion !== 1 && aiSchemaVersion !== PROJECT_AI_SESSIONS_SCHEMA_VERSION)) {
      throw new Error(
        `Project ai-sessions.json schemaVersion ${String(aiSchemaVersion)} is unsupported by this app (1-${PROJECT_AI_SESSIONS_SCHEMA_VERSION}).`,
      );
    }
    const validated = validateAiWorkspaceState(parsedAi);
    if (!validated.ok) {
      throw new Error(`Project ai-sessions.json is invalid: ${validated.issues.map((item) => item.message).join('；')}`);
    }
    const interrupted = interruptPendingAiCandidates(validated.workspace);
    aiWorkspace = interrupted.workspace;
    if (interrupted.interruptedIds.length > 0) {
      warnings.push({
        code: 'ai-jobs-interrupted',
        message: `AI 任务在项目关闭/重载时被中断（${interrupted.interruptedIds.length} 个候选标记为 failed，可重试）。`,
      });
    }
  }

  const logBytes = unzipped[PROJECT_ENTRY.sewOuts];
  let sewOuts: SewOut[] | undefined;
  if (logBytes) {
    const log = JSON.parse(strFromU8(logBytes));
    if (log?.schemaVersion !== 1 || !Array.isArray(log.rows) || !log.rows.every(validSewOut) ||
        new Set(log.rows.map((row: SewOut) => row.id)).size !== log.rows.length) {
      throw new Error('试绣记录损坏或版本不受支持，请保留原文件并检查备份。');
    }
    sewOuts = log.rows;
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

  for (const doc of [design, ...(versions ?? []).map(version => version.design)]) {
    for (const object of doc.objects) {
      if (object?.type === 'path' && object.lettering !== undefined && !validLettering(object)) {
        delete object.lettering;
        if (doc === design) warnings.push({ code: 'bad-lettering', message: '绣字参数损坏，已保留对象轮廓。' });
      }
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
      ...(sewOuts ? { sewOuts } : {}),
      ...(versions && versions.length > 0 ? { versions } : {}),
      ...(machineDocuments ? { machineDocuments } : {}),
      ...(stitchEditing ? { stitchEditing } : {}),
      ...(aiWorkspace ? { aiWorkspace } : {}),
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
      machineDocumentCount: 0,
      machineAssetCount: 0,
      stitchEditCount: 0,
      aiSessionCount: 0,
      aiCandidateCount: 0,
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
    machineDocuments: {},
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
      machineDocumentCount: Object.keys(project.machineDocuments ?? {}).length,
      machineAssetCount: Object.values(project.design.assets).filter((asset) => asset.kind === 'import-embroidery').length,
      stitchEditCount: project.stitchEditing?.editLayer.operations.length ?? 0,
      aiSessionCount: project.aiWorkspace?.sessions.length ?? 0,
      aiCandidateCount: project.aiWorkspace?.candidates.length ?? 0,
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
