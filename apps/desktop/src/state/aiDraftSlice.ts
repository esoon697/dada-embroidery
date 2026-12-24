import type { AiGenerationMode, AiIntent } from '@aemb/core';
import { DEFAULT_TRACE_OPTIONS } from './artworkTypes';
import type { ImageTraceOptions } from '../shared/contracts';

export type AiDraftState = {
  prompt: string;
  instruction: string;
  negativePrompt: string;
  style: string;
  count: number;
  maxColors: number;
  seed?: number;
  providerId?: string;
  /** Legacy mode kept for older callers; new UI uses intent. */
  mode?: AiGenerationMode;
  /** Current edit tab when a base image is attached. */
  editTab: 'image-to-image' | 'image-edit';
  /** Optional explicit intent override (e.g. remove-background/cutout). */
  intent?: AiIntent;
  ratio: string;
  baseCandidateId?: string;
  baseAssetId?: string;
  traceOptions: ImageTraceOptions;
};

export function createInitialAiDraft(): AiDraftState {
  return {
    prompt: '',
    instruction: '',
    negativePrompt: '',
    style: '',
    count: 2,
    maxColors: 6,
    editTab: 'image-edit',
    ratio: '1:1',
    traceOptions: { ...DEFAULT_TRACE_OPTIONS },
  };
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(min, Math.min(max, Math.round(numeric)));
}

/** AI input draft survives overlay/mode switches, but is reset on project lifecycle changes. */
export function patchAiDraft(state: AiDraftState, patch: Partial<AiDraftState>): AiDraftState {
  const next: AiDraftState = {
    ...state,
    prompt: patch.prompt !== undefined ? patch.prompt : state.prompt,
    instruction: patch.instruction !== undefined ? patch.instruction : state.instruction,
    negativePrompt: patch.negativePrompt !== undefined ? patch.negativePrompt : state.negativePrompt,
    style: patch.style !== undefined ? patch.style : state.style,
    count: patch.count !== undefined ? clampInt(patch.count, 1, 4, state.count) : state.count,
    maxColors: patch.maxColors !== undefined ? clampInt(patch.maxColors, 2, 24, state.maxColors) : state.maxColors,
    editTab: patch.editTab ?? state.editTab,
    ratio: patch.ratio ?? state.ratio,
    traceOptions: patch.traceOptions ? { ...patch.traceOptions } : state.traceOptions,
  };
  if (patch.seed !== undefined) next.seed = Number.isFinite(patch.seed) ? Math.trunc(patch.seed) : undefined;
  else if (state.seed !== undefined) next.seed = state.seed;
  if ('providerId' in patch) next.providerId = patch.providerId || undefined;
  else if (state.providerId !== undefined) next.providerId = state.providerId;
  if ('mode' in patch) next.mode = patch.mode;
  else if (state.mode !== undefined) next.mode = state.mode;
  if ('intent' in patch) next.intent = patch.intent;
  else if (state.intent !== undefined) next.intent = state.intent;
  if ('baseCandidateId' in patch) next.baseCandidateId = patch.baseCandidateId || undefined;
  else if (state.baseCandidateId !== undefined) next.baseCandidateId = state.baseCandidateId;
  if ('baseAssetId' in patch) next.baseAssetId = patch.baseAssetId || undefined;
  else if (state.baseAssetId !== undefined) next.baseAssetId = state.baseAssetId;
  return next;
}

export function clearAiDraft(): AiDraftState {
  return createInitialAiDraft();
}
