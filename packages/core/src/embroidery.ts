import { newId } from './ids.js';
import { clamp, type Vec2 } from './units.js';

export const EMBROIDERY_SCHEMA_VERSION = 1;

export const OUTLINE_STITCH_TYPES = ['running', 'bean', 'doubleRun', 'sculpture', 'zigzag', 'blanket', 'stem'] as const;
export const STITCH_TYPES = ['tatami', 'fill', 'satin', ...OUTLINE_STITCH_TYPES] as const;
export type StitchType = typeof STITCH_TYPES[number];
export type OutlineStitchType = typeof OUTLINE_STITCH_TYPES[number];

export function isOutlineStitch(type: StitchType): type is OutlineStitchType {
  return (OUTLINE_STITCH_TYPES as readonly string[]).includes(type);
}

export const DEFAULT_OUTLINE_WIDTH_MM = 2;

export type UnderlayType = 'none' | 'center' | 'edge' | 'zigzag';

/** Operator-confirmed spool snapshot. Availability is local to the workstation. */
export type ThreadMeasurement = { l: number; a: number; b: number; lot: string };

export function validMeasurement(m: ThreadMeasurement | undefined): m is ThreadMeasurement {
  return !!m && Number.isFinite(m.l) && m.l >= 0 && m.l <= 100 &&
    [m.a, m.b].every(v => Number.isFinite(v) && Math.abs(v) <= 160) &&
    typeof m.lot === 'string' && m.lot.trim().length > 0 && m.lot.length <= 60 && !/[\x00-\x1f]/.test(m.lot);
}

export type ThreadAssignment = {
  /** Optional D65 / 2° measurement of a specific dyed lot. HEX remains the catalogue color. */
  measured?: ThreadMeasurement;
  brand: string;
  code: string;
  name: string;
  hex: string;
  designHex: string;
};

export type ThreadColor = {
  id: string;
  name: string;
  hex: string;
  /** Vendor catalogue number when known; empty for custom colours. */
  catalog: string;
  assignment?: ThreadAssignment;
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
  /** Width of zigzag, blanket and stem outlines. Omitted on legacy objects. */
  outlineWidthMm?: number;
  /** Running stitch length in mm. */
  runningStitchLengthMm: number;
  /** Optional fill-direction line origin in mm; changes the fill row phase. */
  directionCenterMm?: Vec2;
  /** V1 continuous scan bands. Absent for saved legacy plans. */
  continuousFill?: boolean;
  flowBendDeg?: number;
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
  /** True once the user explicitly changed stitch settings on this object. */
  manuallyEdited?: boolean;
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

export type ParameterEffect = 'stitch' | 'quality' | 'advice' | 'unsupported';
export type ParameterEffectRow = {
  field: keyof EmbroideryParameters;
  effect: ParameterEffect;
  summary: string;
};

/**
 * Parameter effect matrix (W3 / LC-06). Every parameter is either consumed by
 * the digitizer or by the quality checks; unknown extra runtime fields are
 * reported as unsupported warnings by validateParameterSupport().
 */
export const EMBROIDERY_PARAMETER_MATRIX: Record<keyof EmbroideryParameters, ParameterEffectRow> = {
  densityMm: { field: 'densityMm', effect: 'stitch', summary: 'Row spacing / density for fill, tatami and underlay geometry.' },
  angleDeg: { field: 'angleDeg', effect: 'stitch', summary: 'Fill direction and satin station rotation.' },
  underlay: { field: 'underlay', effect: 'stitch', summary: 'Underlay pass generated before the top stitches.' },
  pullCompensationMm: { field: 'pullCompensationMm', effect: 'stitch', summary: 'Outward outline compensation before generation.' },
  maxStitchLengthMm: { field: 'maxStitchLengthMm', effect: 'stitch', summary: 'Splits fill, running, underlay and satin stitches so no normal stitch exceeds this length.' },
  minStitchLengthMm: { field: 'minStitchLengthMm', effect: 'quality', summary: 'Per-object threshold used by quality tiny-stitch checks; pass step never goes below it.' },
  satinSpacingMm: { field: 'satinSpacingMm', effect: 'stitch', summary: 'Distance between satin stations along the column.' },
  satinLeanDeg: { field: 'satinLeanDeg', effect: 'stitch', summary: 'Slant applied to satin column endpoints.' },
  outlineWidthMm: { field: 'outlineWidthMm', effect: 'stitch', summary: 'Transverse span of zigzag, blanket and stem stitches.' },
  runningStitchLengthMm: { field: 'runningStitchLengthMm', effect: 'stitch', summary: 'Running and underlay stitch step.' },
  flowBendDeg: { field: 'flowBendDeg', effect: 'stitch', summary: 'Bend continuous fill rows around the local axis.' },
  continuousFill: { field: 'continuousFill', effect: 'stitch', summary: 'Route adjacent fill rows as bands without crossing holes.' },
  directionCenterMm: { field: 'directionCenterMm', effect: 'stitch', summary: 'Fill scanline phase origin.' },
};

export function validateParameterSupport(parameters: EmbroideryParameters): Array<{ field: string; message: string }> {
  const issues: Array<{ field: string; message: string }> = [];
  const known = new Set(Object.keys(EMBROIDERY_PARAMETER_MATRIX));
  for (const key of Object.keys(parameters as unknown as Record<string, unknown>)) {
    if (!known.has(key)) {
      issues.push({ field: key, message: `Parameter "${key}" is not supported by the built-in digitizer and was ignored.` });
    }
  }
  if (parameters.flowBendDeg !== undefined && !(Number.isFinite(parameters.flowBendDeg) && Math.abs(parameters.flowBendDeg)<=35)) {
    issues.push({field:'flowBendDeg', message:'flowBendDeg must be between -35 and 35.'});
  }
  if (parameters.continuousFill !== undefined && typeof parameters.continuousFill !== 'boolean') {
    issues.push({ field: 'continuousFill', message: 'continuousFill must be boolean.' });
  }
  if (parameters.outlineWidthMm !== undefined &&
      !(parameters.outlineWidthMm >= 0.4 && parameters.outlineWidthMm <= 8)) {
    issues.push({ field: 'outlineWidthMm', message: 'outlineWidthMm must be between 0.4 and 8 mm.' });
  }
  if (!(parameters.maxStitchLengthMm > 0)) {
    issues.push({ field: 'maxStitchLengthMm', message: 'maxStitchLengthMm must be greater than 0.' });
  }
  if (!(parameters.minStitchLengthMm >= 0) || parameters.minStitchLengthMm > parameters.maxStitchLengthMm) {
    issues.push({ field: 'minStitchLengthMm', message: 'minStitchLengthMm must be between 0 and maxStitchLengthMm.' });
  }
  return issues;
}

/** Apply a fabric profile's recommended max stitch length and pull compensation to every object. */
export function applyFabricSuggestion(
  document: EmbroideryDocument,
  fabricId: string,
): { embroidery: EmbroideryDocument; warnings: string[] } {
  const fabric = FABRIC_PROFILES.find((profile) => profile.id === fabricId);
  if (!fabric) {
    return { embroidery: document, warnings: [`Unknown fabric profile "${fabricId}"; fabric suggestion not applied.`] };
  }
  const embroidery = structuredClone(document);
  embroidery.fabric = { ...fabric };
  for (const object of embroidery.objects) {
    object.parameters = {
      ...object.parameters,
      maxStitchLengthMm: fabric.maxStitchLengthMm,
      pullCompensationMm: fabric.defaultPullCompensationMm,
    };
    object.status = 'stale';
  }
  return { embroidery, warnings: [] };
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
    ...(parameters.outlineWidthMm !== undefined ? { outlineWidthMm: clamp(parameters.outlineWidthMm, 0.4, 8) } : {}),
    runningStitchLengthMm: clamp(parameters.runningStitchLengthMm, 0.8, 6),
    ...(parameters.flowBendDeg ? {flowBendDeg:clamp(parameters.flowBendDeg,-35,35)} : {}),
    ...(parameters.continuousFill === true ? { continuousFill: true } : {}),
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
