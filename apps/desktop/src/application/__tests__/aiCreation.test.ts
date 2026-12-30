import { describe, expect, it } from 'vitest';
import { createEmptyProject, type StitchKind } from '@aemb/core';
import { AiCandidateService } from '../AiCandidateService';
import { AiSessionService } from '../AiSessionService';
import { AiJobCoordinator, type AiJobSnapshot } from '../AiJobCoordinator';
import { aiHistory, previewCounts, runningBatch } from '../../state/aiCreation';

const projectForTest = () => createEmptyProject({
  id: 'ai-test', name: '创作预览', appVersion: '0.2.0', widthMm: 120, heightMm: 120,
});
const input = { prompt: '花', providerId: 'test', modelId: 'test-image', count: 1 };

describe('AI creation feedback', () => {
  it('numbers legacy and grouped versions once, within their own conversation', () => {
    const project = projectForTest();
    const first = AiCandidateService.createCandidates(project, input);
    project.aiWorkspace!.turns = [];
    AiCandidateService.createCandidates(project, input);
    const latest = AiCandidateService.createCandidates(project, { ...input, sessionId: first.session.id, count: 2 });
    const history = aiHistory(project);
    expect(history.turns.map(turn => turn.versions.map(row => row.number))).toEqual([[2, 3], [1]]);
    expect(history.version(latest.candidates[1].id)).toBe(3);
    expect(project.aiWorkspace!.turns).toHaveLength(2);
  });

  it('keeps the original totals after finished jobs leave the queue and the user switches conversations', () => {
    const project = projectForTest();
    const { session, candidates } = AiCandidateService.createCandidates(project, { ...input, count: 4 });
    candidates[0].status = 'completed';
    candidates[1].status = 'failed';
    candidates[2].status = 'generating';
    AiSessionService.createSession(project, '其他对话');
    const job: AiJobSnapshot = {
      id: 'test', sessionId: session.id, candidateId: candidates[2].id, requestDigest: 'test',
      projectId: project.manifest.id, providerId: input.providerId, modelId: input.modelId,
      status: 'running', supportsCancellation: true, createdAt: new Date().toISOString(),
    };
    expect(runningBatch(project, [job])).toMatchObject({ total: 4, finished: 2, failed: 1, sessionId: session.id });
    expect(runningBatch(project, [{ ...job, projectId: 'old' }])).toBeUndefined();
    expect(runningBatch(project, [])).toBeUndefined();
  });

  it('counts only normal stitches and distinct threads that sew, even when a color repeats', () => {
    const commands: StitchKind[] = ['jump', 'normal', 'trim', 'color-change', 'stop', 'normal', 'normal', 'end'];
    const result = previewCounts({
      stitches: commands.map(kind => ({ x: 0, y: 0, kind })),
      colorBlocks: ['red', 'unused', 'green', 'red'].map((threadColorId, index) => ({
        index, threadColorId, startStitch: index * 2, endStitch: index * 2 + 1, stitchCount: 2,
      })),
    });
    expect(result).toEqual({ needles: 3, colors: 2, trims: 1, changes: 1 });
  });

  it.each([['final', false], ['retry', true]] as const)('preserves %s HTTP errors across Electron IPC', async (flag, retryable) => {
    const result = await new AiJobCoordinator().submit({
      projectId: 'test', sessionId: 's', candidateId: 'a', requestDigest: 'test',
      providerId: input.providerId, modelId: input.modelId, supportsCancellation: true,
      run: async () => { throw Error("Error invoking remote method 'ai:generate': Error: [http-error:" + flag + "] 请求未完成"); },
    });
    expect(result.error).toEqual({ code: 'http-error', message: '请求未完成', retryable });
  });
});
