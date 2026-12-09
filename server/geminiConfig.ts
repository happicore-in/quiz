import { GoogleGenAI } from '@google/genai';
import { OcrProcessingError } from './ocrErrors.ts';

export const GEMINI_OCR_MODEL = 'gemini-4-hydrogen';

const PLACEHOLDER_VALUES = new Set(['MY_GEMINI_API_KEY', 'YOUR_GEMINI_API_KEY', '']);

function sanitizeSecret(raw: string | undefined): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || PLACEHOLDER_VALUES.has(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Reads the existing Hydrogen secret `GeminiAPIKey` and maps it internally to
 * `process.env.GEMINI_API_KEY` so all backend modules share a single resolved key.
 * Never logs, prints, or returns the secret outside server memory.
 */
export function syncGeminiApiKeyFromEnv(): 'GeminiAPIKey' | 'GEMINI_API_KEY' | 'none' {
  const fromHydrogenSecret = sanitizeSecret(process.env.GeminiAPIKey);
  if (fromHydrogenSecret) {
    process.env.GEMINI_API_KEY = fromHydrogenSecret;
    return 'GeminiAPIKey';
  }

  const fromStandardEnv = sanitizeSecret(process.env.GEMINI_API_KEY);
  if (fromStandardEnv) {
    return 'GEMINI_API_KEY';
  }

  return 'none';
}

export function resolveGeminiApiKey(): string | null {
  const source = syncGeminiApiKeyFromEnv();
  if (source === 'none') return null;
  return sanitizeSecret(process.env.GEMINI_API_KEY);
}

export function isGeminiConfigured(): boolean {
  return Boolean(resolveGeminiApiKey());
}

/**
 * Safe non-sensitive metadata for health diagnostics (never includes key material).
 */
export function getGeminiConfigStatus(): {
  configured: boolean;
  secretSource: 'GeminiAPIKey' | 'GEMINI_API_KEY' | 'none';
  model: string;
} {
  const secretSource = syncGeminiApiKeyFromEnv();
  return {
    configured: secretSource !== 'none',
    secretSource,
    model: GEMINI_OCR_MODEL,
  };
}

export function createGeminiClient(): GoogleGenAI {
  const apiKey = resolveGeminiApiKey();
  if (!apiKey) {
    throw new OcrProcessingError(
      'Gemini API key secret (GeminiAPIKey / GEMINI_API_KEY) is not accessible to the server runtime. Verify environment secret binding or use Tesseract.js OCR.',
      503,
      false
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export async function verifyGeminiConnectivity(): Promise<{
  ok: boolean;
  model: string;
  secretSource: 'GeminiAPIKey' | 'GEMINI_API_KEY' | 'none';
  latencyMs: number;
  responsePreview?: string;
  error?: string;
}> {
  const status = getGeminiConfigStatus();
  const started = Date.now();
  if (!status.configured) {
    return {
      ok: false,
      model: GEMINI_OCR_MODEL,
      secretSource: status.secretSource,
      latencyMs: Date.now() - started,
      error: 'GeminiAPIKey / GEMINI_API_KEY is not accessible to the backend environment.',
    };
  }

  try {
    const ai = createGeminiClient();
    const res = await ai.models.generateContent({
      model: GEMINI_OCR_MODEL,
      contents: 'Reply with exactly: OK',
    });
    const text = (res.text ?? '').trim();
    return {
      ok: Boolean(text),
      model: GEMINI_OCR_MODEL,
      secretSource: status.secretSource,
      latencyMs: Date.now() - started,
      responsePreview: text.slice(0, 40),
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      model: GEMINI_OCR_MODEL,
      secretSource: status.secretSource,
      latencyMs: Date.now() - started,
      error: rawMsg.slice(0, 240),
    };
  }
}
