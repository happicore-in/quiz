import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eraser,
  Languages,
  Send,
} from 'lucide-react';
import type {
  AttemptDetail,
  OptionKey,
  QuestionPaletteStatus,
  QuestionResponse,
} from '../../types.ts';
import { api } from '../../lib/api.ts';
import { cn, formatDuration } from '../../lib/utils.ts';
import { Button, Card, Dialog } from '../ui/primitives.tsx';

export function QuizEngine({
  attemptId,
  initialLanguage = 'original',
  onSubmitted,
  onExitToDashboard,
}: {
  attemptId: string;
  initialLanguage?: 'original' | 'english' | 'bilingual';
  onSubmitted: (detail: AttemptDetail) => void;
  onExitToDashboard: () => void;
}) {
  const [detail, setDetail] = useState<AttemptDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [currentIndex, setCurrentIndex] = useState(0);
  const [responses, setResponses] = useState<Record<string, QuestionResponse>>({});
  const [timeRemaining, setTimeRemaining] = useState(0);
  const [langMode, setLangMode] = useState<'original' | 'english' | 'bilingual'>(initialLanguage);
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string>('');

  const timeRef = useRef(0);
  const responsesRef = useRef<Record<string, QuestionResponse>>({});
  const currentQuestionRef = useRef<AttemptDetail['questions'][number] | null>(null);
  const submittedLockRef = useRef(false);
  const onSubmittedRef = useRef(onSubmitted);
  onSubmittedRef.current = onSubmitted;

  useEffect(() => {
    timeRef.current = timeRemaining;
  }, [timeRemaining]);

  useEffect(() => {
    responsesRef.current = responses;
  }, [responses]);

  const currentQuestion = detail?.questions[currentIndex] ?? null;
  useEffect(() => {
    currentQuestionRef.current = currentQuestion;
  }, [currentQuestion]);

  const performSubmit = useCallback(
    async (timedOut: boolean) => {
      if (submittedLockRef.current) return;
      submittedLockRef.current = true;
      setSubmitting(true);
      try {
        const activeQ = currentQuestionRef.current;
        if (activeQ) {
          const curResp = responsesRef.current[activeQ.id];
          if (curResp) {
            await api.saveResponse(attemptId, activeQ.id, {
              selectedAnswer: curResp.selectedAnswer,
              status: curResp.status,
              timeSpentSeconds: curResp.timeSpentSeconds,
              timeRemainingSeconds: timeRef.current,
            });
          }
        }
        const finalDetail = await api.submitAttempt(attemptId, {
          timedOut,
          timeRemainingSeconds: timeRef.current,
        });
        onSubmittedRef.current(finalDetail);
      } catch (err) {
        submittedLockRef.current = false;
        setErrorMsg(err instanceof Error ? err.message : 'Submission failed.');
      } finally {
        setSubmitting(false);
      }
    },
    [attemptId]
  );

  // Load attempt state (survives page refresh)
  useEffect(() => {
    let active = true;
    submittedLockRef.current = false;
    setLoading(true);
    api
      .getAttemptDetail(attemptId)
      .then((res) => {
        if (!active) return;
        if (res.attempt.locked) {
          onSubmittedRef.current(res);
          return;
        }
        setDetail(res);
        setResponses(res.responses);
        responsesRef.current = res.responses;
        setTimeRemaining(res.attempt.timeRemainingSeconds);
        timeRef.current = res.attempt.timeRemainingSeconds;
        if (res.attempt.timeRemainingSeconds <= 0) {
          performSubmit(true);
        }
      })
      .catch((err) => {
        if (!active) return;
        setErrorMsg(err instanceof Error ? err.message : 'Unable to load examination session.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [attemptId, performSubmit]);

  // Mark visited if not_visited when landing on a question
  useEffect(() => {
    if (!detail || !currentQuestion) return;
    const resp = responsesRef.current[currentQuestion.id];
    if (resp && resp.status === 'not_visited') {
      const next: QuestionResponse = { ...resp, status: 'not_answered' };
      setResponses((prev) => ({ ...prev, [currentQuestion.id]: next }));
      api
        .saveResponse(attemptId, currentQuestion.id, {
          selectedAnswer: next.selectedAnswer,
          status: 'not_answered',
          timeSpentSeconds: next.timeSpentSeconds,
          timeRemainingSeconds: timeRef.current,
        })
        .catch(() => {});
    }
  }, [attemptId, currentIndex, currentQuestion, detail]);

  // Accurate 1-second timer (does NOT reset when changing questions) + periodic 5s autosync
  useEffect(() => {
    if (!detail || detail.attempt.locked) return;
    let tickCount = 0;

    const timer = window.setInterval(() => {
      tickCount++;
      const nextTime = Math.max(0, timeRef.current - 1);
      timeRef.current = nextTime;
      setTimeRemaining(nextTime);
      if (nextTime === 0) {
        window.clearInterval(timer);
        void performSubmit(true);
        return;
      }

      const activeQ = currentQuestionRef.current;
      if (activeQ) {
        setResponses((prev) => {
          const cur = prev[activeQ.id];
          if (!cur) return prev;
          const updated = { ...cur, timeSpentSeconds: cur.timeSpentSeconds + 1 };
          const nextMap = { ...prev, [activeQ.id]: updated };
          responsesRef.current = nextMap;

          if (tickCount % 5 === 0) {
            api
              .saveResponse(attemptId, activeQ.id, {
                selectedAnswer: updated.selectedAnswer,
                status: updated.status,
                timeSpentSeconds: updated.timeSpentSeconds,
                timeRemainingSeconds: timeRef.current,
              })
              .catch(() => {});
          }
          return nextMap;
        });
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [attemptId, detail, performSubmit]);

  // Warn before accidental tab close
  useEffect(() => {
    if (!detail || detail.attempt.locked) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [detail]);

  const persistQuestionState = async (
    qId: string,
    selectedAnswer: OptionKey | null,
    status: QuestionPaletteStatus
  ) => {
    const existing = responsesRef.current[qId];
    const timeSpent = existing?.timeSpentSeconds ?? 0;
    const optimistic: QuestionResponse = {
      id: existing?.id ?? '',
      attemptId,
      questionId: qId,
      selectedAnswer,
      status,
      timeSpentSeconds: timeSpent,
      isCorrect: existing?.isCorrect ?? null,
      updatedAt: new Date().toISOString(),
    };
    setResponses((prev) => ({ ...prev, [qId]: optimistic }));
    try {
      const res = await api.saveResponse(attemptId, qId, {
        selectedAnswer,
        status,
        timeSpentSeconds: timeSpent,
        timeRemainingSeconds: timeRef.current,
      });
      setResponses((prev) => ({
        ...prev,
        [qId]: { ...optimistic, isCorrect: res.isCorrect },
      }));
      setSaveNotice('Saved');
      window.setTimeout(() => setSaveNotice(''), 1200);
    } catch {
      setSaveNotice('Save retrying...');
    }
  };

  const handleSelectOption = (opt: OptionKey) => {
    if (!currentQuestion) return;
    const cur = responses[currentQuestion.id];
    const nextStatus: QuestionPaletteStatus =
      cur?.status === 'marked_review' || cur?.status === 'answered_marked' ? 'answered_marked' : 'answered';
    persistQuestionState(currentQuestion.id, opt, nextStatus);
  };

  const handleClearResponse = () => {
    if (!currentQuestion) return;
    const cur = responses[currentQuestion.id];
    const nextStatus: QuestionPaletteStatus =
      cur?.status === 'answered_marked' || cur?.status === 'marked_review' ? 'marked_review' : 'not_answered';
    persistQuestionState(currentQuestion.id, null, nextStatus);
  };

  const handleMarkForReview = () => {
    if (!currentQuestion) return;
    const cur = responses[currentQuestion.id];
    const hasAns = Boolean(cur?.selectedAnswer);
    const nextStatus: QuestionPaletteStatus = hasAns ? 'answered_marked' : 'marked_review';
    persistQuestionState(currentQuestion.id, cur?.selectedAnswer ?? null, nextStatus);
    if (detail && currentIndex < detail.questions.length - 1) {
      setCurrentIndex((i) => i + 1);
    }
  };

  const handleSaveAndNext = async () => {
    if (!currentQuestion || !detail) return;
    const cur = responses[currentQuestion.id];
    const nextStatus: QuestionPaletteStatus = cur?.selectedAnswer
      ? cur.status === 'answered_marked'
        ? 'answered_marked'
        : 'answered'
      : cur?.status === 'marked_review'
        ? 'marked_review'
        : 'not_answered';
    await persistQuestionState(currentQuestion.id, cur?.selectedAnswer ?? null, nextStatus);
    if (currentIndex < detail.questions.length - 1) {
      setCurrentIndex((i) => i + 1);
    }
  };

  const paletteCounts = useMemo(() => {
    const counts = {
      not_visited: 0,
      not_answered: 0,
      answered: 0,
      marked_review: 0,
      answered_marked: 0,
    };
    if (!detail) return counts;
    for (const q of detail.questions) {
      const st = responses[q.id]?.status ?? 'not_visited';
      counts[st]++;
    }
    return counts;
  }, [detail, responses]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC] dark:bg-slate-950 text-sm text-[#64748B]">
        Loading examination interface...
      </div>
    );
  }

  if (errorMsg || !detail || !currentQuestion) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-[#F8FAFC] dark:bg-slate-950 p-6 gap-4">
        <AlertCircle className="w-8 h-8 text-[#DC2626]" />
        <p className="text-sm text-[#0F172A] dark:text-white">{errorMsg || 'Attempt could not be loaded.'}</p>
        <Button variant="secondary" onClick={onExitToDashboard}>
          Back to Dashboard
        </Button>
      </div>
    );
  }

  const curResp = responses[currentQuestion.id];
  const isPractice = detail.attempt.mode === 'practice';
  const showEnglish = langMode === 'english' && Boolean(currentQuestion.englishTranslation);
  const showBilingual = langMode === 'bilingual' && Boolean(currentQuestion.englishTranslation);

  return (
    <div className="min-h-screen bg-[#F8FAFC] dark:bg-slate-950 text-[#0F172A] dark:text-slate-100 flex flex-col">
      {/* Top Exam Bar */}
      <header className="min-h-16 py-2 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 sm:px-4 lg:px-8 flex flex-wrap items-center justify-between gap-2.5 sm:gap-4 sticky top-0 z-30">
        <div className="min-w-0 flex-1">
          <h1 className="text-sm sm:text-base font-bold text-[#0F172A] dark:text-white truncate">
            {detail.attempt.quizTitle}
          </h1>
          <p className="text-xs text-[#64748B] dark:text-slate-400 tabular-nums">
            {isPractice ? 'Practice Mode' : 'Examination Mode'} · +{detail.attempt.positiveMarks} / -{detail.attempt.negativeMarks}
            {saveNotice ? ` · ${saveNotice}` : ''}
          </p>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          {/* Language Switcher (Desktop/Tablet) */}
          <div className="hidden sm:flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
            <Languages className="w-3.5 h-3.5 text-slate-500 ml-1.5" />
            {(
              [
                ['original', 'Original'],
                ['english', 'English'],
                ['bilingual', 'Both'],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                onClick={() => setLangMode(m)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                  langMode === m
                    ? 'bg-white dark:bg-slate-700 text-[#0F172A] dark:text-white shadow-xs'
                    : 'text-[#64748B] dark:text-slate-400'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Countdown Timer */}
          <div
            className={cn(
              'flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3.5 py-1.5 rounded-lg border font-mono-tabular text-xs sm:text-sm font-semibold',
              timeRemaining <= 120
                ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-[#DC2626]'
                : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-[#0F172A] dark:text-white'
            )}
          >
            <Clock className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
            <span>{formatDuration(timeRemaining)}</span>
          </div>

          <Button variant="primary" size="sm" onClick={() => setShowSubmitModal(true)}>
            <Send className="w-3.5 h-3.5" />
            <span className="hidden xs:inline sm:inline">Submit</span>
            <span className="hidden md:inline"> Test</span>
          </Button>
        </div>
      </header>

      {/* Main Two-Zone Exam Stage */}
      <div className="flex-1 max-w-[1400px] w-full mx-auto p-3 sm:p-4 lg:p-6 grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 items-start">
        {/* Question Viewport (Left 8 cols) */}
        <Card className="lg:col-span-8 p-4 sm:p-6 space-y-5 sm:space-y-6">
          {/* Mobile Language Switcher */}
          <div className="flex sm:hidden items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
            <span className="text-xs text-[#64748B] flex items-center gap-1">
              <Languages className="w-3.5 h-3.5" /> Display
            </span>
            <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg">
              {(
                [
                  ['original', 'Original'],
                  ['english', 'English'],
                  ['bilingual', 'Both'],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setLangMode(m)}
                  className={`px-2 py-1 text-[11px] font-medium rounded cursor-pointer ${
                    langMode === m
                      ? 'bg-white dark:bg-slate-700 text-[#0F172A] dark:text-white shadow-xs'
                      : 'text-[#64748B] dark:text-slate-400'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-3">
              <span className="text-sm font-bold text-[#2563EB] tabular-nums">
                Question {currentIndex + 1} of {detail.questions.length}
              </span>
              <span className="text-xs text-[#64748B] dark:text-slate-400">
                {currentQuestion.subjectName}
                {currentQuestion.chapterName ? ` · ${currentQuestion.chapterName}` : ''}
              </span>
            </div>
            <span className="text-xs text-[#64748B] dark:text-slate-400 font-mono-tabular">
              Time on Q: {formatDuration(curResp?.timeSpentSeconds ?? 0)}
            </span>
          </div>

          {/* Question Stem */}
          <div className="space-y-3">
            {!showEnglish && (
              <p className="text-base leading-relaxed font-medium text-[#0F172A] dark:text-white devanagari-prose whitespace-pre-wrap">
                {currentQuestion.originalText}
              </p>
            )}
            {(showEnglish || showBilingual) && currentQuestion.englishTranslation && (
              <p className="text-sm leading-relaxed text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-950/50 border border-slate-200/80 dark:border-slate-800 rounded-lg p-3.5 whitespace-pre-wrap">
                {currentQuestion.englishTranslation}
              </p>
            )}
            {langMode === 'english' && !currentQuestion.englishTranslation && (
              <p className="text-xs text-[#64748B]">No separate English translation stored for this question.</p>
            )}
          </div>

          {/* 4 Options */}
          <div className="space-y-3">
            {(
              [
                ['A', currentQuestion.optionA, currentQuestion.optionAEn],
                ['B', currentQuestion.optionB, currentQuestion.optionBEn],
                ['C', currentQuestion.optionC, currentQuestion.optionCEn],
                ['D', currentQuestion.optionD, currentQuestion.optionDEn],
              ] as const
            ).map(([optKey, text, enText]) => {
              const selected = curResp?.selectedAnswer === optKey;
              const practiceCorrect = isPractice && selected && curResp?.isCorrect === true;
              const practiceWrong = isPractice && selected && curResp?.isCorrect === false;
              const revealRightInPractice =
                isPractice && curResp?.selectedAnswer && currentQuestion.correctAnswer === optKey;

              return (
                <button
                  key={optKey}
                  type="button"
                  onClick={() => handleSelectOption(optKey)}
                  className={cn(
                    'w-full text-left p-4 rounded-xl border transition-colors flex items-start gap-3.5 cursor-pointer',
                    practiceCorrect || revealRightInPractice
                      ? 'border-[#16A34A] bg-emerald-50/70 dark:bg-emerald-950/30'
                      : practiceWrong
                        ? 'border-[#DC2626] bg-red-50/70 dark:bg-red-950/30'
                        : selected
                          ? 'border-[#2563EB] bg-blue-50/70 dark:bg-blue-950/40'
                          : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  )}
                >
                  <span
                    className={cn(
                      'w-7 h-7 rounded-lg text-xs font-bold flex items-center justify-center shrink-0 border',
                      selected
                        ? 'bg-[#2563EB] text-white border-[#2563EB]'
                        : 'bg-slate-50 dark:bg-slate-800 text-[#0F172A] dark:text-slate-200 border-slate-200 dark:border-slate-700'
                    )}
                  >
                    {optKey}
                  </span>
                  <div className="min-w-0 flex-1 devanagari-prose text-sm text-[#0F172A] dark:text-slate-100">
                    <p>{showEnglish && enText ? enText : text}</p>
                    {showBilingual && enText && <p className="text-xs text-[#64748B] mt-1">{enText}</p>}
                  </div>
                </button>
              );
            })}
          </div>

          {isPractice && curResp?.selectedAnswer && currentQuestion.explanation && (
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 space-y-1">
              <p className="font-semibold text-[#0F172A] dark:text-white">Source Explanation</p>
              <p className="whitespace-pre-wrap">{currentQuestion.explanation}</p>
            </div>
          )}

          {/* Action Footer */}
          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={currentIndex === 0}
                onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
              >
                <ChevronLeft className="w-4 h-4" />
                Previous
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={handleClearResponse}>
                <Eraser className="w-3.5 h-3.5" />
                Clear Response
              </Button>
              <Button type="button" variant="secondary" size="sm" onClick={handleMarkForReview}>
                <Bookmark className="w-3.5 h-3.5" />
                Mark for Review
              </Button>
            </div>

            <Button type="button" variant="primary" size="md" onClick={handleSaveAndNext}>
              {currentIndex === detail.questions.length - 1 ? 'Save Answer' : 'Save & Next'}
              {currentIndex < detail.questions.length - 1 && <ChevronRight className="w-4 h-4" />}
            </Button>
          </div>
        </Card>

        {/* Question Palette (Right 4 cols) */}
        <Card className="lg:col-span-4 p-4 sm:p-5 space-y-5 lg:sticky lg:top-24">
          <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">Question Palette</h3>

          {/* Status Legend with Explicit Counts */}
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="w-3.5 h-3.5 rounded bg-[#16A34A] inline-block shrink-0" />
              <span className="tabular-nums">Answered ({paletteCounts.answered})</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-3.5 h-3.5 rounded bg-[#DC2626] inline-block shrink-0" />
              <span className="tabular-nums">Not Answered ({paletteCounts.not_answered})</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-3.5 h-3.5 rounded bg-amber-500 inline-block shrink-0" />
              <span className="tabular-nums">Marked ({paletteCounts.marked_review})</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-3.5 h-3.5 rounded bg-[#2563EB] inline-block shrink-0" />
              <span className="tabular-nums">Ans & Marked ({paletteCounts.answered_marked})</span>
            </div>
            <div className="flex items-center gap-2 col-span-2">
              <span className="w-3.5 h-3.5 rounded bg-slate-200 dark:bg-slate-700 inline-block shrink-0" />
              <span className="tabular-nums">Not Visited ({paletteCounts.not_visited})</span>
            </div>
          </div>

          {/* Number Grid */}
          <div className="grid grid-cols-5 sm:grid-cols-6 lg:grid-cols-5 gap-2 max-h-72 overflow-y-auto pt-2 border-t border-slate-100 dark:border-slate-800">
            {detail.questions.map((q, idx) => {
              const st = responses[q.id]?.status ?? 'not_visited';
              const isCurrent = idx === currentIndex;
              const paletteStyles: Record<QuestionPaletteStatus, string> = {
                not_visited: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700',
                not_answered: 'bg-[#DC2626] text-white border-[#DC2626]',
                answered: 'bg-[#16A34A] text-white border-[#16A34A]',
                marked_review: 'bg-amber-500 text-white border-amber-500',
                answered_marked: 'bg-[#2563EB] text-white border-[#2563EB]',
              };

              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => setCurrentIndex(idx)}
                  className={cn(
                    'h-9 rounded-lg text-xs font-semibold border tabular-nums transition-transform cursor-pointer',
                    paletteStyles[st],
                    isCurrent && 'ring-2 ring-offset-1 ring-[#0F172A] dark:ring-white'
                  )}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
            <Button variant="primary" className="w-full" onClick={() => setShowSubmitModal(true)}>
              <CheckCircle2 className="w-4 h-4" />
              Review & Submit Test
            </Button>
          </div>
        </Card>
      </div>

      {/* Submit Confirmation Dialog */}
      <Dialog
        open={showSubmitModal}
        onClose={() => setShowSubmitModal(false)}
        title="Confirm Test Submission"
        subtitle="Once submitted, your answers will be locked and your scorecard will be calculated."
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50">
              <p className="text-[#64748B]">Answered</p>
              <p className="text-lg font-bold text-[#16A34A] tabular-nums mt-0.5">
                {paletteCounts.answered + paletteCounts.answered_marked}
              </p>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/50">
              <p className="text-[#64748B]">Unattempted</p>
              <p className="text-lg font-bold text-[#DC2626] tabular-nums mt-0.5">
                {paletteCounts.not_answered + paletteCounts.not_visited + paletteCounts.marked_review}
              </p>
            </div>
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <Button variant="secondary" onClick={() => setShowSubmitModal(false)}>
              Continue Test
            </Button>
            <Button variant="primary" disabled={submitting} onClick={() => performSubmit(false)}>
              {submitting ? 'Submitting...' : 'Confirm & Submit'}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
