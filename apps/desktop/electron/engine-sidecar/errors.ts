import type { EngineErrorCode, EngineErrorPayload } from '@aemb/core';

export class EngineSidecarError extends Error {
  readonly code: EngineErrorCode;
  readonly retryable: boolean;
  readonly requestId: string | null;
  readonly details?: Record<string, string | number | boolean>;

  constructor(
    code: EngineErrorCode,
    message: string,
    options: {
      retryable?: boolean;
      requestId?: string | null;
      details?: Record<string, string | number | boolean>;
      cause?: unknown;
    } = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'EngineSidecarError';
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.requestId = options.requestId ?? null;
    if (options.details) this.details = options.details;
  }

  toPayload(): EngineErrorPayload {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...(this.details ? { details: { ...this.details } } : {}),
    };
  }
}

export function toEngineErrorPayload(error: unknown): EngineErrorPayload {
  if (error instanceof EngineSidecarError) return error.toPayload();
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    const candidate = error as { code: string; message?: unknown; requestId?: unknown };
    const known = new Set<string>([
      'protocol-invalid',
      'protocol-version-unsupported',
      'protocol-unsupported-message',
      'request-duplicate',
      'engine-busy',
      'invalid-input',
      'invalid-plan',
      'unsupported-feature',
      'partial-not-supported',
      'cancelled',
      'timeout',
      'engine-unavailable',
      'engine-version-mismatch',
      'engine-busy-host',
      'engine-crash',
      'sidecar-spawn-failed',
      'invalid-response',
      'internal-error',
    ]);
    if (known.has(candidate.code)) {
      return {
        code: candidate.code as EngineErrorCode,
        message: candidate.message instanceof Error ? candidate.message.message : String(candidate.message ?? candidate.code),
        retryable: false,
        ...(typeof candidate.requestId === 'string' ? { details: { requestId: candidate.requestId } } : {}),
      };
    }
  }
  return {
    code: 'internal-error',
    message: error instanceof Error ? error.message : String(error),
    retryable: false,
  };
}
