import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Edit3,
  ListChecks,
  Plus,
  Save,
  Trash2,
} from 'lucide-react';
import type {
  AnswerStatus,
  Chapter,
  ExtractedQuestionDraft,
  OptionKey,
  PaperWorkflowDetail,
  Subject,
} from '../../types.ts';
import { api } from '../../lib/api.ts';
import {
  EXAM_PRESETS,
  matchPresetFromSavedPaper,
  resolveSelectedSubjectName,
} from '../../lib/examPresets.ts';
import { Button, Card, Input, Select, StatusText, Textarea } from '../ui/primitives.tsx';

interface ManualQuestionCard {
  localKey: string;
  id?: string;
  questionNumber: number;
  originalText: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  correctAnswer: OptionKey | null;
  explanation: string | null;
  rawSourceText: string;
  duplicateNote?: string | null;
}

const OPTION_KEYS: OptionKey[] = ['A', 'B', 'C', 'D'];

function normalizeHashLocal(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim()
    .slice(0, 240);
}

function makeLocalKey(): string {
  return `mq_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function getOptionValue(card: ManualQuestionCard, key: OptionKey): string {
  if (key === 'A') return card.optionA;
  if (key === 'B') return card.optionB;
  if (key === 'C') return card.optionC;
  return card.optionD;
}

function getAvailableOptionKeys(card: ManualQuestionCard): OptionKey[] {
  return OPTION_KEYS.filter((k) => getOptionValue(card, k).trim().length > 0);
}

function getMissingOptionKeys(card: ManualQuestionCard): OptionKey[] {
  return OPTION_KEYS.filter((k) => getOptionValue(card, k).trim().length === 0);
}

function getCardValidationIssues(card: ManualQuestionCard): string[] {
  const issues: string[] = [];
  if (!card.originalText.trim()) {
    issues.push('Missing question statement');
  }
  const missingOpts = getMissingOptionKeys(card);
  if (missingOpts.length > 0) {
    issues.push(`Missing Option${missingOpts.length > 1 ? 's' : ''} ${missingOpts.join(', ')}`);
  }
  if (!card.correctAnswer) {
    issues.push('Correct answer not selected');
  } else if (!getOptionValue(card, card.correctAnswer).trim()) {
    issues.push(`Selected answer (${card.correctAnswer}) is empty`);
  }
  return issues;
}

function detectLanguageSimple(cards: ManualQuestionCard[]): string {
  const combined = cards
    .map((c) => `${c.originalText} ${c.optionA} ${c.optionB} ${c.optionC} ${c.optionD}`)
    .join(' ');
  const hasDevanagari = /[\u0900-\u097F]/.test(combined);
  const hasLatin = /[A-Za-z]{3,}/.test(combined);
  if (hasDevanagari && hasLatin) return 'Bilingual (Hindi + English)';
  if (hasDevanagari) return 'Hindi';
  return 'English';
}

function renumberCards(list: ManualQuestionCard[]): ManualQuestionCard[] {
  return list.map((c, idx) => ({ ...c, questionNumber: idx + 1 }));
}

export function ManualQuestionEntry({
  subjects,
  chapters,
  initialDetail,
  onClearEditingPaper,
  onRefreshAll,
  onAddNotification,
  onSavedNavigate,
}: {
  subjects: Subject[];
  chapters: Chapter[];
  initialDetail?: PaperWorkflowDetail | null;
  onClearEditingPaper?: () => void;
  onRefreshAll: () => Promise<void>;
  onAddNotification: (
    title: string,
    detail: string,
    status: 'processing' | 'completed' | 'warning' | 'error'
  ) => void;
  onSavedNavigate: (target?: 'import-history' | 'question-bank' | 'quiz-manager') => void;
}) {
  const [activePaperId, setActivePaperId] = useState<string | null>(initialDetail?.paper.id ?? null);
  const [savedPaperName, setSavedPaperName] = useState<string>(initialDetail?.paper.name ?? '');

  const [examId, setExamId] = useState<string>('');
  const [subjectPresetId, setSubjectPresetId] = useState<string>('');
  const [subOptionId, setSubOptionId] = useState<string>('');
  const [chapterText, setChapterText] = useState<string>('');

  const [rawPasteText, setRawPasteText] = useState<string>('');
  const [cards, setCards] = useState<ManualQuestionCard[]>([]);

  const [editingQuestionKeys, setEditingQuestionKeys] = useState<Record<string, boolean>>({});
  const [editingOptionKeys, setEditingOptionKeys] = useState<Record<string, boolean>>({});
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [cardFilter, setCardFilter] = useState<'all' | 'unanswered' | 'incomplete' | 'duplicate'>('all');

  const [processing, setProcessing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [publishAttentionList, setPublishAttentionList] = useState<
    Array<{ questionNumber: number; localKey: string; reasons: string[] }>
  >([]);

  // Hydrate state when resuming an existing manual draft from Import History
  useEffect(() => {
    if (!initialDetail) return;
    setActivePaperId(initialDetail.paper.id);
    setSavedPaperName(initialDetail.paper.name);

    const matched = matchPresetFromSavedPaper(
      initialDetail.paper.examName,
      initialDetail.paper.subjectName
    );
    setExamId(matched.examId);
    setSubjectPresetId(matched.subjectPresetId);
    setSubOptionId(matched.subOptionId);
    setChapterText(initialDetail.paper.chapterName ?? '');

    const loadedCards: ManualQuestionCard[] = initialDetail.questions.map((q, idx) => ({
      localKey: q.id || makeLocalKey(),
      id: q.id,
      questionNumber: idx + 1,
      originalText: q.originalText,
      optionA: q.optionA,
      optionB: q.optionB,
      optionC: q.optionC,
      optionD: q.optionD,
      correctAnswer: q.correctAnswer ?? null,
      explanation: q.explanation ?? null,
      rawSourceText: q.rawSourceText ?? '',
    }));

    setCards(renumberCards(loadedCards));
    setSelectedKeys([]);
    setEditingQuestionKeys({});
    setEditingOptionKeys({});
    setPublishAttentionList([]);
    setErrorMsg(null);
    setStatusNotice(
      `Loaded draft "${initialDetail.paper.name}" (${loadedCards.length} question${loadedCards.length === 1 ? '' : 's'}). Review answers and save or publish when ready.`
    );
  }, [initialDetail]);

  const selectedExam = useMemo(
    () => EXAM_PRESETS.find((e) => e.id === examId) ?? null,
    [examId]
  );

  const selectedSubjectPreset = useMemo(
    () => selectedExam?.subjects.find((s) => s.id === subjectPresetId) ?? null,
    [selectedExam, subjectPresetId]
  );

  const resolvedSubjectName = useMemo(
    () => resolveSelectedSubjectName(examId, subjectPresetId, subOptionId),
    [examId, subjectPresetId, subOptionId]
  );

  const handleExamChange = (nextExamId: string) => {
    setExamId(nextExamId);
    setSubjectPresetId('');
    setSubOptionId('');
    setErrorMsg(null);
  };

  const handleSubjectChange = (nextSubjectId: string) => {
    setSubjectPresetId(nextSubjectId);
    setSubOptionId('');
    setErrorMsg(null);
  };

  const stats = useMemo(() => {
    let answered = 0;
    let missingOptions = 0;
    let missingStatement = 0;
    let duplicates = 0;
    for (const c of cards) {
      if (c.correctAnswer && getOptionValue(c, c.correctAnswer).trim()) {
        answered++;
      }
      if (getMissingOptionKeys(c).length > 0) {
        missingOptions++;
      }
      if (!c.originalText.trim()) {
        missingStatement++;
      }
      if (c.duplicateNote) {
        duplicates++;
      }
    }
    return {
      total: cards.length,
      answered,
      unanswered: cards.length - answered,
      missingOptions,
      missingStatement,
      duplicates,
    };
  }, [cards]);

  const visibleCards = useMemo(() => {
    if (cardFilter === 'unanswered') {
      return cards.filter((c) => !c.correctAnswer || !getOptionValue(c, c.correctAnswer).trim());
    }
    if (cardFilter === 'incomplete') {
      return cards.filter((c) => !c.originalText.trim() || getMissingOptionKeys(c).length > 0);
    }
    if (cardFilter === 'duplicate') {
      return cards.filter((c) => Boolean(c.duplicateNote));
    }
    return cards;
  }, [cards, cardFilter]);

  const handleProcessQuestions = async () => {
    setErrorMsg(null);
    setStatusNotice(null);
    setPublishAttentionList([]);

    if (!selectedExam) {
      setErrorMsg('Please select an exam first.');
      return;
    }
    if (!resolvedSubjectName) {
      if (selectedSubjectPreset?.subOptionKind === 'language_ii') {
        setErrorMsg('Please choose English, Urdu, or Sanskrit for Language II.');
      } else if (selectedSubjectPreset?.subOptionKind === 'subject_stream') {
        setErrorMsg('Please choose a Subject Stream (Mathematics & Science or Social Studies).');
      } else {
        setErrorMsg('Please select a subject before processing questions.');
      }
      return;
    }
    if (!rawPasteText.trim()) {
      setErrorMsg('Please paste at least one question before clicking Process Questions.');
      return;
    }

    setProcessing(true);
    try {
      const res = await api.extractQuestions({
        mode: 'text',
        text: rawPasteText,
        skipAiFallback: true,
        sequentialRenumber: true,
      });

      if (!res.items || res.items.length === 0) {
        setErrorMsg('No questions could be parsed from the pasted text. Check formatting and try again.');
        return;
      }

      const existingStagedHashes = new Set(
        cards.map((c) => normalizeHashLocal(c.originalText)).filter(Boolean)
      );

      const newCards: ManualQuestionCard[] = res.items.map((item) => {
        const serverDupNote =
          (item.flaggedIssues ?? []).find((iss) => iss.toLowerCase().includes('duplicate')) ?? null;
        const localHash = normalizeHashLocal(item.originalText ?? '');
        const stagedDupNote =
          !serverDupNote && localHash && existingStagedHashes.has(localHash)
            ? 'Possible duplicate of a question already in your current list'
            : null;
        if (localHash) existingStagedHashes.add(localHash);

        return {
          localKey: makeLocalKey(),
          questionNumber: item.questionNumber,
          originalText: item.originalText ?? '',
          optionA: item.optionA ?? '',
          optionB: item.optionB ?? '',
          optionC: item.optionC ?? '',
          optionD: item.optionD ?? '',
          // Never automatically guess or pre-select a correct answer
          correctAnswer: null,
          explanation: item.explanation ?? null,
          rawSourceText: item.rawSourceText ?? '',
          duplicateNote: serverDupNote || stagedDupNote,
        };
      });

      setCards((prev) => renumberCards([...prev, ...newCards]));
      setRawPasteText('');

      const missingCount = newCards.filter((c) => getMissingOptionKeys(c).length > 0).length;
      const dupDetectedCount = newCards.filter((c) => Boolean(c.duplicateNote)).length;
      const warnings: string[] = [];
      if (missingCount > 0) {
        warnings.push(`${missingCount} with missing options`);
      }
      if (dupDetectedCount > 0) {
        warnings.push(`${dupDetectedCount} possible duplicate${dupDetectedCount === 1 ? '' : 's'} flagged`);
      }
      setStatusNotice(
        `Added ${newCards.length} question${newCards.length === 1 ? '' : 's'} for ${selectedExam.shortLabel} · ${resolvedSubjectName}.${
          warnings.length > 0
            ? ` ${warnings.join(' · ')}.`
            : ' Select the correct answer below each question.'
        }`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to process pasted questions.');
    } finally {
      setProcessing(false);
    }
  };

  const updateCard = (localKey: string, patch: Partial<ManualQuestionCard>) => {
    setCards((prev) =>
      prev.map((c) => {
        if (c.localKey !== localKey) return c;
        const next = { ...c, ...patch };
        if (patch.originalText !== undefined && patch.duplicateNote === undefined) {
          next.duplicateNote = null;
        }
        // If selected answer's option was cleared, clear correctAnswer too
        if (next.correctAnswer && !getOptionValue(next, next.correctAnswer).trim()) {
          next.correctAnswer = null;
        }
        return next;
      })
    );
    setPublishAttentionList((prev) => prev.filter((item) => item.localKey !== localKey));
  };

  const handleRemoveDuplicates = () => {
    const dupKeys = new Set(cards.filter((c) => Boolean(c.duplicateNote)).map((c) => c.localKey));
    if (dupKeys.size === 0) return;
    setCards((prev) => renumberCards(prev.filter((c) => !dupKeys.has(c.localKey))));
    setSelectedKeys((prev) => prev.filter((k) => !dupKeys.has(k)));
    setPublishAttentionList((prev) => prev.filter((item) => !dupKeys.has(item.localKey)));
    if (cardFilter === 'duplicate') setCardFilter('all');
    setStatusNotice(`Removed ${dupKeys.size} flagged duplicate question${dupKeys.size === 1 ? '' : 's'}.`);
  };

  const handleDeleteCard = (localKey: string) => {
    setCards((prev) => renumberCards(prev.filter((c) => c.localKey !== localKey)));
    setSelectedKeys((prev) => prev.filter((k) => k !== localKey));
    setPublishAttentionList((prev) => prev.filter((item) => item.localKey !== localKey));
  };

  const handleBulkDelete = () => {
    if (selectedKeys.length === 0) return;
    const delSet = new Set(selectedKeys);
    setCards((prev) => renumberCards(prev.filter((c) => !delSet.has(c.localKey))));
    setSelectedKeys([]);
    setPublishAttentionList((prev) => prev.filter((item) => !delSet.has(item.localKey)));
  };

  const handleMoveCard = (localKey: string, direction: -1 | 1) => {
    setCards((prev) => {
      const idx = prev.findIndex((c) => c.localKey === localKey);
      if (idx < 0) return prev;
      const target = idx + direction;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      return renumberCards(next);
    });
  };

  const handleAddBlankQuestion = () => {
    const newKey = makeLocalKey();
    setCards((prev) =>
      renumberCards([
        ...prev,
        {
          localKey: newKey,
          questionNumber: prev.length + 1,
          originalText: '',
          optionA: '',
          optionB: '',
          optionC: '',
          optionD: '',
          correctAnswer: null,
          explanation: null,
          rawSourceText: '',
        },
      ])
    );
    setEditingQuestionKeys((prev) => ({ ...prev, [newKey]: true }));
    setEditingOptionKeys((prev) => ({ ...prev, [newKey]: true }));
  };

  const toggleSelectCard = (localKey: string) => {
    setSelectedKeys((prev) =>
      prev.includes(localKey) ? prev.filter((k) => k !== localKey) : [...prev, localKey]
    );
  };

  const toggleSelectAllVisible = () => {
    const visKeys = visibleCards.map((c) => c.localKey);
    const allSelected = visKeys.length > 0 && visKeys.every((k) => selectedKeys.includes(k));
    if (allSelected) {
      setSelectedKeys((prev) => prev.filter((k) => !visKeys.includes(k)));
    } else {
      setSelectedKeys((prev) => Array.from(new Set([...prev, ...visKeys])));
    }
  };

  const handleReset = () => {
    setActivePaperId(null);
    setSavedPaperName('');
    onClearEditingPaper?.();
    setRawPasteText('');
    setCards([]);
    setSelectedKeys([]);
    setEditingQuestionKeys({});
    setEditingOptionKeys({});
    setPublishAttentionList([]);
    setErrorMsg(null);
    setStatusNotice(null);
  };

  const handleSaveOrPublish = async (publish: boolean) => {
    setErrorMsg(null);
    setStatusNotice(null);
    setPublishAttentionList([]);

    if (!selectedExam) {
      setErrorMsg('Please select an exam before saving.');
      return;
    }
    if (!resolvedSubjectName) {
      setErrorMsg('Please select a subject before saving.');
      return;
    }
    if (cards.length === 0) {
      setErrorMsg('Process at least one question before saving.');
      return;
    }

    if (publish) {
      const attention: Array<{ questionNumber: number; localKey: string; reasons: string[] }> = [];
      for (const c of cards) {
        const reasons = getCardValidationIssues(c);
        if (reasons.length > 0) {
          attention.push({ questionNumber: c.questionNumber, localKey: c.localKey, reasons });
        }
      }
      if (attention.length > 0) {
        setPublishAttentionList(attention);
        setErrorMsg(
          `Cannot publish yet: ${attention.length} question${attention.length === 1 ? '' : 's'} require attention before publishing.`
        );
        return;
      }
    }

    setSaving(true);
    try {
      const existingSubject = subjects.find(
        (s) => s.name.toLowerCase() === resolvedSubjectName.toLowerCase()
      );
      const trimmedChapter = chapterText.trim();
      const existingChapter =
        existingSubject && trimmedChapter
          ? chapters.find(
              (ch) =>
                ch.subjectId === existingSubject.id &&
                ch.name.toLowerCase() === trimmedChapter.toLowerCase()
            )
          : null;

      const detectedLang = detectLanguageSimple(cards);
      const baseTitle = savedPaperName.trim()
        ? savedPaperName.trim()
        : `${selectedExam.shortLabel} — ${resolvedSubjectName}${trimmedChapter ? ` (${trimmedChapter})` : ''}`;

      const questionPayloads: ExtractedQuestionDraft[] = cards.map((c, idx) => {
        const missingOpts = getMissingOptionKeys(c);
        const flagged: string[] = [];
        if (!c.originalText.trim()) flagged.push('Missing question text');
        for (const m of missingOpts) flagged.push(`Missing Option ${m}`);

        const hasValidAnswer = Boolean(c.correctAnswer && getOptionValue(c, c.correctAnswer).trim());
        const answerStatus: AnswerStatus = publish
          ? 'verified'
          : hasValidAnswer
            ? 'pending_review'
            : 'unmatched';

        return {
          id: c.id,
          questionNumber: idx + 1,
          originalText: c.originalText.trim(),
          englishTranslation: null,
          optionA: c.optionA.trim(),
          optionB: c.optionB.trim(),
          optionC: c.optionC.trim(),
          optionD: c.optionD.trim(),
          explanation: c.explanation,
          difficulty: null,
          sectionLabel: trimmedChapter || null,
          pageNumber: null,
          rawSourceText: c.rawSourceText,
          extractionProvider: 'paste',
          extractionStatus: flagged.length > 0 ? 'incomplete' : 'extracted',
          language: detectedLang,
          subjectId: existingSubject?.id ?? null,
          detectedSubject: resolvedSubjectName,
          chapterId: existingChapter?.id ?? null,
          detectedChapter: trimmedChapter || null,
          classificationConfidence: 1,
          classificationStatus: 'manual',
          correctAnswer: hasValidAnswer ? c.correctAnswer : null,
          answerStatus,
          rawAnswer: hasValidAnswer ? c.correctAnswer : null,
          verificationStatus: publish ? 'verified' : flagged.length > 0 ? 'needs_review' : 'pending',
          flaggedIssues: flagged,
        };
      });

      const answeredCount = questionPayloads.filter((q) => Boolean(q.correctAnswer)).length;
      const payload = {
        name: baseTitle,
        examName: selectedExam.label,
        subjectId: existingSubject?.id ?? null,
        chapterId: existingChapter?.id ?? null,
        language: detectedLang,
        totalQuestionsExpected: questionPayloads.length,
        importMethod: 'manual',
        answerKeyMappings: questionPayloads.map((q) => ({
          questionNumber: q.questionNumber,
          answer: q.correctAnswer ?? null,
          rawAnswer: q.correctAnswer ?? '',
          status: q.answerStatus ?? 'unmatched',
          conflictNote: null,
        })),
        answerMatchSummary: {
          totalQuestions: questionPayloads.length,
          totalKeyEntries: answeredCount,
          matchedCount: answeredCount,
          missingCount: questionPayloads.length - answeredCount,
          extraCount: 0,
          duplicateCount: 0,
          conflictingCount: 0,
          unrecognizedCount: 0,
        },
        questions: questionPayloads,
        publishQuiz: publish,
        quizConfig: publish
          ? {
              title: baseTitle,
              description: `${selectedExam.label} · ${resolvedSubjectName} (${questionPayloads.length} questions)`,
              durationMinutes: Math.max(5, Math.min(180, Math.ceil(questionPayloads.length * 1.2))),
              positiveMarks: 1,
              negativeMarks: 0,
              orderMode: 'sequential' as const,
              mode: 'practice' as const,
            }
          : undefined,
      };

      const res = activePaperId
        ? await api.updatePaperWorkflow(activePaperId, payload)
        : await api.importPaper(payload);

      setActivePaperId(res.paperId);
      setSavedPaperName(baseTitle);
      await onRefreshAll();

      if (publish) {
        onAddNotification(
          'Questions Published',
          `"${baseTitle}" (${res.importedCount} questions) is now verified in Question Bank and live for practice.`,
          'completed'
        );
        onClearEditingPaper?.();
        onSavedNavigate('question-bank');
      } else {
        onAddNotification(
          'Draft Saved',
          `"${baseTitle}" saved as draft (${res.importedCount} questions). Resume anytime from Import History.`,
          'completed'
        );
        onClearEditingPaper?.();
        onSavedNavigate('import-history');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save questions.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div
          data-testid="manual-error-banner"
          className="text-xs text-[#DC2626] dark:text-red-400 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-xl px-4 py-3 flex items-start gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusNotice && (
        <div
          data-testid="manual-status-banner"
          className="text-xs text-[#16A34A] dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 rounded-xl px-4 py-3 flex items-start gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{statusNotice}</span>
        </div>
      )}

      {/* Step A + B + C: Exam, Subject & Paste Box in One Clean Card */}
      <Card className="p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A] dark:text-white flex items-center gap-2">
              <ClipboardPaste className="w-4 h-4 text-[#2563EB]" />
              {activePaperId ? `Editing Draft: ${savedPaperName}` : 'Quick Question Entry'}
            </h2>
            <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
              Select Exam → Select Subject → Paste Questions → Process Questions → Select Correct Answers → Save or Publish.
            </p>
          </div>
          {(activePaperId || cards.length > 0) && (
            <Button type="button" variant="ghost" size="sm" onClick={handleReset}>
              Start Fresh
            </Button>
          )}
        </div>

        {/* Exam & Subject Presets */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="manual-exam-select"
              className="block text-xs font-semibold text-[#0F172A] dark:text-slate-200 mb-1.5"
            >
              Exam (परीक्षा)
            </label>
            <Select
              id="manual-exam-select"
              data-testid="manual-exam-select"
              value={examId}
              onChange={(e) => handleExamChange(e.target.value)}
              className="min-h-[42px]"
            >
              <option value="">Select Exam (परीक्षा चुनें)...</option>
              {EXAM_PRESETS.map((exam) => (
                <option key={exam.id} value={exam.id}>
                  {exam.label}
                </option>
              ))}
            </Select>
          </div>

          <div>
            <label
              htmlFor="manual-subject-select"
              className="block text-xs font-semibold text-[#0F172A] dark:text-slate-200 mb-1.5"
            >
              Subject (विषय)
            </label>
            <Select
              id="manual-subject-select"
              data-testid="manual-subject-select"
              value={subjectPresetId}
              disabled={!selectedExam}
              onChange={(e) => handleSubjectChange(e.target.value)}
              className="min-h-[42px] disabled:opacity-60"
            >
              <option value="">
                {selectedExam ? 'Select Subject (विषय चुनें)...' : 'Select an exam first...'}
              </option>
              {selectedExam?.subjects.map((subj) => (
                <option key={subj.id} value={subj.id}>
                  {subj.label}
                </option>
              ))}
            </Select>
          </div>
        </div>

        {/* Conditional Sub-Selection: Language II (English / Urdu / Sanskrit) or Paper 2 Subject Stream */}
        {selectedSubjectPreset?.subOptions && selectedSubjectPreset.subOptions.length > 0 && (
          <div className="pt-1 space-y-2">
            <label className="block text-xs font-semibold text-[#0F172A] dark:text-slate-200">
              {selectedSubjectPreset.subOptionLabel}
            </label>
            <div className="flex flex-wrap gap-2">
              {selectedSubjectPreset.subOptions.map((opt) => {
                const isSelected = subOptionId === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`manual-suboption-${opt.id}`}
                    onClick={() => {
                      setSubOptionId(opt.id);
                      setErrorMsg(null);
                    }}
                    className={`min-h-[42px] px-4 py-2 rounded-lg border text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      isSelected
                        ? 'bg-[#2563EB] text-white border-[#2563EB] shadow-2xs'
                        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-[#2563EB]/60'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Optional Chapter (compact, never required) */}
        <div className="max-w-md">
          <label
            htmlFor="manual-chapter-input"
            className="block text-xs font-medium text-[#64748B] dark:text-slate-400 mb-1"
          >
            Chapter (Optional / अध्याय — वैकल्पिक)
          </label>
          <Input
            id="manual-chapter-input"
            data-testid="manual-chapter-input"
            value={chapterText}
            onChange={(e) => setChapterText(e.target.value)}
            placeholder="e.g. Piaget's Theory, संधि, Number System"
          />
        </div>

        {/* Paste Question Textarea */}
        <div className="space-y-2 pt-1">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
            <label
              htmlFor="manual-paste-textarea"
              className="text-xs font-semibold text-[#0F172A] dark:text-slate-200"
            >
              Paste Questions (प्रश्न यहाँ पेस्ट करें)
            </label>
            <span className="text-[11px] text-[#64748B] dark:text-slate-400">
              Supports (A)-(D), A)-D), A.-D., (1)-(4), 1)-4), (क)-(घ), क)-घ), (१)-(४)
            </span>
          </div>
          <Textarea
            id="manual-paste-textarea"
            data-testid="manual-paste-textarea"
            rows={8}
            value={rawPasteText}
            onChange={(e) => setRawPasteText(e.target.value)}
            placeholder="Paste your questions here, including all available options..."
            className="text-sm leading-relaxed devanagari-prose"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p className="text-xs text-[#64748B] dark:text-slate-400">
            {selectedExam && resolvedSubjectName ? (
              <span>
                Target: <strong className="text-[#0F172A] dark:text-slate-200">{selectedExam.shortLabel}</strong>
                {' · '}
                <strong className="text-[#0F172A] dark:text-slate-200">{resolvedSubjectName}</strong>
                {chapterText.trim() ? ` · ${chapterText.trim()}` : ''}
              </span>
            ) : (
              'Choose an exam and subject to enable processing.'
            )}
          </p>

          <Button
            type="button"
            variant="primary"
            size="lg"
            data-testid="manual-process-btn"
            disabled={processing || !selectedExam || !resolvedSubjectName || !rawPasteText.trim()}
            onClick={handleProcessQuestions}
            className="w-full sm:w-auto"
          >
            <ListChecks className="w-4 h-4" />
            {processing
              ? 'Processing Questions...'
              : cards.length > 0
                ? 'Process & Add Questions'
                : 'Process Questions'}
          </Button>
        </div>
      </Card>

      {/* Sequential Question Cards Section */}
      {cards.length > 0 && (
        <div className="space-y-4">
          {/* Toolbar & Quiet Metadata Summary */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 px-1">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-[#0F172A] dark:text-white tabular-nums">
                <span>
                  {stats.total} Question{stats.total === 1 ? '' : 's'}
                </span>
                <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                  ·
                </span>
                <span className="text-[#16A34A] dark:text-emerald-400">
                  {stats.answered} Answered
                </span>
                <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                  ·
                </span>
                <span
                  className={
                    stats.unanswered > 0
                      ? 'text-[#D97706] dark:text-amber-400'
                      : 'text-[#64748B] dark:text-slate-400'
                  }
                >
                  {stats.unanswered} Need Answer
                </span>
                {stats.missingOptions > 0 && (
                  <>
                    <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-[#DC2626] dark:text-red-400">
                      {stats.missingOptions} Missing Options
                    </span>
                  </>
                )}
                {stats.duplicates > 0 && (
                  <>
                    <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-[#D97706] dark:text-amber-400">
                      {stats.duplicates} Duplicate{stats.duplicates === 1 ? '' : 's'}
                    </span>
                  </>
                )}
              </div>
              {selectedExam && resolvedSubjectName && (
                <p className="text-xs text-[#64748B] dark:text-slate-400">
                  {selectedExam.label} · {resolvedSubjectName}
                  {chapterText.trim() ? ` · ${chapterText.trim()}` : ''}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Interactive Filter Controls */}
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
                {(
                  [
                    ['all', `All (${stats.total})`],
                    ['unanswered', `Needs Answer (${stats.unanswered})`],
                    ['incomplete', `Missing Options (${stats.missingOptions})`],
                    ...(stats.duplicates > 0 ? ([['duplicate', `Duplicates (${stats.duplicates})`]] as const) : []),
                  ] as const
                ).map(([filterKey, label]) => (
                  <button
                    key={filterKey}
                    type="button"
                    onClick={() => setCardFilter(filterKey)}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      cardFilter === filterKey
                        ? 'bg-white dark:bg-slate-900 text-[#0F172A] dark:text-white shadow-2xs'
                        : 'text-[#64748B] dark:text-slate-400 hover:text-[#0F172A] dark:hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {stats.duplicates > 0 && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  data-testid="manual-remove-duplicates-btn"
                  onClick={handleRemoveDuplicates}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remove Duplicates ({stats.duplicates})
                </Button>
              )}

              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleAddBlankQuestion}
              >
                <Plus className="w-3.5 h-3.5" />
                Add Question
              </Button>

              {selectedKeys.length > 0 && (
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  data-testid="manual-bulk-delete-btn"
                  onClick={handleBulkDelete}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete Selected ({selectedKeys.length})
                </Button>
              )}
            </div>
          </div>

          {visibleCards.length > 1 && (
            <div className="px-1">
              <label className="inline-flex items-center gap-2 text-xs text-[#64748B] dark:text-slate-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={
                    visibleCards.length > 0 &&
                    visibleCards.every((c) => selectedKeys.includes(c.localKey))
                  }
                  onChange={toggleSelectAllVisible}
                />
                Select all visible ({visibleCards.length})
              </label>
            </div>
          )}

          {/* Individual Sequential Question Cards */}
          <div className="space-y-4">
            {visibleCards.map((card) => {
              const idxInAll = cards.findIndex((c) => c.localKey === card.localKey);
              const qNum = card.questionNumber;
              const availableOpts = getAvailableOptionKeys(card);
              const missingOpts = getMissingOptionKeys(card);
              const isEditingQ = Boolean(editingQuestionKeys[card.localKey]);
              const isEditingOpts = Boolean(editingOptionKeys[card.localKey]);
              const isSelectedForBulk = selectedKeys.includes(card.localKey);
              const hasMissingData = !card.originalText.trim() || missingOpts.length > 0;
              const needsAnswer = !card.correctAnswer;

              return (
                <Card
                  key={card.localKey}
                  id={`manual-card-${card.localKey}`}
                  data-testid={`manual-question-card-${qNum}`}
                  className={`p-4 sm:p-5 space-y-4 transition-colors ${
                    hasMissingData
                      ? 'border-red-200 dark:border-red-900/70'
                      : needsAnswer
                        ? 'border-amber-200/90 dark:border-amber-900/60'
                        : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  {/* Card Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={isSelectedForBulk}
                        onChange={() => toggleSelectCard(card.localKey)}
                        aria-label={`Select Question ${qNum}`}
                        className="w-4 h-4 cursor-pointer"
                      />
                      <h3 className="text-sm font-bold text-[#0F172A] dark:text-white tabular-nums">
                        Question {qNum}
                      </h3>
                      <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                        ·
                      </span>
                      {hasMissingData ? (
                        <StatusText
                          tone="danger"
                          label={
                            !card.originalText.trim()
                              ? 'Question text missing'
                              : `Missing Option${missingOpts.length > 1 ? 's' : ''} ${missingOpts.join(', ')}`
                          }
                        />
                      ) : needsAnswer ? (
                        <StatusText tone="warning" label="Needs Correct Answer" />
                      ) : (
                        <StatusText tone="success" label={`Correct Answer: ${card.correctAnswer}`} />
                      )}
                    </div>

                    {/* Minimal Per-Card Controls */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-testid={`manual-edit-q-btn-${qNum}`}
                        onClick={() =>
                          setEditingQuestionKeys((prev) => ({
                            ...prev,
                            [card.localKey]: !prev[card.localKey],
                          }))
                        }
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        {isEditingQ ? 'Done' : 'Edit Question'}
                      </Button>

                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-testid={`manual-edit-opts-btn-${qNum}`}
                        onClick={() =>
                          setEditingOptionKeys((prev) => ({
                            ...prev,
                            [card.localKey]: !prev[card.localKey],
                          }))
                        }
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        {isEditingOpts ? 'Done' : 'Edit Options'}
                      </Button>

                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={idxInAll <= 0}
                        onClick={() => handleMoveCard(card.localKey, -1)}
                        aria-label={`Move Question ${qNum} up`}
                        title="Move up"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </Button>

                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={idxInAll < 0 || idxInAll >= cards.length - 1}
                        onClick={() => handleMoveCard(card.localKey, 1)}
                        aria-label={`Move Question ${qNum} down`}
                        title="Move down"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </Button>

                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-testid={`manual-delete-q-btn-${qNum}`}
                        className="text-[#DC2626] hover:text-red-700"
                        onClick={() => handleDeleteCard(card.localKey)}
                        aria-label={`Delete Question ${qNum}`}
                        title="Delete question"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>

                  {/* Duplicate Detection Notice */}
                  {card.duplicateNote && (
                    <div
                      data-testid={`manual-duplicate-notice-${qNum}`}
                      className="flex flex-wrap items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-lg px-3 py-2"
                    >
                      <span className="flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        {card.duplicateNote}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => updateCard(card.localKey, { duplicateNote: null })}
                          className="font-medium text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                        >
                          Keep anyway
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteCard(card.localKey)}
                          className="font-semibold text-[#DC2626] dark:text-red-400 hover:underline cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Question Statement */}
                  {isEditingQ ? (
                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-[#64748B] dark:text-slate-400">
                        Question Statement
                      </label>
                      <Textarea
                        data-testid={`manual-edit-q-input-${qNum}`}
                        rows={3}
                        value={card.originalText}
                        onChange={(e) => updateCard(card.localKey, { originalText: e.target.value })}
                        placeholder="Enter question text..."
                        className="text-sm devanagari-prose"
                      />
                    </div>
                  ) : (
                    <p
                      data-testid={`manual-question-text-${qNum}`}
                      className="text-sm sm:text-[15px] font-medium text-[#0F172A] dark:text-slate-100 whitespace-pre-wrap leading-relaxed devanagari-prose"
                    >
                      {card.originalText.trim() || (
                        <span className="italic text-[#DC2626]">
                          Missing question statement — click Edit Question to enter it.
                        </span>
                      )}
                    </p>
                  )}

                  {/* Options List or Inline Option Editor */}
                  {isEditingOpts ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      {OPTION_KEYS.map((optKey) => {
                        const fieldName = `option${optKey}` as
                          | 'optionA'
                          | 'optionB'
                          | 'optionC'
                          | 'optionD';
                        return (
                          <div key={optKey}>
                            <label className="block text-xs font-medium text-[#64748B] dark:text-slate-400 mb-1">
                              Option {optKey}
                            </label>
                            <Input
                              data-testid={`manual-edit-opt-${qNum}-${optKey}`}
                              value={card[fieldName]}
                              onChange={(e) =>
                                updateCard(card.localKey, { [fieldName]: e.target.value })
                              }
                              placeholder={`Enter Option ${optKey}...`}
                              className="devanagari-prose"
                            />
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {availableOpts.length > 0 ? (
                        <div className="space-y-1.5">
                          {availableOpts.map((optKey) => {
                            const optText = getOptionValue(card, optKey);
                            const isSelectedAns = card.correctAnswer === optKey;
                            return (
                              <div
                                key={optKey}
                                data-testid={`manual-option-row-${qNum}-${optKey}`}
                                className={`flex items-start gap-2.5 px-3 py-2 rounded-lg text-sm leading-relaxed devanagari-prose transition-colors ${
                                  isSelectedAns
                                    ? 'bg-blue-50/90 dark:bg-blue-950/40 text-[#0F172A] dark:text-white font-medium'
                                    : 'text-slate-700 dark:text-slate-300'
                                }`}
                              >
                                <span
                                  className={`font-semibold shrink-0 tabular-nums ${
                                    isSelectedAns
                                      ? 'text-[#2563EB] dark:text-blue-400'
                                      : 'text-[#64748B] dark:text-slate-400'
                                  }`}
                                >
                                  {optKey}.
                                </span>
                                <span className="whitespace-pre-wrap break-words flex-1">
                                  {optText}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="text-xs text-[#DC2626] dark:text-red-400">
                          No options detected for this question. Click Edit Options to enter options A–D.
                        </p>
                      )}

                      {missingOpts.length > 0 && availableOpts.length > 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-[#DC2626] dark:text-red-400">
                          <span>
                            Option{missingOpts.length > 1 ? 's' : ''} {missingOpts.join(', ')} missing — please edit options before publishing.
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setEditingOptionKeys((prev) => ({ ...prev, [card.localKey]: true }))
                            }
                            className="font-semibold text-[#2563EB] hover:underline cursor-pointer"
                          >
                            Edit Options
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Direct Correct Answer Selector Immediately Below Options */}
                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-semibold text-[#0F172A] dark:text-slate-200">
                        Correct Answer (सही उत्तर):
                      </span>
                      {card.correctAnswer ? (
                        <span className="text-[#16A34A] dark:text-emerald-400 font-semibold">
                          Option {card.correctAnswer} selected
                        </span>
                      ) : (
                        <span className="text-[#D97706] dark:text-amber-400">
                          Not selected
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {availableOpts.length > 0 ? (
                        availableOpts.map((optKey) => {
                          const isSelected = card.correctAnswer === optKey;
                          return (
                            <button
                              key={optKey}
                              type="button"
                              aria-pressed={isSelected}
                              data-testid={`manual-answer-btn-${qNum}-${optKey}`}
                              onClick={() => updateCard(card.localKey, { correctAnswer: optKey })}
                              className={`min-h-[44px] min-w-[54px] flex-1 sm:flex-none px-4 py-2 rounded-lg border text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                                isSelected
                                  ? 'bg-[#2563EB] text-white border-[#2563EB] shadow-xs'
                                  : 'bg-white dark:bg-slate-900 text-[#0F172A] dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-[#2563EB] hover:text-[#2563EB]'
                              }`}
                            >
                              {isSelected && <Check className="w-3.5 h-3.5 shrink-0" />}
                              <span>{optKey}</span>
                            </button>
                          );
                        })
                      ) : (
                        <span className="text-xs text-[#64748B] dark:text-slate-400">
                          Add options first to select the correct answer
                        </span>
                      )}

                      {card.correctAnswer && (
                        <button
                          type="button"
                          onClick={() => updateCard(card.localKey, { correctAnswer: null })}
                          className="text-xs text-[#64748B] hover:text-[#DC2626] px-2 py-1 cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>

          {/* Concise Validation Attention List (shown when Publish is blocked) */}
          {publishAttentionList.length > 0 && (
            <Card
              data-testid="manual-publish-attention-list"
              className="p-4 sm:p-5 border-red-200 dark:border-red-900 bg-red-50/40 dark:bg-red-950/20 space-y-2.5"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-[#DC2626] dark:text-red-400">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Questions Requiring Attention ({publishAttentionList.length})</span>
              </div>
              <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
                {publishAttentionList.map((item) => (
                  <li key={item.localKey} className="flex items-start gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setCardFilter('all');
                        setTimeout(() => {
                          document
                            .getElementById(`manual-card-${item.localKey}`)
                            ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }, 50);
                      }}
                      className="font-semibold text-[#2563EB] hover:underline shrink-0 cursor-pointer tabular-nums"
                    >
                      Question {item.questionNumber}:
                    </button>
                    <span>{item.reasons.join(' · ')}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {/* Bottom Action Bar: ONLY Save as Draft & Publish Questions */}
          <Card className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-[#64748B] dark:text-slate-400 tabular-nums">
              {stats.unanswered === 0 && stats.missingOptions === 0 && stats.missingStatement === 0 ? (
                <span className="text-[#16A34A] dark:text-emerald-400 font-medium">
                  All {stats.total} question{stats.total === 1 ? '' : 's'} have options and answers selected — ready to publish.
                </span>
              ) : (
                <span>
                  {stats.answered}/{stats.total} answered · Save as Draft anytime, or resolve remaining items to publish.
                </span>
              )}
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
              <Button
                type="button"
                variant="secondary"
                size="lg"
                data-testid="manual-save-draft-btn"
                disabled={saving}
                onClick={() => handleSaveOrPublish(false)}
              >
                <Save className="w-4 h-4" />
                {saving ? 'Saving...' : 'Save as Draft'}
              </Button>

              <Button
                type="button"
                variant="primary"
                size="lg"
                data-testid="manual-publish-btn"
                disabled={saving}
                onClick={() => handleSaveOrPublish(true)}
              >
                <CheckCircle2 className="w-4 h-4" />
                {saving ? 'Publishing...' : 'Publish Questions'}
              </Button>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
