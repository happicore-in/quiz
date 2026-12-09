import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  ClipboardPaste,
  CloudDownload,
  Edit3,
  Eye,
  FileText,
  FileUp,
  Image as ImageIcon,
  KeyRound,
  Layers,
  ListChecks,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AnswerMatchSummary,
  AnswerStatus,
  AppSettings,
  Chapter,
  ExtractedQuestionDraft,
  ExtractionStatus,
  OptionKey,
  PaperWorkflowDetail,
  ResolvedOcrProvider,
  Subject,
  VerificationStatus,
} from '../../types.ts';
import { api } from '../../lib/api.ts';
import { fileToBase64, inspectPdfWithPdfJs, renderPdfPageToDataUrl } from '../../lib/pdfExtractor.ts';
import { Button, Card, Dialog, Input, Select, StatusText, Textarea } from '../ui/primitives.tsx';
import { ManualQuestionEntry } from './ManualQuestionEntry.tsx';

type WorkflowStep = 1 | 2 | 3 | 4;

interface OcrPageTask {
  pageNumber: number;
  label: string;
  image: { mimeType: string; base64Data: string; pageNumber: number };
  status: 'pending' | 'processing' | 'done' | 'failed';
  error?: string;
  provider?: ResolvedOcrProvider;
  confidence?: number | null;
  lowConfidence?: boolean;
  durationMs?: number;
  warnings?: string[];
  rawText?: string;
  items: ExtractedQuestionDraft[];
}

function formatProviderName(provider?: ResolvedOcrProvider | 'auto' | 'paste' | string): string {
  if (provider === 'tesseract') return 'Tesseract.js';
  if (provider === 'gemini') return 'Gemini Vision';
  if (provider === 'pdfjs') return 'PDF.js';
  if (provider === 'paste') return 'Pasted Text';
  return 'Auto (PDF.js → Tesseract.js)';
}

function getDraftExtractionStatus(q: ExtractedQuestionDraft): ExtractionStatus {
  const issues = q.flaggedIssues ?? [];
  const hasDuplicate =
    q.extractionStatus === 'duplicate' ||
    issues.some((iss) => iss.toLowerCase().includes('duplicate'));
  const isIncomplete =
    !q.originalText.trim() ||
    !q.optionA.trim() ||
    !q.optionB.trim() ||
    !q.optionC.trim() ||
    !q.optionD.trim();

  if (hasDuplicate) return 'duplicate';
  if (isIncomplete) return 'incomplete';
  if (q.extractionStatus === 'needs_review' || issues.length > 0) return 'needs_review';
  return 'extracted';
}

function formatExtractionStatusMeta(status: ExtractionStatus): {
  label: string;
  tone: 'success' | 'warning' | 'danger' | 'neutral';
} {
  switch (status) {
    case 'extracted':
      return { label: 'Successfully Extracted', tone: 'success' };
    case 'needs_review':
      return { label: 'Needs Review', tone: 'warning' };
    case 'incomplete':
      return { label: 'Incomplete', tone: 'danger' };
    case 'duplicate':
      return { label: 'Duplicate', tone: 'warning' };
  }
}

export function UploadQuestionPaper({
  subjects,
  chapters,
  settings,
  editingPaperId,
  onClearEditingPaper,
  onRefreshAll,
  onAddNotification,
  onOpenGoogleDocsSync,
  onSavedNavigate,
}: {
  subjects: Subject[];
  chapters: Chapter[];
  settings: AppSettings;
  editingPaperId?: string | null;
  onClearEditingPaper?: () => void;
  onRefreshAll: () => Promise<void>;
  onAddNotification: (title: string, detail: string, status: 'processing' | 'completed' | 'warning' | 'error') => void;
  onOpenGoogleDocsSync?: () => void;
  onSavedNavigate: (target?: 'import-history' | 'question-bank' | 'quiz-manager') => void;
}) {
  const configuredOcrProvider = settings.ocrProvider ?? 'auto';
  const configuredOcrLanguage = settings.ocrLanguage ?? 'hin+eng';
  const configuredOcrPreprocess = settings.ocrPreprocess !== false;
  const [entryMode, setEntryMode] = useState<'upload' | 'paste'>('upload');
  const [manualEditDetail, setManualEditDetail] = useState<PaperWorkflowDetail | null>(null);
  const [step, setStep] = useState<WorkflowStep>(1);
  const [activePaperId, setActivePaperId] = useState<string | null>(editingPaperId ?? null);
  const [loadingExisting, setLoadingExisting] = useState(false);

  // Section A: Question Paper Input
  const [paperInputMode, setPaperInputMode] = useState<'files' | 'paste'>('files');
  const [paperFiles, setPaperFiles] = useState<File[]>([]);
  const [forcePaperOcr, setForcePaperOcr] = useState(false);
  const [paperPastedText, setPaperPastedText] = useState('');
  const [sourceDocumentId, setSourceDocumentId] = useState<string | null>(null);
  const [sourceFileName, setSourceFileName] = useState<string | null>(null);
  const [importMethod, setImportMethod] = useState<string>('pdf_text');

  // Section B: Answer Key Input (Optional at upload; can be uploaded here or in Step 3)
  const [keyInputMode, setKeyInputMode] = useState<'files' | 'paste' | 'none'>('files');
  const [keyFiles, setKeyFiles] = useState<File[]>([]);
  const [forceKeyOcr, setForceKeyOcr] = useState(false);
  const [keyPastedText, setKeyPastedText] = useState('');
  const [answerKeyDocumentId, setAnswerKeyDocumentId] = useState<string | null>(null);
  const [answerKeyFileName, setAnswerKeyFileName] = useState<string | null>(null);
  const [answerKeyRawInput, setAnswerKeyRawInput] = useState('');

  // Auto-detected Paper Metadata (editable in Step 2/4 — NEVER required upfront)
  const [paperTitle, setPaperTitle] = useState('');
  const [detectedLanguage, setDetectedLanguage] = useState('English');
  const [detectedYear, setDetectedYear] = useState('');
  const [usedAiClassification, setUsedAiClassification] = useState(false);

  // Extracted + Classified Questions & Answer Key Matching
  const [drafts, setDrafts] = useState<ExtractedQuestionDraft[]>([]);
  const [duplicateCount, setDuplicateCount] = useState(0);
  const [answerMatchSummary, setAnswerMatchSummary] = useState<AnswerMatchSummary | null>(null);
  const [ocrPages, setOcrPages] = useState<OcrPageTask[]>([]);
  const [extractionProviderNote, setExtractionProviderNote] = useState<string | null>(null);

  // Classification & Extraction Review UI state
  const [classificationMode, setClassificationMode] = useState<'auto_preview' | 'manual_edit'>('auto_preview');
  const [subjectFilterTab, setSubjectFilterTab] = useState<string>('all');
  const [extractionStatusFilter, setExtractionStatusFilter] = useState<'all' | ExtractionStatus>('all');
  const [selectedDraftIndices, setSelectedDraftIndices] = useState<number[]>([]);
  const [bulkSubjectName, setBulkSubjectName] = useState('');
  const [bulkChapterName, setBulkChapterName] = useState('');
  const [editingQuestionIndices, setEditingQuestionIndices] = useState<Record<number, boolean>>({});
  const [editingOptionsIndices, setEditingOptionsIndices] = useState<Record<number, boolean>>({});
  const [reprocessingIndex, setReprocessingIndex] = useState<number | null>(null);

  // Original PDF Page Viewer & Side-by-Side Comparison Modal
  const [sourcePdfBlob, setSourcePdfBlob] = useState<Blob | null>(null);
  const [sourceImageMap, setSourceImageMap] = useState<Record<number, { dataUrl: string; base64Data: string; mimeType: string }>>({});
  const [pagePreviewModal, setPagePreviewModal] = useState<{
    open: boolean;
    draftIndex: number | null;
    pageNumber: number;
    pageCount: number;
    imageUrl: string | null;
    loading: boolean;
    error: string | null;
  }>({
    open: false,
    draftIndex: null,
    pageNumber: 1,
    pageCount: 1,
    imageUrl: null,
    loading: false,
    error: null,
  });

  // Inline Create Subject / Chapter Modal
  const [createTaxModalOpen, setCreateTaxModalOpen] = useState(false);
  const [newSubjectName, setNewSubjectName] = useState('');
  const [newChapterSubjectId, setNewChapterSubjectId] = useState('');
  const [newChapterName, setNewChapterName] = useState('');
  const [creatingTax, setCreatingTax] = useState(false);

  // Publish quiz config (Step 4)
  const [quizDuration, setQuizDuration] = useState(30);
  const [quizPosMarks, setQuizPosMarks] = useState(1);
  const [quizNegMarks, setQuizNegMarks] = useState(0.25);

  // Operation state
  const [analyzing, setAnalyzing] = useState(false);
  const [matchingKey, setMatchingKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [progressMsg, setProgressMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Load existing paper if editing/continuing from Import History
  useEffect(() => {
    if (!editingPaperId) {
      setManualEditDetail(null);
      return;
    }
    let cancelled = false;
    setLoadingExisting(true);
    setErrorMsg(null);
    api
      .getPaperDetail(editingPaperId)
      .then((detail) => {
        if (cancelled) return;
        if (detail.paper.importMethod === 'manual') {
          setEntryMode('paste');
          setManualEditDetail(detail);
          setActivePaperId(detail.paper.id);
          setPaperTitle(detail.paper.name);
          return;
        }
        setEntryMode('upload');
        setManualEditDetail(null);
        setActivePaperId(detail.paper.id);
        setPaperTitle(detail.paper.name);
        setDetectedLanguage(detail.paper.language || 'English');
        setDetectedYear(detail.paper.year || '');
        setSourceDocumentId(detail.paper.sourceDocumentId ?? null);
        setSourceFileName(detail.paper.sourceFileName ?? null);
        setAnswerKeyDocumentId(detail.paper.answerKeyDocumentId ?? null);
        setAnswerKeyFileName(detail.paper.answerKeyFileName ?? null);
        setImportMethod(detail.paper.importMethod || 'pdf_text');
        setAnswerKeyRawInput(detail.latestAnswerKey?.rawInput ?? '');

        const mappingByQ = new Map(
          (detail.latestAnswerKey?.mappings ?? []).map((m) => [m.questionNumber, m])
        );

        const loadedDrafts: ExtractedQuestionDraft[] = detail.questions.map((q) => {
          const m = mappingByQ.get(q.questionNumber);
          return {
            id: q.id,
            questionNumber: q.questionNumber,
            originalText: q.originalText,
            englishTranslation: q.englishTranslation,
            optionA: q.optionA,
            optionB: q.optionB,
            optionC: q.optionC,
            optionD: q.optionD,
            explanation: q.explanation,
            difficulty: q.difficulty,
            sectionLabel: q.sectionLabel ?? null,
            pageNumber: q.pageNumber ?? null,
            rawSourceText: q.rawSourceText ?? '',
            extractionProvider: (q.extractionProvider as ExtractedQuestionDraft['extractionProvider']) ?? 'pdfjs',
            extractionStatus: q.extractionStatus,
            language: q.language ?? detail.paper.language ?? 'English',
            subjectId: q.subjectId,
            detectedSubject: q.subjectName || 'Unclassified',
            chapterId: q.chapterId,
            detectedChapter: q.chapterName ?? null,
            classificationConfidence: q.classificationConfidence ?? null,
            classificationStatus: q.classificationStatus ?? 'manual',
            correctAnswer: q.correctAnswer,
            answerStatus: q.answerStatus,
            rawAnswer: m?.rawAnswer ?? q.correctAnswer ?? null,
            answerConflictNote: m?.conflictNote ?? null,
            answerMatchState: q.correctAnswer ? 'matched' : 'missing',
            verificationStatus: q.verificationStatus,
            flaggedIssues: q.flaggedIssues ?? [],
          };
        });

        setDrafts(loadedDrafts);
        if (detail.paper.answerMatchSummary && Object.keys(detail.paper.answerMatchSummary).length > 0) {
          setAnswerMatchSummary(detail.paper.answerMatchSummary as AnswerMatchSummary);
        } else {
          setAnswerMatchSummary(null);
        }
        if (detail.linkedQuiz) {
          setQuizDuration(detail.linkedQuiz.durationMinutes);
          setQuizPosMarks(detail.linkedQuiz.positiveMarks);
          setQuizNegMarks(detail.linkedQuiz.negativeMarks);
        } else {
          setQuizDuration(Math.max(5, Math.min(180, Math.ceil(loadedDrafts.length * 1.2))));
        }

        // Jump straight to Answer Key step if paper has no key yet, else Classification Review
        const hasAnyAnswer = loadedDrafts.some((d) => Boolean(d.correctAnswer));
        setStep(hasAnyAnswer ? 2 : 3);
        setClassificationMode('manual_edit');
      })
      .catch((err) => {
        if (!cancelled) setErrorMsg(err instanceof Error ? err.message : 'Failed to load paper.');
      })
      .finally(() => {
        if (!cancelled) setLoadingExisting(false);
      });
    return () => {
      cancelled = true;
    };
  }, [editingPaperId]);

  const resetWorkflow = () => {
    setActivePaperId(null);
    onClearEditingPaper?.();
    setStep(1);
    setPaperFiles([]);
    setPaperPastedText('');
    setKeyFiles([]);
    setKeyPastedText('');
    setSourceDocumentId(null);
    setSourceFileName(null);
    setSourcePdfBlob(null);
    setSourceImageMap({});
    setAnswerKeyDocumentId(null);
    setAnswerKeyFileName(null);
    setAnswerKeyRawInput('');
    setPaperTitle('');
    setDetectedLanguage('English');
    setDetectedYear('');
    setDrafts([]);
    setDuplicateCount(0);
    setAnswerMatchSummary(null);
    setOcrPages([]);
    setSelectedDraftIndices([]);
    setEditingQuestionIndices({});
    setEditingOptionsIndices({});
    setExtractionStatusFilter('all');
    setErrorMsg(null);
    setStatusNotice(null);
  };

  // All available subject names (DB subjects + any newly auto-detected subjects in drafts)
  const availableSubjectNames = useMemo(() => {
    const names = new Set<string>();
    for (const s of subjects) {
      if (s.name && s.name !== 'Unclassified') names.add(s.name);
    }
    for (const d of drafts) {
      if (d.detectedSubject && d.detectedSubject !== 'Unclassified') {
        names.add(d.detectedSubject);
      }
    }
    return [...Array.from(names).sort((a, b) => a.localeCompare(b)), 'Unclassified'];
  }, [subjects, drafts]);

  const subjectBreakdown = useMemo(() => {
    const map = new Map<string, number>();
    for (const d of drafts) {
      const name = (d.detectedSubject || 'Unclassified').trim() || 'Unclassified';
      map.set(name, (map.get(name) ?? 0) + 1);
    }
    return Array.from(map.entries())
      .map(([subjectName, count]) => ({ subjectName, count }))
      .sort((a, b) => {
        if (a.subjectName === 'Unclassified') return 1;
        if (b.subjectName === 'Unclassified') return -1;
        return b.count - a.count;
      });
  }, [drafts]);

  const extractionStatusCounts = useMemo(() => {
    const counts = { extracted: 0, needs_review: 0, incomplete: 0, duplicate: 0 };
    for (const d of drafts) {
      const st = getDraftExtractionStatus(d);
      counts[st] += 1;
    }
    return counts;
  }, [drafts]);

  const visibleDrafts = useMemo(() => {
    return drafts
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => {
        if (subjectFilterTab !== 'all' && (item.detectedSubject || 'Unclassified') !== subjectFilterTab) {
          return false;
        }
        if (extractionStatusFilter !== 'all' && getDraftExtractionStatus(item) !== extractionStatusFilter) {
          return false;
        }
        return true;
      });
  }, [drafts, subjectFilterTab, extractionStatusFilter]);

  const failedPagesCount = useMemo(
    () => ocrPages.filter((p) => p.status === 'failed').length,
    [ocrPages]
  );

  // Compute live readiness metrics
  const readiness = useMemo(() => {
    const total = drafts.length;
    const verifiedQuestions = drafts.filter(
      (d) =>
        d.verificationStatus === 'verified' &&
        Boolean(d.originalText.trim()) &&
        Boolean(d.optionA.trim()) &&
        Boolean(d.optionB.trim()) &&
        Boolean(d.optionC.trim()) &&
        Boolean(d.optionD.trim())
    ).length;
    const matchedAnswers = drafts.filter((d) => Boolean(d.correctAnswer)).length;
    const verifiedAnswers = drafts.filter((d) => d.answerStatus === 'verified' && Boolean(d.correctAnswer)).length;
    const unclassifiedCount = drafts.filter((d) => (d.detectedSubject || 'Unclassified') === 'Unclassified').length;
    const extractionIssuesCount = drafts.filter((d) => d.flaggedIssues.length > 0).length;
    const canPublish = total > 0 && verifiedQuestions === total && verifiedAnswers === total;
    return {
      total,
      verifiedQuestions,
      matchedAnswers,
      verifiedAnswers,
      unclassifiedCount,
      extractionIssuesCount,
      canPublish,
    };
  }, [drafts]);

  const liveAnswerStats = useMemo(() => {
    const matched = drafts.filter((d) => d.answerMatchState === 'matched' || (Boolean(d.correctAnswer) && !d.answerMatchState)).length;
    const missing = drafts.filter((d) => !d.correctAnswer && (d.answerMatchState === 'missing' || !d.answerMatchState)).length;
    const duplicate = drafts.filter((d) => d.answerMatchState === 'duplicate').length;
    const conflicting = drafts.filter((d) => d.answerMatchState === 'conflicting').length;
    const unrecognized = drafts.filter((d) => d.answerMatchState === 'unrecognized').length;
    const extra = answerMatchSummary?.extraCount ?? 0;
    return { matched, missing, duplicate, conflicting, unrecognized, extra };
  }, [drafts, answerMatchSummary]);

  const chaptersForSubjectName = (subjName: string): Chapter[] => {
    const subj = subjects.find((s) => s.name.toLowerCase() === subjName.toLowerCase());
    if (!subj) return [];
    return chapters.filter((c) => c.subjectId === subj.id);
  };

  // Extract optional answer key files or pasted text
  const extractOptionalAnswerKey = async (
    filesToRead: File[],
    pasted: string,
    forceOcr: boolean
  ): Promise<{
    documentId: string | null;
    fileName: string | null;
    rawText: string;
    parsedItems?: Array<{
      questionNumber: number;
      answer: OptionKey | null;
      rawAnswer: string;
      conflictNote: string | null;
      sectionLabel?: string | null;
      isDuplicate?: boolean;
      isConflicting?: boolean;
      isUnrecognized?: boolean;
    }>;
  } | null> => {
    if (filesToRead.length === 0 && !pasted.trim()) return null;

    if (filesToRead.length > 0) {
      let akText = '';
      const akImages: Array<{ mimeType: string; base64Data: string; pageNumber: number }> = [];
      let pages = 0;

      for (const f of filesToRead) {
        if (f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')) {
          const inspected = await inspectPdfWithPdfJs(f, forceOcr, (msg) => setProgressMsg(`Answer key: ${msg}`));
          pages += inspected.pageCount;
          if (inspected.isScanned && inspected.pageImages.length > 0) {
            akImages.push(...inspected.pageImages);
          } else {
            akText += `\n${inspected.extractedText}`;
          }
        } else {
          pages += 1;
          const img = await fileToBase64(f, pages);
          akImages.push({ ...img, pageNumber: img.pageNumber ?? pages });
        }
      }

      const uploadedAk = await api.uploadDocuments(filesToRead, 'answer_key', akText.trim(), Math.max(1, pages));
      const doc = uploadedAk.documents[0];

      if (akImages.length > 0) {
        if (configuredOcrProvider === 'pdfjs') {
          throw new Error(
            'OCR Provider is set to PDF.js Only (native digital PDFs). Switch OCR Provider to Auto, Tesseract.js, or Gemini Vision in Settings to OCR scanned answer keys or images.'
          );
        }
        const engineLabel = configuredOcrProvider === 'gemini' ? 'Gemini Vision' : 'Tesseract.js';
        setProgressMsg(`Running ${engineLabel} OCR (${configuredOcrLanguage}) on ${akImages.length} answer key page(s)...`);
        const ocrRes = await api.extractAnswerKey({
          mode: 'images',
          images: akImages,
          provider: configuredOcrProvider,
          language: configuredOcrLanguage,
          preprocess: configuredOcrPreprocess,
        });
        return {
          documentId: doc?.id ?? null,
          fileName: doc?.fileName ?? filesToRead[0].name,
          rawText: ocrRes.items.map((it) => `${it.questionNumber}. ${it.rawAnswer}`).join('\n'),
          parsedItems: ocrRes.items,
        };
      }

      return {
        documentId: doc?.id ?? null,
        fileName: doc?.fileName ?? filesToRead[0].name,
        rawText: akText.trim(),
      };
    }

    const uploadedTxt = await api.uploadDocuments([], 'answer_key', pasted.trim(), 1);
    const doc = uploadedTxt.documents[0];
    return {
      documentId: doc?.id ?? null,
      fileName: doc?.fileName ?? 'Pasted Answer Key.txt',
      rawText: pasted.trim(),
    };
  };

  const applyAnalysisResponse = (
    analysis: Awaited<ReturnType<typeof api.analyzePaper>>,
    akMeta?: { documentId: string | null; fileName: string | null; rawText: string } | null
  ) => {
    const matchByQ = new Map(
      (analysis.answerMatching?.rows ?? []).map((r) => [r.questionNumber, r])
    );

    const enriched: ExtractedQuestionDraft[] = analysis.items.map((item) => {
      const m = matchByQ.get(item.questionNumber);
      if (m) {
        return {
          ...item,
          correctAnswer: m.parsedAnswer,
          rawAnswer: m.rawAnswer,
          answerConflictNote: m.conflictNote,
          answerMatchState: m.status,
          // Mandatory manual verification: extracted answers always start as pending_review or unmatched
          answerStatus: m.parsedAnswer ? 'pending_review' : 'unmatched',
        };
      }
      return {
        ...item,
        correctAnswer: item.correctAnswer ?? null,
        answerStatus: item.correctAnswer ? (item.answerStatus ?? 'pending_review') : 'unmatched',
        answerMatchState: item.correctAnswer ? 'matched' : 'missing',
      };
    });

    setDrafts(enriched);
    setDuplicateCount(analysis.duplicateCount);
    setUsedAiClassification(analysis.usedAiEnhancement);
    setPaperTitle((prev) => prev.trim() || analysis.metadata.suggestedTitle);
    setDetectedLanguage(analysis.metadata.detectedLanguage);
    if (analysis.metadata.detectedYear) setDetectedYear(analysis.metadata.detectedYear);
    setQuizDuration(Math.max(5, Math.min(180, Math.ceil(enriched.length * 1.2))));

    if (analysis.answerMatching) {
      setAnswerMatchSummary(analysis.answerMatching.summary);
    } else {
      setAnswerMatchSummary(null);
    }
    if (akMeta) {
      setAnswerKeyDocumentId(akMeta.documentId);
      setAnswerKeyFileName(akMeta.fileName);
      setAnswerKeyRawInput(akMeta.rawText);
    }
  };

  const runOcrPagesAndAnalyze = async (
    initialTasks: OcrPageTask[],
    fileNameHint: string,
    targetPageNumbers?: number[],
    akMeta?: {
      documentId: string | null;
      fileName: string | null;
      rawText: string;
      parsedItems?: Array<{
        questionNumber: number;
        answer: OptionKey | null;
        rawAnswer: string;
        conflictNote: string | null;
      }>;
    } | null
  ) => {
    let working = initialTasks.map((t) =>
      !targetPageNumbers || targetPageNumbers.includes(t.pageNumber)
        ? { ...t, status: 'pending' as const, error: undefined }
        : t
    );
    setOcrPages(working);

    const engineLabel = configuredOcrProvider === 'gemini' ? 'Gemini Vision' : 'Tesseract.js';
    const toProcess = working.filter((t) => !targetPageNumbers || targetPageNumbers.includes(t.pageNumber));
    for (let i = 0; i < toProcess.length; i++) {
      const targetNum = toProcess[i].pageNumber;
      const targetLabel = toProcess[i].label;
      setProgressMsg(`Running ${engineLabel} OCR (${configuredOcrLanguage}): ${targetLabel} (${i + 1} of ${toProcess.length})...`);
      working = working.map((t) => (t.pageNumber === targetNum ? { ...t, status: 'processing', error: undefined } : t));
      setOcrPages(working);

      try {
        const res = await api.extractQuestions({
          mode: 'images',
          images: [toProcess[i].image],
          provider: configuredOcrProvider,
          language: configuredOcrLanguage,
          preprocess: configuredOcrPreprocess,
        });
        const report = res.pageReports?.[0];
        working = working.map((t) =>
          t.pageNumber === targetNum
            ? {
                ...t,
                status: 'done',
                items: res.items,
                rawText: res.rawText ?? '',
                error: undefined,
                provider: report?.provider ?? res.provider ?? (configuredOcrProvider === 'gemini' ? 'gemini' : 'tesseract'),
                confidence: report?.confidence ?? null,
                lowConfidence: Boolean(report?.lowConfidence),
                durationMs: report?.durationMs,
                warnings: report?.warnings ?? [],
              }
            : t
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'OCR failed on this page.';
        working = working.map((t) =>
          t.pageNumber === targetNum ? { ...t, status: 'failed', error: msg } : t
        );
      }
      setOcrPages(working);
    }

    const donePages = working.filter((p) => p.status === 'done');
    const allDoneAreTesseract =
      donePages.length > 1 &&
      donePages.every((p) => p.provider === 'tesseract' && Boolean(p.rawText?.trim()));

    const combined = working.flatMap((p) => p.items);
    const failedCount = working.filter((p) => p.status === 'failed').length;
    const providersUsed = Array.from(
      new Set(working.filter((p) => p.status === 'done' && p.provider).map((p) => formatProviderName(p.provider)))
    );
    if (providersUsed.length > 0) {
      setExtractionProviderNote(`OCR via ${providersUsed.join(' + ')} (${configuredOcrLanguage})`);
    }

    if (allDoneAreTesseract) {
      // Combine multi-page Tesseract text with [[PAGE:N]] markers so questions spanning page breaks stay intact!
      const combinedMarkedRaw = donePages
        .map((p) => `[[PAGE:${p.pageNumber}]]\n${p.rawText ?? ''}`)
        .join('\n');
      setProgressMsg('Reconstructing cross-page MCQs and classifying subjects...');
      const analysis = await api.analyzePaper({
        rawText: combinedMarkedRaw,
        fileName: fileNameHint,
        extractionProvider: 'tesseract',
        answerKeyText: akMeta?.rawText,
        parsedAnswerItems: akMeta?.parsedItems,
      });
      if (analysis.items.length > 0) {
        applyAnalysisResponse(analysis, akMeta);
        setStep(2);
      } else if (combined.length > 0) {
        const fallbackAnalysis = await api.analyzePaper({
          extractedQuestions: combined,
          fileName: fileNameHint,
          extractionProvider: 'tesseract',
          answerKeyText: akMeta?.rawText,
          parsedAnswerItems: akMeta?.parsedItems,
        });
        applyAnalysisResponse(fallbackAnalysis, akMeta);
        setStep(2);
      }
    } else if (combined.length > 0) {
      setProgressMsg('Classifying subjects & chapters automatically...');
      const primaryProvider = donePages.some((p) => p.provider === 'gemini') ? 'gemini' : 'tesseract';
      const analysis = await api.analyzePaper({
        extractedQuestions: combined,
        fileName: fileNameHint,
        extractionProvider: primaryProvider,
        answerKeyText: akMeta?.rawText,
        parsedAnswerItems: akMeta?.parsedItems,
      });
      applyAnalysisResponse(analysis, akMeta);
      setStep(2);
    }

    if (failedCount > 0) {
      const msg = `${failedCount} page(s) failed OCR. Retry failed pages below without losing extracted questions.`;
      setErrorMsg(msg);
      onAddNotification('OCR Partial Completion', `${combined.length} question(s) extracted, ${failedCount} page(s) failed.`, 'warning');
    } else if (combined.length === 0 && !allDoneAreTesseract) {
      setErrorMsg(
        'OCR completed, but no standard numbered MCQ blocks (e.g. "1. ... (A) ... (B) ...") were detected. Review the page preview or try a clearer scan.'
      );
      onAddNotification('No MCQs Detected', 'OCR extracted text, but no numbered MCQs matched the parser.', 'warning');
    } else {
      setErrorMsg(null);
      onAddNotification(
        'Paper Analyzed',
        `Extracted and classified questions via ${providersUsed.join(', ') || engineLabel}.`,
        'completed'
      );
    }
  };

  const handleRetryOcrPages = async (pageNumbers: number[]) => {
    if (ocrPages.length === 0 || pageNumbers.length === 0) return;
    setAnalyzing(true);
    setErrorMsg(null);
    try {
      await runOcrPagesAndAnalyze(ocrPages, sourceFileName || 'Scanned Paper', pageNumbers, null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'OCR retry failed.');
    } finally {
      setAnalyzing(false);
      setProgressMsg('');
    }
  };

  // Primary Step 1 handler: Unified Upload + Automatic Analysis
  const handleAnalyzeUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setStatusNotice(null);
    setOcrPages([]);

    if (paperInputMode === 'files' && paperFiles.length === 0) {
      setErrorMsg('Please upload a question paper (PDF or page images) to continue.');
      return;
    }
    if (paperInputMode === 'paste' && !paperPastedText.trim()) {
      setErrorMsg('Please paste the question paper text first.');
      return;
    }

    setAnalyzing(true);
    setProgressMsg('Archiving question paper...');
    onAddNotification('Paper Analysis Started', paperFiles[0]?.name || 'Pasted question paper', 'processing');

    try {
      // Optional answer key extraction (if provided in Section B)
      const akMeta =
        keyInputMode === 'files' && keyFiles.length > 0
          ? await extractOptionalAnswerKey(keyFiles, '', forceKeyOcr)
          : keyInputMode === 'paste' && keyPastedText.trim()
            ? await extractOptionalAnswerKey([], keyPastedText, false)
            : null;

      if (paperInputMode === 'files') {
        const hasPdf = paperFiles.some((f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'));
        const firstPdfFile = paperFiles.find((f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')) ?? null;
        setSourcePdfBlob(firstPdfFile);
        const nextImgMap: Record<number, { dataUrl: string; base64Data: string; mimeType: string }> = {};

        let allText = '';
        const allImages: Array<{ label: string; image: { mimeType: string; base64Data: string; pageNumber: number } }> = [];
        let totalPages = 0;

        for (const file of paperFiles) {
          if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
            const inspected = await inspectPdfWithPdfJs(file, forcePaperOcr, (msg) => setProgressMsg(msg));
            totalPages += inspected.pageCount;
            if (inspected.isScanned && inspected.pageImages.length > 0) {
              for (const img of inspected.pageImages) {
                nextImgMap[img.pageNumber] = {
                  dataUrl: `data:${img.mimeType};base64,${img.base64Data}`,
                  base64Data: img.base64Data,
                  mimeType: img.mimeType,
                };
                allImages.push({
                  label: paperFiles.length > 1 ? `${file.name} · Page ${img.pageNumber}` : `Page ${img.pageNumber}`,
                  image: img,
                });
              }
            } else {
              allText += `\n${inspected.extractedText}`;
            }
          } else {
            totalPages += 1;
            const img = await fileToBase64(file, totalPages);
            const pNum = img.pageNumber ?? totalPages;
            nextImgMap[pNum] = {
              dataUrl: `data:${img.mimeType};base64,${img.base64Data}`,
              base64Data: img.base64Data,
              mimeType: img.mimeType,
            };
            allImages.push({
              label: `Image ${pNum} (${file.name})`,
              image: { mimeType: img.mimeType, base64Data: img.base64Data, pageNumber: pNum },
            });
          }
        }
        setSourceImageMap(nextImgMap);

        const uploaded = await api.uploadDocuments(paperFiles, 'question_paper', allText.trim(), Math.max(1, totalPages));
        const primaryDoc = uploaded.documents[0];
        setSourceDocumentId(primaryDoc?.id ?? null);
        setSourceFileName(primaryDoc?.fileName ?? paperFiles[0].name);

        if (allImages.length > 0) {
          if (configuredOcrProvider === 'pdfjs') {
            throw new Error(
              'OCR Provider is set to PDF.js Only (native digital PDFs). Switch OCR Provider to Auto, Tesseract.js, or Gemini Vision in Settings to OCR scanned PDFs or images.'
            );
          }
          setImportMethod(hasPdf ? 'scanned_ocr' : 'images_ocr');
          const tasks: OcrPageTask[] = allImages.map((entry, idx) => ({
            pageNumber: entry.image.pageNumber || idx + 1,
            label: entry.label,
            image: entry.image,
            status: 'pending',
            items: [],
          }));
          await runOcrPagesAndAnalyze(tasks, primaryDoc?.fileName ?? paperFiles[0].name, undefined, akMeta);
        } else {
          setImportMethod('pdf_text');
          setExtractionProviderNote('Extracted via PDF.js (Native PDF text)');
          setProgressMsg('Extracting MCQs, options, subjects, and answer mappings...');
          const analysis = await api.analyzePaper({
            rawText: allText.trim(),
            fileName: primaryDoc?.fileName ?? paperFiles[0].name,
            extractionProvider: 'pdfjs',
            answerKeyText: akMeta?.rawText,
            parsedAnswerItems: akMeta?.parsedItems,
          });
          if (analysis.items.length === 0) {
            throw new Error(
              'No numbered MCQ questions were detected in the PDF text. Try enabling Force OCR if the PDF is scanned or uses custom fonts.'
            );
          }
          applyAnalysisResponse(analysis, akMeta);
          setStep(2);
          setClassificationMode('auto_preview');
          setEditingQuestionIndices({});
          setEditingOptionsIndices({});
          onAddNotification(
            'Paper Analyzed Automatically',
            `Extracted ${analysis.items.length} question(s) across ${analysis.subjectBreakdown.length} subject group(s).`,
            'completed'
          );
        }
      } else {
        setImportMethod('paste_text');
        setSourcePdfBlob(null);
        setSourceImageMap({});
        setExtractionProviderNote('Extracted from Pasted Question Paper Text');
        const uploaded = await api.uploadDocuments([], 'question_paper', paperPastedText.trim(), 1);
        const primaryDoc = uploaded.documents[0];
        setSourceDocumentId(primaryDoc?.id ?? null);
        setSourceFileName(primaryDoc?.fileName ?? 'Pasted Question Paper.txt');
        setProgressMsg('Parsing pasted question paper into structured MCQs...');
        const analysis = await api.analyzePaper({
          rawText: paperPastedText.trim(),
          fileName: 'Pasted Question Paper.txt',
          extractionProvider: 'paste',
          answerKeyText: akMeta?.rawText,
          parsedAnswerItems: akMeta?.parsedItems,
        });
        if (analysis.items.length === 0) {
          throw new Error('Could not detect numbered questions from the pasted text. Check numbering (1., Q1., प्रश्न 1.) and options (A-D / क-घ).');
        }
        applyAnalysisResponse(analysis, akMeta);
        setStep(2);
        setClassificationMode('auto_preview');
        setEditingQuestionIndices({});
        setEditingOptionsIndices({});
        onAddNotification(
          'Paper Analyzed Automatically',
          `Extracted ${analysis.items.length} question(s) across ${analysis.subjectBreakdown.length} subject group(s).`,
          'completed'
        );
      }

      await onRefreshAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Paper analysis failed.';
      setErrorMsg(msg);
      onAddNotification('Analysis Failed', msg, 'error');
    } finally {
      setAnalyzing(false);
      setProgressMsg('');
    }
  };

  // Attach or re-run answer key matching directly inside Step 3 (supports deferred answer key uploads!)
  const handleAttachAnswerKeyInStep3 = async () => {
    setErrorMsg(null);
    setStatusNotice(null);
    if (keyInputMode === 'files' && keyFiles.length === 0) {
      setErrorMsg('Select an answer key PDF or image first.');
      return;
    }
    if (keyInputMode === 'paste' && !keyPastedText.trim()) {
      setErrorMsg('Paste answer key entries first (e.g. 1. B, 2. A, 3. क).');
      return;
    }

    setMatchingKey(true);
    try {
      const akMeta =
        keyInputMode === 'files'
          ? await extractOptionalAnswerKey(keyFiles, '', forceKeyOcr)
          : await extractOptionalAnswerKey([], keyPastedText, false);

      if (!akMeta) throw new Error('No answer key input provided.');

      const analysis = await api.analyzePaper({
        extractedQuestions: drafts,
        fileName: paperTitle || sourceFileName || 'Question Paper',
        answerKeyText: akMeta.rawText,
        parsedAnswerItems: akMeta.parsedItems,
      });

      const matchByQ = new Map(
        (analysis.answerMatching?.rows ?? []).map((r) => [r.questionNumber, r])
      );

      setDrafts((prev) =>
        prev.map((d) => {
          const m = matchByQ.get(d.questionNumber);
          if (!m) return d;
          return {
            ...d,
            correctAnswer: m.parsedAnswer,
            rawAnswer: m.rawAnswer,
            answerConflictNote: m.conflictNote,
            answerMatchState: m.status,
            answerStatus: m.parsedAnswer ? 'pending_review' : 'unmatched',
          };
        })
      );

      setAnswerMatchSummary(analysis.answerMatching?.summary ?? null);
      setAnswerKeyDocumentId(akMeta.documentId);
      setAnswerKeyFileName(akMeta.fileName);
      setAnswerKeyRawInput(akMeta.rawText);
      setStatusNotice('Answer key parsed and matched. Review any conflicts or missing entries, then verify answers.');
      await onRefreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Answer key matching failed.');
    } finally {
      setMatchingKey(false);
      setProgressMsg('');
    }
  };

  const updateDraft = (index: number, patch: Partial<ExtractedQuestionDraft>) => {
    setDrafts((prev) =>
      prev.map((item, i) => {
        if (i !== index) return item;
        const next = { ...item, ...patch };
        // Auto-clear resolved missing option/text issues when the user fills them in
        const nextIssues = (next.flaggedIssues ?? []).filter((iss) => {
          if (iss === 'Missing question text' && next.originalText.trim()) return false;
          if (iss === 'Missing Option A' && next.optionA.trim()) return false;
          if (iss === 'Missing Option B' && next.optionB.trim()) return false;
          if (iss === 'Missing Option C' && next.optionC.trim()) return false;
          if (iss === 'Missing Option D' && next.optionD.trim()) return false;
          return true;
        });
        next.flaggedIssues = nextIssues;
        next.extractionStatus = getDraftExtractionStatus(next);
        return next;
      })
    );
  };

  const removeDraft = (index: number) => {
    setDrafts((prev) => prev.filter((_, i) => i !== index));
    setSelectedDraftIndices((prev) => prev.filter((i) => i !== index).map((i) => (i > index ? i - 1 : i)));
  };

  const getOrRenderOriginalPageImage = async (
    targetPage: number
  ): Promise<{ dataUrl: string; base64Data: string; mimeType: string; pageCount: number; actualPage: number } | null> => {
    const cached = sourceImageMap[targetPage];
    if (cached) {
      return {
        ...cached,
        pageCount: Math.max(Object.keys(sourceImageMap).length, targetPage),
        actualPage: targetPage,
      };
    }

    let pdfBlob = sourcePdfBlob;
    if (!pdfBlob && sourceDocumentId) {
      const fetched = await api.fetchDocumentBlob(sourceDocumentId);
      if (fetched.mimeType.includes('pdf')) {
        pdfBlob = fetched.blob;
        setSourcePdfBlob(fetched.blob);
      } else if (fetched.mimeType.startsWith('image/')) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Unable to read source image.'));
          reader.readAsDataURL(fetched.blob);
        });
        const base64Data = dataUrl.includes(',') ? dataUrl.slice(dataUrl.indexOf(',') + 1) : dataUrl;
        const entry = { dataUrl, base64Data, mimeType: fetched.mimeType };
        setSourceImageMap((prev) => ({ ...prev, [targetPage]: entry }));
        return { ...entry, pageCount: 1, actualPage: 1 };
      }
    }

    if (pdfBlob) {
      const rendered = await renderPdfPageToDataUrl(pdfBlob, targetPage, 2.0);
      const entry = { dataUrl: rendered.dataUrl, base64Data: rendered.base64Data, mimeType: 'image/png' };
      setSourceImageMap((prev) => ({ ...prev, [rendered.actualPage]: entry }));
      return {
        ...entry,
        pageCount: rendered.pageCount,
        actualPage: rendered.actualPage,
      };
    }

    return null;
  };

  const handleOpenOriginalPageModal = async (draftIndex: number, requestedPage?: number) => {
    const draft = drafts[draftIndex];
    const pageNum = Math.max(1, requestedPage ?? draft?.pageNumber ?? 1);
    setPagePreviewModal({
      open: true,
      draftIndex,
      pageNumber: pageNum,
      pageCount: Math.max(pageNum, Object.keys(sourceImageMap).length || 1),
      imageUrl: null,
      loading: true,
      error: null,
    });

    try {
      const rendered = await getOrRenderOriginalPageImage(pageNum);
      if (rendered) {
        setPagePreviewModal({
          open: true,
          draftIndex,
          pageNumber: rendered.actualPage,
          pageCount: rendered.pageCount,
          imageUrl: rendered.dataUrl,
          loading: false,
          error: null,
        });
      } else {
        setPagePreviewModal((prev) => ({
          ...prev,
          loading: false,
          imageUrl: null,
          error:
            importMethod === 'paste_text'
              ? 'This paper was imported from pasted text. The exact verbatim source text is shown below for comparison.'
              : 'No original PDF or image file is attached to this paper.',
        }));
      }
    } catch (err) {
      setPagePreviewModal((prev) => ({
        ...prev,
        loading: false,
        error: err instanceof Error ? err.message : 'Unable to render original PDF page.',
      }));
    }
  };

  const handleReprocessQuestion = async (index: number, useGemini = false) => {
    const draft = drafts[index];
    if (!draft) return;
    setReprocessingIndex(index);
    setErrorMsg(null);
    setStatusNotice(null);

    try {
      const pageNum = draft.pageNumber ?? 1;
      let pageImage: { mimeType: string; base64Data: string; pageNumber: number } | null = null;
      if (useGemini || !draft.rawSourceText?.trim()) {
        try {
          const rendered = await getOrRenderOriginalPageImage(pageNum);
          if (rendered) {
            pageImage = {
              mimeType: rendered.mimeType,
              base64Data: rendered.base64Data,
              pageNumber: rendered.actualPage,
            };
          }
        } catch {
          // Proceed with rawSourceText if PDF page render is unavailable
        }
      }

      const rawSource =
        draft.rawSourceText?.trim() ||
        [
          `${draft.questionNumber}. ${draft.originalText}`,
          draft.optionA ? `(A) ${draft.optionA}` : '',
          draft.optionB ? `(B) ${draft.optionB}` : '',
          draft.optionC ? `(C) ${draft.optionC}` : '',
          draft.optionD ? `(D) ${draft.optionD}` : '',
        ]
          .filter(Boolean)
          .join('\n');

      const res = await api.reprocessQuestion({
        rawSourceText: rawSource,
        questionNumber: draft.questionNumber,
        pageNumber: draft.pageNumber ?? null,
        sectionLabel: draft.sectionLabel ?? null,
        pageImage,
        useGemini,
        language: configuredOcrLanguage,
        preprocess: configuredOcrPreprocess,
      });

      updateDraft(index, {
        questionNumber: res.item.questionNumber || draft.questionNumber,
        originalText: res.item.originalText,
        englishTranslation: res.item.englishTranslation ?? draft.englishTranslation,
        optionA: res.item.optionA,
        optionB: res.item.optionB,
        optionC: res.item.optionC,
        optionD: res.item.optionD,
        rawSourceText: res.item.rawSourceText || rawSource,
        extractionProvider: res.provider,
        extractionStatus: res.item.extractionStatus,
        flaggedIssues: res.item.flaggedIssues ?? [],
        // Never auto-verify reprocessed questions
        verificationStatus: res.item.extractionStatus === 'extracted' ? 'pending' : 'needs_review',
      });
      setStatusNotice(
        `Reprocessed Q${draft.questionNumber} via ${formatProviderName(res.provider)}. Review the updated preview below.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `Failed to reprocess Q${draft.questionNumber}.`);
    } finally {
      setReprocessingIndex(null);
    }
  };

  const handleBulkAssignSubject = () => {
    if (selectedDraftIndices.length === 0 || !bulkSubjectName) return;
    const matchedSubj = subjects.find((s) => s.name.toLowerCase() === bulkSubjectName.toLowerCase());
    const matchedChap =
      matchedSubj && bulkChapterName
        ? chapters.find(
            (c) => c.subjectId === matchedSubj.id && c.name.toLowerCase() === bulkChapterName.toLowerCase()
          )
        : null;

    setDrafts((prev) =>
      prev.map((item, idx) =>
        selectedDraftIndices.includes(idx)
          ? {
              ...item,
              detectedSubject: bulkSubjectName,
              subjectId: matchedSubj?.id ?? null,
              detectedChapter: bulkSubjectName === 'Unclassified' ? null : bulkChapterName || null,
              chapterId: matchedChap?.id ?? null,
              classificationStatus: bulkSubjectName === 'Unclassified' ? 'unclassified' : 'manual',
            }
          : item
      )
    );
    setSelectedDraftIndices([]);
    setStatusNotice(`Assigned ${selectedDraftIndices.length} question(s) to "${bulkSubjectName}".`);
  };

  const handleCreateTaxonomy = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingTax(true);
    try {
      if (newSubjectName.trim()) {
        await api.createSubject({ name: newSubjectName.trim() });
        setNewSubjectName('');
      }
      if (newChapterSubjectId && newChapterName.trim()) {
        await api.createChapter({ subjectId: newChapterSubjectId, name: newChapterName.trim() });
        setNewChapterName('');
      }
      await onRefreshAll();
      setCreateTaxModalOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create subject or chapter.');
    } finally {
      setCreatingTax(false);
    }
  };

  const handleSaveWorkflow = async (mode: 'draft' | 'continue' | 'publish') => {
    setErrorMsg(null);
    setStatusNotice(null);

    if (!paperTitle.trim()) {
      setErrorMsg('Please provide a paper title before saving.');
      return;
    }
    if (drafts.length === 0) {
      setErrorMsg('At least one question is required to save.');
      return;
    }
    if (mode === 'publish' && !readiness.canPublish) {
      setErrorMsg(
        `Cannot publish yet: ${readiness.total - readiness.verifiedQuestions} question(s) and ${
          readiness.total - readiness.verifiedAnswers
        } answer(s) still require manual verification.`
      );
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: paperTitle.trim(),
        examName: '',
        year: detectedYear.trim() || null,
        language: detectedLanguage || 'English',
        totalQuestionsExpected: drafts.length,
        sourceDocumentId,
        answerKeyDocumentId,
        answerKeyRawInput,
        answerKeyMappings: drafts.map((d) => ({
          questionNumber: d.questionNumber,
          answer: d.correctAnswer ?? null,
          rawAnswer: d.rawAnswer ?? d.correctAnswer ?? '',
          status: (d.answerStatus ?? (d.correctAnswer ? 'pending_review' : 'unmatched')) as AnswerStatus,
          conflictNote: d.answerConflictNote ?? null,
        })),
        answerMatchSummary: answerMatchSummary
          ? {
              ...answerMatchSummary,
              matchedCount: liveAnswerStats.matched,
              missingCount: liveAnswerStats.missing,
              duplicateCount: liveAnswerStats.duplicate,
              conflictingCount: liveAnswerStats.conflicting,
              unrecognizedCount: liveAnswerStats.unrecognized,
            }
          : {
              totalQuestions: drafts.length,
              totalKeyEntries: liveAnswerStats.matched,
              matchedCount: liveAnswerStats.matched,
              missingCount: liveAnswerStats.missing,
              extraCount: liveAnswerStats.extra,
              duplicateCount: liveAnswerStats.duplicate,
              conflictingCount: liveAnswerStats.conflicting,
              unrecognizedCount: liveAnswerStats.unrecognized,
            },
        importMethod,
        questions: drafts,
        publishQuiz: mode === 'publish',
        quizConfig:
          mode === 'publish'
            ? {
                title: paperTitle.trim(),
                durationMinutes: Math.max(1, quizDuration),
                positiveMarks: quizPosMarks,
                negativeMarks: quizNegMarks,
                orderMode: 'sequential' as const,
                mode: 'exam' as const,
              }
            : undefined,
      };

      const res = activePaperId
        ? await api.updatePaperWorkflow(activePaperId, payload)
        : await api.importPaper(payload);

      setActivePaperId(res.paperId);
      await onRefreshAll();

      if (mode === 'publish') {
        onAddNotification(
          'Paper Verified & Published',
          `"${paperTitle.trim()}" (${res.importedCount} questions) is now live in Question Zone.`,
          'completed'
        );
        onClearEditingPaper?.();
        onSavedNavigate('import-history');
      } else if (mode === 'draft') {
        onAddNotification(
          'Draft Saved',
          `"${paperTitle.trim()}" saved as draft (${res.importedCount} questions). You can upload or verify its answer key anytime from Import History.`,
          'completed'
        );
        onClearEditingPaper?.();
        onSavedNavigate('import-history');
      } else {
        // Save and Continue Editing — refresh IDs from server so subsequent saves update cleanly
        const refreshed = await api.getPaperDetail(res.paperId);
        setDrafts((prev) =>
          prev.map((d) => {
            const match = refreshed.questions.find((rq) => rq.questionNumber === d.questionNumber);
            return match ? { ...d, id: match.id, subjectId: match.subjectId, chapterId: match.chapterId } : d;
          })
        );
        setStatusNotice(`Saved "${paperTitle.trim()}" (${res.importedCount} questions). You can continue editing below.`);
        onAddNotification('Progress Saved', `"${paperTitle.trim()}" updated.`, 'completed');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save question paper.');
    } finally {
      setSaving(false);
    }
  };

  if (loadingExisting) {
    return (
      <Card className="p-10 text-center text-sm text-[#64748B] dark:text-slate-400">
        Loading paper details and saved questions...
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Top-Level Entry Mode Tabs */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-white">
            {activePaperId
              ? `Review & Edit Paper: ${paperTitle || 'Draft'}`
              : entryMode === 'paste'
                ? 'Add Questions'
                : 'Upload Question Paper'}
          </h1>
          <p className="text-sm text-[#64748B] dark:text-slate-400 mt-1">
            {entryMode === 'paste'
              ? 'Select an exam and subject, paste your questions, and pick the correct answer directly on each card.'
              : 'Upload your question paper and optional answer key together. Subjects, chapters, and question metadata are detected automatically.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Two Clearly Visible Entry Mode Tabs */}
          <div
            role="tablist"
            aria-label="Question entry mode"
            className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/90 rounded-xl border border-slate-200/80 dark:border-slate-700"
          >
            <button
              type="button"
              role="tab"
              aria-selected={entryMode === 'upload'}
              data-testid="entry-tab-upload"
              onClick={() => setEntryMode('upload')}
              className={`min-h-[40px] px-4 py-2 rounded-lg text-sm font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                entryMode === 'upload'
                  ? 'bg-white dark:bg-slate-900 text-[#2563EB] dark:text-blue-400 shadow-xs'
                  : 'text-[#64748B] dark:text-slate-400 hover:text-[#0F172A] dark:hover:text-white'
              }`}
            >
              <FileUp className="w-4 h-4 shrink-0" />
              Upload Paper
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={entryMode === 'paste'}
              data-testid="entry-tab-paste"
              onClick={() => setEntryMode('paste')}
              className={`min-h-[40px] px-4 py-2 rounded-lg text-sm font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                entryMode === 'paste'
                  ? 'bg-white dark:bg-slate-900 text-[#2563EB] dark:text-blue-400 shadow-xs'
                  : 'text-[#64748B] dark:text-slate-400 hover:text-[#0F172A] dark:hover:text-white'
              }`}
            >
              <ClipboardPaste className="w-4 h-4 shrink-0" />
              Paste Questions
            </button>
          </div>

          {onOpenGoogleDocsSync && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="upload-import-google-docs"
              onClick={onOpenGoogleDocsSync}
            >
              <CloudDownload className="w-3.5 h-3.5" />
              Import from Google Docs
            </Button>
          )}

          {entryMode === 'upload' && (activePaperId || drafts.length > 0) && (
            <Button type="button" variant="secondary" size="sm" onClick={resetWorkflow}>
              Start New Upload
            </Button>
          )}
        </div>
      </div>

      {entryMode === 'paste' ? (
        <ManualQuestionEntry
          subjects={subjects}
          chapters={chapters}
          initialDetail={manualEditDetail}
          onClearEditingPaper={() => {
            setManualEditDetail(null);
            setActivePaperId(null);
            onClearEditingPaper?.();
          }}
          onRefreshAll={onRefreshAll}
          onAddNotification={onAddNotification}
          onSavedNavigate={onSavedNavigate}
        />
      ) : (
        <>
          {/* 4-Step Progress Bar */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        {(
          [
            [1, '1. Upload & Analyze'],
            [2, '2. Classification Review'],
            [3, '3. Answer Key Matching'],
            [4, '4. Final Review & Save'],
          ] as const
        ).map(([stepNum, label]) => {
          const isCurrent = step === stepNum;
          const isAccessible = stepNum === 1 || drafts.length > 0;
          return (
            <button
              key={stepNum}
              type="button"
              disabled={!isAccessible}
              onClick={() => isAccessible && setStep(stepNum)}
              className={`px-3.5 py-2.5 rounded-xl border text-left text-xs font-semibold transition-colors ${
                isCurrent
                  ? 'border-[#2563EB] bg-blue-50/70 dark:bg-blue-950/50 text-[#2563EB] dark:text-blue-400'
                  : isAccessible
                    ? 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-slate-300 cursor-pointer'
                    : 'border-slate-200/60 dark:border-slate-800/60 bg-slate-50 dark:bg-slate-900/40 text-slate-400 cursor-not-allowed'
              }`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {errorMsg && (
        <div className="text-xs text-[#DC2626] dark:text-red-400 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-xl px-4 py-3 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusNotice && (
        <div className="text-xs text-[#16A34A] dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 rounded-xl px-4 py-3 flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{statusNotice}</span>
        </div>
      )}

      {/* STEP 1: UNIFIED TWO-SECTION UPLOAD (NO UPFRONT METADATA FORM) */}
      {step === 1 && (
        <form onSubmit={handleAnalyzeUpload} className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Section A: Upload Question Paper (Required) */}
            <Card className="p-5 sm:p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-[#0F172A] dark:text-white flex items-center gap-2">
                    <FileText className="w-4 h-4 text-[#2563EB]" />
                    Upload Question Paper
                  </h2>
                  <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
                    Required · Native PDF, scanned PDF, or multi-page images
                  </p>
                </div>
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg shrink-0">
                  <button
                    type="button"
                    data-testid="paper-mode-files-btn"
                    onClick={() => setPaperInputMode('files')}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap ${
                      paperInputMode === 'files'
                        ? 'bg-white dark:bg-slate-900 text-[#0F172A] dark:text-white shadow-2xs'
                        : 'text-[#64748B] dark:text-slate-400'
                    }`}
                  >
                    PDF / Images
                  </button>
                  <button
                    type="button"
                    data-testid="paper-mode-paste-btn"
                    onClick={() => setPaperInputMode('paste')}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap ${
                      paperInputMode === 'paste'
                        ? 'bg-white dark:bg-slate-900 text-[#0F172A] dark:text-white shadow-2xs'
                        : 'text-[#64748B] dark:text-slate-400'
                    }`}
                  >
                    Paste Question Paper Text
                  </button>
                </div>
              </div>

              {paperInputMode === 'files' ? (
                <div className="space-y-3">
                  <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-200 dark:border-slate-700 rounded-xl p-7 text-center hover:border-[#2563EB] transition-colors cursor-pointer bg-slate-50/50 dark:bg-slate-950/30">
                    <FileUp className="w-7 h-7 text-[#2563EB] mb-2" />
                    <span className="text-sm font-medium text-[#0F172A] dark:text-white">
                      Drop or select Question Paper PDF / Images
                    </span>
                    <span className="text-xs text-[#64748B] dark:text-slate-400 mt-1">
                      Automatically extracts questions and A/B/C/D or क/ख/ग/घ options from text PDFs, two-column PDFs, scanned PDFs, and images.
                    </span>
                    <input
                      data-testid="upload-paper-file-input"
                      type="file"
                      accept="application/pdf,image/png,image/jpeg,image/webp"
                      multiple
                      className="hidden"
                      onChange={(e) => setPaperFiles(Array.from(e.target.files ?? []))}
                    />
                  </label>

                  {paperFiles.length > 0 && (
                    <div className="text-xs text-slate-700 dark:text-slate-300 bg-blue-50/60 dark:bg-blue-950/30 border border-blue-200/80 dark:border-blue-900 rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-2">
                      <span className="truncate">
                        {paperFiles.length} file(s): {paperFiles.map((f) => f.name).join(', ')}
                      </span>
                      <button
                        type="button"
                        onClick={() => setPaperFiles([])}
                        className="text-slate-500 hover:text-red-600 shrink-0 cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                  )}

                  <label className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={forcePaperOcr}
                      onChange={(e) => setForcePaperOcr(e.target.checked)}
                      className="mt-0.5 shrink-0"
                    />
                    <span>
                      Force OCR on PDF pages using configured provider ({formatProviderName(configuredOcrProvider)} · {configuredOcrLanguage})
                    </span>
                  </label>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <p className="text-xs text-[#64748B] dark:text-slate-400">
                    Paste an entire question paper below (no PDF upload required). Supports <span className="font-mono">1.</span>, <span className="font-mono">Q1.</span>, <span className="font-mono">Question 1:</span>, <span className="font-mono">प्रश्न 1.</span>, <span className="font-mono">प्रश्न संख्या 1.</span> and options <span className="font-mono">(A)-(D)</span>, <span className="font-mono">A.-D.</span>, <span className="font-mono">A)-D)</span>, <span className="font-mono">(क)-(घ)</span>, <span className="font-mono">(१)-(४)</span>.
                  </p>
                  <Textarea
                    data-testid="upload-paper-paste-textarea"
                    rows={10}
                    value={paperPastedText}
                    onChange={(e) => setPaperPastedText(e.target.value)}
                    placeholder={`Paste your full question paper here (English, Hindi, or Bilingual):\n\nSECTION A: PHYSICS\n1. What is the SI unit of electric resistance?\n(A) Volt  (B) Ampere  (C) Ohm  (D) Watt\n\nप्रश्न 2. भारत की राजधानी क्या है?\n(क) मुंबई\n(ख) नई दिल्ली\n(ग) कोलकाता\n(घ) चेन्नई`}
                    className="font-mono text-xs leading-relaxed devanagari-prose"
                  />
                </div>
              )}
            </Card>

            {/* Section B: Upload Its Answer Key (Optional at initial upload) */}
            <Card className="p-5 sm:p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-[#0F172A] dark:text-white flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-[#2563EB]" />
                    Upload Its Answer Key
                  </h2>
                  <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
                    Optional now · Required before publishing · Matched automatically to this paper
                  </p>
                </div>
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
                  {(
                    [
                      ['files', 'File'],
                      ['paste', 'Paste'],
                      ['none', 'Later'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setKeyInputMode(id)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                        keyInputMode === id
                          ? 'bg-white dark:bg-slate-900 text-[#0F172A] dark:text-white shadow-2xs'
                          : 'text-[#64748B] dark:text-slate-400'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {keyInputMode === 'files' && (
                <div className="space-y-3">
                  <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-200 dark:border-slate-700 rounded-xl p-7 text-center hover:border-[#2563EB] transition-colors cursor-pointer bg-slate-50/50 dark:bg-slate-950/30">
                    <ImageIcon className="w-7 h-7 text-slate-400 mb-2" />
                    <span className="text-sm font-medium text-[#0F172A] dark:text-white">
                      Select Answer Key PDF or Image (Optional)
                    </span>
                    <span className="text-xs text-[#64748B] dark:text-slate-400 mt-1">
                      Leave empty to save as Draft now and upload or enter answers later.
                    </span>
                    <input
                      data-testid="upload-key-file-input"
                      type="file"
                      accept="application/pdf,image/png,image/jpeg,image/webp"
                      multiple
                      className="hidden"
                      onChange={(e) => setKeyFiles(Array.from(e.target.files ?? []))}
                    />
                  </label>

                  {keyFiles.length > 0 && (
                    <div className="text-xs text-slate-700 dark:text-slate-300 bg-blue-50/60 dark:bg-blue-950/30 border border-blue-200/80 dark:border-blue-900 rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-2">
                      <span className="truncate">
                        {keyFiles.length} file(s): {keyFiles.map((f) => f.name).join(', ')}
                      </span>
                      <button
                        type="button"
                        onClick={() => setKeyFiles([])}
                        className="text-slate-500 hover:text-red-600 shrink-0 cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                  )}

                  <label className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={forceKeyOcr}
                      onChange={(e) => setForceKeyOcr(e.target.checked)}
                      className="mt-0.5 shrink-0"
                    />
                    <span>Force OCR on scanned answer key PDF ({formatProviderName(configuredOcrProvider)})</span>
                  </label>
                </div>
              )}

              {keyInputMode === 'paste' && (
                <Textarea
                  data-testid="upload-key-paste-textarea"
                  rows={9}
                  value={keyPastedText}
                  onChange={(e) => setKeyPastedText(e.target.value)}
                  placeholder={`Paste answer key entries in English or Hindi:\n\n1. C\n2. B\n3. क\n4. (D)`}
                  className="font-mono text-xs leading-relaxed"
                />
              )}

              {keyInputMode === 'none' && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/30 p-6 text-center space-y-1.5">
                  <p className="text-sm font-medium text-[#0F172A] dark:text-white">
                    Upload Answer Key Later
                  </p>
                  <p className="text-xs text-[#64748B] dark:text-slate-400">
                    You can inspect extracted questions, save the paper as a Draft, and attach its answer key or enter answers manually anytime from Import History.
                  </p>
                </div>
              )}
            </Card>
          </div>

          <Card className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="text-xs text-[#64748B] dark:text-slate-400">
              {progressMsg ||
                `Active OCR: ${formatProviderName(configuredOcrProvider)} · Language: ${configuredOcrLanguage} · Automatic analysis extracts numbered questions, detects subjects & chapters, and matches any uploaded answer key.`}
            </div>
            <Button
              type="submit"
              variant="primary"
              disabled={analyzing}
              data-testid="analyze-paper-btn"
              className="w-full sm:w-auto shrink-0"
            >
              <Sparkles className="w-4 h-4" />
              {analyzing ? 'Analyzing Paper...' : 'Analyze Paper & Detect Subjects'}
            </Button>
          </Card>
        </form>
      )}

      {/* Per-page OCR Status & Failed Page Retry Panel (Preserved) */}
      {ocrPages.length > 0 && (
        <Card className="p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">
                OCR Page Progress ({ocrPages.filter((p) => p.status === 'done').length}/{ocrPages.length} completed)
              </h3>
              <p className="text-xs text-[#64748B] dark:text-slate-400">
                Failed pages can be retried individually without losing extracted questions.
              </p>
            </div>
            {failedPagesCount > 0 && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={analyzing}
                onClick={() => handleRetryOcrPages(ocrPages.filter((p) => p.status === 'failed').map((p) => p.pageNumber))}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry Failed Pages ({failedPagesCount})
              </Button>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {ocrPages.map((p) => (
              <div
                key={p.pageNumber}
                className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 flex items-start justify-between gap-2 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="font-medium text-[#0F172A] dark:text-white truncate">{p.label}</p>
                  {p.status === 'done' && (
                    <>
                      <p className="text-[#16A34A] tabular-nums">
                        {p.items.length} question(s) · {formatProviderName(p.provider)}
                        {p.confidence !== null && p.confidence !== undefined ? ` · ${p.confidence}%` : ''}
                      </p>
                      {p.lowConfidence && (
                        <p className="text-amber-700 dark:text-amber-400">
                          Low OCR confidence — verify extracted text manually
                        </p>
                      )}
                      {p.warnings && p.warnings.length > 0 && !p.lowConfidence && (
                        <p className="text-amber-700 dark:text-amber-400 break-words">{p.warnings[0]}</p>
                      )}
                    </>
                  )}
                  {p.status === 'processing' && <p className="text-[#2563EB]">Running OCR...</p>}
                  {p.status === 'pending' && <p className="text-[#64748B]">Queued</p>}
                  {p.status === 'failed' && <p className="text-[#DC2626] break-words">{p.error}</p>}
                </div>
                {p.status === 'failed' && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={analyzing}
                    onClick={() => handleRetryOcrPages([p.pageNumber])}
                  >
                    Retry
                  </Button>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* STEP 2: SUBJECT & CHAPTER CLASSIFICATION REVIEW */}
      {step === 2 && drafts.length > 0 && (
        <div className="space-y-5">
          {/* Detected Paper Info Strip + Explicit Mode Choice */}
          <Card className="p-5 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
              <div className="md:col-span-6">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Detected Paper Title
                </label>
                <Input
                  value={paperTitle}
                  onChange={(e) => setPaperTitle(e.target.value)}
                  placeholder="Paper title..."
                />
              </div>
              <div className="md:col-span-3">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Detected Language
                </label>
                <Select value={detectedLanguage} onChange={(e) => setDetectedLanguage(e.target.value)}>
                  <option value="English">English</option>
                  <option value="Hindi">Hindi</option>
                  <option value="Bilingual (Hindi + English)">Bilingual (Hindi + English)</option>
                </Select>
              </div>
              <div className="md:col-span-3">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Year (Optional)
                </label>
                <Input
                  value={detectedYear}
                  onChange={(e) => setDetectedYear(e.target.value)}
                  placeholder="Auto or enter year"
                />
              </div>
            </div>

            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div>
                <h2 className="text-sm font-semibold text-[#0F172A] dark:text-white flex items-center gap-2">
                  <Layers className="w-4 h-4 text-[#2563EB]" />
                  Automatic Subject & Chapter Classification ({drafts.length} Questions)
                </h2>
                <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5 tabular-nums">
                  {subjectBreakdown.filter((s) => s.subjectName !== 'Unclassified').length} detected subject(s) ·{' '}
                  {readiness.unclassifiedCount} unclassified · {duplicateCount} possible duplicate(s)
                  {extractionProviderNote ? ` · ${extractionProviderNote}` : ''}
                  {usedAiClassification ? ' · Gemini-assisted' : ''}
                </p>
              </div>

              {/* Two Clear Workflow Choices */}
              <div className="flex flex-wrap items-center gap-2.5">
                <Button
                  type="button"
                  variant={classificationMode === 'manual_edit' ? 'primary' : 'secondary'}
                  size="sm"
                  data-testid="review-edit-manually-btn"
                  onClick={() => setClassificationMode('manual_edit')}
                >
                  Review / Edit Manually
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  data-testid="accept-auto-classification-btn"
                  onClick={() => {
                    setStatusNotice('Automatic subject classification accepted.');
                    setStep(3);
                  }}
                >
                  <CheckCircle2 className="w-4 h-4" />
                  Accept Automatic Classification
                </Button>
              </div>
            </div>

            {/* Extraction Status Filter Bar */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter by extraction status">
                {(
                  [
                    ['all', `All MCQs (${drafts.length})`],
                    ['extracted', `Successfully Extracted (${extractionStatusCounts.extracted})`],
                    ['needs_review', `Needs Review (${extractionStatusCounts.needs_review})`],
                    ['incomplete', `Incomplete (${extractionStatusCounts.incomplete})`],
                    ['duplicate', `Duplicate (${extractionStatusCounts.duplicate})`],
                  ] as const
                ).map(([stKey, label]) => (
                  <button
                    key={stKey}
                    type="button"
                    data-testid={`extraction-filter-${stKey}`}
                    onClick={() => setExtractionStatusFilter(stKey)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                      extractionStatusFilter === stKey
                        ? 'border-[#2563EB] bg-blue-50 dark:bg-blue-950/50 text-[#2563EB] dark:text-blue-400'
                        : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="text-xs text-[#64748B] dark:text-slate-400">
                Drafts can be saved even with incomplete questions. Only genuinely unclear items need editing.
              </span>
            </div>

            {/* Subject-wise group filter tabs */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSubjectFilterTab('all')}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                  subjectFilterTab === 'all'
                    ? 'border-[#2563EB] bg-blue-50 dark:bg-blue-950/50 text-[#2563EB] dark:text-blue-400'
                    : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                All Subjects ({drafts.length})
              </button>
              {subjectBreakdown.map((sb) => (
                <button
                  key={sb.subjectName}
                  type="button"
                  onClick={() => setSubjectFilterTab(sb.subjectName)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                    subjectFilterTab === sb.subjectName
                      ? 'border-[#2563EB] bg-blue-50 dark:bg-blue-950/50 text-[#2563EB] dark:text-blue-400'
                      : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {sb.subjectName} ({sb.count})
                </button>
              ))}
            </div>
          </Card>

          {/* Manual Bulk Classification & Quick Tools */}
          <Card className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer mr-1">
                <input
                  type="checkbox"
                  checked={
                    visibleDrafts.length > 0 &&
                    visibleDrafts.every(({ index }) => selectedDraftIndices.includes(index))
                  }
                  onChange={(e) => {
                    if (e.target.checked) {
                      setSelectedDraftIndices(visibleDrafts.map(({ index }) => index));
                    } else {
                      setSelectedDraftIndices([]);
                    }
                  }}
                />
                Select visible ({selectedDraftIndices.length})
              </label>

              {selectedDraftIndices.length > 0 && (
                <>
                  <Select
                    className="w-44 h-8 text-xs"
                    value={bulkSubjectName}
                    onChange={(e) => {
                      setBulkSubjectName(e.target.value);
                      setBulkChapterName('');
                    }}
                  >
                    <option value="">Assign Subject...</option>
                    {availableSubjectNames.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </Select>
                  <Input
                    className="w-40 h-8 text-xs"
                    value={bulkChapterName}
                    onChange={(e) => setBulkChapterName(e.target.value)}
                    placeholder="Optional chapter..."
                  />
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={!bulkSubjectName}
                    onClick={handleBulkAssignSubject}
                  >
                    Apply to {selectedDraftIndices.length}
                  </Button>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={() => setCreateTaxModalOpen(true)}>
                <Plus className="w-3.5 h-3.5" />
                New Subject / Chapter
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="mark-all-questions-verified-btn"
                onClick={() =>
                  setDrafts((prev) =>
                    prev.map((d) =>
                      d.originalText.trim() && d.optionA.trim() && d.optionB.trim() && d.optionC.trim() && d.optionD.trim()
                        ? { ...d, verificationStatus: 'verified', flaggedIssues: [] }
                        : d
                    )
                  )
                }
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Mark Complete Questions Verified
              </Button>
            </div>
          </Card>

          {/* Redesigned Extracted MCQ Preview List */}
          <div className="space-y-3.5">
            {visibleDrafts.length === 0 && (
              <Card className="p-8 text-center text-sm text-[#64748B] dark:text-slate-400">
                No extracted questions match the selected subject and extraction status filters.
              </Card>
            )}

            {visibleDrafts.map(({ item: q, index }) => {
              const subjName = q.detectedSubject || 'Unclassified';
              const matchingChapters = chaptersForSubjectName(subjName);
              const exStatus = getDraftExtractionStatus(q);
              const exMeta = formatExtractionStatusMeta(exStatus);
              const isEditingQ = Boolean(editingQuestionIndices[index]);
              const isEditingOpts = Boolean(editingOptionsIndices[index]);
              const isReprocessing = reprocessingIndex === index;

              return (
                <Card key={q.id ?? `draft-${index}`} data-testid={`mcq-preview-card-${q.questionNumber}`} className="p-5 space-y-4">
                  {/* Top Bar: Question Title, Quiet Unboxed Metadata, Extraction Status, Subject/Chapter Controls */}
                  <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <input
                        type="checkbox"
                        checked={selectedDraftIndices.includes(index)}
                        onChange={(e) => {
                          setSelectedDraftIndices((prev) =>
                            e.target.checked ? [...prev, index] : prev.filter((i) => i !== index)
                          );
                        }}
                      />
                      <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white tabular-nums">
                        Question {q.questionNumber}
                      </h3>
                      <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                      <StatusText tone={exMeta.tone} label={exMeta.label} />
                      {typeof q.pageNumber === 'number' && q.pageNumber > 0 && (
                        <>
                          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                          <span className="text-xs text-[#64748B] dark:text-slate-400 tabular-nums">
                            Page {q.pageNumber}
                          </span>
                        </>
                      )}
                      {q.sectionLabel && (
                        <>
                          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                          <span className="text-xs text-[#64748B] dark:text-slate-400">{q.sectionLabel}</span>
                        </>
                      )}
                      <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                      <span className="text-xs text-[#64748B] dark:text-slate-400">
                        {formatProviderName(q.extractionProvider)}
                      </span>
                      <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                      <span className="text-xs text-[#64748B] dark:text-slate-400">
                        {q.language || detectedLanguage}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {/* Subject Selector */}
                      <Select
                        aria-label={`Subject for Q${q.questionNumber}`}
                        className="w-36 h-8 text-xs"
                        value={subjName}
                        onChange={(e) => {
                          const nextSubj = e.target.value;
                          const dbSubj = subjects.find((s) => s.name.toLowerCase() === nextSubj.toLowerCase());
                          updateDraft(index, {
                            detectedSubject: nextSubj,
                            subjectId: dbSubj?.id ?? null,
                            detectedChapter: nextSubj === 'Unclassified' ? null : q.detectedChapter ?? null,
                            chapterId: null,
                            classificationStatus: nextSubj === 'Unclassified' ? 'unclassified' : 'manual',
                          });
                        }}
                      >
                        {availableSubjectNames.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </Select>

                      {/* Chapter Selector / Input */}
                      {matchingChapters.length > 0 ? (
                        <Select
                          aria-label={`Chapter for Q${q.questionNumber}`}
                          className="w-40 h-8 text-xs"
                          value={q.detectedChapter ?? ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            const dbChap = matchingChapters.find((c) => c.name === val);
                            updateDraft(index, {
                              detectedChapter: val || null,
                              chapterId: dbChap?.id ?? null,
                              classificationStatus: subjName === 'Unclassified' ? 'unclassified' : 'manual',
                            });
                          }}
                        >
                          <option value="">Unclassified chapter</option>
                          {q.detectedChapter && !matchingChapters.some((c) => c.name === q.detectedChapter) && (
                            <option value={q.detectedChapter}>{q.detectedChapter}</option>
                          )}
                          {matchingChapters.map((c) => (
                            <option key={c.id} value={c.name}>
                              {c.name}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        <Input
                          aria-label={`Chapter for Q${q.questionNumber}`}
                          className="w-40 h-8 text-xs"
                          value={q.detectedChapter ?? ''}
                          disabled={subjName === 'Unclassified'}
                          onChange={(e) =>
                            updateDraft(index, {
                              detectedChapter: e.target.value || null,
                              chapterId: null,
                              classificationStatus: subjName === 'Unclassified' ? 'unclassified' : 'manual',
                            })
                          }
                          placeholder="Chapter (Optional)"
                        />
                      )}

                      <Select
                        aria-label={`Verification status for Q${q.questionNumber}`}
                        className="w-32 h-8 text-xs"
                        value={q.verificationStatus}
                        onChange={(e) =>
                          updateDraft(index, { verificationStatus: e.target.value as VerificationStatus })
                        }
                      >
                        <option value="pending">Pending</option>
                        <option value="needs_review">Needs Review</option>
                        <option value="verified">Verified</option>
                      </Select>
                    </div>
                  </div>

                  {/* Flagged Issues Callout (Only when genuinely incomplete, duplicate, or uncertain) */}
                  {q.flaggedIssues.length > 0 && (
                    <div className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-lg px-3.5 py-2.5">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{q.flaggedIssues.join(' · ')}</span>
                    </div>
                  )}

                  {/* Question Statement Preview or Inline Editor */}
                  <div className="space-y-3">
                    {isEditingQ ? (
                      <div className="space-y-2">
                        <div className="flex items-center gap-2">
                          <label className="text-xs font-medium text-slate-600 dark:text-slate-400">
                            Question #
                          </label>
                          <Input
                            type="number"
                            min={1}
                            className="w-20 h-8 text-xs tabular-nums"
                            value={q.questionNumber}
                            onChange={(e) =>
                              updateDraft(index, { questionNumber: Math.max(1, Number(e.target.value) || 1) })
                            }
                          />
                        </div>
                        <Textarea
                          data-testid={`edit-question-textarea-${q.questionNumber}`}
                          rows={3}
                          value={q.originalText}
                          onChange={(e) => updateDraft(index, { originalText: e.target.value })}
                          placeholder="Enter question statement..."
                          className="devanagari-prose text-sm leading-relaxed"
                        />
                      </div>
                    ) : (
                      <div className="text-[15px] text-[#0F172A] dark:text-slate-100 leading-relaxed whitespace-pre-wrap devanagari-prose">
                        {q.originalText || (
                          <span className="text-red-600 dark:text-red-400 italic text-xs">
                            Question text missing in source — click Edit Question or Reprocess Question.
                          </span>
                        )}
                      </div>
                    )}

                    {/* Clean A. / B. / C. / D. Option Preview or Inline Option Editor */}
                    {isEditingOpts ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                        {(
                          [
                            ['optionA', 'A'],
                            ['optionB', 'B'],
                            ['optionC', 'C'],
                            ['optionD', 'D'],
                          ] as const
                        ).map(([field, letter]) => (
                          <div key={field} className="flex items-start gap-2">
                            <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 mt-2.5 w-5 shrink-0">
                              {letter}.
                            </span>
                            <Input
                              data-testid={`edit-option-${letter}-${q.questionNumber}`}
                              value={q[field]}
                              onChange={(e) => updateDraft(index, { [field]: e.target.value })}
                              placeholder={`Option ${letter} (leave empty if genuinely missing in source)`}
                              className="h-9 text-xs devanagari-prose"
                            />
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="space-y-1.5 pl-0.5 pt-1">
                        {(
                          [
                            ['A', q.optionA],
                            ['B', q.optionB],
                            ['C', q.optionC],
                            ['D', q.optionD],
                          ] as const
                        ).map(([letter, val]) => (
                          <div
                            key={letter}
                            data-testid={`preview-option-${letter}-${q.questionNumber}`}
                            className={`flex items-start gap-2.5 text-sm leading-relaxed devanagari-prose rounded-lg px-2.5 py-1.5 ${
                              val
                                ? 'text-[#0F172A] dark:text-slate-200 bg-slate-50/70 dark:bg-slate-950/30'
                                : 'text-amber-800 dark:text-amber-300 bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/70 dark:border-amber-900/50'
                            }`}
                          >
                            <span className="font-semibold text-[#2563EB] dark:text-blue-400 shrink-0 w-5">
                              {letter}.
                            </span>
                            <span className="whitespace-pre-wrap flex-1">
                              {val || 'Missing in source (click Edit Option or Reprocess if present on page)'}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Per-Question Action Bar: Edit Question, Edit Option, Reprocess Question, View Original PDF Page, Delete Question */}
                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant={isEditingQ ? 'primary' : 'secondary'}
                        size="sm"
                        data-testid={`edit-question-btn-${q.questionNumber}`}
                        onClick={() =>
                          setEditingQuestionIndices((prev) => ({ ...prev, [index]: !prev[index] }))
                        }
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        {isEditingQ ? 'Done Editing Question' : 'Edit Question'}
                      </Button>

                      <Button
                        type="button"
                        variant={isEditingOpts ? 'primary' : 'secondary'}
                        size="sm"
                        data-testid={`edit-option-btn-${q.questionNumber}`}
                        onClick={() =>
                          setEditingOptionsIndices((prev) => ({ ...prev, [index]: !prev[index] }))
                        }
                      >
                        <ListChecks className="w-3.5 h-3.5" />
                        {isEditingOpts ? 'Done Editing Options' : 'Edit Option'}
                      </Button>

                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={isReprocessing}
                        data-testid={`reprocess-question-btn-${q.questionNumber}`}
                        onClick={() => handleReprocessQuestion(index, false)}
                      >
                        <RotateCcw className={`w-3.5 h-3.5 ${isReprocessing ? 'animate-spin' : ''}`} />
                        {isReprocessing ? 'Reprocessing...' : 'Reprocess Question'}
                      </Button>

                      {exStatus !== 'extracted' && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={isReprocessing}
                          onClick={() => handleReprocessQuestion(index, true)}
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          AI Assist Extract
                        </Button>
                      )}

                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        data-testid={`view-source-page-btn-${q.questionNumber}`}
                        onClick={() => handleOpenOriginalPageModal(index, q.pageNumber ?? 1)}
                      >
                        <Eye className="w-3.5 h-3.5" />
                        View Original PDF Page
                      </Button>
                    </div>

                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid={`delete-question-btn-${q.questionNumber}`}
                      onClick={() => removeDraft(index)}
                      className="text-slate-500 hover:text-[#DC2626]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete Question
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>

          <div className="flex items-center justify-between pt-2">
            <Button type="button" variant="secondary" onClick={() => setStep(1)}>
              <ArrowLeft className="w-4 h-4" />
              Back to Upload
            </Button>
            <Button type="button" variant="primary" onClick={() => setStep(3)}>
              Continue to Answer Key Matching
              <ArrowRight className="w-4 h-4" />
            </Button>
          </div>
        </div>
      )}

      {/* STEP 3: ANSWER KEY MATCHING & MANUAL VERIFICATION */}
      {step === 3 && drafts.length > 0 && (
        <div className="space-y-5">
          {/* Upload / Attach or Replace Answer Key Card */}
          <Card className="p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[#0F172A] dark:text-white flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-[#2563EB]" />
                  Answer Key for "{paperTitle || 'Current Paper'}"
                </h2>
                <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
                  {answerKeyFileName
                    ? `Linked answer key: ${answerKeyFileName}. You can replace it or edit individual answers manually below.`
                    : 'No answer key uploaded yet. Upload a PDF/image, paste answer text, or select answers manually below.'}
                </p>
              </div>
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg shrink-0">
                <button
                  type="button"
                  onClick={() => setKeyInputMode('files')}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                    keyInputMode === 'files'
                      ? 'bg-white dark:bg-slate-900 text-[#0F172A] dark:text-white shadow-2xs'
                      : 'text-[#64748B] dark:text-slate-400'
                  }`}
                >
                  Upload PDF / Image
                </button>
                <button
                  type="button"
                  onClick={() => setKeyInputMode('paste')}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                    keyInputMode === 'paste'
                      ? 'bg-white dark:bg-slate-900 text-[#0F172A] dark:text-white shadow-2xs'
                      : 'text-[#64748B] dark:text-slate-400'
                  }`}
                >
                  Paste Answer Key
                </button>
              </div>
            </div>

            {keyInputMode === 'files' ? (
              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                <Input
                  type="file"
                  accept="application/pdf,image/png,image/jpeg,image/webp"
                  multiple
                  onChange={(e) => setKeyFiles(Array.from(e.target.files ?? []))}
                  className="pt-1.5"
                />
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 shrink-0 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={forceKeyOcr}
                    onChange={(e) => setForceKeyOcr(e.target.checked)}
                  />
                  Force OCR
                </label>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={matchingKey || keyFiles.length === 0}
                  onClick={handleAttachAnswerKeyInStep3}
                  className="shrink-0"
                >
                  {matchingKey ? 'Matching...' : 'Extract & Match Key'}
                </Button>
              </div>
            ) : (
              <div className="space-y-2.5">
                <Textarea
                  data-testid="step3-key-paste-textarea"
                  rows={4}
                  value={keyPastedText}
                  onChange={(e) => setKeyPastedText(e.target.value)}
                  placeholder="1. C  2. B  3. A  4. क  5. (D)..."
                  className="font-mono text-xs"
                />
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    data-testid="step3-match-key-btn"
                    disabled={matchingKey || !keyPastedText.trim()}
                    onClick={handleAttachAnswerKeyInStep3}
                  >
                    {matchingKey ? 'Matching...' : 'Parse & Match Key'}
                  </Button>
                </div>
              </div>
            )}
          </Card>

          {/* Explicit Matching Summary Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              ['Matched', liveAnswerStats.matched, 'text-[#16A34A]'],
              ['Missing', liveAnswerStats.missing, liveAnswerStats.missing > 0 ? 'text-amber-600' : 'text-slate-500'],
              ['Extra in Key', liveAnswerStats.extra, liveAnswerStats.extra > 0 ? 'text-amber-600' : 'text-slate-500'],
              ['Duplicate', liveAnswerStats.duplicate, liveAnswerStats.duplicate > 0 ? 'text-amber-600' : 'text-slate-500'],
              ['Conflicting', liveAnswerStats.conflicting, liveAnswerStats.conflicting > 0 ? 'text-[#DC2626]' : 'text-slate-500'],
              ['Unrecognized', liveAnswerStats.unrecognized, liveAnswerStats.unrecognized > 0 ? 'text-[#DC2626]' : 'text-slate-500'],
            ].map(([label, val, toneClass]) => (
              <Card key={String(label)} className="p-3.5">
                <p className="text-[11px] font-medium text-[#64748B] dark:text-slate-400">{label}</p>
                <p className={`text-xl font-bold mt-1 tabular-nums ${toneClass}`}>{val}</p>
              </Card>
            ))}
          </div>

          {/* Extra Answer-Key Entries Warning */}
          {answerMatchSummary?.extraEntries && answerMatchSummary.extraEntries.length > 0 && (
            <div className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-xl px-4 py-3">
              <strong>Extra answer-key entries not present in paper:</strong>{' '}
              {answerMatchSummary.extraEntries.map((e) => `Q${e.questionNumber} (${e.rawAnswer})`).join(', ')}
            </div>
          )}

          {/* Editable Answer Review Table */}
          <Card className="overflow-hidden">
            <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">
                  Answer Verification Table ({readiness.verifiedAnswers}/{readiness.total} verified)
                </h3>
                <p className="text-xs text-[#64748B] dark:text-slate-400">
                  OCR and parsed answers remain pending until manually confirmed. Conflicting entries are never auto-guessed.
                </p>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="confirm-clean-answers-btn"
                onClick={() =>
                  setDrafts((prev) =>
                    prev.map((d) =>
                      d.correctAnswer &&
                      d.answerMatchState !== 'conflicting' &&
                      d.answerMatchState !== 'unrecognized' &&
                      d.answerMatchState !== 'duplicate'
                        ? { ...d, answerStatus: 'verified' }
                        : d
                    )
                  )
                }
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Confirm Clean Matches Verified
              </Button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm min-w-[760px]">
                <thead className="bg-slate-50 dark:bg-slate-950/50 text-xs text-[#64748B] dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5 font-medium w-16">Q#</th>
                    <th className="px-4 py-2.5 font-medium">Question & Subject</th>
                    <th className="px-4 py-2.5 font-medium w-28">Parsed Key</th>
                    <th className="px-4 py-2.5 font-medium w-32">Correct Answer</th>
                    <th className="px-4 py-2.5 font-medium w-36">Verification</th>
                    <th className="px-4 py-2.5 font-medium">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {drafts.map((d, idx) => (
                    <tr key={d.id ?? `ak-row-${idx}`} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                      <td className="px-4 py-2.5 font-semibold tabular-nums text-xs">Q{d.questionNumber}</td>
                      <td className="px-4 py-2.5">
                        <p className="text-xs text-[#0F172A] dark:text-slate-200 line-clamp-1 devanagari-prose">
                          {d.originalText}
                        </p>
                        <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                          {d.detectedSubject || 'Unclassified'}
                          {d.detectedChapter ? ` · ${d.detectedChapter}` : ''}
                        </p>
                      </td>
                      <td className="px-4 py-2.5 text-xs font-mono text-[#64748B] dark:text-slate-400">
                        {d.rawAnswer || '—'}
                      </td>
                      <td className="px-4 py-2.5">
                        <Select
                          aria-label={`Answer for Q${d.questionNumber}`}
                          className="h-8 text-xs"
                          value={d.correctAnswer ?? ''}
                          onChange={(e) => {
                            const val = (e.target.value || null) as OptionKey | null;
                            updateDraft(idx, {
                              correctAnswer: val,
                              answerStatus: val ? 'verified' : 'unmatched',
                              answerMatchState: val ? 'matched' : 'missing',
                              answerConflictNote: val ? null : d.answerConflictNote,
                            });
                          }}
                        >
                          <option value="">Unset</option>
                          <option value="A">Option A</option>
                          <option value="B">Option B</option>
                          <option value="C">Option C</option>
                          <option value="D">Option D</option>
                        </Select>
                      </td>
                      <td className="px-4 py-2.5">
                        <Select
                          className="h-8 text-xs"
                          value={d.answerStatus ?? 'unmatched'}
                          disabled={!d.correctAnswer}
                          onChange={(e) =>
                            updateDraft(idx, { answerStatus: e.target.value as AnswerStatus })
                          }
                        >
                          <option value="unmatched">Unmatched</option>
                          <option value="pending_review">Pending Review</option>
                          <option value="verified">Verified</option>
                        </Select>
                      </td>
                      <td className="px-4 py-2.5 text-xs">
                        {d.answerConflictNote ? (
                          <span className="text-amber-700 dark:text-amber-300">{d.answerConflictNote}</span>
                        ) : d.answerStatus === 'verified' ? (
                          <StatusText tone="success" label="Verified" />
                        ) : (
                          <span className="text-[#64748B] dark:text-slate-400">
                            {d.correctAnswer ? 'Awaiting confirmation' : 'Missing'}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <div className="flex items-center justify-between pt-2">
            <Button type="button" variant="secondary" onClick={() => setStep(2)}>
              <ArrowLeft className="w-4 h-4" />
              Back to Classification
            </Button>
            <Button type="button" variant="primary" data-testid="continue-final-review-btn" onClick={() => setStep(4)}>
              Continue to Final Review & Save
              <ArrowRight className="w-4 h-4" />
            </Button>
          </div>
        </div>
      )}

      {/* STEP 4: FINAL CONSOLIDATED REVIEW & SAVE / PUBLISH */}
      {step === 4 && drafts.length > 0 && (
        <div className="space-y-6">
          <Card className="p-5 sm:p-6 space-y-5">
            <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h2 className="text-base font-semibold text-[#0F172A] dark:text-white flex items-center gap-2">
                  <ClipboardCheck className="w-4 h-4 text-[#2563EB]" />
                  Final Consolidated Review
                </h2>
                <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
                  Verify paper summary, subject distribution, and answer readiness before saving or publishing.
                </p>
              </div>
              <StatusText
                tone={readiness.canPublish ? 'success' : 'warning'}
                label={readiness.canPublish ? 'Ready to Publish' : 'Draft Only (Verification Pending)'}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                  Detected Paper Info
                </h3>
                <dl className="space-y-2 text-sm">
                  <div className="flex justify-between gap-4">
                    <dt className="text-[#64748B] dark:text-slate-400">Paper Title</dt>
                    <dd className="font-medium text-[#0F172A] dark:text-white text-right">{paperTitle}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[#64748B] dark:text-slate-400">Language</dt>
                    <dd className="font-medium text-[#0F172A] dark:text-white">{detectedLanguage}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[#64748B] dark:text-slate-400">Question Paper File</dt>
                    <dd className="text-xs text-[#0F172A] dark:text-slate-200 truncate max-w-[240px]">
                      {sourceFileName || 'Pasted text'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[#64748B] dark:text-slate-400">Answer Key File</dt>
                    <dd className="text-xs text-[#0F172A] dark:text-slate-200 truncate max-w-[240px]">
                      {answerKeyFileName || 'Not uploaded yet'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[#64748B] dark:text-slate-400">Total Questions</dt>
                    <dd className="font-semibold tabular-nums">{readiness.total}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-[#64748B] dark:text-slate-400">Extraction Issues</dt>
                    <dd className="tabular-nums">{readiness.extractionIssuesCount}</dd>
                  </div>
                </dl>
              </div>

              <div className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#64748B] dark:text-slate-400">
                  Subject-Wise Breakdown & Verification
                </h3>
                <div className="space-y-2 text-sm">
                  {subjectBreakdown.map((sb) => (
                    <div key={sb.subjectName} className="flex items-center justify-between">
                      <span className="text-[#0F172A] dark:text-slate-200">{sb.subjectName}</span>
                      <span className="font-medium tabular-nums text-[#64748B] dark:text-slate-400">
                        {sb.count} question{sb.count === 1 ? '' : 's'}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-[#64748B] dark:text-slate-400">Questions Verified</span>
                    <span className="font-semibold tabular-nums">
                      {readiness.verifiedQuestions} / {readiness.total}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#64748B] dark:text-slate-400">Answer Mappings Verified</span>
                    <span className="font-semibold tabular-nums">
                      {readiness.verifiedAnswers} / {readiness.total}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {!readiness.canPublish && (
              <div className="rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-4 text-xs text-amber-900 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <span>
                  Publishing is locked until all {readiness.total} questions and answer mappings are verified. You can save as Draft now and finish verification later.
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  {readiness.verifiedQuestions < readiness.total && (
                    <Button type="button" variant="secondary" size="sm" onClick={() => setStep(2)}>
                      Verify Questions
                    </Button>
                  )}
                  {readiness.verifiedAnswers < readiness.total && (
                    <Button type="button" variant="secondary" size="sm" onClick={() => setStep(3)}>
                      Verify Answers
                    </Button>
                  )}
                </div>
              </div>
            )}

            {/* Quick Publishing Defaults */}
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Published Paper Duration (Min)
                </label>
                <Input
                  type="number"
                  min={1}
                  max={360}
                  value={quizDuration}
                  onChange={(e) => setQuizDuration(Number(e.target.value) || 15)}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Positive Marks (+)
                </label>
                <Input
                  type="number"
                  step="0.25"
                  min={0}
                  value={quizPosMarks}
                  onChange={(e) => setQuizPosMarks(Number(e.target.value))}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Negative Marks (−)
                </label>
                <Input
                  type="number"
                  step="0.05"
                  min={0}
                  value={quizNegMarks}
                  onChange={(e) => setQuizNegMarks(Number(e.target.value))}
                />
              </div>
            </div>

            {/* Required 3 Final Actions */}
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <Button type="button" variant="ghost" onClick={() => setStep(3)}>
                <ArrowLeft className="w-4 h-4" />
                Back
              </Button>
              <div className="flex flex-wrap items-center justify-end gap-2.5">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={saving}
                  data-testid="save-draft-btn"
                  onClick={() => handleSaveWorkflow('draft')}
                >
                  <Save className="w-4 h-4" />
                  Save as Draft
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={saving}
                  data-testid="save-continue-btn"
                  onClick={() => handleSaveWorkflow('continue')}
                >
                  Save and Continue Editing
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  disabled={saving || !readiness.canPublish}
                  data-testid="verify-publish-btn"
                  onClick={() => handleSaveWorkflow('publish')}
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {saving ? 'Saving...' : 'Verify and Publish'}
                </Button>
              </div>
            </div>
          </Card>
        </div>
      )}

      {/* Side-by-Side Original PDF Page & Source Text Comparison Modal */}
      <Dialog
        open={pagePreviewModal.open}
        onClose={() => setPagePreviewModal((prev) => ({ ...prev, open: false }))}
        title={
          pagePreviewModal.draftIndex !== null && drafts[pagePreviewModal.draftIndex]
            ? `Original Source Comparison · Question ${drafts[pagePreviewModal.draftIndex].questionNumber} (Page ${pagePreviewModal.pageNumber})`
            : 'Original Source Comparison'
        }
        maxWidth="max-w-5xl"
      >
        {pagePreviewModal.draftIndex !== null && drafts[pagePreviewModal.draftIndex] && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Left: Original PDF Page Image + Raw Verbatim Source Text */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-[#0F172A] dark:text-white">
                  Original Source Page ({pagePreviewModal.pageNumber} / {pagePreviewModal.pageCount})
                </h4>
                {pagePreviewModal.pageCount > 1 && (
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={pagePreviewModal.loading || pagePreviewModal.pageNumber <= 1}
                      onClick={() =>
                        handleOpenOriginalPageModal(pagePreviewModal.draftIndex!, pagePreviewModal.pageNumber - 1)
                      }
                    >
                      Prev Page
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={pagePreviewModal.loading || pagePreviewModal.pageNumber >= pagePreviewModal.pageCount}
                      onClick={() =>
                        handleOpenOriginalPageModal(pagePreviewModal.draftIndex!, pagePreviewModal.pageNumber + 1)
                      }
                    >
                      Next Page
                    </Button>
                  </div>
                )}
              </div>

              {pagePreviewModal.loading ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-10 text-center text-xs text-[#64748B]">
                  Rendering original PDF page...
                </div>
              ) : pagePreviewModal.imageUrl ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 overflow-auto max-h-[420px]">
                  <img
                    src={pagePreviewModal.imageUrl}
                    alt={`Original PDF page ${pagePreviewModal.pageNumber}`}
                    className="w-full h-auto block"
                  />
                </div>
              ) : (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40 p-4 text-xs text-[#64748B] dark:text-slate-400">
                  {pagePreviewModal.error || 'No visual page available.'}
                </div>
              )}

              <div className="space-y-1.5">
                <p className="text-xs font-medium text-[#64748B] dark:text-slate-400">
                  Original Extracted Source Text (Verbatim)
                </p>
                <pre className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 text-xs font-mono whitespace-pre-wrap break-words max-h-48 overflow-auto devanagari-prose text-slate-800 dark:text-slate-200">
                  {drafts[pagePreviewModal.draftIndex].rawSourceText || 'No raw source block recorded.'}
                </pre>
              </div>
            </div>

            {/* Right: Parsed Structured MCQ Preview */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-[#0F172A] dark:text-white">
                  Extracted MCQ Preview
                </h4>
                <StatusText
                  tone={formatExtractionStatusMeta(getDraftExtractionStatus(drafts[pagePreviewModal.draftIndex])).tone}
                  label={formatExtractionStatusMeta(getDraftExtractionStatus(drafts[pagePreviewModal.draftIndex])).label}
                />
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-white dark:bg-slate-900">
                <p className="text-xs font-semibold text-[#2563EB] dark:text-blue-400">
                  Question {drafts[pagePreviewModal.draftIndex].questionNumber}
                </p>
                <p className="text-sm text-[#0F172A] dark:text-slate-100 whitespace-pre-wrap leading-relaxed devanagari-prose">
                  {drafts[pagePreviewModal.draftIndex].originalText || '—'}
                </p>
                <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800 text-sm devanagari-prose">
                  {(
                    [
                      ['A', drafts[pagePreviewModal.draftIndex].optionA],
                      ['B', drafts[pagePreviewModal.draftIndex].optionB],
                      ['C', drafts[pagePreviewModal.draftIndex].optionC],
                      ['D', drafts[pagePreviewModal.draftIndex].optionD],
                    ] as const
                  ).map(([letter, text]) => (
                    <div key={letter} className="flex gap-2">
                      <span className="font-semibold text-[#2563EB] dark:text-blue-400 w-5 shrink-0">{letter}.</span>
                      <span className="whitespace-pre-wrap text-[#0F172A] dark:text-slate-200">
                        {text || <em className="text-amber-700 dark:text-amber-300">Missing</em>}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={reprocessingIndex === pagePreviewModal.draftIndex}
                  onClick={() => handleReprocessQuestion(pagePreviewModal.draftIndex!, true)}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Reprocess With Gemini Assist
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => setPagePreviewModal((prev) => ({ ...prev, open: false }))}
                >
                  Close Comparison
                </Button>
              </div>
            </div>
          </div>
        )}
      </Dialog>

      {/* Inline New Subject / Chapter Modal */}
      <Dialog
        open={createTaxModalOpen}
        onClose={() => setCreateTaxModalOpen(false)}
        title="Create Subject or Chapter"
        maxWidth="max-w-md"
      >
        <form onSubmit={handleCreateTaxonomy} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              New Subject Name
            </label>
            <Input
              value={newSubjectName}
              onChange={(e) => setNewSubjectName(e.target.value)}
              placeholder="e.g. Environmental Science"
            />
          </div>
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Or Add Chapter Under Existing Subject
            </label>
            <Select value={newChapterSubjectId} onChange={(e) => setNewChapterSubjectId(e.target.value)}>
              <option value="">Select Subject...</option>
              {subjects
                .filter((s) => s.id !== 'sub_unclassified')
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </Select>
            <Input
              value={newChapterName}
              onChange={(e) => setNewChapterName(e.target.value)}
              placeholder="e.g. Laws of Motion"
              disabled={!newChapterSubjectId}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setCreateTaxModalOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={creatingTax || (!newSubjectName.trim() && !(newChapterSubjectId && newChapterName.trim()))}
            >
              {creatingTax ? 'Creating...' : 'Create'}
            </Button>
          </div>
        </form>
      </Dialog>
        </>
      )}
    </div>
  );
}
