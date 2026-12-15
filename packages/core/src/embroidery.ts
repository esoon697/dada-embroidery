import { newId } from './ids.js';
import { clamp, type Vec2 } from './units.js';

export const EMBROIDERY_SCHEMA_VERSION = 1;

export type StitchType = 'tatami' | 'satin' | 'running' | 'fill';

export type UnderlayType = 'none' | 'center' | 'edge' | 'zigzag';

export type ThreadColor = {
  id: string;
  name: string;
  hex: string;
  /** Vendor catalogue number when known; empty for custom colours. */
  catalog: string;
};

export type FabricProfile = {
  id: string;
  name: string;
  /** Recommended maximum stitch length in mm before a quality warning is raised. */
  maxStitchLengthMm: number;
  /** Default pull compensation in mm. */
  defaultPullCompensationMm: number;
  notes: string;
};

export type EmbroideryParameters = {
  /** Row spacing / density in mm. */
  densityMm: number;
  /** Fill angle in degrees. */
  angleDeg: number;
  underlay: UnderlayType;
  /** Pull compensation in mm applied outward from the outline. */
  pullCompensationMm: number;
  /** Maximum length of a normal stitch in mm. */
  maxStitchLengthMm: number;
  /** Minimum acceptable normal stitch length in mm (quality rule). */
  minStitchLengthMm: number;
  /** Satin column spacing in mm. */
  satinSpacingMm: number;
  /** Satin stitch lean in degrees (−45..45); positive slants across the column. */
  satinLeanDeg?: number;
  /** Running stitch length in mm. */
  runningStitchLengthMm: number;
  /** Optional fill-direction line origin in mm; changes the fill row phase. */
  directionCenterMm?: Vec2;
};

export type EmbroideryObject = {
  id: string;
  designObjectId: string;
  stitchType: StitchType;
  threadColorId: string;
  parameters: EmbroideryParameters;
  /** Embroidery order; independent from design z-order. */
  sequence: number;
  status: 'ready' | 'stale';
  /** Optional travel/connection anchors (not internal stitch order). */
  startPoint?: Vec2;
  endPoint?: Vec2;
  /** Cut before this object when the thread is unchanged; defaults to true. */
  trimBefore?: boolean;
  /** Emit a trim after this object. */
  trimAfter?: boolean;
  /** Emit a machine stop after this object. */
  stopAfter?: boolean;
  /** Deterministic engine provenance of the last generation touching this object. */
  provenance?: {
    engineId: string;
    engineVersion: string;
    generatedAt: string;
    parameterSnapshot: EmbroideryParameters;
    warnings: string[];
  };
};

export type EmbroideryDocument = {
  schemaVersion: typeof EMBROIDERY_SCHEMA_VERSION;
  objects: EmbroideryObject[];
  threadPalette: ThreadColor[];
  fabric: FabricProfile;
};

export const DEFAULT_PARAMETERS: EmbroideryParameters = {
  densityMm: 0.4,
  angleDeg: 45,
  underlay: 'edge',
  pullCompensationMm: 0.2,
  maxStitchLengthMm: 7,
  minStitchLengthMm: 0.6,
  satinSpacingMm: 0.45,
  satinLeanDeg: 0,
  runningStitchLengthMm: 2.5,
};

export const THREAD_PALETTE: ThreadColor[] = [
  { id: 'th_black', name: 'Black', hex: '#111111', catalog: '1800' },
  { id: 'th_white', name: 'White', hex: '#f7f7f2', catalog: '1801' },
  { id: 'th_red', name: 'Red', hex: '#c62828', catalog: '1147' },
  { id: 'th_orange', name: 'Orange', hex: '#ef6c00', catalog: '1058' },
  { id: 'th_yellow', name: 'Golden Yellow', hex: '#f2c200', catalog: '1122' },
  { id: 'th_green', name: 'Emerald Green', hex: '#2e7d32', catalog: '1362' },
  { id: 'th_teal', name: 'Teal', hex: '#00796b', catalog: '1378' },
  { id: 'th_blue', name: 'Royal Blue', hex: '#1565c0', catalog: '1270' },
  { id: 'th_navy', name: 'Navy', hex: '#1a237e', catalog: '1243' },
  { id: 'th_purple', name: 'Purple', hex: '#6a1b9a', catalog: '1177' },
  { id: 'th_pink', name: 'Pink', hex: '#ec407a', catalog: '1039' },
  { id: 'th_brown', name: 'Brown', hex: '#6d4c41', catalog: '1062' },
  { id: 'th_beige', name: 'Beige', hex: '#d7c4a3', catalog: '1072' },
  { id: 'th_grey', name: 'Grey', hex: '#757575', catalog: '1811' },
  { id: 'th_skin', name: 'Skin', hex: '#e0ac8b', catalog: '1006' },
  { id: 'th_gold', name: 'Gold', hex: '#b8860b', catalog: '1028' },
];

export const FABRIC_PROFILES: FabricProfile[] = [
  {
    id: 'fabric_cotton_woven',
    name: 'Cotton woven (default)',
    maxStitchLengthMm: 7,
    defaultPullCompensationMm: 0.2,
    notes: 'Medium stable woven; 40 weight thread, 75/11 needle.',
  },
  {
    id: 'fabric_knit',
    name: 'Knitted jersey',
    maxStitchLengthMm: 6,
    defaultPullCompensationMm: 0.35,
    notes: 'Stretchy; use cut-away stabiliser and lower density.',
  },
  {
    id: 'fabric_denim',
    name: 'Denim',
    maxStitchLengthMm: 8,
    defaultPullCompensationMm: 0.15,
    notes: 'Dense weave; higher needle size, watch needle heat at high density.',
  },
  {
    id: 'fabric_fleece',
    name: 'Fleece',
    maxStitchLengthMm: 7,
    defaultPullCompensationMm: 0.4,
    notes: 'Lofty pile; use water-soluble topper and satin edges.',
  },
  {
    id: 'fabric_leather',
    name: 'Leather',
    maxStitchLengthMm: 8,
    defaultPullCompensationMm: 0.1,
    notes: 'No visible perforation tolerance; keep density low and avoid small jumps.',
  },
];

export function createEmbroideryObject(
  designObjectId: string,
  threadColorId: string,
  stitchType: StitchType,
  sequence: number,
  parameters: Partial<EmbroideryParameters> = {},
): EmbroideryObject {
  return {
    id: newId('emb'),
    designObjectId,
    stitchType,
    threadColorId,
    parameters: { ...DEFAULT_PARAMETERS, ...parameters },
    sequence,
    status: 'ready',
  };
}

export function createEmbroideryDocument(): EmbroideryDocument {
  return {
    schemaVersion: EMBROIDERY_SCHEMA_VERSION,
    objects: [],
    threadPalette: THREAD_PALETTE.map((thread) => ({ ...thread })),
    fabric: { ...FABRIC_PROFILES[0]! },
  };
}

export function getThread(document: EmbroideryDocument, threadColorId: string): ThreadColor {
  return (
    document.threadPalette.find((thread) => thread.id === threadColorId) ?? {
      id: 'th_custom',
      name: 'Custom',
      hex: '#808080',
      catalog: '',
    }
  );
}

export function clampParameters(parameters: EmbroideryParameters): EmbroideryParameters {
  return {
    densityMm: clamp(parameters.densityMm, 0.2, 2),
    angleDeg: ((parameters.angleDeg % 180) + 180) % 180,
    underlay: parameters.underlay,
    pullCompensationMm: clamp(parameters.pullCompensationMm, 0, 1),
    maxStitchLengthMm: clamp(parameters.maxStitchLengthMm, 2, 12.7),
    minStitchLengthMm: clamp(parameters.minStitchLengthMm, 0.2, 3),
    satinSpacingMm: clamp(parameters.satinSpacingMm, 0.25, 1.2),
    satinLeanDeg: clamp(parameters.satinLeanDeg ?? 0, -45, 45),
    runningStitchLengthMm: clamp(parameters.runningStitchLengthMm, 0.8, 6),
    ...(parameters.directionCenterMm &&
    Number.isFinite(parameters.directionCenterMm.x) &&
    Number.isFinite(parameters.directionCenterMm.y)
      ? { directionCenterMm: { x: parameters.directionCenterMm.x, y: parameters.directionCenterMm.y } }
      : {}),
  };
}

/** Heuristic stitch-type recommendation from geometry only (deterministic). */
export function suggestStitchType(input: {
  areaMm2: number;
  perimeterMm: number;
  widthMm: number;
  heightMm: number;
}): { stitchType: StitchType; reason: string } {
  const { areaMm2, perimeterMm, widthMm, heightMm } = input;
  const meanWidth = perimeterMm > 0 ? (2 * areaMm2) / perimeterMm : 0;
  const longSide = Math.max(widthMm, heightMm);
  const shortSide = Math.max(0.01, Math.min(widthMm, heightMm));
  const aspect = longSide / shortSide;
  if (areaMm2 < 2.5 || meanWidth < 0.7) {
    return { stitchType: 'running', reason: `Thin detail (mean width ${meanWidth.toFixed(2)} mm)` };
  }
  if (meanWidth <= 3.2 && aspect >= 2) {
    return { stitchType: 'satin', reason: `Elongated column (aspect ${aspect.toFixed(1)}, width ${meanWidth.toFixed(2)} mm)` };
  }
  return { stitchType: 'tatami', reason: `Area fill (${areaMm2.toFixed(0)} mm²)` };
}
