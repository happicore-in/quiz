import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Edit3,
  ExternalLink,
  FileText,
  FolderSearch,
  History,
  Link2,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type {
  Chapter,
  GoogleDocSource,
  GoogleDocSyncDiffStatus,
  GoogleDocSyncPreview,
  GoogleSyncLog,
  OptionKey,
  ParsedGoogleDocQuestionItem,
  Subject,
} from '../../types.ts';
import { api } from '../../lib/api.ts';
import { EXAM_PRESETS } from '../../lib/examPresets.ts';
import {
  clearCachedGoogleToken,
  getGoogleAccessToken,
  getGoogleConnectionState,
  googleWorkspaceDisconnect,
  googleWorkspaceSignIn,
  initGoogleWorkspaceAuth,
  type GoogleConnectionState,
} from '../../lib/googleAuth.ts';
import { openGoogleDocsPicker } from '../../lib/googlePicker.ts';
import { formatDateTime } from '../../lib/utils.ts';
import { Button, Card, Dialog, EmptyState, Input, Select, StatusText, Textarea } from '../ui/primitives.tsx';

interface EditablePreviewItem extends ParsedGoogleDocQuestionItem {
  include: boolean;
  conflictAction: 'keep_local' | 'use_doc';
  expandedEdit: boolean;
}

const SAMPLE_GOOGLE_DOC_TEMPLATE = `Exam: UPTET Paper 1
Subject: Environmental Studies (EVS)

1. वायुमंडल की सबसे निचली परत कौन सी है?
(A) समताप मंडल
(B) क्षोभ मंडल
(C) मध्य मंडल
(D) आयन मंडल
Correct Answer: B
Explanation: क्षोभ मंडल (Troposphere) पृथ्वी की सतह के सबसे निकट स्थित परत है, जहाँ अधिकांश मौसमी घटनाएँ होती हैं।

2. Which gas is primarily responsible for the greenhouse effect?
(A) Oxygen
(B) Nitrogen
(C) Carbon Dioxide
(D) Argon
Correct Answer: C
Explanation: Carbon dioxide traps outgoing infrared radiation in Earth's atmosphere.`;

function GoogleLogoSvg() {
  return (
    <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" className="w-4 h-4 shrink-0 block">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
      <path fill="none" d="M0 0h48v48H0z" />
    </svg>
  );
}

function diffStatusMeta(status: GoogleDocSyncDiffStatus): {
  label: string;
  tone: 'success' | 'warning' | 'danger' | 'neutral';
} {
  switch (status) {
    case 'new':
      return { label: 'New Question', tone: 'success' };
    case 'modified':
      return { label: 'Modified in Doc', tone: 'warning' };
    case 'conflict':
      return { label: 'Conflict (Manually Edited)', tone: 'danger' };
    case 'duplicate':
      return { label: 'Duplicate in Bank', tone: 'warning' };
    case 'unchanged':
      return { label: 'Unchanged', tone: 'neutral' };
  }
}

export function GoogleDocsSyncView({
  subjects,
  chapters,
  onRefreshAll,
  onAddNotification,
  onOpenQuestionBank,
}: {
  subjects: Subject[];
  chapters: Chapter[];
  onRefreshAll: () => Promise<void>;
  onAddNotification: (title: string, detail: string, status: 'processing' | 'completed' | 'warning' | 'error') => void;
  onOpenQuestionBank: () => void;
}) {
  const [conn, setConn] = useState<GoogleConnectionState>(() => getGoogleConnectionState());
  const [authBusy, setAuthBusy] = useState(false);

  const [sources, setSources] = useState<GoogleDocSource[]>([]);
  const [logs, setLogs] = useState<GoogleSyncLog[]>([]);
  const [loadingRegistry, setLoadingRegistry] = useState(true);

  const [docUrlInput, setDocUrlInput] = useState('');
  const [fetchingPreview, setFetchingPreview] = useState(false);
  const [syncingSourceId, setSyncingSourceId] = useState<string | null>(null);
  const [pickerBusy, setPickerBusy] = useState(false);

  // Format guide & template state
  const [showFormatGuide, setShowFormatGuide] = useState(false);
  const [copiedTemplate, setCopiedTemplate] = useState(false);

  // Active Preview & Review State
  const [preview, setPreview] = useState<GoogleDocSyncPreview | null>(null);
  const [previewItems, setPreviewItems] = useState<EditablePreviewItem[]>([]);
  const [previewFilter, setPreviewFilter] = useState<'all' | 'new' | 'modified' | 'conflict' | 'attention'>('all');
  const [paperName, setPaperName] = useState('');
  const [selectedExamPresetId, setSelectedExamPresetId] = useState('');
  const [customExamName, setCustomExamName] = useState('');
  const [selectedSubjectValue, setSelectedSubjectValue] = useState('');
  const [selectedChapterId, setSelectedChapterId] = useState('');
  const [committing, setCommitting] = useState(false);

  // Unlink confirmation dialog state
  const [unlinkTarget, setUnlinkTarget] = useState<GoogleDocSource | null>(null);
  const [unlinking, setUnlinking] = useState(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const loadRegistry = useCallback(async () => {
    setLoadingRegistry(true);
    try {
      const [srcs, syncLogs] = await Promise.all([api.getGoogleDocSources(), api.getGoogleSyncLogs()]);
      setSources(srcs);
      setLogs(syncLogs);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load linked Google Docs.');
    } finally {
      setLoadingRegistry(false);
    }
  }, []);

  useEffect(() => {
    void loadRegistry();
    const unsub = initGoogleWorkspaceAuth(
      (user) => setConn(getGoogleConnectionState(user)),
      (user) => setConn(getGoogleConnectionState(user))
    );
    return unsub;
  }, [loadRegistry]);

  // Preset + existing DB subject options for the preview assignment dropdown
  const activeExamPreset = useMemo(
    () => (selectedExamPresetId ? EXAM_PRESETS.find((p) => p.id === selectedExamPresetId) ?? null : null),
    [selectedExamPresetId]
  );

  const subjectDropdownOptions = useMemo(() => {
    const seen = new Set<string>();
    const opts: Array<{ value: string; label: string; subjectId?: string; subjectName: string }> = [];

    const pushPresetSubject = (subjectName: string, displayLabel: string) => {
      const key = subjectName.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      const existing = subjects.find((s) => s.name.toLowerCase() === key);
      opts.push({
        value: existing ? `id:${existing.id}` : `name:${subjectName}`,
        label: displayLabel,
        subjectId: existing?.id,
        subjectName,
      });
    };

    if (activeExamPreset) {
      for (const presetSub of activeExamPreset.subjects) {
        if (presetSub.subOptions && presetSub.subOptions.length > 0) {
          for (const sub of presetSub.subOptions) {
            pushPresetSubject(sub.subjectName, `${presetSub.subjectName} — ${sub.label}`);
          }
        } else {
          pushPresetSubject(presetSub.subjectName, presetSub.label);
        }
      }
    }

    if (preview?.header.subject) {
      pushPresetSubject(preview.header.subject, preview.header.subject);
    }

    for (const s of subjects) {
      const key = s.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      opts.push({
        value: `id:${s.id}`,
        label: s.name,
        subjectId: s.id,
        subjectName: s.name,
      });
    }

    return opts;
  }, [activeExamPreset, preview?.header.subject, subjects]);

  const resolvedSelectedSubjectId = useMemo(() => {
    if (selectedSubjectValue.startsWith('id:')) return selectedSubjectValue.slice(3);
    return '';
  }, [selectedSubjectValue]);

  const availableChapters = useMemo(() => {
    if (!resolvedSelectedSubjectId) return [];
    return chapters.filter((c) => c.subjectId === resolvedSelectedSubjectId);
  }, [chapters, resolvedSelectedSubjectId]);

  const hydratePreviewState = useCallback(
    (data: GoogleDocSyncPreview) => {
      setPreview(data);
      setPaperName(data.title);
      setPreviewFilter('all');
      setSelectedChapterId('');

      // Pre-fill exam preset from existing source or document header
      const examHint = data.existingExamPreset || data.header.exam || '';
      const matchedPreset = EXAM_PRESETS.find(
        (p) =>
          p.label.toLowerCase() === examHint.toLowerCase() ||
          p.shortLabel.toLowerCase() === examHint.toLowerCase() ||
          (examHint && p.label.toLowerCase().includes(examHint.toLowerCase()))
      );
      if (matchedPreset) {
        setSelectedExamPresetId(matchedPreset.id);
        setCustomExamName('');
      } else {
        setSelectedExamPresetId('');
        setCustomExamName(examHint);
      }

      // Pre-fill subject from existing source or document header
      if (data.existingSubjectId) {
        setSelectedSubjectValue(`id:${data.existingSubjectId}`);
      } else if (data.header.subject) {
        const subHint = data.header.subject.toLowerCase();
        const foundSub = subjects.find(
          (s) => s.name.toLowerCase() === subHint || s.name.toLowerCase().includes(subHint)
        );
        if (foundSub) {
          setSelectedSubjectValue(`id:${foundSub.id}`);
        } else {
          setSelectedSubjectValue(`name:${data.header.subject}`);
        }
      } else {
        const unclassified = subjects.find((s) => s.id === 'sub_unclassified');
        setSelectedSubjectValue(unclassified ? `id:${unclassified.id}` : '');
      }

      setPreviewItems(
        data.items.map((it) => ({
          ...it,
          // Default include: new & modified checked; duplicates unchecked; unchanged false (no write needed); conflicts kept local by default
          include: it.diffStatus === 'new' || it.diffStatus === 'modified',
          conflictAction: 'keep_local',
          expandedEdit: false,
        }))
      );
    },
    [subjects]
  );

  const handleGoogleConnect = async (forceConsent = false) => {
    setAuthBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const result = await googleWorkspaceSignIn(forceConsent);
      setConn(getGoogleConnectionState(result.user));
      setNoticeMsg(`Connected Google account (${result.user.email ?? 'Google Account'}).`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to connect Google account.';
      if (!msg.includes('popup-closed-by-user')) {
        setErrorMsg(msg);
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handleGoogleDisconnect = async () => {
    setAuthBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await googleWorkspaceDisconnect();
      setConn(getGoogleConnectionState(null));
      setNoticeMsg('Disconnected Google account. Previously imported questions remain safely in your Question Bank.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to disconnect Google account.');
    } finally {
      setAuthBusy(false);
    }
  };

  const fetchPreviewForDoc = async (docUrlOrId: string, titleHint?: string) => {
    const token = getGoogleAccessToken();
    if (!token) {
      setErrorMsg('Your Google session needs reconnection. Click "Sign in with Google" or "Reconnect" first.');
      return;
    }

    setErrorMsg(null);
    setNoticeMsg(null);
    setFetchingPreview(true);
    try {
      const data = await api.parseGoogleDocPreview(
        { docUrlOrId: docUrlOrId.trim(), title: titleHint },
        token
      );
      hydratePreviewState(data);
      if (data.items.length === 0) {
        setErrorMsg(
          'Connected to the Google Doc, but no structured MCQ questions were detected. Check the format guide below.'
        );
      } else {
        setNoticeMsg(
          `Loaded "${data.title}" — detected ${data.counts.total} question(s). Review and confirm below before importing.`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to fetch Google Doc.';
      if (msg.toLowerCase().includes('expired') || msg.toLowerCase().includes('revoked')) {
        clearCachedGoogleToken();
        setConn(getGoogleConnectionState());
      }
      setErrorMsg(msg);
    } finally {
      setFetchingPreview(false);
    }
  };

  const handleOpenPicker = async () => {
    const token = getGoogleAccessToken();
    if (!token) {
      setErrorMsg('Please sign in with Google first to browse your Google Docs.');
      return;
    }
    setPickerBusy(true);
    setErrorMsg(null);
    try {
      const picked = await openGoogleDocsPicker(token);
      if (picked) {
        setDocUrlInput(picked.url);
        await fetchPreviewForDoc(picked.id, picked.name);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to open Google Picker.');
    } finally {
      setPickerBusy(false);
    }
  };

  const handleSyncLinkedSource = async (src: GoogleDocSource) => {
    setSyncingSourceId(src.id);
    try {
      await fetchPreviewForDoc(src.googleDocId, src.title);
    } finally {
      setSyncingSourceId(null);
    }
  };

  const updatePreviewItem = (idx: number, patch: Partial<EditablePreviewItem>) => {
    setPreviewItems((prev) =>
      prev.map((item, i) => {
        if (i !== idx) return item;
        const next = { ...item, ...patch };
        const issues: string[] = [];
        if (!next.originalText.trim()) issues.push('Missing question text');
        if (!next.optionA.trim()) issues.push('Missing Option A');
        if (!next.optionB.trim()) issues.push('Missing Option B');
        if (!next.optionC.trim()) issues.push('Missing Option C');
        if (!next.optionD.trim()) issues.push('Missing Option D');
        if (!next.correctAnswer) issues.push('Correct answer not specified in document — select A/B/C/D manually');
        const incomplete =
          !next.originalText.trim() ||
          !next.optionA.trim() ||
          !next.optionB.trim() ||
          !next.optionC.trim() ||
          !next.optionD.trim();
        next.flaggedIssues = issues;
        next.validationStatus = incomplete ? 'incomplete' : issues.length > 0 ? 'needs_review' : 'valid';
        return next;
      })
    );
  };

  const filteredPreviewItems = useMemo(() => {
    return previewItems
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => {
        if (previewFilter === 'all') return true;
        if (previewFilter === 'attention') {
          return !item.correctAnswer || item.validationStatus !== 'valid';
        }
        return item.diffStatus === previewFilter;
      });
  }, [previewItems, previewFilter]);

  const liveCounts = useMemo(() => {
    let selectedToWrite = 0;
    let missingAns = 0;
    let incomplete = 0;
    let conflictsApplyingDoc = 0;
    for (const it of previewItems) {
      if (!it.correctAnswer) missingAns++;
      if (it.validationStatus === 'incomplete') incomplete++;
      if (it.diffStatus === 'conflict' && it.conflictAction === 'use_doc' && it.include) {
        conflictsApplyingDoc++;
        selectedToWrite++;
      } else if (it.diffStatus !== 'unchanged' && it.diffStatus !== 'conflict' && it.include) {
        selectedToWrite++;
      }
    }
    return { selectedToWrite, missingAns, incomplete, conflictsApplyingDoc };
  }, [previewItems]);

  const handleConfirmImportSync = async () => {
    if (!preview) return;
    setCommitting(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const selectedOpt = subjectDropdownOptions.find((o) => o.value === selectedSubjectValue);
      const fallbackSubjectId = selectedSubjectValue.startsWith('id:') ? selectedSubjectValue.slice(3) : undefined;
      const fallbackSubjectName = selectedSubjectValue.startsWith('name:') ? selectedSubjectValue.slice(5) : undefined;
      const examPresetName = activeExamPreset ? activeExamPreset.label : customExamName.trim();

      const res = await api.importSyncGoogleDoc({
        googleDocId: preview.googleDocId,
        title: preview.title,
        url: preview.url,
        modifiedTime: preview.modifiedTime,
        contentHash: preview.contentHash,
        examPreset: examPresetName,
        subjectId: selectedOpt?.subjectId ?? fallbackSubjectId,
        subjectName: selectedOpt?.subjectName ?? fallbackSubjectName,
        chapterId: selectedChapterId || null,
        paperName: paperName.trim() || preview.title,
        markRemovedFromDoc: true,
        removedQuestionIds: preview.removedFromDoc.map((r) => r.id),
        items: previewItems.map((it) => ({
          questionNumber: it.questionNumber,
          originalText: it.originalText,
          optionA: it.optionA,
          optionB: it.optionB,
          optionC: it.optionC,
          optionD: it.optionD,
          correctAnswer: it.correctAnswer,
          explanation: it.explanation,
          sectionLabel: it.sectionLabel,
          language: it.language,
          rawSourceText: it.rawSourceText,
          diffStatus: it.diffStatus,
          existingQuestionId: it.existingQuestionId,
          include: it.diffStatus === 'conflict' ? it.conflictAction === 'use_doc' : it.include,
          conflictAction: it.conflictAction,
        })),
      });

      setNoticeMsg(`Google Doc synced: ${res.summary}.`);
      onAddNotification('Google Docs Sync Completed', `${preview.title}: ${res.summary}`, 'completed');
      setPreview(null);
      setPreviewItems([]);
      setDocUrlInput('');
      await Promise.all([loadRegistry(), onRefreshAll()]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save synced questions.';
      setErrorMsg(msg);
      onAddNotification('Google Docs Sync Failed', msg, 'error');
    } finally {
      setCommitting(false);
    }
  };

  const handleConfirmUnlink = async () => {
    if (!unlinkTarget) return;
    setUnlinking(true);
    setErrorMsg(null);
    try {
      await api.unlinkGoogleDocSource(unlinkTarget.id);
      setNoticeMsg(
        `Unlinked "${unlinkTarget.title}". All ${unlinkTarget.questionCount} imported question(s) remain preserved in your Question Bank.`
      );
      setUnlinkTarget(null);
      await Promise.all([loadRegistry(), onRefreshAll()]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to unlink Google Doc.');
    } finally {
      setUnlinking(false);
    }
  };

  const handleCopyTemplate = async () => {
    try {
      await navigator.clipboard.writeText(SAMPLE_GOOGLE_DOC_TEMPLATE);
      setCopiedTemplate(true);
      setTimeout(() => setCopiedTemplate(false), 2000);
    } catch {
      // ignore clipboard restrictions
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-white">Google Docs Sync</h1>
          <p className="text-sm text-[#64748B] dark:text-slate-400 mt-1">
            Import Hindi, English, and bilingual MCQs directly from Google Docs and safely sync future edits without overwriting your manual changes.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={onOpenQuestionBank}>
          <BookOpen className="w-3.5 h-3.5" />
          Open Question Bank
        </Button>
      </div>

      {/* Google Account Connection Card */}
      <Card className="p-5 sm:p-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-base font-semibold text-[#0F172A] dark:text-white">Google Account Connection</h2>
              <StatusText
                tone={conn.connected ? 'success' : 'neutral'}
                label={conn.connected ? 'Connected' : 'Not Connected'}
              />
            </div>
            {conn.connected ? (
              <p className="text-xs text-[#64748B] dark:text-slate-400">
                Signed in as{' '}
                <span className="font-medium text-[#0F172A] dark:text-white">
                  {conn.email || conn.displayName || 'Google Account'}
                </span>
                {' · '}Read-only access to selected Google Docs. Session token is kept in memory only and cleared on sign-out.
              </p>
            ) : (
              <p className="text-xs text-[#64748B] dark:text-slate-400">
                Connect your Google account with permission to browse and read your selected Google Docs question sheets. MyQuiz AI never modifies or deletes your Google Docs.
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!conn.connected ? (
              <button
                type="button"
                data-testid="google-signin-btn"
                disabled={authBusy}
                onClick={() => void handleGoogleConnect(false)}
                className="inline-flex items-center justify-center gap-2.5 h-10 px-4 rounded-lg bg-white dark:bg-slate-900 text-[#1F1F1F] dark:text-slate-100 border border-[#747775] dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 shadow-2xs text-sm font-medium transition-colors cursor-pointer disabled:opacity-50"
              >
                <GoogleLogoSvg />
                <span>{authBusy ? 'Connecting...' : 'Sign in with Google'}</span>
              </button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={authBusy}
                  onClick={() => void handleGoogleConnect(true)}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${authBusy ? 'animate-spin' : ''}`} />
                  Reconnect
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={authBusy}
                  onClick={() => void handleGoogleDisconnect()}
                  className="text-[#DC2626] hover:text-red-700"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Disconnect
                </Button>
              </>
            )}
          </div>
        </div>
      </Card>

      {errorMsg && (
        <div
          data-testid="gdocs-error-banner"
          className="text-xs text-[#DC2626] dark:text-red-400 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-xl px-4 py-3 flex items-start gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {noticeMsg && (
        <div
          data-testid="gdocs-notice-banner"
          className="text-xs text-[#16A34A] dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 rounded-xl px-4 py-3 flex items-start gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{noticeMsg}</span>
        </div>
      )}

      {/* Select or Paste Google Doc Card */}
      <Card className="p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A] dark:text-white flex items-center gap-2">
              <FileText className="w-4 h-4 text-[#2563EB]" />
              Select a Google Doc to Import or Sync
            </h2>
            <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
              Choose a document with Google Drive Picker or paste its Google Docs link to preview extracted questions before importing.
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setShowFormatGuide((s) => !s)}
          >
            {showFormatGuide ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            Format Guide
          </Button>
        </div>

        <div className="flex flex-col lg:flex-row gap-3">
          <Button
            type="button"
            variant="primary"
            disabled={!conn.connected || pickerBusy || fetchingPreview}
            data-testid="gdocs-open-picker-btn"
            onClick={() => void handleOpenPicker()}
            className="shrink-0"
          >
            <FolderSearch className="w-4 h-4" />
            {pickerBusy ? 'Opening Picker...' : 'Pick from Google Drive'}
          </Button>

          <form
            className="flex-1 flex flex-col sm:flex-row gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void fetchPreviewForDoc(docUrlInput);
            }}
          >
            <div className="relative flex-1">
              <Link2 className="w-4 h-4 text-slate-400 absolute left-3 top-3 pointer-events-none" />
              <Input
                data-testid="gdocs-url-input"
                value={docUrlInput}
                onChange={(e) => setDocUrlInput(e.target.value)}
                placeholder="Paste Google Doc URL (https://docs.google.com/document/d/.../edit)"
                className="pl-9"
              />
            </div>
            <Button
              type="submit"
              variant="secondary"
              disabled={!conn.connected || !docUrlInput.trim() || fetchingPreview}
              data-testid="gdocs-fetch-preview-btn"
              className="shrink-0"
            >
              <RefreshCw className={`w-4 h-4 ${fetchingPreview ? 'animate-spin' : ''}`} />
              {fetchingPreview ? 'Fetching...' : 'Fetch & Preview'}
            </Button>
          </form>
        </div>

        {showFormatGuide && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold text-[#0F172A] dark:text-white">
                Supported Google Docs Question Format (Hindi, English, or Mixed)
              </p>
              <Button type="button" variant="secondary" size="sm" onClick={handleCopyTemplate}>
                <Copy className="w-3.5 h-3.5" />
                {copiedTemplate ? 'Copied' : 'Copy Sample Template'}
              </Button>
            </div>
            <p className="text-xs text-[#64748B] dark:text-slate-400">
              Supports optional <span className="font-mono">Exam:</span> / <span className="font-mono">Subject:</span> header lines, numbered or unnumbered questions (<span className="font-mono">1.</span>, <span className="font-mono">Q1.</span>, <span className="font-mono">प्रश्न 1.</span>), options <span className="font-mono">(A)-(D)</span> / <span className="font-mono">A)-D)</span> / <span className="font-mono">(क)-(घ)</span> / <span className="font-mono">(1)-(4)</span>, and optional <span className="font-mono">Correct Answer:</span> / <span className="font-mono">उत्तर:</span> and <span className="font-mono">Explanation:</span> / <span className="font-mono">व्याख्या:</span> lines. Missing answers are clearly flagged—never guessed.
            </p>
            <pre className="text-xs font-mono whitespace-pre-wrap break-words bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3 text-[#0F172A] dark:text-slate-100 devanagari-prose">
              {SAMPLE_GOOGLE_DOC_TEMPLATE}
            </pre>
          </div>
        )}
      </Card>

      {/* Import / Sync Preview & Review Workspace */}
      {preview && (
        <Card className="p-5 sm:p-6 space-y-5 border-blue-200 dark:border-blue-900/60" data-testid="gdocs-preview-panel">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold text-[#0F172A] dark:text-white">
                  {preview.existingSourceId ? 'Sync Diff Preview' : 'Import Preview'}: {preview.title}
                </h2>
                <StatusText
                  tone={preview.contentChanged ? 'warning' : 'success'}
                  label={
                    preview.existingSourceId
                      ? preview.contentChanged
                        ? 'Changes Detected'
                        : 'Up to Date'
                      : 'New Google Doc'
                  }
                />
              </div>
              <p className="text-xs text-[#64748B] dark:text-slate-400">
                Detected language: {preview.detectedLanguage}
                {preview.modifiedTime ? ` · Doc updated ${formatDateTime(preview.modifiedTime)}` : ''}
                {' · '}Review and edit any question below before confirming.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {preview.url && (
                <a
                  href={preview.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#2563EB] hover:underline px-2 py-1"
                >
                  Open Doc <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setPreview(null);
                  setPreviewItems([]);
                }}
              >
                Close Preview
              </Button>
            </div>
          </div>

          {/* Paper / Exam / Subject Metadata */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Paper / Set Title
              </label>
              <Input
                value={paperName}
                onChange={(e) => setPaperName(e.target.value)}
                placeholder="Question Paper Title"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Exam Preset
              </label>
              <Select
                value={selectedExamPresetId}
                onChange={(e) => {
                  setSelectedExamPresetId(e.target.value);
                  if (e.target.value) setCustomExamName('');
                }}
              >
                <option value="">Custom / Other Exam</option>
                {EXAM_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Subject
              </label>
              <Select
                value={selectedSubjectValue}
                onChange={(e) => {
                  setSelectedSubjectValue(e.target.value);
                  setSelectedChapterId('');
                }}
              >
                <option value="">Select Subject</option>
                {subjectDropdownOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                {selectedExamPresetId ? 'Chapter (Optional)' : 'Custom Exam Name (Optional)'}
              </label>
              {selectedExamPresetId ? (
                <Select
                  value={selectedChapterId}
                  onChange={(e) => setSelectedChapterId(e.target.value)}
                  disabled={availableChapters.length === 0}
                >
                  <option value="">No Chapter</option>
                  {availableChapters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              ) : (
                <Input
                  value={customExamName}
                  onChange={(e) => setCustomExamName(e.target.value)}
                  placeholder="e.g. UPTET Paper 1, CTET"
                />
              )}
            </div>
          </div>

          {/* Sync Diff Summary Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2 text-xs">
            {[
              { label: 'Detected', value: preview.counts.total, cls: 'text-[#0F172A] dark:text-white' },
              { label: 'New', value: preview.counts.newCount, cls: 'text-[#16A34A]' },
              { label: 'Modified', value: preview.counts.modifiedCount, cls: 'text-[#2563EB]' },
              { label: 'Unchanged', value: preview.counts.unchangedCount, cls: 'text-[#64748B]' },
              { label: 'Conflicts', value: preview.counts.conflictCount, cls: 'text-[#DC2626]' },
              { label: 'Duplicates', value: preview.counts.duplicateCount, cls: 'text-amber-600' },
              { label: 'Missing Ans', value: liveCounts.missingAns, cls: 'text-amber-600' },
              { label: 'Removed in Doc', value: preview.counts.removedCount, cls: 'text-slate-600 dark:text-slate-300' },
            ].map((stat) => (
              <div
                key={stat.label}
                className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950/50 border border-slate-200/80 dark:border-slate-800"
              >
                <p className="text-[11px] text-[#64748B] dark:text-slate-400 truncate">{stat.label}</p>
                <p className={`text-base font-bold tabular-nums mt-0.5 ${stat.cls}`}>{stat.value}</p>
              </div>
            ))}
          </div>

          {/* Removed-from-Doc Safety Notice (never auto-deletes) */}
          {preview.removedFromDoc.length > 0 && (
            <div className="rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/25 p-3.5 text-xs space-y-1.5">
              <p className="font-semibold text-amber-900 dark:text-amber-300 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                {preview.removedFromDoc.length} previously imported question(s) are no longer in this Google Doc
              </p>
              <p className="text-amber-800 dark:text-amber-400">
                For safety, MyQuiz AI never auto-deletes questions from your Question Bank. They will stay preserved locally and be marked as &ldquo;Removed from Doc&rdquo;.
              </p>
            </div>
          )}

          {/* Filter Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800">
              {(
                [
                  ['all', `All (${previewItems.length})`],
                  ['new', `New (${preview.counts.newCount})`],
                  ['modified', `Modified (${preview.counts.modifiedCount})`],
                  ['conflict', `Conflicts (${preview.counts.conflictCount})`],
                  ['attention', `Needs Attention (${liveCounts.missingAns + liveCounts.incomplete})`],
                ] as const
              ).map(([tab, label]) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setPreviewFilter(tab)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer transition-colors ${
                    previewFilter === tab
                      ? 'bg-white dark:bg-slate-800 text-[#0F172A] dark:text-white shadow-2xs'
                      : 'text-[#64748B] dark:text-slate-400'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <span className="text-xs text-[#64748B] dark:text-slate-400 tabular-nums">
              {liveCounts.selectedToWrite} change(s) queued to import/update
            </span>
          </div>

          {/* Preview Question Cards */}
          <div className="space-y-3 max-h-[58vh] overflow-y-auto pr-1">
            {filteredPreviewItems.map(({ item, index }) => {
              const meta = diffStatusMeta(item.diffStatus);
              return (
                <div
                  key={item.tempId}
                  className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      {item.diffStatus !== 'unchanged' && item.diffStatus !== 'conflict' && (
                        <input
                          type="checkbox"
                          checked={item.include}
                          onChange={(e) => updatePreviewItem(index, { include: e.target.checked })}
                          className="mt-1 shrink-0"
                          aria-label={`Include question ${item.questionNumber}`}
                        />
                      )}
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                        <span className="font-semibold text-[#0F172A] dark:text-white tabular-nums">
                          Q{item.questionNumber}
                        </span>
                        <span className="text-slate-300 dark:text-slate-700">·</span>
                        <StatusText tone={meta.tone} label={meta.label} />
                        <span className="text-slate-300 dark:text-slate-700">·</span>
                        <span className="text-[#64748B] dark:text-slate-400">{item.language}</span>
                        {item.duplicateOfPaperName && (
                          <>
                            <span className="text-slate-300 dark:text-slate-700">·</span>
                            <span className="text-amber-700 dark:text-amber-400">
                              Already in &ldquo;{item.duplicateOfPaperName}&rdquo;
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <Select
                        className="h-8 text-xs w-32"
                        value={item.correctAnswer ?? ''}
                        onChange={(e) =>
                          updatePreviewItem(index, {
                            correctAnswer: (e.target.value || null) as OptionKey | null,
                          })
                        }
                        aria-label={`Correct answer for Q${item.questionNumber}`}
                      >
                        <option value="">Answer: Unset</option>
                        <option value="A">Answer: A</option>
                        <option value="B">Answer: B</option>
                        <option value="C">Answer: C</option>
                        <option value="D">Answer: D</option>
                      </Select>

                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => updatePreviewItem(index, { expandedEdit: !item.expandedEdit })}
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        {item.expandedEdit ? 'Done' : 'Edit'}
                      </Button>
                    </div>
                  </div>

                  {/* Conflict Resolution Controls for Manually Edited Local Questions */}
                  {item.diffStatus === 'conflict' && (
                    <div className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50/60 dark:bg-red-950/25 p-3 space-y-2 text-xs">
                      <p className="font-semibold text-[#DC2626] dark:text-red-400">
                        You manually edited this question in MyQuiz AI after the last sync. Choose how to resolve:
                      </p>
                      <div className="flex flex-wrap items-center gap-4">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium text-[#0F172A] dark:text-white">
                          <input
                            type="radio"
                            name={`conflict_${item.tempId}`}
                            checked={item.conflictAction === 'keep_local'}
                            onChange={() =>
                              updatePreviewItem(index, { conflictAction: 'keep_local', include: false })
                            }
                          />
                          Keep My Manual Edit (Recommended)
                        </label>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium text-[#0F172A] dark:text-white">
                          <input
                            type="radio"
                            name={`conflict_${item.tempId}`}
                            checked={item.conflictAction === 'use_doc'}
                            onChange={() =>
                              updatePreviewItem(index, { conflictAction: 'use_doc', include: true })
                            }
                          />
                          Apply Google Doc Update
                        </label>
                      </div>
                      {item.existingSnapshot && (
                        <div className="pt-2 border-t border-red-200/70 dark:border-red-900/60 text-[11px] text-slate-700 dark:text-slate-300">
                          <span className="font-semibold">Current local version:</span>{' '}
                          <span className="devanagari-prose">{item.existingSnapshot.originalText}</span>{' '}
                          {item.existingSnapshot.correctAnswer && (
                            <span className="font-medium text-[#16A34A]">
                              (Ans: {item.existingSnapshot.correctAnswer})
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {item.expandedEdit ? (
                    <div className="space-y-3 pt-1">
                      <div>
                        <label className="block text-[11px] font-medium text-[#64748B] mb-1">Question Text</label>
                        <Textarea
                          rows={2}
                          value={item.originalText}
                          onChange={(e) => updatePreviewItem(index, { originalText: e.target.value })}
                          className="devanagari-prose text-xs"
                        />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {(
                          [
                            ['optionA', 'Option A', item.optionA],
                            ['optionB', 'Option B', item.optionB],
                            ['optionC', 'Option C', item.optionC],
                            ['optionD', 'Option D', item.optionD],
                          ] as const
                        ).map(([field, label, val]) => (
                          <div key={field}>
                            <label className="block text-[11px] font-medium text-[#64748B] mb-1">{label}</label>
                            <Input
                              value={val}
                              onChange={(e) => updatePreviewItem(index, { [field]: e.target.value })}
                              className="h-9 text-xs devanagari-prose"
                            />
                          </div>
                        ))}
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-[#64748B] mb-1">
                          Explanation (Optional)
                        </label>
                        <Textarea
                          rows={2}
                          value={item.explanation ?? ''}
                          onChange={(e) =>
                            updatePreviewItem(index, { explanation: e.target.value.trim() ? e.target.value : null })
                          }
                          className="devanagari-prose text-xs"
                        />
                      </div>
                    </div>
                  ) : (
                    <>
                      <p className="text-sm font-medium text-[#0F172A] dark:text-white devanagari-prose whitespace-pre-wrap">
                        {item.originalText || <span className="text-[#DC2626]">Missing question text</span>}
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        {(
                          [
                            ['A', item.optionA],
                            ['B', item.optionB],
                            ['C', item.optionC],
                            ['D', item.optionD],
                          ] as const
                        ).map(([opt, text]) => (
                          <div
                            key={opt}
                            className={`px-3 py-2 rounded-lg border devanagari-prose ${
                              item.correctAnswer === opt
                                ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 font-medium text-[#0F172A] dark:text-white'
                                : 'border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 text-slate-700 dark:text-slate-300'
                            }`}
                          >
                            <span className="font-semibold mr-1.5">({opt})</span>
                            {text || <span className="text-[#DC2626]">Missing option</span>}
                          </div>
                        ))}
                      </div>
                      {item.explanation && (
                        <p className="text-xs text-[#64748B] dark:text-slate-400 devanagari-prose">
                          <span className="font-medium text-slate-700 dark:text-slate-300">Explanation:</span>{' '}
                          {item.explanation}
                        </p>
                      )}
                    </>
                  )}

                  {item.flaggedIssues.length > 0 && (
                    <div className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-lg px-3 py-2 space-y-0.5">
                      {item.flaggedIssues.map((iss, idx2) => (
                        <p key={idx2}>• {iss}</p>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Explicit Confirmation Footer */}
          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs text-[#64748B] dark:text-slate-400">
              {liveCounts.conflictsApplyingDoc > 0
                ? `${liveCounts.conflictsApplyingDoc} manually edited question(s) selected to overwrite with Doc updates.`
                : 'Manual edits are protected and questions removed from the Doc are never deleted automatically.'}
            </p>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setPreview(null);
                  setPreviewItems([]);
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={committing || previewItems.length === 0}
                data-testid="gdocs-confirm-import-btn"
                onClick={() => void handleConfirmImportSync()}
              >
                <CheckCircle2 className="w-4 h-4" />
                {committing
                  ? 'Syncing...'
                  : preview.existingSourceId
                    ? `Confirm & Sync (${liveCounts.selectedToWrite} Change${liveCounts.selectedToWrite === 1 ? '' : 's'})`
                    : `Confirm & Import (${liveCounts.selectedToWrite} Question${liveCounts.selectedToWrite === 1 ? '' : 's'})`}
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* Linked Google Docs Registry */}
      <Card className="p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#0F172A] dark:text-white">
              Linked Google Docs ({sources.length})
            </h2>
            <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
              Trigger manual sync anytime to check for new or edited questions and review changes before applying.
            </p>
          </div>
          <Button type="button" variant="secondary" size="sm" onClick={() => void loadRegistry()}>
            <RefreshCw className={`w-3.5 h-3.5 ${loadingRegistry ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>

        {sources.length === 0 ? (
          <EmptyState
            icon={<FileText className="w-5 h-5" />}
            title="No Google Docs linked yet"
            description="Connect your Google account above and pick a Google Doc or paste its link to import your first question set."
          />
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {sources.map((src) => (
              <div
                key={src.id}
                data-testid={`gdoc-source-${src.googleDocId}`}
                className="py-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold text-[#0F172A] dark:text-white truncate">{src.title}</p>
                    <StatusText
                      tone={src.status === 'synced' ? 'success' : src.status === 'needs_review' ? 'warning' : 'neutral'}
                      label={src.status.replace('_', ' ')}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#64748B] dark:text-slate-400 tabular-nums">
                    {src.examPreset && <span className="font-medium text-[#2563EB]">{src.examPreset}</span>}
                    {src.examPreset && <span>·</span>}
                    <span>{src.subjectName || 'Unclassified'}</span>
                    <span>·</span>
                    <span>{src.questionCount} question(s)</span>
                    {src.lastSyncedAt && (
                      <>
                        <span>·</span>
                        <span>Last synced {formatDateTime(src.lastSyncedAt)}</span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={!conn.connected || syncingSourceId === src.id || fetchingPreview}
                    onClick={() => void handleSyncLinkedSource(src)}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncingSourceId === src.id ? 'animate-spin' : ''}`} />
                    {syncingSourceId === src.id ? 'Checking...' : 'Sync Now'}
                  </Button>
                  {src.url && (
                    <a
                      href={src.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open Doc
                    </a>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-[#DC2626] hover:text-red-700"
                    onClick={() => setUnlinkTarget(src)}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Unlink
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Recent Sync History */}
      {logs.length > 0 && (
        <Card className="p-5 sm:p-6 space-y-3">
          <h2 className="text-sm font-semibold text-[#0F172A] dark:text-white flex items-center gap-2">
            <History className="w-4 h-4 text-[#2563EB]" />
            Recent Sync Activity
          </h2>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            {logs.slice(0, 10).map((log) => (
              <div key={log.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
                <div className="min-w-0">
                  <span className="font-medium text-[#0F172A] dark:text-white">{log.docTitle}</span>
                  <span className="text-slate-300 dark:text-slate-700 mx-2">·</span>
                  <span className="text-[#64748B] dark:text-slate-400">{log.summary}</span>
                </div>
                <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                  {formatDateTime(log.createdAt)}
                </span>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Explicit Confirmation Dialog for Unlinking a Linked Google Doc */}
      {unlinkTarget && (
        <Dialog open onClose={() => setUnlinkTarget(null)} title="Unlink Google Doc?" maxWidth="max-w-md">
          <div className="space-y-4 text-sm text-slate-700 dark:text-slate-300">
            <p>
              Stop tracking sync updates for <span className="font-semibold text-[#0F172A] dark:text-white">&ldquo;{unlinkTarget.title}&rdquo;</span>?
            </p>
            <p className="text-xs text-[#64748B] dark:text-slate-400">
              All {unlinkTarget.questionCount} question(s) already imported into MyQuiz AI will remain completely safe in your Question Bank, and your Google Doc will not be modified.
            </p>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button type="button" variant="secondary" size="sm" onClick={() => setUnlinkTarget(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                size="sm"
                disabled={unlinking}
                onClick={() => void handleConfirmUnlink()}
              >
                {unlinking ? 'Unlinking...' : 'Confirm Unlink'}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
