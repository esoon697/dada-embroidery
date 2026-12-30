import { STITCH_TYPES, OUTLINE_STITCH_TYPES, type EmbroideryParameters, type EngineCapabilities, type StitchType } from '@aemb/core';

export type ParameterKey = keyof EmbroideryParameters;
export type ParameterSupport = 'native' | 'emulated' | 'unavailable';

export type ParameterSpec = {
  key: ParameterKey;
  label: string;
  valueType: 'number' | 'enum' | 'boolean';
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  appliesTo: StitchType[];
  engineSupport: ParameterSupport;
  reason?: string;
};

type ParameterDefinition = Omit<ParameterSpec, 'engineSupport' | 'reason'>;

const ALL: StitchType[] = [...STITCH_TYPES];

/** Built-in digitizer parameter matrix, mirroring EMBROIDERY_PARAMETER_MATRIX in core. */
export const EMBROIDERY_PARAMETER_SPECS: ParameterDefinition[] = [
  { key: 'densityMm', label: '针距（密度）', valueType: 'number', unit: 'mm', min: 0.2, max: 1.2, step: 0.05, appliesTo: ['fill', 'tatami', 'satin'] },
  { key: 'angleDeg', label: '填充角度', valueType: 'number', unit: '°', min: 0, max: 180, step: 5, appliesTo: ['tatami', 'fill', 'satin'] },
  { key: 'underlay', label: '打底', valueType: 'enum', appliesTo: ['fill', 'tatami', 'satin'] },
  { key: 'pullCompensationMm', label: '收缩补偿', valueType: 'number', unit: 'mm', min: 0, max: 0.8, step: 0.05, appliesTo: ALL },
  { key: 'maxStitchLengthMm', label: '最大针长', valueType: 'number', unit: 'mm', min: 3, max: 12, step: 0.5, appliesTo: ALL },
  { key: 'minStitchLengthMm', label: '最小针长', valueType: 'number', unit: 'mm', min: 0.1, max: 2.5, step: 0.1, appliesTo: ALL },
  { key: 'satinSpacingMm', label: '缎面针距', valueType: 'number', unit: 'mm', min: 0.25, max: 1.2, step: 0.05, appliesTo: ['satin'] },
  { key: 'satinLeanDeg', label: '缎面 Lean', valueType: 'number', unit: '°', min: -45, max: 45, step: 5, appliesTo: ['satin'] },
  { key: 'runningStitchLengthMm', label: '沿线针距', valueType: 'number', unit: 'mm', min: 0.8, max: 6, step: 0.1, appliesTo: [...OUTLINE_STITCH_TYPES] },
  { key: 'outlineWidthMm', label: '针迹宽度', valueType: 'number', unit: 'mm', min: 0.4, max: 8, step: 0.1, appliesTo: ['zigzag', 'blanket', 'stem'] },
  { key: 'flowBendDeg', label: '针向弯曲', valueType: 'number', unit: '°', min:-35, max:35, step:5, appliesTo:['fill','tatami'] },
  { key: 'continuousFill', label: '沿连续区域往返填针', valueType: 'boolean', appliesTo: ['fill', 'tatami'] },
  { key: 'directionCenterMm', label: '填充方向线', valueType: 'number', appliesTo: ['tatami', 'fill'] },
];

function supportsParameter(
  engine: EngineCapabilities | null,
  key: ParameterKey,
): { support: ParameterSupport; reason?: string } {
  if (!engine) return { support: 'emulated', reason: '尚未读取引擎能力，按当前内置引擎默认能力呈现。' };
  if (!engine.stitchTypes.includes('fill' as never) && (key === 'directionCenterMm' || key === 'angleDeg')) {
    return { support: 'unavailable', reason: `${engine.displayName} 未声明填充方向能力。` };
  }
  switch (key) {
    case 'angleDeg':
      return engine.supportsAngle ? { support: 'native' } : { support: 'unavailable', reason: `${engine.displayName} 未声明角度能力。` };
    case 'underlay':
      return engine.supportsUnderlay ? { support: 'native' } : { support: 'unavailable', reason: `${engine.displayName} 未声明打底能力。` };
    case 'pullCompensationMm':
      return engine.supportsPullCompensation
        ? { support: 'native' }
        : { support: 'unavailable', reason: `${engine.displayName} 未声明拉伸补偿能力。` };
    case 'densityMm':
      return { support: 'native', reason: `可调范围 ${engine.minDensityMm}–${engine.maxDensityMm} mm` };
    default:
      return { support: 'native' };
  }
}

/**
 * Engine-declared parameter capabilities scoped to a stitch type. Controls for
 * unavailable parameters stay disabled with a readable reason, rather than
 * pretending to change output.
 */
export function parameterSpecsFor(
  engine: EngineCapabilities | null,
  stitchType: StitchType,
): ParameterSpec[] {
  return EMBROIDERY_PARAMETER_SPECS.filter((spec) => spec.appliesTo.includes(stitchType)).map((spec) => {
    const support = supportsParameter(engine, spec.key);
    const bounded =
      engine && spec.key === 'densityMm' && spec.min !== undefined && spec.max !== undefined
        ? { ...spec, min: Math.max(spec.min, engine.minDensityMm), max: Math.min(spec.max, engine.maxDensityMm) }
        : spec;
    return { ...bounded, engineSupport: support.support, ...(support.reason ? { reason: support.reason } : {}) };
  });
}

export function supportedStitchTypes(engine: EngineCapabilities | null): StitchType[] {
  if (!engine) return ALL;
  return engine.stitchTypes.filter(item => STITCH_TYPES.includes(item));
}

/** Engine choices appear only for engines that are installed and validated. */
export function availableEngineChoices(engine: EngineCapabilities | null): Array<{ id: string; label: string; detail: string }> {
  if (!engine) return [];
  return [
    {
      id: engine.id,
      label: `${engine.displayName} ${engine.version}`,
      detail: engine.notes[0] ?? `支持 ${engine.stitchTypes.join(' / ')}；导出 ${engine.exportFormats.join(' / ')}`,
    },
  ];
}
