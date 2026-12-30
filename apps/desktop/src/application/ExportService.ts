import {
  base64ToBytes,
  encodeDst,
  fnv1a64,
  formatDstVerificationLines,
  newId,
  verifyDstPath,
  verifyDstRoundTrip,
  type ExportReadiness,
  type ExportRecord,
  type FinalStitchDocument,
  type ImportedMachineDocument,
  type ProjectSnapshot,
  type QualityReport,
  type Stitch,
  type StitchPlanMeta,
} from '@aemb/core';
import { assertExportReady, evaluateExportReadiness } from './ExportPolicy';
import { StitchPlanService } from './StitchPlanService';
import { trialEngine } from './TrialService';
import { verifyTrialPath } from './TrialVerification';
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
  /** Authoritative final stitches (base plan + manual edit layer replay). */
  finalDocument: FinalStitchDocument;
  suggestedName?: string;
  /** Renderer/host may pre-select a path; otherwise the port opens its save dialog. */
  savePath?: string | null;
};

export type RawMachineExportRequest = {
  project: ProjectSnapshot;
  plan?: StitchPlanMeta | null;
  /** Required for safety checks: raw direct export is only valid for the unedited raw base plan. */
  finalDocument: FinalStitchDocument;
  suggestedName?: string;
  savePath?: string | null;
};

export type RawMachineExportSource = {
  plan: StitchPlanMeta;
  document: ImportedMachineDocument;
  bytes: Uint8Array;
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

function checkExportPath(plan: StitchPlanMeta, bytes: Uint8Array, stitches: readonly Stitch[], verification: string[]) {
  const trial = plan.engine.id === trialEngine.id;
  const problems = trial ? verifyTrialPath(bytes, stitches) : verifyDstPath(bytes, stitches);
  const scope = trial ? '样片' : '整版';
  if (problems.length) {
    const error = new Error(scope + ' DST 路径回读失败：' + problems.join('；'));
    error.name = 'ExportVerificationError';
    throw error;
  }
  verification.push(scope + '逐针位置和指令顺序回读通过');
}

function sanitizeName(value: string | undefined, fallback: string): string {
  const text = (value ?? '').trim() || fallback;
  return text.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120);
}

function ensureDstExtension(path: string): string {
  return path.toLowerCase().endsWith('.dst') ? path : `${path}.dst`;
}

// Each IPC call gets a new ExportService. Serialize commits sharing a destination
// so that the backup always contains the immediately preceding successful save.
const pendingExports = new WeakMap<ExportFilePort, Map<string, Promise<void>>>();

/** Stage next to the destination and retain a private reference for comparison.
 * The port may retain or mutate its input, including a Node Buffer view. */
export async function writeVerifiedExport(
  files: ExportFilePort, target: string, bytes: Uint8Array, label: string,
  inspect?: (readBack: Uint8Array) => void,
): Promise<void> {
  const pending = pendingExports.get(files) ?? new Map<string, Promise<void>>();
  pendingExports.set(files, pending);
  const previous = pending.get(target);
  let release!: () => void;
  const done = new Promise<void>(resolve => { release = resolve; });
  pending.set(target, done);
  const temp = target + '.' + newId('exp') + '.tmp';
  const backup = target + '.bak';
  const stagedBackup = temp + '.bak.tmp';
  const priorBackup = temp + '.prior.tmp';
  try {
    if (previous) await previous;
    await files.writeFile(temp, new Uint8Array(bytes));
    const staged = await files.readBytes(temp);
    inspect?.(staged);
    if (bytes.length !== staged.length || bytes.some((byte, i) => byte !== staged[i])) {
      const error = new Error(label + ' 回读校验失败，暂存内容与原数据不一致，未替换原文件。');
      error.name = 'ExportVerificationError';
      throw error;
    }
    if (!await files.exists(target)) {
      await files.rename(temp, target);
      return;
    }
    // Never copy directly over a good backup. A failed copy can truncate it.
    const hadBackup = await files.exists(backup);
    try {
      await files.copyFile(target, stagedBackup);
      if (hadBackup) await files.copyFile(backup, priorBackup);
      await files.rename(stagedBackup, backup);
    } catch (error) {
      await files.remove(stagedBackup).catch(() => undefined);
      if (hadBackup) await files.remove(priorBackup).catch(() => undefined);
      throw error;
    }
    try {
      await files.rename(temp, target);
    } catch (error) {
      if (hadBackup) {
        // Keep the recovery copy if a second filesystem error prevents rollback.
        try { await files.rename(priorBackup, backup); }
        catch { throw new Error('导出失败，原文件未替换。旧备份保留在 ' + priorBackup); }
      } else {
        await files.remove(backup).catch(() => undefined);
      }
      throw error;
    }
    if (hadBackup) await files.remove(priorBackup).catch(() => undefined);
  } catch (error) {
    await files.remove(temp).catch(() => undefined);
    throw error;
  } finally {
    release();
    if (pending.get(target) === done) pending.delete(target);
  }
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

  private finalStitches(request: ExportRequest): readonly Stitch[] {
    if (!request.finalDocument || !Array.isArray(request.finalDocument.stitches)) {
      throw new Error('导出需要 FinalStitchDocument（基础计划 + 针迹编辑层重放结果）。');
    }
    return request.finalDocument.stitches;
  }

  private rawMachineSource(request: RawMachineExportRequest): RawMachineExportSource {
    const plan = request.plan ?? request.project.runtime?.plan ?? null;
    if (!plan || plan.source?.kind !== 'machine-document') {
      throw new Error('当前计划不是原始机器针迹计划，无法执行原始文件直出。');
    }
    if (!request.finalDocument || request.finalDocument.basePlanId !== plan.id) {
      throw new Error('FinalStitchDocument 与当前原始机器针迹计划不匹配。');
    }
    if (request.finalDocument.edited || request.finalDocument.operationCount > 0) {
      throw new Error('当前针迹存在手工编辑；原始文件直出会丢失编辑，请使用重新编码导出。');
    }
    const document = request.project.machineDocuments?.[plan.source.documentId];
    if (!document) throw new Error('找不到原始机器文档，无法执行原始文件直出。');
    if (
      document.sourceContentHash !== plan.source.sourceContentHash ||
      document.format !== plan.source.format ||
      document.sourceAssetId !== plan.source.sourceAssetId
    ) {
      throw new Error('原始机器文档内容已变化，当前计划已过期；请重新导入或更新计划。');
    }
    const asset = request.project.design.assets[document.sourceAssetId];
    if (!asset?.dataBase64) throw new Error('项目缺少原始机器文件数据，无法执行原始文件直出。');
    const bytes = base64ToBytes(asset.dataBase64);
    if (bytes.length !== document.sourceByteLength || fnv1a64(bytes) !== document.sourceContentHash) {
      throw new Error('原始机器文件内容与其导入记录不一致，已阻止原始文件直出。');
    }
    return { plan, document, bytes };
  }

  private rawMachineVerification(document: ImportedMachineDocument, bytes: Uint8Array): string[] {
    return [
      `原始文件直出：${bytes.length} 字节；内容哈希 ${document.sourceContentHash} 与导入原件一致`,
      `格式 ${document.format.toUpperCase()}；针迹记录 ${document.statistics.totalStitches} 条 / 普通针 ${document.statistics.normalStitches} 针；未重新编码、未经过制版引擎`,
    ];
  }

  private rawMachineOutcome(input: {
    source: RawMachineExportSource;
    saved: boolean;
    filePath: string | null;
    record: ExportRecord | null;
  }): ExportOutcome {
    const { source, saved, filePath, record } = input;
    return {
      saved,
      filePath,
      bytes: source.bytes.length,
      stitchCount: source.document.statistics.normalStitches,
      verified: saved,
      verification: saved ? this.rawMachineVerification(source.document, source.bytes) : [],
      warnings: [],
      record,
      readiness: {
        ready: true,
        reason: 'ready',
        blockers: [],
        warnings: [],
        currentPlan: source.plan,
        currentExport: record,
      },
    };
  }

  /** Raw machine file, browser/in-memory path: byte-identical copy, no re-encode. */
  async exportRawMachineInMemory(request: RawMachineExportRequest): Promise<ExportOutcome> {
    const source = this.rawMachineSource(request);
    if (!this.options.download) throw new Error('未提供下载端口，无法导出原始机器文件。');
    const baseName = sanitizeName(
      request.suggestedName ?? source.document.sourceFileName ?? request.project.manifest.name,
      'embroidery',
    );
    const fileName = baseName.toLowerCase().endsWith(`.${source.document.format}`)
      ? baseName
      : `${baseName}.${source.document.format}`;
    const filePath = await this.options.download.download(fileName, 'application/octet-stream', source.bytes);
    const record = StitchPlanService.createExportRecord({
      id: this.nextId(),
      plan: source.plan,
      filePath,
      bytes: source.bytes.length,
      stitchCount: source.document.statistics.normalStitches,
      verified: true,
      verification: this.rawMachineVerification(source.document, source.bytes),
      exportedAt: this.now(),
      format: source.document.format,
      rawMachine: true,
    });
    return this.rawMachineOutcome({ source, saved: true, filePath, record });
  }

  /** Raw machine file, Electron/file host: byte-identical copy with temp/read-back/hash verify/atomic replace. */
  async exportRawMachineFile(request: RawMachineExportRequest): Promise<ExportOutcome> {
    const source = this.rawMachineSource(request);
    const files = this.options.files;
    if (!files) throw new Error('未提供文件端口，无法写入原始机器文件。');
    let target = request.savePath ?? null;
    if (!target) {
      const suggested = sanitizeName(
        request.suggestedName ?? source.document.sourceFileName ?? request.project.manifest.name,
        'embroidery',
      );
      target = await files.chooseSavePath(
        suggested.toLowerCase().endsWith(`.${source.document.format}`)
          ? suggested
          : `${suggested}.${source.document.format}`,
      );
    }
    if (!target) return this.rawMachineOutcome({ source, saved: false, filePath: null, record: null });
    const suffix = `.${source.document.format}`;
    target = target.toLowerCase().endsWith(suffix) ? target : `${target}${suffix}`;
    await writeVerifiedExport(files, target, source.bytes, '原始机器文件', readBack => {
      const verified = readBack.length === source.bytes.length && fnv1a64(readBack) === source.document.sourceContentHash;
      if (!verified) {
        const error = new Error('原始机器文件回读校验失败：字节或内容哈希与导入原件不一致。');
        error.name = 'ExportVerificationError';
        throw error;
      }
    });
    const record = StitchPlanService.createExportRecord({
      id: this.nextId(),
      plan: source.plan,
      filePath: target,
      bytes: source.bytes.length,
      stitchCount: source.document.statistics.normalStitches,
      verified: true,
      verification: this.rawMachineVerification(source.document, source.bytes),
      exportedAt: this.now(),
      format: source.document.format,
      rawMachine: true,
    });
    return this.rawMachineOutcome({ source, saved: true, filePath: target, record });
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
    const stitches = this.finalStitches(request);
    const prepared = this.prepareDst(stitches, request.project.manifest.name || 'embroidery');
    if (!prepared.verified) {
      const error = new Error(`DST 回读校验失败：${prepared.problems.join('；') || '未知差异'}`);
      error.name = 'ExportVerificationError';
      throw error;
    }
    checkExportPath(plan, prepared.bytes, stitches, prepared.verification);
    if (!this.options.download) throw new Error('未提供下载端口，无法在内存中完成浏览器导出。');
    const fileName = `${sanitizeName(request.suggestedName ?? request.project.manifest.name, 'embroidery')}.dst`;
    const filePath = await this.options.download.download(fileName, 'application/octet-stream', prepared.bytes);
    const record = StitchPlanService.createExportRecord({
      id: this.nextId(),
      plan,
      reportId: (request.quality ?? request.project.runtime?.quality)?.id,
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
    const stitches = this.finalStitches(request);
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
    let verification: string[] = [];
    let warnings: string[] = [];
    await writeVerifiedExport(files, target, encoded.bytes, 'DST', readBack => {
      const report = (this.options.verify ?? verifyDstRoundTrip)(readBack, stitches);
      verification = safeVerificationLines(report, encoded.bytes.length, stitches);
      warnings = [...(report?.warnings ?? []), ...(report?.problems ?? [])];
      if (!report?.ok) {
        const error = new Error(`DST 回读校验失败：${(report?.problems ?? []).join('；') || '未知差异'}`);
        error.name = 'ExportVerificationError';
        (error as Error & { verification?: string[] }).verification = verification;
        throw error;
      }
      checkExportPath(plan, readBack, stitches, verification);
    });
    const record = StitchPlanService.createExportRecord({
      id: this.nextId(),
      plan,
      reportId: (request.quality ?? request.project.runtime?.quality)?.id,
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
  }
}

export const exportService = new ExportService();
