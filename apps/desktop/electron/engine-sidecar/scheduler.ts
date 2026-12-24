import {
  ENGINE_PROTOCOL_VERSION,
  SIDECAR_CANCEL_GRACE_MS,
  SIDECAR_READY_TIMEOUT_MS,
  SIDECAR_REQUEST_TIMEOUT_MS,
  type EngineDescriptor,
  type EngineGenerateInput,
  type EngineRef,
  type EngineRunInfo,
  type CanonicalStitchPlan,
} from '@aemb/core';
import { EngineSidecarClient, type SidecarLaunch, type SidecarProgressEvent } from './client.js';
import { EngineSidecarError } from './errors.js';

export type EngineSidecarSchedulerOptions = {
  launch: SidecarLaunch | (() => SidecarLaunch);
  requestTimeoutMs?: number;
  cancelGraceMs?: number;
  handshakeTimeoutMs?: number;
  expectedEngine?: EngineRef;
  clock?: () => number;
  onProgress?: (event: SidecarProgressEvent) => void;
  onLog?: (line: string) => void;
};

export type ScheduledGenerateResult = {
  requestId: string;
  plan: CanonicalStitchPlan;
  run: EngineRunInfo;
};

export type EngineSidecarHealth = {
  engine: EngineRef;
  protocolVersion: number;
  implementation: EngineDescriptor['implementation'];
  capabilities: EngineDescriptor;
  pid: number | null;
};

type CancelReason = 'cancelled' | 'superseded' | 'shutdown';

type ActiveJob = {
  requestId: string;
  startedAtMs: number;
  startedAt: string;
  settled: boolean;
  cancelReason: CancelReason | null;
  settledPromise: Promise<void>;
  resolveSettled: () => void;
};

function cancelError(reason: CancelReason, requestId: string): EngineSidecarError {
  const label =
    reason === 'superseded' ? 'superseded by a newer job' : reason === 'shutdown' ? 'engine host shutting down' : 'cancelled';
  return new EngineSidecarError('cancelled', `Engine job ${requestId} was ${label}.`, {
    requestId,
    details: { reason },
  });
}

/**
 * Main-process owner of the single engine job slot.
 *
 * - One active generate request at a time; a new job cancels and awaits the
 *   previous one (cooperative cancel, grace period, then terminate/restart).
 * - Progress is only forwarded for the current job.
 * - Cancelled/superseded/timed-out results are never returned as success.
 * - No fallback engine: failures surface as structured EngineSidecarError.
 */
export class EngineSidecarScheduler {
  private readonly client: EngineSidecarClient;
  private readonly clock: () => number;
  private readonly cancelGraceMs: number;
  private readonly onProgress?: (event: SidecarProgressEvent) => void;
  private active: ActiveJob | null = null;
  private sequence = 0;

  constructor(options: EngineSidecarSchedulerOptions) {
    this.clock = options.clock ?? (() => Date.now());
    this.cancelGraceMs = options.cancelGraceMs ?? SIDECAR_CANCEL_GRACE_MS;
    this.onProgress = options.onProgress;
    this.client = new EngineSidecarClient({
      launch: options.launch,
      ...(options.expectedEngine ? { expectedEngine: options.expectedEngine } : {}),
      handshakeTimeoutMs: options.handshakeTimeoutMs ?? SIDECAR_READY_TIMEOUT_MS,
      requestTimeoutMs: options.requestTimeoutMs ?? SIDECAR_REQUEST_TIMEOUT_MS,
      cancelGraceMs: options.cancelGraceMs ?? SIDECAR_CANCEL_GRACE_MS,
      ...(options.onLog ? { onLog: options.onLog } : {}),
      onProgress: (event) => {
        const active = this.active;
        if (!active || active.settled || active.requestId !== event.requestId) return;
        this.onProgress?.(event);
      },
    });
  }

  get activeRequestId(): string | null {
    return this.active && !this.active.settled ? this.active.requestId : null;
  }

  get sidecarPid(): number | null {
    return this.client.pid;
  }

  private nextRequestId(): string {
    this.sequence += 1;
    return `job_${process.pid.toString(36)}_${this.sequence.toString(36)}_${this.clock().toString(36)}`;
  }

  async health(): Promise<EngineSidecarHealth> {
    const descriptor = await this.client.describe();
    return {
      engine: descriptor.engine,
      protocolVersion: ENGINE_PROTOCOL_VERSION,
      implementation: descriptor.implementation,
      capabilities: descriptor,
      pid: this.client.pid,
    };
  }

  async generate(
    input: EngineGenerateInput,
    options: { requestId?: string } = {},
  ): Promise<ScheduledGenerateResult> {
    return this.runJob('generate', input, options);
  }

  /** Explicit non-production P5.4 demo job; shares the same single job slot. */
  async demo(
    input: EngineGenerateInput,
    options: { requestId?: string } = {},
  ): Promise<ScheduledGenerateResult> {
    return this.runJob('demo', input, options);
  }

  private async runJob(
    kind: 'generate' | 'demo',
    input: EngineGenerateInput,
    options: { requestId?: string },
  ): Promise<ScheduledGenerateResult> {
    // Last caller wins: cancel any active job before taking the slot.
    while (this.active && !this.active.settled) {
      await this.cancelJob(this.active, 'superseded');
    }

    const requestId = options.requestId ?? this.nextRequestId();
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(requestId)) {
      throw new EngineSidecarError('invalid-input', 'requestId does not match the protocol pattern.');
    }
    if (this.active) {
      throw new EngineSidecarError('engine-busy-host', 'Engine scheduler slot is already owned by another job.');
    }

    let resolveSettled!: () => void;
    const settledPromise = new Promise<void>((resolve) => {
      resolveSettled = resolve;
    });
    const startedAtMs = this.clock();
    const job: ActiveJob = {
      requestId,
      startedAtMs,
      startedAt: new Date(startedAtMs).toISOString(),
      settled: false,
      cancelReason: null,
      settledPromise,
      resolveSettled,
    };
    this.active = job;

    try {
      const result =
        kind === 'demo'
          ? await this.client.demo(input, { requestId })
          : await this.client.generate(input, { requestId });
      if (job.cancelReason) throw cancelError(job.cancelReason, requestId);
      if (job.settled || this.active !== job) {
        throw new EngineSidecarError('cancelled', `Engine job ${requestId} is no longer current.`, { requestId });
      }
      const finishedAtMs = this.clock();
      const run: EngineRunInfo = {
        runId: `run_${requestId}`,
        requestId,
        engine: { id: result.plan.engine.id, version: result.plan.engine.version },
        protocolVersion: ENGINE_PROTOCOL_VERSION,
        inputDigest: result.plan.inputDigest,
        startedAt: job.startedAt,
        durationMs: Math.max(0, Number((finishedAtMs - startedAtMs).toFixed(1))),
        sidecarPid: result.pid,
      };
      return { requestId, plan: result.plan, run };
    } catch (error) {
      if (job.cancelReason) throw cancelError(job.cancelReason, requestId);
      if (error instanceof EngineSidecarError) throw error;
      throw new EngineSidecarError('internal-error', error instanceof Error ? error.message : String(error), { requestId });
    } finally {
      this.settleJob(job);
    }
  }

  private settleJob(job: ActiveJob): void {
    if (job.settled) return;
    job.settled = true;
    if (this.active === job) this.active = null;
    job.resolveSettled();
  }

  private async cancelJob(job: ActiveJob, reason: CancelReason): Promise<void> {
    if (job.settled) return;
    if (!job.cancelReason) job.cancelReason = reason;
    this.client.cancel(job.requestId);
    await Promise.race([
      job.settledPromise,
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.cancelGraceMs);
        timer.unref?.();
      }),
    ]);
    if (!job.settled) {
      // Grace expired: terminate the sidecar; the next job respawns it.
      this.client.terminate('engine-crash', `Engine job ${job.requestId} did not stop within ${this.cancelGraceMs} ms.`);
      await Promise.race([
        job.settledPromise,
        new Promise<void>((resolve) => setTimeout(resolve, 100)),
      ]);
    }
  }

  async cancelActive(): Promise<{ cancelled: boolean; cancelledRequestId?: string }> {
    const job = this.active;
    if (!job || job.settled) return { cancelled: false };
    const requestId = job.requestId;
    await this.cancelJob(job, 'cancelled');
    return { cancelled: true, cancelledRequestId: requestId };
  }

  async shutdown(): Promise<void> {
    const active = this.active;
    if (active && !active.settled) await this.cancelJob(active, 'shutdown');
    await this.client.shutdown(this.cancelGraceMs);
  }

  disposeNow(): void {
    this.client.disposeNow();
  }
}
