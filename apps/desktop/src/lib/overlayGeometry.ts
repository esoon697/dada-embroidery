import { objectBounds, type ProjectSnapshot, type Vec2 } from '@aemb/core';

export type DirectionOverlayLine = {
  objectId: string;
  from: Vec2;
  to: Vec2;
  center: Vec2;
  angleDeg: number;
};

/**
 * Shared direction-line geometry (LC-13): only fill/tatami objects get a line,
 * and its origin reads the same `directionCenterMm` selector used by fill
 * phase generation.
 */
export function directionOverlayLine(project: ProjectSnapshot, objectId: string): DirectionOverlayLine | null {
  const object = project.design.objects.find((item) => item.id === objectId);
  if (!object || object.type !== 'path' || !object.visible) return null;
  const embroidery = project.embroidery.objects.find((item) => item.designObjectId === object.id);
  if (!embroidery) return null;
  if (embroidery.stitchType !== 'fill' && embroidery.stitchType !== 'tatami') return null;
  const bounds = objectBounds(object);
  const center = embroidery.parameters.directionCenterMm ?? {
    x: (bounds.minX + bounds.maxX) / 2,
    y: (bounds.minY + bounds.maxY) / 2,
  };
  const length = Math.max(16, Math.min(44, Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) * 0.72));
  const rad = (embroidery.parameters.angleDeg * Math.PI) / 180;
  const dx = (Math.cos(rad) * length) / 2;
  const dy = (Math.sin(rad) * length) / 2;
  return {
    objectId: object.id,
    center,
    angleDeg: embroidery.parameters.angleDeg,
    from: { x: center.x - dx, y: center.y - dy },
    to: { x: center.x + dx, y: center.y + dy },
  };
}
