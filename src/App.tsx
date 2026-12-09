import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AppSettings,
  AttemptDetail,
  Chapter,
  DocumentRecord,
  ProcessingNotification,
  Question,
  QuestionBank,
  Quiz,
  QuizAttempt,
  Subject,
  WorkspaceId,
} from './types.ts';
import { api, registerUnauthorizedHandler, setAuthToken } from './lib/api.ts';
import { getFirebaseApp, getFirebaseAuth, getFirestoreDb } from './lib/firebase.ts';
import { AuthGate } from './components/AuthGate.tsx';
import { WorkspaceSelector } from './components/WorkspaceSelector.tsx';
import { AppShell, type NavRoute } from './components/AppShell.tsx';
import { QuizDashboard, type QuizStartConfig } from './components/QuizZone/QuizDashboard.tsx';
import { AvailableQuizzesView, QuizHistoryView } from './components/QuizZone/QuizCatalogAndHistory.tsx';
import { QuizEngine } from './components/QuizZone/QuizEngine.tsx';
import { AdminOverview } from './components/AdminZone/AdminOverview.tsx';
import { UploadQuestionPaper } from './components/AdminZone/UploadQuestionPaper.tsx';
import { QuestionBankView } from './components/AdminZone/QuestionBankView.tsx';
import { QuizManager } from './components/AdminZone/QuizManager.tsx';
import { GoogleDocsSyncView } from './components/AdminZone/GoogleDocsSyncView.tsx';
import { ImportHistoryView } from './components/AdminZone/SubjectsAndHistory.tsx';
import {
  AttemptResultView,
  type AnalyticsOverviewData,
} from './components/AnalyticsZone/ResultsAndAnalytics.tsx';
import { SettingsView } from './components/SettingsView.tsx';

const DEFAULT_SETTINGS: AppSettings = {
  defaultPositiveMarks: 1,
  defaultNegativeMarks: 0.25,
  defaultDurationMinutes: 30,
  preferredLanguage: 'original',
  theme: 'light',
  lastWorkspace: null,
  rememberWorkspace: false,
  ocrProvider: 'auto',
  ocrLanguage: 'hin+eng',
  ocrGeminiFallbackEnabled: false,
  ocrPreprocess: true,
};

const EMPTY_ANALYTICS: AnalyticsOverviewData = {
  summary: { completedTests: 0, averageAccuracy: 0, totalWrongQuestions: 0 },
  trends: [],
  subjectPerformance: [],
  chapterPerformance: [],
  wrongQuestions: [],
};

function defaultRouteForWorkspace(ws: WorkspaceId): NavRoute {
  return ws === 'question' ? 'quiz-dashboard' : 'admin-overview';
}

export default function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [authSource, setAuthSource] = useState<'env' | 'claimed' | 'unconfigured'>('unconfigured');
  const [authenticated, setAuthenticated] = useState(false);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceId | null>(null);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const hasResolvedInitialWorkspaceRef = useRef(false);

  const [route, setRoute] = useState<NavRoute>('quiz-dashboard');
  const [editingPaperId, setEditingPaperId] = useState<string | null>(null);
  const [globalSearch, setGlobalSearch] = useState('');
  const [notifications, setNotifications] = useState<ProcessingNotification[]>([]);

  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [papers, setPapers] = useState<QuestionBank[]>([]);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [quizzes, setQuizzes] = useState<Quiz[]>([]);
  const [attempts, setAttempts] = useState<QuizAttempt[]>([]);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsOverviewData>(EMPTY_ANALYTICS);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);

  const [activeAttemptId, setActiveAttemptId] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('attempt');
  });
  const [viewingResultDetail, setViewingResultDetail] = useState<AttemptDetail | null>(null);
  const [loadingData, setLoadingData] = useState(false);

  // Sync theme on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [settings.theme]);

  useEffect(() => {
    registerUnauthorizedHandler(() => {
      setAuthToken(null);
      setAuthenticated(false);
      setActiveWorkspace(null);
      setWorkspaceReady(false);
      hasResolvedInitialWorkspaceRef.current = false;
      setSessionNotice('Your session expired or was locked. Unlock to resume your workspace.');
    });
    return () => registerUnauthorizedHandler(null);
  }, []);

  const checkAuth = useCallback(async () => {
    try {
      const st = await api.authStatus();
      setConfigured(st.configured);
      setAuthSource(st.authSource);
      setAuthenticated(st.authenticated);
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    checkAuth();
    // Initialize primary Firebase app (`quiz-754ff`) Auth + Firestore once silently.
    // Storage remains optional/deferred and SQLite remains the primary database.
    try {
      const fbApp = getFirebaseApp();
      if (fbApp) {
        getFirebaseAuth();
        getFirestoreDb();
      }
    } catch {
      // Non-fatal: SQLite & passcode workspace always remain operational.
    }
  }, [checkAuth]);

  const refreshAll = useCallback(async () => {
    setLoadingData(true);
    try {
      const [subs, chaps, pps, qs, qzs, atts, docs, ana, sets] = await Promise.all([
        api.getSubjects(),
        api.getChapters(),
        api.getPapers(),
        api.getQuestions(),
        api.getQuizzes(),
        api.getAttempts(),
        api.getDocuments(),
        api.getAnalyticsOverview(),
        api.getSettings(),
      ]);
      setSubjects(subs);
      setChapters(chaps);
      setPapers(pps);
      setQuestions(qs);
      setQuizzes(qzs);
      setAttempts(atts);
      setDocuments(docs);
      setAnalytics(ana);
      setSettings(sets);

      if (!hasResolvedInitialWorkspaceRef.current) {
        hasResolvedInitialWorkspaceRef.current = true;
        if (sets.rememberWorkspace && sets.lastWorkspace) {
          setActiveWorkspace(sets.lastWorkspace);
          setRoute(defaultRouteForWorkspace(sets.lastWorkspace));
        } else {
          setActiveWorkspace(null);
        }
        setWorkspaceReady(true);
      }
    } finally {
      setLoadingData(false);
    }
  }, []);

  useEffect(() => {
    if (authenticated) {
      refreshAll();
    }
  }, [authenticated, refreshAll]);

  const addNotification = useCallback(
    (title: string, detail: string, status: 'processing' | 'completed' | 'warning' | 'error') => {
      setNotifications((prev) => [
        {
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          title,
          detail,
          status,
          createdAt: new Date().toISOString(),
          read: false,
        },
        ...prev.slice(0, 19),
      ]);
    },
    []
  );

  const openAttemptExam = useCallback((attemptId: string) => {
    setActiveAttemptId(attemptId);
    setViewingResultDetail(null);
    const url = new URL(window.location.href);
    url.searchParams.set('attempt', attemptId);
    window.history.replaceState({}, '', url.toString());
  }, []);

  const clearAttemptParam = useCallback(() => {
    setActiveAttemptId(null);
    const url = new URL(window.location.href);
    url.searchParams.delete('attempt');
    window.history.replaceState({}, '', url.toString());
  }, []);

  const handleSelectWorkspace = useCallback(async (ws: WorkspaceId) => {
    setActiveWorkspace(ws);
    setViewingResultDetail(null);
    setEditingPaperId(null);
    setRoute(defaultRouteForWorkspace(ws));
    setSettings((s) => ({ ...s, lastWorkspace: ws }));
    try {
      await api.updateSettings({ lastWorkspace: ws });
    } catch {
      // non-blocking preference persistence
    }
  }, []);

  const handleToggleRememberWorkspace = useCallback(async (remember: boolean) => {
    setSettings((s) => ({ ...s, rememberWorkspace: remember }));
    try {
      await api.updateSettings({ rememberWorkspace: remember });
    } catch {
      // non-blocking
    }
  }, []);

  const handleStartQuiz = async (cfg: QuizStartConfig) => {
    const { attemptId } = await api.startQuiz(cfg.quizId, {
      questionCount: cfg.questionCount,
      durationMinutes: cfg.durationMinutes,
      orderMode: cfg.orderMode,
      positiveMarks: cfg.positiveMarks,
      negativeMarks: cfg.negativeMarks,
      mode: cfg.mode,
      selectedQuestionIds: cfg.selectedQuestionIds,
    });
    await refreshAll();
    openAttemptExam(attemptId);
  };

  const handleViewAttemptResult = async (attemptId: string) => {
    const detail = await api.getAttemptDetail(attemptId);
    clearAttemptParam();
    setActiveWorkspace('question');
    setViewingResultDetail(detail);
  };

  const handleRetakeWrong = async (
    questionIds: string[],
    title: string,
    mode: 'exam' | 'practice' = 'practice'
  ) => {
    const { quizId } = await api.retakeWrongQuestions({ questionIds, title, mode });
    const { attemptId } = await api.startQuiz(quizId, { mode, orderMode: 'sequential' });
    await refreshAll();
    openAttemptExam(attemptId);
  };

  const handleToggleTheme = async () => {
    const nextTheme = settings.theme === 'dark' ? 'light' : 'dark';
    setSettings((s) => ({ ...s, theme: nextTheme }));
    try {
      await api.updateSettings({ theme: nextTheme });
    } catch {
      // ignore if offline
    }
  };

  const handleLockWorkspace = async () => {
    try {
      await api.logout();
    } catch {
      // clear local auth state regardless
    }
    setAuthToken(null);
    setActiveWorkspace(null);
    setWorkspaceReady(false);
    hasResolvedInitialWorkspaceRef.current = false;
    setEditingPaperId(null);
    setViewingResultDetail(null);
    setSessionNotice('Workspace locked. Unlock with your passcode to continue.');
    setAuthenticated(false);
  };

  const handleOpenPaperForReview = useCallback((paperId: string) => {
    setActiveWorkspace('admin');
    setViewingResultDetail(null);
    setEditingPaperId(paperId);
    setRoute('upload-paper');
  }, []);

  const handleStartNewPaperUpload = useCallback(() => {
    setActiveWorkspace('admin');
    setViewingResultDetail(null);
    setEditingPaperId(null);
    setRoute('upload-paper');
  }, []);

  const handleOpenGoogleDocsSync = useCallback(() => {
    setActiveWorkspace('admin');
    setViewingResultDetail(null);
    setEditingPaperId(null);
    setRoute('google-docs-sync');
  }, []);

  if (!authChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC] dark:bg-slate-950 text-sm text-[#64748B]">
        Initializing MyQuiz AI...
      </div>
    );
  }

  if (!authenticated) {
    return (
      <AuthGate
        configured={configured}
        authSource={authSource}
        sessionNotice={sessionNotice}
        onAuthenticated={async () => {
          setSessionNotice(null);
          setConfigured(true);
          hasResolvedInitialWorkspaceRef.current = false;
          setWorkspaceReady(false);
          setAuthenticated(true);
        }}
      />
    );
  }

  // Dedicated full-screen Quiz Engine when an attempt is active (preserves refresh recovery)
  if (activeAttemptId) {
    return (
      <QuizEngine
        attemptId={activeAttemptId}
        initialLanguage={settings.preferredLanguage}
        onSubmitted={async (detail) => {
          clearAttemptParam();
          setActiveWorkspace('question');
          setViewingResultDetail(detail);
          await refreshAll();
        }}
        onExitToDashboard={() => {
          clearAttemptParam();
          setActiveWorkspace('question');
          setRoute('quiz-dashboard');
        }}
      />
    );
  }

  if (!workspaceReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8FAFC] dark:bg-slate-950 text-sm text-[#64748B]">
        Loading your workspace...
      </div>
    );
  }

  // Two-Workspace Entry Screen (explicit choice after authentication)
  if (!activeWorkspace) {
    const publishedPapersCount = quizzes.filter((q) => q.published).length;
    const completedAttemptsCount = attempts.filter((a) => a.locked).length;
    return (
      <WorkspaceSelector
        publishedPapersCount={publishedPapersCount}
        completedAttemptsCount={completedAttemptsCount}
        uploadedPapersCount={papers.length}
        totalQuestionsCount={questions.length}
        lastWorkspace={settings.lastWorkspace ?? null}
        rememberWorkspace={Boolean(settings.rememberWorkspace)}
        onToggleRemember={handleToggleRememberWorkspace}
        onSelectWorkspace={handleSelectWorkspace}
        theme={settings.theme}
        onToggleTheme={handleToggleTheme}
        onLockWorkspace={handleLockWorkspace}
      />
    );
  }

  return (
    <AppShell
      workspace={activeWorkspace}
      onSwitchWorkspace={handleSelectWorkspace}
      onOpenWorkspaceSelector={() => {
        setViewingResultDetail(null);
        setEditingPaperId(null);
        setActiveWorkspace(null);
      }}
      activeRoute={route}
      onNavigate={(nextRoute) => {
        setViewingResultDetail(null);
        if (nextRoute === 'upload-paper' && route !== 'upload-paper') {
          setEditingPaperId(null);
        }
        setRoute(nextRoute);
      }}
      globalSearch={globalSearch}
      onGlobalSearchChange={setGlobalSearch}
      onSubmitSearch={() => {
        setViewingResultDetail(null);
        if (activeWorkspace === 'question') {
          setRoute('available-quizzes');
        } else {
          setRoute('question-bank');
        }
      }}
      notifications={notifications}
      onMarkNotificationsRead={() =>
        setNotifications((prev) => prev.map((n) => ({ ...n, read: true })))
      }
      theme={settings.theme}
      onToggleTheme={handleToggleTheme}
      onLockWorkspace={handleLockWorkspace}
    >
      {loadingData && subjects.length === 0 && papers.length === 0 && questions.length === 0 && (
        <div className="mb-4 text-xs text-[#64748B]">Syncing workspace...</div>
      )}

      {viewingResultDetail ? (
        <AttemptResultView
          detail={viewingResultDetail}
          onBack={() => setViewingResultDetail(null)}
          onRetakeWrong={(qIds, title) => handleRetakeWrong(qIds, title, 'practice')}
        />
      ) : route === 'settings' ? (
        <SettingsView
          settings={settings}
          authSource={authSource}
          onSaveSettings={async (next) => {
            const updated = await api.updateSettings(next);
            setSettings(updated);
          }}
          onRefreshAll={refreshAll}
        />
      ) : activeWorkspace === 'question' ? (
        route === 'available-quizzes' ? (
          <AvailableQuizzesView
            quizzes={quizzes}
            questions={questions}
            subjects={subjects}
            settings={settings}
            initialSearch={globalSearch}
            onStartQuiz={handleStartQuiz}
          />
        ) : route === 'quiz-history' ? (
          <QuizHistoryView
            attempts={attempts}
            quizzes={quizzes}
            questions={questions}
            settings={settings}
            onStartQuiz={handleStartQuiz}
            onResumeAttempt={openAttemptExam}
            onViewAttemptResult={handleViewAttemptResult}
          />
        ) : (
          <QuizDashboard
            quizzes={quizzes}
            questions={questions}
            attempts={attempts}
            subjects={subjects}
            analytics={analytics}
            settings={settings}
            onNavigate={setRoute}
            onSwitchToAdminUpload={handleStartNewPaperUpload}
            onStartQuiz={handleStartQuiz}
            onResumeAttempt={openAttemptExam}
            onViewAttemptResult={handleViewAttemptResult}
            onRetakeWrongQuestions={(qIds, mode) =>
              handleRetakeWrong(qIds, `Wrong Questions Retake (${qIds.length} Qs)`, mode)
            }
          />
        )
      ) : route === 'upload-paper' ? (
        <UploadQuestionPaper
          subjects={subjects}
          chapters={chapters}
          settings={settings}
          editingPaperId={editingPaperId}
          onClearEditingPaper={() => setEditingPaperId(null)}
          onRefreshAll={refreshAll}
          onAddNotification={addNotification}
          onOpenGoogleDocsSync={handleOpenGoogleDocsSync}
          onSavedNavigate={(target) => {
            setEditingPaperId(null);
            setRoute(target || 'import-history');
          }}
        />
      ) : route === 'question-bank' ? (
        <QuestionBankView
          questions={questions}
          subjects={subjects}
          chapters={chapters}
          papers={papers}
          initialSearch={globalSearch}
          onRefreshAll={refreshAll}
          onOpenGoogleDocsSync={handleOpenGoogleDocsSync}
        />
      ) : route === 'quiz-manager' ? (
        <QuizManager
          quizzes={quizzes}
          papers={papers}
          questions={questions}
          subjects={subjects}
          chapters={chapters}
          wrongQuestionIds={analytics.wrongQuestions.map((q) => q.id)}
          onRefreshAll={refreshAll}
        />
      ) : route === 'google-docs-sync' ? (
        <GoogleDocsSyncView
          subjects={subjects}
          chapters={chapters}
          onRefreshAll={refreshAll}
          onAddNotification={addNotification}
          onOpenQuestionBank={() => setRoute('question-bank')}
        />
      ) : route === 'import-history' ? (
        <ImportHistoryView
          papers={papers}
          documents={documents}
          onReviewPaper={handleOpenPaperForReview}
          onUploadNew={handleStartNewPaperUpload}
          onRefreshAll={refreshAll}
        />
      ) : (
        <AdminOverview
          papers={papers}
          questions={questions}
          quizzes={quizzes}
          subjects={subjects}
          documents={documents}
          onNavigate={setRoute}
          onStartNewUpload={handleStartNewPaperUpload}
          onReviewPaper={handleOpenPaperForReview}
        />
      )}
    </AppShell>
  );
}
