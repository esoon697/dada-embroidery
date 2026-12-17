export type NoticeKind = 'info' | 'success' | 'warn' | 'error';
export type Notice = { id: number; kind: NoticeKind; text: string };

export type UiState = {
  notice: Notice | null;
  recoveryOffer: unknown | null;
  closePromptOpen: boolean;
  focusedStitchIndex: number | null;
};

export function createInitialUiState(): UiState {
  return {
    notice: null,
    recoveryOffer: null,
    closePromptOpen: false,
    focusedStitchIndex: null,
  };
}

export function clampStitchFocus(index: number | null, total: number): number | null {
  if (index === null || !Number.isFinite(index)) return null;
  if (total <= 0) return null;
  return Math.max(0, Math.min(total - 1, Math.trunc(index)));
}
