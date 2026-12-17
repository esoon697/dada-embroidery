/** UTF-8/SVG text <-> base64 helpers usable in both Electron main and browser preview. */
export function utf8ToBase64(text: string): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(text, 'utf8').toString('base64');
  return btoa(unescape(encodeURIComponent(text)));
}

export function base64ToUtf8(base64: string): string {
  const clean = base64.replace(/\s+/g, '');
  if (typeof Buffer !== 'undefined') return Buffer.from(clean, 'base64').toString('utf8');
  return decodeURIComponent(escape(atob(clean)));
}
