import type {
  AiDesignRequest,
  AiDesignResult,
  ColorBlock,
  DesignDocument,
  EmbroideryDocument,
  EngineCapabilities,
  EngineRunMeta,
  PathObject,
  ProjectSnapshot,
  ProjectWarning,
  QualityReport,
  Stitch,
  StitchStatistics,
  ValidationIssue,
} from '@aemb/core';

export type ViewId = 'home' | 'design' | 'digitize' | 'editor' | 'simulate' | 'export';

export type NewProjectOptions = {
  name: string;
  widthMm: number;
  heightMm: number;
};

export type OpenProjectResult = {
  project: ProjectSnapshot;
  filePath: string;
  warnings: ProjectWarning[];
};

export type SaveProjectResult = {
  saved: boolean;
  filePath: string | null;
  warnings: ProjectWarning[];
};

export type RecentEntry = {
  filePath: string;
  name: string;
  modifiedAt: string;
};

export type AppInfo = {
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  aiConfigured: boolean;
  aiModel: string | null;
  engine: EngineCapabilities;
};

export type ImportSvgPayload = {
  canvasWidthMm: number;
  canvasHeightMm: number;
  fileName: string;
  text: string;
};

export type ImportSvgResult = {
  objects: PathObject[];
  warnings: string[];
};

export type ImportImageResult = {
  objects: PathObject[];
  warnings: string[];
  assetId: string;
  widthPx: number;
  heightPx: number;
  asset: DesignDocument['assets'][string];
  palette: string[];
};

export type AiGenerateResult = {
  result: AiDesignResult;
  objects: PathObject[];
  warnings: string[];
};

export type DigitizePayload = {
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  objectIds?: string[];
  qualityGate?: boolean;
};

export type DigitizeResponse = {
  embroidery: EmbroideryDocument;
  stitches: Stitch[];
  colorBlocks: ColorBlock[];
  stats: StitchStatistics;
  run: EngineRunMeta;
  warnings: string[];
  validation: { ok: boolean; issues: ValidationIssue[] };
};

export type ExportDstPayload = {
  stitches: Stitch[];
  name: string;
};

export type ExportResultDto = {
  saved: boolean;
  filePath: string | null;
  bytes: number;
  stitchCount: number;
  verified: boolean;
  verification: string[];
  warnings: string[];
};

export type ExportReportPayload = {
  json: string;
  suggestedName: string;
};

export type SaveReportResult = { saved: boolean; filePath: string | null };

export type MenuAction = 'new' | 'open' | 'save' | 'save-as' | 'undo' | 'redo' | 'export' | 'digitize';

export type AembApi = {
  app: {
    info(): Promise<AppInfo>;
  };
  project: {
    create(options: NewProjectOptions): Promise<ProjectSnapshot>;
    open(): Promise<OpenProjectResult | null>;
    openPath(filePath: string): Promise<OpenProjectResult>;
    save(project: ProjectSnapshot, saveAs: boolean, filePath: string | null): Promise<SaveProjectResult>;
    recent(): Promise<RecentEntry[]>;
    removeRecent(filePath: string): Promise<RecentEntry[]>;
  };
  design: {
    pickSvg(): Promise<ImportSvgPayload | null>;
    importSvg(payload: ImportSvgPayload): Promise<ImportSvgResult>;
    pickImage(canvasWidthMm: number, canvasHeightMm: number): Promise<ImportImageResult | null>;
  };
  ai: {
    generate(request: AiDesignRequest): Promise<AiGenerateResult>;
  };
  engine: {
    capabilities(): Promise<EngineCapabilities>;
    digitize(payload: DigitizePayload): Promise<DigitizeResponse>;
    cancel(): Promise<void>;
    quality(input: {
      design: DesignDocument;
      embroidery: EmbroideryDocument;
      stitches: Stitch[];
      colorBlocks: ColorBlock[];
      checkDeterminism: boolean;
      machineAreaMm?: { width: number; height: number };
    }): Promise<QualityReport>;
  };
  exporter: {
    dst(payload: ExportDstPayload): Promise<ExportResultDto>;
    report(payload: ExportReportPayload): Promise<SaveReportResult>;
  };
  events: {
    onProgress(listener: (value: number) => void): () => void;
    onMenu(listener: (action: MenuAction) => void): () => void;
  };
};

declare global {
  interface Window {
    aemb: AembApi;
  }
}
