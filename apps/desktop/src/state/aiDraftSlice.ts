export type AiDraftState = {
  prompt: string;
  style: string;
  count: number;
  maxColors: number;
};

export function createInitialAiDraft(): AiDraftState {
  return { prompt: '', style: '', count: 3, maxColors: 6 };
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(min, Math.min(max, Math.round(numeric)));
}

/** AI input draft survives overlay/mode switches, but is reset on project lifecycle changes. */
export function patchAiDraft(state: AiDraftState, patch: Partial<AiDraftState>): AiDraftState {
  return {
    prompt: patch.prompt !== undefined ? patch.prompt : state.prompt,
    style: patch.style !== undefined ? patch.style : state.style,
    count: patch.count !== undefined ? clampInt(patch.count, 1, 4, state.count) : state.count,
    maxColors: patch.maxColors !== undefined ? clampInt(patch.maxColors, 3, 8, state.maxColors) : state.maxColors,
  };
}

export function clearAiDraft(): AiDraftState {
  return createInitialAiDraft();
}
