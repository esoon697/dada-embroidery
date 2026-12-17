import { useCallback } from 'react';
import { createAsset, newId } from '@aemb/core';
import { candidateDigestOf } from '../../application/index';
import {
  aiPreviewDataUrl,
  newArtworkCandidateId,
  newArtworkSourceId,
  type AiMessage,
  type ArtworkCandidate,
  type ArtworkSource,
} from '../artworkTypes';
import { errorText } from '../workspaceHelpers';
import type { WorkspaceControllerContext } from '../workspaceControllerContext';
import type { AiCandidate, AiDraftState } from '../workspaceController';

export type AiControllerDeps = {
  /** Artwork controller owns artworkSources/activeSourceId and registers AI candidates. */
  addSources(sources: ArtworkSource[], activateFirst?: boolean): void;
};

/**
 * AI domain controller.
 * Owns: aiDraft, aiCandidates, aiSelected, aiBusy, aiMessages and AI generation.
 * Candidate artwork source registration is delegated to ArtworkController via deps.
 */
export function useAiController(ctx: WorkspaceControllerContext, deps: AiControllerDeps) {
  const { stateRef, setState, ports, notify } = ctx;
  const addSources = deps.addSources;

  const setAiPrompt = useCallback((prompt: string) => {
    setState((prev) => ({ ...prev, aiDraft: { ...prev.aiDraft, prompt } }));
  }, [setState]);

  const updateAiDraft = useCallback((patch: Partial<AiDraftState>) => {
    setState((prev) => ({
      ...prev,
      aiDraft: { ...prev.aiDraft, ...patch },
    }));
  }, [setState]);

  const appendAiMessage = useCallback((message: AiMessage) => {
    setState((prev) => ({ ...prev, aiMessages: [...prev.aiMessages, message].slice(-60) }));
  }, [setState]);

  const generateAi = useCallback(
    async (prompt: string, options: { style?: string; count?: number; maxColors?: number } = {}) => {
      const current = stateRef.current;
      const draft = current.aiDraft;
      const resolvedPrompt = prompt.trim() || draft.prompt.trim();
      if (!resolvedPrompt) {
        notify('warn', '请先描述想要的设计。');
        return;
      }
      const style = (options.style ?? draft.style).trim();
      const count = Math.max(1, Math.min(4, Math.round(options.count ?? draft.count ?? 3)));
      const maxColors = Math.max(3, Math.min(8, Math.round(options.maxColors ?? draft.maxColors ?? 6)));
      const userMessage: AiMessage = {
        id: newId('msg'),
        role: 'user',
        text: resolvedPrompt,
        createdAt: new Date().toISOString(),
      };
      setState((prev) => ({
        ...prev,
        aiDraft: { prompt: resolvedPrompt, style, count, maxColors },
        aiBusy: true,
        aiCandidates: [],
        aiSelected: 0,
        aiMessages: [...prev.aiMessages, userMessage].slice(-60),
        shell: { ...prev.shell, workspace: 'artwork', overlay: null },
      }));
      try {
        const generated = await ports.ai.generateCandidates({
          request: {
            prompt: resolvedPrompt,
            style: style || undefined,
            canvas: { widthMm: current.project.design.canvas.widthMm, heightMm: current.project.design.canvas.heightMm },
            maxColors,
            locale: 'zh-CN',
          },
          count,
        });
        const now = new Date().toISOString();
        const newSources: ArtworkSource[] = generated.map((item) => {
          const sourceId = newArtworkSourceId();
          const result = item.result;
          const svgBase64 = window.btoa(unescape(encodeURIComponent(result.svg)));
          const asset = createAsset({
            kind: 'ai-image',
            mime: 'image/svg+xml',
            dataBase64: svgBase64,
            widthPx: 200,
            heightPx: 200,
            provenance: {
              provider: result.provenance.provider,
              model: result.provenance.model,
              promptHash: result.provenance.promptHash,
              variation: String(item.variation),
              synthetic: String(result.provenance.synthetic),
            },
          });
          const objects = item.objects.map((object, index) => ({
            ...object,
            sourceRef: {
              kind: 'ai' as const,
              assetId: asset.id,
              versionId: `${result.provenance.promptHash}-v${item.variation}`,
              promptHash: result.provenance.promptHash,
              variation: item.variation,
              artworkSourceId: sourceId,
              regionKey: `region_${index}`,
            },
          }));
          const palette = result.palette.length > 0 ? result.palette : [...new Set(objects.map((object) => object.fillColor.toUpperCase()))];
          const candidate: ArtworkCandidate = {
            id: newArtworkCandidateId(),
            kind: 'ai-svg',
            objects,
            palette,
            warnings: item.warnings,
            digest: candidateDigestOf(objects, `${result.provenance.promptHash}:${item.variation}`),
            createdAt: now,
            asset,
            previewSvg: result.svg,
            previewDataUrl: aiPreviewDataUrl(result.svg),
            providerLabel: result.provenance.synthetic ? '本地离线演示' : result.provenance.model,
            synthetic: result.provenance.synthetic,
          };
          return {
            id: sourceId,
            name: `AI 方案 ${item.variation + 1} · ${resolvedPrompt.slice(0, 16)}`,
            kind: 'ai',
            role: 'production',
            status: 'ready',
            createdAt: now,
            updatedAt: now,
            sourceRevisionId: `${sourceId}_r0`,
            candidate,
            adopted: null,
            prompt: resolvedPrompt,
            style,
            promptHash: result.provenance.promptHash,
            provider: result.provenance.provider,
            model: result.provenance.model,
            synthetic: result.provenance.synthetic,
          };
        });
        const legacyCandidates: AiCandidate[] = generated.map((candidate, index) => ({
          id: `${candidate.result.provenance.promptHash}-${candidate.variation}-${Date.now()}-${index}`,
          prompt: resolvedPrompt,
          style,
          variation: candidate.variation,
          result: candidate.result,
          objects: candidate.objects,
        }));
        const modelLabel = generated[0]?.result.provenance.synthetic
          ? '本地离线演示'
          : generated[0]?.result.provenance.model ?? 'AI';
        const assistantMessage: AiMessage = {
          id: newId('msg'),
          role: 'assistant',
          text: `已生成 ${newSources.length} 个候选（${modelLabel}）。点选缩略图可预览与采用；继续输入修改要求会生成新的候选分支。`,
          createdAt: now,
          sourceIds: newSources.map((source) => source.id),
        };
        addSources(newSources, true);
        setState((prev) => ({
          ...prev,
          aiBusy: false,
          aiCandidates: legacyCandidates,
          aiSelected: 0,
          aiMessages: [...prev.aiMessages, assistantMessage].slice(-60),
        }));
        notify(
          'success',
          `AI 已生成 ${newSources.length} 个候选（${modelLabel}）。候选先作为素材预览，确认后点“采用到图案…”。`,
        );
      } catch (error) {
        const text = errorText(error);
        const cancelled = /cancel/i.test(text);
        const assistantMessage: AiMessage = {
          id: newId('msg'),
          role: cancelled ? 'assistant' : 'error',
          text: cancelled ? '已取消本次生成。' : `生成失败：${text}`,
          createdAt: new Date().toISOString(),
        };
        setState((prev) => ({
          ...prev,
          aiBusy: false,
          aiMessages: [...prev.aiMessages, assistantMessage].slice(-60),
        }));
        if (cancelled) notify('info', '已取消 AI 生成。');
        else notify('error', `AI 生成失败：${text}`);
      }
    },
    [addSources, notify, ports, setState, stateRef],
  );

  const cancelAi = useCallback(async () => {
    try {
      await ports.ai.cancel();
      notify('info', '已请求取消 AI 生成。');
    } catch (error) {
      notify('warn', `取消 AI 生成失败：${errorText(error)}`);
    }
  }, [notify, ports]);

  return { setAiPrompt, updateAiDraft, appendAiMessage, generateAi, cancelAi };
}
