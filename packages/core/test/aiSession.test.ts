import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import {
  AI_WORKSPACE_SCHEMA_VERSION,
  PROJECT_ENTRY,
  buildProjectFiles,
  createAiCandidateRecord,
  createAiSessionRecord,
  createAsset,
  createEmptyProject,
  decodeProject,
  encodeProject,
  interruptPendingAiCandidates,
  normalizeAiRequestSnapshot,
  refreshManifest,
  validateAiWorkspaceState,
  type AiWorkspaceState,
} from '../src/index.js';

function workspaceWithCandidate(status: 'queued' | 'completed'): AiWorkspaceState {
  const session = createAiSessionRecord({ projectId: 'prj_ai', title: '测试会话', id: 'ais_test', now: '2026-01-01T00:00:00.000Z' });
  const candidate = createAiCandidateRecord({
    id: 'aic_test',
    sessionId: session.id,
    projectId: 'prj_ai',
    requestSnapshot: {
      prompt: '玫瑰',
      mode: 'text-to-svg',
      referenceAssetIds: [],
      providerId: 'synthetic',
      modelId: 'local-motif-v1',
      providerParameters: { apiKey: 'should-not-persist', temperature: 0.7 },
    },
    status,
    now: '2026-01-01T00:00:01.000Z',
  });
  session.candidateIds = [candidate.id];
  session.activeCandidateId = candidate.id;
  return { schemaVersion: AI_WORKSPACE_SCHEMA_VERSION, sessions: [session], candidates: [candidate], activeSessionId: session.id };
}

describe('Phase 4 AI session/candidate model', () => {
  it('strips secret-like provider parameters and keeps request digests stable', () => {
    const snapshot = normalizeAiRequestSnapshot({
      prompt: ' 玫瑰 ',
      mode: 'text-to-svg',
      referenceAssetIds: ['a1', 'a1', 'a2'],
      providerId: 'p',
      modelId: 'm',
      providerParameters: { apiKey: 'secret', nested: { authorization: 'Bearer x', steps: 20 } },
    });
    expect(snapshot.referenceAssetIds).toEqual(['a1', 'a2']);
    expect(snapshot.providerParameters).toEqual({ nested: { steps: 20 } });
    expect(JSON.stringify(snapshot)).not.toContain('secret');
    expect(JSON.stringify(snapshot)).not.toContain('Bearer');
  });

  it('marks queued/generating candidates interrupted instead of resuming them', () => {
    const workspace = workspaceWithCandidate('queued');
    const result = interruptPendingAiCandidates(workspace, '2026-01-02T00:00:00.000Z');
    expect(result.interruptedIds).toEqual(['aic_test']);
    expect(result.workspace.candidates[0]!.status).toBe('failed');
    expect(result.workspace.candidates[0]!.error?.code).toBe('interrupted');
    expect(result.workspace.candidates[0]!.error?.retryable).toBe(true);
  });

  it('validates workspace structure and rejects orphan candidates', () => {
    const workspace = workspaceWithCandidate('completed');
    expect(validateAiWorkspaceState(workspace).ok).toBe(true);
    const orphan = {
      ...workspace,
      candidates: [{ ...workspace.candidates[0]!, sessionId: 'missing' }],
    };
    const result = validateAiWorkspaceState(orphan);
    expect(result.ok).toBe(false);
  });
});

describe('Phase 4 AI project persistence', () => {
  function projectWithAi(status: 'queued' | 'completed') {
    const project = createEmptyProject({ id: 'prj_ai', name: 'AI', appVersion: '0.2.0', widthMm: 120, heightMm: 120 });
    project.aiWorkspace = workspaceWithCandidate(status);
    const asset = createAsset({
      kind: 'ai-image',
      mime: 'image/svg+xml',
      dataBase64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>', 'utf8').toString('base64'),
      widthPx: 200,
      heightPx: 200,
      fileName: 'ai.svg',
      provenance: { role: 'ai-output', providerId: 'synthetic' },
    });
    project.design.assets[asset.id] = asset;
    project.aiWorkspace.candidates[0]!.outputAssetIds = [asset.id];
    project.aiWorkspace.candidates[0]!.outputType = 'svg';
    return refreshManifest(project);
  }

  it('round-trips AI sessions/candidates/assets and marks interrupted jobs failed', () => {
    const project = projectWithAi('queued');
    const bytes = encodeProject(project);
    const loaded = decodeProject(bytes);
    expect(loaded.files).toContain(PROJECT_ENTRY.aiSessions);
    expect(loaded.project.aiWorkspace?.sessions).toHaveLength(1);
    expect(loaded.project.aiWorkspace?.candidates).toHaveLength(1);
    expect(loaded.project.aiWorkspace?.candidates[0]!.status).toBe('failed');
    expect(loaded.project.aiWorkspace?.candidates[0]!.error?.code).toBe('interrupted');
    expect(loaded.warnings.some((warning) => warning.code === 'ai-jobs-interrupted')).toBe(true);
    expect(Object.keys(loaded.project.design.assets)).toHaveLength(1);
    expect(loaded.project.manifest.aiSessionCount).toBe(1);
    expect(loaded.project.manifest.aiCandidateCount).toBe(1);
  });

  it('keeps completed candidates completed after reload', () => {
    const loaded = decodeProject(encodeProject(projectWithAi('completed')));
    expect(loaded.project.aiWorkspace?.candidates[0]!.status).toBe('completed');
    expect(loaded.warnings.some((warning) => warning.code === 'ai-jobs-interrupted')).toBe(false);
  });

  it('keeps old projects without ai-sessions.json compatible', () => {
    const project = createEmptyProject({ id: 'prj_old', name: 'Old', appVersion: '0.2.0', widthMm: 120, heightMm: 120 });
    const loaded = decodeProject(encodeProject(project));
    expect(loaded.project.aiWorkspace).toBeUndefined();
    expect(loaded.files).not.toContain(PROJECT_ENTRY.aiSessions);
  });

  it('rejects unsupported future ai-sessions schema', () => {
    const files = buildProjectFiles(projectWithAi('completed'));
    const parsed = JSON.parse(new TextDecoder().decode(files[PROJECT_ENTRY.aiSessions]!)) as { schemaVersion: number };
    parsed.schemaVersion = 99;
    const future = zipSync({ ...files, [PROJECT_ENTRY.aiSessions]: strToU8(JSON.stringify(parsed)) });
    expect(() => decodeProject(future)).toThrow(/ai-sessions\.json schemaVersion 99 is unsupported/);
  });
});
