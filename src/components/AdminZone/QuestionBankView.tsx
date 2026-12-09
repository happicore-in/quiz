import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  CloudDownload,
  Download,
  Edit3,
  Eye,
  FileText,
  FolderTree,
  Search,
  Tag,
  Trash2,
} from 'lucide-react';
import type {
  AnswerStatus,
  Chapter,
  OptionKey,
  Question,
  QuestionBank,
  Subject,
  VerificationStatus,
} from '../../types.ts';
import { api } from '../../lib/api.ts';
import { Button, Card, Dialog, EmptyState, Input, Select, StatusText, Textarea } from '../ui/primitives.tsx';
import { SubjectsAndChaptersView } from './SubjectsAndHistory.tsx';

export function QuestionBankView({
  questions,
  subjects,
  chapters,
  papers,
  initialSearch = '',
  onRefreshAll,
  onOpenGoogleDocsSync,
}: {
  questions: Question[];
  subjects: Subject[];
  chapters: Chapter[];
  papers: QuestionBank[];
  initialSearch?: string;
  onRefreshAll: () => Promise<void>;
  onOpenGoogleDocsSync?: () => void;
}) {
  const [groupMode, setGroupMode] = useState<'all' | 'paper' | 'subject'>('paper');
  const [search, setSearch] = useState(initialSearch);
  useEffect(() => {
    setSearch(initialSearch);
  }, [initialSearch]);

  const [paperFilter, setPaperFilter] = useState('all');
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [chapterFilter, setChapterFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [languageFilter, setLanguageFilter] = useState('all');

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkSubjectId, setBulkSubjectId] = useState('');
  const [bulkChapterId, setBulkChapterId] = useState('');
  const [manageTaxonomyOpen, setManageTaxonomyOpen] = useState(false);

  const [editingQuestion, setEditingQuestion] = useState<Question | null>(null);
  const [sourcePreview, setSourcePreview] = useState<{ title: string; url: string; mimeType: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const availableChaptersForFilter = useMemo(() => {
    if (subjectFilter === 'all') return chapters;
    return chapters.filter((c) => c.subjectId === subjectFilter);
  }, [chapters, subjectFilter]);

  useEffect(() => {
    if (
      chapterFilter !== 'all' &&
      chapterFilter !== '__unclassified__' &&
      !availableChaptersForFilter.some((c) => c.id === chapterFilter)
    ) {
      setChapterFilter('all');
    }
  }, [availableChaptersForFilter, chapterFilter]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return questions.filter((q) => {
      if (paperFilter !== 'all' && q.sourcePaperId !== paperFilter) return false;
      if (subjectFilter !== 'all' && q.subjectId !== subjectFilter) return false;
      if (chapterFilter === '__unclassified__' && q.chapterId) return false;
      if (chapterFilter !== 'all' && chapterFilter !== '__unclassified__' && q.chapterId !== chapterFilter) return false;
      if (languageFilter !== 'all' && (q.language || 'English').toLowerCase() !== languageFilter.toLowerCase()) {
        return false;
      }
      if (statusFilter === 'verified' && (q.verificationStatus !== 'verified' || q.answerStatus !== 'verified')) {
        return false;
      }
      if (statusFilter === 'needs_review' && q.verificationStatus === 'verified' && q.answerStatus === 'verified') {
        return false;
      }
      if (statusFilter === 'unclassified' && q.subjectId !== 'sub_unclassified') {
        return false;
      }
      if (term) {
        const hay = `${q.originalText} ${q.englishTranslation || ''} ${q.optionA} ${q.optionB} ${q.optionC} ${q.optionD} ${q.subjectName || ''} ${q.chapterName || ''} ${q.sourcePaperName || ''} ${q.examName || ''}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });
  }, [questions, search, paperFilter, subjectFilter, chapterFilter, statusFilter, languageFilter]);

  const groupedSections = useMemo(() => {
    if (groupMode === 'all') {
      return [{ key: 'all', title: 'All Matching Questions', items: filtered }];
    }
    const map = new Map<string, { title: string; items: Question[] }>();
    for (const q of filtered) {
      const key =
        groupMode === 'subject'
          ? `${q.subjectId}::${q.chapterId || 'none'}`
          : q.sourcePaperId;
      const title =
        groupMode === 'subject'
          ? `${q.subjectName || 'Unclassified'}${q.chapterName ? ` / ${q.chapterName}` : ''}`
          : q.sourcePaperName || 'Paper';
      const entry = map.get(key) ?? { title, items: [] };
      entry.items.push(q);
      map.set(key, entry);
    }
    return Array.from(map.entries()).map(([key, val]) => ({ key, ...val }));
  }, [filtered, groupMode]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAll = () => {
    if (selectedIds.length === filtered.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filtered.map((q) => q.id));
    }
  };

  const handleBulkVerify = async () => {
    if (selectedIds.length === 0) return;
    setBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await api.bulkVerifyQuestions(selectedIds);
      setNoticeMsg(`Verified ${selectedIds.length} question(s).`);
      setSelectedIds([]);
      await onRefreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Bulk verify failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleBulkAssignSubject = async () => {
    if (selectedIds.length === 0 || !bulkSubjectId) return;
    setBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await api.bulkAssignSubject(selectedIds, bulkSubjectId, bulkChapterId || null);
      const targetSubject = subjects.find((s) => s.id === bulkSubjectId);
      setNoticeMsg(`Assigned ${res.updatedCount} question(s) to ${targetSubject?.name ?? 'selected subject'}.`);
      setSelectedIds([]);
      setBulkSubjectId('');
      setBulkChapterId('');
      await onRefreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Bulk subject assignment failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleBulkDelete = async () => {
    if (selectedIds.length === 0) return;
    setBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await api.bulkDeleteQuestions(selectedIds);
      setSelectedIds([]);
      await onRefreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Bulk delete failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async (format: 'json' | 'csv') => {
    try {
      const blob = await api.downloadExport(format, paperFilter !== 'all' ? paperFilter : undefined);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `myquiz_questions.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export failed.');
    }
  };

  const handleViewSource = async (q: Question) => {
    const paper = papers.find((p) => p.id === q.sourcePaperId);
    if (!paper?.sourceDocumentId) {
      setErrorMsg('No source file attached to this paper.');
      return;
    }
    try {
      const { blob, mimeType } = await api.fetchDocumentBlob(paper.sourceDocumentId);
      const url = URL.createObjectURL(blob);
      setSourcePreview({ title: paper.sourceFileName || paper.name, url, mimeType });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to open source document.');
    }
  };

  const bulkChapters = useMemo(
    () => chapters.filter((c) => c.subjectId === bulkSubjectId),
    [chapters, bulkSubjectId]
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-white">Question Bank</h1>
          <p className="text-sm text-[#64748B] dark:text-slate-400 mt-1">
            Organize questions by source paper or detected subject and chapter, assign classifications in bulk, and verify answer mappings.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onOpenGoogleDocsSync && (
            <Button
              variant="secondary"
              size="sm"
              data-testid="qb-sync-google-docs"
              onClick={onOpenGoogleDocsSync}
            >
              <CloudDownload className="w-3.5 h-3.5" />
              Sync from Google Docs
            </Button>
          )}
          <Button variant="secondary" size="sm" onClick={() => setManageTaxonomyOpen(true)}>
            <FolderTree className="w-3.5 h-3.5" />
            Manage Subjects & Chapters
          </Button>
          <Button variant="secondary" size="sm" onClick={() => handleExport('csv')}>
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </Button>
          <Button variant="secondary" size="sm" onClick={() => handleExport('json')}>
            <Download className="w-3.5 h-3.5" />
            Export JSON
          </Button>
        </div>
      </div>

      {/* Organization & Filter Bar */}
      <Card className="p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800">
            {(
              [
                ['paper', 'By Source Paper'],
                ['subject', 'By Subject / Chapter'],
                ['all', 'Flat List'],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                onClick={() => setGroupMode(m)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer transition-colors ${
                  groupMode === m
                    ? 'bg-white dark:bg-slate-800 text-[#0F172A] dark:text-white shadow-xs'
                    : 'text-[#64748B] dark:text-slate-400'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <span className="text-xs text-[#64748B] dark:text-slate-400 tabular-nums">
            Showing {filtered.length} of {questions.length} question{questions.length === 1 ? '' : 's'}
          </span>
        </div>

        {/* 6 Filters: Search, Paper, Subject, Chapter, Verification, Language */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
          <div className="relative lg:col-span-2">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3 pointer-events-none" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search question, option, subject..."
              className="pl-9"
            />
          </div>

          <Select value={paperFilter} onChange={(e) => setPaperFilter(e.target.value)} aria-label="Filter by paper">
            <option value="all">All Papers</option>
            {papers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>

          <Select value={subjectFilter} onChange={(e) => setSubjectFilter(e.target.value)} aria-label="Filter by subject">
            <option value="all">All Subjects</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>

          <Select value={chapterFilter} onChange={(e) => setChapterFilter(e.target.value)} aria-label="Filter by chapter">
            <option value="all">All Chapters</option>
            <option value="__unclassified__">No Chapter Assigned</option>
            {availableChaptersForFilter.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>

          <div className="grid grid-cols-2 gap-2">
            <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status">
              <option value="all">All Status</option>
              <option value="verified">Verified</option>
              <option value="needs_review">Needs Review</option>
              <option value="unclassified">Unclassified</option>
            </Select>

            <Select value={languageFilter} onChange={(e) => setLanguageFilter(e.target.value)} aria-label="Filter by language">
              <option value="all">All Lang</option>
              <option value="English">English</option>
              <option value="Hindi">Hindi</option>
              <option value="Bilingual (Hindi + English)">Bilingual</option>
            </Select>
          </div>
        </div>

        {/* Bulk Actions Bar */}
        {selectedIds.length > 0 && (
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-[#2563EB] tabular-nums">
                {selectedIds.length} selected
              </span>
              <Select
                className="h-8 text-xs w-44"
                value={bulkSubjectId}
                onChange={(e) => {
                  setBulkSubjectId(e.target.value);
                  setBulkChapterId('');
                }}
              >
                <option value="">Assign subject...</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
              {bulkSubjectId && bulkChapters.length > 0 && (
                <Select
                  className="h-8 text-xs w-44"
                  value={bulkChapterId}
                  onChange={(e) => setBulkChapterId(e.target.value)}
                >
                  <option value="">No chapter</option>
                  {bulkChapters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              )}
              <Button
                variant="secondary"
                size="sm"
                disabled={busy || !bulkSubjectId}
                onClick={handleBulkAssignSubject}
              >
                <Tag className="w-3.5 h-3.5" />
                Assign Subject
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" disabled={busy} onClick={handleBulkVerify}>
                <CheckCircle2 className="w-3.5 h-3.5" />
                Verify Selected
              </Button>
              <Button variant="danger" size="sm" disabled={busy} onClick={handleBulkDelete}>
                <Trash2 className="w-3.5 h-3.5" />
                Delete Selected
              </Button>
            </div>
          </div>
        )}
      </Card>

      {errorMsg && (
        <div className="text-xs text-[#DC2626] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-lg px-4 py-2.5">
          {errorMsg}
        </div>
      )}

      {noticeMsg && (
        <div className="text-xs text-[#16A34A] bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 rounded-lg px-4 py-2.5">
          {noticeMsg}
        </div>
      )}

      {filtered.length === 0 ? (
        <EmptyState
          icon={<FileText className="w-5 h-5" />}
          title="No matching questions found"
          description="Adjust your filters or upload a new question paper from Admin Zone."
        />
      ) : (
        <div className="space-y-6">
          <div className="flex items-center justify-between px-1">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={selectedIds.length > 0 && selectedIds.length === filtered.length}
                onChange={toggleSelectAll}
              />
              Select all {filtered.length} visible question{filtered.length === 1 ? '' : 's'}
            </label>
          </div>

          {groupedSections.map((group) => (
            <div key={group.key} className="space-y-3">
              <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white px-1">
                {group.title}{' '}
                <span className="text-xs font-normal text-[#64748B] dark:text-slate-400 tabular-nums">
                  ({group.items.length})
                </span>
              </h3>
              <div className="space-y-3">
                {group.items.map((q) => (
                  <Card key={q.id} className="p-5">
                    <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                      <div className="flex items-start gap-3 min-w-0 flex-1">
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(q.id)}
                          onChange={() => toggleSelect(q.id)}
                          className="mt-1 shrink-0"
                        />
                        <div className="min-w-0 flex-1 space-y-2.5">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#64748B] dark:text-slate-400">
                            <span className="font-semibold text-[#0F172A] dark:text-white tabular-nums">
                              Q{q.questionNumber}
                            </span>
                            {q.examName && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-medium text-[#2563EB] dark:text-blue-400">
                                  {q.examName}
                                </span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span
                              className={
                                q.subjectId === 'sub_unclassified'
                                  ? 'text-amber-700 dark:text-amber-400 font-medium'
                                  : 'font-medium text-slate-700 dark:text-slate-200'
                              }
                            >
                              {q.subjectName || 'Unclassified'}
                            </span>
                            {q.chapterName && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{q.chapterName}</span>
                              </>
                            )}
                            {q.sectionLabel && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{q.sectionLabel}</span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span>{q.language || 'English'}</span>
                            <span aria-hidden="true">·</span>
                            <span>{q.sourcePaperName}</span>
                            <span aria-hidden="true">·</span>
                            <StatusText
                              tone={q.verificationStatus === 'verified' ? 'success' : 'warning'}
                              label={`Q: ${q.verificationStatus.replace('_', ' ')}`}
                            />
                            <span aria-hidden="true">·</span>
                            <StatusText
                              tone={
                                q.answerStatus === 'verified'
                                  ? 'success'
                                  : q.answerStatus === 'pending_review'
                                    ? 'warning'
                                    : 'danger'
                              }
                              label={`Key: ${q.correctAnswer ? `${q.correctAnswer} (${q.answerStatus.replace('_', ' ')})` : 'Unmatched'}`}
                            />
                            {q.sourceType === 'google_docs' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-medium text-[#2563EB] dark:text-blue-400">
                                  Google Docs
                                </span>
                                {q.manuallyEdited && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-amber-700 dark:text-amber-400">
                                      Manually edited
                                    </span>
                                  </>
                                )}
                                {q.syncStatus === 'removed_from_doc' && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-amber-700 dark:text-amber-400">
                                      Removed from Doc
                                    </span>
                                  </>
                                )}
                              </>
                            )}
                          </div>

                          <p className="text-sm font-medium text-[#0F172A] dark:text-white devanagari-prose whitespace-pre-wrap">
                            {q.originalText}
                          </p>

                          {q.englishTranslation && (
                            <p className="text-xs text-[#64748B] dark:text-slate-400 border-t border-slate-100 dark:border-slate-800 pt-2 whitespace-pre-wrap">
                              English: {q.englishTranslation}
                            </p>
                          )}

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
                                className={`px-3 py-2 rounded-lg border devanagari-prose ${
                                  q.correctAnswer === opt
                                    ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-[#0F172A] dark:text-white font-medium'
                                    : 'border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 text-slate-700 dark:text-slate-300'
                                }`}
                              >
                                <span className="font-semibold mr-1.5">({opt})</span>
                                {txt || <span className="text-[#DC2626]">Missing option</span>}
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>

                      <div className="flex lg:flex-col items-center lg:items-end gap-2 shrink-0">
                        <Button variant="secondary" size="sm" onClick={() => setEditingQuestion(q)}>
                          <Edit3 className="w-3.5 h-3.5" />
                          Edit
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => handleViewSource(q)}>
                          <Eye className="w-3.5 h-3.5" />
                          Source
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          className="text-[#DC2626] hover:text-red-700"
                          onClick={async () => {
                            setBusy(true);
                            setErrorMsg(null);
                            setNoticeMsg(null);
                            try {
                              await api.deleteQuestion(q.id);
                              setSelectedIds((prev) => prev.filter((id) => id !== q.id));
                              setNoticeMsg(`Deleted Q${q.questionNumber}.`);
                              await onRefreshAll();
                            } catch (err) {
                              setErrorMsg(err instanceof Error ? err.message : 'Failed to delete question.');
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Delete
                        </Button>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Contextual Manage Subjects & Chapters Modal */}
      {manageTaxonomyOpen && (
        <Dialog
          open
          onClose={() => setManageTaxonomyOpen(false)}
          title="Manage Subjects & Chapters"
          maxWidth="max-w-4xl"
        >
          <SubjectsAndChaptersView
            embedded
            subjects={subjects}
            chapters={chapters}
            onRefreshAll={onRefreshAll}
          />
        </Dialog>
      )}

      {/* Edit Question Modal */}
      {editingQuestion && (
        <EditQuestionModal
          question={editingQuestion}
          subjects={subjects}
          chapters={chapters}
          onClose={() => setEditingQuestion(null)}
          onSaved={async () => {
            setEditingQuestion(null);
            await onRefreshAll();
          }}
        />
      )}

      {/* View Source Document Modal */}
      {sourcePreview && (
        <Dialog
          open
          onClose={() => {
            URL.revokeObjectURL(sourcePreview.url);
            setSourcePreview(null);
          }}
          title={`Source Document: ${sourcePreview.title}`}
          maxWidth="max-w-4xl"
        >
          {sourcePreview.mimeType.includes('pdf') ? (
            <iframe
              src={sourcePreview.url}
              title={sourcePreview.title}
              className="w-full h-[70vh] rounded-lg border border-slate-200"
            />
          ) : sourcePreview.mimeType.startsWith('image/') ? (
            <img
              src={sourcePreview.url}
              alt={sourcePreview.title}
              referrerPolicy="no-referrer"
              className="max-w-full max-h-[70vh] mx-auto rounded-lg"
            />
          ) : (
            <iframe
              src={sourcePreview.url}
              title={sourcePreview.title}
              className="w-full h-[65vh] rounded-lg border border-slate-200 bg-white"
            />
          )}
        </Dialog>
      )}
    </div>
  );
}

function EditQuestionModal({
  question,
  subjects,
  chapters,
  onClose,
  onSaved,
}: {
  question: Question;
  subjects: Subject[];
  chapters: Chapter[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [questionNumber, setQuestionNumber] = useState(question.questionNumber);
  const [originalText, setOriginalText] = useState(question.originalText);
  const [englishTranslation, setEnglishTranslation] = useState(question.englishTranslation ?? '');
  const [optionA, setOptionA] = useState(question.optionA);
  const [optionB, setOptionB] = useState(question.optionB);
  const [optionC, setOptionC] = useState(question.optionC);
  const [optionD, setOptionD] = useState(question.optionD);
  const [correctAnswer, setCorrectAnswer] = useState<OptionKey | ''>(question.correctAnswer ?? '');
  const [explanation, setExplanation] = useState(question.explanation ?? '');
  const [subjectId, setSubjectId] = useState(question.subjectId);
  const [chapterId, setChapterId] = useState(question.chapterId ?? '');
  const [sectionLabel, setSectionLabel] = useState(question.sectionLabel ?? '');
  const [language, setLanguage] = useState(question.language ?? 'English');
  const [verificationStatus, setVerificationStatus] = useState<VerificationStatus>(question.verificationStatus);
  const [answerStatus, setAnswerStatus] = useState<AnswerStatus>(question.answerStatus);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const filteredChapters = chapters.filter((c) => c.subjectId === subjectId);
  const subjectOptions = useMemo(() => {
    if (subjects.some((s) => s.id === subjectId)) return subjects;
    return [
      {
        id: subjectId,
        name: question.subjectName || 'Unclassified',
        code: '',
        description: '',
        createdAt: '',
      },
      ...subjects,
    ];
  }, [subjects, subjectId, question.subjectName]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setModalError(null);
    try {
      const selectedSubj = subjectOptions.find((s) => s.id === subjectId);
      await api.updateQuestion(question.id, {
        questionNumber,
        originalText,
        englishTranslation: englishTranslation.trim() || null,
        optionA,
        optionB,
        optionC,
        optionD,
        correctAnswer: (correctAnswer || null) as OptionKey | null,
        explanation: explanation.trim() || null,
        subjectId,
        subjectName: selectedSubj?.name ?? question.subjectName,
        chapterId: chapterId || null,
        sectionLabel: sectionLabel.trim() || null,
        language,
        classificationStatus: subjectId === 'sub_unclassified' ? 'unclassified' : 'manual',
        verificationStatus,
        answerStatus,
        flaggedIssues: [],
      });
      await onSaved();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to save question changes.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={onClose} title={`Edit Question Q${question.questionNumber}`} maxWidth="max-w-3xl">
      <form onSubmit={handleSave} className="space-y-4">
        {modalError && (
          <div className="text-xs text-[#DC2626] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-lg px-3 py-2">
            {modalError}
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Q#</label>
            <Input
              type="number"
              value={questionNumber}
              onChange={(e) => setQuestionNumber(Number(e.target.value) || 1)}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Subject</label>
            <Select
              value={subjectId}
              onChange={(e) => {
                setSubjectId(e.target.value);
                setChapterId('');
              }}
            >
              {subjectOptions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Chapter</label>
            <Select value={chapterId} onChange={(e) => setChapterId(e.target.value)}>
              <option value="">None</option>
              {filteredChapters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Section Label (Optional)
            </label>
            <Input
              value={sectionLabel}
              onChange={(e) => setSectionLabel(e.target.value)}
              placeholder="e.g. Section A - Physics"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Language</label>
            <Select value={language} onChange={(e) => setLanguage(e.target.value)}>
              <option value="English">English</option>
              <option value="Hindi">Hindi</option>
              <option value="Bilingual (Hindi + English)">Bilingual (Hindi + English)</option>
            </Select>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Original Question Text *
            </label>
            <Textarea
              rows={4}
              value={originalText}
              onChange={(e) => setOriginalText(e.target.value)}
              required
              className="devanagari-prose"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Optional English Translation
            </label>
            <Textarea
              rows={4}
              value={englishTranslation}
              onChange={(e) => setEnglishTranslation(e.target.value)}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Option A</label>
            <Input value={optionA} onChange={(e) => setOptionA(e.target.value)} />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Option B</label>
            <Input value={optionB} onChange={(e) => setOptionB(e.target.value)} />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Option C</label>
            <Input value={optionC} onChange={(e) => setOptionC(e.target.value)} />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Option D</label>
            <Input value={optionD} onChange={(e) => setOptionD(e.target.value)} />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Correct Answer</label>
            <Select value={correctAnswer} onChange={(e) => setCorrectAnswer(e.target.value as OptionKey | '')}>
              <option value="">Unset</option>
              <option value="A">Option A</option>
              <option value="B">Option B</option>
              <option value="C">Option C</option>
              <option value="D">Option D</option>
            </Select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Question Verification
            </label>
            <Select
              value={verificationStatus}
              onChange={(e) => setVerificationStatus(e.target.value as VerificationStatus)}
            >
              <option value="pending">Pending</option>
              <option value="needs_review">Needs Review</option>
              <option value="verified">Verified</option>
            </Select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Answer Verification
            </label>
            <Select value={answerStatus} onChange={(e) => setAnswerStatus(e.target.value as AnswerStatus)}>
              <option value="unmatched">Unmatched</option>
              <option value="pending_review">Pending Review</option>
              <option value="verified">Verified</option>
            </Select>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
            Source Explanation (only if present in source)
          </label>
          <Textarea rows={2} value={explanation} onChange={(e) => setExplanation(e.target.value)} />
        </div>

        <div className="flex justify-end gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? 'Saving...' : 'Save Changes'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
