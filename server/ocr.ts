import { Type } from '@google/genai';
import {
  computeExtractionStatus,
  parseAnswerKeyText,
  parseRawQuestionText,
  parseSingleQuestionBlock,
  type ExtractionStatus,
  type ParsedAnswerItem,
  type ParsedQuestionItem,
} from './parser.ts';
import { OcrProcessingError } from './ocrErrors.ts';
import {
  createGeminiClient,
  GEMINI_OCR_MODEL,
  getGeminiConfigStatus,
  isGeminiConfigured,
  verifyGeminiConnectivity,
} from './geminiConfig.ts';
import {
  getTesseractHealth,
  recognizeImageWithTesseract,
  terminateTesseractWorker,
  type OcrLanguageOption,
  type TesseractHealthReport,
} from './tesseractOcr.ts';

export {
  isGeminiConfigured,
  OcrProcessingError,
  terminateTesseractWorker,
  verifyGeminiConnectivity,
  type OcrLanguageOption,
  type TesseractHealthReport,
};

export type OcrProviderSetting = 'auto' | 'pdfjs' | 'tesseract' | 'gemini';
export type ResolvedOcrProvider = 'pdfjs' | 'tesseract' | 'gemini';

export interface ImagePartInput {
  mimeType: string;
  base64Data: string;
  pageNumber?: number;
}

export interface OcrPageReport {
  pageNumber: number;
  provider: ResolvedOcrProvider;
  confidence: number | null;
  lowConfidence: boolean;
  durationMs: number;
  preprocessingApplied: string[];
  warnings: string[];
  extractedCount: number;
  rawTextPreview: string;
  fallbackReason?: string | null;
}

export interface OcrRuntimeOptions {
  provider?: OcrProviderSetting;
  language?: OcrLanguageOption;
  geminiFallbackEnabled?: boolean;
  preprocess?: boolean;
}

export interface OcrSystemHealth {
  tesseract: TesseractHealthReport;
  providers: {
    pdfjs: { available: true; description: string };
    tesseract: { available: boolean; reason: string | null; description: string };
    gemini: {
      available: boolean;
      configured: boolean;
      fallbackEnabled: boolean;
      model: string;
      secretSource: 'GeminiAPIKey' | 'GEMINI_API_KEY' | 'none';
      description: string;
    };
  };
  configuredProvider: OcrProviderSetting;
  configuredLanguage: OcrLanguageOption;
  preprocessEnabled: boolean;
  noWindowsExecutableRequired: true;
}

interface GeminiStructuredMcqRaw {
  questionNumber?: number | null;
  questionText?: string | null;
  originalText?: string | null;
  englishTranslation?: string | null;
  optionA?: string | null;
  optionB?: string | null;
  optionC?: string | null;
  optionD?: string | null;
  explanation?: string | null;
  difficulty?: string | null;
  sectionLabel?: string | null;
  pageNumber?: number | null;
  extractionStatus?: string | null;
  flaggedIssues?: string[] | null;
}

function classifyGeminiError(err: unknown, contextLabel: string): OcrProcessingError {
  if (err instanceof OcrProcessingError) return err;
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();

  if (lower.includes('gemini_api_key is not configured') || lower.includes('gemini api key secret')) {
    return new OcrProcessingError(raw, 503, false);
  }
  if (
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('unauthenticated') ||
    lower.includes(' 401') ||
    lower.includes(' 403')
  ) {
    return new OcrProcessingError(
      `${contextLabel}: Gemini API authentication failed. Verify the configured backend Gemini secret.`,
      502,
      false
    );
  }
  if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota') || lower.includes('rate')) {
    return new OcrProcessingError(
      `${contextLabel}: Gemini OCR rate limit or quota reached. Retry this page shortly.`,
      429,
      true
    );
  }
  if (
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('timeout') ||
    lower.includes('econnreset') ||
    lower.includes('fetch failed') ||
    lower.includes('network')
  ) {
    return new OcrProcessingError(
      `${contextLabel}: Temporary Gemini OCR network/service error. Retry this page.`,
      503,
      true
    );
  }
  return new OcrProcessingError(`${contextLabel}: ${raw || 'OCR processing failed.'}`, 502, true);
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withOcrRetries<T>(fn: () => Promise<T>, contextLabel: string, maxRetries = 2): Promise<T> {
  let lastError: OcrProcessingError | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const classified = classifyGeminiError(err, contextLabel);
      lastError = classified;
      if (!classified.retryable || attempt === maxRetries) {
        throw classified;
      }
      await sleep(700 * Math.pow(2, attempt));
    }
  }
  throw lastError ?? new OcrProcessingError(`${contextLabel}: OCR failed.`, 500, true);
}

function parseJsonStrict<T>(rawText: string | undefined, contextLabel: string): T {
  const trimmed = (rawText ?? '').trim();
  if (!trimmed) {
    throw new OcrProcessingError(
      `${contextLabel}: OCR returned an empty response instead of structured text. Retry the page.`,
      502,
      true
    );
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new OcrProcessingError(
      `${contextLabel}: OCR output was truncated or malformed JSON. Retry this page.`,
      502,
      true
    );
  }
}

export function normalizeProviderSetting(value: unknown): OcrProviderSetting {
  if (value === 'auto' || value === 'pdfjs' || value === 'tesseract' || value === 'gemini') {
    return value;
  }
  return 'auto';
}

export function normalizeLanguageOption(value: unknown): OcrLanguageOption {
  if (value === 'hin+eng' || value === 'eng' || value === 'hin') {
    return value;
  }
  return 'hin+eng';
}

function decodeBase64Image(img: ImagePartInput, contextLabel: string): Buffer {
  const raw = String(img.base64Data ?? '').trim();
  if (!raw) {
    throw new OcrProcessingError(`${contextLabel}: Missing image data.`, 400, false);
  }
  const stripped = raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : raw;
  const buf = Buffer.from(stripped, 'base64');
  if (buf.length < 16) {
    throw new OcrProcessingError(`${contextLabel}: Image data is empty or corrupted.`, 400, false);
  }
  return buf;
}

function buildVerbatimSourcePreview(q: {
  questionNumber: number;
  originalText: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
}): string {
  const lines = [`${q.questionNumber}. ${q.originalText}`];
  if (q.optionA) lines.push(`A. ${q.optionA}`);
  if (q.optionB) lines.push(`B. ${q.optionB}`);
  if (q.optionC) lines.push(`C. ${q.optionC}`);
  if (q.optionD) lines.push(`D. ${q.optionD}`);
  return lines.join('\n').trim();
}

const GEMINI_MCQ_RESPONSE_SCHEMA = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: {
      questionNumber: { type: Type.INTEGER },
      questionText: { type: Type.STRING },
      englishTranslation: { type: Type.STRING, nullable: true },
      optionA: { type: Type.STRING, nullable: true },
      optionB: { type: Type.STRING, nullable: true },
      optionC: { type: Type.STRING, nullable: true },
      optionD: { type: Type.STRING, nullable: true },
      pageNumber: { type: Type.INTEGER, nullable: true },
      sectionLabel: { type: Type.STRING, nullable: true },
      explanation: { type: Type.STRING, nullable: true },
      difficulty: { type: Type.STRING, nullable: true },
      extractionStatus: { type: Type.STRING },
      flaggedIssues: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
    },
    required: [
      'questionNumber',
      'questionText',
      'optionA',
      'optionB',
      'optionC',
      'optionD',
      'extractionStatus',
      'flaggedIssues',
    ],
  },
};

function mapGeminiStructuredItems(
  parsed: GeminiStructuredMcqRaw[],
  defaultPageNum: number | null,
  sourceTextForGrounding?: string
): ParsedQuestionItem[] {
  const normalizedSource = sourceTextForGrounding
    ? sourceTextForGrounding.toLowerCase().replace(/\s+/g, ' ')
    : null;

  // Guard against hallucination when running on source text: verify significant option tokens exist in source
  const isGroundedInSource = (val: string): boolean => {
    if (!normalizedSource) return true;
    const clean = val.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!clean) return false;
    if (normalizedSource.includes(clean)) return true;
    const words = clean.split(/[^a-z0-9\u0900-\u097f]+/i).filter((w) => w.length >= 2);
    if (words.length === 0) return normalizedSource.includes(clean.slice(0, 1));
    const matched = words.filter((w) => normalizedSource.includes(w)).length;
    return matched / words.length >= 0.6;
  };

  const results = parsed.map((q, idx) => {
    const issues = Array.isArray(q.flaggedIssues)
      ? q.flaggedIssues.map((s) => String(s).trim()).filter(Boolean)
      : [];

    const orig = String(q.questionText ?? q.originalText ?? '').trim();
    const cleanOpt = (rawVal: string | null | undefined, label: string): string => {
      if (rawVal === null || rawVal === undefined) return '';
      const trimmed = String(rawVal).trim();
      if (!trimmed || trimmed.toLowerCase() === 'null') return '';
      if (normalizedSource && !isGroundedInSource(trimmed)) {
        const note = `Unverified Option ${label} rejected (not found verbatim in source text)`;
        if (!issues.includes(note)) issues.push(note);
        return '';
      }
      return trimmed;
    };

    const optA = cleanOpt(q.optionA, 'A');
    const optB = cleanOpt(q.optionB, 'B');
    const optC = cleanOpt(q.optionC, 'C');
    const optD = cleanOpt(q.optionD, 'D');

    if (!orig && !issues.includes('Missing question text')) issues.push('Missing question text');
    if (!optA && !issues.includes('Missing Option A')) issues.push('Missing Option A');
    if (!optB && !issues.includes('Missing Option B')) issues.push('Missing Option B');
    if (!optC && !issues.includes('Missing Option C')) issues.push('Missing Option C');
    if (!optD && !issues.includes('Missing Option D')) issues.push('Missing Option D');

    const qNum =
      typeof q.questionNumber === 'number' && Number.isFinite(q.questionNumber) && q.questionNumber > 0
        ? Math.round(q.questionNumber)
        : idx + 1;
    const pageNum =
      typeof q.pageNumber === 'number' && Number.isFinite(q.pageNumber) && q.pageNumber > 0
        ? Math.round(q.pageNumber)
        : defaultPageNum;

    const item: ParsedQuestionItem = {
      questionNumber: qNum,
      originalText: orig,
      englishTranslation: q.englishTranslation?.trim() || null,
      optionA: optA,
      optionB: optB,
      optionC: optC,
      optionD: optD,
      explanation: q.explanation?.trim() || null,
      difficulty: q.difficulty?.trim() || null,
      sectionLabel: q.sectionLabel?.trim() || null,
      pageNumber: pageNum,
      rawSourceText:
        sourceTextForGrounding && parsed.length === 1
          ? sourceTextForGrounding.trim()
          : buildVerbatimSourcePreview({
              questionNumber: qNum,
              originalText: orig,
              optionA: optA,
              optionB: optB,
              optionC: optC,
              optionD: optD,
            }),
      extractionProvider: 'gemini',
      flaggedIssues: issues,
    };

    // Respect Gemini's needs_review flag if present, while computing accurate duplicate/incomplete status
    let status: ExtractionStatus = computeExtractionStatus(item);
    if (status === 'extracted' && q.extractionStatus === 'needs_review') {
      status = 'needs_review';
    }
    item.extractionStatus = status;
    return item;
  });

  // Detect duplicate question numbers in the same Gemini extraction response
  const counts = new Map<number, number>();
  for (const it of results) {
    counts.set(it.questionNumber, (counts.get(it.questionNumber) ?? 0) + 1);
  }
  for (const it of results) {
    if ((counts.get(it.questionNumber) ?? 0) > 1) {
      const note = `Duplicate question number (Q${it.questionNumber}) in source paper`;
      if (!it.flaggedIssues.includes(note)) it.flaggedIssues.push(note);
      it.extractionStatus = computeExtractionStatus(it);
    }
  }

  return results;
}

export async function extractQuestionsFromImages(images: ImagePartInput[]): Promise<ParsedQuestionItem[]> {
  const ai = createGeminiClient();
  const pageTag =
    images.length === 1 && images[0]?.pageNumber
      ? `Page ${images[0].pageNumber}`
      : `${images.length} page(s)`;

  const parts: Array<{ inlineData: { mimeType: string; data: string } } | { text: string }> = images.map((img) => ({
    inlineData: {
      mimeType: img.mimeType,
      data: img.base64Data,
    },
  }));

  parts.push({
    text:
      'Perform strict verbatim OCR and structured MCQ extraction on the provided question paper page(s). ' +
      'Preserve exact wording, Hindi (Devanagari), English, mathematical notation, fractions, powers, roots, tables, statements, Assertion/Reason, Match-the-Following lists, and printed question numbering. ' +
      'Map options (A)/(B)/(C)/(D), (क)/(ख)/(ग)/(घ), or (१)/(२)/(३)/(४) into optionA, optionB, optionC, optionD. ' +
      'STRICT RULES: Extract ONLY what is visibly printed in the image. NEVER create new questions. NEVER invent or complete missing options. NEVER guess unclear words or symbols. ' +
      'Return null for any option that is genuinely missing or unreadable in the source image and explain the exact issue in flaggedIssues. ' +
      'Set extractionStatus to "extracted" when complete and clear, "incomplete" if any option or stem is missing, or "needs_review" if any text is uncertain.',
  });

  const parsed = await withOcrRetries(async () => {
    const response = await ai.models.generateContent({
      model: GEMINI_OCR_MODEL,
      contents: { parts },
      config: {
        systemInstruction:
          'You are a strict verbatim OCR document extractor for examination papers. Extract ONLY what is literally printed in the source. Never invent questions, options, words, or mathematical symbols. Use null for genuinely missing options and flag uncertain content in flaggedIssues.',
        responseMimeType: 'application/json',
        responseSchema: GEMINI_MCQ_RESPONSE_SCHEMA,
      },
    });
    return parseJsonStrict<GeminiStructuredMcqRaw[]>(response.text, `Question OCR (${pageTag})`);
  }, `Question OCR (${pageTag})`);

  if (!Array.isArray(parsed)) {
    throw new OcrProcessingError(`Question OCR (${pageTag}): Invalid response structure from OCR service.`, 502, true);
  }

  const singlePageNum = images.length === 1 && images[0]?.pageNumber ? images[0].pageNumber : null;
  return mapGeminiStructuredItems(parsed, singlePageNum);
}

export async function extractQuestionsFromImagesWithProvider(
  images: ImagePartInput[],
  options: OcrRuntimeOptions = {}
): Promise<{
  items: ParsedQuestionItem[];
  provider: ResolvedOcrProvider;
  pageReports: OcrPageReport[];
  rawText: string;
}> {
  const providerSetting = normalizeProviderSetting(options.provider);
  const language = normalizeLanguageOption(options.language);
  const preprocess = options.preprocess !== false;
  const geminiFallbackEnabled = Boolean(options.geminiFallbackEnabled);

  if (providerSetting === 'pdfjs') {
    throw new OcrProcessingError(
      'OCR provider is set to PDF.js (native text PDFs only). Switch OCR Provider to Auto, Tesseract.js, or Gemini Vision in Settings to process scanned pages or images.',
      400,
      false
    );
  }

  if (providerSetting === 'gemini') {
    const started = Date.now();
    const items = await extractQuestionsFromImages(images);
    const durationMs = Date.now() - started;
    const pageReports: OcrPageReport[] = images.map((img, i) => ({
      pageNumber: img.pageNumber ?? i + 1,
      provider: 'gemini',
      confidence: null,
      lowConfidence: false,
      durationMs: Math.round(durationMs / Math.max(1, images.length)),
      preprocessingApplied: [],
      warnings: [],
      extractedCount:
        images.length === 1
          ? items.length
          : items.filter((q) => q.pageNumber === (img.pageNumber ?? i + 1)).length,
      rawTextPreview: '',
      fallbackReason: null,
    }));
    return {
      items,
      provider: 'gemini',
      pageReports,
      rawText: items.map((q) => q.rawSourceText || `${q.questionNumber}. ${q.originalText}`).join('\n\n'),
    };
  }

  // 'auto' or 'tesseract': run cloud-local Tesseract.js WASM sequentially per page,
  // then parse across page boundaries with [[PAGE:N]] markers so multi-page questions stay intact!
  const pageReports: OcrPageReport[] = [];
  const tesseractPages: Array<{
    pageNumber: number;
    text: string;
    confidence: number;
    lowConfidence: boolean;
    warnings: string[];
  }> = [];
  const fallbackGeminiItems: ParsedQuestionItem[] = [];
  let effectiveProvider: ResolvedOcrProvider = 'tesseract';

  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const pageNum = img.pageNumber ?? i + 1;
    const contextLabel = `Tesseract OCR (Page ${pageNum})`;

    try {
      const buf = decodeBase64Image(img, contextLabel);
      const ocr = await recognizeImageWithTesseract(buf, {
        language,
        preprocess,
        pageNumber: pageNum,
      });

      tesseractPages.push({
        pageNumber: pageNum,
        text: ocr.text,
        confidence: ocr.confidence,
        lowConfidence: ocr.lowConfidence,
        warnings: ocr.warnings,
      });

      pageReports.push({
        pageNumber: pageNum,
        provider: 'tesseract',
        confidence: ocr.confidence,
        lowConfidence: ocr.lowConfidence,
        durationMs: ocr.durationMs,
        preprocessingApplied: ocr.preprocessingApplied,
        warnings: [...ocr.warnings],
        extractedCount: 0,
        rawTextPreview: ocr.text.slice(0, 400),
        fallbackReason: null,
      });
    } catch (err) {
      // ONLY fall back to Gemini if providerSetting === 'auto' AND explicitly enabled AND configured
      if (providerSetting === 'auto' && geminiFallbackEnabled && isGeminiConfigured()) {
        const reason = err instanceof Error ? err.message : 'Tesseract OCR failed';
        const fallbackStart = Date.now();
        const geminiItems = await extractQuestionsFromImages([img]);
        effectiveProvider = 'gemini';
        fallbackGeminiItems.push(
          ...geminiItems.map((q) => ({
            ...q,
            pageNumber: pageNum,
          }))
        );
        pageReports.push({
          pageNumber: pageNum,
          provider: 'gemini',
          confidence: null,
          lowConfidence: false,
          durationMs: Date.now() - fallbackStart,
          preprocessingApplied: [],
          warnings: [`Explicit Gemini fallback used after Tesseract error: ${reason}`],
          extractedCount: geminiItems.length,
          rawTextPreview: '',
          fallbackReason: reason,
        });
      } else {
        throw err;
      }
    }
  }

  // Combine Tesseract pages with [[PAGE:N]] markers so questions spanning page breaks stay intact
  const markedTesseractText = tesseractPages
    .filter((p) => p.text.trim().length > 0)
    .map((p) => `[[PAGE:${p.pageNumber}]]\n${p.text}`)
    .join('\n');

  const pageMetaByNum = new Map(tesseractPages.map((p) => [p.pageNumber, p]));
  let parsedTesseractItems = parseRawQuestionText(markedTesseractText, 'tesseract').map((q) => {
    const pNum = q.pageNumber ?? tesseractPages[0]?.pageNumber ?? 1;
    const meta = pageMetaByNum.get(pNum);
    const issues = [...(q.flaggedIssues ?? [])];
    if (meta?.lowConfidence && !issues.some((x) => x.toLowerCase().includes('low ocr confidence'))) {
      issues.push(`Low OCR confidence (${meta.confidence}%) on Page ${pNum} — verify manually`);
    }
    const updated: ParsedQuestionItem = {
      ...q,
      pageNumber: pNum,
      extractionProvider: 'tesseract',
      flaggedIssues: issues,
    };
    updated.extractionStatus = computeExtractionStatus(updated);
    return updated;
  });

  // Optional Gemini Vision recovery ONLY when providerSetting === 'auto' AND geminiFallbackEnabled AND configured,
  // and Tesseract yielded zero questions or mostly incomplete options on pages with readable content
  if (
    providerSetting === 'auto' &&
    geminiFallbackEnabled &&
    isGeminiConfigured() &&
    tesseractPages.length > 0
  ) {
    const incompleteRatio =
      parsedTesseractItems.length === 0
        ? 1
        : parsedTesseractItems.filter((q) => q.extractionStatus === 'incomplete').length /
          parsedTesseractItems.length;

    if (parsedTesseractItems.length === 0 || incompleteRatio >= 0.5) {
      try {
        const targetImgs = images.filter((img, idx) =>
          tesseractPages.some((tp) => tp.pageNumber === (img.pageNumber ?? idx + 1))
        );
        if (targetImgs.length > 0 && targetImgs.length <= 4) {
          const assisted = await extractQuestionsFromImages(targetImgs);
          const assistedComplete = assisted.filter((q) => q.extractionStatus === 'extracted').length;
          const tessComplete = parsedTesseractItems.filter((q) => q.extractionStatus === 'extracted').length;
          if (assisted.length > 0 && assistedComplete > tessComplete) {
            parsedTesseractItems = assisted;
            effectiveProvider = 'gemini';
            for (const rep of pageReports) {
              if (rep.provider === 'tesseract') {
                rep.warnings.push('Gemini Vision assisted structured MCQ recovery after incomplete Tesseract option parsing.');
              }
            }
          }
        }
      } catch {
        // Keep Tesseract result intact if optional Gemini assist fails
      }
    }
  }

  // Update per-page extracted counts and warnings
  for (const rep of pageReports) {
    if (rep.provider === 'tesseract') {
      const countForPage = parsedTesseractItems.filter((q) => q.pageNumber === rep.pageNumber).length;
      rep.extractedCount = countForPage;
      const meta = pageMetaByNum.get(rep.pageNumber);
      if (meta && meta.text.trim() && countForPage === 0) {
        rep.warnings.push(
          `Text was extracted on Page ${rep.pageNumber}, but no standard numbered MCQ blocks were detected.`
        );
      }
    }
  }

  const allItems = [...parsedTesseractItems, ...fallbackGeminiItems];

  return {
    items: allItems,
    provider: effectiveProvider,
    pageReports,
    rawText: markedTesseractText || allItems.map((q) => q.rawSourceText || q.originalText).join('\n\n'),
  };
}

export async function structureQuestionsFromExtractedText(rawText: string): Promise<ParsedQuestionItem[]> {
  const ai = createGeminiClient();

  const parsed = await withOcrRetries(async () => {
    const response = await ai.models.generateContent({
      model: GEMINI_OCR_MODEL,
      contents:
        'Extract all MCQs strictly verbatim from the following source text. ' +
        'Preserve exact wording, Hindi (Devanagari), English, mathematical notation, statements, Assertion/Reason, Match-the-Following tables, and question numbers. ' +
        'NEVER create new questions, NEVER invent missing options, NEVER guess unclear words or symbols. ' +
        'Use null for genuinely missing options and record any uncertainty in flaggedIssues.\n\n' +
        rawText,
      config: {
        systemInstruction:
          'You are a strict verbatim MCQ parser. Extract ONLY questions and options literally present in the provided source text. Never fabricate or complete missing options. Use null for missing options and flag uncertain content in flaggedIssues.',
        responseMimeType: 'application/json',
        responseSchema: GEMINI_MCQ_RESPONSE_SCHEMA,
      },
    });
    return parseJsonStrict<GeminiStructuredMcqRaw[]>(response.text, 'Text Structuring');
  }, 'Text Structuring');

  if (!Array.isArray(parsed)) {
    throw new OcrProcessingError('Text Structuring: Invalid response structure.', 502, true);
  }

  return mapGeminiStructuredItems(parsed, null, rawText);
}

/**
 * Reprocesses a single question from its original rawSourceText and/or original PDF page image.
 * Strictly verbatim: never fabricates missing options; never auto-verifies.
 */
export async function reprocessSingleQuestion(input: {
  rawSourceText: string;
  questionNumberHint?: number;
  pageNumber?: number | null;
  sectionLabel?: string | null;
  pageImage?: ImagePartInput | null;
  useGemini?: boolean;
  language?: OcrLanguageOption;
  preprocess?: boolean;
}): Promise<{ item: ParsedQuestionItem; provider: ResolvedOcrProvider }> {
  const raw = (input.rawSourceText ?? '').trim();
  const qHint = input.questionNumberHint ?? 1;
  const pageNum = input.pageNumber ?? input.pageImage?.pageNumber ?? null;

  if (!raw && !input.pageImage) {
    throw new OcrProcessingError('No source text or page image available to reprocess this question.', 400, false);
  }

  // Path 1: Gemini Vision / Gemini verbatim text assistant when explicitly requested and configured
  if (input.useGemini && isGeminiConfigured()) {
    if (input.pageImage) {
      const items = await extractQuestionsFromImages([
        { ...input.pageImage, pageNumber: pageNum ?? 1 },
      ]);
      const matched =
        items.find((it) => it.questionNumber === qHint) ??
        (items.length === 1 ? items[0] : null);
      if (matched) {
        return {
          item: {
            ...matched,
            pageNumber: pageNum,
            sectionLabel: matched.sectionLabel ?? input.sectionLabel ?? null,
            rawSourceText: raw || matched.rawSourceText,
            extractionProvider: 'gemini',
          },
          provider: 'gemini',
        };
      }
    }
    if (raw) {
      const items = await structureQuestionsFromExtractedText(raw);
      const matched = items.find((it) => it.questionNumber === qHint) ?? items[0];
      if (matched) {
        return {
          item: {
            ...matched,
            questionNumber: matched.questionNumber || qHint,
            pageNumber: pageNum,
            sectionLabel: matched.sectionLabel ?? input.sectionLabel ?? null,
            rawSourceText: raw,
            extractionProvider: 'gemini',
          },
          provider: 'gemini',
        };
      }
    }
  }

  // Path 2: Deterministic re-parse of rawSourceText (fast, exact, zero hallucination)
  if (raw) {
    const reparsed = parseSingleQuestionBlock(raw, {
      questionNumberHint: qHint,
      sectionLabel: input.sectionLabel ?? null,
      pageNumber: pageNum,
      provider: 'pdfjs',
    });
    return { item: reparsed, provider: 'pdfjs' };
  }

  // Path 3: Tesseract OCR on original page image if rawSourceText was unavailable
  const img = input.pageImage!;
  const buf = decodeBase64Image(img, `Reprocess Q${qHint}`);
  const ocr = await recognizeImageWithTesseract(buf, {
    language: normalizeLanguageOption(input.language),
    preprocess: input.preprocess !== false,
    pageNumber: pageNum ?? 1,
  });
  const parsed = parseRawQuestionText(ocr.text, 'tesseract');
  const matched = parsed.find((it) => it.questionNumber === qHint) ?? parsed[0];
  if (!matched) {
    const fallback = parseSingleQuestionBlock(ocr.text, {
      questionNumberHint: qHint,
      sectionLabel: input.sectionLabel ?? null,
      pageNumber: pageNum,
      provider: 'tesseract',
    });
    return { item: fallback, provider: 'tesseract' };
  }
  return {
    item: {
      ...matched,
      pageNumber: pageNum,
      sectionLabel: matched.sectionLabel ?? input.sectionLabel ?? null,
      extractionProvider: 'tesseract',
    },
    provider: 'tesseract',
  };
}

export async function extractAnswerKeyFromImages(images: ImagePartInput[]): Promise<ParsedAnswerItem[]> {
  const ai = createGeminiClient();
  const pageTag =
    images.length === 1 && images[0]?.pageNumber
      ? `Page ${images[0].pageNumber}`
      : `${images.length} page(s)`;

  const parts: Array<{ inlineData: { mimeType: string; data: string } } | { text: string }> = images.map((img) => ({
    inlineData: {
      mimeType: img.mimeType,
      data: img.base64Data,
    },
  }));

  parts.push({
    text:
      'Perform verbatim OCR on this answer key page(s). Extract every questionNumber and rawAnswer exactly as printed (e.g. A, B, C, D, or whatever symbol is printed). Do NOT guess or invent answers for missing numbers.',
  });

  const parsed = await withOcrRetries(async () => {
    const response = await ai.models.generateContent({
      model: GEMINI_OCR_MODEL,
      contents: { parts },
      config: {
        systemInstruction:
          'You are a strict verbatim OCR extractor for answer keys. Return only question numbers and printed answers literally visible in the image.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              questionNumber: { type: Type.INTEGER },
              rawAnswer: { type: Type.STRING },
              conflictNote: { type: Type.STRING },
            },
            required: ['questionNumber', 'rawAnswer'],
          },
        },
      },
    });
    return parseJsonStrict<Array<{ questionNumber: number; rawAnswer: string; conflictNote?: string | null }>>(
      response.text,
      `Answer Key OCR (${pageTag})`
    );
  }, `Answer Key OCR (${pageTag})`);

  if (!Array.isArray(parsed)) {
    throw new OcrProcessingError(`Answer Key OCR (${pageTag}): Invalid response structure.`, 502, true);
  }

  const seenCounts = new Map<number, number>();
  for (const item of parsed) {
    seenCounts.set(item.questionNumber, (seenCounts.get(item.questionNumber) ?? 0) + 1);
  }

  return parsed.map((item) => {
    const upper = (item.rawAnswer ?? '').trim().toUpperCase();
    let answer: 'A' | 'B' | 'C' | 'D' | null = null;
    let note = item.conflictNote ?? null;
    if (/^[ABCD]$/.test(upper)) {
      answer = upper as 'A' | 'B' | 'C' | 'D';
    } else if (/^[1234]$/.test(upper)) {
      const m: Record<string, 'A' | 'B' | 'C' | 'D'> = { '1': 'A', '2': 'B', '3': 'C', '4': 'D' };
      answer = m[upper];
      note = note || `Numeric answer "${item.rawAnswer}" mapped to ${answer}; confirm manually.`;
    } else {
      note = note || `Unrecognized answer "${item.rawAnswer}".`;
    }
    if ((seenCounts.get(item.questionNumber) ?? 0) > 1) {
      note = `${note ? note + ' ' : ''}Duplicate Q${item.questionNumber} in answer key.`;
    }
    return {
      questionNumber: item.questionNumber,
      answer,
      rawAnswer: (item.rawAnswer ?? '').trim(),
      conflictNote: note,
    };
  });
}

export async function extractAnswerKeyFromImagesWithProvider(
  images: ImagePartInput[],
  options: OcrRuntimeOptions = {}
): Promise<{
  items: ParsedAnswerItem[];
  provider: ResolvedOcrProvider;
  pageReports: OcrPageReport[];
  rawText: string;
}> {
  const providerSetting = normalizeProviderSetting(options.provider);
  const language = normalizeLanguageOption(options.language);
  const preprocess = options.preprocess !== false;
  const geminiFallbackEnabled = Boolean(options.geminiFallbackEnabled);

  if (providerSetting === 'pdfjs') {
    throw new OcrProcessingError(
      'OCR provider is set to PDF.js (native text PDFs only). Switch OCR Provider to Auto, Tesseract.js, or Gemini Vision in Settings to scan answer key images.',
      400,
      false
    );
  }

  if (providerSetting === 'gemini') {
    const started = Date.now();
    const items = await extractAnswerKeyFromImages(images);
    const durationMs = Date.now() - started;
    const pageReports: OcrPageReport[] = images.map((img, i) => ({
      pageNumber: img.pageNumber ?? i + 1,
      provider: 'gemini',
      confidence: null,
      lowConfidence: false,
      durationMs: Math.round(durationMs / Math.max(1, images.length)),
      preprocessingApplied: [],
      warnings: [],
      extractedCount: items.length,
      rawTextPreview: '',
      fallbackReason: null,
    }));
    return {
      items,
      provider: 'gemini',
      pageReports,
      rawText: items.map((it) => `${it.questionNumber}. ${it.rawAnswer}`).join('\n'),
    };
  }

  const rawChunks: string[] = [];
  const pageReports: OcrPageReport[] = [];

  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const pageNum = img.pageNumber ?? i + 1;
    const contextLabel = `Answer Key Tesseract OCR (Page ${pageNum})`;

    try {
      const buf = decodeBase64Image(img, contextLabel);
      const ocr = await recognizeImageWithTesseract(buf, {
        language,
        preprocess,
        pageNumber: pageNum,
      });
      rawChunks.push(ocr.text);
      const pageParsed = parseAnswerKeyText(ocr.text);
      pageReports.push({
        pageNumber: pageNum,
        provider: 'tesseract',
        confidence: ocr.confidence,
        lowConfidence: ocr.lowConfidence,
        durationMs: ocr.durationMs,
        preprocessingApplied: ocr.preprocessingApplied,
        warnings: ocr.warnings,
        extractedCount: pageParsed.length,
        rawTextPreview: ocr.text.slice(0, 400),
        fallbackReason: null,
      });
    } catch (err) {
      if (providerSetting === 'auto' && geminiFallbackEnabled && isGeminiConfigured()) {
        const reason = err instanceof Error ? err.message : 'Tesseract OCR failed';
        const fallbackStart = Date.now();
        const geminiItems = await extractAnswerKeyFromImages(images);
        return {
          items: geminiItems,
          provider: 'gemini',
          pageReports: [
            {
              pageNumber: pageNum,
              provider: 'gemini',
              confidence: null,
              lowConfidence: false,
              durationMs: Date.now() - fallbackStart,
              preprocessingApplied: [],
              warnings: [`Explicit Gemini fallback used after Tesseract error: ${reason}`],
              extractedCount: geminiItems.length,
              rawTextPreview: '',
              fallbackReason: reason,
            },
          ],
          rawText: geminiItems.map((it) => `${it.questionNumber}. ${it.rawAnswer}`).join('\n'),
        };
      }
      throw err;
    }
  }

  const combinedText = rawChunks.filter(Boolean).join('\n');
  const items = parseAnswerKeyText(combinedText);
  return {
    items,
    provider: 'tesseract',
    pageReports,
    rawText: combinedText,
  };
}

export async function runSingleImageOcrTest(
  imageBuffer: Buffer,
  mimeType: string,
  options: OcrRuntimeOptions = {}
): Promise<{
  provider: ResolvedOcrProvider;
  language: string;
  confidence: number | null;
  lowConfidence: boolean;
  durationMs: number;
  preprocessingApplied: string[];
  detectedRotationDeg: number;
  warnings: string[];
  extractedText: string;
  parsedPreviewCount: number;
}> {
  const providerSetting = normalizeProviderSetting(options.provider);
  const language = normalizeLanguageOption(options.language);
  const preprocess = options.preprocess !== false;

  if (providerSetting === 'pdfjs') {
    throw new OcrProcessingError(
      'PDF.js only extracts native text from digital PDFs and cannot OCR images. Choose Auto, Tesseract.js, or Gemini Vision to test image OCR.',
      400,
      false
    );
  }

  if (providerSetting === 'gemini') {
    const started = Date.now();
    const items = await extractQuestionsFromImages([
      {
        mimeType: mimeType || 'image/png',
        base64Data: imageBuffer.toString('base64'),
        pageNumber: 1,
      },
    ]);
    const extractedText = items
      .map((q) => {
        const lines = [`${q.questionNumber}. ${q.originalText}`];
        if (q.optionA) lines.push(`(A) ${q.optionA}`);
        if (q.optionB) lines.push(`(B) ${q.optionB}`);
        if (q.optionC) lines.push(`(C) ${q.optionC}`);
        if (q.optionD) lines.push(`(D) ${q.optionD}`);
        return lines.join('\n');
      })
      .join('\n\n');
    return {
      provider: 'gemini',
      language,
      confidence: null,
      lowConfidence: false,
      durationMs: Date.now() - started,
      preprocessingApplied: [],
      detectedRotationDeg: 0,
      warnings: items.length === 0 ? ['No MCQs detected by Gemini Vision on this sample image.'] : [],
      extractedText,
      parsedPreviewCount: items.length,
    };
  }

  // 'auto' or 'tesseract'
  const res = await recognizeImageWithTesseract(imageBuffer, {
    language,
    preprocess,
    pageNumber: 1,
  });
  const parsed = parseRawQuestionText(res.text);
  return {
    provider: 'tesseract',
    language: res.language,
    confidence: res.confidence,
    lowConfidence: res.lowConfidence,
    durationMs: res.durationMs,
    preprocessingApplied: res.preprocessingApplied,
    detectedRotationDeg: res.detectedRotationDeg,
    warnings: res.warnings,
    extractedText: res.text,
    parsedPreviewCount: parsed.length,
  };
}

export function getOcrSystemHealth(prefs?: {
  ocrProvider?: unknown;
  ocrLanguage?: unknown;
  ocrGeminiFallbackEnabled?: unknown;
  ocrPreprocess?: unknown;
}): OcrSystemHealth {
  const tesseract = getTesseractHealth();
  const geminiStatus = getGeminiConfigStatus();
  const geminiConfigured = geminiStatus.configured;
  const configuredProvider = normalizeProviderSetting(prefs?.ocrProvider);
  const configuredLanguage = normalizeLanguageOption(prefs?.ocrLanguage);
  const fallbackEnabled = Boolean(prefs?.ocrGeminiFallbackEnabled);
  const preprocessEnabled = prefs?.ocrPreprocess !== false;

  const tesseractReady =
    tesseract.packageAvailable && tesseract.englishModelAvailable && tesseract.hindiModelAvailable;
  const tesseractReason = !tesseract.packageAvailable
    ? 'tesseract.js package is not installed'
    : !tesseract.englishModelAvailable || !tesseract.hindiModelAvailable
      ? `Missing language model(s): ${[!tesseract.englishModelAvailable ? 'eng' : '', !tesseract.hindiModelAvailable ? 'hin' : ''].filter(Boolean).join(', ')}`
      : null;

  return {
    tesseract,
    providers: {
      pdfjs: {
        available: true,
        description: 'Native text extraction for digital PDF documents.',
      },
      tesseract: {
        available: tesseractReady,
        reason: tesseractReason,
        description: 'Free local cloud WASM OCR supporting English (eng), Hindi (hin), and combined hin+eng.',
      },
      gemini: {
        available: geminiConfigured,
        configured: geminiConfigured,
        fallbackEnabled,
        model: geminiStatus.model,
        secretSource: geminiStatus.secretSource,
        description: geminiConfigured
          ? `Cloud AI vision OCR ready (${geminiStatus.model}).`
          : 'Not configured (backend Gemini secret not accessible).',
      },
    },
    configuredProvider,
    configuredLanguage,
    preprocessEnabled,
    noWindowsExecutableRequired: true,
  };
}
