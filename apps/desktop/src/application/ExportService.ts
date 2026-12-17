import {
  encodeDst,
  formatDstVerificationLines,
  newId,
  verifyDstRoundTrip,
  type ExportReadiness,
  type ExportRecord,
  type ProjectSnapshot,
  type QualityReport,
  type Stitch,
  type StitchPlanMeta,
} from '@aemb/core';
import { assertExportReady, evaluateExportReadiness } from './ExportPolicy';
import { StitchPlanService } from './StitchPlanService';
import type { DownloadPort, ExportFilePort } from './ports';

export type ExportOutcome = {
  saved: boolean;
  filePath: string | null;
  bytes: number;
  stitchCount: number;
  verified: boolean;
  verification: string[];
  warnings: string[];
  record: ExportRecord | null;
  readiness: ExportReadiness;
};

export type ExportRequest = {
  project: ProjectSnapshot;
  plan?: StitchPlanMeta | null;
  quality?: QualityReport | null;
  exports?: ExportRecord[] | null;
  suggestedName?: string;
  /** Renderer/host may pre-select a path; otherwise the port opens its save dialog. */
  savePath?: string | null;
};

export type ExportServiceOptions = {
  files?: ExportFilePort;
  download?: DownloadPort;
  now?: () => string;
  createId?: () => string;
  /** Test seams for verification failure injection. */
  verify?: typeof verifyDstRoundTrip;
  encode?: typeof encodeDst;
};

function sanitizeName(value: string | undefined, fallback: string): string {
  const text = (value ?? '').trim() || fallback;
  return text.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120);
}

function ensureDstExtension(path: string): string {
  return path.toLowerCase().endsWith('.dst') ? path : `${path}.dst`;
}

function safeVerificationLines(
  report: ReturnType<typeof verifyDstRoundTrip> | undefined,
  bytes: number,
  stitches: readonly Stitch[],
): string[] {
  if (
    report &&
    typeof report === 'object' &&
    report.source &&
    report.decoded &&
    'header' in report
  ) {
    try {
      return formatDstVerificationLines(report);
    } catch {
      // Fall through to minimal lines for custom/injected verifiers.
    }
  }
  const normal = stitches.filter((stitch) => stitch.kind === 'normal').length;
  return [
    `回读校验：${report?.ok ? '通过' : '失败'}`,
    `文件字节：${bytes}；源普通针：${normal}`,
    ...(report?.problems ?? []).map((problem) => `校验差异：${problem}`),
  ];
}

/**
 * Shared export chain: policy → encode → staging temp file → full read-back →
 * verifyDstRoundTrip → backup + atomic replace. A failed verification removes
 * the temp file and leaves any existing target untouched.
 */
export class ExportService {
  private sequence = 0;

  constructor(private readonly options: ExportServiceOptions = {}) {}

  private now(): string {
    return this.options.now?.() ?? new Date().toISOString();
  }

  private nextId(): string {
    return this.options.createId?.() ?? newId('exp');
  }

  private encodeDstBytes(stitches: readonly Stitch[], name: string): { bytes: Uint8Array; stitchCount: number } {
    const encoded = (this.options.encode ?? encodeDst)(stitches, { name });
    const bytes = encoded instanceof Uint8Array ? encoded : new Uint8Array(encoded as Uint8Array);
    return {
      bytes,
      stitchCount: stitches.filter((stitch) => stitch.kind === 'normal').length,
    };
  }

  /** Browser/in-memory path: encode then verify fully before any download is triggered. */
  prepareDst(stitches: readonly Stitch[], name: string): {
    bytes: Uint8Array;
    stitchCount: number;
    verified: boolean;
    verification: string[];
    warnings: string[];
    problems: string[];
  } {
    const { bytes, stitchCount } = this.encodeDstBytes(stitches, name);
    const report = (this.options.verify ?? verifyDstRoundTrip)(bytes, stitches);
    return {
      bytes,
      stitchCount,
      verified: Boolean(report?.ok),
      verification: safeVerificationLines(report, bytes.length, stitches),
      warnings: [...(report?.warnings ?? []), ...(report?.problems ?? [])],
      problems: [...(report?.problems ?? [])],
    };
  }

  /** Browser host: verify fully in memory before triggering a download. */
  async exportDstInMemory(request: ExportRequest): Promise<ExportOutcome> {
    const readiness = evaluateExportReadiness(request);
    assertExportReady(readiness);
    const plan = readiness.currentPlan!;
    const stitches = StitchPlanService.effectiveStitches(request.project);
    const prepared = this.prepareDst(stitches, request.project.manifest.name || 'embroidery');
    if (!prepared.verified) {
      const error = new Error(`DST 回读校验失败：${prepared.problems.join('；') || '未知差异'}`);
      error.name = 'ExportVerificationError';
      throw error;
    }
    if (!this.options.download) throw new Error('未提供下载端口，无法在内存中完成浏览器导出。');
    const fileName = `${sanitizeName(request.suggestedName ?? request.project.manifest.name, 'embroidery')}.dst`;
    const filePath = await this.options.download.download(fileName, 'application/octet-stream', prepared.bytes);
    const record = StitchPlanService.createExportRecord({
      id: this.nextId(),
      plan,
      filePath,
      bytes: prepared.bytes.length,
      stitchCount: prepared.stitchCount,
      verified: true,
      verification: prepared.verification,
      exportedAt: this.now(),
    });
    return {
      saved: true,
      filePath,
      bytes: prepared.bytes.length,
      stitchCount: prepared.stitchCount,
      verified: true,
      verification: prepared.verification,
      warnings: prepared.warnings,
      record,
      readiness,
    };
  }

  /**
   * File host (Electron): choose target → write temp in target directory →
   * read full temp → verify → keep .bak and rename over target. Verification
   * failure never creates/replaces the final .dst.
   */
  async exportDstFile(request: ExportRequest): Promise<ExportOutcome> {
    const readiness = evaluateExportReadiness(request);
    assertExportReady(readiness);
    const files = this.options.files;
    if (!files) throw new Error('未提供文件端口，无法写入 DST 文件。');
    const plan = readiness.currentPlan!;
    const stitches = StitchPlanService.effectiveStitches(request.project);
    // 1) encode before touching the target directory
    const encoded = this.encodeDstBytes(stitches, request.project.manifest.name || 'embroidery');
    let target = request.savePath ?? null;
    if (!target) {
      target = await files.chooseSavePath(`${sanitizeName(request.suggestedName ?? request.project.manifest.name, 'embroidery')}.dst`);
    }
    if (!target) {
      return {
        saved: false,
        filePath: null,
        bytes: encoded.bytes.length,
        stitchCount: encoded.stitchCount,
        verified: false,
        verification: [],
        warnings: [],
        record: null,
        readiness,
      };
    }
    target = ensureDstExtension(target);
    this.sequence += 1;
    const tempPath = `${target}.${Date.now()}.${this.sequence}.tmp`;
    try {
      // 2) stage in the target directory, 3) read the full staged file back, 4) verify
      await files.writeFile(tempPath, encoded.bytes);
      const readBack = await files.readBytes(tempPath);
      const report = (this.options.verify ?? verifyDstRoundTrip)(readBack, stitches);
      const verification = safeVerificationLines(report, encoded.bytes.length, stitches);
      const warnings = [...(report?.warnings ?? []), ...(report?.problems ?? [])];
      if (!report?.ok) {
        await files.remove(tempPath).catch(() => undefined);
        const error = new Error(`DST 回读校验失败：${(report?.problems ?? []).join('；') || '未知差异'}`);
        error.name = 'ExportVerificationError';
        (error as Error & { verification?: string[] }).verification = verification;
        throw error;
      }
      if (await files.exists(target)) {
        await files.copyFile(target, `${target}.bak`);
      }
      try {
        await files.rename(tempPath, target);
      } catch (error) {
        await files.remove(tempPath).catch(() => undefined);
        throw error;
      }
      const record = StitchPlanService.createExportRecord({
        id: this.nextId(),
        plan,
        filePath: target,
        bytes: encoded.bytes.length,
        stitchCount: encoded.stitchCount,
        verified: true,
        verification,
        exportedAt: this.now(),
      });
      return {
        saved: true,
        filePath: target,
        bytes: encoded.bytes.length,
        stitchCount: encoded.stitchCount,
        verified: true,
        verification,
        warnings,
        record,
        readiness,
      };
    } catch (error) {
      await files.remove(tempPath).catch(() => undefined);
      throw error;
    }
  }
}

export const exportService = new ExportService();
