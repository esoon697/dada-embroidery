import type {
  AiGenerationOutput,
  RemoveBackgroundStats,
} from '@aemb/core';

export type RemoveBackgroundImageResult = {
  mime: string;
  dataBase64: string;
  widthPx: number;
  heightPx: number;
  stats: RemoveBackgroundStats;
};

export type RemoveBackgroundRunner = (input: {
  mime: string;
  dataBase64: string;
  widthPx: number;
  heightPx: number;
  tolerance?: number;
}) => Promise<RemoveBackgroundImageResult>;

/**
 * For AI cutout results: when the provider returns a uniform opaque background,
 * run the local edge-connected removal as a post-process. Transparent or
 * complex backgrounds are left untouched.
 */
export async function cleanupCutoutOutput(
  output: AiGenerationOutput,
  removeBackground: RemoveBackgroundRunner,
): Promise<{ output: AiGenerationOutput; cleaned: boolean; stats?: RemoveBackgroundStats }> {
  if (!/^image\/(png|jpeg|jpg|webp)$/i.test(output.mime)) return { output, cleaned: false };
  try {
    const result = await removeBackground({
      mime: output.mime,
      dataBase64: output.dataBase64,
      widthPx: output.widthPx,
      heightPx: output.heightPx,
      tolerance: 18,
    });
    const removed = result.stats.removedPixels - result.stats.transparentPixels;
    const totalOpaque = result.stats.totalPixels - result.stats.transparentPixels;
    const removedOpaqueRatio = totalOpaque > 0 ? removed / totalOpaque : 0;
    if (result.stats.confidence === 'low' || removedOpaqueRatio < 0.02 || removedOpaqueRatio > 0.98) {
      return { output, cleaned: false, stats: result.stats };
    }
    return {
      output: {
        ...output,
        mime: 'image/png',
        dataBase64: result.dataBase64,
        widthPx: result.widthPx,
        heightPx: result.heightPx,
        fileName: output.fileName ? output.fileName.replace(/\.[a-z0-9]+$/i, '.png') : undefined,
      },
      cleaned: true,
      stats: result.stats,
    };
  } catch {
    return { output, cleaned: false };
  }
}
