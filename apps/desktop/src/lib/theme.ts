export type Theme = 'system' | 'light' | 'dark';
const storageKey = 'dadastitch.theme';

export function currentTheme(): Theme {
  const value = typeof document === 'undefined' ? undefined : document.documentElement.dataset.appearance;
  return value === 'light' || value === 'dark' ? value : 'system';
}

function applyTheme(value: Theme) {
  const root = document.documentElement;
  root.dataset.appearance = value;
  root.dataset.theme = value === 'system'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : value;
}

export function chooseTheme(value: Theme) {
  applyTheme(value);
  try { localStorage.setItem(storageKey, value); } catch { /* Session-only when storage is disabled. */ }
}

export function initializeTheme() {
  let saved: string | null = null;
  try { saved = localStorage.getItem(storageKey); } catch { /* Follow the system. */ }
  applyTheme(saved === 'light' || saved === 'dark' ? saved : 'system');
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (currentTheme() === 'system') applyTheme('system');
  });
}
