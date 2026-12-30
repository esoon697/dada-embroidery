import { verifyDstPath, type Stitch } from '@aemb/core';

/** A cut run must re-enter with an explicit jump to its first landing. */
export function verifyTrialPath(bytes: Uint8Array, stitches: readonly Stitch[]): string[] {
  return verifyDstPath(bytes, stitches, true).map(problem => (problem.startsWith('DST') ? '试绣 ' : '试绣') + problem);
}
