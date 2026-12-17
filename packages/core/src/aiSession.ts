import { fnv1a64, newId } from './ids.js';

export const AI_WORKSPACE_SCHEMA_VERSION = 1;

export type AiGenerationMode =
  | 'text-to-image'
  | 'image-to-image'
  | 'image-edit'
  | 'text-to-svg'
  | 'image-to-svg';

export type AiOutputType = 'raster' | 'svg' | 'unknown';

export type AiCandidateStatus = 'queued' | 'generating' | 'completed' | 'failed' | 'cancelled' | 'adopted';

export type AiProviderCapabilities = {
  textToImage: boolean;
  imageToImage: boolean;
  imageEdit: boolean;
  textToSvg: boolean;
  imageToSvg: boolean;
  supportsNegativePrompt: boolean;
  supportsSeed: boolean;
  supportsBatch: boolean;
  supportsCancellation: boolean;
  supportedFormats: string[];
};

export type AiRequestSnapshot = {
  prompt: string;
  negativePrompt?: string;
  mode: AiGenerationMode;
  referenceAssetIds: string[];
  width?: number;
  height?: number;
  style?: string;
  maxColors?: number;
  seed?: number;
  variation?: number;
  providerId: string;
  modelId: string;
  providerParameters: Record<string, unknown>;
};

export type AiProvenance = {
  providerId: string;
  providerName?: string;
  modelId: string;
  synthetic: boolean;
  promptHash: string;
  requestDigest: string;
  createdAt: string;
  notes?: string[];
};

export type AiCandidateError = {
  code: string;
  message: string;
  retryable: boolean;
};

export type AiCandidate = {
  id: string;
  sessionId: string;
  projectId: string;
  parentCandidateId?: string;
  prompt: string;
  negativePrompt?: string;
  status: AiCandidateStatus;
  outputAssetIds: string[];
  outputType: AiOutputType;
  providerId: string;
  modelId: string;
  requestSnapshot: AiRequestSnapshot;
  provenance?: AiProvenance;
  error?: AiCandidateError;
  createdAt: string;
  completedAt?: string;
  adoptedAt?: string;
  artworkSourceId?: string;
  title?: string;
};

export type AiSessionMessageRole = 'user' | 'assistant' | 'error' | 'system';

export type AiSessionMessage = {
  id: string;
  role: AiSessionMessageRole;
  text: string;
  createdAt: string;
  candidateIds?: string[];
};

export type AiSession = {
  id: string;
  projectId: string;
  title: string;
  status: 'active' | 'archived';
  createdAt: string;
  updatedAt: string;
  candidateIds: string[];
  activeCandidateId?: string;
  /** Persisted conversation log for the session (candidate references, never image binaries). */
  messages?: AiSessionMessage[];
};

export type AiWorkspaceState = {
  schemaVersion: typeof AI_WORKSPACE_SCHEMA_VERSION;
  sessions: AiSession[];
  candidates: AiCandidate[];
  activeSessionId?: string;
};

export type AiWorkspaceValidationIssue = { code: string; message: string };

const SECRET_KEY_PATTERN = /(api[-_]?key|authorization|bearer|token|secret|password|credential)/i;
const MODES: readonly AiGenerationMode[] = [
  'text-to-image',
  'image-to-image',
  'image-edit',
  'text-to-svg',
  'image-to-svg',
];
const STATUSES: readonly AiCandidateStatus[] = ['queued', 'generating', 'completed', 'failed', 'cancelled', 'adopted'];
const OUTPUT_TYPES: readonly AiOutputType[] = ['raster', 'svg', 'unknown'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Remove credential-like keys from provider parameters before persisting/request-digesting. */
export function stripSecretsFromValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return undefined;
  if (Array.isArray(value)) return value.map((item) => stripSecretsFromValue(item, depth + 1));
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEY_PATTERN.test(key)) continue;
    const cleaned = stripSecretsFromValue(item, depth + 1);
    if (cleaned !== undefined) out[key] = cleaned;
  }
  return out;
}

export function sanitizeProviderParameters(raw: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!raw) return {};
  return (stripSecretsFromValue(raw, 0) as Record<string, unknown>) ?? {};
}

export function aiRequestDigest(snapshot: AiRequestSnapshot): string {
  const canonical = {
    prompt: snapshot.prompt.trim(),
    negativePrompt: snapshot.negativePrompt?.trim() ?? '',
    mode: snapshot.mode,
    referenceAssetIds: [...snapshot.referenceAssetIds],
    width: snapshot.width ?? null,
    height: snapshot.height ?? null,
    style: snapshot.style ?? '',
    maxColors: snapshot.maxColors ?? null,
    seed: snapshot.seed ?? null,
    variation: snapshot.variation ?? null,
    providerId: snapshot.providerId,
    modelId: snapshot.modelId,
    providerParameters: sanitizeProviderParameters(snapshot.providerParameters),
  };
  return fnv1a64(JSON.stringify(canonical));
}

export function aiPromptHash(prompt: string, negativePrompt?: string): string {
  return fnv1a64(`${prompt.trim()}\n${negativePrompt?.trim() ?? ''}`);
}

export function normalizeAiRequestSnapshot(input: Partial<AiRequestSnapshot> & {
  prompt: string;
  mode: AiGenerationMode;
  providerId: string;
  modelId: string;
}): AiRequestSnapshot {
  const referenceAssetIds = Array.isArray(input.referenceAssetIds)
    ? [...new Set(input.referenceAssetIds.filter((id): id is string => typeof id === 'string' && id.length > 0))]
    : [];
  const snapshot: AiRequestSnapshot = {
    prompt: input.prompt,
    mode: input.mode,
    referenceAssetIds,
    providerId: input.providerId,
    modelId: input.modelId,
    providerParameters: sanitizeProviderParameters(input.providerParameters),
  };
  if (typeof input.negativePrompt === 'string' && input.negativePrompt.trim()) snapshot.negativePrompt = input.negativePrompt;
  if (typeof input.width === 'number' && Number.isFinite(input.width) && input.width > 0) snapshot.width = Math.round(input.width);
  if (typeof input.height === 'number' && Number.isFinite(input.height) && input.height > 0) snapshot.height = Math.round(input.height);
  if (typeof input.style === 'string' && input.style.trim()) snapshot.style = input.style.trim();
  if (typeof input.maxColors === 'number' && Number.isFinite(input.maxColors) && input.maxColors > 0) {
    snapshot.maxColors = Math.round(input.maxColors);
  }
  if (typeof input.seed === 'number' && Number.isFinite(input.seed)) snapshot.seed = Math.trunc(input.seed);
  if (typeof input.variation === 'number' && Number.isFinite(input.variation)) snapshot.variation = Math.max(0, Math.trunc(input.variation));
  return snapshot;
}

export function createAiSessionRecord(input: {
  projectId: string;
  title?: string;
  now?: string;
  id?: string;
}): AiSession {
  const now = input.now ?? new Date().toISOString();
  return {
    id: input.id ?? newId('ais'),
    projectId: input.projectId,
    title: (input.title ?? '').trim() || 'AI 创作会话',
    status: 'active',
    createdAt: now,
    updatedAt: now,
    candidateIds: [],
    messages: [],
  };
}

export function createAiCandidateRecord(input: {
  sessionId: string;
  projectId: string;
  requestSnapshot: AiRequestSnapshot;
  parentCandidateId?: string;
  status?: AiCandidateStatus;
  now?: string;
  id?: string;
  variation?: number;
}): AiCandidate {
  const now = input.now ?? new Date().toISOString();
  const snapshot = normalizeAiRequestSnapshot(input.requestSnapshot);
  const outputType: AiOutputType =
    snapshot.mode === 'text-to-svg' || snapshot.mode === 'image-to-svg' ? 'svg' : 'raster';
  const candidate: AiCandidate = {
    id: input.id ?? newId('aic'),
    sessionId: input.sessionId,
    projectId: input.projectId,
    prompt: snapshot.prompt,
    status: input.status ?? 'queued',
    outputAssetIds: [],
    outputType,
    providerId: snapshot.providerId,
    modelId: snapshot.modelId,
    requestSnapshot: snapshot,
    createdAt: now,
  };
  if (snapshot.negativePrompt) candidate.negativePrompt = snapshot.negativePrompt;
  if (input.parentCandidateId) candidate.parentCandidateId = input.parentCandidateId;
  return candidate;
}

export function emptyAiWorkspace(): AiWorkspaceState {
  return { schemaVersion: AI_WORKSPACE_SCHEMA_VERSION, sessions: [], candidates: [] };
}

/** Mark queued/generating candidates as failed after a reload; never pretend a job is still running. */
export function interruptPendingAiCandidates(
  workspace: AiWorkspaceState,
  now = new Date().toISOString(),
): { workspace: AiWorkspaceState; interruptedIds: string[] } {
  const interruptedIds: string[] = [];
  const candidates = workspace.candidates.map((candidate) => {
    if (candidate.status !== 'queued' && candidate.status !== 'generating') return candidate;
    interruptedIds.push(candidate.id);
    return {
      ...candidate,
      status: 'failed' as const,
      completedAt: now,
      error: {
        code: 'interrupted',
        message: '应用关闭或项目重载时任务被中断，请重试。',
        retryable: true,
      },
    };
  });
  if (interruptedIds.length === 0) return { workspace, interruptedIds };
  const touched = new Set(interruptedIds);
  return {
    interruptedIds,
    workspace: {
      ...workspace,
      candidates,
      sessions: workspace.sessions.map((session) =>
        session.candidateIds.some((id) => touched.has(id)) ? { ...session, updatedAt: now } : session,
      ),
    },
  };
}

export function validateAiWorkspaceState(raw: unknown): { ok: true; workspace: AiWorkspaceState } | { ok: false; issues: AiWorkspaceValidationIssue[] } {
  const issues: AiWorkspaceValidationIssue[] = [];
  const add = (code: string, message: string): void => {
    issues.push({ code, message });
  };
  if (!isRecord(raw)) return { ok: false, issues: [{ code: 'invalid-workspace', message: 'AI workspace is not an object.' }] };
  if (raw.schemaVersion !== AI_WORKSPACE_SCHEMA_VERSION) {
    return { ok: false, issues: [{ code: 'unsupported-schema', message: `AI workspace schemaVersion ${String(raw.schemaVersion)} is unsupported.` }] };
  }
  if (!Array.isArray(raw.sessions)) add('invalid-sessions', 'AI workspace sessions must be an array.');
  if (!Array.isArray(raw.candidates)) add('invalid-candidates', 'AI workspace candidates must be an array.');
  if (issues.length > 0) return { ok: false, issues };
  const sessions: AiSession[] = [];
  const sessionIds = new Set<string>();
  for (const item of raw.sessions as unknown[]) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.projectId !== 'string' || typeof item.title !== 'string') {
      add('invalid-session', 'AI session is missing id/projectId/title.');
      continue;
    }
    if (sessionIds.has(item.id)) add('duplicate-session', `Duplicate AI session id ${item.id}.`);
    sessionIds.add(item.id);
    if (item.status !== 'active' && item.status !== 'archived') add('invalid-session-status', `AI session ${item.id} has invalid status.`);
    if (!Array.isArray(item.candidateIds) || item.candidateIds.some((id) => typeof id !== 'string')) {
      add('invalid-session-candidates', `AI session ${item.id} has invalid candidateIds.`);
    }
    sessions.push(item as unknown as AiSession);
  }
  const candidates: AiCandidate[] = [];
  const candidateIds = new Set<string>();
  for (const item of raw.candidates as unknown[]) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.sessionId !== 'string' || typeof item.projectId !== 'string') {
      add('invalid-candidate', 'AI candidate is missing id/sessionId/projectId.');
      continue;
    }
    if (candidateIds.has(item.id)) add('duplicate-candidate', `Duplicate AI candidate id ${item.id}.`);
    candidateIds.add(item.id);
    if (!sessionIds.has(item.sessionId)) add('orphan-candidate', `AI candidate ${item.id} references missing session ${item.sessionId}.`);
    if (typeof item.status !== 'string' || !(STATUSES as readonly string[]).includes(item.status)) {
      add('invalid-candidate-status', `AI candidate ${item.id} has invalid status.`);
    }
    if (typeof item.outputType !== 'string' || !(OUTPUT_TYPES as readonly string[]).includes(item.outputType)) {
      add('invalid-output-type', `AI candidate ${item.id} has invalid outputType.`);
    }
    if (!Array.isArray(item.outputAssetIds) || item.outputAssetIds.some((id) => typeof id !== 'string')) {
      add('invalid-output-assets', `AI candidate ${item.id} has invalid outputAssetIds.`);
    }
    if (!isRecord(item.requestSnapshot) || typeof item.requestSnapshot.prompt !== 'string' || typeof item.requestSnapshot.mode !== 'string') {
      add('invalid-request-snapshot', `AI candidate ${item.id} is missing requestSnapshot.`);
    } else {
      const snapshot = item.requestSnapshot as Record<string, unknown>;
      if (!(MODES as readonly string[]).includes(String(snapshot.mode))) {
        add('invalid-mode', `AI candidate ${item.id} has invalid mode.`);
      }
      if (!Array.isArray(snapshot.referenceAssetIds)) {
        add('invalid-reference-assets', `AI candidate ${item.id} requestSnapshot.referenceAssetIds must be an array.`);
      }
    }
    candidates.push(item as unknown as AiCandidate);
  }
  for (const candidate of candidates) {
    if (candidate.parentCandidateId && !candidateIds.has(candidate.parentCandidateId)) {
      add('orphan-parent', `AI candidate ${candidate.id} references missing parent ${candidate.parentCandidateId}.`);
    }
  }
  if (issues.length > 0) return { ok: false, issues };
  const workspace: AiWorkspaceState = {
    schemaVersion: AI_WORKSPACE_SCHEMA_VERSION,
    sessions,
    candidates,
  };
  if (typeof raw.activeSessionId === 'string') workspace.activeSessionId = raw.activeSessionId;
  return { ok: true, workspace };
}

export function candidateChildren(candidates: readonly AiCandidate[], parentCandidateId: string): AiCandidate[] {
  return candidates.filter((candidate) => candidate.parentCandidateId === parentCandidateId);
}

export function candidateDescendantIds(candidates: readonly AiCandidate[], candidateId: string): string[] {
  const result: string[] = [];
  const queue = [candidateId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const child of candidateChildren(candidates, current)) {
      result.push(child.id);
      queue.push(child.id);
    }
  }
  return result;
}
