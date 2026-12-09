import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  BookOpen,
  Clock,
  Play,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react';
import type { AppSettings, Question, Quiz, QuizAttempt, Subject } from '../../types.ts';
import { formatDateTime, formatDuration } from '../../lib/utils.ts';
import { Button, Card, Dialog, EmptyState, Input, Select, StatusText } from '../ui/primitives.tsx';
import type { NavRoute } from '../AppShell.tsx';

export interface QuizStartConfig {
  quizId: string;
  questionCount: number;
  durationMinutes: number;
  orderMode: 'sequential' | 'random';
  positiveMarks: number;
  negativeMarks: number;
  mode: 'exam' | 'practice';
  selectedQuestionIds?: string[];
}

export interface DashboardAnalyticsSnapshot {
  summary: { completedTests: number; averageAccuracy: number; totalWrongQuestions: number };
  subjectPerformance: Array<{
    subjectId: string;
    subjectName: string;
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
    attempted: number;
    correct: number;
    incorrect: number;
    accuracyPct: number;
  }>;
  wrongQuestions: Array<
    Question & {
      lastSelectedAnswer: string | null;
      lastWrongAt: string;
      lastQuizTitle: string;
      wrongCount: number;
    }
  >;
}

export function QuizDashboard({
  quizzes,
  questions,
  attempts,
  analytics,
  settings,
  onNavigate,
  onSwitchToAdminUpload,
  onStartQuiz,
  onResumeAttempt,
  onViewAttemptResult,
  onRetakeWrongQuestions,
}: {
  quizzes: Quiz[];
  questions: Question[];
  attempts: QuizAttempt[];
  subjects: Subject[];
  analytics: DashboardAnalyticsSnapshot | null;
  settings: AppSettings;
  onNavigate: (route: NavRoute) => void;
  onSwitchToAdminUpload: () => void;
  onStartQuiz: (config: QuizStartConfig) => Promise<void>;
  onResumeAttempt: (attemptId: string) => void;
  onViewAttemptResult: (attemptId: string) => void;
  onRetakeWrongQuestions: (questionIds: string[], mode: 'exam' | 'practice') => Promise<void>;
}) {
  const [configQuiz, setConfigQuiz] = useState<Quiz | null>(null);
  const [perfTab, setPerfTab] = useState<'subjects' | 'chapters' | 'wrong'>('subjects');
  const [retakingWrong, setRetakingWrong] = useState(false);

  const publishedPapers = useMemo(() => quizzes.filter((q) => q.published), [quizzes]);
  const completedAttempts = useMemo(() => attempts.filter((a) => a.locked), [attempts]);
  const inProgressAttempts = useMemo(() => attempts.filter((a) => !a.locked), [attempts]);

  const attemptedPapersCount = useMemo(() => {
    const distinctIds = new Set(attempts.map((a) => a.quizId));
    return distinctIds.size;
  }, [attempts]);

  const completedPapersCount = useMemo(() => {
    const distinctCompletedIds = new Set(completedAttempts.map((a) => a.quizId));
    return distinctCompletedIds.size;
  }, [completedAttempts]);

  const avgAccuracyPct = useMemo(() => {
    if (completedAttempts.length === 0) return 0;
    const sum = completedAttempts.reduce((acc, a) => acc + a.accuracyPct, 0);
    return Number((sum / completedAttempts.length).toFixed(1));
  }, [completedAttempts]);

  const handleRetakeWrong = async (mode: 'practice' | 'exam') => {
    const ids = analytics?.wrongQuestions.map((w) => w.id) ?? [];
    if (ids.length === 0) return;
    setRetakingWrong(true);
    try {
      await onRetakeWrongQuestions(ids, mode);
    } finally {
      setRetakingWrong(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-white">
            Question Zone Dashboard
          </h1>
          <p className="text-sm text-[#64748B] dark:text-slate-400 mt-1">
            Practice, attempt, and review your verified question papers and overall performance.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Button variant="secondary" onClick={() => onNavigate('available-quizzes')}>
            Browse Available Papers
          </Button>
          <Button
            variant="primary"
            disabled={publishedPapers.length === 0}
            onClick={() => {
              if (publishedPapers[0]) setConfigQuiz(publishedPapers[0]);
            }}
          >
            <Play className="w-4 h-4" />
            Start Paper
          </Button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="p-5">
          <p className="text-xs font-medium text-[#64748B] dark:text-slate-400">Total Available Papers</p>
          <p className="text-2xl font-bold text-[#0F172A] dark:text-white mt-2 tabular-nums">
            {publishedPapers.length}
          </p>
          <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1 tabular-nums">
            Ready for Practice or Exam mode
          </p>
        </Card>

        <Card className="p-5">
          <p className="text-xs font-medium text-[#64748B] dark:text-slate-400">Total Attempted Papers</p>
          <p className="text-2xl font-bold text-[#0F172A] dark:text-white mt-2 tabular-nums">
            {attemptedPapersCount}
          </p>
          <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1 tabular-nums">
            {attempts.length} total attempt{attempts.length === 1 ? '' : 's'}
          </p>
        </Card>

        <Card className="p-5">
          <p className="text-xs font-medium text-[#64748B] dark:text-slate-400">Completed Papers</p>
          <p className="text-2xl font-bold text-[#0F172A] dark:text-white mt-2 tabular-nums">
            {completedPapersCount}
          </p>
          <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1 tabular-nums">
            {completedAttempts.length} submitted · {inProgressAttempts.length} in progress
          </p>
        </Card>

        <Card className="p-5">
          <p className="text-xs font-medium text-[#64748B] dark:text-slate-400">Overall Performance</p>
          <p className="text-2xl font-bold text-[#0F172A] dark:text-white mt-2 tabular-nums">
            {completedAttempts.length > 0 ? `${avgAccuracyPct}%` : '—'}
          </p>
          <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1 tabular-nums">
            {analytics ? `${analytics.summary.totalWrongQuestions} missed question(s) to review` : 'Average accuracy'}
          </p>
        </Card>
      </div>

      {/* Active In-Progress Session Banner */}
      {inProgressAttempts.length > 0 && (
        <Card className="p-5 bg-blue-50/60 dark:bg-blue-950/20 border-blue-200 dark:border-blue-900">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <p className="text-xs font-semibold text-[#2563EB] dark:text-blue-400">Active Session in Progress</p>
              <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white mt-0.5">
                {inProgressAttempts[0].quizTitle}
              </h3>
              <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5 tabular-nums">
                {inProgressAttempts[0].totalQuestions} questions · {formatDuration(inProgressAttempts[0].timeRemainingSeconds)} remaining
              </p>
            </div>
            <Button variant="primary" size="sm" onClick={() => onResumeAttempt(inProgressAttempts[0].id)}>
              Resume Session
              <ArrowRight className="w-3.5 h-3.5" />
            </Button>
          </div>
        </Card>
      )}

      {/* Two-Column Split: Recent Available Papers & Recent Attempts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card className="p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">Recent Available Papers</h3>
            <button
              type="button"
              onClick={() => onNavigate('available-quizzes')}
              className="text-xs font-medium text-[#2563EB] hover:underline cursor-pointer"
            >
              View all
            </button>
          </div>
          {publishedPapers.length === 0 ? (
            <EmptyState
              icon={<SlidersHorizontal className="w-5 h-5" />}
              title="No published papers yet"
              description="Upload and verify a question paper in Admin Zone to start practicing here."
              action={
                <Button variant="primary" size="sm" onClick={onSwitchToAdminUpload}>
                  Go to Admin Upload
                </Button>
              }
            />
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {publishedPapers.slice(0, 5).map((paper) => {
                const subjLabel =
                  paper.detectedSubjects && paper.detectedSubjects.length > 0
                    ? paper.detectedSubjects.join(', ')
                    : paper.subjectName || 'Mixed Subjects';
                const totalMarks = paper.totalMarks ?? Number((paper.questionIds.length * paper.positiveMarks).toFixed(2));
                return (
                  <div key={paper.id} className="py-3.5 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#0F172A] dark:text-white truncate">{paper.title}</p>
                      <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5 truncate">
                        {subjLabel}
                      </p>
                      <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5 tabular-nums">
                        {paper.questionIds.length} Qs · {paper.durationMinutes} min · {totalMarks} marks
                      </p>
                    </div>
                    <Button variant="primary" size="sm" onClick={() => setConfigQuiz(paper)} className="shrink-0">
                      <Play className="w-3.5 h-3.5" />
                      Start
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">Recent Attempts</h3>
            <button
              type="button"
              onClick={() => onNavigate('quiz-history')}
              className="text-xs font-medium text-[#2563EB] hover:underline cursor-pointer"
            >
              View history
            </button>
          </div>
          {completedAttempts.length === 0 ? (
            <div className="py-10 text-center text-sm text-[#64748B] dark:text-slate-400">
              No completed paper attempts yet. Start any available paper to track your progress.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {completedAttempts.slice(0, 5).map((att) => (
                <div key={att.id} className="py-3.5 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#0F172A] dark:text-white truncate">{att.quizTitle}</p>
                    <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5 tabular-nums">
                      {formatDateTime(att.submittedAt)} · {att.correctCount}/{att.totalQuestions} correct ·{' '}
                      <span className="capitalize">{att.mode}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <div className="text-right tabular-nums">
                      <p className="text-sm font-semibold text-[#0F172A] dark:text-white">{att.accuracyPct}%</p>
                      <p className="text-xs text-[#64748B] dark:text-slate-400">{att.finalScore} pts</p>
                    </div>
                    <Button variant="secondary" size="sm" onClick={() => onViewAttemptResult(att.id)}>
                      View Result
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Overall Performance Summary (Subject-wise, Chapter-wise & Wrong Questions Retake) */}
      <Card className="p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <BarChart3 className="w-4 h-4 text-[#2563EB]" />
            <div>
              <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">
                Overall Performance Summary
              </h3>
              <p className="text-xs text-[#64748B] dark:text-slate-400">
                Accuracy breakdown across subjects, chapters, and previously missed questions.
              </p>
            </div>
          </div>

          <div className="inline-flex items-center p-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700">
            {(
              [
                ['subjects', 'Subjects'],
                ['chapters', 'Chapters'],
                ['wrong', `Wrong Questions (${analytics?.wrongQuestions.length ?? 0})`],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setPerfTab(id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  perfTab === id
                    ? 'bg-white dark:bg-slate-900 text-[#0F172A] dark:text-white shadow-2xs'
                    : 'text-[#64748B] dark:text-slate-400 hover:text-[#0F172A] dark:hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {perfTab === 'subjects' && (
          <>
            {!analytics || analytics.subjectPerformance.length === 0 ? (
              <p className="text-sm text-[#64748B] dark:text-slate-400 py-6 text-center">
                Complete a paper attempt to see subject-wise accuracy and speed metrics.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {analytics.subjectPerformance.map((s) => (
                  <div
                    key={s.subjectId}
                    className="p-4 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/30 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-[#0F172A] dark:text-white truncate">
                        {s.subjectName}
                      </span>
                      <span className="text-sm font-bold text-[#2563EB] tabular-nums">{s.accuracyPct}%</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-[#2563EB] rounded-full"
                        style={{ width: `${Math.min(100, s.accuracyPct)}%` }}
                      />
                    </div>
                    <p className="text-xs text-[#64748B] dark:text-slate-400 tabular-nums">
                      {s.correct} correct · {s.incorrect} wrong · {s.avgTimeSeconds}s avg
                    </p>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {perfTab === 'chapters' && (
          <>
            {!analytics || analytics.chapterPerformance.length === 0 ? (
              <p className="text-sm text-[#64748B] dark:text-slate-400 py-6 text-center">
                No chapter-tagged question attempts recorded yet.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm min-w-[540px]">
                  <thead className="text-xs text-[#64748B] dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                    <tr>
                      <th className="py-2.5 pr-4 font-medium">Chapter / Topic</th>
                      <th className="py-2.5 px-3 font-medium">Subject</th>
                      <th className="py-2.5 px-3 font-medium text-right">Attempted</th>
                      <th className="py-2.5 px-3 font-medium text-right">Correct</th>
                      <th className="py-2.5 pl-3 font-medium text-right">Accuracy</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {analytics.chapterPerformance.map((c) => (
                      <tr key={c.chapterId}>
                        <td className="py-2.5 pr-4 font-medium text-[#0F172A] dark:text-white">{c.chapterName}</td>
                        <td className="py-2.5 px-3 text-xs text-[#64748B] dark:text-slate-400">{c.subjectName}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{c.attempted}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{c.correct}</td>
                        <td className="py-2.5 pl-3 text-right font-semibold tabular-nums text-[#2563EB]">
                          {c.accuracyPct}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {perfTab === 'wrong' && (
          <div className="space-y-4">
            {!analytics || analytics.wrongQuestions.length === 0 ? (
              <p className="text-sm text-[#64748B] dark:text-slate-400 py-6 text-center">
                No incorrect answers logged yet.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-[#64748B] dark:text-slate-400">
                    {analytics.wrongQuestions.length} unique question(s) answered incorrectly across submitted attempts.
                  </p>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={retakingWrong}
                      onClick={() => handleRetakeWrong('practice')}
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Practice Wrong Questions
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={retakingWrong}
                      onClick={() => handleRetakeWrong('exam')}
                    >
                      <Play className="w-3.5 h-3.5" />
                      Exam Retake
                    </Button>
                  </div>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-72 overflow-y-auto">
                  {analytics.wrongQuestions.slice(0, 12).map((wq) => (
                    <div key={wq.id} className="py-3 flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <p className="text-xs text-[#64748B] dark:text-slate-400">
                          {wq.subjectName || 'Unclassified'} · {wq.sourcePaperName} · Missed {wq.wrongCount}x
                        </p>
                        <p className="text-sm text-[#0F172A] dark:text-white mt-0.5 line-clamp-2 devanagari-prose">
                          {wq.originalText}
                        </p>
                      </div>
                      <StatusText tone="danger" label={`Marked ${wq.lastSelectedAnswer ?? '—'} · Key ${wq.correctAnswer ?? '—'}`} />
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </Card>

      {/* Start Paper Modal (Practice Mode vs Exam Mode) */}
      {configQuiz && (
        <QuizConfigModal
          quiz={configQuiz}
          allQuestions={questions}
          settings={settings}
          onClose={() => setConfigQuiz(null)}
          onStart={async (cfg) => {
            await onStartQuiz(cfg);
            setConfigQuiz(null);
          }}
        />
      )}
    </div>
  );
}

export function QuizConfigModal({
  quiz,
  allQuestions,
  settings,
  onClose,
  onStart,
}: {
  quiz: Quiz;
  allQuestions: Question[];
  settings: AppSettings;
  onClose: () => void;
  onStart: (cfg: QuizStartConfig) => Promise<void>;
}) {
  const quizQuestions = useMemo(() => {
    const idSet = new Set(quiz.questionIds);
    return allQuestions.filter((q) => idSet.has(q.id));
  }, [quiz, allQuestions]);

  const [selectionScope, setSelectionScope] = useState<'all' | 'selected'>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>(quiz.questionIds);
  const [questionCount, setQuestionCount] = useState<number>(quiz.questionIds.length);
  const [durationMinutes, setDurationMinutes] = useState<number>(
    quiz.durationMinutes || settings.defaultDurationMinutes
  );
  const [orderMode, setOrderMode] = useState<'sequential' | 'random'>(quiz.orderMode);
  const [positiveMarks, setPositiveMarks] = useState<number>(quiz.positiveMarks);
  const [negativeMarks, setNegativeMarks] = useState<number>(quiz.negativeMarks);
  const [mode, setMode] = useState<'exam' | 'practice'>(quiz.mode);
  const [starting, setStarting] = useState(false);

  const availablePoolCount = selectionScope === 'all' ? quiz.questionIds.length : selectedIds.length;

  const toggleId = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleLaunch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (availablePoolCount === 0) return;
    setStarting(true);
    try {
      await onStart({
        quizId: quiz.id,
        questionCount: Math.min(Math.max(1, questionCount), availablePoolCount),
        durationMinutes: Math.max(1, durationMinutes),
        orderMode,
        positiveMarks,
        negativeMarks,
        mode,
        selectedQuestionIds: selectionScope === 'selected' ? selectedIds : undefined,
      });
    } finally {
      setStarting(false);
    }
  };

  return (
    <Dialog open onClose={onClose} title={`Start Paper: ${quiz.title}`} maxWidth="max-w-2xl">
      <form onSubmit={handleLaunch} className="space-y-5">
        {/* Prominent Mode Selector: Practice Mode vs Exam Mode */}
        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
            Select Mode
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              data-testid="mode-select-practice"
              onClick={() => setMode('practice')}
              className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                mode === 'practice'
                  ? 'border-[#2563EB] bg-blue-50/70 dark:bg-blue-950/40'
                  : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-[#2563EB]" />
                <span className="text-sm font-semibold text-[#0F172A] dark:text-white">Practice Mode</span>
              </div>
              <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1">
                Immediate feedback on selected answers while practicing at your own pace.
              </p>
            </button>

            <button
              type="button"
              data-testid="mode-select-exam"
              onClick={() => setMode('exam')}
              className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                mode === 'exam'
                  ? 'border-[#2563EB] bg-blue-50/70 dark:bg-blue-950/40'
                  : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#2563EB]" />
                <span className="text-sm font-semibold text-[#0F172A] dark:text-white">Exam Mode</span>
              </div>
              <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1">
                Timed examination with answer keys strictly locked until submission.
              </p>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Question Order
            </label>
            <Select value={orderMode} onChange={(e) => setOrderMode(e.target.value as 'sequential' | 'random')}>
              <option value="sequential">Sequential Order</option>
              <option value="random">Random Shuffled Order</option>
            </Select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Time Duration (Minutes)
            </label>
            <Input
              type="number"
              min={1}
              max={360}
              value={durationMinutes}
              onChange={(e) => setDurationMinutes(Number(e.target.value) || 1)}
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Number of Questions (Max {availablePoolCount})
            </label>
            <Input
              type="number"
              min={1}
              max={Math.max(1, availablePoolCount)}
              value={questionCount}
              onChange={(e) => setQuestionCount(Number(e.target.value) || 1)}
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Positive (+)
              </label>
              <Input
                type="number"
                step="0.25"
                min={0}
                value={positiveMarks}
                onChange={(e) => setPositiveMarks(Number(e.target.value))}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Negative (−)
              </label>
              <Input
                type="number"
                step="0.05"
                min={0}
                value={negativeMarks}
                onChange={(e) => setNegativeMarks(Number(e.target.value))}
              />
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Question Scope
          </label>
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                name="scope"
                checked={selectionScope === 'all'}
                onChange={() => {
                  setSelectionScope('all');
                  setQuestionCount(quiz.questionIds.length);
                }}
              />
              All Questions ({quiz.questionIds.length})
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                name="scope"
                checked={selectionScope === 'selected'}
                onChange={() => setSelectionScope('selected')}
              />
              Selected Questions ({selectedIds.length})
            </label>
          </div>

          {selectionScope === 'selected' && (
            <div className="max-h-44 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-100 dark:divide-slate-800 mt-2">
              {quizQuestions.map((q) => (
                <label
                  key={q.id}
                  className="flex items-start gap-2.5 px-3 py-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(q.id)}
                    onChange={() => toggleId(q.id)}
                    className="mt-0.5"
                  />
                  <span className="font-medium text-slate-700 dark:text-slate-200 shrink-0">
                    Q{q.questionNumber}.
                  </span>
                  <span className="text-slate-600 dark:text-slate-400 line-clamp-1">{q.originalText}</span>
                </label>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={starting || availablePoolCount === 0}>
            <Play className="w-4 h-4" />
            {starting ? 'Starting...' : mode === 'practice' ? 'Begin Practice' : 'Begin Examination'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
