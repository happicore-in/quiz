import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileText, Image as ImageIcon, KeyRound, RefreshCw } from 'lucide-react';
import type { AnswerKeyMapping, AnswerStatus, OptionKey, QuestionBank } from '../../types.ts';
import { api } from '../../lib/api.ts';
import { fileToBase64, inspectPdfWithPdfJs } from '../../lib/pdfExtractor.ts';
import { Button, Card, Select, StatusText, Textarea } from '../ui/primitives.tsx';

interface MatchingRow extends AnswerKeyMapping {
  questionPreview: string | null;
}

interface ParsedAnswerDraft {
  questionNumber: number;
  answer: OptionKey | null;
  rawAnswer: string;
  conflictNote: string | null;
}

interface KeyOcrPageTask {
  pageNumber: number;
  label: string;
  image: { mimeType: string; base64Data: string; pageNumber: number };
  status: 'pending' | 'processing' | 'done' | 'failed';
  error?: string;
  items: ParsedAnswerDraft[];
}

export function UploadAnswerKey({
  papers,
  onRefreshAll,
  onAddNotification,
}: {
  papers: QuestionBank[];
  onRefreshAll: () => Promise<void>;
  onAddNotification: (title: string, detail: string, status: 'processing' | 'completed' | 'warning' | 'error') => void;
}) {
  const [paperId, setPaperId] = useState(papers[0]?.id ?? '');

  useEffect(() => {
    if (!paperId && papers[0]?.id) {
      setPaperId(papers[0].id);
    }
  }, [papers, paperId]);

  const [inputMode, setInputMode] = useState<'paste' | 'pdf' | 'image' | 'manual'>('paste');
  const [rawText, setRawText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [documentId, setDocumentId] = useState<string | null>(null);
  const [matchingRows, setMatchingRows] = useState<MatchingRow[]>([]);
  const [ocrPages, setOcrPages] = useState<KeyOcrPageTask[]>([]);
  const [progressMsg, setProgressMsg] = useState('');
  const [processing, setProcessing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const selectedPaper = useMemo(() => papers.find((p) => p.id === paperId) ?? null, [papers, paperId]);
  const failedPagesCount = useMemo(() => ocrPages.filter((p) => p.status === 'failed').length, [ocrPages]);

  const handleLoadManualGrid = async () => {
    if (!paperId) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setProcessing(true);
    try {
      const matched = await api.matchAnswerKey({ paperId, parsedItems: [] });
      setMatchingRows(matched.rows);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load questions for manual entry.');
    } finally {
      setProcessing(false);
    }
  };

  const runAnswerKeyOcr = async (initialTasks: KeyOcrPageTask[], targetPages?: number[]) => {
    let working = initialTasks.map((t) =>
      !targetPages || targetPages.includes(t.pageNumber)
        ? { ...t, status: 'pending' as const, error: undefined }
        : t
    );
    setOcrPages(working);

    const toProcess = working.filter((t) => !targetPages || targetPages.includes(t.pageNumber));
    for (let i = 0; i < toProcess.length; i++) {
      const targetNum = toProcess[i].pageNumber;
      const targetLabel = toProcess[i].label;
      setProgressMsg(`Running Answer Key OCR: ${targetLabel} (${i + 1} of ${toProcess.length})...`);
      working = working.map((t) => (t.pageNumber === targetNum ? { ...t, status: 'processing', error: undefined } : t));
      setOcrPages(working);

      try {
        const res = await api.extractAnswerKey({ mode: 'images', images: [toProcess[i].image] });
        working = working.map((t) =>
          t.pageNumber === targetNum ? { ...t, status: 'done', items: res.items, error: undefined } : t
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Answer key OCR failed on this page.';
        working = working.map((t) => (t.pageNumber === targetNum ? { ...t, status: 'failed', error: msg } : t));
      }
      setOcrPages(working);
    }

    const parsedItems = working.flatMap((p) => p.items);
    if (parsedItems.length > 0 && paperId) {
      const matched = await api.matchAnswerKey({ paperId, parsedItems });
      setMatchingRows(matched.rows);
    }

    const failed = working.filter((p) => p.status === 'failed').length;
    if (failed > 0) {
      const msg = `${failed} answer key page(s) failed OCR. Retry failed pages below.`;
      setErrorMsg(msg);
      onAddNotification('Answer Key OCR Partial', msg, 'warning');
    } else {
      setErrorMsg(null);
      onAddNotification('Answer Key Parsed', `Extracted ${parsedItems.length} answer entries.`, 'completed');
    }
  };

  const handleRetryPages = async (pageNumbers: number[]) => {
    if (ocrPages.length === 0 || pageNumbers.length === 0) return;
    setProcessing(true);
    setErrorMsg(null);
    try {
      await runAnswerKeyOcr(ocrPages, pageNumbers);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Retry failed.');
    } finally {
      setProcessing(false);
      setProgressMsg('');
    }
  };

  const handleParseAndMatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setOcrPages([]);
    if (!paperId) {
      setErrorMsg('Select a question paper first.');
      return;
    }

    if (inputMode === 'manual') {
      await handleLoadManualGrid();
      return;
    }

    setProcessing(true);
    onAddNotification('Answer Key Matching', `Matching answer key for ${selectedPaper?.name || 'paper'}`, 'processing');

    try {
      if (inputMode === 'paste') {
        if (!rawText.trim()) throw new Error('Paste answer key text first.');
        const up = await api.uploadDocuments([], 'answer_key', rawText.trim(), 1);
        setDocumentId(up.documents[0]?.id ?? null);
        const extracted = await api.extractAnswerKey({ mode: 'text', text: rawText.trim() });
        const matched = await api.matchAnswerKey({ paperId, parsedItems: extracted.items });
        setMatchingRows(matched.rows);
        const conflicts = matched.rows.filter((r) => r.conflictNote || !r.matchedQuestionId).length;
        onAddNotification(
          'Answer Key Parsed',
          `Matched ${matched.rows.length} entries (${conflicts} flagged for manual review).`,
          conflicts > 0 ? 'warning' : 'completed'
        );
      } else if (inputMode === 'pdf') {
        if (files.length === 0) throw new Error('Select an answer key PDF file.');
        const inspected = await inspectPdfWithPdfJs(files[0], false, (m) => setProgressMsg(m));
        const up = await api.uploadDocuments(files, 'answer_key', inspected.extractedText, inspected.pageCount);
        setDocumentId(up.documents[0]?.id ?? null);
        setRawText(inspected.extractedText || files[0].name);

        if (inspected.isScanned && inspected.pageImages.length > 0) {
          const tasks: KeyOcrPageTask[] = inspected.pageImages.map((img, idx) => ({
            pageNumber: idx + 1,
            label: `Page ${img.pageNumber}`,
            image: img,
            status: 'pending',
            items: [],
          }));
          await runAnswerKeyOcr(tasks);
        } else {
          const extracted = await api.extractAnswerKey({ mode: 'text', text: inspected.extractedText });
          const matched = await api.matchAnswerKey({ paperId, parsedItems: extracted.items });
          setMatchingRows(matched.rows);
          const conflicts = matched.rows.filter((r) => r.conflictNote || !r.matchedQuestionId).length;
          onAddNotification(
            'Answer Key Parsed',
            `Matched ${matched.rows.length} entries (${conflicts} flagged for manual review).`,
            conflicts > 0 ? 'warning' : 'completed'
          );
        }
      } else if (inputMode === 'image') {
        if (files.length === 0) throw new Error('Select an answer key image.');
        const up = await api.uploadDocuments(files, 'answer_key', '', files.length);
        setDocumentId(up.documents[0]?.id ?? null);
        setRawText(files.map((f) => f.name).join(', '));
        const imgs = await Promise.all(files.map((f, idx) => fileToBase64(f, idx + 1)));
        const tasks: KeyOcrPageTask[] = imgs.map((img, idx) => ({
          pageNumber: idx + 1,
          label: `Image ${idx + 1} (${files[idx].name})`,
          image: { mimeType: img.mimeType, base64Data: img.base64Data, pageNumber: idx + 1 },
          status: 'pending',
          items: [],
        }));
        await runAnswerKeyOcr(tasks);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to parse answer key.';
      setErrorMsg(msg);
      onAddNotification('Answer Key Error', msg, 'error');
    } finally {
      setProcessing(false);
      setProgressMsg('');
    }
  };

  const updateRow = (qNum: number, patch: Partial<MatchingRow>) => {
    setMatchingRows((prev) => prev.map((r) => (r.questionNumber === qNum ? { ...r, ...patch } : r)));
  };

  const handleSaveMappings = async () => {
    if (!paperId || matchingRows.length === 0) return;
    setSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await api.applyAnswerKey({
        paperId,
        documentId,
        rawInput: rawText,
        mappings: matchingRows,
      });
      await onRefreshAll();
      setSuccessMsg(`Saved answer key mappings for ${res.appliedCount} question(s).`);
      onAddNotification('Answer Key Saved', `Updated ${res.appliedCount} question answer mappings.`, 'completed');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save answer key.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-white">Upload Answer Key</h1>
        <p className="text-sm text-[#64748B] dark:text-slate-400 mt-1">
          Match official answer keys against uploaded question papers. OCR-extracted answers always require your explicit review before marking Verified.
        </p>
      </div>

      <Card className="p-5 sm:p-6 space-y-5">
        <form onSubmit={handleParseAndMatch} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Target Question Paper *
              </label>
              <Select value={paperId} onChange={(e) => setPaperId(e.target.value)} required>
                <option value="">Select a question paper...</option>
                {papers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.extractedCount ?? 0} Qs)
                  </option>
                ))}
              </Select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Answer Key Source
              </label>
              <div className="grid grid-cols-2 sm:flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800">
                {(
                  [
                    ['paste', 'Copy-Paste'],
                    ['pdf', 'PDF'],
                    ['image', 'Image OCR'],
                    ['manual', 'Manual Entry'],
                  ] as const
                ).map(([m, lbl]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      setInputMode(m);
                      setFiles([]);
                      setErrorMsg(null);
                      setOcrPages([]);
                    }}
                    className={`sm:flex-1 py-1.5 px-2 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                      inputMode === m
                        ? 'bg-white dark:bg-slate-800 text-[#0F172A] dark:text-white shadow-xs'
                        : 'text-[#64748B] dark:text-slate-400'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {inputMode === 'paste' && (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Paste Answer Key (supports formats like 1. B, Q2: C, 3) A, 4 - D)
              </label>
              <Textarea
                rows={6}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder={`1. B\n2. C\n3. A\n4. D`}
                className="font-mono text-xs"
              />
            </div>
          )}

          {inputMode === 'pdf' && (
            <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-200 dark:border-slate-700 rounded-xl p-6 text-center cursor-pointer hover:border-[#2563EB]">
              <FileText className="w-6 h-6 text-[#2563EB] mb-1.5" />
              <span className="text-sm font-medium text-[#0F172A] dark:text-white">
                {files[0]?.name || 'Select Answer Key PDF'}
              </span>
              <input
                type="file"
                accept="application/pdf"
                className="hidden"
                onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
              />
            </label>
          )}

          {inputMode === 'image' && (
            <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-200 dark:border-slate-700 rounded-xl p-6 text-center cursor-pointer hover:border-[#2563EB]">
              <ImageIcon className="w-6 h-6 text-[#2563EB] mb-1.5" />
              <span className="text-sm font-medium text-[#0F172A] dark:text-white">
                {files.length > 0 ? `${files.length} image(s) selected` : 'Select Answer Key Image(s)'}
              </span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                className="hidden"
                onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
              />
            </label>
          )}

          {errorMsg && (
            <div className="text-xs text-[#DC2626] dark:text-red-400 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-lg px-3.5 py-2.5">
              {errorMsg}
            </div>
          )}

          {successMsg && (
            <div className="text-xs text-[#16A34A] dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 rounded-lg px-3.5 py-2.5">
              {successMsg}
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <span className="text-xs text-[#64748B] dark:text-slate-400">{progressMsg}</span>
            <Button type="submit" variant="primary" disabled={processing || !paperId} className="w-full sm:w-auto">
              <KeyRound className="w-4 h-4" />
              {processing ? 'Matching...' : inputMode === 'manual' ? 'Load Paper Questions' : 'Parse & Match Answers'}
            </Button>
          </div>
        </form>
      </Card>

      {ocrPages.length > 0 && (
        <Card className="p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">
              Answer Key OCR Progress ({ocrPages.filter((p) => p.status === 'done').length}/{ocrPages.length})
            </h3>
            {failedPagesCount > 0 && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={processing}
                onClick={() => handleRetryPages(ocrPages.filter((p) => p.status === 'failed').map((p) => p.pageNumber))}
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
                <div className="min-w-0">
                  <p className="font-medium text-[#0F172A] dark:text-white truncate">{p.label}</p>
                  {p.status === 'done' && <p className="text-[#16A34A] mt-0.5">{p.items.length} answer(s) extracted</p>}
                  {p.status === 'processing' && <p className="text-[#2563EB] mt-0.5">Running OCR...</p>}
                  {p.status === 'pending' && <p className="text-[#64748B] mt-0.5">Queued</p>}
                  {p.status === 'failed' && <p className="text-[#DC2626] mt-0.5 break-words">{p.error}</p>}
                </div>
                {p.status === 'failed' && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={processing}
                    onClick={() => handleRetryPages([p.pageNumber])}
                    className="shrink-0"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Retry
                  </Button>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Matching Table */}
      {matchingRows.length > 0 && (
        <Card className="overflow-hidden">
          <div className="px-5 sm:px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">
                Answer Matching Table ({matchingRows.length} entries)
              </h3>
              <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5 tabular-nums">
                {matchingRows.filter((r) => r.status === 'verified').length} verified ·{' '}
                {matchingRows.filter((r) => r.status === 'pending_review').length} pending review ·{' '}
                {matchingRows.filter((r) => r.status === 'unmatched').length} unmatched
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() =>
                  setMatchingRows((prev) =>
                    prev.map((r) =>
                      r.matchedQuestionId && r.answer && !r.conflictNote ? { ...r, status: 'verified' } : r
                    )
                  )
                }
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Confirm Clean Matches Verified
              </Button>
              <Button type="button" variant="primary" size="sm" disabled={saving} onClick={handleSaveMappings}>
                {saving ? 'Saving...' : 'Save Answer Key'}
              </Button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm min-w-[680px]">
              <thead className="bg-slate-50 dark:bg-slate-950/50 text-xs text-[#64748B] dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                <tr>
                  <th className="px-5 py-3 font-medium">Question</th>
                  <th className="px-4 py-3 font-medium">Question Preview</th>
                  <th className="px-4 py-3 font-medium w-36">Correct Answer</th>
                  <th className="px-4 py-3 font-medium w-44">Status</th>
                  <th className="px-5 py-3 font-medium">Notes / Conflicts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {matchingRows.map((row) => (
                  <tr key={row.questionNumber} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                    <td className="px-5 py-3 font-semibold tabular-nums">Q{row.questionNumber}</td>
                    <td className="px-4 py-3 text-xs text-[#64748B] dark:text-slate-400 max-w-md truncate">
                      {row.questionPreview || '— Not found in paper —'}
                    </td>
                    <td className="px-4 py-3">
                      <Select
                        className="h-8 text-xs"
                        value={row.answer ?? ''}
                        onChange={(e) => {
                          const val = (e.target.value || null) as OptionKey | null;
                          updateRow(row.questionNumber, {
                            answer: val,
                            status: val && row.matchedQuestionId ? 'verified' : 'unmatched',
                            conflictNote: null,
                          });
                        }}
                      >
                        <option value="">Unset</option>
                        <option value="A">A</option>
                        <option value="B">B</option>
                        <option value="C">C</option>
                        <option value="D">D</option>
                      </Select>
                    </td>
                    <td className="px-4 py-3">
                      <Select
                        className="h-8 text-xs"
                        value={row.status}
                        onChange={(e) => updateRow(row.questionNumber, { status: e.target.value as AnswerStatus })}
                      >
                        <option value="verified">Verified</option>
                        <option value="pending_review">Pending Review</option>
                        <option value="unmatched">Unmatched</option>
                      </Select>
                    </td>
                    <td className="px-5 py-3 text-xs">
                      {row.conflictNote ? (
                        <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          {row.conflictNote}
                        </span>
                      ) : (
                        <StatusText
                          tone={row.status === 'verified' ? 'success' : row.status === 'pending_review' ? 'warning' : 'danger'}
                          label={row.status === 'verified' ? 'Confirmed' : row.status === 'pending_review' ? 'Pending Review' : 'Unmatched'}
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
