import type {
  AnswerKeyMapping,
  AnswerKeyRecord,
  AnswerMatchSummary,
  AppSettings,
  AttemptDetail,
  Chapter,
  DocumentRecord,
  ExtractedQuestionDraft,
  GoogleDocSource,
  GoogleDocSyncPreview,
  GoogleSyncLog,
  OcrLanguageOption,
  OcrPageReport,
  OcrProviderSetting,
  OcrSystemHealth,
  OcrTestResult,
  OptionKey,
  PaperAnalysisResult,
  PaperSubjectSummary,
  PaperWorkflowDetail,
  Question,
  QuestionBank,
  Quiz,
  QuizAttempt,
  ResolvedOcrProvider,
  Subject,
} from '../types.ts';

let memoryToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;
let firebaseTokenHandler: ((customToken: string) => void | Promise<void>) | null = null;

export function setAuthToken(token: string | null) {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export function registerUnauthorizedHandler(cb: (() => void) | null) {
  unauthorizedHandler = cb;
}

export function registerFirebaseTokenHandler(cb: ((customToken: string) => void | Promise<void>) | null) {
  firebaseTokenHandler = cb;
}

export interface BackupValidationReport {
  valid: boolean;
  errors: string[];
  warnings: string[];
  summary: {
    version: number;
    exportedAt: string | null;
    counts: Record<string, number>;
  } | null;
}

export interface UnifiedPaperSavePayload {
  name: string;
  examName?: string;
  subjectId?: string | null;
  chapterId?: string | null;
  year?: string | null;
  language?: string;
  totalQuestionsExpected?: number;
  sourceDocumentId?: string | null;
  answerKeyDocumentId?: string | null;
  answerKeyRawInput?: string;
  answerKeyMappings?: Array<{
    questionNumber: number;
    answer: OptionKey | null;
    rawAnswer?: string;
    status?: 'unmatched' | 'pending_review' | 'verified';
    conflictNote?: string | null;
  }>;
  answerMatchSummary?: Partial<AnswerMatchSummary> | null;
  importMethod?: string;
  questions: ExtractedQuestionDraft[];
  publishQuiz?: boolean;
  quizConfig?: {
    title?: string;
    description?: string;
    durationMinutes?: number;
    positiveMarks?: number;
    negativeMarks?: number;
    orderMode?: 'sequential' | 'random';
    mode?: 'exam' | 'practice';
  };
}

export interface UnifiedPaperSaveResponse {
  paperId: string;
  importedCount: number;
  detectedSubjects: PaperSubjectSummary[];
  status: 'draft' | 'needs_review' | 'verified';
  publishedQuizId: string | null;
}

const API_BASE_URL = String(
  typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env.VITE_API_BASE_URL ?? '' : ''
)
  .trim()
  .replace(/\/+$/, '');

function resolveApiUrl(path: string): string {
  if (!API_BASE_URL) return path;
  return `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;
}

function getFetchCredentials(): RequestCredentials {
  return API_BASE_URL ? 'include' : 'same-origin';
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-Requested-With', 'MyQuizAI');
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  if (!(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(resolveApiUrl(path), { ...init, credentials: getFetchCredentials(), headers });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (
    res.status === 401 &&
    !path.startsWith('/api/auth/login') &&
    !path.startsWith('/api/auth/setup') &&
    !path.startsWith('/api/auth/status') &&
    !path.startsWith('/api/auth/logout')
  ) {
    unauthorizedHandler?.();
  }

  if (!res.ok) {
    const errMsg =
      typeof data === 'object' && data !== null && 'error' in data
        ? String((data as { error: unknown }).error)
        : res.status === 404 && path.startsWith('/api/')
          ? `Backend API endpoint ${path} returned 404. Ensure the Vercel API functions or local backend server are running.`
          : `Request failed with status ${res.status}`;
    throw new Error(errMsg);
  }
  return data as T;
}

async function notifyFirebaseCustomToken<T extends { firebaseCustomToken?: string | null }>(res: T): Promise<T> {
  if (res?.firebaseCustomToken && firebaseTokenHandler) {
    try {
      await firebaseTokenHandler(res.firebaseCustomToken);
    } catch {
      // Non-fatal: cookie-authenticated API calls continue even if client Firebase SDK is unavailable
    }
  }
  return res;
}

export const api = {
  // Auth
  authStatus: async () => {
    const res = await request<{
      configured: boolean;
      authSource: 'env' | 'claimed' | 'unconfigured';
      authenticated: boolean;
      sessionSecretConfigured?: boolean;
      firebaseCustomToken?: string | null;
      sessionEpoch?: number;
    }>('/api/auth/status');
    return notifyFirebaseCustomToken(res);
  },
  setupPasscode: async (passcode: string) => {
    const res = await request<{
      token: string;
      configured: boolean;
      firebaseCustomToken?: string | null;
      sessionEpoch?: number;
    }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ passcode }),
    });
    return notifyFirebaseCustomToken(res);
  },
  login: async (passcode: string) => {
    const res = await request<{
      token: string;
      firebaseCustomToken?: string | null;
      sessionEpoch?: number;
    }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ passcode }),
    });
    return notifyFirebaseCustomToken(res);
  },
  logout: () =>
    request<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
    }),
  changePasscode: async (currentPasscode: string, nextPasscode: string) => {
    const res = await request<{
      ok: boolean;
      token?: string;
      firebaseCustomToken?: string | null;
      sessionEpoch?: number;
    }>('/api/auth/change-passcode', {
      method: 'POST',
      body: JSON.stringify({ currentPasscode, nextPasscode }),
    });
    return notifyFirebaseCustomToken(res);
  },

  // Subjects & Chapters
  getSubjects: () => request<Subject[]>('/api/subjects'),
  createSubject: (body: { name: string; code?: string; description?: string }) =>
    request<Subject>('/api/subjects', { method: 'POST', body: JSON.stringify(body) }),
  updateSubject: (id: string, body: { name?: string; code?: string; description?: string }) =>
    request<{ ok: boolean }>(`/api/subjects/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteSubject: (id: string) => request<{ ok: boolean }>(`/api/subjects/${id}`, { method: 'DELETE' }),

  getChapters: (subjectId?: string) =>
    request<Chapter[]>(subjectId ? `/api/chapters?subjectId=${encodeURIComponent(subjectId)}` : '/api/chapters'),
  createChapter: (body: { subjectId: string; name: string; orderIndex?: number }) =>
    request<Chapter>('/api/chapters', { method: 'POST', body: JSON.stringify(body) }),
  deleteChapter: (id: string) => request<{ ok: boolean }>(`/api/chapters/${id}`, { method: 'DELETE' }),

  // Documents & Extraction
  uploadDocuments: (files: File[], docType: 'question_paper' | 'answer_key', extractedText = '', pageCount = 1) => {
    const fd = new FormData();
    for (const f of files) fd.append('files', f);
    fd.append('docType', docType);
    fd.append('extractedText', extractedText);
    fd.append('pageCount', String(pageCount));
    return request<{ documents: DocumentRecord[] }>('/api/documents/upload', { method: 'POST', body: fd });
  },
  getDocuments: () => request<DocumentRecord[]>('/api/documents'),
  fetchDocumentBlob: async (docId: string): Promise<{ blob: Blob; mimeType: string }> => {
    const headers = new Headers({ 'X-Requested-With': 'MyQuizAI' });
    if (memoryToken) headers.set('Authorization', `Bearer ${memoryToken}`);
    const res = await fetch(resolveApiUrl(`/api/documents/${encodeURIComponent(docId)}/file`), {
      credentials: getFetchCredentials(),
      headers,
    });
    if (res.status === 401) unauthorizedHandler?.();
    if (!res.ok) throw new Error('Unable to load source document.');
    const blob = await res.blob();
    return { blob, mimeType: res.headers.get('Content-Type') || blob.type };
  },

  extractQuestions: (body: {
    mode: 'text' | 'images';
    text?: string;
    images?: Array<{ mimeType: string; base64Data: string; pageNumber?: number }>;
    useAiStructuring?: boolean;
    provider?: OcrProviderSetting;
    language?: OcrLanguageOption;
    preprocess?: boolean;
    skipAiFallback?: boolean;
    sequentialRenumber?: boolean;
  }) =>
    request<{
      items: ExtractedQuestionDraft[];
      duplicateCount: number;
      provider?: ResolvedOcrProvider;
      pageReports?: OcrPageReport[];
      rawText?: string;
    }>('/api/extract/questions', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  checkDuplicates: (items: ExtractedQuestionDraft[]) =>
    request<{ items: ExtractedQuestionDraft[]; duplicateCount: number }>('/api/extract/questions/check-duplicates', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),

  extractAnswerKey: (body: {
    mode: 'text' | 'images';
    text?: string;
    images?: Array<{ mimeType: string; base64Data: string; pageNumber?: number }>;
    provider?: OcrProviderSetting;
    language?: OcrLanguageOption;
    preprocess?: boolean;
  }) =>
    request<{
      items: Array<{
        questionNumber: number;
        answer: OptionKey | null;
        rawAnswer: string;
        conflictNote: string | null;
        sectionLabel?: string | null;
        isDuplicate?: boolean;
        isConflicting?: boolean;
        isUnrecognized?: boolean;
      }>;
      provider?: ResolvedOcrProvider;
      pageReports?: OcrPageReport[];
      rawText?: string;
    }>('/api/extract/answer-key', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getOcrHealth: () => request<OcrSystemHealth>('/api/ocr/health'),

  testOcrImage: (
    file: File,
    opts?: {
      provider?: OcrProviderSetting;
      language?: OcrLanguageOption;
      preprocess?: boolean;
    }
  ) => {
    const fd = new FormData();
    fd.append('file', file);
    if (opts?.provider) fd.append('provider', opts.provider);
    if (opts?.language) fd.append('language', opts.language);
    if (opts?.preprocess !== undefined) fd.append('preprocess', String(opts.preprocess));
    return request<OcrTestResult>('/api/ocr/test', { method: 'POST', body: fd });
  },

  reprocessQuestion: (body: {
    rawSourceText: string;
    questionNumber?: number;
    pageNumber?: number | null;
    sectionLabel?: string | null;
    pageImage?: { mimeType: string; base64Data: string; pageNumber?: number } | null;
    useGemini?: boolean;
    language?: OcrLanguageOption;
    preprocess?: boolean;
  }) =>
    request<{ item: ExtractedQuestionDraft; provider: ResolvedOcrProvider }>('/api/extract/reprocess-question', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  analyzePaper: (body: {
    rawText?: string;
    fileName?: string;
    extractedQuestions?: ExtractedQuestionDraft[];
    extractionProvider?: 'pdfjs' | 'tesseract' | 'gemini' | 'paste';
    allowAiAssist?: boolean;
    answerKeyText?: string;
    parsedAnswerItems?: Array<{
      questionNumber: number;
      answer: OptionKey | null;
      rawAnswer: string;
      conflictNote: string | null;
      sectionLabel?: string | null;
      isDuplicate?: boolean;
      isConflicting?: boolean;
      isUnrecognized?: boolean;
    }>;
  }) =>
    request<PaperAnalysisResult>('/api/papers/analyze', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Papers & Questions
  getPapers: () => request<QuestionBank[]>('/api/papers'),
  getPaperDetail: (id: string) => request<PaperWorkflowDetail>(`/api/papers/${encodeURIComponent(id)}/detail`),
  importPaper: (body: UnifiedPaperSavePayload) =>
    request<UnifiedPaperSaveResponse>('/api/papers/import', { method: 'POST', body: JSON.stringify(body) }),
  updatePaperWorkflow: (id: string, body: UnifiedPaperSavePayload) =>
    request<UnifiedPaperSaveResponse>(`/api/papers/${encodeURIComponent(id)}/workflow`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deletePaper: (id: string) => request<{ ok: boolean }>(`/api/papers/${id}`, { method: 'DELETE' }),

  getQuestions: (filters?: {
    subjectId?: string;
    chapterId?: string;
    paperId?: string;
    verificationStatus?: string;
    answerStatus?: string;
    language?: string;
    search?: string;
  }) => {
    const params = new URLSearchParams();
    if (filters?.subjectId) params.set('subjectId', filters.subjectId);
    if (filters?.chapterId) params.set('chapterId', filters.chapterId);
    if (filters?.paperId) params.set('paperId', filters.paperId);
    if (filters?.verificationStatus) params.set('verificationStatus', filters.verificationStatus);
    if (filters?.answerStatus) params.set('answerStatus', filters.answerStatus);
    if (filters?.language) params.set('language', filters.language);
    if (filters?.search) params.set('search', filters.search);
    const qs = params.toString();
    return request<Question[]>(qs ? `/api/questions?${qs}` : '/api/questions');
  },
  createQuestion: (body: Partial<Question> & { subjectId: string; sourcePaperId: string; originalText: string }) =>
    request<{ id: string }>('/api/questions', { method: 'POST', body: JSON.stringify(body) }),
  updateQuestion: (id: string, body: Partial<Question>) =>
    request<Question>(`/api/questions/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteQuestion: (id: string) => request<{ ok: boolean }>(`/api/questions/${id}`, { method: 'DELETE' }),
  bulkDeleteQuestions: (ids: string[]) =>
    request<{ ok: boolean; deletedCount: number }>('/api/questions/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),
  bulkVerifyQuestions: (ids: string[]) =>
    request<{ ok: boolean }>('/api/questions/bulk-verify', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),
  bulkAssignSubject: (ids: string[], subjectId: string, chapterId?: string | null) =>
    request<{ ok: boolean; updatedCount: number }>('/api/questions/bulk-assign-subject', {
      method: 'POST',
      body: JSON.stringify({ ids, subjectId, chapterId: chapterId ?? null }),
    }),
  downloadExport: async (format: 'json' | 'csv', paperId?: string) => {
    const headers = new Headers({ 'X-Requested-With': 'MyQuizAI' });
    if (memoryToken) headers.set('Authorization', `Bearer ${memoryToken}`);
    const url = resolveApiUrl(`/api/questions/export?format=${format}${paperId ? `&paperId=${encodeURIComponent(paperId)}` : ''}`);
    const res = await fetch(url, { credentials: getFetchCredentials(), headers });
    if (res.status === 401) unauthorizedHandler?.();
    if (!res.ok) throw new Error('Export failed.');
    return res.blob();
  },

  // Answer Keys
  getAnswerKeys: () => request<AnswerKeyRecord[]>('/api/answer-keys'),
  matchAnswerKey: (body: {
    paperId: string;
    parsedItems: Array<{
      questionNumber: number;
      answer: OptionKey | null;
      rawAnswer: string;
      conflictNote: string | null;
    }>;
  }) =>
    request<{
      rows: Array<
        AnswerKeyMapping & {
          questionPreview: string | null;
        }
      >;
    }>('/api/answer-keys/match', { method: 'POST', body: JSON.stringify(body) }),
  applyAnswerKey: (body: {
    paperId: string;
    documentId?: string | null;
    rawInput: string;
    mappings: AnswerKeyMapping[];
  }) => request<{ id: string; appliedCount: number }>('/api/answer-keys/apply', { method: 'POST', body: JSON.stringify(body) }),

  // Quizzes & Attempts
  getQuizzes: () => request<Quiz[]>('/api/quizzes'),
  createQuiz: (body: Partial<Quiz> & { title: string; questionIds: string[] }) =>
    request<{ id: string; verifiedReady: boolean; unverifiedCount: number }>('/api/quizzes', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateQuiz: (id: string, body: Partial<Quiz>) =>
    request<{ ok: boolean; verifiedReady: boolean; unverifiedCount: number }>(`/api/quizzes/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteQuiz: (id: string) => request<{ ok: boolean }>(`/api/quizzes/${id}`, { method: 'DELETE' }),
  startQuiz: (
    quizId: string,
    config: {
      questionCount?: number;
      durationMinutes?: number;
      orderMode?: 'sequential' | 'random';
      positiveMarks?: number;
      negativeMarks?: number;
      mode?: 'exam' | 'practice';
      selectedQuestionIds?: string[];
    }
  ) => request<{ attemptId: string }>(`/api/quizzes/${quizId}/start`, { method: 'POST', body: JSON.stringify(config) }),

  getAttempts: () => request<QuizAttempt[]>('/api/attempts'),
  getAttemptDetail: (attemptId: string) => request<AttemptDetail>(`/api/attempts/${attemptId}`),
  saveResponse: (
    attemptId: string,
    questionId: string,
    body: {
      selectedAnswer: OptionKey | null;
      status: string;
      timeSpentSeconds: number;
      timeRemainingSeconds: number;
    }
  ) =>
    request<{ ok: boolean; isCorrect: boolean | null }>(`/api/attempts/${attemptId}/responses/${questionId}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  submitAttempt: (attemptId: string, body: { timedOut?: boolean; timeRemainingSeconds?: number }) =>
    request<AttemptDetail>(`/api/attempts/${attemptId}/submit`, { method: 'POST', body: JSON.stringify(body) }),

  // Analytics & Wrong Questions
  getAnalyticsOverview: () =>
    request<{
      summary: { completedTests: number; averageAccuracy: number; totalWrongQuestions: number };
      trends: Array<{
        attemptId: string;
        quizTitle: string;
        submittedAt: string;
        finalScore: number;
        accuracyPct: number;
        correctCount: number;
        incorrectCount: number;
        unattemptedCount: number;
        totalQuestions: number;
        totalTimeTakenSeconds: number;
      }>;
      subjectPerformance: Array<{
        subjectId: string;
        subjectName: string;
        totalResponses: number;
        attempted: number;
        correct: number;
        incorrect: number;
        accuracyPct: number;
        avgTimeSeconds: number;
      }>;
      chapterPerformance: Array<{
        chapterId: string;
        chapterName: string;
        subjectName: string;
        totalResponses: number;
        attempted: number;
        correct: number;
        incorrect: number;
        accuracyPct: number;
        avgTimeSeconds: number;
      }>;
      wrongQuestions: Array<
        Question & {
          lastSelectedAnswer: string | null;
          lastWrongAt: string;
          lastQuizTitle: string;
          wrongCount: number;
        }
      >;
    }>('/api/analytics/overview'),

  retakeWrongQuestions: (body: { questionIds: string[]; title?: string; mode?: 'exam' | 'practice' }) =>
    request<{ quizId: string }>('/api/quizzes/retake-wrong', { method: 'POST', body: JSON.stringify(body) }),

  // Settings & Backup
  getSettings: () => request<AppSettings>('/api/settings'),
  updateSettings: (body: Partial<AppSettings>) =>
    request<AppSettings>('/api/settings', { method: 'PATCH', body: JSON.stringify(body) }),
  downloadFullBackup: async () => {
    const headers = new Headers({ 'X-Requested-With': 'MyQuizAI' });
    if (memoryToken) headers.set('Authorization', `Bearer ${memoryToken}`);
    const res = await fetch(resolveApiUrl('/api/backup/export'), { credentials: getFetchCredentials(), headers });
    if (res.status === 401) unauthorizedHandler?.();
    if (!res.ok) throw new Error('Backup export failed.');
    return res.blob();
  },
  validateBackup: (backup: Record<string, unknown>, mode: 'replace' | 'merge' = 'replace') =>
    request<BackupValidationReport>('/api/backup/validate', {
      method: 'POST',
      body: JSON.stringify({ backup, mode }),
    }),
  restoreBackup: (backup: Record<string, unknown>, mode: 'replace' | 'merge' = 'replace') =>
    request<{ ok: boolean; restored: Record<string, number> }>('/api/backup/restore', {
      method: 'POST',
      body: JSON.stringify({ backup, mode }),
    }),

  // Google Docs Sync
  getGoogleDocSources: () => request<GoogleDocSource[]>('/api/google-docs/sources'),
  getGoogleSyncLogs: () => request<GoogleSyncLog[]>('/api/google-docs/logs'),
  parseGoogleDocPreview: (
    body: {
      docUrlOrId?: string;
      rawText?: string;
      title?: string;
      googleDocId?: string;
      url?: string;
    },
    googleAccessToken?: string | null
  ) =>
    request<GoogleDocSyncPreview>('/api/google-docs/parse-preview', {
      method: 'POST',
      headers: googleAccessToken ? { 'X-Google-Access-Token': googleAccessToken } : undefined,
      body: JSON.stringify(body),
    }),
  importSyncGoogleDoc: (body: {
    googleDocId: string;
    title: string;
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
    items: Array<{
      questionNumber: number;
      originalText: string;
      optionA: string;
      optionB: string;
      optionC: string;
      optionD: string;
      correctAnswer: OptionKey | null;
      explanation?: string | null;
      sectionLabel?: string | null;
      language?: string;
      rawSourceText?: string;
      diffStatus: 'new' | 'unchanged' | 'modified' | 'conflict' | 'duplicate';
      existingQuestionId?: string | null;
      include: boolean;
      conflictAction?: 'keep_local' | 'use_doc';
    }>;
  }) =>
    request<{
      ok: boolean;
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
    }>('/api/google-docs/import-sync', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  unlinkGoogleDocSource: (id: string) =>
    request<{ ok: boolean }>(`/api/google-docs/sources/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};
