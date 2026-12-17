import type { AiGenerationMode } from '@aemb/core';

export type AiDraftState = {
  prompt: string;
  negativePrompt: string;
  style: string;
  count: number;
  maxColors: number;
  seed?: number;
  providerId?: string;
  mode?: AiGenerationMode;
};

export function createInitialAiDraft(): AiDraftState {
  return { prompt: '', negativePrompt: '', style: '', count: 3, maxColors: 6 };
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(min, Math.min(max, Math.round(numeric)));
}

/** AI input draft survives overlay/mode switches, but is reset on project lifecycle changes. */
export function patchAiDraft(state: AiDraftState, patch: Partial<AiDraftState>): AiDraftState {
  const next: AiDraftState = {
    prompt: patch.prompt !== undefined ? patch.prompt : state.prompt,
    negativePrompt: patch.negativePrompt !== undefined ? patch.negativePrompt : state.negativePrompt,
    style: patch.style !== undefined ? patch.style : state.style,
    count: patch.count !== undefined ? clampInt(patch.count, 1, 4, state.count) : state.count,
    maxColors: patch.maxColors !== undefined ? clampInt(patch.maxColors, 3, 8, state.maxColors) : state.maxColors,
  };
  if (patch.seed !== undefined) next.seed = Number.isFinite(patch.seed) ? Math.trunc(patch.seed) : undefined;
  else if (state.seed !== undefined) next.seed = state.seed;
  if ('providerId' in patch) next.providerId = patch.providerId || undefined;
  else if (state.providerId !== undefined) next.providerId = state.providerId;
  if ('mode' in patch) next.mode = patch.mode;
  else if (state.mode !== undefined) next.mode = state.mode;
  return next;
}

export function clearAiDraft(): AiDraftState {
  return createInitialAiDraft();
}
