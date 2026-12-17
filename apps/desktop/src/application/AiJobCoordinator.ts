import {
  AiProviderError,
  newId,
  redactAiSecrets,
  type AiGenerationResult,
} from '@aemb/core';

export type AiJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export type AiJobError = {
  code: string;
  message: string;
  retryable: boolean;
};

export type AiJobSnapshot = {
  id: string;
  projectId: string;
  sessionId: string;
  candidateId: string;
  requestDigest: string;
  providerId: string;
  modelId: string;
  status: AiJobStatus;
  supportsCancellation: boolean;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  progress?: number;
  error?: AiJobError;
};

export type AiJobOutcome = {
  job: AiJobSnapshot;
  result?: AiGenerationResult;
  error?: AiJobError;
};

export type AiJobInput = {
  id?: string;
  projectId: string;
  sessionId: string;
  candidateId: string;
  requestDigest: string;
  providerId: string;
  modelId: string;
  supportsCancellation: boolean;
  timeoutMs?: number;
  run: (signal: AbortSignal, onProgress?: (value: number) => void) => Promise<AiGenerationResult>;
};

type InternalJob = AiJobSnapshot & {
  run: AiJobInput['run'];
  timeoutMs?: number;
  controller?: AbortController;
  resolve?: (outcome: AiJobOutcome) => void;
};

export type AiJobCoordinatorOptions = {
  concurrency?: number;
  timeoutMs?: number;
  now?: () => string;
  createId?: () => string;
};

/**
 * In-process AI job queue: bounded concurrency, timeout, cancellation, retry-safe
 * outcomes and project/candidate/request ownership metadata. It never applies
 * results to project state itself; callers must validate ownership before applying.
 */
export class AiJobCoordinator {
  private readonly concurrency: number;
  private readonly defaultTimeoutMs: number;
  private readonly now: () => string;
  private readonly createId: () => string;
  private readonly jobs = new Map<string, InternalJob>();
  private readonly queue: string[] = [];
  private readonly listeners = new Set<(jobs: AiJobSnapshot[]) => void>();
  private running = 0;

  constructor(options: AiJobCoordinatorOptions = {}) {
    this.concurrency = Math.max(1, Math.min(8, Math.round(options.concurrency ?? 2)));
    this.defaultTimeoutMs = Math.max(1000, options.timeoutMs ?? 120_000);
    this.now = options.now ?? (() => new Date().toISOString());
    this.createId = options.createId ?? (() => newId('aij'));
  }

  subscribe(listener: (jobs: AiJobSnapshot[]) => void): () => void {
    this.listeners.add(listener);
    listener(this.getJobs());
    return () => this.listeners.delete(listener);
  }

  getJobs(): AiJobSnapshot[] {
    return [...this.jobs.values()].map((job) => this.snapshot(job));
  }

  getJob(jobId: string): AiJobSnapshot | undefined {
    const job = this.jobs.get(jobId);
    return job ? this.snapshot(job) : undefined;
  }

  submit(input: AiJobInput): Promise<AiJobOutcome> {
    const id = input.id ?? this.createId();
    const job: InternalJob = {
      id,
      projectId: input.projectId,
      sessionId: input.sessionId,
      candidateId: input.candidateId,
      requestDigest: input.requestDigest,
      providerId: input.providerId,
      modelId: input.modelId,
      status: 'queued',
      supportsCancellation: input.supportsCancellation,
      createdAt: this.now(),
      run: input.run,
      timeoutMs: input.timeoutMs,
    };
    this.jobs.set(id, job);
    this.queue.push(id);
    this.emit();
    const promise = new Promise<AiJobOutcome>((resolve) => {
      job.resolve = resolve;
    });
    this.pump();
    return promise;
  }

  /**
   * Cancel a queued/running job. Providers that do not support cancellation are
   * left running (never falsely marked cancelled).
   */
  cancel(jobId: string): { cancelled: boolean; reason?: string } {
    const job = this.jobs.get(jobId);
    if (!job) return { cancelled: false, reason: '任务不存在。' };
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      return { cancelled: false, reason: '任务已经结束。' };
    }
    if (job.status === 'running' && !job.supportsCancellation) {
      return { cancelled: false, reason: '当前 Provider 不支持取消，远端任务可能继续执行。' };
    }
    if (job.status === 'queued') {
      const index = this.queue.indexOf(jobId);
      if (index >= 0) this.queue.splice(index, 1);
      this.markCancelled(job, { code: 'cancelled', message: '生成已取消。', retryable: true });
      this.finish(job);
      return { cancelled: true };
    }
    job.controller?.abort(new Error('AI generation cancelled'));
    this.markCancelled(job, { code: 'cancelled', message: '生成已取消。', retryable: true });
    this.emit();
    return { cancelled: true };
  }

  /** Abort every queued/running job (used on app shutdown/tests). */
  dispose(): void {
    for (const job of this.jobs.values()) {
      if (job.status === 'queued' || job.status === 'running') {
        if (job.status === 'running' && !job.supportsCancellation) continue;
        job.controller?.abort(new Error('AI coordinator disposed'));
        this.markCancelled(job, { code: 'cancelled', message: '生成已取消。', retryable: true });
        if (job.status === 'queued') this.finish(job);
      }
    }
    this.emit();
  }

  private pump(): void {
    while (this.running < this.concurrency && this.queue.length > 0) {
      const jobId = this.queue.shift()!;
      const job = this.jobs.get(jobId);
      if (!job || job.status !== 'queued') continue;
      this.running += 1;
      job.status = 'running';
      job.startedAt = this.now();
      job.progress = 0;
      job.controller = new AbortController();
      this.emit();
      void this.execute(job);
    }
  }

  private async execute(job: InternalJob): Promise<void> {
    const controller = job.controller!;
    let timedOut = false;
    const timeoutMs = job.timeoutMs ?? this.defaultTimeoutMs;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error('AI job timed out'));
    }, timeoutMs);
    try {
      const result = await job.run(controller.signal, (value) => {
        job.progress = Math.max(0, Math.min(1, value));
        this.emit();
      });
      clearTimeout(timer);
      if (job.status === 'cancelled') {
        this.finish(job);
        return;
      }
      if (timedOut) {
        this.markFailed(job, { code: 'timeout', message: `AI 任务超时（${timeoutMs} ms）。`, retryable: true });
      } else if (controller.signal.aborted) {
        this.markCancelled(job, { code: 'cancelled', message: '生成已取消。', retryable: true });
      } else {
        job.status = 'completed';
        job.progress = 1;
        job.completedAt = this.now();
        job.error = undefined;
        this.finish(job, { job: this.snapshot(job), result });
      }
    } catch (error) {
      clearTimeout(timer);
      if (job.status === 'cancelled') {
        this.finish(job);
      } else if (timedOut) {
        this.markFailed(job, { code: 'timeout', message: `AI 任务超时（${timeoutMs} ms）。`, retryable: true });
      } else if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        this.markCancelled(job, { code: 'cancelled', message: '生成已取消。', retryable: true });
      } else if (error instanceof AiProviderError) {
        this.markFailed(job, { code: error.code, message: redactAiSecrets(error.message), retryable: error.retryable });
      } else {
        this.markFailed(job, {
          code: 'provider-error',
          message: redactAiSecrets(error instanceof Error ? error.message : String(error)),
          retryable: true,
        });
      }
    } finally {
      clearTimeout(timer);
      job.controller = undefined;
      this.running = Math.max(0, this.running - 1);
      this.emit();
      this.pump();
    }
  }

  private markFailed(job: InternalJob, error: AiJobError): void {
    job.status = 'failed';
    job.error = error;
    job.completedAt = this.now();
    this.finish(job, { job: this.snapshot(job), error });
  }

  private markCancelled(job: InternalJob, error: AiJobError): void {
    job.status = 'cancelled';
    job.error = error;
    job.completedAt = this.now();
  }

  private finish(job: InternalJob, outcome?: AiJobOutcome): void {
    const resolve = job.resolve;
    job.resolve = undefined;
    if (resolve) resolve(outcome ?? { job: this.snapshot(job), ...(job.error ? { error: job.error } : {}) });
    this.emit();
  }

  private snapshot(job: InternalJob): AiJobSnapshot {
    return {
      id: job.id,
      projectId: job.projectId,
      sessionId: job.sessionId,
      candidateId: job.candidateId,
      requestDigest: job.requestDigest,
      providerId: job.providerId,
      modelId: job.modelId,
      status: job.status,
      supportsCancellation: job.supportsCancellation,
      createdAt: job.createdAt,
      ...(job.startedAt ? { startedAt: job.startedAt } : {}),
      ...(job.completedAt ? { completedAt: job.completedAt } : {}),
      ...(job.progress !== undefined ? { progress: job.progress } : {}),
      ...(job.error ? { error: job.error } : {}),
    };
  }

  private emit(): void {
    const snapshot = this.getJobs();
    for (const listener of this.listeners) listener(snapshot);
  }
}
