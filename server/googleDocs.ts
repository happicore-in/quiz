import crypto from 'node:crypto';
import { normalizeQuestionHash } from './db.ts';
import { parseRawQuestionText, parseSingleQuestionBlock, toAsciiDigits } from './parser.ts';

export type GoogleDocOptionKey = 'A' | 'B' | 'C' | 'D';

export type GoogleDocSyncDiffStatus =
  | 'new'
  | 'unchanged'
  | 'modified'
  | 'conflict'
  | 'duplicate';

export interface GoogleDocMetadataHeader {
  exam: string | null;
  subject: string | null;
  topic: string | null;
  language: string | null;
}

export interface ParsedGoogleDocQuestion {
  tempId: string;
  questionNumber: number;
  originalText: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correctAnswer: GoogleDocOptionKey | null;
  explanation: string | null;
  sectionLabel: string | null;
  language: 'English' | 'Hindi' | 'Bilingual (Hindi + English)';
  rawSourceText: string;
  stemFingerprint: string;
  contentFingerprint: string;
  normalizedHash: string;
  flaggedIssues: string[];
  validationStatus: 'valid' | 'needs_review' | 'incomplete';
  // Sync diff fields (populated by computeGoogleDocSyncDiff)
  diffStatus: GoogleDocSyncDiffStatus;
  existingQuestionId: string | null;
  existingManuallyEdited: boolean;
  existingSnapshot?: {
    originalText: string;
    optionA: string;
    optionB: string;
    optionC: string;
    optionD: string;
    correctAnswer: GoogleDocOptionKey | null;
    explanation: string | null;
  } | null;
  duplicateOfPaperName?: string | null;
}

export interface RemovedFromDocQuestion {
  id: string;
  questionNumber: number;
  originalText: string;
  correctAnswer: GoogleDocOptionKey | null;
  manuallyEdited: boolean;
}

export interface GoogleDocParseResult {
  header: GoogleDocMetadataHeader;
  detectedLanguage: 'English' | 'Hindi' | 'Bilingual (Hindi + English)';
  contentHash: string;
  plainText: string;
  items: ParsedGoogleDocQuestion[];
  summary: {
    totalDetected: number;
    validCount: number;
    missingAnswerCount: number;
    incompleteCount: number;
    inDocDuplicateCount: number;
  };
}

export interface GoogleDocSyncPreview {
  googleDocId: string;
  title: string;
  url: string;
  modifiedTime: string | null;
  contentHash: string;
  contentChanged: boolean;
  existingSourceId: string | null;
  existingPaperId: string | null;
  existingExamPreset: string | null;
  existingSubjectId: string | null;
  header: GoogleDocMetadataHeader;
  detectedLanguage: 'English' | 'Hindi' | 'Bilingual (Hindi + English)';
  items: ParsedGoogleDocQuestion[];
  removedFromDoc: RemovedFromDocQuestion[];
  counts: {
    total: number;
    newCount: number;
    modifiedCount: number;
    unchangedCount: number;
    conflictCount: number;
    duplicateCount: number;
    removedCount: number;
    missingAnswerCount: number;
    incompleteCount: number;
  };
}

const DOC_ID_REGEX = /^[a-zA-Z0-9_-]{15,120}$/;

const DEVANAGARI_ANSWER_MAP: Record<string, GoogleDocOptionKey> = {
  क: 'A',
  ख: 'B',
  ग: 'C',
  घ: 'D',
  अ: 'A',
  ब: 'B',
  स: 'C',
  द: 'D',
};

export function extractGoogleDocId(input: string): { ok: true; docId: string; normalizedUrl: string } | { ok: false; error: string } {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: 'Please paste a Google Docs URL or document ID.' };
  }

  if (DOC_ID_REGEX.test(trimmed) && !trimmed.includes('/') && !trimmed.includes(' ')) {
    return {
      ok: true,
      docId: trimmed,
      normalizedUrl: `https://docs.google.com/document/d/${trimmed}/edit`,
    };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: 'Invalid Google Docs URL. Expected a link like https://docs.google.com/document/d/<DOCUMENT_ID>/edit.',
    };
  }

  if (parsedUrl.protocol !== 'https:') {
    return { ok: false, error: 'Google Docs URL must use HTTPS.' };
  }

  const host = parsedUrl.hostname.toLowerCase();
  if (host !== 'docs.google.com' && host !== 'drive.google.com') {
    return {
      ok: false,
      error: 'Only official docs.google.com or drive.google.com document links are supported.',
    };
  }

  // Matches /document/d/<id>, /document/u/0/d/<id>, /file/d/<id>
  const docMatch = parsedUrl.pathname.match(/\/(?:document|file)(?:\/u\/\d+)?\/d\/([a-zA-Z0-9_-]{15,120})/);
  if (docMatch?.[1] && DOC_ID_REGEX.test(docMatch[1])) {
    return {
      ok: true,
      docId: docMatch[1],
      normalizedUrl: `https://docs.google.com/document/d/${docMatch[1]}/edit`,
    };
  }

  const queryId = parsedUrl.searchParams.get('id')?.trim();
  if (queryId && DOC_ID_REGEX.test(queryId)) {
    return {
      ok: true,
      docId: queryId,
      normalizedUrl: `https://docs.google.com/document/d/${queryId}/edit`,
    };
  }

  return {
    ok: false,
    error: 'Could not extract a valid Google Document ID from that URL.',
  };
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function computeQuestionFingerprints(q: {
  originalText: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correctAnswer: GoogleDocOptionKey | null;
  explanation: string | null;
}): { stemFingerprint: string; contentFingerprint: string; normalizedHash: string } {
  const normalizedHash = normalizeQuestionHash(q.originalText);
  const stemFingerprint = sha256Hex(normalizedHash || q.originalText.trim().toLowerCase()).slice(0, 24);
  const canonical = [
    q.originalText.trim().replace(/\s+/g, ' '),
    q.optionA.trim().replace(/\s+/g, ' '),
    q.optionB.trim().replace(/\s+/g, ' '),
    q.optionC.trim().replace(/\s+/g, ' '),
    q.optionD.trim().replace(/\s+/g, ' '),
    q.correctAnswer ?? '',
    (q.explanation ?? '').trim().replace(/\s+/g, ' '),
  ].join('\n::\n');
  const contentFingerprint = sha256Hex(canonical).slice(0, 32);
  return { stemFingerprint, contentFingerprint, normalizedHash };
}

export function detectTextLanguage(text: string): 'English' | 'Hindi' | 'Bilingual (Hindi + English)' {
  const devanagariMatches = text.match(/[\u0900-\u097F]/g) ?? [];
  const latinMatches = text.match(/[A-Za-z]/g) ?? [];
  const devCount = devanagariMatches.length;
  const latCount = latinMatches.length;
  if (devCount >= 12 && latCount >= 20) return 'Bilingual (Hindi + English)';
  if (devCount >= 8 && devCount >= latCount * 0.4) return 'Hindi';
  return 'English';
}

interface GoogleDocParagraphElement {
  textRun?: { content?: string };
}

interface GoogleDocStructuralElement {
  paragraph?: {
    elements?: GoogleDocParagraphElement[];
    bullet?: { listId?: string; nestingLevel?: number };
  };
  table?: {
    tableRows?: Array<{
      tableCells?: Array<{
        content?: GoogleDocStructuralElement[];
      }>;
    }>;
  };
}

interface GoogleDocApiResponse {
  documentId?: string;
  title?: string;
  body?: {
    content?: GoogleDocStructuralElement[];
  };
}

function extractElementsText(elements: GoogleDocStructuralElement[] | undefined): string[] {
  const lines: string[] = [];
  if (!Array.isArray(elements)) return lines;

  for (const el of elements) {
    if (el.paragraph?.elements) {
      const rawLine = el.paragraph.elements
        .map((pe) => pe.textRun?.content ?? '')
        .join('')
        .replace(/\u000b/g, '\n')
        .replace(/\r/g, '');
      const splitLines = rawLine.split('\n');
      for (let i = 0; i < splitLines.length; i++) {
        // Google Docs terminates every paragraph with a trailing '\n'
        if (i === splitLines.length - 1 && splitLines[i] === '') continue;
        lines.push(splitLines[i].replace(/\u00a0/g, ' ').trimEnd());
      }
    } else if (el.table?.tableRows) {
      for (const row of el.table.tableRows) {
        const cellTexts: string[] = [];
        for (const cell of row.tableCells ?? []) {
          const inner = extractElementsText(cell.content)
            .map((l) => l.trim())
            .filter(Boolean)
            .join(' ');
          if (inner) cellTexts.push(inner);
        }
        if (cellTexts.length > 0) {
          lines.push(cellTexts.join(' | '));
        }
      }
      lines.push('');
    }
  }

  return lines;
}

export function extractPlainTextFromGoogleDocJson(docJson: unknown): { title: string; plainText: string } {
  const doc = (docJson && typeof docJson === 'object' ? docJson : {}) as GoogleDocApiResponse;
  const title = typeof doc.title === 'string' && doc.title.trim() ? doc.title.trim() : 'Untitled Google Doc';
  const lines = extractElementsText(doc.body?.content);
  const plainText = lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, plainText };
}

function normalizeAnswerToken(raw: string): GoogleDocOptionKey | null {
  const cleaned = raw.trim().replace(/^[([]|[)\].:]+$/g, '').trim();
  if (!cleaned) return null;

  // Direct letter/Hindi/digit match: A, B, C, D, क, ख, ग, घ, 1, 2, 3, 4
  const firstToken = cleaned.split(/[\s\-–—:)]/)[0] ?? cleaned;
  const stripped = firstToken.replace(/^[([]|[)\].:]+$/g, '').trim();

  if (DEVANAGARI_ANSWER_MAP[stripped]) return DEVANAGARI_ANSWER_MAP[stripped];
  const ascii = toAsciiDigits(stripped).toUpperCase();
  if (ascii === 'A' || ascii === 'B' || ascii === 'C' || ascii === 'D') return ascii;
  if (ascii === '1') return 'A';
  if (ascii === '2') return 'B';
  if (ascii === '3') return 'C';
  if (ascii === '4') return 'D';

  // "Option B", "विकल्प ख", "Choice (C)"
  const optWord = cleaned.match(/^(?:option|choice|विकल्प)\s*[([]?([A-Da-dकखगघअसदब1-4१-४])[)\]]?/i);
  if (optWord?.[1]) {
    return normalizeAnswerToken(optWord[1]);
  }
  return null;
}

const HEADER_LINE_REGEX =
  /^(Exam|परीक्षा|Subject|विषय|Topic|Chapter|अध्याय|टॉपिक|Language|भाषा)\s*[:\-–—]\s*(.+)$/i;

const INLINE_ANSWER_LINE_REGEX =
  /^(?:Correct\s*Answer|Correct\s*Option|Right\s*Answer|Answer|Ans\.?|Key|सही\s*उत्तर|उत्तर)\s*[:\-–—]?\s*(.+)$/i;

const INLINE_EXPLANATION_LINE_REGEX =
  /^(?:Explanation|Exp\.?|Solution|Sol\.?|Hint|Note|व्याख्या|हल|स्पष्टीकरण)\s*[:\-–—]\s*(.*)$/i;

function extractHeaderMetadata(rawText: string): { header: GoogleDocMetadataHeader; bodyText: string } {
  const header: GoogleDocMetadataHeader = {
    exam: null,
    subject: null,
    topic: null,
    language: null,
  };

  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  let consumedUntil = 0;

  for (let i = 0; i < Math.min(lines.length, 15); i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      if (consumedUntil === i) consumedUntil = i + 1;
      continue;
    }

    const match = trimmed.match(HEADER_LINE_REGEX);
    if (match) {
      const key = match[1].toLowerCase();
      const val = match[2].trim();
      if (key === 'exam' || key === 'परीक्षा') header.exam = val;
      else if (key === 'subject' || key === 'विषय') header.subject = val;
      else if (key === 'topic' || key === 'chapter' || key === 'अध्याय' || key === 'टॉपिक') header.topic = val;
      else if (key === 'language' || key === 'भाषा') header.language = val;
      consumedUntil = i + 1;
      continue;
    }

    // Stop scanning header once we hit the first real question or non-header line (after allowing a single document title line)
    if (i > 0 || /^(?:Q\.?\s*\d|Question\s+\d|प्रश्न|\d+[.):])/i.test(trimmed)) {
      break;
    }
  }

  const bodyText = lines.slice(consumedUntil).join('\n').trim();
  return { header, bodyText: bodyText || rawText.trim() };
}

function extractAnswerAndExplanationFromBlock(rawBlock: string): {
  cleanBlock: string;
  correctAnswer: GoogleDocOptionKey | null;
  explanation: string | null;
  unrecognizedAnswerNote: string | null;
} {
  const lines = rawBlock.replace(/\r\n/g, '\n').split('\n');
  const keptLines: string[] = [];
  let correctAnswer: GoogleDocOptionKey | null = null;
  let unrecognizedAnswerNote: string | null = null;
  const explanationLines: string[] = [];
  let inExplanation = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (inExplanation) {
      // Check if an Answer line comes AFTER Explanation
      const ansAfterExp = trimmed.match(INLINE_ANSWER_LINE_REGEX);
      if (ansAfterExp && !correctAnswer) {
        const parsed = normalizeAnswerToken(ansAfterExp[1]);
        if (parsed) {
          correctAnswer = parsed;
        } else if (ansAfterExp[1].trim()) {
          unrecognizedAnswerNote = `Unrecognized answer value "${ansAfterExp[1].trim()}" — select A/B/C/D manually`;
        }
        continue;
      }
      explanationLines.push(line);
      continue;
    }

    const expMatch = trimmed.match(INLINE_EXPLANATION_LINE_REGEX);
    if (expMatch) {
      inExplanation = true;
      if (expMatch[1].trim()) explanationLines.push(expMatch[1].trim());
      continue;
    }

    const ansMatch = trimmed.match(INLINE_ANSWER_LINE_REGEX);
    if (ansMatch) {
      // Support same-line "Correct Answer: B | Explanation: ..."
      const rawTail = ansMatch[1].trim();
      const splitExp = rawTail.match(/^(.+?)(?:\s*[|;]\s*|\s+)(?:Explanation|Solution|व्याख्या|हल)\s*[:\-–—]\s*(.+)$/i);
      const ansPart = splitExp ? splitExp[1].trim() : rawTail;
      if (splitExp?.[2]) {
        explanationLines.push(splitExp[2].trim());
      }
      const parsed = normalizeAnswerToken(ansPart);
      if (parsed) {
        correctAnswer = parsed;
      } else if (ansPart) {
        unrecognizedAnswerNote = `Unrecognized answer value "${ansPart}" — select A/B/C/D manually`;
      }
      continue;
    }

    keptLines.push(line);
  }

  return {
    cleanBlock: keptLines.join('\n').trim(),
    correctAnswer,
    explanation: explanationLines.join('\n').trim() || null,
    unrecognizedAnswerNote,
  };
}

export function parseGoogleDocContent(rawPlainText: string): GoogleDocParseResult {
  const normalizedText = rawPlainText.replace(/\r\n/g, '\n').trim();
  const contentHash = sha256Hex(normalizedText);
  const { header, bodyText } = extractHeaderMetadata(normalizedText);
  const detectedLanguage = detectTextLanguage(bodyText);

  if (!bodyText) {
    return {
      header,
      detectedLanguage,
      contentHash,
      plainText: normalizedText,
      items: [],
      summary: {
        totalDetected: 0,
        validCount: 0,
        missingAnswerCount: 0,
        incompleteCount: 0,
        inDocDuplicateCount: 0,
      },
    };
  }

  // First leverage MyQuiz AI's proven multi-format question splitter (Hindi, English, numbered, unnumbered, statements)
  const rawParsed = parseRawQuestionText(bodyText, 'paste');

  const seenContentFingerprints = new Set<string>();
  const seenNormalizedHashes = new Set<string>();
  let missingAnswerCount = 0;
  let incompleteCount = 0;
  let inDocDuplicateCount = 0;
  let validCount = 0;

  const items: ParsedGoogleDocQuestion[] = rawParsed.map((entry, idx) => {
    const rawBlock = entry.rawSourceText?.trim() || entry.originalText;
    const { cleanBlock, correctAnswer, explanation, unrecognizedAnswerNote } =
      extractAnswerAndExplanationFromBlock(rawBlock);

    // Re-parse the clean block (with Correct Answer / Explanation stripped cleanly) so options never include trailing Answer lines
    const reparsed = parseSingleQuestionBlock(cleanBlock || rawBlock, {
      questionNumberHint: entry.questionNumber || idx + 1,
      sectionLabel: entry.sectionLabel,
      provider: 'paste',
    });

    const finalExplanation = explanation || reparsed.explanation || entry.explanation || null;
    const flaggedIssues: string[] = [...reparsed.flaggedIssues];

    if (unrecognizedAnswerNote) {
      flaggedIssues.push(unrecognizedAnswerNote);
    }
    if (!correctAnswer) {
      missingAnswerCount++;
      flaggedIssues.push('Correct answer not specified in document — select A/B/C/D manually');
    }

    const { stemFingerprint, contentFingerprint, normalizedHash } = computeQuestionFingerprints({
      originalText: reparsed.originalText,
      optionA: reparsed.optionA,
      optionB: reparsed.optionB,
      optionC: reparsed.optionC,
      optionD: reparsed.optionD,
      correctAnswer,
      explanation: finalExplanation,
    });

    if (
      seenContentFingerprints.has(contentFingerprint) ||
      (normalizedHash && seenNormalizedHashes.has(normalizedHash))
    ) {
      inDocDuplicateCount++;
      flaggedIssues.push('Duplicate question detected inside this Google Doc');
    } else {
      seenContentFingerprints.add(contentFingerprint);
      if (normalizedHash) seenNormalizedHashes.add(normalizedHash);
    }

    const isIncomplete =
      !reparsed.originalText.trim() ||
      !reparsed.optionA.trim() ||
      !reparsed.optionB.trim() ||
      !reparsed.optionC.trim() ||
      !reparsed.optionD.trim();

    if (isIncomplete) incompleteCount++;
    const validationStatus: ParsedGoogleDocQuestion['validationStatus'] = isIncomplete
      ? 'incomplete'
      : flaggedIssues.length > 0
        ? 'needs_review'
        : 'valid';

    if (validationStatus === 'valid') validCount++;

    const qLang = detectTextLanguage(
      `${reparsed.originalText} ${reparsed.optionA} ${reparsed.optionB} ${reparsed.optionC} ${reparsed.optionD}`
    );

    return {
      tempId: `gdoc_q_${idx + 1}_${stemFingerprint.slice(0, 8)}`,
      questionNumber: idx + 1,
      originalText: reparsed.originalText,
      optionA: reparsed.optionA,
      optionB: reparsed.optionB,
      optionC: reparsed.optionC,
      optionD: reparsed.optionD,
      correctAnswer,
      explanation: finalExplanation,
      sectionLabel: reparsed.sectionLabel ?? header.topic ?? null,
      language: qLang,
      rawSourceText: rawBlock,
      stemFingerprint,
      contentFingerprint,
      normalizedHash,
      flaggedIssues,
      validationStatus,
      diffStatus: 'new',
      existingQuestionId: null,
      existingManuallyEdited: false,
      existingSnapshot: null,
      duplicateOfPaperName: null,
    };
  });

  return {
    header,
    detectedLanguage,
    contentHash,
    plainText: normalizedText,
    items,
    summary: {
      totalDetected: items.length,
      validCount,
      missingAnswerCount,
      incompleteCount,
      inDocDuplicateCount,
    },
  };
}

export interface ExistingLinkedQuestionRow {
  id: string;
  question_number: number;
  original_text: string;
  option_a: string;
  option_b: string;
  option_c: string;
  option_d: string;
  correct_answer: string | null;
  explanation: string | null;
  normalized_hash: string;
  google_doc_fingerprint: string | null;
  manually_edited: number;
}

export interface ExistingBankHashRow {
  id: string;
  normalized_hash: string;
  source_paper_id: string;
  paper_name: string | null;
  google_doc_id: string | null;
}

export function computeGoogleDocSyncDiff(
  parsedItems: ParsedGoogleDocQuestion[],
  existingSourceQuestions: ExistingLinkedQuestionRow[],
  otherBankHashes: ExistingBankHashRow[]
): {
  items: ParsedGoogleDocQuestion[];
  removedFromDoc: RemovedFromDocQuestion[];
  counts: GoogleDocSyncPreview['counts'];
} {
  const byContentFp = new Map<string, ExistingLinkedQuestionRow>();
  const byNormalizedHash = new Map<string, ExistingLinkedQuestionRow>();
  const byQuestionNumber = new Map<number, ExistingLinkedQuestionRow>();

  for (const row of existingSourceQuestions) {
    const computed = computeQuestionFingerprints({
      originalText: row.original_text,
      optionA: row.option_a,
      optionB: row.option_b,
      optionC: row.option_c,
      optionD: row.option_d,
      correctAnswer:
        row.correct_answer === 'A' ||
        row.correct_answer === 'B' ||
        row.correct_answer === 'C' ||
        row.correct_answer === 'D'
          ? row.correct_answer
          : null,
      explanation: row.explanation,
    });
    const fp = row.google_doc_fingerprint || computed.contentFingerprint;
    if (!byContentFp.has(fp)) byContentFp.set(fp, row);
    if (computed.contentFingerprint && !byContentFp.has(computed.contentFingerprint)) {
      byContentFp.set(computed.contentFingerprint, row);
    }
    const nh = row.normalized_hash || computed.normalizedHash;
    if (nh && !byNormalizedHash.has(nh)) byNormalizedHash.set(nh, row);
    if (!byQuestionNumber.has(row.question_number)) byQuestionNumber.set(row.question_number, row);
  }

  const otherHashMap = new Map<string, ExistingBankHashRow>();
  for (const row of otherBankHashes) {
    if (row.normalized_hash && !otherHashMap.has(row.normalized_hash)) {
      otherHashMap.set(row.normalized_hash, row);
    }
  }

  const matchedExistingIds = new Set<string>();
  let newCount = 0;
  let modifiedCount = 0;
  let unchangedCount = 0;
  let conflictCount = 0;
  let duplicateCount = 0;
  let missingAnswerCount = 0;
  let incompleteCount = 0;

  const diffedItems: ParsedGoogleDocQuestion[] = parsedItems.map((item) => {
    if (!item.correctAnswer) missingAnswerCount++;
    if (item.validationStatus === 'incomplete') incompleteCount++;

    // 1. Exact content match within this Google Doc source
    const exactMatch = byContentFp.get(item.contentFingerprint);
    if (exactMatch && !matchedExistingIds.has(exactMatch.id)) {
      matchedExistingIds.add(exactMatch.id);
      unchangedCount++;
      return {
        ...item,
        diffStatus: 'unchanged',
        existingQuestionId: exactMatch.id,
        existingManuallyEdited: Boolean(exactMatch.manually_edited),
        existingSnapshot: rowToSnapshot(exactMatch),
      };
    }

    // 2. Stem match within this Google Doc source (question edited in Doc: options/answer/explanation changed)
    let matchedExisting: ExistingLinkedQuestionRow | undefined;
    if (item.normalizedHash) {
      const candidate = byNormalizedHash.get(item.normalizedHash);
      if (candidate && !matchedExistingIds.has(candidate.id)) {
        matchedExisting = candidate;
      }
    }

    // 3. Fallback positional match if stem text itself was slightly edited at the same Q# and Q# is unmatched
    if (!matchedExisting) {
      const positional = byQuestionNumber.get(item.questionNumber);
      if (positional && !matchedExistingIds.has(positional.id)) {
        // Confirm at least partial similarity (same options or >40% word overlap) so a completely new question inserted at Q# isn't mis-paired
        const sameOpts =
          (positional.option_a && positional.option_a.trim() === item.optionA.trim()) ||
          (positional.option_b && positional.option_b.trim() === item.optionB.trim());
        const overlap = computeWordOverlap(positional.original_text, item.originalText);
        if (sameOpts || overlap >= 0.4) {
          matchedExisting = positional;
        }
      }
    }

    if (matchedExisting) {
      matchedExistingIds.add(matchedExisting.id);
      const existingComputed = computeQuestionFingerprints({
        originalText: matchedExisting.original_text,
        optionA: matchedExisting.option_a,
        optionB: matchedExisting.option_b,
        optionC: matchedExisting.option_c,
        optionD: matchedExisting.option_d,
        correctAnswer:
          matchedExisting.correct_answer === 'A' ||
          matchedExisting.correct_answer === 'B' ||
          matchedExisting.correct_answer === 'C' ||
          matchedExisting.correct_answer === 'D'
            ? matchedExisting.correct_answer
            : null,
        explanation: matchedExisting.explanation,
      });

      if (existingComputed.contentFingerprint === item.contentFingerprint) {
        unchangedCount++;
        return {
          ...item,
          diffStatus: 'unchanged',
          existingQuestionId: matchedExisting.id,
          existingManuallyEdited: Boolean(matchedExisting.manually_edited),
          existingSnapshot: rowToSnapshot(matchedExisting),
        };
      }

      if (matchedExisting.manually_edited) {
        conflictCount++;
        return {
          ...item,
          diffStatus: 'conflict',
          existingQuestionId: matchedExisting.id,
          existingManuallyEdited: true,
          existingSnapshot: rowToSnapshot(matchedExisting),
        };
      }

      modifiedCount++;
      return {
        ...item,
        diffStatus: 'modified',
        existingQuestionId: matchedExisting.id,
        existingManuallyEdited: false,
        existingSnapshot: rowToSnapshot(matchedExisting),
      };
    }

    // 4. Cross-paper duplicate detection against existing Question Bank
    if (item.normalizedHash && otherHashMap.has(item.normalizedHash)) {
      const dup = otherHashMap.get(item.normalizedHash)!;
      duplicateCount++;
      return {
        ...item,
        diffStatus: 'duplicate',
        existingQuestionId: dup.id,
        existingManuallyEdited: false,
        duplicateOfPaperName: dup.paper_name || 'Existing Question Bank',
      };
    }

    newCount++;
    return {
      ...item,
      diffStatus: 'new',
      existingQuestionId: null,
      existingManuallyEdited: false,
    };
  });

  // Questions previously imported from this Doc that no longer appear in the Doc (NEVER auto-deleted!)
  const removedFromDoc: RemovedFromDocQuestion[] = existingSourceQuestions
    .filter((row) => !matchedExistingIds.has(row.id))
    .map((row) => ({
      id: row.id,
      questionNumber: row.question_number,
      originalText: row.original_text,
      correctAnswer:
        row.correct_answer === 'A' ||
        row.correct_answer === 'B' ||
        row.correct_answer === 'C' ||
        row.correct_answer === 'D'
          ? row.correct_answer
          : null,
      manuallyEdited: Boolean(row.manually_edited),
    }));

  return {
    items: diffedItems,
    removedFromDoc,
    counts: {
      total: diffedItems.length,
      newCount,
      modifiedCount,
      unchangedCount,
      conflictCount,
      duplicateCount,
      removedCount: removedFromDoc.length,
      missingAnswerCount,
      incompleteCount,
    },
  };
}

function rowToSnapshot(row: ExistingLinkedQuestionRow) {
  return {
    originalText: row.original_text,
    optionA: row.option_a,
    optionB: row.option_b,
    optionC: row.option_c,
    optionD: row.option_d,
    correctAnswer: (
      row.correct_answer === 'A' ||
      row.correct_answer === 'B' ||
      row.correct_answer === 'C' ||
      row.correct_answer === 'D'
        ? row.correct_answer
        : null
    ) as GoogleDocOptionKey | null,
    explanation: row.explanation ?? null,
  };
}

function computeWordOverlap(a: string, b: string): number {
  const wordsA = new Set(
    a
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2)
  );
  const wordsB = new Set(
    b
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2)
  );
  if (wordsA.size === 0 || wordsB.size === 0) return 0;
  let shared = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) shared++;
  }
  return shared / Math.max(wordsA.size, wordsB.size);
}

export async function fetchGoogleDocLive(
  docId: string,
  accessToken: string
): Promise<{
  docId: string;
  title: string;
  url: string;
  modifiedTime: string | null;
  plainText: string;
}> {
  if (!DOC_ID_REGEX.test(docId)) {
    throw new Error('Invalid Google Document ID.');
  }
  if (!accessToken || accessToken.trim().length < 10) {
    throw new Error('Google account session is missing or expired. Please reconnect Google Docs.');
  }

  const headers = {
    Authorization: `Bearer ${accessToken.trim()}`,
    Accept: 'application/json',
  };

  // Fetch Google Docs content + Drive file metadata in parallel
  const [docRes, metaRes] = await Promise.all([
    fetch(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(20000),
    }),
    fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(docId)}?fields=id,name,mimeType,modifiedTime,webViewLink`,
      {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(15000),
      }
    ).catch(() => null),
  ]);

  if (docRes.status === 401) {
    throw new Error('Google access token expired or revoked. Please click "Reconnect Google" and try again.');
  }
  if (docRes.status === 403) {
    throw new Error(
      'Permission denied for this Google Doc. Pick it using Google Drive Picker or verify your connected Google account has access.'
    );
  }
  if (docRes.status === 404) {
    throw new Error('Google Doc not found. Check the link or select the document using Google Picker.');
  }
  if (docRes.status === 400) {
    throw new Error('This file is not a supported Google Docs document. Please select a Google Doc.');
  }
  if (!docRes.ok) {
    throw new Error(`Unable to read Google Doc (HTTP ${docRes.status}). Please retry.`);
  }

  const docJson = (await docRes.json()) as unknown;
  const { title, plainText } = extractPlainTextFromGoogleDocJson(docJson);

  let modifiedTime: string | null = null;
  let webViewLink = `https://docs.google.com/document/d/${docId}/edit`;
  let finalTitle = title;

  if (metaRes && metaRes.ok) {
    try {
      const meta = (await metaRes.json()) as {
        name?: string;
        mimeType?: string;
        modifiedTime?: string;
        webViewLink?: string;
      };
      if (meta.mimeType && meta.mimeType !== 'application/vnd.google-apps.document') {
        throw new Error('Selected file is not a Google Docs document.');
      }
      if (meta.name?.trim()) finalTitle = meta.name.trim();
      if (meta.modifiedTime) modifiedTime = meta.modifiedTime;
      if (meta.webViewLink) webViewLink = meta.webViewLink;
    } catch (err) {
      if (err instanceof Error && err.message.includes('not a Google Docs')) {
        throw err;
      }
      // Non-fatal if metadata call returns partial data
    }
  }

  return {
    docId,
    title: finalTitle,
    url: webViewLink,
    modifiedTime,
    plainText,
  };
}
