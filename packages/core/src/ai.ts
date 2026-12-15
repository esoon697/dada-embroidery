import { fnv1a64 } from './ids.js';

export const AI_DESIGN_SCHEMA_VERSION = 1 as const;

export const AI_PROMPT_VERSION = 'design-svg-v1';

export type AiDesignRequest = {
  /** User's natural-language design description. */
  prompt: string;
  canvas: { widthMm: number; heightMm: number };
  /** Free-form tone hint, e.g. "minimal", "vintage", "childlike". */
  style?: string;
  /** Upper bound on distinct colours the design should use. */
  maxColors?: number;
  locale?: 'zh-CN' | 'en-US';
  /** Zero-based candidate index; lets a provider diversify multiple proposals. */
  variation?: number;
};

export type AiDesignProvenance = {
  provider: string;
  model: string;
  promptVersion: string;
  promptHash: string;
  createdAt: string;
  /** True only when a human/mock generator produced this without a remote model. */
  synthetic: boolean;
};

export type AiDesignResult = {
  schemaVersion: typeof AI_DESIGN_SCHEMA_VERSION;
  title: string;
  /** Complete SVG document; import with importSvg(). */
  svg: string;
  palette: string[];
  notes: string[];
  provenance: AiDesignProvenance;
};

export interface AiDesignProvider {
  readonly id: string;
  readonly model: string;
  readonly synthetic: boolean;
  generate(request: AiDesignRequest, signal?: AbortSignal): Promise<AiDesignResult>;
}

export function hashPrompt(prompt: string): string {
  return fnv1a64(`v${AI_PROMPT_VERSION}:${prompt.trim().replace(/\s+/g, ' ')}`);
}

/** System + user prompt asking a model for a strict JSON SVG design document. */
export function buildAiDesignPrompt(request: AiDesignRequest): {
  system: string;
  user: string;
} {
  const maxColors = request.maxColors ?? 6;
  const system = [
    'You are an embroidery design assistant. Output only JSON, no prose.',
    'The JSON object must have: title (string), svg (string, a complete SVG 1.1 document),',
    'palette (array of #rrggbb strings actually used), notes (array of short strings).',
    'Design rules: simple closed shapes with solid fills, no gradients, no filters, no text,',
    'no strokes (strokes are ignored), at least 0.8mm between separate details,',
    `use at most ${maxColors} flat colours, viewBox="0 0 200 200", white background omitted.`,
    'Shapes must be closed outlines: paths filled with fill-rule="evenodd" for holes.',
  ].join(' ');
  const user = [
    `Design: ${request.prompt.trim()}`,
    request.style ? `Style: ${request.style}` : '',
    `Physical size target: about ${Math.round(request.canvas.widthMm)}mm x ${Math.round(request.canvas.heightMm)}mm.`,
    `Colour limit: ${maxColors}.`,
    typeof request.variation === 'number' && request.variation > 0
      ? `Candidate variation: ${request.variation + 1} (produce a clearly different composition while staying on brief).`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
  return { system, user };
}

function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) return trimmed.slice(firstBrace, lastBrace + 1);
  return trimmed;
}

/** Validate the JSON envelope returned by a design provider. Throws on malformed content. */
export function parseAiDesignResponse(
  text: string,
  provenance: AiDesignProvenance,
): AiDesignResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripCodeFence(text));
  } catch (error) {
    throw new Error(`AI design response is not valid JSON: ${(error as Error).message}`);
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('AI design response must be a JSON object.');
  const record = parsed as Record<string, unknown>;
  const svg = typeof record.svg === 'string' ? record.svg.trim() : '';
  if (!svg.startsWith('<svg') && !svg.startsWith('<?xml')) {
    throw new Error('AI design response is missing a complete <svg> document in "svg".');
  }
  const title = typeof record.title === 'string' && record.title.trim() ? record.title.trim() : 'AI design';
  const paletteRaw = Array.isArray(record.palette) ? record.palette : [];
  const palette = paletteRaw
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim().toLowerCase())
    .filter((value) => /^#[0-9a-f]{6}$/.test(value));
  const notesRaw = Array.isArray(record.notes) ? record.notes : [];
  const notes = notesRaw.filter((value): value is string => typeof value === 'string').map((value) => value.trim());
  return { schemaVersion: AI_DESIGN_SCHEMA_VERSION, title, svg, palette, notes, provenance };
}

export type HttpDesignProviderOptions = {
  endpoint: string;
  apiKey?: string;
  model: string;
  /** Milliseconds before the request is aborted. Default 60000. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  id?: string;
};

/**
 * OpenAI-compatible chat-completions provider. The API key is passed by the
 * caller (main process) and is never persisted by this module.
 */
export function createHttpDesignProvider(options: HttpDesignProviderOptions): AiDesignProvider {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('createHttpDesignProvider: no fetch implementation available');
  return {
    id: options.id ?? 'http-chat',
    model: options.model,
    synthetic: false,
    async generate(request, signal) {
      const { system, user } = buildAiDesignPrompt(request);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(new Error('AI request timed out')), options.timeoutMs ?? 60_000);
      const onAbort = (): void => controller.abort(signal?.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const response = await fetchImpl(options.endpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: options.model,
            temperature: 0.7,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
          }),
          signal: controller.signal,
        });
        if (!response.ok) {
          const body = await response.text().catch(() => '');
          throw new Error(`AI provider HTTP ${response.status}: ${body.slice(0, 300)}`);
        }
        const payload = (await response.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = payload.choices?.[0]?.message?.content;
        if (typeof content !== 'string' || !content.trim()) {
          throw new Error('AI provider returned no message content.');
        }
        return parseAiDesignResponse(content, {
          provider: options.id ?? 'http-chat',
          model: options.model,
          promptVersion: AI_PROMPT_VERSION,
          promptHash: hashPrompt(request.prompt),
          createdAt: new Date().toISOString(),
          synthetic: false,
        });
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', onAbort);
      }
    },
  };
}

type Motif = 'flower' | 'heart' | 'star' | 'leaf' | 'wave' | 'mandala' | 'emblem';

const MOTIF_KEYWORDS: Array<{ motif: Motif; words: string[] }> = [
  { motif: 'flower', words: ['花', '花卉', '玫瑰', 'flower', 'floral', 'rose', 'blossom', 'bloom'] },
  { motif: 'heart', words: ['心', '爱', 'heart', 'love'] },
  { motif: 'star', words: ['星', 'star', 'sparkle'] },
  { motif: 'leaf', words: ['叶', '树', '植', 'leaf', 'leaves', 'tree', 'plant', 'fern'] },
  { motif: 'wave', words: ['浪', '水', '海', 'wave', 'ocean', 'sea', 'water', 'river'] },
  { motif: 'mandala', words: ['曼陀罗', '圆环', 'mandala', 'ring', 'symmetr'] },
];

function detectMotif(prompt: string): Motif {
  const lower = prompt.toLowerCase();
  for (const entry of MOTIF_KEYWORDS) {
    if (entry.words.some((word) => lower.includes(word.toLowerCase()))) return entry.motif;
  }
  return 'emblem';
}

function hashUnit(text: string, salt: string): number {
  const digest = fnv1a64(`${text}:${salt}`);
  const value = Number.parseInt(digest.slice(0, 8), 16);
  return value / 0xffffffff;
}

function hslHex(hueDegrees: number, saturation: number, lightness: number): string {
  const hue = ((hueDegrees % 360) + 360) % 360;
  const s = saturation / 100;
  const l = lightness / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  const toRgb = (r: number, g: number, b: number): string => {
    const toHex = (value: number): string =>
      Math.max(0, Math.min(255, Math.round((value + m) * 255)))
        .toString(16)
        .padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  };
  if (hue < 60) return toRgb(c, x, 0);
  if (hue < 120) return toRgb(x, c, 0);
  if (hue < 180) return toRgb(0, c, x);
  if (hue < 240) return toRgb(0, x, c);
  if (hue < 300) return toRgb(x, 0, c);
  return toRgb(c, 0, x);
}

function motifSvg(motif: Motif, prompt: string, palette: string[]): string {
  const [primary = '#7c3aed', secondary = '#22c55e', accent = '#f59e0b', dark = '#1f2937'] = palette;
  const rotate = Math.round(hashUnit(prompt, 'rotate') * 90);
  const petals = 8 + Math.round(hashUnit(prompt, 'petals') * 4);
  const shapes: string[] = [];
  const petalLoop = (radius: number, width: number, fill: string): string => {
    const items: string[] = [];
    for (let i = 0; i < petals; i += 1) {
      const angle = (360 / petals) * i;
      items.push(
        `<ellipse cx="0" cy="${-radius}" rx="${width}" ry="${Math.round(radius * 1.35)}" fill="${fill}" transform="rotate(${angle})"/>`,
      );
    }
    return items.join('');
  };
  switch (motif) {
    case 'flower':
      shapes.push(`<g transform="translate(100 100) rotate(${rotate})">`);
      shapes.push(petalLoop(42, 13, primary));
      shapes.push(petalLoop(24, 9, secondary));
      shapes.push(`<circle cx="0" cy="0" r="15" fill="${accent}"/>`);
      shapes.push(`<circle cx="0" cy="0" r="7" fill="${dark}"/>`);
      shapes.push('</g>');
      shapes.push(`<path d="M100 142 C 96 162, 104 176, 100 188" stroke="none" fill="${secondary}"/>`);
      break;
    case 'heart':
      shapes.push(
        `<path fill="${primary}" d="M100 178 C 40 140, 24 96, 44 66 C 62 39, 92 44, 100 70 C 108 44, 138 39, 156 66 C 176 96, 160 140, 100 178 Z"/>`,
      );
      shapes.push(
        `<path fill="${accent}" fill-rule="evenodd" d="M100 152 C 62 126, 52 100, 66 82 C 76 69, 92 72, 100 86 C 108 72, 124 69, 134 82 C 148 100, 138 126, 100 152 Z M100 128 C 79 114, 73 100, 80 91 C 86 84, 95 86, 100 95 C 105 86, 114 84, 120 91 C 127 100, 121 114, 100 128 Z"/>`,
      );
      break;
    case 'star':
      shapes.push(`<g transform="translate(100 100) rotate(${rotate})">`);
      shapes.push(
        `<path fill="${primary}" d="M0 -74 L18 -22 L74 -20 L30 14 L45 68 L0 38 L-45 68 L-30 14 L-74 -20 L-18 -22 Z"/>`,
      );
      shapes.push(`<circle cx="0" cy="0" r="16" fill="${accent}"/>`);
      shapes.push('</g>');
      break;
    case 'leaf':
      shapes.push(`<g transform="translate(100 100) rotate(${rotate - 45})">`);
      shapes.push(
        `<path fill="${secondary}" d="M0 -78 C 44 -46, 48 22, 0 78 C -48 22, -44 -46, 0 -78 Z"/>`,
      );
      shapes.push(`<path fill="${primary}" d="M-3 -58 C 22 -32, 22 22, 0 58 L -6 58 C 10 20, 8 -28, -3 -58 Z"/>`);
      shapes.push('</g>');
      shapes.push(`<path fill="${primary}" d="M96 132 C 88 152, 84 172, 86 190 L 94 190 C 92 170, 96 152, 102 138 Z"/>`);
      shapes.push(`<ellipse cx="78" cy="150" rx="16" ry="9" fill="${secondary}" transform="rotate(-25 78 150)"/>`);
      shapes.push(`<ellipse cx="118" cy="166" rx="14" ry="8" fill="${secondary}" transform="rotate(22 118 166)"/>`);
      break;
    case 'wave':
      shapes.push(`<path fill="${primary}" d="M10 120 C 40 92, 70 92, 100 116 C 130 140, 160 140, 190 112 L190 190 L10 190 Z"/>`);
      shapes.push(`<path fill="${secondary}" d="M10 146 C 42 124, 68 124, 100 146 C 132 168, 158 168, 190 142 L190 190 L10 190 Z"/>`);
      shapes.push(`<circle cx="146" cy="66" r="26" fill="${accent}"/>`);
      shapes.push(`<path fill="${accent}" d="M118 92 L174 92 L170 106 L122 106 Z"/>`);
      break;
    case 'mandala':
      shapes.push(`<g transform="translate(100 100) rotate(${rotate})">`);
      for (let ring = 1; ring <= 3; ring += 1) {
        const radius = 26 * ring;
        const fill = ring === 1 ? dark : ring === 2 ? accent : primary;
        for (let i = 0; i < petals; i += 1) {
          const angle = ((360 / petals) * i + ring * 12) * (Math.PI / 180);
          const cx = Math.round(Math.cos(angle) * radius);
          const cy = Math.round(Math.sin(angle) * radius);
          shapes.push(`<circle cx="${cx}" cy="${cy}" r="${Math.max(4, 12 - ring * 2)}" fill="${fill}"/>`);
        }
      }
      shapes.push(`<circle cx="0" cy="0" r="16" fill="${secondary}"/>`);
      shapes.push('</g>');
      break;
    default:
      shapes.push(`<circle cx="100" cy="100" r="74" fill="${primary}"/>`);
      shapes.push(`<circle cx="100" cy="100" r="54" fill="${secondary}"/>`);
      shapes.push(
        `<path fill="${accent}" fill-rule="evenodd" d="M100 38 L150 128 L50 128 Z M100 68 L126 116 L74 116 Z"/>`,
      );
      shapes.push(`<circle cx="100" cy="104" r="10" fill="${dark}"/>`);
      break;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200">${shapes.join('')}</svg>`;
}

/**
 * Deterministic, offline design generator used when no model is configured.
 * It is explicitly marked `synthetic` so provenance never claims model output.
 */
export function createSyntheticDesignProvider(): AiDesignProvider {
  return {
    id: 'synthetic',
    model: 'local-motif-v1',
    synthetic: true,
    async generate(request) {
      const prompt = request.prompt.trim() || 'embroidered emblem';
      const variation = Math.max(0, Math.floor(request.variation ?? 0));
      const seed = `${prompt}|${request.style ?? ''}|v${variation}`;
      const motif = detectMotif(prompt);
      const baseHue = (hashUnit(seed, 'hue') * 360 + variation * 47) % 360;
      const palette = [
        hslHex(baseHue, 62, 46),
        hslHex(baseHue + 148, 54, 42),
        hslHex(baseHue + 48, 78, 52),
        hslHex(baseHue + 18, 30, 18),
      ].slice(0, Math.max(2, Math.min(4, request.maxColors ?? 4)));
      const svg = motifSvg(motif, seed, palette);
      return {
        schemaVersion: AI_DESIGN_SCHEMA_VERSION,
        title: `${motif} · ${prompt.slice(0, 24)}${variation > 0 ? ` · 方案 ${variation + 1}` : ''}`,
        svg,
        palette,
        notes: [
          'Offline synthetic generator: geometry is deterministic and derived from the prompt, style and candidate index, not from a model.',
          'Import the design, review the shapes, then digitize; adjust density and underlay before exporting.',
        ],
        provenance: {
          provider: 'synthetic',
          model: 'local-motif-v1',
          promptVersion: AI_PROMPT_VERSION,
          promptHash: hashPrompt(prompt),
          createdAt: new Date().toISOString(),
          synthetic: true,
        },
      };
    },
  };
}
