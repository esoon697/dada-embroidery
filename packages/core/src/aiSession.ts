import { fnv1a64, newId } from './ids.js';

export const AI_WORKSPACE_SCHEMA_VERSION = 2;
export const AI_LEGACY_WORKSPACE_SCHEMA_VERSION = 1;

/** Transport-level generation mode kept for legacy providers and v1 projects. */
export type AiGenerationMode =
  | 'text-to-image'
  | 'image-to-image'
  | 'image-edit'
  | 'text-to-svg'
  | 'image-to-svg';

/** User-facing image intent. Presets map to image-edit at the provider boundary. */
export type AiIntent = AiGenerationMode | 'remove-background' | 'cutout';

export type AiOutputType = 'raster' | 'svg' | 'unknown';

export type AiOutputSize = { widthPx: number; heightPx: number };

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
  supportsReferenceImages?: boolean;
  supportsMask?: boolean;
  supportsTransparentBackground?: boolean;
  supportedOutputSizes?: AiOutputSize[];
};

export type AiRequestSnapshot = {
  prompt: string;
  negativePrompt?: string;
  /** Canonical image intent. */
  intent: AiIntent;
  /** Legacy mirror derived from `intent` for v1 callers and older providers. */
  mode: AiGenerationMode;
  /** User instruction for edit turns; `prompt` holds the actual provider prompt. */
  instruction?: string;
  /** The image being modified; kept separate from style/subject references. */
  baseAssetId?: string;
  referenceAssetIds: string[];
  maskAssetId?: string;
  /** Pixel output size; never derived from the canvas millimetres. */
  outputSize?: AiOutputSize;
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

export type AiCandidateExecution = 'provider' | 'local';

export type AiCandidateEditSpec = {
  preset?: 'remove-background' | 'cutout';
  tolerance?: number;
  cleanup?: 'edge-background';
};

export type AiCandidate = {
  id: string;
  sessionId: string;
  projectId: string;
  turnId?: string;
  parentCandidateId?: string;
  baseAssetId?: string;
  execution?: AiCandidateExecution;
  editSpec?: AiCandidateEditSpec;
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

export type AiTurnStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export type AiTurn = {
  id: string;
  sessionId: string;
  projectId: string;
  index: number;
  intent: AiIntent;
  /** What the user typed this turn. */
  instruction: string;
  baseCandidateId?: string;
  baseAssetId?: string;
  referenceAssetIds: string[];
  maskAssetId?: string;
  candidateIds: string[];
  status: AiTurnStatus;
  createdAt: string;
  completedAt?: string;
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
  turns?: AiTurn[];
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
const INTENTS: readonly AiIntent[] = [...MODES, 'remove-background', 'cutout'];
const STATUSES: readonly AiCandidateStatus[] = ['queued', 'generating', 'completed', 'failed', 'cancelled', 'adopted'];
const TURN_STATUSES: readonly AiTurnStatus[] = ['queued', 'running', 'completed', 'failed', 'cancelled'];
const OUTPUT_TYPES: readonly AiOutputType[] = ['raster', 'svg', 'unknown'];

export function intentToMode(intent: AiIntent): AiGenerationMode {
  if (intent === 'remove-background' || intent === 'cutout') return 'image-edit';
  return intent;
}

export function isAiIntent(value: unknown): value is AiIntent {
  return typeof value === 'string' && (INTENTS as readonly string[]).includes(value);
}

export function intentLabel(intent: AiIntent): string {
  switch (intent) {
    case 'text-to-image':
      return '文生图';
    case 'image-to-image':
      return '图生图';
    case 'image-edit':
      return '指令修图';
    case 'remove-background':
      return '去背景';
    case 'cutout':
      return 'AI 抠图';
    case 'text-to-svg':
      return '文生矢量';
    case 'image-to-svg':
      return '图生矢量';
    default:
      return intent;
  }
}

export function intentRequiresBase(intent: AiIntent): boolean {
  return intent === 'image-to-image' || intent === 'image-edit' || intent === 'image-to-svg' || intent === 'remove-background' || intent === 'cutout';
}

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
    intent: snapshot.intent,
    mode: snapshot.mode,
    instruction: snapshot.instruction?.trim() ?? '',
    baseAssetId: snapshot.baseAssetId ?? '',
    referenceAssetIds: [...snapshot.referenceAssetIds],
    maskAssetId: snapshot.maskAssetId ?? '',
    outputSize: snapshot.outputSize ? { ...snapshot.outputSize } : null,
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

export type NormalizeAiRequestSnapshotInput = Partial<AiRequestSnapshot> & {
  prompt: string;
  providerId: string;
  modelId: string;
  intent?: AiIntent;
  mode?: AiGenerationMode;
};

export function normalizeAiRequestSnapshot(input: NormalizeAiRequestSnapshotInput): AiRequestSnapshot {
  const referenceAssetIds = Array.isArray(input.referenceAssetIds)
    ? [...new Set(input.referenceAssetIds.filter((id): id is string => typeof id === 'string' && id.length > 0))]
    : [];
  const rawIntent: AiIntent = input.intent && isAiIntent(input.intent)
    ? input.intent
    : input.mode && (MODES as readonly string[]).includes(input.mode)
      ? input.mode
      : 'text-to-image';
  const mode = input.mode && (MODES as readonly string[]).includes(input.mode) ? input.mode : intentToMode(rawIntent);
  const snapshot: AiRequestSnapshot = {
    prompt: input.prompt,
    intent: rawIntent,
    mode,
    referenceAssetIds,
    providerId: input.providerId,
    modelId: input.modelId,
    providerParameters: sanitizeProviderParameters(input.providerParameters),
  };
  if (typeof input.instruction === 'string' && input.instruction.trim()) snapshot.instruction = input.instruction.trim();
  if (typeof input.baseAssetId === 'string' && input.baseAssetId.trim()) snapshot.baseAssetId = input.baseAssetId.trim();
  if (typeof input.maskAssetId === 'string' && input.maskAssetId.trim()) snapshot.maskAssetId = input.maskAssetId.trim();
  if (input.outputSize && Number.isFinite(input.outputSize.widthPx) && Number.isFinite(input.outputSize.heightPx)) {
    const widthPx = Math.max(1, Math.round(input.outputSize.widthPx));
    const heightPx = Math.max(1, Math.round(input.outputSize.heightPx));
    snapshot.outputSize = { widthPx, heightPx };
  }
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
  requestSnapshot: AiRequestSnapshot | NormalizeAiRequestSnapshotInput;
  parentCandidateId?: string;
  turnId?: string;
  baseAssetId?: string;
  execution?: AiCandidateExecution;
  editSpec?: AiCandidateEditSpec;
  status?: AiCandidateStatus;
  now?: string;
  id?: string;
  variation?: number;
}): AiCandidate {
  const now = input.now ?? new Date().toISOString();
  const snapshot = normalizeAiRequestSnapshot(input.requestSnapshot);
  const outputType: AiOutputType =
    snapshot.intent === 'text-to-svg' || snapshot.intent === 'image-to-svg' ? 'svg' : 'raster';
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
  if (input.turnId) candidate.turnId = input.turnId;
  if (input.parentCandidateId) candidate.parentCandidateId = input.parentCandidateId;
  if (input.baseAssetId ?? snapshot.baseAssetId) candidate.baseAssetId = input.baseAssetId ?? snapshot.baseAssetId;
  if (input.execution) candidate.execution = input.execution;
  if (input.editSpec) candidate.editSpec = { ...input.editSpec };
  if (snapshot.negativePrompt) candidate.negativePrompt = snapshot.negativePrompt;
  return candidate;
}

export function createAiTurnRecord(input: {
  sessionId: string;
  projectId: string;
  index: number;
  intent: AiIntent;
  instruction: string;
  baseCandidateId?: string;
  baseAssetId?: string;
  referenceAssetIds?: string[];
  maskAssetId?: string;
  candidateIds?: string[];
  status?: AiTurnStatus;
  now?: string;
  id?: string;
}): AiTurn {
  const now = input.now ?? new Date().toISOString();
  const turn: AiTurn = {
    id: input.id ?? newId('ait'),
    sessionId: input.sessionId,
    projectId: input.projectId,
    index: input.index,
    intent: input.intent,
    instruction: input.instruction.trim(),
    referenceAssetIds: [...new Set(input.referenceAssetIds ?? [])],
    candidateIds: [...(input.candidateIds ?? [])],
    status: input.status ?? 'queued',
    createdAt: now,
  };
  if (input.baseCandidateId) turn.baseCandidateId = input.baseCandidateId;
  if (input.baseAssetId) turn.baseAssetId = input.baseAssetId;
  if (input.maskAssetId) turn.maskAssetId = input.maskAssetId;
  return turn;
}

export function emptyAiWorkspace(): AiWorkspaceState {
  return { schemaVersion: AI_WORKSPACE_SCHEMA_VERSION, sessions: [], turns: [], candidates: [] };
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
  const turns = (workspace.turns ?? []).map((turn) => {
    if (turn.status !== 'queued' && turn.status !== 'running') return turn;
    return { ...turn, status: 'failed' as const, completedAt: now };
  });
  return {
    interruptedIds,
    workspace: {
      ...workspace,
      turns,
      candidates,
      sessions: workspace.sessions.map((session) =>
        session.candidateIds.some((id) => touched.has(id)) ? { ...session, updatedAt: now } : session,
      ),
    },
  };
}

function validateBaseWorkspace(raw: Record<string, unknown>, allowLegacyMode: boolean, add: (code: string, message: string) => void): {
  sessions: AiSession[];
  candidates: AiCandidate[];
  sessionIds: Set<string>;
  candidateIds: Set<string>;
} | null {
  if (!Array.isArray(raw.sessions)) add('invalid-sessions', 'AI workspace sessions must be an array.');
  if (!Array.isArray(raw.candidates)) add('invalid-candidates', 'AI workspace candidates must be an array.');
  if (!Array.isArray(raw.sessions) || !Array.isArray(raw.candidates)) return null;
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
    const snapshot = item.requestSnapshot;
    if (!isRecord(snapshot) || typeof snapshot.prompt !== 'string') {
      add('invalid-request-snapshot', `AI candidate ${item.id} is missing requestSnapshot.`);
    } else {
      const hasIntent = typeof snapshot.intent === 'string' && isAiIntent(snapshot.intent);
      const hasMode = allowLegacyMode && typeof snapshot.mode === 'string' && (MODES as readonly string[]).includes(snapshot.mode);
      if (!hasIntent && !hasMode) add('invalid-intent', `AI candidate ${item.id} has invalid intent.`);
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
  return { sessions, candidates, sessionIds, candidateIds };
}

/** Migrate a v1 workspace to v2 in memory. IDs and assets are preserved. */
export function migrateAiWorkspaceToV2(raw: unknown): { ok: true; workspace: AiWorkspaceState } | { ok: false; issues: AiWorkspaceValidationIssue[] } {
  const issues: AiWorkspaceValidationIssue[] = [];
  const add = (code: string, message: string): void => {
    issues.push({ code, message });
  };
  if (!isRecord(raw)) return { ok: false, issues: [{ code: 'invalid-workspace', message: 'AI workspace is not an object.' }] };
  const base = validateBaseWorkspace(raw, true, add);
  if (issues.length > 0 || !base) return { ok: false, issues };
  const turns: AiTurn[] = [];
  const candidates: AiCandidate[] = base.candidates.map((candidate) => {
    const snapshot = normalizeAiRequestSnapshot({
      ...candidate.requestSnapshot,
      intent: isAiIntent(candidate.requestSnapshot.intent) ? candidate.requestSnapshot.intent : candidate.requestSnapshot.mode,
      mode: candidate.requestSnapshot.mode,
    });
    const references = [...snapshot.referenceAssetIds];
    let baseAssetId = snapshot.baseAssetId;
    if (!baseAssetId && intentRequiresBase(snapshot.intent) && references.length > 0) {
      baseAssetId = references.shift();
    }
    const normalizedSnapshot = normalizeAiRequestSnapshot({ ...snapshot, baseAssetId, referenceAssetIds: references });
    const turn = createAiTurnRecord({
      id: newId('ait'),
      sessionId: candidate.sessionId,
      projectId: candidate.projectId,
      index: turns.filter((item) => item.sessionId === candidate.sessionId).length,
      intent: normalizedSnapshot.intent,
      instruction: candidate.prompt,
      baseCandidateId: candidate.parentCandidateId,
      baseAssetId,
      referenceAssetIds: references,
      candidateIds: [candidate.id],
      status:
        candidate.status === 'queued' || candidate.status === 'generating'
          ? 'running'
          : candidate.status === 'completed' || candidate.status === 'adopted'
            ? 'completed'
            : candidate.status === 'cancelled'
              ? 'cancelled'
              : 'failed',
      now: candidate.createdAt,
    });
    turns.push(turn);
    return {
      ...candidate,
      turnId: turn.id,
      baseAssetId,
      execution: candidate.execution ?? 'provider',
      requestSnapshot: normalizedSnapshot,
    };
  });
  const workspace: AiWorkspaceState = {
    schemaVersion: AI_WORKSPACE_SCHEMA_VERSION,
    sessions: base.sessions,
    turns,
    candidates,
  };
  if (typeof raw.activeSessionId === 'string') workspace.activeSessionId = raw.activeSessionId;
  return { ok: true, workspace };
}

export function validateAiWorkspaceState(raw: unknown): { ok: true; workspace: AiWorkspaceState } | { ok: false; issues: AiWorkspaceValidationIssue[] } {
  if (!isRecord(raw)) return { ok: false, issues: [{ code: 'invalid-workspace', message: 'AI workspace is not an object.' }] };
  if (raw.schemaVersion === AI_LEGACY_WORKSPACE_SCHEMA_VERSION) return migrateAiWorkspaceToV2(raw);
  if (raw.schemaVersion !== AI_WORKSPACE_SCHEMA_VERSION) {
    return { ok: false, issues: [{ code: 'unsupported-schema', message: `AI workspace schemaVersion ${String(raw.schemaVersion)} is unsupported.` }] };
  }
  const issues: AiWorkspaceValidationIssue[] = [];
  const add = (code: string, message: string): void => {
    issues.push({ code, message });
  };
  const base = validateBaseWorkspace(raw, false, add);
  if (issues.length > 0 || !base) return { ok: false, issues };
  const turns: AiTurn[] = [];
  const turnIds = new Set<string>();
  if (raw.turns !== undefined && !Array.isArray(raw.turns)) add('invalid-turns', 'AI workspace turns must be an array.');
  for (const item of (Array.isArray(raw.turns) ? raw.turns : []) as unknown[]) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.sessionId !== 'string' || typeof item.projectId !== 'string') {
      add('invalid-turn', 'AI turn is missing id/sessionId/projectId.');
      continue;
    }
    if (turnIds.has(item.id)) add('duplicate-turn', `Duplicate AI turn id ${item.id}.`);
    turnIds.add(item.id);
    if (!base.sessionIds.has(item.sessionId)) add('orphan-turn', `AI turn ${item.id} references missing session ${item.sessionId}.`);
    if (typeof item.status !== 'string' || !(TURN_STATUSES as readonly string[]).includes(item.status)) {
      add('invalid-turn-status', `AI turn ${item.id} has invalid status.`);
    }
    if (typeof item.intent !== 'string' || !isAiIntent(item.intent)) add('invalid-turn-intent', `AI turn ${item.id} has invalid intent.`);
    if (!Array.isArray(item.candidateIds) || item.candidateIds.some((id) => typeof id !== 'string' || !base.candidateIds.has(id))) {
      add('invalid-turn-candidates', `AI turn ${item.id} references missing candidates.`);
    }
    turns.push(item as unknown as AiTurn);
  }
  const candidates = base.candidates.map((candidate) => {
    const snapshot = candidate.requestSnapshot;
    const normalized = normalizeAiRequestSnapshot({
      ...snapshot,
      intent: isAiIntent(snapshot.intent) ? snapshot.intent : snapshot.mode,
      mode: snapshot.mode,
    });
    if (candidate.turnId && !turnIds.has(candidate.turnId)) add('orphan-turn-candidate', `AI candidate ${candidate.id} references missing turn ${candidate.turnId}.`);
    return { ...candidate, requestSnapshot: normalized };
  });
  if (issues.length > 0) return { ok: false, issues };
  const workspace: AiWorkspaceState = {
    schemaVersion: AI_WORKSPACE_SCHEMA_VERSION,
    sessions: base.sessions,
    turns,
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
