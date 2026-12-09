import crypto from 'node:crypto';
import type {
  GoogleDocSource,
  GoogleDocSyncPreview,
  GoogleSyncLog,
  OptionKey,
  PaperSubjectSummary,
  QuestionBank,
  Subject,
} from '../../src/types.js';
import {
  computeGoogleDocSyncDiff,
  computeQuestionFingerprints,
  detectTextLanguage,
  extractGoogleDocId,
  fetchGoogleDocLive,
  parseGoogleDocContent,
  type ExistingBankHashRow,
  type ExistingLinkedQuestionRow,
  type GoogleDocOptionKey,
} from '../../server/googleDocs.js';

export type LiveGoogleDocFetchResult = Awaited<ReturnType<typeof fetchGoogleDocLive>>;
import { getAdminDb } from './firebaseAdmin.js';
import {
  isValidFirestoreDocId,
  normalizeQuestionHash,
  UNCLASSIFIED_SUBJECT_ID,
  type StoredQuestion,
} from './questionStore.js';

export const MAX_GOOGLE_DOC_TEXT_LENGTH = 400_000;
export const MAX_GOOGLE_DOC_SYNC_ITEMS = 500;
const MAX_SYNC_LOGS_LIMIT = 30;
const FIRESTORE_BATCH_LIMIT = 400;

export interface ParsePreviewInput {
  docUrlOrId?: string;
  rawText?: string;
  title?: string;
  googleDocId?: string;
  url?: string;
}

export interface ImportSyncItemInput {
  questionNumber: number;
  originalText: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correctAnswer: GoogleDocOptionKey | null;
  explanation?: string | null;
  sectionLabel?: string | null;
  language?: string;
  rawSourceText?: string;
  diffStatus: 'new' | 'unchanged' | 'modified' | 'conflict' | 'duplicate';
  existingQuestionId?: string | null;
  include?: boolean;
  conflictAction?: 'keep_local' | 'use_doc';
}

export interface ImportSyncPayload {
  googleDocId?: string;
  title?: string;
  url?: string;
  modifiedTime?: string | null;
  contentHash?: string;
  examPreset?: string;
  subjectId?: string;
  subjectName?: string;
  chapterId?: string | null;
  paperName?: string;
  markRemovedFromDoc?: boolean;
  removedQuestionIds?: string[];
  items?: ImportSyncItemInput[];
}

export interface ImportSyncResult {
  ok: true;
  sourceId: string;
  paperId: string;
  insertedCount: number;
  updatedCount: number;
  unchangedCount: number;
  skippedDuplicateCount: number;
  preservedConflictCount: number;
  removedKeptLocallyCount: number;
  totalLinkedQuestions: number;
  summary: string;
}

export interface GoogleDocsRepository {
  listSources(): Promise<GoogleDocSource[]>;
  getSourceById(sourceId: string): Promise<GoogleDocSource | null>;
  getSourceByGoogleDocId(googleDocId: string): Promise<GoogleDocSource | null>;
  listSyncLogs(limit: number): Promise<GoogleSyncLog[]>;
  listSubjects(): Promise<Subject[]>;
  getPaper(paperId: string): Promise<QuestionBank | null>;
  listQuestionsByGoogleDocId(googleDocId: string): Promise<StoredQuestion[]>;
  listQuestionsByPaper(paperId: string): Promise<StoredQuestion[]>;
  listOtherBankHashes(excludeGoogleDocId: string): Promise<ExistingBankHashRow[]>;
  commitSyncChanges(args: {
    subjectToUpsert: Subject | null;
    paper: QuestionBank;
    questionsToSave: StoredQuestion[];
    source: GoogleDocSource;
    syncLog: GoogleSyncLog;
  }): Promise<void>;
  unlinkSource(args: {
    sourceId: string;
    questionsToDetach: StoredQuestion[];
  }): Promise<void>;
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
      .slice(0, 4)
      .map((w) => w[0].toUpperCase())
      .join('');
  }
  if (ascii.length === 1) {
    return ascii[0].slice(0, 6).toUpperCase();
  }
  return 'SUB';
}

function computePaperSummary(
  paper: QuestionBank,
  questions: StoredQuestion[],
  now: string
): QuestionBank {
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
  };
}

function mapStoredQuestionFromDoc(id: string, d: Record<string, unknown>): StoredQuestion {
  const origText = String(d.originalText ?? '');
  const correctRaw = d.correctAnswer;
  const correctAnswer: OptionKey | null =
    correctRaw === 'A' || correctRaw === 'B' || correctRaw === 'C' || correctRaw === 'D'
      ? correctRaw
      : null;

  return {
    id,
    questionNumber: typeof d.questionNumber === 'number' ? d.questionNumber : 1,
    originalText: origText,
    englishTranslation: typeof d.englishTranslation === 'string' ? d.englishTranslation : null,
    optionA: String(d.optionA ?? ''),
    optionB: String(d.optionB ?? ''),
    optionC: String(d.optionC ?? ''),
    optionD: String(d.optionD ?? ''),
    optionAEn: typeof d.optionAEn === 'string' ? d.optionAEn : null,
    optionBEn: typeof d.optionBEn === 'string' ? d.optionBEn : null,
    optionCEn: typeof d.optionCEn === 'string' ? d.optionCEn : null,
    optionDEn: typeof d.optionDEn === 'string' ? d.optionDEn : null,
    correctAnswer,
    explanation: typeof d.explanation === 'string' ? d.explanation : null,
    subjectId: String(d.subjectId ?? UNCLASSIFIED_SUBJECT_ID),
    subjectName: String(d.subjectName ?? 'Unclassified'),
    chapterId: typeof d.chapterId === 'string' ? d.chapterId : null,
    chapterName: typeof d.chapterName === 'string' ? d.chapterName : null,
    sourcePaperId: typeof d.sourcePaperId === 'string' ? d.sourcePaperId : '',
    sourcePaperName: typeof d.sourcePaperName === 'string' ? d.sourcePaperName : undefined,
    sectionLabel: typeof d.sectionLabel === 'string' ? d.sectionLabel : null,
    language: String(d.language ?? 'English'),
    classificationConfidence:
      typeof d.classificationConfidence === 'number' ? d.classificationConfidence : null,
    classificationStatus:
      d.classificationStatus === 'auto' ||
      d.classificationStatus === 'manual' ||
      d.classificationStatus === 'unclassified'
        ? d.classificationStatus
        : 'manual',
    difficulty: typeof d.difficulty === 'string' ? d.difficulty : null,
    verificationStatus:
      d.verificationStatus === 'verified' ||
      d.verificationStatus === 'needs_review' ||
      d.verificationStatus === 'pending'
        ? d.verificationStatus
        : 'pending',
    answerStatus:
      d.answerStatus === 'verified' ||
      d.answerStatus === 'pending_review' ||
      d.answerStatus === 'unmatched'
        ? d.answerStatus
        : correctAnswer
          ? 'verified'
          : 'unmatched',
    flaggedIssues: Array.isArray(d.flaggedIssues) ? d.flaggedIssues.map(String) : [],
    rawSourceText: String(d.rawSourceText ?? ''),
    pageNumber: typeof d.pageNumber === 'number' ? d.pageNumber : null,
    extractionProvider:
      typeof d.extractionProvider === 'string'
        ? (d.extractionProvider as StoredQuestion['extractionProvider'])
        : 'google_docs',
    extractionStatus:
      d.extractionStatus === 'extracted' ||
      d.extractionStatus === 'needs_review' ||
      d.extractionStatus === 'incomplete' ||
      d.extractionStatus === 'duplicate'
        ? d.extractionStatus
        : 'extracted',
    sourceType:
      d.sourceType === 'google_docs' || d.sourceType === 'upload' || d.sourceType === 'manual'
        ? d.sourceType
        : 'google_docs',
    googleDocId: typeof d.googleDocId === 'string' ? d.googleDocId : null,
    googleDocFingerprint: typeof d.googleDocFingerprint === 'string' ? d.googleDocFingerprint : null,
    googleSourceId: typeof d.googleSourceId === 'string' ? d.googleSourceId : null,
    manuallyEdited: Boolean(d.manuallyEdited),
    syncStatus:
      d.syncStatus === 'local' ||
      d.syncStatus === 'synced' ||
      d.syncStatus === 'conflict' ||
      d.syncStatus === 'removed_from_doc'
        ? d.syncStatus
        : 'local',
    lastSyncedAt: typeof d.lastSyncedAt === 'string' ? d.lastSyncedAt : null,
    normalizedHash:
      typeof d.normalizedHash === 'string' && d.normalizedHash.trim()
        ? d.normalizedHash
        : normalizeQuestionHash(origText),
    createdAt: String(d.createdAt ?? ''),
    updatedAt: String(d.updatedAt ?? ''),
  };
}

function mapGoogleDocSourceFromDoc(id: string, d: Record<string, unknown>): GoogleDocSource {
  return {
    id,
    googleDocId: String(d.googleDocId ?? ''),
    title: String(d.title ?? 'Untitled Google Doc'),
    url: String(d.url ?? ''),
    examPreset: String(d.examPreset ?? ''),
    subjectId: String(d.subjectId ?? UNCLASSIFIED_SUBJECT_ID),
    subjectName: typeof d.subjectName === 'string' ? d.subjectName : undefined,
    chapterId: typeof d.chapterId === 'string' ? d.chapterId : null,
    paperId: typeof d.paperId === 'string' ? d.paperId : null,
    paperName: typeof d.paperName === 'string' ? d.paperName : null,
    lastModifiedTime: typeof d.lastModifiedTime === 'string' ? d.lastModifiedTime : null,
    lastContentHash: String(d.lastContentHash ?? ''),
    lastSyncedAt: typeof d.lastSyncedAt === 'string' ? d.lastSyncedAt : null,
    questionCount: typeof d.questionCount === 'number' ? d.questionCount : 0,
    status: String(d.status ?? 'linked'),
    lastError: typeof d.lastError === 'string' ? d.lastError : null,
    createdAt: String(d.createdAt ?? ''),
    updatedAt: String(d.updatedAt ?? ''),
  };
}

function mapGoogleSyncLogFromDoc(id: string, d: Record<string, unknown>): GoogleSyncLog {
  return {
    id,
    sourceId: String(d.sourceId ?? ''),
    googleDocId: String(d.googleDocId ?? ''),
    docTitle: String(d.docTitle ?? ''),
    action: String(d.action ?? 'sync'),
    newCount: typeof d.newCount === 'number' ? d.newCount : 0,
    updatedCount: typeof d.updatedCount === 'number' ? d.updatedCount : 0,
    unchangedCount: typeof d.unchangedCount === 'number' ? d.unchangedCount : 0,
    duplicateCount: typeof d.duplicateCount === 'number' ? d.duplicateCount : 0,
    conflictCount: typeof d.conflictCount === 'number' ? d.conflictCount : 0,
    removedCount: typeof d.removedCount === 'number' ? d.removedCount : 0,
    status: String(d.status ?? 'completed'),
    summary: String(d.summary ?? ''),
    createdAt: String(d.createdAt ?? ''),
  };
}

export function createFirestoreGoogleDocsStore(): GoogleDocsRepository {
  return {
    async listSources(): Promise<GoogleDocSource[]> {
      const db = getAdminDb();
      const [sourcesSnap, subjectsSnap, papersSnap] = await Promise.all([
        db.collection('googleDocumentSources').get(),
        db.collection('subjects').get(),
        db.collection('questionBanks').select('name').get(),
      ]);

      const subjectNames = new Map<string, string>();
      for (const s of subjectsSnap.docs) {
        const name = s.data()?.name;
        if (typeof name === 'string') subjectNames.set(s.id, name);
      }

      const paperNames = new Map<string, string>();
      for (const p of papersSnap.docs) {
        const name = p.data()?.name;
        if (typeof name === 'string') paperNames.set(p.id, name);
      }

      const sources = sourcesSnap.docs.map((docSnap) => {
        const mapped = mapGoogleDocSourceFromDoc(docSnap.id, docSnap.data());
        return {
          ...mapped,
          subjectName: mapped.subjectName || subjectNames.get(mapped.subjectId) || 'Unclassified',
          paperName: mapped.paperName || (mapped.paperId ? paperNames.get(mapped.paperId) ?? null : null),
        };
      });

      sources.sort((a, b) => {
        const aTime = a.lastSyncedAt || a.updatedAt || '';
        const bTime = b.lastSyncedAt || b.updatedAt || '';
        return bTime.localeCompare(aTime);
      });

      return sources;
    },

    async getSourceById(sourceId: string): Promise<GoogleDocSource | null> {
      const db = getAdminDb();
      const snap = await db.collection('googleDocumentSources').doc(sourceId).get();
      if (!snap.exists || !snap.data()) return null;
      return mapGoogleDocSourceFromDoc(snap.id, snap.data()!);
    },

    async getSourceByGoogleDocId(googleDocId: string): Promise<GoogleDocSource | null> {
      const db = getAdminDb();
      const snap = await db
        .collection('googleDocumentSources')
        .where('googleDocId', '==', googleDocId)
        .limit(1)
        .get();
      if (snap.empty) return null;
      const docSnap = snap.docs[0];
      return mapGoogleDocSourceFromDoc(docSnap.id, docSnap.data());
    },

    async listSyncLogs(limit: number): Promise<GoogleSyncLog[]> {
      const db = getAdminDb();
      const snap = await db.collection('googleSyncLogs').get();
      const logs = snap.docs.map((docSnap) => mapGoogleSyncLogFromDoc(docSnap.id, docSnap.data()));
      logs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return logs.slice(0, limit);
    },

    async listSubjects(): Promise<Subject[]> {
      const db = getAdminDb();
      const snap = await db.collection('subjects').get();
      return snap.docs.map((docSnap) => {
        const d = docSnap.data();
        return {
          id: docSnap.id,
          name: String(d.name ?? ''),
          code: String(d.code ?? ''),
          description: String(d.description ?? ''),
          createdAt: String(d.createdAt ?? ''),
        };
      });
    },

    async getPaper(paperId: string): Promise<QuestionBank | null> {
      const db = getAdminDb();
      const snap = await db.collection('questionBanks').doc(paperId).get();
      if (!snap.exists || !snap.data()) return null;
      const d = snap.data()!;
      return {
        id: snap.id,
        name: String(d.name ?? ''),
        examName: String(d.examName ?? ''),
        subjectId: String(d.subjectId ?? UNCLASSIFIED_SUBJECT_ID),
        subjectName: typeof d.subjectName === 'string' ? d.subjectName : undefined,
        chapterId: typeof d.chapterId === 'string' ? d.chapterId : null,
        chapterName: typeof d.chapterName === 'string' ? d.chapterName : null,
        year: typeof d.year === 'string' ? d.year : null,
        language: String(d.language ?? 'English'),
        totalQuestionsExpected:
          typeof d.totalQuestionsExpected === 'number' ? d.totalQuestionsExpected : 0,
        extractedCount: typeof d.extractedCount === 'number' ? d.extractedCount : 0,
        verifiedCount: typeof d.verifiedCount === 'number' ? d.verifiedCount : 0,
        matchedAnswerCount: typeof d.matchedAnswerCount === 'number' ? d.matchedAnswerCount : 0,
        verifiedAnswerCount: typeof d.verifiedAnswerCount === 'number' ? d.verifiedAnswerCount : 0,
        unclassifiedCount: typeof d.unclassifiedCount === 'number' ? d.unclassifiedCount : 0,
        detectedSubjects: Array.isArray(d.detectedSubjects) ? d.detectedSubjects : [],
        answerMatchSummary:
          d.answerMatchSummary && typeof d.answerMatchSummary === 'object'
            ? (d.answerMatchSummary as QuestionBank['answerMatchSummary'])
            : null,
        answerMatchStatus:
          d.answerMatchStatus === 'verified' ||
          d.answerMatchStatus === 'partial_or_pending' ||
          d.answerMatchStatus === 'no_key' ||
          d.answerMatchStatus === 'no_questions'
            ? d.answerMatchStatus
            : 'no_questions',
        sourceDocumentId: typeof d.sourceDocumentId === 'string' ? d.sourceDocumentId : null,
        sourceFileName: typeof d.sourceFileName === 'string' ? d.sourceFileName : null,
        answerKeyDocumentId: typeof d.answerKeyDocumentId === 'string' ? d.answerKeyDocumentId : null,
        answerKeyFileName: typeof d.answerKeyFileName === 'string' ? d.answerKeyFileName : null,
        publishedQuizId: typeof d.publishedQuizId === 'string' ? d.publishedQuizId : null,
        importMethod:
          typeof d.importMethod === 'string'
            ? (d.importMethod as QuestionBank['importMethod'])
            : 'google_docs',
        status:
          d.status === 'verified' || d.status === 'needs_review' || d.status === 'draft'
            ? d.status
            : 'draft',
        createdAt: String(d.createdAt ?? ''),
        updatedAt: String(d.updatedAt ?? ''),
      };
    },

    async listQuestionsByGoogleDocId(googleDocId: string): Promise<StoredQuestion[]> {
      const db = getAdminDb();
      const snap = await db.collection('questions').where('googleDocId', '==', googleDocId).get();
      const list = snap.docs.map((docSnap) => mapStoredQuestionFromDoc(docSnap.id, docSnap.data()));
      list.sort((a, b) => a.questionNumber - b.questionNumber);
      return list;
    },

    async listQuestionsByPaper(paperId: string): Promise<StoredQuestion[]> {
      const db = getAdminDb();
      const snap = await db.collection('questions').where('sourcePaperId', '==', paperId).get();
      const list = snap.docs.map((docSnap) => mapStoredQuestionFromDoc(docSnap.id, docSnap.data()));
      list.sort((a, b) => a.questionNumber - b.questionNumber);
      return list;
    },

    async listOtherBankHashes(excludeGoogleDocId: string): Promise<ExistingBankHashRow[]> {
      const db = getAdminDb();
      const snap = await db
        .collection('questions')
        .select('normalizedHash', 'originalText', 'sourcePaperId', 'sourcePaperName', 'googleDocId')
        .get();

      const rows: ExistingBankHashRow[] = [];
      for (const docSnap of snap.docs) {
        const d = docSnap.data();
        const docGoogleId = typeof d.googleDocId === 'string' ? d.googleDocId : null;
        if (docGoogleId && docGoogleId === excludeGoogleDocId) continue;

        const hash =
          typeof d.normalizedHash === 'string' && d.normalizedHash.trim()
            ? d.normalizedHash.trim()
            : normalizeQuestionHash(String(d.originalText ?? ''));
        if (!hash) continue;

        rows.push({
          id: docSnap.id,
          normalized_hash: hash,
          source_paper_id: typeof d.sourcePaperId === 'string' ? d.sourcePaperId : '',
          paper_name:
            typeof d.sourcePaperName === 'string' && d.sourcePaperName
              ? d.sourcePaperName
              : 'Question Bank',
          google_doc_id: docGoogleId,
        });
      }
      return rows;
    },

    async commitSyncChanges({ subjectToUpsert, paper, questionsToSave, source, syncLog }): Promise<void> {
      const db = getAdminDb();
      type WriteOp = { ref: FirebaseFirestore.DocumentReference; data: Record<string, unknown> };
      const ops: WriteOp[] = [];

      if (subjectToUpsert) {
        ops.push({
          ref: db.collection('subjects').doc(subjectToUpsert.id),
          data: { ...subjectToUpsert },
        });
      }

      ops.push({
        ref: db.collection('questionBanks').doc(paper.id),
        data: { ...paper },
      });

      for (const q of questionsToSave) {
        ops.push({
          ref: db.collection('questions').doc(q.id),
          data: { ...q },
        });
      }

      ops.push({
        ref: db.collection('googleDocumentSources').doc(source.id),
        data: { ...source },
      });

      ops.push({
        ref: db.collection('googleSyncLogs').doc(syncLog.id),
        data: { ...syncLog },
      });

      for (let i = 0; i < ops.length; i += FIRESTORE_BATCH_LIMIT) {
        const chunk = ops.slice(i, i + FIRESTORE_BATCH_LIMIT);
        const batch = db.batch();
        for (const op of chunk) {
          batch.set(op.ref, op.data);
        }
        await batch.commit();
      }
    },

    async unlinkSource({ sourceId, questionsToDetach }): Promise<void> {
      const db = getAdminDb();
      for (let i = 0; i < questionsToDetach.length; i += FIRESTORE_BATCH_LIMIT) {
        const chunk = questionsToDetach.slice(i, i + FIRESTORE_BATCH_LIMIT);
        const batch = db.batch();
        for (const q of chunk) {
          batch.set(db.collection('questions').doc(q.id), { ...q });
        }
        await batch.commit();
      }
      await db.collection('googleDocumentSources').doc(sourceId).delete();
    },
  };
}

export async function listGoogleDocSourcesService(
  repo: GoogleDocsRepository
): Promise<GoogleDocSource[]> {
  return repo.listSources();
}

export async function listGoogleSyncLogsService(
  repo: GoogleDocsRepository,
  limit = MAX_SYNC_LOGS_LIMIT
): Promise<GoogleSyncLog[]> {
  return repo.listSyncLogs(limit);
}

export async function parsePreviewGoogleDocService(
  input: ParsePreviewInput,
  accessToken: string | null,
  repo: GoogleDocsRepository,
  liveFetcher: (docId: string, token: string) => Promise<LiveGoogleDocFetchResult> = fetchGoogleDocLive
): Promise<
  | { ok: true; data: GoogleDocSyncPreview }
  | { ok: false; statusCode: number; error: string }
> {
  let docId = '';
  let title = '';
  let docUrl = '';
  let modifiedTime: string | null = null;
  let plainText = '';

  if (typeof input.rawText === 'string' && input.rawText.trim()) {
    if (input.rawText.length > MAX_GOOGLE_DOC_TEXT_LENGTH) {
      return {
        ok: false,
        statusCode: 400,
        error: `Document text exceeds maximum supported size (${MAX_GOOGLE_DOC_TEXT_LENGTH.toLocaleString()} characters).`,
      };
    }

    const idCandidate = String(input.googleDocId || input.docUrlOrId || '').trim();
    if (idCandidate) {
      const extracted = extractGoogleDocId(idCandidate);
      if (!extracted.ok) {
        return { ok: false, statusCode: 400, error: extracted.error };
      }
      docId = extracted.docId;
      docUrl = typeof input.url === 'string' && input.url.trim()
        ? input.url.trim()
        : extracted.normalizedUrl;
    } else {
      docId = `gdoc_local_${crypto.randomBytes(8).toString('hex')}`;
      docUrl = typeof input.url === 'string' ? input.url.trim() : '';
    }
    title = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : 'Google Docs Import';
    plainText = input.rawText;
  } else {
    const extracted = extractGoogleDocId(String(input.docUrlOrId ?? ''));
    if (!extracted.ok) {
      return { ok: false, statusCode: 400, error: extracted.error };
    }

    const token = String(accessToken ?? '').trim();
    if (!token) {
      return {
        ok: false,
        statusCode: 401,
        error: 'Google account is not connected. Sign in with Google to fetch this document.',
      };
    }

    try {
      const live = await liveFetcher(extracted.docId, token);
      docId = live.docId;
      title = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : live.title;
      docUrl = live.url;
      modifiedTime = live.modifiedTime;
      plainText = live.plainText;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to fetch the selected Google Doc.';
      const statusCode =
        message.toLowerCase().includes('expired') || message.toLowerCase().includes('revoked')
          ? 401
          : 400;
      return { ok: false, statusCode, error: message };
    }
  }

  if (!plainText.trim()) {
    return {
      ok: false,
      statusCode: 400,
      error: 'The selected Google Doc appears to be empty. Add numbered MCQs and try again.',
    };
  }

  if (plainText.length > MAX_GOOGLE_DOC_TEXT_LENGTH) {
    return {
      ok: false,
      statusCode: 400,
      error: `Google Doc text exceeds maximum supported size (${MAX_GOOGLE_DOC_TEXT_LENGTH.toLocaleString()} characters).`,
    };
  }

  const parsed = parseGoogleDocContent(plainText);

  const [existingSource, existingQuestions, otherBankHashes] = await Promise.all([
    repo.getSourceByGoogleDocId(docId),
    repo.listQuestionsByGoogleDocId(docId),
    repo.listOtherBankHashes(docId),
  ]);

  const existingLinkedRows: ExistingLinkedQuestionRow[] = existingQuestions.map((q) => ({
    id: q.id,
    question_number: q.questionNumber,
    original_text: q.originalText,
    option_a: q.optionA,
    option_b: q.optionB,
    option_c: q.optionC,
    option_d: q.optionD,
    correct_answer: q.correctAnswer,
    explanation: q.explanation,
    normalized_hash: q.normalizedHash,
    google_doc_fingerprint: q.googleDocFingerprint ?? null,
    manually_edited: q.manuallyEdited ? 1 : 0,
  }));

  const diff = computeGoogleDocSyncDiff(parsed.items, existingLinkedRows, otherBankHashes);

  const preview: GoogleDocSyncPreview = {
    googleDocId: docId,
    title,
    url: docUrl,
    modifiedTime,
    contentHash: parsed.contentHash,
    contentChanged: !existingSource || existingSource.lastContentHash !== parsed.contentHash,
    existingSourceId: existingSource ? existingSource.id : null,
    existingPaperId: existingSource?.paperId ?? null,
    existingExamPreset: existingSource?.examPreset || null,
    existingSubjectId: existingSource?.subjectId || null,
    header: parsed.header,
    detectedLanguage: parsed.detectedLanguage,
    items: diff.items,
    removedFromDoc: diff.removedFromDoc,
    counts: diff.counts,
  };

  return { ok: true, data: preview };
}

export async function importSyncGoogleDocService(
  payload: ImportSyncPayload,
  repo: GoogleDocsRepository,
  options?: { nowIso?: string }
): Promise<
  | { ok: true; data: ImportSyncResult }
  | { ok: false; statusCode: number; error: string }
> {
  const rawDocId = String(payload.googleDocId ?? '').trim();
  if (!rawDocId) {
    return { ok: false, statusCode: 400, error: 'googleDocId is required.' };
  }

  // Validate real Google Doc IDs strictly; allow synthetic `gdoc_local_*` IDs only for local/test rawText flow
  const isLocalSynthetic = /^gdoc_local_[a-f0-9]{16}$/.test(rawDocId);
  let googleDocId = rawDocId;
  if (!isLocalSynthetic) {
    const extracted = extractGoogleDocId(rawDocId);
    if (!extracted.ok) {
      return { ok: false, statusCode: 400, error: extracted.error };
    }
    googleDocId = extracted.docId;
  }

  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length > MAX_GOOGLE_DOC_SYNC_ITEMS) {
    return {
      ok: false,
      statusCode: 400,
      error: `A single Google Doc sync supports up to ${MAX_GOOGLE_DOC_SYNC_ITEMS} questions.`,
    };
  }

  const now = options?.nowIso ?? new Date().toISOString();
  const title = String(payload.title ?? '').trim() || 'Google Docs Question Paper';
  const examName = String(payload.examPreset ?? '').trim();
  const paperTitle = String(payload.paperName ?? title).trim() || title;
  const resolvedChapterId = payload.chapterId ? String(payload.chapterId).trim() : null;

  const [allSubjects, existingSource, existingLinkedQuestions] = await Promise.all([
    repo.listSubjects(),
    repo.getSourceByGoogleDocId(googleDocId),
    repo.listQuestionsByGoogleDocId(googleDocId),
  ]);

  // Resolve or create subject cleanly (preserves UPTET presets & custom subjects)
  let subjectToUpsert: Subject | null = null;
  let resolvedSubjectId = String(payload.subjectId ?? '').trim();
  let resolvedSubjectName = 'Unclassified';

  if (resolvedSubjectId) {
    const found = allSubjects.find((s) => s.id === resolvedSubjectId);
    if (found) {
      resolvedSubjectName = found.name;
    } else if (resolvedSubjectId === UNCLASSIFIED_SUBJECT_ID) {
      resolvedSubjectName = 'Unclassified';
      subjectToUpsert = {
        id: UNCLASSIFIED_SUBJECT_ID,
        name: 'Unclassified',
        code: 'UNC',
        description: 'Default fallback subject for questions awaiting classification.',
        createdAt: now,
      };
    } else {
      resolvedSubjectId = '';
    }
  }

  if (!resolvedSubjectId && payload.subjectName?.trim()) {
    const cleanSubName = payload.subjectName.trim();
    const byName = allSubjects.find((s) => s.name.toLowerCase() === cleanSubName.toLowerCase());
    if (byName) {
      resolvedSubjectId = byName.id;
      resolvedSubjectName = byName.name;
    } else {
      resolvedSubjectId = genId('sub');
      resolvedSubjectName = cleanSubName;
      subjectToUpsert = {
        id: resolvedSubjectId,
        name: cleanSubName,
        code: deriveSubjectCode(cleanSubName),
        description: 'Created during Google Docs sync.',
        createdAt: now,
      };
    }
  }

  if (!resolvedSubjectId) {
    resolvedSubjectId = UNCLASSIFIED_SUBJECT_ID;
    const existingUnc = allSubjects.find((s) => s.id === UNCLASSIFIED_SUBJECT_ID);
    resolvedSubjectName = existingUnc?.name ?? 'Unclassified';
    if (!existingUnc) {
      subjectToUpsert = {
        id: UNCLASSIFIED_SUBJECT_ID,
        name: 'Unclassified',
        code: 'UNC',
        description: 'Default fallback subject for questions awaiting classification.',
        createdAt: now,
      };
    }
  }

  const isInitialImport = !existingSource;
  const sourceId = existingSource ? existingSource.id : genId('gsrc');

  let existingPaper: QuestionBank | null = null;
  if (existingSource?.paperId) {
    existingPaper = await repo.getPaper(existingSource.paperId);
  }
  const paperId = existingPaper ? existingPaper.id : genId('paper');

  const existingLinkedById = new Map<string, StoredQuestion>(
    existingLinkedQuestions.map((q) => [q.id, q])
  );
  const modifiedQuestionsMap = new Map<string, StoredQuestion>();

  let insertedCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;
  let skippedDuplicateCount = 0;
  let preservedConflictCount = 0;

  for (let idx = 0; idx < items.length; idx++) {
    const it = items[idx];
    const include = it.include !== false;
    const existingMatch =
      it.existingQuestionId && existingLinkedById.has(it.existingQuestionId)
        ? existingLinkedById.get(it.existingQuestionId)!
        : null;

    if (it.diffStatus === 'unchanged') {
      unchangedCount++;
      if (existingMatch) {
        const updated: StoredQuestion = {
          ...existingMatch,
          syncStatus: 'synced',
          lastSyncedAt: now,
        };
        modifiedQuestionsMap.set(updated.id, updated);
        existingLinkedById.set(updated.id, updated);
      }
      continue;
    }

    if (it.diffStatus === 'duplicate' && !include) {
      skippedDuplicateCount++;
      continue;
    }

    // Server-side defense-in-depth: ANY existing linked question with `manuallyEdited === true`
    // MUST be treated as a conflict and preserved unless the user explicitly chose `use_doc` + `include`.
    const isServerConflict =
      it.diffStatus === 'conflict' ||
      Boolean(existingMatch && existingMatch.manuallyEdited && it.diffStatus === 'modified');

    if (isServerConflict) {
      if (it.conflictAction !== 'use_doc' || !include) {
        preservedConflictCount++;
        if (existingMatch) {
          const flagged: StoredQuestion = {
            ...existingMatch,
            syncStatus: 'conflict',
            lastSyncedAt: now,
          };
          modifiedQuestionsMap.set(flagged.id, flagged);
          existingLinkedById.set(flagged.id, flagged);
        }
        continue;
      }
    }

    if (!include) continue;

    const origText = String(it.originalText ?? '').trim();
    const optA = String(it.optionA ?? '').trim();
    const optB = String(it.optionB ?? '').trim();
    const optC = String(it.optionC ?? '').trim();
    const optD = String(it.optionD ?? '').trim();
    if (!origText) continue;

    const ans: OptionKey | null =
      it.correctAnswer === 'A' ||
      it.correctAnswer === 'B' ||
      it.correctAnswer === 'C' ||
      it.correctAnswer === 'D'
        ? it.correctAnswer
        : null;
    const explanation = it.explanation ? String(it.explanation).trim() : null;
    const qIssues: string[] = [];
    if (!optA) qIssues.push('Missing Option A');
    if (!optB) qIssues.push('Missing Option B');
    if (!optC) qIssues.push('Missing Option C');
    if (!optD) qIssues.push('Missing Option D');

    const complete = Boolean(origText && optA && optB && optC && optD);
    const extractionStatus: StoredQuestion['extractionStatus'] = complete ? 'extracted' : 'incomplete';
    const verificationStatus: StoredQuestion['verificationStatus'] = complete ? 'verified' : 'needs_review';
    const answerStatus: StoredQuestion['answerStatus'] = ans ? 'verified' : 'unmatched';
    const qLang = it.language?.trim() || detectTextLanguage(`${origText} ${optA} ${optB}`);
    const qNum =
      typeof it.questionNumber === 'number' && Number.isFinite(it.questionNumber) && it.questionNumber > 0
        ? Math.round(it.questionNumber)
        : idx + 1;

    const { contentFingerprint, normalizedHash } = computeQuestionFingerprints({
      originalText: origText,
      optionA: optA,
      optionB: optB,
      optionC: optC,
      optionD: optD,
      correctAnswer: ans,
      explanation,
    });

    if ((it.diffStatus === 'modified' || isServerConflict) && existingMatch) {
      const updatedQuestion: StoredQuestion = {
        ...existingMatch,
        questionNumber: qNum,
        originalText: origText,
        optionA: optA,
        optionB: optB,
        optionC: optC,
        optionD: optD,
        correctAnswer: ans,
        explanation,
        subjectId: resolvedSubjectId,
        subjectName: resolvedSubjectName,
        chapterId: resolvedChapterId,
        sourcePaperId: existingMatch.sourcePaperId || paperId,
        sourcePaperName: paperTitle,
        sectionLabel: it.sectionLabel ? String(it.sectionLabel).trim() : null,
        language: qLang,
        verificationStatus,
        answerStatus,
        flaggedIssues: qIssues,
        rawSourceText: String(it.rawSourceText ?? existingMatch.rawSourceText ?? ''),
        extractionProvider: 'google_docs',
        extractionStatus,
        normalizedHash,
        sourceType: 'google_docs',
        googleDocId,
        googleDocFingerprint: contentFingerprint,
        googleSourceId: sourceId,
        manuallyEdited: false,
        syncStatus: 'synced',
        lastSyncedAt: now,
        updatedAt: now,
      };
      modifiedQuestionsMap.set(updatedQuestion.id, updatedQuestion);
      existingLinkedById.set(updatedQuestion.id, updatedQuestion);
      updatedCount++;
    } else {
      const qId = genId('q');
      const newQuestion: StoredQuestion = {
        id: qId,
        questionNumber: qNum,
        originalText: origText,
        englishTranslation: null,
        optionA: optA,
        optionB: optB,
        optionC: optC,
        optionD: optD,
        optionAEn: null,
        optionBEn: null,
        optionCEn: null,
        optionDEn: null,
        correctAnswer: ans,
        explanation,
        subjectId: resolvedSubjectId,
        subjectName: resolvedSubjectName,
        chapterId: resolvedChapterId,
        chapterName: null,
        sourcePaperId: paperId,
        sourcePaperName: paperTitle,
        sectionLabel: it.sectionLabel ? String(it.sectionLabel).trim() : null,
        language: qLang,
        classificationConfidence: null,
        classificationStatus: resolvedSubjectId === UNCLASSIFIED_SUBJECT_ID ? 'unclassified' : 'manual',
        difficulty: null,
        verificationStatus,
        answerStatus,
        flaggedIssues: qIssues,
        rawSourceText: String(it.rawSourceText ?? ''),
        pageNumber: null,
        extractionProvider: 'google_docs',
        extractionStatus,
        normalizedHash,
        sourceType: 'google_docs',
        googleDocId,
        googleDocFingerprint: contentFingerprint,
        googleSourceId: sourceId,
        manuallyEdited: false,
        syncStatus: 'synced',
        lastSyncedAt: now,
        createdAt: now,
        updatedAt: now,
      };
      modifiedQuestionsMap.set(newQuestion.id, newQuestion);
      existingLinkedById.set(newQuestion.id, newQuestion);
      insertedCount++;
    }
  }

  // Never auto-delete questions removed from the Google Doc; flag their syncStatus safely.
  const removedIds = Array.isArray(payload.removedQuestionIds)
    ? Array.from(new Set(payload.removedQuestionIds.map(String).filter(Boolean)))
    : [];
  let removedKeptLocallyCount = 0;

  for (const rId of removedIds) {
    const existingRemoved = existingLinkedById.get(rId);
    if (!existingRemoved) continue;
    removedKeptLocallyCount++;
    if (payload.markRemovedFromDoc !== false) {
      const flaggedRemoved: StoredQuestion = {
        ...existingRemoved,
        syncStatus: 'removed_from_doc',
        lastSyncedAt: now,
      };
      modifiedQuestionsMap.set(flaggedRemoved.id, flaggedRemoved);
      existingLinkedById.set(flaggedRemoved.id, flaggedRemoved);
    }
  }

  // Recompute parent paper summary cleanly including all existing + new questions in this paper
  const existingPaperQuestions = existingPaper ? await repo.listQuestionsByPaper(paperId) : [];
  const mergedPaperQuestions = new Map<string, StoredQuestion>(
    existingPaperQuestions.map((q) => [q.id, q])
  );
  for (const q of existingLinkedById.values()) {
    if (q.sourcePaperId === paperId) {
      mergedPaperQuestions.set(q.id, q);
    }
  }
  const allPaperQuestions = Array.from(mergedPaperQuestions.values());

  const detectedLang = detectTextLanguage(
    items.map((it) => `${it.originalText} ${it.optionA} ${it.optionB}`).join('\n')
  );

  const basePaper: QuestionBank = {
    id: paperId,
    name: paperTitle,
    examName,
    subjectId: resolvedSubjectId,
    subjectName: resolvedSubjectName,
    chapterId: resolvedChapterId,
    chapterName: existingPaper?.chapterName ?? null,
    year: existingPaper?.year ?? null,
    language: detectedLang,
    totalQuestionsExpected: Math.max(existingPaper?.totalQuestionsExpected ?? 0, allPaperQuestions.length),
    answerMatchSummary: existingPaper?.answerMatchSummary ?? null,
    sourceDocumentId: existingPaper?.sourceDocumentId ?? null,
    sourceFileName: existingPaper?.sourceFileName ?? null,
    answerKeyDocumentId: existingPaper?.answerKeyDocumentId ?? null,
    answerKeyFileName: existingPaper?.answerKeyFileName ?? null,
    publishedQuizId: existingPaper?.publishedQuizId ?? null,
    importMethod: 'google_docs',
    status: existingPaper?.status ?? 'draft',
    createdAt: existingPaper?.createdAt ?? now,
    updatedAt: now,
  };

  const summarizedPaper = computePaperSummary(basePaper, allPaperQuestions, now);
  const totalLinkedCount = existingLinkedById.size;
  const sourceStatus: GoogleDocSource['status'] =
    preservedConflictCount > 0 ? 'needs_review' : 'synced';
  const docUrl =
    String(payload.url ?? '').trim() ||
    existingSource?.url ||
    (isLocalSynthetic ? '' : `https://docs.google.com/document/d/${googleDocId}/edit`);

  const sourceRecord: GoogleDocSource = {
    id: sourceId,
    googleDocId,
    title,
    url: docUrl,
    examPreset: examName,
    subjectId: resolvedSubjectId,
    subjectName: resolvedSubjectName,
    chapterId: resolvedChapterId,
    paperId,
    paperName: paperTitle,
    lastModifiedTime: payload.modifiedTime ? String(payload.modifiedTime) : null,
    lastContentHash: String(payload.contentHash ?? ''),
    lastSyncedAt: now,
    questionCount: totalLinkedCount,
    status: sourceStatus,
    lastError: null,
    createdAt: existingSource?.createdAt ?? now,
    updatedAt: now,
  };

  const summaryParts = [
    `${insertedCount} new`,
    `${updatedCount} updated`,
    `${unchangedCount} unchanged`,
  ];
  if (skippedDuplicateCount > 0) summaryParts.push(`${skippedDuplicateCount} duplicate(s) skipped`);
  if (preservedConflictCount > 0) summaryParts.push(`${preservedConflictCount} manual edit(s) preserved`);
  if (removedKeptLocallyCount > 0) {
    summaryParts.push(`${removedKeptLocallyCount} kept locally after removal from doc`);
  }
  const summary = summaryParts.join(' · ');

  const syncLog: GoogleSyncLog = {
    id: genId('glog'),
    sourceId,
    googleDocId,
    docTitle: title,
    action: isInitialImport ? 'import' : 'sync',
    newCount: insertedCount,
    updatedCount,
    unchangedCount,
    duplicateCount: skippedDuplicateCount,
    conflictCount: preservedConflictCount,
    removedCount: removedKeptLocallyCount,
    status: 'completed',
    summary,
    createdAt: now,
  };

  await repo.commitSyncChanges({
    subjectToUpsert,
    paper: summarizedPaper,
    questionsToSave: Array.from(modifiedQuestionsMap.values()),
    source: sourceRecord,
    syncLog,
  });

  return {
    ok: true,
    data: {
      ok: true,
      sourceId,
      paperId,
      insertedCount,
      updatedCount,
      unchangedCount,
      skippedDuplicateCount,
      preservedConflictCount,
      removedKeptLocallyCount,
      totalLinkedQuestions: totalLinkedCount,
      summary,
    },
  };
}

export async function unlinkGoogleDocSourceService(
  sourceId: string,
  repo: GoogleDocsRepository,
  options?: { nowIso?: string }
): Promise<{ ok: true } | { ok: false; statusCode: number; error: string }> {
  if (!isValidFirestoreDocId(sourceId)) {
    return { ok: false, statusCode: 400, error: 'Invalid Google Doc source ID.' };
  }

  const existing = await repo.getSourceById(sourceId);
  if (!existing) {
    return { ok: false, statusCode: 404, error: 'Linked Google Doc source not found.' };
  }

  const now = options?.nowIso ?? new Date().toISOString();
  const linkedQuestions = await repo.listQuestionsByGoogleDocId(existing.googleDocId);
  const questionsToDetach: StoredQuestion[] = linkedQuestions
    .filter((q) => q.googleSourceId === sourceId || q.googleDocId === existing.googleDocId)
    .map((q) => ({
      ...q,
      syncStatus: 'local',
      googleSourceId: null,
      updatedAt: now,
    }));

  // Cleanly detach source tracking without deleting a single imported question
  await repo.unlinkSource({
    sourceId,
    questionsToDetach,
  });

  return { ok: true };
}
