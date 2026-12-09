import { collection, onSnapshot, type Firestore, type FirestoreError } from 'firebase/firestore';
import type {
  AnswerStatus,
  ClassificationStatus,
  ExtractionStatus,
  OptionKey,
  Question,
  QuestionBank,
  Subject,
  VerificationStatus,
} from '../types.ts';

export interface RealtimeQuestionBankCallbacks {
  onSubjects: (subjects: Subject[]) => void;
  onPapers: (papers: QuestionBank[]) => void;
  onQuestions: (questions: Question[]) => void;
  onPermissionDenied?: () => void;
  onError?: (err: FirestoreError) => void;
}

function asOptionKey(v: unknown): OptionKey | null {
  return v === 'A' || v === 'B' || v === 'C' || v === 'D' ? v : null;
}

function asVerificationStatus(v: unknown): VerificationStatus {
  return v === 'verified' || v === 'needs_review' || v === 'pending' ? v : 'pending';
}

function asAnswerStatus(v: unknown): AnswerStatus {
  return v === 'verified' || v === 'pending_review' || v === 'unmatched' ? v : 'unmatched';
}

function asClassificationStatus(v: unknown): ClassificationStatus {
  return v === 'auto' || v === 'manual' || v === 'unclassified' ? v : 'manual';
}

function asExtractionStatus(v: unknown): ExtractionStatus {
  return v === 'extracted' || v === 'needs_review' || v === 'incomplete' || v === 'duplicate'
    ? v
    : 'extracted';
}

export function mapFirestoreSubjectDoc(id: string, data: Record<string, unknown>): Subject {
  return {
    id,
    name: String(data.name ?? 'Unclassified'),
    code: String(data.code ?? ''),
    description: String(data.description ?? ''),
    questionCount: typeof data.questionCount === 'number' ? data.questionCount : 0,
    chapterCount: typeof data.chapterCount === 'number' ? data.chapterCount : 0,
    createdAt: String(data.createdAt ?? ''),
  };
}

export function mapFirestorePaperDoc(id: string, data: Record<string, unknown>): QuestionBank {
  return {
    id,
    name: String(data.name ?? 'Untitled Paper'),
    examName: String(data.examName ?? ''),
    subjectId: String(data.subjectId ?? 'sub_unclassified'),
    subjectName: typeof data.subjectName === 'string' ? data.subjectName : undefined,
    chapterId: typeof data.chapterId === 'string' ? data.chapterId : null,
    chapterName: typeof data.chapterName === 'string' ? data.chapterName : null,
    year: typeof data.year === 'string' ? data.year : null,
    language: String(data.language ?? 'English'),
    totalQuestionsExpected: typeof data.totalQuestionsExpected === 'number' ? data.totalQuestionsExpected : 0,
    extractedCount: typeof data.extractedCount === 'number' ? data.extractedCount : undefined,
    verifiedCount: typeof data.verifiedCount === 'number' ? data.verifiedCount : undefined,
    matchedAnswerCount: typeof data.matchedAnswerCount === 'number' ? data.matchedAnswerCount : undefined,
    verifiedAnswerCount: typeof data.verifiedAnswerCount === 'number' ? data.verifiedAnswerCount : undefined,
    unclassifiedCount: typeof data.unclassifiedCount === 'number' ? data.unclassifiedCount : undefined,
    detectedSubjects: Array.isArray(data.detectedSubjects) ? (data.detectedSubjects as QuestionBank['detectedSubjects']) : undefined,
    answerMatchStatus: data.answerMatchStatus as QuestionBank['answerMatchStatus'],
    answerMatchSummary:
      data.answerMatchSummary && typeof data.answerMatchSummary === 'object'
        ? (data.answerMatchSummary as QuestionBank['answerMatchSummary'])
        : null,
    sourceDocumentId: typeof data.sourceDocumentId === 'string' ? data.sourceDocumentId : null,
    sourceFileName: typeof data.sourceFileName === 'string' ? data.sourceFileName : null,
    answerKeyDocumentId: typeof data.answerKeyDocumentId === 'string' ? data.answerKeyDocumentId : null,
    answerKeyFileName: typeof data.answerKeyFileName === 'string' ? data.answerKeyFileName : null,
    publishedQuizId: typeof data.publishedQuizId === 'string' ? data.publishedQuizId : null,
    importMethod: (data.importMethod as QuestionBank['importMethod']) ?? 'manual',
    status: (data.status as QuestionBank['status']) ?? 'draft',
    createdAt: String(data.createdAt ?? ''),
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : undefined,
  };
}

export function mapFirestoreQuestionDoc(id: string, data: Record<string, unknown>): Question {
  return {
    id,
    questionNumber: typeof data.questionNumber === 'number' ? data.questionNumber : 1,
    originalText: String(data.originalText ?? ''),
    englishTranslation: typeof data.englishTranslation === 'string' ? data.englishTranslation : null,
    optionA: String(data.optionA ?? ''),
    optionB: String(data.optionB ?? ''),
    optionC: String(data.optionC ?? ''),
    optionD: String(data.optionD ?? ''),
    optionAEn: typeof data.optionAEn === 'string' ? data.optionAEn : null,
    optionBEn: typeof data.optionBEn === 'string' ? data.optionBEn : null,
    optionCEn: typeof data.optionCEn === 'string' ? data.optionCEn : null,
    optionDEn: typeof data.optionDEn === 'string' ? data.optionDEn : null,
    correctAnswer: asOptionKey(data.correctAnswer),
    explanation: typeof data.explanation === 'string' ? data.explanation : null,
    subjectId: String(data.subjectId ?? 'sub_unclassified'),
    subjectName: typeof data.subjectName === 'string' ? data.subjectName : undefined,
    chapterId: typeof data.chapterId === 'string' ? data.chapterId : null,
    chapterName: typeof data.chapterName === 'string' ? data.chapterName : null,
    sourcePaperId: String(data.sourcePaperId ?? ''),
    sourcePaperName: typeof data.sourcePaperName === 'string' ? data.sourcePaperName : undefined,
    examName: typeof data.examName === 'string' ? data.examName : undefined,
    sectionLabel: typeof data.sectionLabel === 'string' ? data.sectionLabel : null,
    language: typeof data.language === 'string' ? data.language : 'English',
    classificationConfidence:
      typeof data.classificationConfidence === 'number' ? data.classificationConfidence : null,
    classificationStatus: asClassificationStatus(data.classificationStatus),
    difficulty: typeof data.difficulty === 'string' ? data.difficulty : null,
    verificationStatus: asVerificationStatus(data.verificationStatus),
    answerStatus: asAnswerStatus(data.answerStatus),
    flaggedIssues: Array.isArray(data.flaggedIssues)
      ? data.flaggedIssues.map((x) => String(x)).filter(Boolean)
      : [],
    rawSourceText: typeof data.rawSourceText === 'string' ? data.rawSourceText : '',
    pageNumber: typeof data.pageNumber === 'number' ? data.pageNumber : null,
    extractionProvider: typeof data.extractionProvider === 'string' ? data.extractionProvider : 'paste',
    extractionStatus: asExtractionStatus(data.extractionStatus),
    sourceType: typeof data.sourceType === 'string' ? data.sourceType : 'manual',
    googleDocId: typeof data.googleDocId === 'string' ? data.googleDocId : null,
    googleDocFingerprint: typeof data.googleDocFingerprint === 'string' ? data.googleDocFingerprint : null,
    googleSourceId: typeof data.googleSourceId === 'string' ? data.googleSourceId : null,
    manuallyEdited: Boolean(data.manuallyEdited),
    syncStatus: typeof data.syncStatus === 'string' ? data.syncStatus : 'local',
    lastSyncedAt: typeof data.lastSyncedAt === 'string' ? data.lastSyncedAt : null,
    createdAt: String(data.createdAt ?? ''),
    updatedAt: String(data.updatedAt ?? data.createdAt ?? ''),
  };
}

function isPermissionDeniedError(err: FirestoreError): boolean {
  return (
    err.code === 'permission-denied' ||
    String(err.message || '')
      .toLowerCase()
      .includes('missing or insufficient permissions')
  );
}

/**
 * Subscribes to read-only Firestore real-time listeners (`subjects`, `questionBanks`, `questions`)
 * for the active `myquiz_owner` custom-token session.
 * Returns a single idempotent unsubscribe function that cleanly tears down all listeners.
 */
export function subscribeToQuestionBankRealtime(
  db: Firestore,
  callbacks: RealtimeQuestionBankCallbacks
): () => void {
  let latestSubjects: Subject[] = [];
  let latestPapers: QuestionBank[] = [];
  let latestQuestions: Question[] = [];
  let permissionDeniedNotified = false;
  let closed = false;

  const emitAll = () => {
    if (closed) return;

    const subjectNameMap = new Map<string, string>(latestSubjects.map((s) => [s.id, s.name]));
    const paperMap = new Map<string, QuestionBank>(latestPapers.map((p) => [p.id, p]));
    const questionCountBySubject = new Map<string, number>();

    const enrichedQuestions = latestQuestions
      .map((q) => {
        questionCountBySubject.set(q.subjectId, (questionCountBySubject.get(q.subjectId) ?? 0) + 1);
        const parentPaper = paperMap.get(q.sourcePaperId);
        return {
          ...q,
          subjectName: q.subjectName || subjectNameMap.get(q.subjectId) || 'Unclassified',
          sourcePaperName: q.sourcePaperName || parentPaper?.name || 'Question Bank',
          examName: q.examName || parentPaper?.examName || '',
        };
      })
      .sort((a, b) => {
        if (a.sourcePaperId === b.sourcePaperId) {
          return a.questionNumber - b.questionNumber;
        }
        const aPaperCreated = paperMap.get(a.sourcePaperId)?.createdAt || a.createdAt;
        const bPaperCreated = paperMap.get(b.sourcePaperId)?.createdAt || b.createdAt;
        return bPaperCreated.localeCompare(aPaperCreated);
      });

    const enrichedSubjects = latestSubjects
      .map((s) => ({
        ...s,
        questionCount: questionCountBySubject.get(s.id) ?? s.questionCount ?? 0,
      }))
      .sort((a, b) => {
        if (a.id === 'sub_unclassified') return 1;
        if (b.id === 'sub_unclassified') return -1;
        return a.name.localeCompare(b.name);
      });

    const sortedPapers = [...latestPapers].sort((a, b) =>
      (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt)
    );

    callbacks.onSubjects(enrichedSubjects);
    callbacks.onPapers(sortedPapers);
    callbacks.onQuestions(enrichedQuestions);
  };

  const handleListenerError = (err: FirestoreError) => {
    if (closed) return;
    if (isPermissionDeniedError(err)) {
      if (!permissionDeniedNotified) {
        permissionDeniedNotified = true;
        callbacks.onPermissionDenied?.();
      }
      return;
    }
    callbacks.onError?.(err);
  };

  const unsubSubjects = onSnapshot(
    collection(db, 'subjects'),
    (snap) => {
      latestSubjects = snap.docs.map((d) => mapFirestoreSubjectDoc(d.id, d.data() as Record<string, unknown>));
      emitAll();
    },
    handleListenerError
  );

  const unsubPapers = onSnapshot(
    collection(db, 'questionBanks'),
    (snap) => {
      latestPapers = snap.docs.map((d) => mapFirestorePaperDoc(d.id, d.data() as Record<string, unknown>));
      emitAll();
    },
    handleListenerError
  );

  const unsubQuestions = onSnapshot(
    collection(db, 'questions'),
    (snap) => {
      latestQuestions = snap.docs.map((d) => mapFirestoreQuestionDoc(d.id, d.data() as Record<string, unknown>));
      emitAll();
    },
    handleListenerError
  );

  return () => {
    if (closed) return;
    closed = true;
    try {
      unsubSubjects();
    } catch {
      // ignore
    }
    try {
      unsubPapers();
    } catch {
      // ignore
    }
    try {
      unsubQuestions();
    } catch {
      // ignore
    }
  };
}
