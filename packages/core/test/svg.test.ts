import { describe, expect, it } from 'vitest';
import { boundsOfRings, importSvg, parseTransform } from '../src/index.js';

const canvas = { canvasWidthMm: 120, canvasHeightMm: 120 };

function svg(body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${body}</svg>`;
}

describe('svg import', () => {
  it('imports a filled rect, scales it to the canvas and normalises colour', () => {
    const result = importSvg(svg('<rect x="10" y="10" width="80" height="80" fill="#FF0000"/>'), canvas);
    expect(result.warnings).toEqual([]);
    expect(result.objects).toHaveLength(1);
    const object = result.objects[0]!;
    expect(object.fillColor.toLowerCase()).toBe('#ff0000');
    expect(object.type).toBe('path');
    const bounds = boundsOfRings(object.rings);
    // 100x100 art scaled by 1.1 into a 120mm canvas with a 5mm margin.
    expect(bounds.minX).toBeCloseTo(16, 1);
    expect(bounds.maxX).toBeCloseTo(104, 1);
    expect(bounds.minY).toBeCloseTo(16, 1);
    expect(bounds.maxY).toBeCloseTo(104, 1);
  });

  it('turns nested subpaths into holes', () => {
    const result = importSvg(
      svg('<path fill="#0044cc" d="M10 10 H90 V90 H10 Z M30 30 V70 H70 V30 Z"/>'),
      canvas,
    );
    expect(result.objects).toHaveLength(1);
    const object = result.objects[0]!;
    expect(object.rings).toHaveLength(2);
    const [outer, inner] = object.rings as [typeof object.rings[0], typeof object.rings[0]];
    expect(boundsOfRings([outer]).minX).toBeLessThan(boundsOfRings([inner]).minX);
    expect(boundsOfRings([inner]).maxX).toBeLessThan(boundsOfRings([outer]).maxX);
  });

  it('applies nested transforms', () => {
    const result = importSvg(
      svg('<g transform="translate(10 10)"><rect x="0" y="0" width="10" height="10" fill="#00aa55" transform="scale(2)"/></g>'),
      canvas,
    );
    expect(result.objects).toHaveLength(1);
    const bounds = boundsOfRings(result.objects[0]!.rings);
    // Local 10x10 scaled by 2 then translated by 10 -> spans 10..30 in a 100 unit viewBox.
    expect(bounds.minX).toBeCloseTo((10 / 100) * 110 + 5, 1);
    expect(bounds.maxX).toBeCloseTo((30 / 100) * 110 + 5, 1);
  });

  it('skips stroke-only, text and script elements but keeps valid fills', () => {
    const result = importSvg(
      svg(
        '<rect x="0" y="0" width="10" height="10"/>' +
          '<path d="M1 1 L2 2" stroke="#000"/>' +
          '<text x="1" y="1">hi</text>' +
          '<script>alert(1)</script>' +
          '<path fill="#123456" d="totally not a path"/>',
      ),
      canvas,
    );
    // The unfilled rect falls back to the default grey; no script/text is imported.
    expect(result.objects).toHaveLength(1);
    expect(result.objects[0]!.fillColor).toBe('#333333');
    expect(result.warnings.some((warning) => warning.includes('stroke'))).toBe(true);
  });

  it('is deterministic and keeps object ids unique', () => {
    const text = svg(
      '<rect x="0" y="0" width="40" height="40" fill="#aa0000"/>' +
        '<circle cx="70" cy="50" r="20" fill="#0000aa"/>',
    );
    const first = importSvg(text, { ...canvas, startZOrder: 3 });
    const second = importSvg(text, { ...canvas, startZOrder: 3 });
    expect(first.objects).toHaveLength(2);
    expect(first.objects[0]!.id).not.toBe(first.objects[1]!.id);
    expect(first.objects[0]!.zOrder).toBe(3);
    expect(first.objects.map((object) => object.rings)).toEqual(second.objects.map((object) => object.rings));
  });
});

describe('svg transform parsing', () => {
  it('parses translate/scale/rotate sequences', () => {
    expect(parseTransform('translate(10, 20)')).toEqual([1, 0, 0, 1, 10, 20]);
    expect(parseTransform('scale(2)')).toEqual([2, 0, 0, 2, 0, 0]);
    const rotated = parseTransform('rotate(90)');
    expect(rotated[0]).toBeCloseTo(0, 6);
    expect(rotated[1]).toBeCloseTo(1, 6);
  });
});
