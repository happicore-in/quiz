import crypto from 'node:crypto';
import type {
  AnswerStatus,
  ClassificationStatus,
  ExtractedQuestionDraft,
  ExtractionStatus,
  OptionKey,
  PaperSubjectSummary,
  Question,
  QuestionBank,
  Subject,
  VerificationStatus,
} from '../../src/types.js';
import {
  computeExtractionStatus,
  parseRawQuestionText,
  parseSingleQuestionBlock,
  type ParsedQuestionItem,
} from '../../server/parser.js';
import { getAdminDb } from './firebaseAdmin.js';

export const UNCLASSIFIED_SUBJECT_ID = 'sub_unclassified';
export const MAX_PASTE_TEXT_LENGTH = 250_000;
export const MAX_IMPORT_QUESTIONS = 500;

export interface StoredQuestion extends Question {
  normalizedHash: string;
}

export interface ExistingHashEntry {
  id: string;
  normalizedHash: string;
  questionNumber: number;
  sourcePaperName: string;
}

export interface PaperImportPayload {
  name?: string;
  examName?: string;
  subjectId?: string | null;
  chapterId?: string | null;
  year?: string | null;
  language?: string;
  totalQuestionsExpected?: number;
  importMethod?: string;
  answerMatchSummary?: Record<string, unknown> | null;
  questions?: ExtractedQuestionDraft[];
  publishQuiz?: boolean;
}

export interface PaperImportResult {
  paperId: string;
  importedCount: number;
  detectedSubjects: PaperSubjectSummary[];
  status: 'draft' | 'needs_review' | 'verified';
  publishedQuizId: null;
}

export interface QuestionStoreRepository {
  listExistingHashEntries(): Promise<ExistingHashEntry[]>;
  listSubjects(): Promise<Subject[]>;
  getPaper(paperId: string): Promise<QuestionBank | null>;
  listQuestionsByPaper(paperId: string): Promise<StoredQuestion[]>;
  getQuestion(questionId: string): Promise<StoredQuestion | null>;
  savePaperAndQuestions(args: {
    subjectsToUpsert: Subject[];
    paper: QuestionBank;
    questionsToSave: StoredQuestion[];
    questionIdsToDelete: string[];
  }): Promise<void>;
  updateQuestionAndPaper(question: StoredQuestion, updatedPaper: QuestionBank | null): Promise<void>;
  deleteQuestionAndPaper(questionId: string, updatedPaper: QuestionBank | null): Promise<void>;
}

/**
 * Exact same hash normalization algorithm as `server/db.ts` so duplicate detection
 * stays 100% consistent across English, Hindi (Devanagari), and bilingual text.
 */
export function normalizeQuestionHash(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim()
    .slice(0, 240);
}

export function isValidFirestoreDocId(id: string): boolean {
  return (
    typeof id === 'string' &&
    id.length >= 1 &&
    id.length <= 128 &&
    !id.includes('/') &&
    id !== '.' &&
    id !== '..'
  );
}

function genId(prefix: string): string {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
}

function deriveSubjectCode(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('child development') || lower.includes('pedagogy')) return 'CDP';
  if (lower.includes('language i') && lower.includes('hindi')) return 'HIN1';
  if (lower.includes('language ii') && lower.includes('english')) return 'ENG2';
  if (lower.includes('language ii') && lower.includes('urdu')) return 'URD2';
  if (lower.includes('language ii') && lower.includes('sanskrit')) return 'SAN2';
  if (lower.includes('mathematics & science')) return 'MSCI';
  if (lower.includes('social studies') || lower.includes('social science')) return 'SST';
  if (lower.includes('mathematics') || lower.includes('maths')) return 'MATH';
  if (lower.includes('environmental') || lower.includes('evs')) return 'EVS';
  if (lower.includes('unclassified')) return 'UNC';

  const ascii = name
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (ascii.length >= 2) {
    return ascii
      .slice(0, 3)
      .map((w) => w[0].toUpperCase())
      .join('');
  }
  if (ascii.length === 1) {
    return ascii[0].slice(0, 4).toUpperCase();
  }
  return 'SUB';
}

function detectLanguageFromTexts(texts: string[]): 'English' | 'Hindi' | 'Bilingual (Hindi + English)' {
  const combined = texts.join(' ');
  const hasDevanagari = /[\u0900-\u097F]/.test(combined);
  const hasLatin = /[A-Za-z]{3,}/.test(combined);
  if (hasDevanagari && hasLatin) return 'Bilingual (Hindi + English)';
  if (hasDevanagari) return 'Hindi';
  return 'English';
}

function normalizeOptionKey(val: unknown): OptionKey | null {
  if (val === 'A' || val === 'B' || val === 'C' || val === 'D') return val;
  return null;
}

function normalizeVerificationStatus(val: unknown, fallback: VerificationStatus): VerificationStatus {
  if (val === 'pending' || val === 'needs_review' || val === 'verified') return val;
  return fallback;
}

function normalizeAnswerStatus(val: unknown, hasAnswer: boolean): AnswerStatus {
  if (val === 'verified' || val === 'pending_review' || val === 'unmatched') {
    if (!hasAnswer && val === 'verified') return 'unmatched';
    return val;
  }
  return hasAnswer ? 'pending_review' : 'unmatched';
}

function normalizeImportMethod(val: unknown): QuestionBank['importMethod'] {
  if (
    val === 'pdf_text' ||
    val === 'scanned_ocr' ||
    val === 'images_ocr' ||
    val === 'paste_text' ||
    val === 'manual' ||
    val === 'google_docs'
  ) {
    return val;
  }
  return 'manual';
}

function computePaperSummaryFields(
  paper: QuestionBank,
  questions: StoredQuestion[],
  now: string
): { paper: QuestionBank; detectedSubjects: PaperSubjectSummary[] } {
  const extractedCount = questions.length;
  const verifiedCount = questions.filter((q) => q.verificationStatus === 'verified').length;
  const matchedAnswerCount = questions.filter((q) => Boolean(q.correctAnswer)).length;
  const verifiedAnswerCount = questions.filter(
    (q) => Boolean(q.correctAnswer) && q.answerStatus === 'verified'
  ).length;
  const unclassifiedCount = questions.filter((q) => q.subjectId === UNCLASSIFIED_SUBJECT_ID).length;

  const subjCountMap = new Map<string, { subjectId: string; subjectName: string; count: number }>();
  for (const q of questions) {
    const entry = subjCountMap.get(q.subjectId) ?? {
      subjectId: q.subjectId,
      subjectName: q.subjectName || 'Unclassified',
      count: 0,
    };
    entry.count += 1;
    subjCountMap.set(q.subjectId, entry);
  }
  const detectedSubjects: PaperSubjectSummary[] = Array.from(subjCountMap.values()).sort(
    (a, b) => b.count - a.count
  );

  let answerMatchStatus: QuestionBank['answerMatchStatus'] = 'no_questions';
  if (extractedCount === 0) {
    answerMatchStatus = 'no_questions';
  } else if (matchedAnswerCount === 0) {
    answerMatchStatus = 'no_key';
  } else if (verifiedAnswerCount === extractedCount) {
    answerMatchStatus = 'verified';
  } else {
    answerMatchStatus = 'partial_or_pending';
  }

  let status: QuestionBank['status'] = 'draft';
  if (extractedCount > 0 && verifiedCount === extractedCount && verifiedAnswerCount === extractedCount) {
    status = 'verified';
  } else if (questions.some((q) => q.verificationStatus === 'needs_review' || q.flaggedIssues.length > 0)) {
    status = 'needs_review';
  }

  return {
    detectedSubjects,
    paper: {
      ...paper,
      totalQuestionsExpected: Math.max(paper.totalQuestionsExpected || 0, extractedCount),
      extractedCount,
      verifiedCount,
      matchedAnswerCount,
      verifiedAnswerCount,
      unclassifiedCount,
      detectedSubjects,
      answerMatchStatus,
      status,
      updatedAt: now,
    },
  };
}

export function createFirestoreQuestionStore(): QuestionStoreRepository {
  return {
    async listExistingHashEntries(): Promise<ExistingHashEntry[]> {
      const db = getAdminDb();
      const snap = await db
        .collection('questions')
        .select('normalizedHash', 'questionNumber', 'sourcePaperName', 'originalText')
        .get();
      const entries: ExistingHashEntry[] = [];
      for (const docSnap of snap.docs) {
        const d = docSnap.data();
        const normalizedHash =
          typeof d.normalizedHash === 'string' && d.normalizedHash.trim()
            ? d.normalizedHash.trim()
            : normalizeQuestionHash(String(d.originalText ?? ''));
        if (!normalizedHash) continue;
        entries.push({
          id: docSnap.id,
          normalizedHash,
          questionNumber: typeof d.questionNumber === 'number' ? d.questionNumber : 1,
          sourcePaperName: String(d.sourcePaperName || 'Question Bank'),
        });
      }
      return entries;
    },

    async listSubjects(): Promise<Subject[]> {
      const db = getAdminDb();
      const snap = await db.collection('subjects').get();
      return snap.docs.map((docSnap) => {
        const d = docSnap.data();
        return {
          id: docSnap.id,
          name: String(d.name ?? 'Unclassified'),
          code: String(d.code ?? ''),
          description: String(d.description ?? ''),
          questionCount: typeof d.questionCount === 'number' ? d.questionCount : 0,
          chapterCount: typeof d.chapterCount === 'number' ? d.chapterCount : 0,
          createdAt: String(d.createdAt ?? ''),
        };
      });
    },

    async getPaper(paperId: string): Promise<QuestionBank | null> {
      const db = getAdminDb();
      const snap = await db.collection('questionBanks').doc(paperId).get();
      if (!snap.exists) return null;
      return { ...(snap.data() as QuestionBank), id: snap.id };
    },

    async listQuestionsByPaper(paperId: string): Promise<StoredQuestion[]> {
      const db = getAdminDb();
      const snap = await db.collection('questions').where('sourcePaperId', '==', paperId).get();
      return snap.docs.map((docSnap) => {
        const d = docSnap.data() as StoredQuestion;
        return {
          ...d,
          id: docSnap.id,
          normalizedHash: d.normalizedHash || normalizeQuestionHash(d.originalText || ''),
        };
      });
    },

    async getQuestion(questionId: string): Promise<StoredQuestion | null> {
      const db = getAdminDb();
      const snap = await db.collection('questions').doc(questionId).get();
      if (!snap.exists) return null;
      const d = snap.data() as StoredQuestion;
      return {
        ...d,
        id: snap.id,
        normalizedHash: d.normalizedHash || normalizeQuestionHash(d.originalText || ''),
      };
    },

    async savePaperAndQuestions({ subjectsToUpsert, paper, questionsToSave, questionIdsToDelete }) {
      const db = getAdminDb();
      const ops: Array<(batch: FirebaseFirestore.WriteBatch) => void> = [];

      for (const subj of subjectsToUpsert) {
        const ref = db.collection('subjects').doc(subj.id);
        ops.push((b) => b.set(ref, subj, { merge: true }));
      }

      const paperRef = db.collection('questionBanks').doc(paper.id);
      ops.push((b) => b.set(paperRef, paper));

      for (const q of questionsToSave) {
        const qRef = db.collection('questions').doc(q.id);
        ops.push((b) => b.set(qRef, q));
      }

      for (const delId of questionIdsToDelete) {
        const delRef = db.collection('questions').doc(delId);
        ops.push((b) => b.delete(delRef));
      }

      // Firestore limits each WriteBatch to 500 operations; chunk safely at 450
      const CHUNK_SIZE = 450;
      for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
        const batch = db.batch();
        const slice = ops.slice(i, i + CHUNK_SIZE);
        for (const fn of slice) fn(batch);
        await batch.commit();
      }
    },

    async updateQuestionAndPaper(question: StoredQuestion, updatedPaper: QuestionBank | null): Promise<void> {
      const db = getAdminDb();
      const batch = db.batch();
      batch.set(db.collection('questions').doc(question.id), question);
      if (updatedPaper) {
        batch.set(db.collection('questionBanks').doc(updatedPaper.id), updatedPaper);
      }
      await batch.commit();
    },

    async deleteQuestionAndPaper(questionId: string, updatedPaper: QuestionBank | null): Promise<void> {
      const db = getAdminDb();
      const batch = db.batch();
      batch.delete(db.collection('questions').doc(questionId));
      if (updatedPaper) {
        batch.set(db.collection('questionBanks').doc(updatedPaper.id), updatedPaper);
      }
      await batch.commit();
    },
  };
}

export async function extractQuestionsFromTextService(
  input: {
    text: string;
    skipAiFallback?: boolean;
    sequentialRenumber?: boolean;
  },
  repo: QuestionStoreRepository
): Promise<
  | {
      ok: true;
      items: ExtractedQuestionDraft[];
      duplicateCount: number;
      provider: 'pdfjs';
      rawText: string;
    }
  | { ok: false; error: string; statusCode: number }
> {
  const raw = typeof input.text === 'string' ? input.text.trim() : '';
  if (!raw) {
    return { ok: false, error: 'No text provided to extract questions from.', statusCode: 400 };
  }
  if (raw.length > MAX_PASTE_TEXT_LENGTH) {
    return {
      ok: false,
      error: `Pasted text exceeds the maximum allowed length (${MAX_PASTE_TEXT_LENGTH.toLocaleString()} characters).`,
      statusCode: 400,
    };
  }

  let extracted: ParsedQuestionItem[] = parseRawQuestionText(raw, 'paste');
  if (extracted.length === 0 && input.skipAiFallback) {
    extracted = [parseSingleQuestionBlock(raw, { questionNumberHint: 1, provider: 'paste' })];
  }

  if (input.sequentialRenumber && extracted.length > 0) {
    extracted = extracted.map((item, idx) => {
      const filteredIssues = (item.flaggedIssues ?? []).filter(
        (iss) => !iss.toLowerCase().startsWith('duplicate question number')
      );
      const nextItem: ParsedQuestionItem = {
        ...item,
        questionNumber: idx + 1,
        flaggedIssues: filteredIssues,
      };
      nextItem.extractionStatus = computeExtractionStatus(nextItem);
      return nextItem;
    });
  }

  const existingEntries = await repo.listExistingHashEntries();
  const existingHashMap = new Map<string, ExistingHashEntry>();
  for (const entry of existingEntries) {
    if (!existingHashMap.has(entry.normalizedHash)) {
      existingHashMap.set(entry.normalizedHash, entry);
    }
  }

  const qNumCounts = new Map<number, number>();
  for (const item of extracted) {
    qNumCounts.set(item.questionNumber, (qNumCounts.get(item.questionNumber) ?? 0) + 1);
  }

  const seenInBatch = new Set<string>();
  let duplicateCount = 0;

  const items: ExtractedQuestionDraft[] = extracted.map((item) => {
    const cleanIssues = (item.flaggedIssues ?? []).filter(
      (iss) =>
        !iss.startsWith('Possible duplicate of') &&
        iss !== 'Possible duplicate within this document' &&
        !iss.startsWith('Duplicate question number (Q')
    );

    let isDup = false;
    if ((qNumCounts.get(item.questionNumber) ?? 0) > 1) {
      cleanIssues.push(`Duplicate question number (Q${item.questionNumber}) in source paper`);
      isDup = true;
    }

    const h = normalizeQuestionHash(item.originalText ?? '');
    if (h) {
      const existingDup = existingHashMap.get(h);
      if (existingDup) {
        cleanIssues.push(
          `Possible duplicate of Q${existingDup.questionNumber} in "${existingDup.sourcePaperName}"`
        );
        isDup = true;
      } else if (seenInBatch.has(h)) {
        cleanIssues.push('Possible duplicate within this document');
        isDup = true;
      }
      seenInBatch.add(h);
    }
    if (isDup) duplicateCount += 1;

    const extractionStatus: ExtractionStatus = computeExtractionStatus({
      originalText: item.originalText ?? '',
      optionA: item.optionA ?? '',
      optionB: item.optionB ?? '',
      optionC: item.optionC ?? '',
      optionD: item.optionD ?? '',
      flaggedIssues: cleanIssues,
    });
    const verificationStatus: VerificationStatus =
      cleanIssues.length > 0 || extractionStatus !== 'extracted' ? 'needs_review' : 'pending';

    return {
      questionNumber: item.questionNumber,
      originalText: item.originalText,
      englishTranslation: item.englishTranslation,
      optionA: item.optionA,
      optionB: item.optionB,
      optionC: item.optionC,
      optionD: item.optionD,
      explanation: item.explanation,
      difficulty: item.difficulty,
      sectionLabel: item.sectionLabel,
      pageNumber: item.pageNumber ?? null,
      rawSourceText: item.rawSourceText ?? '',
      extractionProvider: 'paste',
      extractionStatus,
      language: detectLanguageFromTexts([
        item.originalText,
        item.optionA,
        item.optionB,
        item.optionC,
        item.optionD,
      ]),
      verificationStatus,
      flaggedIssues: cleanIssues,
    };
  });

  return {
    ok: true,
    items,
    duplicateCount,
    provider: 'pdfjs',
    rawText: raw,
  };
}

export async function upsertPaperToFirestoreService(
  existingPaperId: string | null,
  payload: PaperImportPayload,
  repo: QuestionStoreRepository,
  options?: { nowIso?: string }
): Promise<
  | { ok: true; statusCode: 200 | 201; data: PaperImportResult }
  | { ok: false; statusCode: number; error: string }
> {
  if (existingPaperId && !isValidFirestoreDocId(existingPaperId)) {
    return { ok: false, statusCode: 400, error: 'Invalid paper ID.' };
  }

  const name = typeof payload.name === 'string' ? payload.name.trim() : '';
  if (!name) {
    return { ok: false, statusCode: 400, error: 'Paper name is required.' };
  }
  if (!Array.isArray(payload.questions) || payload.questions.length === 0) {
    return { ok: false, statusCode: 400, error: 'At least one question is required.' };
  }
  if (payload.questions.length > MAX_IMPORT_QUESTIONS) {
    return {
      ok: false,
      statusCode: 400,
      error: `Cannot import more than ${MAX_IMPORT_QUESTIONS} questions in a single request.`,
    };
  }

  const now = options?.nowIso ?? new Date().toISOString();
  const existingPaper = existingPaperId ? await repo.getPaper(existingPaperId) : null;
  if (existingPaperId && !existingPaper) {
    return { ok: false, statusCode: 404, error: 'Question paper not found.' };
  }

  const existingQuestions = existingPaperId ? await repo.listQuestionsByPaper(existingPaperId) : [];
  const existingQMap = new Map(existingQuestions.map((q) => [q.id, q]));

  // Load current subjects and ensure Unclassified + any UPTET / detected subject names exist cleanly
  const existingSubjects = await repo.listSubjects();
  const subjectById = new Map<string, Subject>(existingSubjects.map((s) => [s.id, s]));
  const subjectByLowerName = new Map<string, Subject>(
    existingSubjects.map((s) => [s.name.trim().toLowerCase(), s])
  );
  const subjectsToUpsertMap = new Map<string, Subject>();

  const ensureSubject = (preferredId: string | null | undefined, preferredName: string | null | undefined): Subject => {
    if (preferredId && subjectById.has(preferredId)) {
      return subjectById.get(preferredId)!;
    }
    const trimmedName = (preferredName ?? '').trim();
    if (trimmedName) {
      const existingByName = subjectByLowerName.get(trimmedName.toLowerCase());
      if (existingByName) return existingByName;

      const created: Subject = {
        id: trimmedName.toLowerCase() === 'unclassified' ? UNCLASSIFIED_SUBJECT_ID : genId('sub'),
        name: trimmedName,
        code: deriveSubjectCode(trimmedName),
        description: '',
        questionCount: 0,
        chapterCount: 0,
        createdAt: now,
      };
      subjectById.set(created.id, created);
      subjectByLowerName.set(created.name.toLowerCase(), created);
      subjectsToUpsertMap.set(created.id, created);
      return created;
    }

    const fallback = subjectById.get(UNCLASSIFIED_SUBJECT_ID) ?? {
      id: UNCLASSIFIED_SUBJECT_ID,
      name: 'Unclassified',
      code: 'UNC',
      description: 'Questions awaiting subject assignment.',
      questionCount: 0,
      chapterCount: 0,
      createdAt: now,
    };
    if (!subjectById.has(UNCLASSIFIED_SUBJECT_ID)) {
      subjectById.set(fallback.id, fallback);
      subjectByLowerName.set('unclassified', fallback);
      subjectsToUpsertMap.set(fallback.id, fallback);
    }
    return fallback;
  };

  const paperId = existingPaperId ?? genId('paper');
  const examName = typeof payload.examName === 'string' ? payload.examName.trim() : existingPaper?.examName ?? '';
  const importMethod = normalizeImportMethod(payload.importMethod ?? existingPaper?.importMethod ?? 'manual');
  const firstDraftSubjectName = payload.questions[0]?.detectedSubject ?? null;
  const primarySubject = ensureSubject(payload.subjectId ?? existingPaper?.subjectId, firstDraftSubjectName);

  const detectedPaperLang =
    typeof payload.language === 'string' && payload.language.trim()
      ? payload.language.trim()
      : detectLanguageFromTexts(
          payload.questions.flatMap((q) => [
            q.originalText ?? '',
            q.optionA ?? '',
            q.optionB ?? '',
            q.optionC ?? '',
            q.optionD ?? '',
          ])
        );

  const keptIds = new Set<string>();
  const questionsToSave: StoredQuestion[] = payload.questions.map((draft, idx) => {
    const canReuseId = Boolean(draft.id && existingQMap.has(draft.id));
    const qId = canReuseId ? draft.id! : genId('q');
    const prevQ = canReuseId ? existingQMap.get(qId)! : null;
    keptIds.add(qId);

    const originalText = String(draft.originalText ?? '').trim();
    const optionA = String(draft.optionA ?? '').trim();
    const optionB = String(draft.optionB ?? '').trim();
    const optionC = String(draft.optionC ?? '').trim();
    const optionD = String(draft.optionD ?? '').trim();

    const validAns = normalizeOptionKey(draft.correctAnswer);
    const flaggedIssues = Array.isArray(draft.flaggedIssues)
      ? draft.flaggedIssues.map((x) => String(x)).filter(Boolean)
      : [];
    const computedExStatus = computeExtractionStatus({
      originalText,
      optionA,
      optionB,
      optionC,
      optionD,
      flaggedIssues,
    });
    const isComplete =
      Boolean(originalText) && Boolean(optionA) && Boolean(optionB) && Boolean(optionC) && Boolean(optionD);

    const resolvedSubject = ensureSubject(
      draft.subjectId ?? primarySubject.id,
      draft.detectedSubject ?? primarySubject.name
    );

    const vStatus: VerificationStatus = payload.publishQuiz
      ? isComplete
        ? 'verified'
        : 'needs_review'
      : normalizeVerificationStatus(
          draft.verificationStatus,
          flaggedIssues.length > 0 || !isComplete ? 'needs_review' : 'pending'
        );

    const ansStatus: AnswerStatus = payload.publishQuiz
      ? validAns
        ? 'verified'
        : 'unmatched'
      : normalizeAnswerStatus(draft.answerStatus, Boolean(validAns));

    const classificationStatus: ClassificationStatus =
      resolvedSubject.id === UNCLASSIFIED_SUBJECT_ID
        ? 'unclassified'
        : draft.classificationStatus === 'auto' || draft.classificationStatus === 'manual'
          ? draft.classificationStatus
          : 'manual';

    const chapterName =
      typeof draft.detectedChapter === 'string' && draft.detectedChapter.trim()
        ? draft.detectedChapter.trim()
        : typeof draft.sectionLabel === 'string' && draft.sectionLabel.trim()
          ? draft.sectionLabel.trim()
          : prevQ?.chapterName ?? null;

    const qLang =
      typeof draft.language === 'string' && draft.language.trim()
        ? draft.language.trim()
        : detectedPaperLang;

    return {
      id: qId,
      questionNumber:
        typeof draft.questionNumber === 'number' && Number.isFinite(draft.questionNumber) && draft.questionNumber > 0
          ? Math.round(draft.questionNumber)
          : idx + 1,
      originalText,
      englishTranslation: draft.englishTranslation?.trim() || null,
      optionA,
      optionB,
      optionC,
      optionD,
      optionAEn: draft.optionAEn?.trim() || null,
      optionBEn: draft.optionBEn?.trim() || null,
      optionCEn: draft.optionCEn?.trim() || null,
      optionDEn: draft.optionDEn?.trim() || null,
      correctAnswer: validAns,
      explanation: draft.explanation?.trim() || null,
      subjectId: resolvedSubject.id,
      subjectName: resolvedSubject.name,
      chapterId: draft.chapterId ?? prevQ?.chapterId ?? null,
      chapterName,
      sourcePaperId: paperId,
      sourcePaperName: name,
      examName,
      sectionLabel: draft.sectionLabel?.trim() || chapterName || null,
      language: qLang,
      classificationConfidence:
        typeof draft.classificationConfidence === 'number' ? draft.classificationConfidence : 1,
      classificationStatus,
      difficulty: draft.difficulty?.trim() || null,
      verificationStatus: vStatus,
      answerStatus: ansStatus,
      flaggedIssues,
      rawSourceText: String(draft.rawSourceText ?? '').trim(),
      pageNumber: typeof draft.pageNumber === 'number' && draft.pageNumber > 0 ? Math.round(draft.pageNumber) : null,
      extractionProvider: draft.extractionProvider || 'paste',
      extractionStatus: computedExStatus,
      sourceType: prevQ?.sourceType ?? 'manual',
      googleDocId: prevQ?.googleDocId ?? null,
      googleDocFingerprint: prevQ?.googleDocFingerprint ?? null,
      googleSourceId: prevQ?.googleSourceId ?? null,
      manuallyEdited: prevQ?.manuallyEdited ?? false,
      syncStatus: prevQ?.syncStatus ?? 'local',
      lastSyncedAt: prevQ?.lastSyncedAt ?? null,
      normalizedHash: normalizeQuestionHash(originalText),
      createdAt: prevQ?.createdAt ?? now,
      updatedAt: now,
    };
  });

  const questionIdsToDelete = existingPaperId
    ? existingQuestions.map((q) => q.id).filter((id) => !keptIds.has(id))
    : [];

  const basePaper: QuestionBank = {
    id: paperId,
    name,
    examName,
    subjectId: primarySubject.id,
    subjectName: primarySubject.name,
    chapterId: payload.chapterId ?? existingPaper?.chapterId ?? null,
    chapterName: questionsToSave[0]?.chapterName ?? existingPaper?.chapterName ?? null,
    year: payload.year?.trim() || existingPaper?.year || null,
    language: detectedPaperLang,
    totalQuestionsExpected:
      typeof payload.totalQuestionsExpected === 'number' && payload.totalQuestionsExpected > 0
        ? Math.round(payload.totalQuestionsExpected)
        : questionsToSave.length,
    answerMatchSummary:
      (payload.answerMatchSummary as QuestionBank['answerMatchSummary']) ??
      existingPaper?.answerMatchSummary ??
      null,
    sourceDocumentId: existingPaper?.sourceDocumentId ?? null,
    sourceFileName: existingPaper?.sourceFileName ?? null,
    answerKeyDocumentId: existingPaper?.answerKeyDocumentId ?? null,
    answerKeyFileName: existingPaper?.answerKeyFileName ?? null,
    publishedQuizId: existingPaper?.publishedQuizId ?? null,
    importMethod,
    status: existingPaper?.status ?? 'draft',
    createdAt: existingPaper?.createdAt ?? now,
    updatedAt: now,
  };

  const { paper: summarizedPaper, detectedSubjects } = computePaperSummaryFields(basePaper, questionsToSave, now);

  await repo.savePaperAndQuestions({
    subjectsToUpsert: Array.from(subjectsToUpsertMap.values()),
    paper: summarizedPaper,
    questionsToSave,
    questionIdsToDelete,
  });

  return {
    ok: true,
    statusCode: existingPaperId ? 200 : 201,
    data: {
      paperId,
      importedCount: questionsToSave.length,
      detectedSubjects,
      status: summarizedPaper.status,
      publishedQuizId: null,
    },
  };
}

export async function updateQuestionInFirestoreService(
  questionId: string,
  patch: Partial<Question>,
  repo: QuestionStoreRepository,
  options?: { nowIso?: string }
): Promise<
  | { ok: true; question: Question }
  | { ok: false; statusCode: number; error: string }
> {
  if (!isValidFirestoreDocId(questionId)) {
    return { ok: false, statusCode: 400, error: 'Invalid question ID.' };
  }

  const existing = await repo.getQuestion(questionId);
  if (!existing) {
    return { ok: false, statusCode: 404, error: 'Question not found.' };
  }

  const now = options?.nowIso ?? new Date().toISOString();
  const nextOrig =
    typeof patch.originalText === 'string' ? patch.originalText.trim() : existing.originalText;
  if (!nextOrig) {
    return { ok: false, statusCode: 400, error: 'Question text cannot be empty.' };
  }

  const nextOptionA = typeof patch.optionA === 'string' ? patch.optionA.trim() : existing.optionA;
  const nextOptionB = typeof patch.optionB === 'string' ? patch.optionB.trim() : existing.optionB;
  const nextOptionC = typeof patch.optionC === 'string' ? patch.optionC.trim() : existing.optionC;
  const nextOptionD = typeof patch.optionD === 'string' ? patch.optionD.trim() : existing.optionD;

  const nextAns: OptionKey | null =
    patch.correctAnswer === null
      ? null
      : patch.correctAnswer !== undefined
        ? normalizeOptionKey(patch.correctAnswer)
        : existing.correctAnswer;

  const nextVerStatus = normalizeVerificationStatus(patch.verificationStatus, existing.verificationStatus);
  const nextAnsStatus =
    patch.answerStatus !== undefined
      ? normalizeAnswerStatus(patch.answerStatus, Boolean(nextAns))
      : nextAns === null
        ? 'unmatched'
        : existing.answerStatus;

  const nextSubjectId =
    typeof patch.subjectId === 'string' && patch.subjectId.trim()
      ? patch.subjectId.trim()
      : existing.subjectId;

  let nextSubjectName = existing.subjectName || 'Unclassified';
  if (typeof patch.subjectName === 'string' && patch.subjectName.trim()) {
    nextSubjectName = patch.subjectName.trim();
  } else if (nextSubjectId !== existing.subjectId) {
    const allSubjects = await repo.listSubjects();
    const matched = allSubjects.find((s) => s.id === nextSubjectId);
    if (matched) {
      nextSubjectName = matched.name;
    } else if (nextSubjectId === UNCLASSIFIED_SUBJECT_ID) {
      nextSubjectName = 'Unclassified';
    }
  }

  const nextChapterId =
    patch.chapterId !== undefined ? (patch.chapterId ? String(patch.chapterId) : null) : existing.chapterId;

  const nextClassificationStatus: ClassificationStatus =
    nextSubjectId === UNCLASSIFIED_SUBJECT_ID
      ? 'unclassified'
      : typeof patch.subjectId === 'string' || patch.chapterId !== undefined
        ? 'manual'
        : existing.classificationStatus ?? 'manual';

  const nextFlaggedIssues = Array.isArray(patch.flaggedIssues)
    ? patch.flaggedIssues.map((x) => String(x)).filter(Boolean)
    : existing.flaggedIssues ?? [];

  const nextManuallyEdited =
    typeof patch.manuallyEdited === 'boolean'
      ? patch.manuallyEdited
      : existing.sourceType === 'google_docs' || Boolean(existing.googleDocId)
        ? true
        : Boolean(existing.manuallyEdited);

  const nextQuestion: StoredQuestion = {
    ...existing,
    questionNumber:
      typeof patch.questionNumber === 'number' && Number.isFinite(patch.questionNumber) && patch.questionNumber > 0
        ? Math.round(patch.questionNumber)
        : existing.questionNumber,
    originalText: nextOrig,
    englishTranslation:
      patch.englishTranslation !== undefined
        ? patch.englishTranslation
          ? String(patch.englishTranslation).trim()
          : null
        : existing.englishTranslation,
    optionA: nextOptionA,
    optionB: nextOptionB,
    optionC: nextOptionC,
    optionD: nextOptionD,
    optionAEn:
      patch.optionAEn !== undefined
        ? patch.optionAEn
          ? String(patch.optionAEn).trim()
          : null
        : existing.optionAEn,
    optionBEn:
      patch.optionBEn !== undefined
        ? patch.optionBEn
          ? String(patch.optionBEn).trim()
          : null
        : existing.optionBEn,
    optionCEn:
      patch.optionCEn !== undefined
        ? patch.optionCEn
          ? String(patch.optionCEn).trim()
          : null
        : existing.optionCEn,
    optionDEn:
      patch.optionDEn !== undefined
        ? patch.optionDEn
          ? String(patch.optionDEn).trim()
          : null
        : existing.optionDEn,
    correctAnswer: nextAns,
    explanation:
      patch.explanation !== undefined
        ? patch.explanation
          ? String(patch.explanation).trim()
          : null
        : existing.explanation,
    subjectId: nextSubjectId,
    subjectName: nextSubjectName,
    chapterId: nextChapterId,
    chapterName:
      patch.chapterName !== undefined
        ? patch.chapterName
          ? String(patch.chapterName).trim()
          : null
        : existing.chapterName ?? null,
    sectionLabel:
      patch.sectionLabel !== undefined
        ? patch.sectionLabel
          ? String(patch.sectionLabel).trim()
          : null
        : existing.sectionLabel ?? null,
    language:
      typeof patch.language === 'string' && patch.language.trim()
        ? patch.language.trim()
        : existing.language ?? 'English',
    classificationStatus: nextClassificationStatus,
    difficulty:
      patch.difficulty !== undefined
        ? patch.difficulty
          ? String(patch.difficulty).trim()
          : null
        : existing.difficulty,
    verificationStatus: nextVerStatus,
    answerStatus: nextAnsStatus,
    flaggedIssues: nextFlaggedIssues,
    extractionStatus: computeExtractionStatus({
      originalText: nextOrig,
      optionA: nextOptionA,
      optionB: nextOptionB,
      optionC: nextOptionC,
      optionD: nextOptionD,
      flaggedIssues: nextFlaggedIssues,
    }),
    manuallyEdited: nextManuallyEdited,
    normalizedHash: normalizeQuestionHash(nextOrig),
    updatedAt: now,
  };

  let updatedPaper: QuestionBank | null = null;
  if (existing.sourcePaperId) {
    const parentPaper = await repo.getPaper(existing.sourcePaperId);
    if (parentPaper) {
      const siblingQuestions = await repo.listQuestionsByPaper(existing.sourcePaperId);
      const nextSiblings = siblingQuestions.map((q) => (q.id === questionId ? nextQuestion : q));
      updatedPaper = computePaperSummaryFields(parentPaper, nextSiblings, now).paper;
    }
  }

  await repo.updateQuestionAndPaper(nextQuestion, updatedPaper);
  const { normalizedHash: _omitHash, ...publicQuestion } = nextQuestion;
  void _omitHash;
  return { ok: true, question: publicQuestion };
}

export async function deleteQuestionInFirestoreService(
  questionId: string,
  repo: QuestionStoreRepository,
  options?: { nowIso?: string }
): Promise<
  | { ok: true }
  | { ok: false; statusCode: number; error: string }
> {
  if (!isValidFirestoreDocId(questionId)) {
    return { ok: false, statusCode: 400, error: 'Invalid question ID.' };
  }

  const existing = await repo.getQuestion(questionId);
  if (!existing) {
    return { ok: false, statusCode: 404, error: 'Question not found.' };
  }

  const now = options?.nowIso ?? new Date().toISOString();
  let updatedPaper: QuestionBank | null = null;
  if (existing.sourcePaperId) {
    const parentPaper = await repo.getPaper(existing.sourcePaperId);
    if (parentPaper) {
      const siblingQuestions = await repo.listQuestionsByPaper(existing.sourcePaperId);
      const remaining = siblingQuestions.filter((q) => q.id !== questionId);
      updatedPaper = computePaperSummaryFields(parentPaper, remaining, now).paper;
    }
  }

  await repo.deleteQuestionAndPaper(questionId, updatedPaper);
  return { ok: true };
}
