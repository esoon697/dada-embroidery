import { newId, type EngineJobContext, type EngineJobKind } from '@aemb/core';

export type JobStaleReason = 'cancelled' | 'superseded' | 'stale-input' | 'project-mismatch' | 'lifecycle';

export type JobRunResult<T> =
  | { status: 'completed'; context: EngineJobContext; value: T }
  | { status: 'failed'; context: EngineJobContext; error: Error }
  | { status: 'cancelled' | 'stale'; context: EngineJobContext; reason: JobStaleReason };

export type JobValidation = {
  projectId?: string;
  inputDigest?: string;
};

type ActiveJob = {
  context: EngineJobContext;
  controller: AbortController;
  startedAtMs: number;
  settled: boolean;
  done: Promise<void>;
  resolveDone: () => void;
};

export type CoordinatorOptions = {
  now?: () => number;
  createJobId?: () => string;
  /** Called when an in-flight job is cancelled/superseded (e.g. engine.cancel()). */
  onCancel?: (context: EngineJobContext, reason: JobStaleReason) => void | Promise<void>;
};

function abortError(message = 'Digitizing cancelled'): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/**
 * Coordinates every engine job (digitize / quality / simplify):
 * - only one active job slot; a new job cancels the previous one;
 * - every result carries jobId + projectId + inputDigest;
 * - late/out-of-order results whose token or digest no longer matches are
 *   discarded and never written to the store;
 * - lifecycle operations can cancel and await settlement before switching projects.
 */
export class DigitizeJobCoordinator {
  private active: ActiveJob | null = null;
  private readonly pendingTasks = new Set<Promise<unknown>>();
  private readonly now: () => number;
  private readonly createJobId: () => string;
  private readonly onCancel?: CoordinatorOptions['onCancel'];

  constructor(options: CoordinatorOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.createJobId = options.createJobId ?? (() => newId('job'));
    this.onCancel = options.onCancel;
  }

  get activeJob(): EngineJobContext | null {
    return this.active ? { ...this.active.context } : null;
  }

  get isBusy(): boolean {
    return this.active !== null;
  }

  begin(input: { projectId: string; kind: EngineJobKind; inputDigest: string; jobId?: string }): EngineJobContext {
    if (this.active && !this.active.settled) {
      this.cancelActive('superseded');
    }
    const context: EngineJobContext = {
      jobId: input.jobId ?? this.createJobId(),
      projectId: input.projectId,
      kind: input.kind,
      inputDigest: input.inputDigest,
      startedAt: this.now(),
    };
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    this.active = {
      context,
      controller: new AbortController(),
      startedAtMs: this.now(),
      settled: false,
      done,
      resolveDone,
    };
    return { ...context };
  }

  /** True only while this exact token is still the active job (and matches optional context). */
  isCurrent(jobId: string, validation?: JobValidation): boolean {
    const active = this.active;
    if (!active || active.settled || active.context.jobId !== jobId) return false;
    if (validation?.projectId && active.context.projectId !== validation.projectId) return false;
    if (validation?.inputDigest && active.context.inputDigest !== validation.inputDigest) return false;
    return true;
  }

  /** Validate and consume the active job token. Returns false for stale tokens. */
  complete(jobId: string, validation?: JobValidation): boolean {
    const active = this.active;
    if (!active || active.settled || active.context.jobId !== jobId) return false;
    const valid =
      (!validation?.projectId || active.context.projectId === validation.projectId) &&
      (!validation?.inputDigest || active.context.inputDigest === validation.inputDigest);
    this.settle(active);
    return valid;
  }

  /** Release a failed/cancelled job only if the token still owns the slot. */
  fail(jobId: string): boolean {
    const active = this.active;
    if (!active || active.context.jobId !== jobId) return false;
    this.settle(active);
    return true;
  }

  cancelActive(reason: JobStaleReason = 'cancelled'): EngineJobContext | null {
    const active = this.active;
    if (!active || active.settled) return null;
    active.controller.abort();
    this.settle(active);
    try {
      void this.onCancel?.({ ...active.context }, reason);
    } catch {
      // Host cancellation callbacks are best effort; token checks still discard results.
    }
    return { ...active.context };
  }

  /** Resolves when all in-flight work has settled (after cancel or normal completion). */
  async waitForIdle(): Promise<void> {
    while (this.active || this.pendingTasks.size > 0) {
      const waits: Array<Promise<unknown>> = [...this.pendingTasks];
      if (this.active) waits.push(this.active.done);
      if (waits.length === 0) await Promise.resolve();
      else await Promise.all(waits);
    }
  }

  /**
   * Run an async engine task with full token/lifecycle protection. The task
   * receives an AbortSignal derived from the job token. Validation can be
   * supplied to discard results when the current project digest has changed.
   */
  async run<T>(
    input: {
      projectId: string;
      kind: EngineJobKind;
      inputDigest: string;
      jobId?: string;
    },
    task: (context: EngineJobContext, signal: AbortSignal) => Promise<T>,
    options: {
      validate?: (value: T) => JobValidation | true | false;
      onCancel?: () => void | Promise<void>;
    } = {},
  ): Promise<JobRunResult<T>> {
    const context = this.begin(input);
    const active = this.active!;
    // Track the real task promise until it settles so lifecycle waits cover
    // cancelled jobs that are still unwinding in the engine/worker.
    let tracked!: Promise<T>;
    tracked = Promise.resolve()
      .then(() => task(context, active.controller.signal))
      .finally(() => {
        this.pendingTasks.delete(tracked);
      });
    // Avoid unhandled rejection warnings for tasks that reject before await.
    tracked.catch(() => undefined);
    this.pendingTasks.add(tracked);
    try {
      const value = await tracked;
      if (!this.isCurrent(context.jobId)) {
        return { status: 'stale', context, reason: active.controller.signal.aborted ? 'cancelled' : 'stale-input' };
      }
      if (active.controller.signal.aborted) {
        this.fail(context.jobId);
        return { status: 'cancelled', context, reason: 'cancelled' };
      }
      const validation = options.validate?.(value);
      if (validation === false) {
        this.fail(context.jobId);
        return { status: 'stale', context, reason: 'stale-input' };
      }
      if (validation && validation !== true) {
        if (validation.projectId && validation.projectId !== context.projectId) {
          this.fail(context.jobId);
          return { status: 'stale', context, reason: 'project-mismatch' };
        }
        if (validation.inputDigest && validation.inputDigest !== context.inputDigest) {
          this.fail(context.jobId);
          return { status: 'stale', context, reason: 'stale-input' };
        }
      }
      // Ensure the completing token still owns the active slot before reporting success.
      const accepted = this.isCurrent(context.jobId);
      this.fail(context.jobId);
      if (!accepted) return { status: 'stale', context, reason: 'superseded' };
      return { status: 'completed', context, value };
    } catch (error) {
      if (isAbort(error) || active.controller.signal.aborted) {
        this.fail(context.jobId);
        return { status: 'cancelled', context, reason: 'cancelled' };
      }
      this.fail(context.jobId);
      return {
        status: 'failed',
        context,
        error: error instanceof Error ? error : new Error(String(error)),
      };
    }
  }

  private settle(active: ActiveJob): void {
    if (active.settled) return;
    active.settled = true;
    if (this.active === active) this.active = null;
    active.resolveDone();
  }
}

export { abortError };
