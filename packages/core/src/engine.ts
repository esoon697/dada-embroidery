import type { ColorBlock, Stitch, StitchStatistics } from './stitch.js';
import { computeStatistics } from './stitch.js';
import type { DigitizeRequest, DigitizeResult } from './digitize.js';
import { BUILTIN_ENGINE_ID, BUILTIN_ENGINE_VERSION, DigitizeObjectCache, digitize } from './digitize.js';
import type { EmbroideryDocument, StitchType } from './embroidery.js';
import { STITCH_TYPES, EMBROIDERY_SCHEMA_VERSION, validateParameterSupport } from './embroidery.js';
import { normalizeStitchInput } from './plan.js';
import type { DesignDocument } from './design.js';
import { DESIGN_SCHEMA_VERSION } from './design.js';
import { encodeDst } from './dst.js';

export type EngineStitchType = StitchType;

export type EngineFormat = 'dst' | 'pes' | 'svg' | 'png';

export type EngineCapabilities = {
  id: string;
  displayName: string;
  version: string;
  stitchTypes: EngineStitchType[];
  exportFormats: EngineFormat[];
  importFormats: EngineFormat[];
  supportsUnderlay: boolean;
  supportsPullCompensation: boolean;
  supportsAngle: boolean;
  /** Maximum design size this engine will accept, in millimetres. */
  maxDesignMm: { width: number; height: number };
  /** Smallest supported density in millimetres (0.1 means very dense). */
  minDensityMm: number;
  maxDensityMm: number;
  notes: string[];
};

export type ValidationIssue = {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  objectId?: string;
};

export type ValidationResult = {
  ok: boolean;
  issues: ValidationIssue[];
};

export type EngineRunMeta = {
  engineId: string;
  engineVersion: string;
  startedAt: string;
  durationMs: number;
  inputDigest: string;
  parameterSnapshot: unknown;
  warnings: string[];
  fingerprint: string;
  paramsHash: string;
};

export type EngineRunResult = {
  stitches: Stitch[];
  colorBlocks: ColorBlock[];
  stats: StitchStatistics;
  run: EngineRunMeta;
  isPartial: boolean;
};

export type InspectIssue = {
  code: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  stitchIndex?: number;
  objectId?: string;
};

export type InspectResult = {
  ok: boolean;
  issues: InspectIssue[];
  stats: StitchStatistics;
  colorBlocks: number;
  trims: number;
  jumps: number;
};

export type ExportResult = {
  format: EngineFormat;
  bytes: Uint8Array;
  mimeType: string;
  extension: string;
  stitchCount: number;
  warnings: string[];
};

export type EngineAdapter = {
  getCapabilities(): EngineCapabilities;
  validateInput(request: DigitizeRequest): ValidationResult;
  generate(request: DigitizeRequest, options?: { signal?: AbortSignal; onProgress?: (value: number) => void }): Promise<EngineRunResult>;
  inspect(stitches: readonly Stitch[]): InspectResult;
  cancel(): void;
  export(stitches: readonly Stitch[], format: EngineFormat): ExportResult;
};

export type EngineRunRecord = {
  id: string;
  engineId: string;
  engineVersion: string;
  startedAt: string;
  durationMs: number;
  stitchCount: number;
  warnings: number;
  fingerprint: string;
};

const DST_MIME = 'application/octet-stream';

function abortError(): Error {
  const error = new Error('Digitizing cancelled');
  error.name = 'AbortError';
  return error;
}

export class BuiltinDigitizerAdapter implements EngineAdapter {
  private readonly objectCache = new DigitizeObjectCache();
  private cancelled = false;

  getCapabilities(): EngineCapabilities {
    return {
      id: BUILTIN_ENGINE_ID,
      displayName: 'Built-in deterministic digitizer',
      version: BUILTIN_ENGINE_VERSION,
      stitchTypes: [...STITCH_TYPES],
      exportFormats: ['dst'],
      importFormats: ['svg', 'png'],
      supportsUnderlay: true,
      supportsPullCompensation: true,
      supportsAngle: true,
      maxDesignMm: { width: 600, height: 600 },
      minDensityMm: 0.15,
      maxDensityMm: 2,
      notes: [
        'Deterministic geometry-only engine; no AI in the stitch path.',
        'Satin is limited to shapes whose principal width is at most 12 mm.',
        'DST export uses Tajima 0.1 mm units and no extended header.',
      ],
    };
  }

  validateInput(request: DigitizeRequest): ValidationResult {
    const issues: ValidationIssue[] = [];
    const capabilities = this.getCapabilities();
    const { design, embroidery } = request;
    if (!design || design.schemaVersion !== DESIGN_SCHEMA_VERSION) {
      issues.push({ code: 'design-schema', severity: 'error', message: 'Design document schema is missing or unsupported.' });
    }
    if (!embroidery || embroidery.schemaVersion !== EMBROIDERY_SCHEMA_VERSION) {
      issues.push({
        code: 'embroidery-schema',
        severity: 'error',
        message: 'Embroidery document schema is missing or unsupported.',
      });
    }
    if (design && (design.canvas.widthMm > capabilities.maxDesignMm.width || design.canvas.heightMm > capabilities.maxDesignMm.height)) {
      issues.push({
        code: 'canvas-too-large',
        severity: 'error',
        message: `Canvas ${design.canvas.widthMm}×${design.canvas.heightMm} mm exceeds engine limit ${capabilities.maxDesignMm.width}×${capabilities.maxDesignMm.height} mm.`,
      });
    }
    if (embroidery?.objects.length === 0) {
      issues.push({ code: 'no-objects', severity: 'warning', message: 'No embroidery objects to digitize.' });
    }
    if (design && embroidery) {
      const designIds = new Set(design.objects.map((object) => object.id));
      for (const object of embroidery.objects) {
        if (!designIds.has(object.designObjectId)) {
          issues.push({
            code: 'orphan-object',
            severity: 'warning',
            message: `Embroidery object references missing design object ${object.designObjectId}.`,
            objectId: object.id,
          });
        }
        const { parameters } = object;
        if (parameters.continuousFill || parameters.flowBendDeg) {
          issues.push({
            code: 'unsupported-parameter',
            severity: 'error',
            message: 'Continuous fill requires the Rust engine (native or WebAssembly).',
            objectId: object.id,
          });
        }
        if (parameters.densityMm < capabilities.minDensityMm || parameters.densityMm > capabilities.maxDensityMm) {
          issues.push({
            code: 'unsupported-density',
            severity: 'error',
            message: `Density ${parameters.densityMm} mm is outside ${capabilities.minDensityMm}–${capabilities.maxDensityMm} mm.`,
            objectId: object.id,
          });
        }
        if (!capabilities.stitchTypes.includes(object.stitchType)) {
          issues.push({
            code: 'unsupported-stitch-type',
            severity: 'error',
            message: `Stitch type ${object.stitchType} is not supported by this engine.`,
            objectId: object.id,
          });
        }
        for (const issue of validateParameterSupport(parameters)) {
          const invalid = ['minStitchLengthMm', 'maxStitchLengthMm', 'outlineWidthMm'].includes(issue.field);
          issues.push({
            code: invalid ? 'invalid-parameter' : 'unsupported-parameter',
            severity: invalid ? 'error' : 'warning',
            message: issue.message,
            objectId: object.id,
          });
        }
        if (parameters.maxStitchLengthMm > embroidery.fabric.maxStitchLengthMm + 1e-9) {
          issues.push({
            code: 'fabric-stitch-length',
            severity: 'warning',
            message: `Object max stitch length ${parameters.maxStitchLengthMm} mm exceeds fabric recommendation ${embroidery.fabric.maxStitchLengthMm} mm; apply fabric suggestion or reduce it.`,
            objectId: object.id,
          });
        }
      }
    }
    return { ok: !issues.some((issue) => issue.severity === 'error'), issues };
  }

  cancel(): void {
    this.cancelled = true;
  }

  async generate(
    request: DigitizeRequest,
    options: { signal?: AbortSignal; onProgress?: (value: number) => void } = {},
  ): Promise<EngineRunResult> {
    this.cancelled = false;
    const startedAt = new Date().toISOString();
    const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const validation = this.validateInput(request);
    const errors = validation.issues.filter((issue) => issue.severity === 'error');
    if (errors.length > 0) {
      throw new Error(`Engine input rejected: ${errors.map((issue) => issue.message).join(' ')}`);
    }
    options.onProgress?.(0.05);
    if (options.signal?.aborted || this.cancelled) throw abortError();
    // Yield once so the UI can paint a progress state before the synchronous pass.
    await Promise.resolve();
    const result: DigitizeResult = digitize(request, {
      objectCache: this.objectCache,
      signal: options.signal,
      onProgress: (value) => options.onProgress?.(Math.min(0.95, value)),
    });
    if (options.signal?.aborted || this.cancelled) throw abortError();
    const generatedIds = request.objectIds && request.objectIds.length > 0 ? new Set(request.objectIds) : null;
    for (const object of request.embroidery.objects) {
      if (generatedIds && !generatedIds.has(object.id)) continue;
      object.status = 'ready';
      object.provenance = {
        engineId: BUILTIN_ENGINE_ID,
        engineVersion: this.getCapabilities().version,
        generatedAt: new Date().toISOString(),
        parameterSnapshot: { ...object.parameters },
        warnings: [],
      };
    }
    options.onProgress?.(0.98);
    const duration = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - start;
    const engine = { id: BUILTIN_ENGINE_ID, version: this.getCapabilities().version };
    const meta: EngineRunMeta = {
      engineId: engine.id,
      engineVersion: engine.version,
      startedAt,
      durationMs: Math.round(duration * 10) / 10,
      inputDigest: result.meta.inputDigest,
      // Full normalized input snapshot so the digest can always be recomputed.
      parameterSnapshot: normalizeStitchInput(
        { design: request.design, embroidery: request.embroidery, engine },
      ),
      warnings: [...result.warnings],
      fingerprint: result.meta.fingerprint,
      paramsHash: result.meta.paramsHash,
    };
    options.onProgress?.(1);
    return {
      stitches: result.stitches,
      colorBlocks: result.colorBlocks,
      stats: result.stats,
      run: meta,
      isPartial: Boolean(request.objectIds && request.objectIds.length > 0),
    };
  }

  inspect(stitches: readonly Stitch[]): InspectResult {
    const stats = computeStatistics(stitches, []);
    const issues: InspectIssue[] = [];
    if (stats.total === 0) {
      issues.push({ code: 'empty', severity: 'warning', message: 'No stitches were generated.' });
    }
    if (stats.normal === 0) {
      issues.push({ code: 'no-stitches', severity: 'error', message: 'No sewing stitches (only jumps/commands).' });
    }
    if (stats.trim === 0 && stats.colorChanges === 0 && stats.total > 0) {
      issues.push({ code: 'no-trims', severity: 'info', message: 'No trims or color changes in the stitch list.' });
    }
    return {
      ok: !issues.some((issue) => issue.severity === 'error'),
      issues,
      stats,
      colorBlocks: stats.colorBlocks,
      trims: stats.trim,
      jumps: stats.jump,
    };
  }

  export(stitches: readonly Stitch[], format: EngineFormat): ExportResult {
    if (format !== 'dst') {
      throw new Error(`Engine ${BUILTIN_ENGINE_ID} cannot export ${format}; supported: dst.`);
    }
    const bytes = encodeDst(stitches);
    const warnings: string[] = [];
    const stats = computeStatistics(stitches, []);
    if (stats.total === 0) warnings.push('Exporting an empty stitch list.');
    return {
      format,
      bytes,
      mimeType: DST_MIME,
      extension: 'dst',
      stitchCount: stats.normal,
      warnings,
    };
  }
}

export class EngineRegistry {
  private readonly adapters = new Map<string, EngineAdapter>();
  private readonly runs: EngineRunRecord[] = [];

  constructor(adapters: EngineAdapter[] = [new BuiltinDigitizerAdapter()]) {
    for (const adapter of adapters) {
      this.adapters.set(adapter.getCapabilities().id, adapter);
    }
  }

  list(): EngineCapabilities[] {
    return [...this.adapters.values()].map((adapter) => adapter.getCapabilities());
  }

  get(id: string): EngineAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter) throw new Error(`Unknown engine: ${id}. Available: ${[...this.adapters.keys()].join(', ')}`);
    return adapter;
  }

  recordRun(record: EngineRunRecord): void {
    this.runs.push(record);
    if (this.runs.length > 50) this.runs.shift();
  }

  recentRuns(): EngineRunRecord[] {
    return [...this.runs];
  }
}

export function engineCatalogueText(registry: EngineRegistry): string {
  return registry
    .list()
    .map(
      (capability) =>
        `${capability.displayName} ${capability.version} — stitch: ${capability.stitchTypes.join('/')}; export: ${capability.exportFormats.join('/')}`,
    )
    .join('\n');
}

export function describeEmbroideryDocument(document: EmbroideryDocument): string {
  return document.objects.map((object) => `${object.id}:${object.stitchType}`).join(',');
}
