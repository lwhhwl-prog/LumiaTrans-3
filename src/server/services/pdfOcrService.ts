/**
 * Lumina Translate — Hybrid Scanned PDF Multimodal AI OCR Service
 * Server-side only (@google/genai with User-Agent: 'aistudio-build', default model: 'gemini-4-hydrogen').
 */

import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { getLanguageSpec, ALLOWED_TARGET_LANG_SET } from '../../shared/languages/index';

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_BASE64_LEN = 8 * 1024 * 1024; // ~6 MB decoded image cap
const DEFAULT_OCR_MODEL = 'gemini-4-hydrogen';

export interface OcrExtractedBlock {
  kind: 'heading' | 'paragraph' | 'list_item' | 'blockquote' | 'math_display' | 'table' | 'code';
  text: string;
  headingLevel?: number;
  bbox?: [number, number, number, number];
}

export interface PdfPageOcrResult {
  pageNumber: number;
  blocks: OcrExtractedBlock[];
  rawText: string;
  model: string;
  elapsedMs: number;
}

let sharedOcrAi: GoogleGenAI | null = null;
function getOcrAiClient(): GoogleGenAI {
  if (!sharedOcrAi) {
    sharedOcrAi = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return sharedOcrAi;
}

export function validateOcrRequestInput(body: Record<string, unknown>): {
  ok: true;
  pageNumber: number;
  mimeType: string;
  base64Data: string;
  langHint: string;
} | { ok: false; error: string } {
  const pageNumber = Math.max(1, Math.min(5000, Math.floor(Number(body.pageNumber) || 1)));
  const rawImage =
    typeof body.imageData === 'string'
      ? body.imageData.trim()
      : typeof body.imageBase64 === 'string'
        ? body.imageBase64.trim()
        : '';
  if (!rawImage) {
    return { ok: false, error: '缺少页面图像数据（imageData）' };
  }

  let mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : 'image/jpeg';
  let base64Data = rawImage;

  const dataUrlMatch = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(rawImage);
  if (dataUrlMatch) {
    mimeType = dataUrlMatch[1].toLowerCase();
    base64Data = dataUrlMatch[2].replace(/\s+/g, '');
  } else {
    base64Data = rawImage.replace(/\s+/g, '');
  }

  if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
    return { ok: false, error: '仅支持 JPEG / PNG / WebP 页面图像用于 OCR 识别。' };
  }
  if (base64Data.length < 64 || base64Data.length > MAX_BASE64_LEN) {
    return { ok: false, error: '页面图像体积异常（需小于 6 MB）。' };
  }

  const rawHint = typeof body.langHint === 'string' ? body.langHint.trim() : '';
  const langHint = ALLOWED_TARGET_LANG_SET.has(rawHint) ? rawHint : '';

  return { ok: true, pageNumber, mimeType, base64Data, langHint };
}

const OCR_MODEL_CHAIN = ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'] as const;
const OCR_TIMEOUT_MS = 25_000;

export async function runMultimodalPdfPageOcr(params: {
  pageNumber: number;
  mimeType: string;
  base64Data: string;
  langHint?: string;
}): Promise<PdfPageOcrResult> {
  if (!process.env.GEMINI_API_KEY?.trim()) {
    throw Object.assign(
      new Error('多模态 OCR 需要服务端 GEMINI_API_KEY 就绪，请在 Settings > Secrets 配置后重试。'),
      { statusCode: 424, missingEnv: 'GEMINI_API_KEY' },
    );
  }

  const startedAt = Date.now();
  const ai = getOcrAiClient();
  const hintNote = params.langHint
    ? `Primary document language hint: ${getLanguageSpec(params.langHint).englishName}.`
    : 'Auto-detect document language (supports Chinese, English, Japanese, Korean, French, German, Spanish, etc.).';

  const prompt = [
    'You are a high-precision academic document OCR and reading-order layout engine.',
    hintNote,
    'Extract ALL readable content from this PDF page in natural human reading order (handle two-column layouts column-by-column).',
    'Rules:',
    '- Preserve exact original wording and language; do NOT translate.',
    '- Merge broken intra-paragraph line breaks cleanly; strip hyphenation across line wraps.',
    '- Omit repetitive running page headers, page numbers, and decorative watermarks.',
    '- Classify each block as heading, paragraph, list_item, blockquote, math_display (clean LaTeX without $$ wrappers), table (clean Markdown pipe table), or code.',
    '- For inline math inside paragraphs, wrap expressions in $...$ LaTeX.',
    '- Include a normalized bounding box "bbox": [ymin, xmin, ymax, xmax] with integers 0..1000 (top-left origin) tightly enclosing each block.',
    '- Return valid JSON matching the schema.',
  ].join('\n');

  let response: { text?: string } | null = null;
  let usedModel: string = DEFAULT_OCR_MODEL;
  let lastError: unknown = null;

  for (const candidate of OCR_MODEL_CHAIN) {
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    try {
      const thinkingLevel =
        candidate === 'gemini-3.5-flash-lite' ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW;
      const callPromise = ai.models.generateContent({
        model: candidate,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: params.mimeType,
                data: params.base64Data,
              },
            },
            { text: prompt },
          ],
        },
        config: {
          thinkingConfig: { thinkingLevel },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              blocks: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    kind: {
                      type: Type.STRING,
                      description: 'One of: heading, paragraph, list_item, blockquote, math_display, table, code',
                    },
                    headingLevel: {
                      type: Type.INTEGER,
                      description: 'Heading level 1-4 when kind is heading',
                    },
                    text: {
                      type: Type.STRING,
                      description: 'Extracted clean text, LaTeX (for math_display), or Markdown pipe table (for table)',
                    },
                    bbox: {
                      type: Type.ARRAY,
                      items: { type: Type.INTEGER },
                      description: 'Tight normalized bounding box [ymin, xmin, ymax, xmax] in 0..1000 scale',
                    },
                  },
                  required: ['kind', 'text'],
                },
              },
            },
            required: ['blocks'],
          },
        },
      });
      response = await Promise.race([
        callPromise,
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(
            () => reject(Object.assign(new Error(`OCR 识别超时（>${OCR_TIMEOUT_MS / 1000}s）`), { statusCode: 504 })),
            OCR_TIMEOUT_MS,
          );
        }),
      ]);
      usedModel = candidate;
      break;
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (!/503|504|429|404|UNAVAILABLE|NOT_FOUND|RESOURCE_EXHAUSTED|high demand|超时/i.test(msg)) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 350));
    } finally {
      if (timeoutHandle !== null) clearTimeout(timeoutHandle);
    }
  }

  if (!response) {
    throw lastError instanceof Error
      ? lastError
      : Object.assign(new Error('扫描页视觉 OCR 暂时不可用，请稍后重试。'), { statusCode: 503 });
  }

  const rawJson = (response.text ?? '{}').trim();
  let parsedBlocks: OcrExtractedBlock[] = [];
  try {
    const parsed = JSON.parse(rawJson) as { blocks?: Array<Record<string, unknown>> };
    const validKinds = new Set(['heading', 'paragraph', 'list_item', 'blockquote', 'math_display', 'table', 'code']);
    if (Array.isArray(parsed.blocks)) {
      parsedBlocks = parsed.blocks
        .map((b): OcrExtractedBlock | null => {
          const text = typeof b?.text === 'string' ? b.text.trim() : '';
          if (!text) return null;
          const kind = validKinds.has(String(b?.kind))
            ? (String(b.kind) as OcrExtractedBlock['kind'])
            : 'paragraph';
          const level =
            kind === 'heading'
              ? Math.min(4, Math.max(1, Number(b?.headingLevel) || 2))
              : undefined;
          let bbox: [number, number, number, number] | undefined;
          if (Array.isArray(b?.bbox) && b.bbox.length === 4) {
            const nums = b.bbox.map((v) => Math.round(Number(v)));
            if (
              nums.every((n) => Number.isFinite(n)) &&
              nums[2] > nums[0] + 2 &&
              nums[3] > nums[1] + 2
            ) {
              bbox = [
                Math.max(0, Math.min(1000, nums[0])),
                Math.max(0, Math.min(1000, nums[1])),
                Math.max(0, Math.min(1000, nums[2])),
                Math.max(0, Math.min(1000, nums[3])),
              ];
            }
          }
          return {
            kind,
            text,
            ...(level ? { headingLevel: level } : {}),
            ...(bbox ? { bbox } : {}),
          };
        })
        .filter((x): x is OcrExtractedBlock => x !== null);
    }
  } catch {
    if (rawJson && rawJson !== '{}') {
      parsedBlocks = rawJson
        .split(/\n{2,}/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((text) => ({ kind: 'paragraph', text }));
    }
  }

  return {
    pageNumber: params.pageNumber,
    blocks: parsedBlocks,
    rawText: parsedBlocks.map((b) => b.text).join('\n\n'),
    model: usedModel,
    elapsedMs: Date.now() - startedAt,
  };
}
