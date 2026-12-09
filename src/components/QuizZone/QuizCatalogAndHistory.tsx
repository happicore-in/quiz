import React, { useMemo, useState } from 'react';
import { ClipboardList, History, Play, RotateCcw, Search } from 'lucide-react';
import type { AppSettings, Question, Quiz, QuizAttempt, Subject } from '../../types.ts';
import { formatDateTime, formatDuration } from '../../lib/utils.ts';
import { Button, Card, EmptyState, Input, Select, StatusText } from '../ui/primitives.tsx';
import { QuizConfigModal, type QuizStartConfig } from './QuizDashboard.tsx';

export function AvailableQuizzesView({
  quizzes,
  questions,
  subjects,
  settings,
  initialSearch = '',
  onStartQuiz,
}: {
  quizzes: Quiz[];
  questions: Question[];
  subjects: Subject[];
  settings: AppSettings;
  initialSearch?: string;
  onStartQuiz: (cfg: QuizStartConfig) => Promise<void>;
}) {
  const [search, setSearch] = useState(initialSearch);
  const [subjectNameFilter, setSubjectNameFilter] = useState('all');
  const [configQuiz, setConfigQuiz] = useState<Quiz | null>(null);

  const published = useMemo(() => {
    const term = search.trim().toLowerCase();
    return quizzes.filter((q) => {
      if (!q.published) return false;
      if (subjectNameFilter !== 'all') {
        const subjectsList = q.detectedSubjects && q.detectedSubjects.length > 0
          ? q.detectedSubjects
          : q.subjectName
            ? [q.subjectName]
            : [];
        if (!subjectsList.some((s) => s.toLowerCase() === subjectNameFilter.toLowerCase())) {
          return false;
        }
      }
      if (term) {
        const hay = `${q.title} ${q.description} ${(q.detectedSubjects ?? []).join(' ')} ${q.subjectName ?? ''}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });
  }, [quizzes, search, subjectNameFilter]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-white">
          Available Papers
        </h1>
        <p className="text-sm text-[#64748B] dark:text-slate-400 mt-1">
          Select any published paper or quiz and launch it in Practice Mode or Exam Mode.
        </p>
      </div>

      <Card className="p-4 grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3 pointer-events-none" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by paper title or detected subject..."
            className="pl-9"
          />
        </div>
        <Select value={subjectNameFilter} onChange={(e) => setSubjectNameFilter(e.target.value)}>
          <option value="all">All Subjects</option>
          {subjects.map((s) => (
            <option key={s.id} value={s.name}>
              {s.name}
            </option>
          ))}
        </Select>
      </Card>

      {published.length === 0 ? (
        <EmptyState
          icon={<ClipboardList className="w-5 h-5" />}
          title="No published papers available"
          description="Verify your uploaded question paper and answer key in Admin Zone, then publish it to appear here."
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {published.map((quiz) => {
            const detectedSubjectsLabel =
              quiz.detectedSubjects && quiz.detectedSubjects.length > 0
                ? quiz.detectedSubjects.join(', ')
                : quiz.subjectName || 'Mixed Subjects';
            const totalMarks =
              quiz.totalMarks ?? Number((quiz.questionIds.length * quiz.positiveMarks).toFixed(2));
            return (
              <Card key={quiz.id} className="p-5 flex flex-col justify-between gap-4">
                <div className="space-y-2">
                  <div className="text-xs font-medium text-[#2563EB] dark:text-blue-400 truncate">
                    {detectedSubjectsLabel}
                  </div>
                  <h3 className="text-base font-semibold text-[#0F172A] dark:text-white leading-snug">
                    {quiz.title}
                  </h3>
                  {quiz.description && (
                    <p className="text-xs text-[#64748B] dark:text-slate-400 line-clamp-2">{quiz.description}</p>
                  )}

                  <div className="pt-2 grid grid-cols-2 gap-y-1.5 gap-x-3 text-xs text-[#64748B] dark:text-slate-400 tabular-nums">
                    <span>{quiz.questionIds.length} questions</span>
                    <span>{quiz.durationMinutes} min duration</span>
                    <span>{totalMarks} total marks</span>
                    <span>Published {formatDateTime(quiz.updatedAt || quiz.createdAt)}</span>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-slate-800 gap-3">
                  <span className="text-xs text-[#64748B] dark:text-slate-400 tabular-nums">
                    {quiz.attemptCount ?? 0} attempt{(quiz.attemptCount ?? 0) === 1 ? '' : 's'}
                    {quiz.lastScorePct !== null && quiz.lastScorePct !== undefined ? ` · Last ${quiz.lastScorePct}%` : ''}
                  </span>
                  <Button variant="primary" size="sm" onClick={() => setConfigQuiz(quiz)}>
                    <Play className="w-3.5 h-3.5" />
                    Start Paper
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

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

export function QuizHistoryView({
  attempts,
  quizzes,
  questions,
  settings,
  onStartQuiz,
  onResumeAttempt,
  onViewAttemptResult,
}: {
  attempts: QuizAttempt[];
  quizzes: Quiz[];
  questions: Question[];
  settings: AppSettings;
  onStartQuiz: (cfg: QuizStartConfig) => Promise<void>;
  onResumeAttempt: (attemptId: string) => void;
  onViewAttemptResult: (attemptId: string) => void;
}) {
  const [retakeQuiz, setRetakeQuiz] = useState<Quiz | null>(null);

  const quizById = useMemo(() => new Map(quizzes.map((q) => [q.id, q])), [quizzes]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-white">Paper History</h1>
        <p className="text-sm text-[#64748B] dark:text-slate-400 mt-1">
          Every attempt is recorded separately with score, accuracy, time taken, and full question-by-question review.
        </p>
      </div>

      <Card className="overflow-hidden">
        {attempts.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#64748B] dark:text-slate-400 flex flex-col items-center gap-2">
            <History className="w-5 h-5 text-slate-400" />
            No paper attempts recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm min-w-[760px]">
              <thead className="bg-slate-50 dark:bg-slate-950/50 text-xs text-[#64748B] dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                <tr>
                  <th className="px-5 py-3 font-medium">Paper Title</th>
                  <th className="px-4 py-3 font-medium">Attempt Date</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Score</th>
                  <th className="px-4 py-3 font-medium text-right">Accuracy</th>
                  <th className="px-4 py-3 font-medium text-right">Time Taken</th>
                  <th className="px-5 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {attempts.map((a) => {
                  const sourceQuiz = quizById.get(a.quizId);
                  return (
                    <tr key={a.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                      <td className="px-5 py-3">
                        <p className="font-medium text-[#0F172A] dark:text-white">{a.quizTitle}</p>
                        <p className="text-xs capitalize text-[#64748B] dark:text-slate-400">
                          {a.mode} mode · {a.totalQuestions} questions
                        </p>
                      </td>
                      <td className="px-4 py-3 text-xs text-[#64748B] dark:text-slate-400 tabular-nums">
                        {formatDateTime(a.submittedAt || a.startedAt)}
                      </td>
                      <td className="px-4 py-3">
                        <StatusText
                          tone={a.status === 'submitted' ? 'success' : a.status === 'timed_out' ? 'warning' : 'neutral'}
                          label={a.status === 'in_progress' ? 'In Progress' : a.status === 'timed_out' ? 'Timed Out' : 'Submitted'}
                        />
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-medium">
                        {a.locked ? a.finalScore : '—'}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">{a.locked ? `${a.accuracyPct}%` : '—'}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-xs text-[#64748B] dark:text-slate-400">
                        {a.locked ? formatDuration(a.totalTimeTakenSeconds) : `${formatDuration(a.timeRemainingSeconds)} left`}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <div className="inline-flex items-center justify-end gap-2">
                          {a.locked ? (
                            <>
                              <Button variant="secondary" size="sm" onClick={() => onViewAttemptResult(a.id)}>
                                View Result
                              </Button>
                              {sourceQuiz && sourceQuiz.published && (
                                <Button variant="ghost" size="sm" onClick={() => setRetakeQuiz(sourceQuiz)}>
                                  <RotateCcw className="w-3.5 h-3.5" />
                                  Retake
                                </Button>
                              )}
                            </>
                          ) : (
                            <Button variant="primary" size="sm" onClick={() => onResumeAttempt(a.id)}>
                              Resume
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {retakeQuiz && (
        <QuizConfigModal
          quiz={retakeQuiz}
          allQuestions={questions}
          settings={settings}
          onClose={() => setRetakeQuiz(null)}
          onStart={async (cfg) => {
            await onStartQuiz(cfg);
            setRetakeQuiz(null);
          }}
        />
      )}
    </div>
  );
}
