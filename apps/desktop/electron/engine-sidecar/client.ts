import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface, type Interface as ReadlineInterface } from 'node:readline';
import {
  ENGINE_PROTOCOL_VERSION,
  EXPECTED_ENGINE,
  SIDECAR_CANCEL_GRACE_MS,
  SIDECAR_READY_TIMEOUT_MS,
  SIDECAR_REQUEST_TIMEOUT_MS,
  EngineProtocolError,
  parseEngineMessageLine,
  validateEngineGenerateInput,
  type CanonicalStitchPlan,
  type EngineCancelAckMessage,
  type EngineCancelRequest,
  type EngineDemoRequest,
  type EngineDescribeRequest,
  type EngineDescribeResultMessage,
  type EngineDescriptor,
  type EngineErrorMessage,
  type EngineGenerateInput,
  type EngineGenerateRequest,
  type EngineMessage,
  type EnginePingRequest,
  type EnginePongMessage,
  type EngineProgressMessage,
  type EngineReadyMessage,
  type EngineRef,
  type EngineResultMessage,
  type EngineShutdownAckMessage,
  type EngineShutdownRequest,
} from '@aemb/core';
import { EngineSidecarError } from './errors.js';

export type SidecarLaunch = {
  command: string;
  args?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
};

export type SidecarProgressEvent = {
  requestId: string;
  progress: number;
  stage?: string;
};

export type EngineSidecarClientOptions = {
  launch: SidecarLaunch | (() => SidecarLaunch);
  expectedEngine?: EngineRef;
  handshakeTimeoutMs?: number;
  requestTimeoutMs?: number;
  cancelGraceMs?: number;
  controlTimeoutMs?: number;
  onProgress?: (event: SidecarProgressEvent) => void;
  onLog?: (line: string) => void;
  onExit?: (info: { code: number | null; signal: NodeJS.Signals | null; expected: boolean }) => void;
};

type PendingKind = 'ping' | 'describe' | 'generate' | 'demo' | 'cancel' | 'shutdown';

type Pending = {
  conn: Connection;
  requestId: string;
  kind: PendingKind;
  resolve: (message: EngineMessage) => void;
  reject: (error: EngineSidecarError) => void;
  timer: NodeJS.Timeout | null;
  settled: boolean;
  onProgress?: (event: SidecarProgressEvent) => void;
};

type Connection = {
  child: ChildProcessWithoutNullStreams;
  stdout: ReadlineInterface;
  stderr: ReadlineInterface;
  descriptor: EngineDescriptor | null;
  ready: boolean;
  closed: boolean;
  expectedExit: boolean;
  handshakeTimer: NodeJS.Timeout | null;
  startReject: ((error: EngineSidecarError) => void) | null;
  exitResolve: (() => void) | null;
  exited: Promise<void>;
};

function resolveLaunch(launch: SidecarLaunch | (() => SidecarLaunch)): SidecarLaunch {
  return typeof launch === 'function' ? launch() : launch;
}

function payloadToError(message: EngineErrorMessage): EngineSidecarError {
  return new EngineSidecarError(message.error.code, message.error.message, {
    retryable: message.error.retryable,
    requestId: message.requestId,
    ...(message.error.details ? { details: { ...message.error.details } } : {}),
  });
}

/**
 * Host-side client for the single Rust engine sidecar (protocol v1, NDJSON).
 * Owns exactly one child process at a time and respawns it on the next request
 * after a crash/timeout. It never falls back to another engine.
 */
export class EngineSidecarClient {
  private connection: Connection | null = null;
  private starting: Promise<EngineDescriptor> | null = null;
  private retiring: Promise<void> | null = null;
  private readonly pending = new Map<string, Pending>();
  private sequence = 0;
  private readonly expectedEngine: EngineRef;
  private readonly handshakeTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly cancelGraceMs: number;
  private readonly controlTimeoutMs: number;
  private readonly options: EngineSidecarClientOptions;

  constructor(options: EngineSidecarClientOptions) {
    this.options = options;
    this.expectedEngine = options.expectedEngine ?? { id: EXPECTED_ENGINE.id, version: EXPECTED_ENGINE.version };
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? SIDECAR_READY_TIMEOUT_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? SIDECAR_REQUEST_TIMEOUT_MS;
    this.cancelGraceMs = options.cancelGraceMs ?? SIDECAR_CANCEL_GRACE_MS;
    this.controlTimeoutMs = options.controlTimeoutMs ?? 2_000;
  }

  get pid(): number | null {
    return this.connection?.child.pid ?? null;
  }

  get descriptor(): EngineDescriptor | null {
    return this.connection?.ready ? this.connection.descriptor : null;
  }

  get isRunning(): boolean {
    return Boolean(this.connection && this.connection.ready && !this.connection.closed);
  }

  private nextRequestId(): string {
    this.sequence += 1;
    return `req_${process.pid.toString(36)}_${this.sequence.toString(36)}_${Date.now().toString(36)}`;
  }

  async ensureStarted(): Promise<EngineDescriptor> {
    if (this.connection && this.connection.ready && !this.connection.closed && this.connection.descriptor) {
      return this.connection.descriptor;
    }
    if (this.starting) return this.starting;
    if (this.retiring) await this.retiring.catch(() => undefined);
    if (this.connection && this.connection.ready && !this.connection.closed && this.connection.descriptor) {
      return this.connection.descriptor;
    }
    this.starting = this.startConnection().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private startConnection(): Promise<EngineDescriptor> {
    let launch: SidecarLaunch;
    try {
      launch = resolveLaunch(this.options.launch);
    } catch (error) {
      return Promise.reject(
        error instanceof EngineSidecarError
          ? error
          : new EngineSidecarError('sidecar-spawn-failed', `Cannot resolve engine sidecar binary: ${(error as Error).message}`, {
              cause: error,
            }),
      );
    }
    if (!launch?.command) {
      return Promise.reject(new EngineSidecarError('sidecar-spawn-failed', 'Engine sidecar launch command is empty.'));
    }

    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(launch.command, launch.args ?? [], {
        cwd: launch.cwd,
        env: launch.env ? { ...process.env, ...launch.env } : process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      return Promise.reject(
        new EngineSidecarError('sidecar-spawn-failed', `Failed to spawn engine sidecar: ${(error as Error).message}`, {
          cause: error,
        }),
      );
    }

    let resolveExit!: () => void;
    const exited = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });

    const conn: Connection = {
      child,
      stdout: createInterface({ input: child.stdout, crlfDelay: Infinity }),
      stderr: createInterface({ input: child.stderr, crlfDelay: Infinity }),
      descriptor: null,
      ready: false,
      closed: false,
      expectedExit: false,
      handshakeTimer: null,
      startReject: null,
      exitResolve: resolveExit,
      exited,
    };
    this.connection = conn;

    return new Promise<EngineDescriptor>((resolve, reject) => {
      let settled = false;
      conn.startReject = (error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      conn.handshakeTimer = setTimeout(() => {
        this.failConnection(
          conn,
          new EngineSidecarError('timeout', `Engine sidecar did not become ready within ${this.handshakeTimeoutMs} ms.`),
        );
      }, this.handshakeTimeoutMs);

      child.once('error', (error) => {
        this.failConnection(
          conn,
          new EngineSidecarError('sidecar-spawn-failed', `Engine sidecar process error: ${error.message}`, { cause: error }),
        );
      });
      child.once('exit', (code, signal) => {
        this.handleExit(conn, code, signal);
      });
      conn.stderr.on('line', (line) => {
        this.options.onLog?.(line);
      });
      conn.stdout.on('line', (line) => {
        if (conn.closed) return;
        if (Buffer.byteLength(line, 'utf8') > 64 * 1024 * 1024) {
          this.failConnection(conn, new EngineSidecarError('invalid-response', 'Engine sidecar message exceeds 64 MiB.'));
          return;
        }
        let message: EngineMessage;
        try {
          message = parseEngineMessageLine(line);
        } catch (error) {
          const protocolError = error as EngineProtocolError;
          this.failConnection(
            conn,
            new EngineSidecarError('invalid-response', `Invalid sidecar message: ${protocolError.message}`, {
              requestId: protocolError.requestId,
              details: { protocolCode: String(protocolError.code ?? 'protocol-invalid') },
              cause: error,
            }),
          );
          return;
        }
        if (!conn.ready) {
          if (message.type !== 'ready') {
            this.failConnection(conn, new EngineSidecarError('invalid-response', 'Engine sidecar must send `ready` first.'));
            return;
          }
          this.acceptReady(conn, message, resolve, (error) => conn.startReject?.(error));
          return;
        }
        this.dispatch(conn, message);
      });
    });
  }

  private acceptReady(
    conn: Connection,
    message: EngineReadyMessage,
    resolve: (descriptor: EngineDescriptor) => void,
    reject: (error: EngineSidecarError) => void,
  ): void {
    const descriptor = message.descriptor;
    if (conn.handshakeTimer) clearTimeout(conn.handshakeTimer);
    conn.handshakeTimer = null;
    if (descriptor.engine.id !== this.expectedEngine.id || descriptor.engine.version !== this.expectedEngine.version) {
      const error = new EngineSidecarError(
        'engine-version-mismatch',
        `Sidecar engine ${descriptor.engine.id}@${descriptor.engine.version} does not match expected ${this.expectedEngine.id}@${this.expectedEngine.version}.`,
        { details: { expected: `${this.expectedEngine.id}@${this.expectedEngine.version}`, actual: `${descriptor.engine.id}@${descriptor.engine.version}` } },
      );
      reject(error);
      this.failConnection(conn, error);
      return;
    }
    if (!descriptor.protocolVersions.includes(ENGINE_PROTOCOL_VERSION)) {
      const error = new EngineSidecarError(
        'protocol-version-unsupported',
        `Sidecar does not support protocol version ${ENGINE_PROTOCOL_VERSION}.`,
      );
      reject(error);
      this.failConnection(conn, error);
      return;
    }
    conn.descriptor = descriptor;
    conn.ready = true;
    conn.startReject = null;
    resolve(descriptor);
  }

  private dispatch(conn: Connection, message: EngineMessage): void {
    switch (message.type) {
      case 'ready':
        this.failConnection(conn, new EngineSidecarError('invalid-response', 'Unexpected duplicate `ready` message.'));
        return;
      case 'progress': {
        const pending = this.pending.get(message.requestId);
        if (!pending || pending.conn !== conn || (pending.kind !== 'generate' && pending.kind !== 'demo')) return; // late progress after cancel/timeout
        this.emitProgress(pending, message);
        return;
      }
      case 'result': {
        const pending = this.pending.get(message.requestId);
        if (!pending || pending.conn !== conn || (pending.kind !== 'generate' && pending.kind !== 'demo')) return;
        this.settle(pending, () => pending.resolve(message));
        return;
      }
      case 'pong':
      case 'describeResult':
      case 'cancelAck':
      case 'shutdownAck': {
        const pending = this.pending.get(message.requestId);
        if (!pending || pending.conn !== conn) return;
        this.settle(pending, () => pending.resolve(message));
        return;
      }
      case 'error': {
        if (!message.requestId) {
          this.options.onLog?.(`engine protocol error: ${message.error.message}`);
          return;
        }
        const pending = this.pending.get(message.requestId);
        if (!pending || pending.conn !== conn) return;
        this.settle(pending, () => pending.reject(payloadToError(message)));
        return;
      }
    }
  }

  private emitProgress(pending: Pending, message: EngineProgressMessage): void {
    const event: SidecarProgressEvent = {
      requestId: message.requestId,
      progress: message.progress,
      ...(message.stage ? { stage: message.stage } : {}),
    };
    pending.onProgress?.(event);
    this.options.onProgress?.(event);
  }

  private settle(pending: Pending, action: () => void): void {
    if (pending.settled) return;
    pending.settled = true;
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = null;
    this.pending.delete(pending.requestId);
    action();
  }

  private rejectAllForConnection(conn: Connection, error: EngineSidecarError): void {
    for (const pending of [...this.pending.values()]) {
      if (pending.conn !== conn) continue;
      this.settle(pending, () => pending.reject(error));
    }
  }

  private closeConnectionResources(conn: Connection): void {
    if (conn.handshakeTimer) clearTimeout(conn.handshakeTimer);
    conn.handshakeTimer = null;
    conn.stdout.removeAllListeners('line');
    conn.stderr.removeAllListeners('line');
    try {
      conn.stdout.close();
    } catch {
      // already closed
    }
    try {
      conn.stderr.close();
    } catch {
      // already closed
    }
  }

  private handleExit(conn: Connection, code: number | null, signal: NodeJS.Signals | null): void {
    if (conn.closed) return;
    conn.closed = true;
    this.closeConnectionResources(conn);
    if (this.connection === conn) this.connection = null;
    const expected = conn.expectedExit;
    const error = new EngineSidecarError(
      'engine-crash',
      `Engine sidecar exited (code ${code ?? 'null'}, signal ${signal ?? 'none'}).`,
      { details: { exitCode: code ?? -1, signal: signal ?? 'none' } },
    );
    conn.startReject?.(error);
    conn.startReject = null;
    this.rejectAllForConnection(conn, error);
    conn.exitResolve?.();
    this.options.onExit?.({ code, signal, expected });
  }

  private failConnection(conn: Connection, error: EngineSidecarError): void {
    if (conn.closed) return;
    conn.closed = true;
    this.closeConnectionResources(conn);
    if (this.connection === conn) this.connection = null;
    conn.startReject?.(error);
    conn.startReject = null;
    this.rejectAllForConnection(conn, error);
    try {
      conn.child.kill();
    } catch {
      // process already gone
    }
    conn.exitResolve?.();
    this.options.onExit?.({ code: null, signal: null, expected: conn.expectedExit });
  }

  private rejectAllPending(error: EngineSidecarError): void {
    for (const pending of [...this.pending.values()]) {
      this.settle(pending, () => pending.reject(error));
    }
  }

  private sendRequest(
    conn: Connection,
    kind: PendingKind,
    requestId: string,
    build: (requestId: string) => Record<string, unknown>,
    timeoutMs: number,
    onProgress?: (event: SidecarProgressEvent) => void,
  ): Promise<EngineMessage> {
    return new Promise<EngineMessage>((resolve, reject) => {
      if (conn.closed || this.connection !== conn) {
        reject(new EngineSidecarError('engine-crash', 'Engine sidecar connection is not active.', { requestId }));
        return;
      }
      const pending: Pending = {
        conn,
        requestId,
        kind,
        resolve,
        reject,
        timer: null,
        settled: false,
        ...(onProgress ? { onProgress } : {}),
      };
      if (this.pending.has(requestId)) {
        reject(new EngineSidecarError('request-duplicate', `requestId ${requestId} is already in flight.`, { requestId }));
        return;
      }
      this.pending.set(requestId, pending);
      pending.timer = setTimeout(() => {
        if (pending.kind === 'generate' || pending.kind === 'demo') {
          void this.timeoutGenerate(pending, timeoutMs);
        } else {
          this.settle(pending, () =>
            pending.reject(new EngineSidecarError('timeout', `Engine sidecar request timed out after ${timeoutMs} ms.`, { requestId })),
          );
        }
      }, timeoutMs);
      try {
        const line = `${JSON.stringify(build(requestId))}\n`;
        conn.child.stdin.write(line, (error) => {
          if (error && !pending.settled) {
            this.failConnection(
              conn,
              new EngineSidecarError('engine-crash', `Failed to write to engine sidecar: ${error.message}`, { requestId, cause: error }),
            );
          }
        });
      } catch (error) {
        this.failConnection(
          conn,
          new EngineSidecarError('engine-crash', `Failed to write to engine sidecar: ${(error as Error).message}`, {
            requestId,
            cause: error,
          }),
        );
      }
    });
  }

  private async timeoutGenerate(pending: Pending, timeoutMs: number): Promise<void> {
    if (pending.settled) return;
    const conn = pending.conn;
    const error = new EngineSidecarError('timeout', `Engine generation timed out after ${timeoutMs} ms.`, {
      requestId: pending.requestId,
      retryable: false,
    });
    this.settle(pending, () => pending.reject(error));
    if (conn.closed) return;
    // Best-effort cooperative cancel, then retire the connection after grace.
    try {
      conn.child.stdin.write(
        `${JSON.stringify({
          protocolVersion: ENGINE_PROTOCOL_VERSION,
          type: 'cancel',
          requestId: this.nextRequestId(),
          targetRequestId: pending.requestId,
        } satisfies EngineCancelRequest)}\n`,
      );
    } catch {
      // ignore write failure; killed below
    }
    if (this.connection === conn) this.connection = null;
    this.retiring = this.retireAfterGrace(conn, error);
    await this.retiring;
  }

  private async retireAfterGrace(conn: Connection, error: EngineSidecarError): Promise<void> {
    const waitExit = conn.exited;
    let timer: NodeJS.Timeout | null = null;
    await Promise.race([
      waitExit,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, this.cancelGraceMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (!conn.closed) {
      this.failConnection(
        conn,
        new EngineSidecarError('timeout', `${error.message} Sidecar terminated after ${this.cancelGraceMs} ms grace.`, {
          requestId: error.requestId,
        }),
      );
    }
  }

  async ping(): Promise<EngineRef> {
    const conn = await this.connected();
    const requestId = this.nextRequestId();
    const message = (await this.sendRequest(
      conn,
      'ping',
      requestId,
      (id) => ({ protocolVersion: ENGINE_PROTOCOL_VERSION, type: 'ping', requestId: id } satisfies EnginePingRequest),
      this.controlTimeoutMs,
    )) as EnginePongMessage;
    return message.engine;
  }

  async describe(): Promise<EngineDescriptor> {
    const conn = await this.connected();
    const requestId = this.nextRequestId();
    const message = (await this.sendRequest(
      conn,
      'describe',
      requestId,
      (id) => ({ protocolVersion: ENGINE_PROTOCOL_VERSION, type: 'describe', requestId: id } satisfies EngineDescribeRequest),
      this.controlTimeoutMs,
    )) as EngineDescribeResultMessage;
    return message.descriptor;
  }

  private async connected(): Promise<Connection> {
    await this.ensureStarted();
    const conn = this.connection;
    if (!conn || !conn.ready || conn.closed) {
      throw new EngineSidecarError('engine-unavailable', 'Engine sidecar is not available.');
    }
    return conn;
  }

  async generate(
    input: EngineGenerateInput,
    options: { requestId?: string; timeoutMs?: number; onProgress?: (event: SidecarProgressEvent) => void } = {},
  ): Promise<{ requestId: string; plan: CanonicalStitchPlan; pid: number | null }> {
    return this.requestPlan('generate', input, options);
  }

  /**
   * P5.4 explicit non-production demo request (minimal running-polyline).
   * Shares validation and cancellation semantics with `generate`, but sends
   * protocol type `demo`; production `generate` stays the empty engine.
   */
  async demo(
    input: EngineGenerateInput,
    options: { requestId?: string; timeoutMs?: number; onProgress?: (event: SidecarProgressEvent) => void } = {},
  ): Promise<{ requestId: string; plan: CanonicalStitchPlan; pid: number | null }> {
    return this.requestPlan('demo', input, options);
  }

  private async requestPlan(
    kind: 'generate' | 'demo',
    input: EngineGenerateInput,
    options: { requestId?: string; timeoutMs?: number; onProgress?: (event: SidecarProgressEvent) => void },
  ): Promise<{ requestId: string; plan: CanonicalStitchPlan; pid: number | null }> {
    const validation = validateEngineGenerateInput(input);
    if (!validation.ok) {
      throw new EngineSidecarError('invalid-input', `Engine input rejected: ${validation.issues[0]?.message ?? 'invalid input'}`, {
        details: { issue: validation.issues[0]?.code ?? 'invalid-input' },
      });
    }
    if (input.snapshot.engine.id !== this.expectedEngine.id || input.snapshot.engine.version !== this.expectedEngine.version) {
      throw new EngineSidecarError('engine-version-mismatch', 'Snapshot engine does not match the pinned sidecar engine.');
    }
    const requestId = options.requestId ?? this.nextRequestId();
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(requestId)) {
      throw new EngineSidecarError('invalid-input', 'requestId does not match the protocol pattern.');
    }
    if (this.pending.has(requestId)) {
      throw new EngineSidecarError('request-duplicate', `requestId ${requestId} is already in flight.`, { requestId });
    }
    const conn = await this.connected();
    const message = (await this.sendRequest(
      conn,
      kind,
      requestId,
      (id) =>
        kind === 'demo'
          ? ({
              protocolVersion: ENGINE_PROTOCOL_VERSION,
              type: 'demo',
              requestId: id,
              input,
            } satisfies EngineDemoRequest)
          : ({
              protocolVersion: ENGINE_PROTOCOL_VERSION,
              type: 'generate',
              requestId: id,
              input,
            } satisfies EngineGenerateRequest),
      options.timeoutMs ?? this.requestTimeoutMs,
      options.onProgress,
    )) as EngineResultMessage;
    return { requestId, plan: message.plan, pid: conn.child.pid ?? null };
  }

  /** Ask the sidecar to cancel an in-flight generate/demo request. Returns true if it was pending. */
  cancel(requestId: string): boolean {
    const pending = this.pending.get(requestId);
    if (!pending || (pending.kind !== 'generate' && pending.kind !== 'demo') || pending.settled) return false;
    const conn = pending.conn;
    if (conn.closed || this.connection !== conn) return false;
    const cancelRequestId = this.nextRequestId();
    this.sendRequest(
      conn,
      'cancel',
      cancelRequestId,
      (id) =>
        ({
          protocolVersion: ENGINE_PROTOCOL_VERSION,
          type: 'cancel',
          requestId: id,
          targetRequestId: requestId,
        }) satisfies EngineCancelRequest,
      this.controlTimeoutMs,
    ).catch(() => undefined);
    return true;
  }

  /** Force-terminate the child and reject pending requests with engine-crash. */
  terminate(errorCode: 'engine-crash' | 'cancelled' = 'engine-crash', message = 'Engine sidecar terminated by host.'): void {
    const conn = this.connection;
    if (!conn) return;
    this.failConnection(conn, new EngineSidecarError(errorCode, message));
  }

  async shutdown(graceMs = SIDECAR_CANCEL_GRACE_MS): Promise<void> {
    const conn = this.connection;
    if (!conn) return;
    if (conn.closed) return;
    conn.expectedExit = true;
    if (!conn.ready) {
      this.failConnection(conn, new EngineSidecarError('cancelled', 'Engine sidecar shut down during startup.'));
      return;
    }
    try {
      const requestId = this.nextRequestId();
      const ack = (await this.sendRequest(
        conn,
        'shutdown',
        requestId,
        (id) => ({ protocolVersion: ENGINE_PROTOCOL_VERSION, type: 'shutdown', requestId: id } satisfies EngineShutdownRequest),
        Math.max(200, graceMs),
      )) as EngineShutdownAckMessage;
      void ack;
    } catch {
      // exit/timeout will be handled below
    }
    let timer: NodeJS.Timeout | null = null;
    await Promise.race([
      conn.exited,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(200, graceMs));
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (!conn.closed) {
      this.failConnection(conn, new EngineSidecarError('cancelled', 'Engine sidecar did not exit gracefully.'));
    }
  }

  disposeNow(): void {
    this.rejectAllPending(new EngineSidecarError('cancelled', 'Application is closing.'));
    const conn = this.connection;
    if (!conn) return;
    conn.expectedExit = true;
    conn.closed = true;
    this.closeConnectionResources(conn);
    try {
      conn.child.kill();
    } catch {
      // already gone
    }
    conn.exitResolve?.();
    this.connection = null;
  }
}
