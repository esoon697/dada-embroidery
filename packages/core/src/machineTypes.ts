/**
 * Shared machine-embroidery import types. This module is framework-free and
 * contains only data contracts/constants so both parsers and project storage
 * can depend on it without cycles.
 */

export const MACHINE_DOCUMENT_SCHEMA_VERSION = 1;
export const MACHINE_PARSER_ID = 'aemb-machine-parser';
export const MACHINE_PARSER_VERSION = 'phase1@1';
/** Plan engine identity for plans whose stitches come directly from an imported machine document. */
export const MACHINE_SOURCE_ENGINE_ID = 'machine-import';

export type EmbroideryFileFormat = 'dst' | 'pes' | 'pec' | 'exp' | 'jef';

export type MachineStitchKind = 'stitch' | 'jump' | 'trim' | 'color-change' | 'stop' | 'end';

export type MachineStitch = {
  /** Absolute screen-space position in millimetres (Y down). */
  x: number;
  y: number;
  kind: MachineStitchKind;
};

export type ParsedEmbroideryFile = {
  format: EmbroideryFileFormat;
  label: string;
  stitches: MachineStitch[];
  /** One intentional thread colour per colour block (may be empty for DST/EXP). */
  palette: string[];
  colorBlockCount: number;
  stitchCount: number;
  widthMm: number;
  heightMm: number;
  warnings: string[];
};

export type MachineColorSegmentStart = 'start' | 'color-change' | 'stop';

export type MachineColorSegment = {
  index: number;
  /** Inclusive index into ImportedMachineDocument.stitches. */
  startStitch: number;
  /** Exclusive index into ImportedMachineDocument.stitches. */
  endStitch: number;
  startedBy: MachineColorSegmentStart;
  /** Position in the source palette/default cycling sequence. */
  paletteIndex: number;
  colorHex: string;
  normalStitches: number;
  jumpCount: number;
  trimCount: number;
  recordCount: number;
};

export type MachineImportStatistics = {
  totalStitches: number;
  normalStitches: number;
  jumpCount: number;
  trimCount: number;
  colorChangeCount: number;
  stopCount: number;
  endCount: number;
  colorBlockCount: number;
  widthMm: number;
  heightMm: number;
};

export type MachineConversionLoss = {
  code: string;
  message: string;
  count?: number;
};

export type MachineConversionMethod = 'color-segments-to-open-running-paths';

export type MachineConversionInfo = {
  documentId: string;
  sourceAssetId: string;
  sourceFileName: string;
  sourceFormat: EmbroideryFileFormat;
  /** ConversionRecord id once the candidate has been adopted into the design. */
  conversionRecordId?: string;
  method: MachineConversionMethod;
  toolVersion: string;
  convertedAt: string;
  colorSegmentIndex: number;
  sourceStitchRange: { startStitch: number; endStitch: number };
  sourceNormalStitches: number;
  outputPointCount: number;
  lossInfo: MachineConversionLoss[];
};

export type ImportedMachineDocument = {
  schemaVersion: typeof MACHINE_DOCUMENT_SCHEMA_VERSION;
  id: string;
  /** Display name, normally the original file name. */
  name: string;
  format: EmbroideryFileFormat;
  label: string;
  /** Asset id of the untouched original machine file in design.assets. */
  sourceAssetId: string;
  sourceFileName: string;
  /** FNV-1a 64-bit hash of the raw file bytes. */
  sourceContentHash: string;
  sourceByteLength: number;
  importedAt: string;
  parser: { id: string; version: string };
  /** Parsed raw machine stream in millimetres (Y down); never resampled. */
  stitches: MachineStitch[];
  colorSegments: MachineColorSegment[];
  palette: string[];
  statistics: MachineImportStatistics;
  warnings: string[];
};

export type MachineDocumentPreviewOptions = {
  widthMm: number;
  heightMm: number;
  marginMm?: number;
};

export const EMBROIDERY_FILE_FORMATS: readonly EmbroideryFileFormat[] = ['dst', 'pes', 'pec', 'exp', 'jef'];

export function isEmbroideryFileFormat(value: unknown): value is EmbroideryFileFormat {
  return typeof value === 'string' && (EMBROIDERY_FILE_FORMATS as readonly string[]).includes(value);
}

export function embroideryFileMime(format: EmbroideryFileFormat): string {
  return `application/vnd.aemb.embroidery.${format}`;
}

export function embroideryFileExtension(fileName: string | undefined, fallback: EmbroideryFileFormat = 'dst'): EmbroideryFileFormat {
  const ext = (fileName ?? '').split('.').pop()?.toLowerCase();
  return isEmbroideryFileFormat(ext) ? ext : fallback;
}
