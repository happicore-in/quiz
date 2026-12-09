import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Globe, Lock, Plus, Trash2 } from 'lucide-react';
import type { Chapter, Question, QuestionBank, Quiz, Subject } from '../../types.ts';
import { api } from '../../lib/api.ts';
import { Button, Card, EmptyState, Input, Select, StatusText, Textarea } from '../ui/primitives.tsx';

type QuizSourceType = 'paper' | 'subject' | 'multi_subject' | 'chapters' | 'multiple' | 'wrong';

export function QuizManager({
  quizzes,
  papers,
  questions,
  subjects,
  chapters,
  wrongQuestionIds,
  onRefreshAll,
}: {
  quizzes: Quiz[];
  papers: QuestionBank[];
  questions: Question[];
  subjects: Subject[];
  chapters: Chapter[];
  wrongQuestionIds: string[];
  onRefreshAll: () => Promise<void>;
}) {
  const [showBuilder, setShowBuilder] = useState(false);
  const [sourceType, setSourceType] = useState<QuizSourceType>('paper');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [selectedPaperId, setSelectedPaperId] = useState(papers[0]?.id ?? '');
  const [selectedSubjectId, setSelectedSubjectId] = useState(subjects[0]?.id ?? '');
  const [selectedChapterId, setSelectedChapterId] = useState('');
  const [selectedSubjectIds, setSelectedSubjectIds] = useState<string[]>([]);
  const [selectedChapterIds, setSelectedChapterIds] = useState<string[]>([]);
  const [manualSelectedIds, setManualSelectedIds] = useState<string[]>([]);

  useEffect(() => {
    if (!selectedPaperId && papers[0]?.id) setSelectedPaperId(papers[0].id);
  }, [papers, selectedPaperId]);

  useEffect(() => {
    if (!selectedSubjectId && subjects[0]?.id) setSelectedSubjectId(subjects[0].id);
  }, [subjects, selectedSubjectId]);

  const [durationMinutes, setDurationMinutes] = useState(30);
  const [positiveMarks, setPositiveMarks] = useState(1);
  const [negativeMarks, setNegativeMarks] = useState(0.25);
  const [orderMode, setOrderMode] = useState<'sequential' | 'random'>('sequential');
  const [mode, setMode] = useState<'exam' | 'practice'>('exam');

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const subjectQuestionCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const q of questions) {
      map.set(q.subjectId, (map.get(q.subjectId) ?? 0) + 1);
    }
    return map;
  }, [questions]);

  const chapterQuestionCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const q of questions) {
      if (q.chapterId) map.set(q.chapterId, (map.get(q.chapterId) ?? 0) + 1);
    }
    return map;
  }, [questions]);

  const candidateQuestionIds = useMemo(() => {
    if (sourceType === 'paper') {
      return questions.filter((q) => q.sourcePaperId === selectedPaperId).map((q) => q.id);
    }
    if (sourceType === 'subject') {
      return questions
        .filter((q) => q.subjectId === selectedSubjectId && (!selectedChapterId || q.chapterId === selectedChapterId))
        .map((q) => q.id);
    }
    if (sourceType === 'multi_subject') {
      if (selectedSubjectIds.length === 0) return [];
      const set = new Set(selectedSubjectIds);
      return questions.filter((q) => set.has(q.subjectId)).map((q) => q.id);
    }
    if (sourceType === 'chapters') {
      if (selectedChapterIds.length === 0) return [];
      const set = new Set(selectedChapterIds);
      return questions.filter((q) => q.chapterId && set.has(q.chapterId)).map((q) => q.id);
    }
    if (sourceType === 'wrong') {
      return wrongQuestionIds;
    }
    return manualSelectedIds;
  }, [
    sourceType,
    questions,
    selectedPaperId,
    selectedSubjectId,
    selectedChapterId,
    selectedSubjectIds,
    selectedChapterIds,
    wrongQuestionIds,
    manualSelectedIds,
  ]);

  const handleCreateQuiz = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!title.trim()) {
      setErrorMsg('Quiz title is required.');
      return;
    }
    if (candidateQuestionIds.length === 0) {
      setErrorMsg('No questions matched your selected source.');
      return;
    }
    setSaving(true);
    try {
      const categoryType: Quiz['categoryType'] =
        sourceType === 'paper'
          ? 'examination'
          : sourceType === 'subject'
            ? selectedChapterId
              ? 'chapter'
              : 'subject'
            : sourceType === 'multi_subject'
              ? 'subject'
              : sourceType === 'chapters'
                ? 'chapter'
                : sourceType === 'wrong'
                  ? 'wrong_questions'
                  : 'practice_set';

      await api.createQuiz({
        title: title.trim(),
        description: description.trim(),
        categoryType,
        subjectId: sourceType === 'subject' ? selectedSubjectId : null,
        chapterId: sourceType === 'subject' && selectedChapterId ? selectedChapterId : null,
        paperId: sourceType === 'paper' ? selectedPaperId : null,
        questionIds: candidateQuestionIds,
        durationMinutes,
        positiveMarks,
        negativeMarks,
        orderMode,
        mode,
        published: false,
      });
      await onRefreshAll();
      setShowBuilder(false);
      setTitle('');
      setDescription('');
      setSelectedSubjectIds([]);
      setSelectedChapterIds([]);
      setManualSelectedIds([]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create quiz.');
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePublish = async (quiz: Quiz) => {
    setErrorMsg(null);
    try {
      await api.updateQuiz(quiz.id, { published: !quiz.published });
      await onRefreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update publish state.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-white">Quiz Manager</h1>
          <p className="text-sm text-[#64748B] dark:text-slate-400 mt-1">
            Assemble quizzes from a complete paper, one or multiple subjects, selected chapters, custom questions, or wrong questions.
          </p>
        </div>
        <Button variant="primary" onClick={() => setShowBuilder((s) => !s)}>
          <Plus className="w-4 h-4" />
          {showBuilder ? 'Close Builder' : 'Create Quiz'}
        </Button>
      </div>

      {errorMsg && (
        <div className="text-xs text-[#DC2626] dark:text-red-400 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-lg px-4 py-3">
          {errorMsg}
        </div>
      )}

      {showBuilder && (
        <Card className="p-6 space-y-5">
          <h3 className="text-base font-semibold text-[#0F172A] dark:text-white">New Quiz Assembly</h3>
          <form onSubmit={handleCreateQuiz} className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Quiz Title *
                </label>
                <Input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Science Multi-Subject Mock Test"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Question Source
                </label>
                <Select
                  value={sourceType}
                  onChange={(e) => setSourceType(e.target.value as QuizSourceType)}
                >
                  <option value="paper">Complete Uploaded Paper</option>
                  <option value="subject">One Subject / Chapter</option>
                  <option value="multi_subject">Multiple Subjects</option>
                  <option value="chapters">Selected Chapters</option>
                  <option value="multiple">Selected Individual Questions</option>
                  <option value="wrong">Wrong Questions from Previous Attempts</option>
                </Select>
              </div>
            </div>

            {sourceType === 'paper' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Select Paper
                </label>
                <Select value={selectedPaperId} onChange={(e) => setSelectedPaperId(e.target.value)}>
                  <option value="">Choose paper...</option>
                  {papers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.extractedCount ?? 0} questions)
                    </option>
                  ))}
                </Select>
              </div>
            )}

            {sourceType === 'subject' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Subject
                  </label>
                  <Select
                    value={selectedSubjectId}
                    onChange={(e) => {
                      setSelectedSubjectId(e.target.value);
                      setSelectedChapterId('');
                    }}
                  >
                    <option value="">Select subject...</option>
                    {subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({subjectQuestionCounts.get(s.id) ?? 0})
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Chapter (Optional)
                  </label>
                  <Select value={selectedChapterId} onChange={(e) => setSelectedChapterId(e.target.value)}>
                    <option value="">All chapters</option>
                    {chapters
                      .filter((c) => c.subjectId === selectedSubjectId)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({chapterQuestionCounts.get(c.id) ?? 0})
                        </option>
                      ))}
                  </Select>
                </div>
              </div>
            )}

            {sourceType === 'multi_subject' && (
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Select Subjects ({selectedSubjectIds.length} selected)
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-52 overflow-y-auto p-3 border border-slate-200 dark:border-slate-800 rounded-lg">
                  {subjects.map((s) => {
                    const count = subjectQuestionCounts.get(s.id) ?? 0;
                    return (
                      <label
                        key={s.id}
                        className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800/40 text-xs cursor-pointer"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={selectedSubjectIds.includes(s.id)}
                            onChange={() =>
                              setSelectedSubjectIds((prev) =>
                                prev.includes(s.id) ? prev.filter((id) => id !== s.id) : [...prev, s.id]
                              )
                            }
                          />
                          <span className="truncate font-medium text-[#0F172A] dark:text-white">{s.name}</span>
                        </span>
                        <span className="text-[#64748B] dark:text-slate-400 tabular-nums shrink-0">{count} Q</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {sourceType === 'chapters' && (
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Select Chapters ({selectedChapterIds.length} selected)
                </label>
                {chapters.length === 0 ? (
                  <p className="text-xs text-[#64748B] dark:text-slate-400">
                    No chapters exist yet. Chapters are created automatically during classification or from Question Bank.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-52 overflow-y-auto p-3 border border-slate-200 dark:border-slate-800 rounded-lg">
                    {chapters.map((c) => {
                      const count = chapterQuestionCounts.get(c.id) ?? 0;
                      return (
                        <label
                          key={c.id}
                          className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800/40 text-xs cursor-pointer"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={selectedChapterIds.includes(c.id)}
                              onChange={() =>
                                setSelectedChapterIds((prev) =>
                                  prev.includes(c.id) ? prev.filter((id) => id !== c.id) : [...prev, c.id]
                                )
                              }
                            />
                            <span className="truncate text-[#0F172A] dark:text-white">
                              <span className="font-medium">{c.name}</span>
                              {c.subjectName && (
                                <span className="text-[#64748B] dark:text-slate-400"> · {c.subjectName}</span>
                              )}
                            </span>
                          </span>
                          <span className="text-[#64748B] dark:text-slate-400 tabular-nums shrink-0">{count} Q</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {sourceType === 'multiple' && (
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Select Questions ({manualSelectedIds.length} chosen)
                </label>
                <div className="max-h-56 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-100 dark:divide-slate-800">
                  {questions.map((q) => (
                    <label
                      key={q.id}
                      className="flex items-start gap-2.5 px-3 py-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={manualSelectedIds.includes(q.id)}
                        onChange={() =>
                          setManualSelectedIds((prev) =>
                            prev.includes(q.id) ? prev.filter((id) => id !== q.id) : [...prev, q.id]
                          )
                        }
                        className="mt-0.5"
                      />
                      <span className="font-semibold shrink-0">Q{q.questionNumber}</span>
                      <span className="text-[#64748B] shrink-0">[{q.subjectName || 'Unclassified'}]</span>
                      <span className="line-clamp-1">{q.originalText}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {sourceType === 'wrong' && (
              <p className="text-xs text-[#64748B] dark:text-slate-400">
                Found {wrongQuestionIds.length} unique missed question(s) from your previous submitted attempts.
              </p>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Description (Optional)
              </label>
              <Textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Notes about syllabus or exam pattern..."
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Duration (min)
                </label>
                <Input
                  type="number"
                  min={1}
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(Number(e.target.value) || 1)}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">+ Marks</label>
                <Input
                  type="number"
                  step="0.25"
                  value={positiveMarks}
                  onChange={(e) => setPositiveMarks(Number(e.target.value))}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">- Marks</label>
                <Input
                  type="number"
                  step="0.05"
                  value={negativeMarks}
                  onChange={(e) => setNegativeMarks(Number(e.target.value))}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Order</label>
                <Select value={orderMode} onChange={(e) => setOrderMode(e.target.value as 'sequential' | 'random')}>
                  <option value="sequential">Sequential</option>
                  <option value="random">Random</option>
                </Select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Default Mode
                </label>
                <Select value={mode} onChange={(e) => setMode(e.target.value as 'exam' | 'practice')}>
                  <option value="exam">Examination</option>
                  <option value="practice">Practice</option>
                </Select>
              </div>
            </div>

            <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-slate-800">
              <span className="text-xs text-[#64748B] dark:text-slate-400 tabular-nums">
                {candidateQuestionIds.length} question(s) selected · Saved as Draft for verification
              </span>
              <Button type="submit" variant="primary" disabled={saving}>
                {saving ? 'Creating...' : 'Save Draft Quiz'}
              </Button>
            </div>
          </form>
        </Card>
      )}

      {quizzes.length === 0 ? (
        <EmptyState
          icon={<CheckCircle2 className="w-5 h-5" />}
          title="No quizzes created yet"
          description="Create your first quiz from a verified paper, one or more subjects, or selected chapters."
        />
      ) : (
        <div className="space-y-3">
          {quizzes.map((qz) => {
            const totalMarks = qz.totalMarks ?? Number((qz.questionIds.length * qz.positiveMarks).toFixed(2));
            const subjectsLabel =
              qz.detectedSubjects && qz.detectedSubjects.length > 0
                ? qz.detectedSubjects.join(', ')
                : qz.subjectName || null;
            return (
              <Card key={qz.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#64748B] dark:text-slate-400">
                    <StatusText
                      tone={qz.published ? 'success' : 'neutral'}
                      label={qz.published ? 'Published' : 'Draft'}
                    />
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{qz.questionIds.length} Questions</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{qz.durationMinutes} min</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{totalMarks} marks</span>
                    <span aria-hidden="true">·</span>
                    <StatusText
                      tone={qz.verifiedReady ? 'success' : 'warning'}
                      label={qz.verifiedReady ? 'All Qs & Keys Verified' : `${qz.unverifiedCount} Unverified`}
                    />
                  </div>
                  <h3 className="text-base font-semibold text-[#0F172A] dark:text-white mt-1">{qz.title}</h3>
                  {subjectsLabel && (
                    <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
                      Subjects: {subjectsLabel}
                    </p>
                  )}
                  {qz.description && (
                    <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">{qz.description}</p>
                  )}
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <Button
                    variant={qz.published ? 'secondary' : 'primary'}
                    size="sm"
                    onClick={() => handleTogglePublish(qz)}
                  >
                    {qz.published ? <Lock className="w-3.5 h-3.5" /> : <Globe className="w-3.5 h-3.5" />}
                    {qz.published ? 'Unpublish' : 'Publish Quiz'}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-[#DC2626]"
                    onClick={async () => {
                      await api.deleteQuiz(qz.id);
                      await onRefreshAll();
                    }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
