import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CheckCircle2, Play, RotateCcw, TrendingUp, XCircle } from 'lucide-react';
import type { AttemptDetail, Question } from '../../types.ts';
import { api } from '../../lib/api.ts';
import { cn, formatDateTime, formatDuration } from '../../lib/utils.ts';
import { Button, Card, EmptyState, StatusText } from '../ui/primitives.tsx';

export interface AnalyticsOverviewData {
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
}

function DonutBreakdown({
  correct,
  incorrect,
  skipped,
}: {
  correct: number;
  incorrect: number;
  skipped: number;
}) {
  const total = Math.max(1, correct + incorrect + skipped);
  const r = 46;
  const c = 2 * Math.PI * r;
  const correctLen = (correct / total) * c;
  const incorrectLen = (incorrect / total) * c;
  const skippedLen = (skipped / total) * c;

  return (
    <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-6">
      <svg width="124" height="124" viewBox="0 0 124 124" className="shrink-0">
        <circle cx="62" cy="62" r={r} fill="none" stroke="currentColor" strokeWidth="14" className="text-slate-100 dark:text-slate-800" />
        <circle
          cx="62"
          cy="62"
          r={r}
          fill="none"
          stroke="#16A34A"
          strokeWidth="14"
          strokeDasharray={`${correctLen} ${c}`}
          strokeDashoffset={0}
          transform="rotate(-90 62 62)"
        />
        <circle
          cx="62"
          cy="62"
          r={r}
          fill="none"
          stroke="#DC2626"
          strokeWidth="14"
          strokeDasharray={`${incorrectLen} ${c}`}
          strokeDashoffset={-correctLen}
          transform="rotate(-90 62 62)"
        />
        <circle
          cx="62"
          cy="62"
          r={r}
          fill="none"
          stroke="#94A3B8"
          strokeWidth="14"
          strokeDasharray={`${skippedLen} ${c}`}
          strokeDashoffset={-(correctLen + incorrectLen)}
          transform="rotate(-90 62 62)"
          className="opacity-55"
        />
        <text x="62" y="59" textAnchor="middle" className="fill-[#0F172A] dark:fill-white text-sm font-bold tabular-nums">
          {correct + incorrect + skipped}
        </text>
        <text x="62" y="75" textAnchor="middle" className="fill-[#64748B] text-[10px]">
          Questions
        </text>
      </svg>

      <div className="space-y-2 text-xs">
        <div className="flex items-center gap-2">
          <span className="w-3 h-3 rounded-sm bg-[#16A34A]" />
          <span className="text-slate-600 dark:text-slate-300">Correct:</span>
          <span className="font-semibold tabular-nums">{correct}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-3 h-3 rounded-sm bg-[#DC2626]" />
          <span className="text-slate-600 dark:text-slate-300">Incorrect:</span>
          <span className="font-semibold tabular-nums">{incorrect}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-3 h-3 rounded-sm bg-slate-300 dark:bg-slate-600" />
          <span className="text-slate-600 dark:text-slate-300">Skipped:</span>
          <span className="font-semibold tabular-nums">{skipped}</span>
        </div>
      </div>
    </div>
  );
}

export function AttemptResultView({
  detail,
  onBack,
  onRetakeWrong,
}: {
  detail: AttemptDetail;
  onBack: () => void;
  onRetakeWrong: (questionIds: string[], title: string) => Promise<void>;
}) {
  const { attempt, questions, responses } = detail;
  const [filter, setFilter] = useState<'all' | 'correct' | 'incorrect' | 'skipped'>('all');
  const [retaking, setRetaking] = useState(false);

  const wrongIds = useMemo(
    () => questions.filter((q) => responses[q.id]?.isCorrect === false).map((q) => q.id),
    [questions, responses]
  );

  const filteredQuestions = useMemo(() => {
    return questions.filter((q) => {
      const r = responses[q.id];
      if (filter === 'correct') return r?.isCorrect === true;
      if (filter === 'incorrect') return r?.isCorrect === false;
      if (filter === 'skipped') return !r?.selectedAnswer;
      return true;
    });
  }, [questions, responses, filter]);

  const maxTime = useMemo(
    () => Math.max(10, ...questions.map((q) => responses[q.id]?.timeSpentSeconds ?? 0)),
    [questions, responses]
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Button variant="secondary" size="sm" onClick={onBack}>
            <ArrowLeft className="w-4 h-4" />
            Back
          </Button>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-[#0F172A] dark:text-white">{attempt.quizTitle}</h1>
            <p className="text-xs text-[#64748B] dark:text-slate-400 tabular-nums">
              Submitted {formatDateTime(attempt.submittedAt)} · Time taken {formatDuration(attempt.totalTimeTakenSeconds)}
            </p>
          </div>
        </div>

        {wrongIds.length > 0 && (
          <Button
            variant="primary"
            size="sm"
            disabled={retaking}
            onClick={async () => {
              setRetaking(true);
              try {
                await onRetakeWrong(wrongIds, `Retake Wrong: ${attempt.quizTitle}`);
              } finally {
                setRetaking(false);
              }
            }}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {retaking ? 'Preparing...' : `Retake ${wrongIds.length} Incorrect Question(s)`}
          </Button>
        )}
      </div>

      {/* Scorecard Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <Card className="p-4">
          <p className="text-xs text-[#64748B]">Final Score</p>
          <p className="text-xl font-bold text-[#2563EB] tabular-nums mt-1">{attempt.finalScore}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-[#64748B]">Accuracy</p>
          <p className="text-xl font-bold text-[#0F172A] dark:text-white tabular-nums mt-1">{attempt.accuracyPct}%</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-[#64748B]">Attempted</p>
          <p className="text-xl font-bold text-[#0F172A] dark:text-white tabular-nums mt-1">
            {attempt.attemptedCount}/{attempt.totalQuestions}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-[#64748B]">Correct</p>
          <p className="text-xl font-bold text-[#16A34A] tabular-nums mt-1">
            {attempt.correctCount} (+{attempt.positiveScore})
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-[#64748B]">Incorrect</p>
          <p className="text-xl font-bold text-[#DC2626] tabular-nums mt-1">
            {attempt.incorrectCount} (-{attempt.negativeScore})
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-[#64748B]">Unattempted</p>
          <p className="text-xl font-bold text-[#64748B] tabular-nums mt-1">{attempt.unattemptedCount}</p>
        </Card>
      </div>

      {/* Breakdown & Time Spent Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card className="p-5 space-y-4">
          <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">Response Breakdown</h3>
          <DonutBreakdown
            correct={attempt.correctCount}
            incorrect={attempt.incorrectCount}
            skipped={attempt.unattemptedCount}
          />
        </Card>

        <Card className="p-5 space-y-4">
          <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">Time Spent per Question (Seconds)</h3>
          <div className="flex items-end gap-1.5 h-32 pt-4 overflow-x-auto">
            {questions.map((q, idx) => {
              const sec = responses[q.id]?.timeSpentSeconds ?? 0;
              const pct = Math.max(6, Math.round((sec / maxTime) * 100));
              const isCorrect = responses[q.id]?.isCorrect;
              const barColor =
                isCorrect === true
                  ? 'bg-[#16A34A]'
                  : isCorrect === false
                    ? 'bg-[#DC2626]'
                    : 'bg-slate-300 dark:bg-slate-600';
              return (
                <div key={q.id} className="flex flex-col items-center gap-1 min-w-[20px] flex-1" title={`Q${idx + 1}: ${sec}s`}>
                  <span className="text-[10px] text-[#64748B] tabular-nums">{sec}s</span>
                  <div className="w-full h-20 flex items-end">
                    <div className={cn('w-full rounded-t', barColor)} style={{ height: `${pct}%` }} />
                  </div>
                  <span className="text-[10px] font-medium text-[#64748B] tabular-nums">{idx + 1}</span>
                </div>
              );
            })}
          </div>
        </Card>
      </div>

      {/* Question Review */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-semibold text-[#0F172A] dark:text-white">Question-by-Question Review</h3>
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800">
            {(
              [
                ['all', `All (${questions.length})`],
                ['correct', `Correct (${attempt.correctCount})`],
                ['incorrect', `Incorrect (${attempt.incorrectCount})`],
                ['skipped', `Skipped (${attempt.unattemptedCount})`],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilter(k)}
                className={`px-3 py-1 text-xs font-medium rounded-md cursor-pointer ${
                  filter === k
                    ? 'bg-white dark:bg-slate-800 text-[#0F172A] dark:text-white shadow-xs'
                    : 'text-[#64748B]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-3">
          {filteredQuestions.map((q, idx) => {
            const resp = responses[q.id];
            const selected = resp?.selectedAnswer ?? null;
            const statusTone = resp?.isCorrect === true ? 'success' : resp?.isCorrect === false ? 'danger' : 'neutral';
            const statusLabel = resp?.isCorrect === true ? 'Correct' : resp?.isCorrect === false ? 'Incorrect' : 'Unattempted';

            return (
              <Card key={q.id} className="p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-[#0F172A] dark:text-white tabular-nums">
                      Q{idx + 1} (Source Q{q.questionNumber})
                    </span>
                    <span aria-hidden="true">·</span>
                    <StatusText tone={statusTone} label={statusLabel} />
                    <span aria-hidden="true">·</span>
                    <span className="text-[#64748B] tabular-nums">{resp?.timeSpentSeconds ?? 0}s</span>
                  </div>
                  <div className="text-xs tabular-nums">
                    <span className="text-[#64748B]">Your Answer: </span>
                    <span className="font-semibold">{selected ?? '—'}</span>
                    <span className="mx-2 text-slate-300">|</span>
                    <span className="text-[#64748B]">Correct Answer: </span>
                    <span className="font-semibold text-[#16A34A]">{q.correctAnswer ?? 'Unverified'}</span>
                  </div>
                </div>

                <p className="text-sm font-medium text-[#0F172A] dark:text-white devanagari-prose whitespace-pre-wrap">
                  {q.originalText}
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  {(
                    [
                      ['A', q.optionA],
                      ['B', q.optionB],
                      ['C', q.optionC],
                      ['D', q.optionD],
                    ] as const
                  ).map(([opt, text]) => {
                    const isRight = q.correctAnswer === opt;
                    const isPickedWrong = selected === opt && !isRight;
                    return (
                      <div
                        key={opt}
                        className={cn(
                          'px-3 py-2 rounded-lg border flex items-center gap-2 devanagari-prose',
                          isRight
                            ? 'border-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 font-medium'
                            : isPickedWrong
                              ? 'border-red-300 bg-red-50/70 dark:bg-red-950/30'
                              : 'border-slate-200 dark:border-slate-800'
                        )}
                      >
                        {isRight && <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A] shrink-0" />}
                        {isPickedWrong && <XCircle className="w-3.5 h-3.5 text-[#DC2626] shrink-0" />}
                        <span>
                          <strong>({opt})</strong> {text}
                        </span>
                      </div>
                    );
                  })}
                </div>

                {q.explanation && (
                  <div className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-950/40 rounded-lg p-3 border border-slate-100 dark:border-slate-800">
                    <span className="font-semibold">Source Explanation: </span>
                    {q.explanation}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function AnalyticsZoneView({
  section,
  data,
  onViewAttemptResult,
  onRetakeWrong,
}: {
  section: 'overall' | 'tests' | 'subjects' | 'chapters' | 'wrong';
  data: AnalyticsOverviewData;
  onViewAttemptResult: (attemptId: string) => void;
  onRetakeWrong: (questionIds: string[], title: string, mode: 'exam' | 'practice') => Promise<void>;
}) {
  const [selectedWrongIds, setSelectedWrongIds] = useState<string[]>(() =>
    data.wrongQuestions.map((q) => q.id)
  );
  const [retakeMode, setRetakeMode] = useState<'practice' | 'exam'>('practice');
  const [retaking, setRetaking] = useState(false);

  useEffect(() => {
    setSelectedWrongIds(data.wrongQuestions.map((q) => q.id));
  }, [data.wrongQuestions]);

  const totals = useMemo(() => {
    return data.trends.reduce(
      (acc, t) => ({
        correct: acc.correct + t.correctCount,
        incorrect: acc.incorrect + t.incorrectCount,
        skipped: acc.skipped + t.unattemptedCount,
      }),
      { correct: 0, incorrect: 0, skipped: 0 }
    );
  }, [data.trends]);

  if (data.trends.length === 0 && section !== 'wrong') {
    return (
      <EmptyState
        icon={<TrendingUp className="w-5 h-5" />}
        title="No performance analytics yet"
        description="Complete at least one quiz to generate subject-wise charts, accuracy trends, and wrong question insights."
      />
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-white">
          {section === 'overall'
            ? 'Overall Performance'
            : section === 'tests'
              ? 'Test-wise Analysis'
              : section === 'subjects'
                ? 'Subject-wise Analysis'
                : section === 'chapters'
                  ? 'Chapter-wise Analysis'
                  : 'Wrong Questions Notebook'}
        </h1>
        <p className="text-sm text-[#64748B] dark:text-slate-400 mt-1">
          Computed strictly from your submitted examination and practice attempts.
        </p>
      </div>

      {/* Overall Performance */}
      {section === 'overall' && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Card className="p-5">
              <p className="text-xs text-[#64748B]">Completed Tests</p>
              <p className="text-2xl font-bold tabular-nums mt-1">{data.summary.completedTests}</p>
            </Card>
            <Card className="p-5">
              <p className="text-xs text-[#64748B]">Average Accuracy</p>
              <p className="text-2xl font-bold text-[#2563EB] tabular-nums mt-1">{data.summary.averageAccuracy}%</p>
            </Card>
            <Card className="p-5">
              <p className="text-xs text-[#64748B]">Questions to Review</p>
              <p className="text-2xl font-bold text-[#DC2626] tabular-nums mt-1">
                {data.summary.totalWrongQuestions}
              </p>
            </Card>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Card className="p-5 space-y-4">
              <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">
                Historical Accuracy Trend
              </h3>
              <div className="h-44 flex items-end gap-3 pt-4">
                {data.trends.slice(-12).map((t, idx) => (
                  <div key={t.attemptId} className="flex-1 flex flex-col items-center gap-1.5 min-w-[28px]">
                    <span className="text-[11px] font-medium tabular-nums">{t.accuracyPct}%</span>
                    <div className="w-full h-28 bg-slate-100 dark:bg-slate-800 rounded-md flex items-end overflow-hidden">
                      <div
                        className="w-full bg-[#2563EB] rounded-t-md transition-all"
                        style={{ height: `${Math.max(4, t.accuracyPct)}%` }}
                      />
                    </div>
                    <span className="text-[10px] text-[#64748B] truncate max-w-full" title={t.quizTitle}>
                      #{idx + 1}
                    </span>
                  </div>
                ))}
              </div>
            </Card>

            <Card className="p-5 space-y-4">
              <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">
                Aggregate Correct vs Incorrect vs Skipped
              </h3>
              <DonutBreakdown
                correct={totals.correct}
                incorrect={totals.incorrect}
                skipped={totals.skipped}
              />
            </Card>
          </div>
        </>
      )}

      {/* Subject-wise */}
      {(section === 'overall' || section === 'subjects') && (
        <Card className="p-5 space-y-4">
          <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">Subject-wise Performance</h3>
          {data.subjectPerformance.length === 0 ? (
            <p className="text-xs text-[#64748B]">No subject metrics recorded yet.</p>
          ) : (
            <div className="space-y-3">
              {data.subjectPerformance.map((s) => (
                <div key={s.subjectId} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[#0F172A] dark:text-white">{s.subjectName}</span>
                    <span className="text-[#64748B] tabular-nums">
                      {s.correct}/{s.attempted} correct · {s.accuracyPct}% · avg {s.avgTimeSeconds}s/Q
                    </span>
                  </div>
                  <div className="h-2.5 w-full bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#2563EB] rounded-full"
                      style={{ width: `${s.accuracyPct}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Chapter-wise */}
      {(section === 'overall' || section === 'chapters') && (
        <Card className="p-5 space-y-4">
          <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">Chapter-wise Accuracy</h3>
          {data.chapterPerformance.length === 0 ? (
            <p className="text-xs text-[#64748B]">No chapter-tagged attempts recorded yet.</p>
          ) : (
            <div className="space-y-3">
              {data.chapterPerformance.map((c) => (
                <div key={c.chapterId} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[#0F172A] dark:text-white">
                      {c.chapterName} <span className="text-[#64748B]">({c.subjectName})</span>
                    </span>
                    <span className="text-[#64748B] tabular-nums">
                      {c.correct}/{c.attempted} correct · {c.accuracyPct}%
                    </span>
                  </div>
                  <div className="h-2.5 w-full bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#16A34A] rounded-full"
                      style={{ width: `${c.accuracyPct}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* Test-wise Table */}
      {(section === 'overall' || section === 'tests') && (
        <Card className="overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">Test-wise Score Comparison</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm min-w-[680px]">
              <thead className="bg-slate-50 dark:bg-slate-950/50 text-xs text-[#64748B] border-b border-slate-100 dark:border-slate-800">
                <tr>
                  <th className="px-5 py-3 font-medium">Quiz Title</th>
                  <th className="px-4 py-3 font-medium text-right">Score</th>
                  <th className="px-4 py-3 font-medium text-right">Accuracy</th>
                  <th className="px-4 py-3 font-medium text-right">C / W / S</th>
                  <th className="px-4 py-3 font-medium text-right">Duration</th>
                  <th className="px-4 py-3 font-medium">Date</th>
                  <th className="px-5 py-3 font-medium text-right">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.trends.map((t) => (
                  <tr key={t.attemptId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                    <td className="px-5 py-3 font-medium text-[#0F172A] dark:text-white">{t.quizTitle}</td>
                    <td className="px-4 py-3 text-right font-semibold tabular-nums">{t.finalScore}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{t.accuracyPct}%</td>
                    <td className="px-4 py-3 text-right tabular-nums text-xs">
                      <span className="text-[#16A34A]">{t.correctCount}</span> /{' '}
                      <span className="text-[#DC2626]">{t.incorrectCount}</span> /{' '}
                      <span className="text-[#64748B]">{t.unattemptedCount}</span>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-xs text-[#64748B]">
                      {formatDuration(t.totalTimeTakenSeconds)}
                    </td>
                    <td className="px-4 py-3 text-xs text-[#64748B] tabular-nums">{formatDateTime(t.submittedAt)}</td>
                    <td className="px-5 py-3 text-right">
                      <Button variant="secondary" size="sm" onClick={() => onViewAttemptResult(t.attemptId)}>
                        Details
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Wrong Questions Notebook */}
      {section === 'wrong' && (
        <div className="space-y-4">
          {data.wrongQuestions.length === 0 ? (
            <EmptyState
              icon={<CheckCircle2 className="w-5 h-5" />}
              title="Wrong Questions Notebook is empty"
              description="Any questions answered incorrectly in submitted tests will be collected here for targeted practice."
            />
          ) : (
            <>
              <Card className="p-4 flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={
                      selectedWrongIds.length > 0 && selectedWrongIds.length === data.wrongQuestions.length
                    }
                    onChange={() =>
                      setSelectedWrongIds((prev) =>
                        prev.length === data.wrongQuestions.length ? [] : data.wrongQuestions.map((q) => q.id)
                      )
                    }
                  />
                  Select all {data.wrongQuestions.length} incorrect question(s)
                </label>

                <div className="flex flex-wrap items-center gap-2.5">
                  <select
                    value={retakeMode}
                    onChange={(e) => setRetakeMode(e.target.value as 'practice' | 'exam')}
                    className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                  >
                    <option value="practice">Practice Mode</option>
                    <option value="exam">Exam Mode</option>
                  </select>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={selectedWrongIds.length === 0 || retaking}
                    onClick={async () => {
                      setRetaking(true);
                      try {
                        await onRetakeWrong(
                          selectedWrongIds,
                          `Wrong Questions Notebook (${selectedWrongIds.length})`,
                          retakeMode
                        );
                      } finally {
                        setRetaking(false);
                      }
                    }}
                  >
                    <Play className="w-3.5 h-3.5" />
                    {retaking ? 'Launching...' : `Retake ${selectedWrongIds.length} Selected`}
                  </Button>
                </div>
              </Card>

              <div className="space-y-3">
                {data.wrongQuestions.map((q) => (
                  <Card key={q.id} className="p-5 flex items-start gap-3">
                    <input
                      type="checkbox"
                      checked={selectedWrongIds.includes(q.id)}
                      onChange={() =>
                        setSelectedWrongIds((prev) =>
                          prev.includes(q.id) ? prev.filter((id) => id !== q.id) : [...prev, q.id]
                        )
                      }
                      className="mt-1 shrink-0"
                    />
                    <div className="space-y-2 flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#64748B]">
                        <span className="font-semibold text-[#0F172A] dark:text-white">{q.subjectName}</span>
                        <span aria-hidden="true">·</span>
                        <span>{q.lastQuizTitle}</span>
                        <span aria-hidden="true">·</span>
                        <StatusText tone="danger" label={`Missed ${q.wrongCount}x`} />
                        <span aria-hidden="true">·</span>
                        <span>
                          Your last: <strong>{q.lastSelectedAnswer ?? '—'}</strong> · Correct:{' '}
                          <strong className="text-[#16A34A]">{q.correctAnswer}</strong>
                        </span>
                      </div>
                      <p className="text-sm font-medium text-[#0F172A] dark:text-white devanagari-prose">
                        {q.originalText}
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        {(
                          [
                            ['A', q.optionA],
                            ['B', q.optionB],
                            ['C', q.optionC],
                            ['D', q.optionD],
                          ] as const
                        ).map(([opt, txt]) => (
                          <div
                            key={opt}
                            className={cn(
                              'px-3 py-1.5 rounded-lg border devanagari-prose',
                              q.correctAnswer === opt
                                ? 'border-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 font-medium'
                                : q.lastSelectedAnswer === opt
                                  ? 'border-red-300 bg-red-50/70 dark:bg-red-950/30'
                                  : 'border-slate-200 dark:border-slate-800'
                            )}
                          >
                            <strong>({opt})</strong> {txt}
                          </div>
                        ))}
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
