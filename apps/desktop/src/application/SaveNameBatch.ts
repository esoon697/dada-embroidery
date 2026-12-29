import { buildNameBatchZip, type NameBatchEntry } from '@aemb/core';
import { writeVerifiedExport } from './ExportService';
import type { ExportFilePort } from './ports';

/** Stage beside the destination so that the final rename stays on one volume. */
export async function saveNameBatch(
  entries: NameBatchEntry[], files: ExportFilePort,
): Promise<{ saved: boolean; filePath: string | null }> {
  const archive = buildNameBatchZip(entries);
  const chosen = await files.chooseSavePath('批量姓名贴.zip');
  if (!chosen) return { saved: false, filePath: null };
  const target = /\.zip$/i.test(chosen) ? chosen : chosen + '.zip';
  await writeVerifiedExport(files, target, archive, '批量姓名贴 ZIP');
  return { saved: true, filePath: target };
}
