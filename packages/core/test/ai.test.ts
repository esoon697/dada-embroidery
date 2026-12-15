import { describe, expect, it } from 'vitest';
import {
  AI_PROMPT_VERSION,
  buildAiDesignPrompt,
  createSyntheticDesignProvider,
  hashPrompt,
  importSvg,
  parseAiDesignResponse,
  type AiDesignProvenance,
} from '../src/index.js';

const request = {
  prompt: 'a rose heart emblem',
  canvas: { widthMm: 120, heightMm: 120 },
  style: 'flat vector',
  maxColors: 4,
};

const provenance: AiDesignProvenance = {
  provider: 'test',
  model: 'test-model',
  promptVersion: AI_PROMPT_VERSION,
  promptHash: hashPrompt(request.prompt),
  createdAt: '2026-01-01T00:00:00.000Z',
  synthetic: false,
};

describe('AI design envelope', () => {
  it('builds a JSON-only prompt with the design rules', () => {
    const { system, user } = buildAiDesignPrompt(request);
    expect(system).toContain('Output only JSON');
    expect(system).toContain('no text');
    expect(user).toContain('a rose heart emblem');
    expect(user).toContain('120mm x 120mm');
  });

  it('parses plain and fenced JSON', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 H100 V100 H0 Z" fill="#ff0000"/></svg>';
    const payload = { title: 'Rose', svg, palette: ['#FF0000'], notes: ['ok'] };
    const plain = parseAiDesignResponse(JSON.stringify(payload), provenance);
    expect(plain.title).toBe('Rose');
    expect(plain.palette).toEqual(['#ff0000']);
    expect(plain.schemaVersion).toBe(1);

    const fenced = parseAiDesignResponse('```json\n' + JSON.stringify(payload) + '\n```', provenance);
    expect(fenced.svg).toBe(svg);
  });

  it('rejects non-JSON and documents without an svg', () => {
    expect(() => parseAiDesignResponse('the model wrote prose', provenance)).toThrow(/not valid JSON/);
    expect(() => parseAiDesignResponse(JSON.stringify({ title: 'x' }), provenance)).toThrow(/<svg/);
  });

  it('hashPrompt normalises whitespace and version', () => {
    expect(hashPrompt('  a   rose ')).toBe(hashPrompt('a rose'));
    expect(hashPrompt('a rose')).not.toBe(hashPrompt('a tulip'));
  });
});

describe('synthetic provider', () => {
  it('is deterministic and importable as editable objects', async () => {
    const provider = createSyntheticDesignProvider();
    expect(provider.synthetic).toBe(true);

    const first = await provider.generate(request);
    const second = await provider.generate(request);
    expect(first.svg).toBe(second.svg);
    expect(first.provenance.synthetic).toBe(true);
    expect(first.provenance.promptHash).toBe(hashPrompt(request.prompt));

    const imported = importSvg(first.svg, { canvasWidthMm: 120, canvasHeightMm: 120 });
    expect(imported.objects.length).toBeGreaterThan(0);
    for (const object of imported.objects) {
      expect(object.rings.length).toBeGreaterThan(0);
      expect(object.fillColor).toMatch(/^#[0-9a-f]{6}$/i);
    }

    const other = await provider.generate({ ...request, prompt: 'a star' });
    expect(other.svg).not.toBe(first.svg);

    const variation = await provider.generate({ ...request, variation: 1 });
    expect(variation.svg).not.toBe(first.svg);
    expect(variation.provenance.promptHash).toBe(first.provenance.promptHash);
  });

  it('never executes markup: an svg from a hostile provider only yields known shapes', () => {
    const hostile = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="10" height="10" fill="#112233"/></svg>';
    const parsed = parseAiDesignResponse(JSON.stringify({ title: 'x', svg: hostile }), provenance);
    const imported = importSvg(parsed.svg, { canvasWidthMm: 100, canvasHeightMm: 100 });
    expect(imported.objects).toHaveLength(1);
    expect(imported.objects[0]!.fillColor).toBe('#112233');
  });
});
