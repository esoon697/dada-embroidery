import {
  MACHINE_PARSER_VERSION,
  bytesToBase64,
  convertMachineDocumentToObjects,
  createAsset,
  createEmptyArtworkCatalog,
  createImportedMachineDocument,
  embroideryFileMime,
  machineDocumentPreviewSvg,
  newId,
  parseEmbroideryFile,
  upsertArtworkSourceRecord,
  type ArtworkSourceRecord,
  type Asset,
  type EmbroideryFileFormat,
  type EmbroideryImportResult,
  type ImportedMachineDocument,
  type ParsedEmbroideryFile,
  type ProjectSnapshot,
} from '@aemb/core';
import { cloneProjectLight } from './HistoryService';
import { candidateDigestOf } from './ArtworkCommitService';

export type MachineImportInput = {
  fileName: string;
  format: EmbroideryFileFormat;
  bytes: Uint8Array;
  canvasWidthMm: number;
  canvasHeightMm: number;
  marginMm?: number;
  sourceId?: string;
  now?: string;
};

export type MachineImportResult = {
  project: ProjectSnapshot;
  asset: Asset;
  document: ImportedMachineDocument;
  sourceRecord: ArtworkSourceRecord;
  previewSvg: string;
  parsed: ParsedEmbroideryFile;
};

/**
 * Import step (pure, no React/host APIs): persist the untouched raw file as a
 * design asset, store the parsed raw stitch stream as an ImportedMachineDocument,
 * and register an artwork source record. No editable PathObjects are created
 * here — conversion is a separate explicit operation.
 */
export function importMachineFileIntoProject(
  project: ProjectSnapshot,
  input: MachineImportInput,
): MachineImportResult {
  const bytes = input.bytes;
  const parsed = parseEmbroideryFile(input.format, bytes);
  if (parsed.stitches.length === 0) {
    throw new Error(`「${input.fileName}」里没有可读取的针迹。`);
  }
  const now = input.now ?? new Date().toISOString();
  const dataBase64 = bytesToBase64(bytes);
  const asset = createAsset({
    kind: 'import-embroidery',
    mime: embroideryFileMime(input.format),
    dataBase64,
    widthPx: 0,
    heightPx: 0,
    fileName: input.fileName,
    provenance: {
      format: input.format,
      source: 'machine-import',
      parserVersion: MACHINE_PARSER_VERSION,
    },
  });
  const document = createImportedMachineDocument({
    parsed,
    bytes,
    fileName: input.fileName,
    assetId: asset.id,
    now,
  });
  const previewSvg = machineDocumentPreviewSvg(document, {
    widthMm: input.canvasWidthMm,
    heightMm: input.canvasHeightMm,
    marginMm: input.marginMm ?? 4,
  });
  const sourceId = input.sourceId ?? newId('src');
  const sourceRecord: ArtworkSourceRecord = {
    id: sourceId,
    name: input.fileName,
    kind: 'embroidery',
    role: 'production',
    status: 'ready',
    createdAt: now,
    updatedAt: now,
    candidateDigest: null,
    adopted: null,
    fileName: input.fileName,
    machineDocumentId: document.id,
    sourceAssetId: asset.id,
  };

  const draft = cloneProjectLight(project);
  draft.design.assets[asset.id] = asset;
  draft.machineDocuments = {
    ...(draft.machineDocuments ?? {}),
    [document.id]: document,
  };
  draft.design.artworkCatalog = upsertArtworkSourceRecord(
    draft.design.artworkCatalog ?? createEmptyArtworkCatalog(),
    sourceRecord,
  );
  draft.design.revision = (draft.design.revision ?? 0) + 1;
  draft.design.metadata.modifiedAt = now;

  return {
    project: draft,
    asset,
    document,
    sourceRecord,
    previewSvg,
    parsed,
  };
}

/** Pure raw-stitch preview for a stored machine document in project coordinates. */
export function machinePreviewSvgForProject(
  project: ProjectSnapshot,
  documentId: string,
  marginMm = 4,
): string | undefined {
  const document = project.machineDocuments?.[documentId];
  if (!document) return undefined;
  return machineDocumentPreviewSvg(document, {
    widthMm: project.design.canvas.widthMm,
    heightMm: project.design.canvas.heightMm,
    marginMm,
  });
}

/**
 * Raw machine documents are project-owned. When a material source record was
 * removed, reopening still exposes its raw document as a raw-only source.
 */
export function orphanMachineSourceRecords(
  project: ProjectSnapshot,
  referencedDocumentIds: Iterable<string>,
): ArtworkSourceRecord[] {
  const referenced = new Set(referencedDocumentIds);
  return Object.values(project.machineDocuments ?? {})
    .filter((document) => !referenced.has(document.id))
    .map((document) => ({
      id: `src_machine_${document.id}`,
      name: document.sourceFileName,
      kind: 'embroidery',
      role: 'production',
      status: 'ready',
      createdAt: document.importedAt,
      updatedAt: document.importedAt,
      candidateDigest: null,
      adopted: null,
      fileName: document.sourceFileName,
      machineDocumentId: document.id,
      sourceAssetId: document.sourceAssetId,
    }));
}

export type MachineConversionResult = {
  document: ImportedMachineDocument;
  converted: EmbroideryImportResult;
  digest: string;
};

/**
 * Conversion step (pure, no React/host APIs): read a stored raw machine
 * document and build editable open-running candidate objects with provenance
 * and loss notes. The raw document and source asset are left untouched.
 */
export function convertMachineDocumentRecord(
  project: ProjectSnapshot,
  documentId: string,
  options: {
    canvasWidthMm: number;
    canvasHeightMm: number;
    marginMm?: number;
    sourceName?: string;
  },
): MachineConversionResult {
  const document = project.machineDocuments?.[documentId];
  if (!document) throw new Error('找不到要转换的原始机器文档。');
  const converted = convertMachineDocumentToObjects(document, {
    canvasWidthMm: options.canvasWidthMm,
    canvasHeightMm: options.canvasHeightMm,
    marginMm: options.marginMm ?? 4,
    sourceName: options.sourceName,
  });
  const digest = candidateDigestOf(
    converted.objects,
    `${document.id}:${document.format}:${document.statistics.totalStitches}:${options.canvasWidthMm}x${options.canvasHeightMm}`,
  );
  return { document, converted, digest };
}
