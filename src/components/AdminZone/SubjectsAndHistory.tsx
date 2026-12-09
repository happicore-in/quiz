import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Edit3,
  Eye,
  FileSpreadsheet,
  FileUp,
  FolderTree,
  KeyRound,
  Plus,
  Trash2,
} from 'lucide-react';
import type { Chapter, DocumentRecord, QuestionBank, Subject } from '../../types.ts';
import { api } from '../../lib/api.ts';
import { formatDateTime, formatFileSize } from '../../lib/utils.ts';
import { Button, Card, Dialog, Input, Select, StatusText } from '../ui/primitives.tsx';

export function SubjectsAndChaptersView({
  subjects,
  chapters,
  embedded = false,
  onRefreshAll,
}: {
  subjects: Subject[];
  chapters: Chapter[];
  embedded?: boolean;
  onRefreshAll: () => Promise<void>;
}) {
  const selectableForChapter = useMemo(
    () => subjects.filter((s) => s.id !== 'sub_unclassified'),
    [subjects]
  );
  const [subName, setSubName] = useState('');
  const [subCode, setSubCode] = useState('');
  const [chapSubjectId, setChapSubjectId] = useState(selectableForChapter[0]?.id ?? '');
  const [chapName, setChapName] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleAddSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!subName.trim()) return;
    try {
      await api.createSubject({ name: subName.trim(), code: subCode.trim() });
      setSubName('');
      setSubCode('');
      await onRefreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create subject.');
    }
  };

  const handleAddChapter = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!chapSubjectId || !chapName.trim()) return;
    try {
      await api.createChapter({ subjectId: chapSubjectId, name: chapName.trim() });
      setChapName('');
      await onRefreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create chapter.');
    }
  };

  return (
    <div className="space-y-5">
      {!embedded && (
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-white">Subjects & Chapters</h1>
          <p className="text-sm text-[#64748B] dark:text-slate-400 mt-1">
            Organize your personal question taxonomy across subjects and chapters.
          </p>
        </div>
      )}

      {errorMsg && (
        <div className="text-xs text-[#DC2626] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-lg px-4 py-2.5">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Card className="p-5 space-y-4">
          <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white flex items-center gap-2">
            <FolderTree className="w-4 h-4 text-[#2563EB]" />
            Subjects ({subjects.length})
          </h3>
          <form onSubmit={handleAddSubject} className="flex flex-col sm:flex-row gap-2">
            <Input
              value={subName}
              onChange={(e) => setSubName(e.target.value)}
              placeholder="Subject name (e.g. Indian Polity)"
              required
            />
            <Input
              value={subCode}
              onChange={(e) => setSubCode(e.target.value)}
              placeholder="Code"
              className="w-full sm:w-24"
            />
            <Button type="submit" variant="primary" size="md" className="shrink-0">
              <Plus className="w-4 h-4" />
              Add
            </Button>
          </form>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
            {subjects.map((s) => (
              <div key={s.id} className="py-2.5 flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium text-[#0F172A] dark:text-white">
                    {s.name}{' '}
                    {s.code && <span className="text-xs text-[#64748B]">({s.code})</span>}
                  </p>
                  <p className="text-xs text-[#64748B] dark:text-slate-400 tabular-nums">
                    {s.chapterCount ?? 0} chapters · {s.questionCount ?? 0} questions
                  </p>
                </div>
                {s.id === 'sub_unclassified' ? (
                  <span className="text-[11px] text-[#64748B] dark:text-slate-400 shrink-0">Default fallback</span>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-[#DC2626]"
                    onClick={async () => {
                      setErrorMsg(null);
                      try {
                        await api.deleteSubject(s.id);
                        await onRefreshAll();
                      } catch (err) {
                        setErrorMsg(err instanceof Error ? err.message : 'Cannot delete subject.');
                      }
                    }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                )}
              </div>
            ))}
          </div>
        </Card>

        <Card className="p-5 space-y-4">
          <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">Chapters ({chapters.length})</h3>
          <form onSubmit={handleAddChapter} className="flex flex-col sm:flex-row gap-2">
            <Select value={chapSubjectId} onChange={(e) => setChapSubjectId(e.target.value)} required>
              <option value="">Select subject...</option>
              {selectableForChapter.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
            <Input
              value={chapName}
              onChange={(e) => setChapName(e.target.value)}
              placeholder="Chapter name"
              required
            />
            <Button type="submit" variant="primary" size="md" className="shrink-0">
              <Plus className="w-4 h-4" />
              Add
            </Button>
          </form>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
            {chapters.map((c) => (
              <div key={c.id} className="py-2.5 flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium text-[#0F172A] dark:text-white">{c.name}</p>
                  <p className="text-xs text-[#64748B] dark:text-slate-400 tabular-nums">
                    {c.subjectName} · {c.questionCount ?? 0} questions
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-[#DC2626]"
                  onClick={async () => {
                    await api.deleteChapter(c.id);
                    await onRefreshAll();
                  }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </Button>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}

export function ImportHistoryView({
  papers,
  documents,
  onReviewPaper,
  onUploadNew,
  onRefreshAll,
}: {
  papers: QuestionBank[];
  documents: DocumentRecord[];
  onReviewPaper: (paperId: string) => void;
  onUploadNew: () => void;
  onRefreshAll: () => Promise<void>;
}) {
  const [preview, setPreview] = useState<{ title: string; url: string; mimeType: string } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [showRawDocs, setShowRawDocs] = useState(false);

  const linkedDocIds = useMemo(() => {
    const ids = new Set<string>();
    for (const p of papers) {
      if (p.sourceDocumentId) ids.add(p.sourceDocumentId);
      if (p.answerKeyDocumentId) ids.add(p.answerKeyDocumentId);
    }
    return ids;
  }, [papers]);

  const unlinkedDocs = useMemo(
    () => documents.filter((d) => !linkedDocIds.has(d.id)),
    [documents, linkedDocIds]
  );

  const openDocumentById = async (docId: string, title: string) => {
    setErrorMsg(null);
    try {
      const { blob, mimeType } = await api.fetchDocumentBlob(docId);
      const url = URL.createObjectURL(blob);
      setPreview({ title, url, mimeType });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to open archived source file.');
    }
  };

  const handleDeletePaper = async (paper: QuestionBank) => {
    setDeletingId(paper.id);
    setErrorMsg(null);
    try {
      await api.deletePaper(paper.id);
      await onRefreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete paper.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-white">Import History</h1>
          <p className="text-sm text-[#64748B] dark:text-slate-400 mt-1">
            Each uploaded question paper is tracked as a single unified record with its answer key, subject breakdown, and verification status.
          </p>
        </div>
        <Button variant="primary" onClick={onUploadNew}>
          <FileUp className="w-4 h-4" />
          Upload Question Paper
        </Button>
      </div>

      {errorMsg && (
        <div className="text-xs text-[#DC2626] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-lg px-4 py-2.5">
          {errorMsg}
        </div>
      )}

      <Card className="overflow-hidden">
        {papers.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#64748B] dark:text-slate-400 flex flex-col items-center gap-3">
            <FileSpreadsheet className="w-5 h-5 text-slate-400" />
            <p>No question papers imported yet.</p>
            <Button variant="secondary" size="sm" onClick={onUploadNew}>
              Upload Your First Paper
            </Button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm min-w-[920px]">
              <thead className="bg-slate-50 dark:bg-slate-950/50 text-xs text-[#64748B] dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                <tr>
                  <th className="px-5 py-3 font-medium">Question Paper & Files</th>
                  <th className="px-4 py-3 font-medium">Detected Subjects</th>
                  <th className="px-4 py-3 font-medium text-right">Questions</th>
                  <th className="px-4 py-3 font-medium">Extraction Status</th>
                  <th className="px-4 py-3 font-medium">Answer Matching</th>
                  <th className="px-4 py-3 font-medium">Uploaded</th>
                  <th className="px-5 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {papers.map((p) => {
                  const extracted = p.extractedCount ?? 0;
                  const verifiedQs = p.verifiedCount ?? 0;
                  const verifiedAns = p.verifiedAnswerCount ?? 0;
                  const matchedAns = p.matchedAnswerCount ?? 0;
                  const subjectsSummary =
                    p.detectedSubjects && p.detectedSubjects.length > 0
                      ? p.detectedSubjects.map((s) => `${s.subjectName} (${s.count})`).join(', ')
                      : p.subjectName || 'Unclassified';

                  const extractionTone =
                    extracted > 0 && verifiedQs === extracted ? 'success' : extracted > 0 ? 'warning' : 'neutral';
                  const extractionLabel =
                    extracted > 0 && verifiedQs === extracted
                      ? 'Verified'
                      : extracted > 0
                        ? `Needs Review (${verifiedQs}/${extracted})`
                        : 'Draft';

                  const answerTone =
                    p.answerMatchStatus === 'verified'
                      ? 'success'
                      : p.answerMatchStatus === 'partial_or_pending'
                        ? 'warning'
                        : 'neutral';
                  const answerLabel =
                    p.answerMatchStatus === 'verified'
                      ? `${verifiedAns}/${extracted} Verified`
                      : p.answerMatchStatus === 'partial_or_pending'
                        ? matchedAns === extracted
                          ? `${matchedAns}/${extracted} Pending Review`
                          : `${matchedAns}/${extracted} Matched`
                        : 'No Answer Key';

                  return (
                    <tr
                      key={p.id}
                      data-testid={`import-history-row-${p.id}`}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 align-top"
                    >
                      <td className="px-5 py-3.5 max-w-[280px]">
                        <p className="font-semibold text-[#0F172A] dark:text-white leading-snug">{p.name}</p>
                        <div className="mt-1 space-y-0.5 text-xs text-[#64748B] dark:text-slate-400">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate">
                              {p.importMethod === 'manual'
                                ? `Manual Entry${p.examName ? ` · ${p.examName}` : ''}`
                                : `Paper: ${p.sourceFileName || 'Pasted / text import'}`}
                            </span>
                            {p.sourceDocumentId && (
                              <button
                                type="button"
                                onClick={() => openDocumentById(p.sourceDocumentId!, p.sourceFileName || p.name)}
                                className="text-[#2563EB] hover:underline shrink-0 inline-flex items-center gap-0.5 cursor-pointer"
                              >
                                <Eye className="w-3 h-3" />
                                View
                              </button>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <KeyRound className="w-3 h-3 shrink-0" />
                            <span className="truncate">
                              {p.importMethod === 'manual'
                                ? `Answers: ${matchedAns}/${extracted} selected`
                                : `Key: ${p.answerKeyFileName || 'Not uploaded yet'}`}
                            </span>
                            {p.answerKeyDocumentId && (
                              <button
                                type="button"
                                onClick={() =>
                                  openDocumentById(
                                    p.answerKeyDocumentId!,
                                    p.answerKeyFileName || `${p.name} — Answer Key`
                                  )
                                }
                                className="text-[#2563EB] hover:underline shrink-0 inline-flex items-center gap-0.5 cursor-pointer"
                              >
                                <Eye className="w-3 h-3" />
                                View
                              </button>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="px-4 py-3.5 text-xs text-slate-700 dark:text-slate-300 max-w-[220px]">
                        <p className="leading-relaxed">{subjectsSummary}</p>
                      </td>

                      <td className="px-4 py-3.5 text-right font-semibold tabular-nums text-[#0F172A] dark:text-white">
                        {extracted}
                      </td>

                      <td className="px-4 py-3.5">
                        <StatusText tone={extractionTone} label={extractionLabel} />
                      </td>

                      <td className="px-4 py-3.5">
                        <StatusText tone={answerTone} label={answerLabel} />
                      </td>

                      <td className="px-4 py-3.5 text-xs text-[#64748B] dark:text-slate-400 tabular-nums whitespace-nowrap">
                        {formatDateTime(p.createdAt)}
                      </td>

                      <td className="px-5 py-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <Button
                            variant="secondary"
                            size="sm"
                            data-testid={`review-paper-btn-${p.id}`}
                            onClick={() => onReviewPaper(p.id)}
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            Review / Edit / Continue
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={deletingId === p.id}
                            className="text-[#DC2626]"
                            onClick={() => handleDeletePaper(p)}
                            aria-label={`Delete ${p.name}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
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

      {unlinkedDocs.length > 0 && (
        <Card className="overflow-hidden">
          <button
            type="button"
            onClick={() => setShowRawDocs((v) => !v)}
            className="w-full px-5 py-3.5 flex items-center justify-between text-left hover:bg-slate-50/70 dark:hover:bg-slate-800/30 cursor-pointer"
          >
            <div>
              <p className="text-xs font-semibold text-[#0F172A] dark:text-white">
                Additional Archived Source Files ({unlinkedDocs.length})
              </p>
              <p className="text-xs text-[#64748B] dark:text-slate-400">
                Standalone source uploads or earlier draft attachments preserved on disk.
              </p>
            </div>
            {showRawDocs ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
          </button>
          {showRawDocs && (
            <div className="overflow-x-auto border-t border-slate-100 dark:border-slate-800">
              <table className="w-full text-left text-xs min-w-[600px]">
                <thead className="bg-slate-50 dark:bg-slate-950/50 text-[#64748B] dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                  <tr>
                    <th className="px-5 py-2.5 font-medium">File Name</th>
                    <th className="px-4 py-2.5 font-medium">Type</th>
                    <th className="px-4 py-2.5 font-medium text-right">Size</th>
                    <th className="px-4 py-2.5 font-medium">Uploaded</th>
                    <th className="px-5 py-2.5 font-medium text-right">Source</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {unlinkedDocs.map((doc) => (
                    <tr key={doc.id}>
                      <td className="px-5 py-2.5 font-medium text-[#0F172A] dark:text-white">{doc.fileName}</td>
                      <td className="px-4 py-2.5 text-[#64748B]">
                        {doc.docType === 'answer_key' ? 'Answer Key' : 'Question Paper'}
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-[#64748B]">
                        {formatFileSize(doc.fileSize)}
                      </td>
                      <td className="px-4 py-2.5 tabular-nums text-[#64748B]">{formatDateTime(doc.createdAt)}</td>
                      <td className="px-5 py-2.5 text-right">
                        <Button variant="ghost" size="sm" onClick={() => openDocumentById(doc.id, doc.fileName)}>
                          <Eye className="w-3.5 h-3.5" />
                          View
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {preview && (
        <Dialog
          open
          onClose={() => {
            URL.revokeObjectURL(preview.url);
            setPreview(null);
          }}
          title={preview.title}
          maxWidth="max-w-4xl"
        >
          {preview.mimeType.startsWith('image/') ? (
            <img
              src={preview.url}
              alt={preview.title}
              referrerPolicy="no-referrer"
              className="max-w-full max-h-[70vh] mx-auto rounded-lg"
            />
          ) : (
            <iframe
              src={preview.url}
              title={preview.title}
              className="w-full h-[70vh] rounded-lg border border-slate-200 bg-white"
            />
          )}
        </Dialog>
      )}
    </div>
  );
}
