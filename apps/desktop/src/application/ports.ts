/**
 * Host ports. Application services are pure TypeScript and only talk to these
 * interfaces; Electron main and the browser preview implement them with
 * dialogs/filesystem/localStorage/Blob adapters.
 */
import type { ProjectSnapshot, QualityReport, StitchPlanMeta, ExportRecord } from '@aemb/core';

export type DialogPort = {
  pickOpenFile(options: {
    title: string;
    extensions: string[];
  }): Promise<string | null>;
  pickSavePath(options: {
    title: string;
    defaultName: string;
    extensions: string[];
  }): Promise<string | null>;
};

export type FilePort = {
  readBytes(path: string): Promise<Uint8Array>;
  readText(path: string): Promise<string>;
  writeFile(path: string, data: Uint8Array | string): Promise<void>;
  exists(path: string): Promise<boolean>;
  copyFile(source: string, target: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
};

export type ExportFilePort = Pick<
  FilePort,
  'readBytes' | 'writeFile' | 'exists' | 'copyFile' | 'rename' | 'remove'
> & {
  chooseSavePath(suggestedName: string): Promise<string | null>;
};

export type EnginePort = {
  digitize(payload: {
    design: ProjectSnapshot['design'];
    embroidery: ProjectSnapshot['embroidery'];
    objectIds?: string[];
  }): Promise<unknown>;
  cancel(): Promise<void>;
  quality(input: {
    design: ProjectSnapshot['design'];
    embroidery: ProjectSnapshot['embroidery'];
    stitches: ProjectSnapshot['stitches'];
    colorBlocks: ProjectSnapshot['colorBlocks'];
    engine?: { id: string; version: string };
    checkDeterminism: boolean;
    determinismRerun?: import('@aemb/core').QualityDeterminismRerun;
    expectedFingerprint?: string;
    machineAreaMm?: { width: number; height: number };
    hoop?: { id: string; name: string; widthMm: number; heightMm: number };
    planId?: string;
    inputDigest?: string;
  }): Promise<QualityReport>;
  simplifyPreview(payload: unknown): Promise<unknown>;
};

export type RecoveryPort = {
  load(): Promise<unknown | null>;
  save(entry: unknown): Promise<void>;
  clear(): Promise<void>;
};

export type DownloadPort = {
  download(fileName: string, mime: string, bytes: Uint8Array): Promise<string> | string;
};

export type HostProjectPort = {
  saveProject(
    project: ProjectSnapshot,
    options: { saveAs: boolean; filePath: string | null },
  ): Promise<{ saved: boolean; filePath: string | null }>;
};

export type ReportSavePort = {
  saveReport(json: string, suggestedName: string): Promise<{ saved: boolean; filePath: string | null }>;
};

export type ExportServicePorts = {
  files?: ExportFilePort;
  download?: DownloadPort;
};

export type PlanExportInput = {
  project: ProjectSnapshot;
  plan?: StitchPlanMeta | null;
  quality?: QualityReport | null;
  exports?: ExportRecord[];
};
