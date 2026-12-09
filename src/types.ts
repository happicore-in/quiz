export type WorkspaceId = 'question' | 'admin';

export type VerificationStatus = 'pending' | 'needs_review' | 'verified';
export type ExtractionStatus = 'extracted' | 'needs_review' | 'incomplete' | 'duplicate';
export type AnswerStatus = 'unmatched' | 'pending_review' | 'verified';
export type ClassificationStatus = 'auto' | 'manual' | 'unclassified';
export type OptionKey = 'A' | 'B' | 'C' | 'D';
export type QuestionPaletteStatus =
  | 'not_visited'
  | 'not_answered'
  | 'answered'
  | 'marked_review'
  | 'answered_marked';

export interface Subject {
  id: string;
  name: string;
  code: string;
  description: string;
  questionCount?: number;
  chapterCount?: number;
  createdAt: string;
}

export interface Chapter {
  id: string;
  subjectId: string;
  subjectName?: string;
  name: string;
  orderIndex: number;
  questionCount?: number;
  createdAt: string;
}

export interface DocumentRecord {
  id: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  storagePath: string;
  docType: 'question_paper' | 'answer_key';
  extractedText: string;
  pageCount: number;
  status: 'processed' | 'needs_review' | 'failed';
  createdAt: string;
}

export interface PaperSubjectSummary {
  subjectId: string;
  subjectName: string;
  count: number;
}

export interface AnswerMatchRow {
  questionNumber: number;
  sectionLabel: string | null;
  parsedAnswer: OptionKey | null;
  rawAnswer: string | null;
  status: 'matched' | 'missing' | 'duplicate' | 'conflicting' | 'unrecognized';
  conflictNote: string | null;
  needsReview: boolean;
}

export interface AnswerMatchSummary {
  totalQuestions: number;
  totalKeyEntries: number;
  matchedCount: number;
  missingCount: number;
  extraCount: number;
  duplicateCount: number;
  conflictingCount: number;
  unrecognizedCount: number;
  extraEntries?: Array<{
    questionNumber: number;
    answer: OptionKey | null;
    rawAnswer: string;
    conflictNote: string | null;
  }>;
}

export interface QuestionBank {
  id: string;
  name: string;
  examName: string;
  subjectId: string;
  subjectName?: string;
  chapterId: string | null;
  chapterName?: string | null;
  year: string | null;
  language: string;
  totalQuestionsExpected: number;
  extractedCount?: number;
  verifiedCount?: number;
  matchedAnswerCount?: number;
  verifiedAnswerCount?: number;
  unclassifiedCount?: number;
  detectedSubjects?: PaperSubjectSummary[];
  answerMatchStatus?: 'no_questions' | 'no_key' | 'partial_or_pending' | 'verified';
  answerMatchSummary?: Partial<AnswerMatchSummary> | null;
  sourceDocumentId: string | null;
  sourceFileName?: string | null;
  answerKeyDocumentId?: string | null;
  answerKeyFileName?: string | null;
  publishedQuizId?: string | null;
  importMethod: 'pdf_text' | 'scanned_ocr' | 'images_ocr' | 'paste_text' | 'manual' | 'google_docs';
  status: 'draft' | 'needs_review' | 'verified';
  createdAt: string;
  updatedAt?: string;
}

export interface Question {
  id: string;
  questionNumber: number;
  originalText: string;
  englishTranslation: string | null;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  optionAEn: string | null;
  optionBEn: string | null;
  optionCEn: string | null;
  optionDEn: string | null;
  correctAnswer: OptionKey | null;
  explanation: string | null;
  subjectId: string;
  subjectName?: string;
  chapterId: string | null;
  chapterName?: string | null;
  sourcePaperId: string;
  sourcePaperName?: string;
  examName?: string;
  sectionLabel?: string | null;
  language?: string;
  classificationConfidence?: number | null;
  classificationStatus?: ClassificationStatus;
  difficulty: string | null;
  verificationStatus: VerificationStatus;
  answerStatus: AnswerStatus;
  flaggedIssues: string[];
  rawSourceText?: string;
  pageNumber?: number | null;
  extractionProvider?: string;
  extractionStatus?: ExtractionStatus;
  sourceType?: 'upload' | 'manual' | 'google_docs' | string;
  googleDocId?: string | null;
  googleDocFingerprint?: string | null;
  googleSourceId?: string | null;
  manuallyEdited?: boolean;
  syncStatus?: 'local' | 'synced' | 'modified_in_doc' | 'conflict' | 'removed_from_doc' | string;
  lastSyncedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type GoogleDocSyncDiffStatus = 'new' | 'unchanged' | 'modified' | 'conflict' | 'duplicate';

export interface GoogleDocSource {
  id: string;
  googleDocId: string;
  title: string;
  url: string;
  examPreset: string;
  subjectId: string;
  subjectName?: string;
  chapterId: string | null;
  paperId: string | null;
  paperName?: string | null;
  lastModifiedTime: string | null;
  lastContentHash: string;
  lastSyncedAt: string | null;
  questionCount: number;
  status: 'linked' | 'synced' | 'needs_review' | 'disconnected' | 'error' | string;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GoogleSyncLog {
  id: string;
  sourceId: string;
  googleDocId: string;
  docTitle: string;
  action: 'import' | 'sync' | 'preview' | string;
  newCount: number;
  updatedCount: number;
  unchangedCount: number;
  duplicateCount: number;
  conflictCount: number;
  removedCount: number;
  status: string;
  summary: string;
  createdAt: string;
}

export interface ParsedGoogleDocQuestionItem {
  tempId: string;
  questionNumber: number;
  originalText: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correctAnswer: OptionKey | null;
  explanation: string | null;
  sectionLabel: string | null;
  language: 'English' | 'Hindi' | 'Bilingual (Hindi + English)';
  rawSourceText: string;
  stemFingerprint: string;
  contentFingerprint: string;
  normalizedHash: string;
  flaggedIssues: string[];
  validationStatus: 'valid' | 'needs_review' | 'incomplete';
  diffStatus: GoogleDocSyncDiffStatus;
  existingQuestionId: string | null;
  existingManuallyEdited: boolean;
  existingSnapshot?: {
    originalText: string;
    optionA: string;
    optionB: string;
    optionC: string;
    optionD: string;
    correctAnswer: OptionKey | null;
    explanation: string | null;
  } | null;
  duplicateOfPaperName?: string | null;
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
  header: {
    exam: string | null;
    subject: string | null;
    topic: string | null;
    language: string | null;
  };
  detectedLanguage: 'English' | 'Hindi' | 'Bilingual (Hindi + English)';
  items: ParsedGoogleDocQuestionItem[];
  removedFromDoc: Array<{
    id: string;
    questionNumber: number;
    originalText: string;
    correctAnswer: OptionKey | null;
    manuallyEdited: boolean;
  }>;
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

export interface AnswerKeyMapping {
  questionNumber: number;
  answer: OptionKey | null;
  rawAnswer: string;
  status: AnswerStatus;
  matchedQuestionId: string | null;
  conflictNote: string | null;
}

export interface AnswerKeyRecord {
  id: string;
  paperId: string;
  paperName?: string;
  documentId: string | null;
  rawInput: string;
  mappings: AnswerKeyMapping[];
  createdAt: string;
}

export interface Quiz {
  id: string;
  title: string;
  description: string;
  categoryType: 'subject' | 'chapter' | 'examination' | 'practice_set' | 'wrong_questions' | 'previous_year';
  subjectId: string | null;
  subjectName?: string | null;
  detectedSubjects?: string[];
  chapterId: string | null;
  chapterName?: string | null;
  paperId: string | null;
  paperName?: string | null;
  questionIds: string[];
  questionCount?: number;
  durationMinutes: number;
  positiveMarks: number;
  negativeMarks: number;
  totalMarks?: number;
  orderMode: 'sequential' | 'random';
  mode: 'exam' | 'practice';
  difficulty: string | null;
  published: boolean;
  verifiedReady?: boolean;
  unverifiedCount?: number;
  attemptCount?: number;
  lastScorePct?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface QuestionResponse {
  id: string;
  attemptId: string;
  questionId: string;
  selectedAnswer: OptionKey | null;
  status: QuestionPaletteStatus;
  timeSpentSeconds: number;
  isCorrect: boolean | null;
  updatedAt: string;
}

export interface QuizAttempt {
  id: string;
  quizId: string;
  quizTitle: string;
  mode: 'exam' | 'practice';
  status: 'in_progress' | 'submitted' | 'timed_out';
  questionOrder: string[];
  durationSeconds: number;
  timeRemainingSeconds: number;
  positiveMarks: number;
  negativeMarks: number;
  totalQuestions: number;
  attemptedCount: number;
  correctCount: number;
  incorrectCount: number;
  unattemptedCount: number;
  positiveScore: number;
  negativeScore: number;
  finalScore: number;
  accuracyPct: number;
  totalTimeTakenSeconds: number;
  startedAt: string;
  submittedAt: string | null;
  locked: boolean;
}

export interface AttemptDetail {
  attempt: QuizAttempt;
  questions: Question[];
  responses: Record<string, QuestionResponse>;
}

export type OcrProviderSetting = 'auto' | 'pdfjs' | 'tesseract' | 'gemini';
export type ResolvedOcrProvider = 'pdfjs' | 'tesseract' | 'gemini';
export type OcrLanguageOption = 'hin+eng' | 'eng' | 'hin';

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

export interface TesseractHealthReport {
  packageAvailable: boolean;
  packageVersion: string | null;
  workerStatus: 'idle' | 'initializing' | 'ready' | 'busy' | 'error';
  workerLanguage: string | null;
  queueDepth: number;
  englishModelAvailable: boolean;
  hindiModelAvailable: boolean;
  languageDataMethod: 'bundled_local_cache';
  cachedLanguages: string[];
  lastError: string | null;
  noWindowsExecutableRequired: true;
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
      model?: string;
      secretSource?: 'GeminiAPIKey' | 'GEMINI_API_KEY' | 'none';
      description: string;
    };
  };
  configuredProvider: OcrProviderSetting;
  configuredLanguage: OcrLanguageOption;
  preprocessEnabled: boolean;
  noWindowsExecutableRequired: true;
}

export interface OcrTestResult {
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
}

export interface AppSettings {
  defaultPositiveMarks: number;
  defaultNegativeMarks: number;
  defaultDurationMinutes: number;
  preferredLanguage: 'original' | 'english' | 'bilingual';
  theme: 'light' | 'dark';
  lastWorkspace?: WorkspaceId | null;
  rememberWorkspace?: boolean;
  ocrProvider?: OcrProviderSetting;
  ocrLanguage?: OcrLanguageOption;
  ocrGeminiFallbackEnabled?: boolean;
  ocrPreprocess?: boolean;
}

export interface ProcessingNotification {
  id: string;
  title: string;
  detail: string;
  status: 'processing' | 'completed' | 'warning' | 'error';
  createdAt: string;
  read: boolean;
}

export interface ExtractedQuestionDraft {
  id?: string;
  questionNumber: number;
  originalText: string;
  englishTranslation: string | null;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  optionAEn?: string | null;
  optionBEn?: string | null;
  optionCEn?: string | null;
  optionDEn?: string | null;
  explanation: string | null;
  difficulty: string | null;
  sectionLabel?: string | null;
  pageNumber?: number | null;
  rawSourceText?: string;
  extractionProvider?: 'pdfjs' | 'tesseract' | 'gemini' | 'paste';
  extractionStatus?: ExtractionStatus;
  language?: string;
  subjectId?: string | null;
  detectedSubject?: string;
  chapterId?: string | null;
  detectedChapter?: string | null;
  classificationConfidence?: number | null;
  classificationStatus?: ClassificationStatus;
  classificationReason?: string;
  correctAnswer?: OptionKey | null;
  answerStatus?: AnswerStatus;
  rawAnswer?: string | null;
  answerConflictNote?: string | null;
  answerMatchState?: 'matched' | 'missing' | 'duplicate' | 'conflicting' | 'unrecognized';
  verificationStatus: VerificationStatus;
  flaggedIssues: string[];
}

export interface PaperAnalysisResult {
  metadata: {
    suggestedTitle: string;
    detectedYear: string | null;
    detectedLanguage: 'English' | 'Hindi' | 'Bilingual (Hindi + English)';
    detectedSections: string[];
    totalQuestions: number;
  };
  items: ExtractedQuestionDraft[];
  duplicateCount: number;
  subjectBreakdown: Array<{
    subjectName: string;
    count: number;
    chapters: Array<{ chapterName: string; count: number }>;
  }>;
  usedAiEnhancement: boolean;
  answerMatching: {
    rows: AnswerMatchRow[];
    summary: AnswerMatchSummary;
  } | null;
}

export interface PaperWorkflowDetail {
  paper: QuestionBank;
  questions: Question[];
  latestAnswerKey: {
    id: string;
    documentId: string | null;
    rawInput: string;
    mappings: AnswerKeyMapping[];
    createdAt: string;
  } | null;
  linkedQuiz: {
    id: string;
    title: string;
    published: boolean;
    durationMinutes: number;
    positiveMarks: number;
    negativeMarks: number;
    orderMode: 'sequential' | 'random';
    mode: 'exam' | 'practice';
  } | null;
}
