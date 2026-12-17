import {
  colorDistance,
  hexToRgb,
  objectBounds,
  simplifyPolyline,
  type PathObject,
  type ProjectSnapshot,
  type Vec2,
} from '@aemb/core';

/** Normalize host IPC error messages for user-facing notices. */
export function errorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
}

export const IMAGE_TRACE_TIMEOUT_MS = 45_000;

/** Keep an image trace from leaving the source stuck in "processing" forever. */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Snap an arbitrary fill colour to the closest available thread so shape and stitch colour stay unified. */
export function nearestThreadForHex(
  hex: string,
  palette: readonly { id: string; name: string; hex: string }[],
): { id: string; name: string; hex: string } | null {
  if (palette.length === 0) return null;
  let target;
  try {
    target = hexToRgb(hex);
  } catch {
    return palette[0]!;
  }
  let best = palette[0]!;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const thread of palette) {
    let candidate;
    try {
      candidate = hexToRgb(thread.hex);
    } catch {
      continue;
    }
    const distance = colorDistance(target, candidate);
    if (distance < bestDistance) {
      best = thread;
      bestDistance = distance;
    }
  }
  return best;
}

export function markStaleFor(draft: ProjectSnapshot, designObjectId: string): void {
  for (const object of draft.embroidery.objects) {
    if (object.designObjectId === designObjectId) object.status = 'stale';
  }
}

export function roundRingCorners(ring: readonly Vec2[], radiusMm: number): Vec2[] {
  if (ring.length < 3 || radiusMm <= 0) return ring.map((point) => ({ ...point }));
  const result: Vec2[] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const prev = ring[(i - 1 + ring.length) % ring.length]!;
    const curr = ring[i]!;
    const next = ring[(i + 1) % ring.length]!;
    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 < 1e-6 || len2 < 1e-6) {
      result.push({ ...curr });
      continue;
    }
    const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (len1 * len2)));
    const angle = Math.acos(cos);
    if (Math.PI - angle < 1e-4) {
      result.push({ ...curr });
      continue;
    }
    const cut = Math.min(radiusMm, len1 * 0.45, len2 * 0.45);
    const start = { x: curr.x + (v1x / len1) * cut, y: curr.y + (v1y / len1) * cut };
    const end = { x: curr.x + (v2x / len2) * cut, y: curr.y + (v2y / len2) * cut };
    const steps = 5;
    for (let s = 0; s <= steps; s += 1) {
      const t = s / steps;
      const mt = 1 - t;
      result.push({
        x: mt * mt * start.x + 2 * mt * t * curr.x + t * t * end.x,
        y: mt * mt * start.y + 2 * mt * t * curr.y + t * t * end.y,
      });
    }
  }
  return result;
}

export function simplifyClosedRing(ring: readonly Vec2[], toleranceMm: number): Vec2[] {
  if (ring.length <= 3 || toleranceMm <= 0) return ring.map((point) => ({ ...point }));
  const closed = [...ring, ring[0]!];
  const simplified = simplifyPolyline(closed, toleranceMm);
  if (simplified.length > 1) {
    const first = simplified[0]!;
    const last = simplified[simplified.length - 1]!;
    if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-6) simplified.pop();
  }
  return simplified.length >= 3 ? simplified : ring.map((point) => ({ ...point }));
}

export function outlineFor(object: PathObject): { area: number; perimeter: number; width: number; height: number } {
  const bounds = objectBounds(object);
  let perimeter = 0;
  for (const ring of object.rings) {
    for (let index = 0; index < ring.length; index += 1) {
      const a = ring[index];
      const b = ring[(index + 1) % ring.length];
      if (!a || !b) continue;
      perimeter += Math.hypot(b.x - a.x, b.y - a.y);
    }
  }
  let area = 0;
  for (const ring of object.rings) {
    let sum = 0;
    for (let index = 0; index < ring.length; index += 1) {
      const a = ring[index];
      const b = ring[(index + 1) % ring.length];
      if (!a || !b) continue;
      sum += a.x * b.y - b.x * a.y;
    }
    area += Math.abs(sum) / 2;
  }
  return {
    area,
    perimeter,
    width: bounds.maxX - bounds.minX,
    height: bounds.maxY - bounds.minY,
  };
}
