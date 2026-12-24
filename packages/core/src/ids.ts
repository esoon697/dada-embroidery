let sequence = 0;

const PREFIXES = ['prj', 'obj', 'emb', 'st', 'ast', 'ver', 'job', 'rep', 'run', 'ai', 'plan', 'exp', 'conv', 'src', 'cand', 'msg', 'mdoc', 'sop', 'ais', 'aic', 'aij', 'ait'] as const;
export type IdPrefix = (typeof PREFIXES)[number];

export function newId(prefix: IdPrefix): string {
  sequence = (sequence + 1) % 0xffffff;
  const time = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  const seq = sequence.toString(36).padStart(4, '0');
  return `${prefix}_${time}${rand}${seq}`;
}

/** Deterministic 64-bit FNV-1a hash used for content addressing and integrity checks. */
export function fnv1a64(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= BigInt(bytes[i] ?? 0);
    hash = (hash * prime) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, '0');
}
