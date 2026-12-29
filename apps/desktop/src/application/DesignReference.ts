import { fnv1a64, STITCH_KIND_CODE, type ProjectSnapshot } from '@aemb/core';
import { StitchPlanService } from './StitchPlanService';

export function designHex(hex: string) {
  if (/^#[0-9a-f]{6}$/i.test(hex)) return hex.toUpperCase();
  if (/^#[0-9a-f]{3}$/i.test(hex)) return hex.replace(/[0-9a-f]/gi, '$&$&').toUpperCase();
  return undefined;
}

/** A paper comparison aid. Ignore object IDs, document names, spool stock
 * and re-generation timestamps. Encode positions at project-file precision. */
export function designReference(project: ProjectSnapshot): string {
  const stitches = StitchPlanService.effectiveStitches(project);
  const blocks = StitchPlanService.effectiveColorBlocks(project);
  const palette = new Map(project.embroidery.threadPalette.map(thread => {
    const hex = designHex(thread.hex);
    return [thread.id, hex ? Number.parseInt(hex.slice(1), 16) : -1];
  }));
  // Hash fixed-size pages to bound temporary memory even for large machine files.
  const pageSize = 4096;
  const stride = 13;
  const bytes = new Uint8Array(Math.min(pageSize, stitches.length) * stride);
  const view = new DataView(bytes.buffer);
  const pages: string[] = [];
  let block = 0;
  for (let i = 0; i < stitches.length; i++) {
    const s = stitches[i]!;
    const offset = (i % pageSize) * stride;
    while (block < blocks.length && blocks[block]!.endStitch < i) block++;
    const row = blocks[block];
    const rgb = s.kind === 'normal' && row && row.startStitch <= i ? palette.get(row.threadColorId) : undefined;
    view.setUint8(offset, STITCH_KIND_CODE[s.kind] | (s.role === 'underlay' ? 8 : 0));
    view.setInt32(offset + 1, Math.round(s.x * 10000));
    view.setInt32(offset + 5, Math.round(s.y * 10000));
    view.setInt32(offset + 9, rgb ?? -1);
    if ((i + 1) % pageSize === 0 || i + 1 === stitches.length) {
      pages.push(fnv1a64(bytes.subarray(0, offset + stride)));
    }
  }
  const code = fnv1a64('design-v1/' + pages.join('')).toUpperCase();
  return [code.slice(0, 4), code.slice(4, 8), code.slice(8, 12)].join('-');
}

export function compareReference(value: string, current: string) {
  const cleaned = value.normalize('NFKC').trim().replace(/^绣版号[：:]?/, '').replace(/[\s\-–—]/g, '').toUpperCase();
  if (!value.trim()) return 'empty';
  if (!/^[0-9A-F]{12}$/.test(cleaned)) return 'invalid';
  return cleaned === current.replaceAll('-', '') ? 'match' : 'different';
}
