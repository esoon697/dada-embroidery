export type HoopProfile = {
  id: string;
  name: string;
  widthMm: number;
  heightMm: number;
};

export type MachineProfile = {
  id: string;
  name: string;
  /** Machine format capability placeholder (this phase supports DST only). */
  formats: string[];
  hoops: HoopProfile[];
  defaultHoopId?: string;
  notes?: string;
};

export const DEFAULT_HOOPS: HoopProfile[] = [
  { id: 'hoop_100x100', name: '100 × 100 mm 方巾绷', widthMm: 100, heightMm: 100 },
  { id: 'hoop_120x120', name: '120 × 120 mm 围兜绷', widthMm: 120, heightMm: 120 },
  { id: 'hoop_180x130', name: '180 × 130 mm 枕套绷', widthMm: 180, heightMm: 130 },
  { id: 'hoop_200x200', name: '200 × 200 mm 大绷', widthMm: 200, heightMm: 200 },
];

export const DEFAULT_MACHINE_PROFILE: MachineProfile = {
  id: 'machine_generic',
  name: '通用单头绣花机（占位）',
  formats: ['dst'],
  hoops: DEFAULT_HOOPS,
  defaultHoopId: 'hoop_120x120',
  notes: '缺少机型档案时按通用 DST 能力与所选绣框估算；未选择绣框时按画布范围检查。',
};

export function findHoop(hoopId: string | null | undefined, hoops: readonly HoopProfile[] = DEFAULT_HOOPS): HoopProfile | null {
  if (!hoopId) return null;
  return hoops.find((hoop) => hoop.id === hoopId) ?? null;
}

export function createHoopProfile(input: { id?: string; name: string; widthMm: number; heightMm: number }): HoopProfile {
  const widthMm = Number(input.widthMm);
  const heightMm = Number(input.heightMm);
  if (!Number.isFinite(widthMm) || !Number.isFinite(heightMm) || widthMm <= 0 || heightMm <= 0) {
    throw new Error('Hoop dimensions must be positive millimetres.');
  }
  const safeName = input.name.trim() || `${widthMm} × ${heightMm} mm`;
  return {
    id: input.id?.trim() || `hoop_custom_${Math.round(widthMm)}x${Math.round(heightMm)}`,
    name: safeName,
    widthMm,
    heightMm,
  };
}
