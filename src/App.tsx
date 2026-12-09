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
import { onAuthStateChanged, signInWithCustomToken, signOut } from 'firebase/auth';
import { api, registerFirebaseTokenHandler, registerUnauthorizedHandler, setAuthToken } from './lib/api.ts';
import { getFirebaseApp, getFirebaseAuth, getFirestoreDb } from './lib/firebase.ts';
import { subscribeToQuestionBankRealtime } from './lib/firestoreSync.ts';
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

  const activeCustomTokenRef = useRef<string | null>(null);
  const unsubscribeFirestoreListenersRef = useRef<(() => void) | null>(null);
  const realtimeFirestoreActiveRef = useRef<boolean>(false);
  const lastRevocationCheckAtRef = useRef<number>(0);

  const detachListenersAndSignOutFirebase = useCallback(async () => {
    realtimeFirestoreActiveRef.current = false;
    try {
      unsubscribeFirestoreListenersRef.current?.();
      unsubscribeFirestoreListenersRef.current = null;
    } catch {
      // ignore listener teardown errors
    }
    activeCustomTokenRef.current = null;
    try {
      const auth = getFirebaseAuth();
      if (auth?.currentUser) {
        await signOut(auth);
      }
    } catch {
      // non-fatal if Firebase Auth is not initialized
    }
  }, []);

  const clearLocalSessionAndLock = useCallback(
    (notice: string) => {
      void detachListenersAndSignOutFirebase();
      setAuthToken(null);
      setAuthenticated(false);
      setActiveWorkspace(null);
      setWorkspaceReady(false);
      hasResolvedInitialWorkspaceRef.current = false;
      setEditingPaperId(null);
      setViewingResultDetail(null);
      setSessionNotice(notice);
    },
    [detachListenersAndSignOutFirebase]
  );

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
    registerFirebaseTokenHandler(async (customToken: string) => {
      if (!customToken || activeCustomTokenRef.current === customToken) return;
      const auth = getFirebaseAuth();
      if (!auth) return;
      activeCustomTokenRef.current = customToken;
      try {
        await signInWithCustomToken(auth, customToken);
      } catch {
        activeCustomTokenRef.current = null;
      }
    });
    return () => registerFirebaseTokenHandler(null);
  }, []);

  useEffect(() => {
    registerUnauthorizedHandler(() => {
      clearLocalSessionAndLock('Your session expired or was revoked. Unlock to resume your workspace.');
    });
    return () => registerUnauthorizedHandler(null);
  }, [clearLocalSessionAndLock]);

  // Synchronize explicit logout across sibling tabs in the same browser (non-secret signal only)
  useEffect(() => {
    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel('myquiz_auth');
        channel.onmessage = (event) => {
          if (event.data?.type === 'logout') {
            clearLocalSessionAndLock('Workspace locked in another tab. Unlock with your passcode to continue.');
          }
        };
      } catch {
        channel = null;
      }
    }
    const handleStorage = (e: StorageEvent) => {
      if (e.key === 'myquiz_auth_logout_at' && e.newValue) {
        clearLocalSessionAndLock('Workspace locked in another tab. Unlock with your passcode to continue.');
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
      try {
        channel?.close();
      } catch {
        // ignore
      }
    };
  }, [clearLocalSessionAndLock]);

  const checkAuth = useCallback(async () => {
    try {
      const st = await api.authStatus();
      setConfigured(st.configured);
      setAuthSource(st.authSource);
      setAuthenticated(st.authenticated);
      if (!st.authenticated) {
        void detachListenersAndSignOutFirebase();
      }
      setSessionNotice(null);
    } catch (err) {
      setSessionNotice(
        err instanceof Error
          ? err.message
          : 'Unable to reach the MyQuiz AI backend API (/api/auth/status).'
      );
    } finally {
      setAuthChecked(true);
    }
  }, [detachListenersAndSignOutFirebase]);

  useEffect(() => {
    // Initialize primary Firebase app (`quiz-754ff`) Auth + Firestore once silently
    // before checking auth so custom-token sign-in can attach immediately on status success.
    try {
      const fbApp = getFirebaseApp();
      if (fbApp) {
        getFirebaseAuth();
        getFirestoreDb();
      }
    } catch {
      // Non-fatal: passcode workspace remains operational.
    }
    void checkAuth();
  }, [checkAuth]);

  // Lightweight server-side revocation check when returning to a tab (never an inactivity timeout;
  // transient network errors never lock the user out).
  useEffect(() => {
    if (!authenticated) return;
    const verifyNotRevoked = async () => {
      const now = Date.now();
      if (now - lastRevocationCheckAtRef.current < 5000) return;
      lastRevocationCheckAtRef.current = now;
      try {
        const st = await api.authStatus();
        if (!st.authenticated) {
          clearLocalSessionAndLock('Your session was signed out or passcode was changed. Unlock to continue.');
        }
      } catch {
        // Ignore offline/transient failures so valid sessions are never interrupted
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void verifyNotRevoked();
      }
    };
    const onFocus = () => {
      void verifyNotRevoked();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
    };
  }, [authenticated, clearLocalSessionAndLock]);

  // Real-time Firestore onSnapshot listeners for Question Bank (subjects, questionBanks, questions)
  // when signed in with the Vercel-minted `myquiz_owner` Firebase Custom Token.
  // Automatically detaches on logout, passcode change, revocation, or unmount.
  useEffect(() => {
    if (!authenticated) {
      realtimeFirestoreActiveRef.current = false;
      unsubscribeFirestoreListenersRef.current?.();
      unsubscribeFirestoreListenersRef.current = null;
      return;
    }

    const auth = getFirebaseAuth();
    const db = getFirestoreDb();
    if (!auth || !db) return;

    const attachForOwner = (uid: string | null | undefined) => {
      unsubscribeFirestoreListenersRef.current?.();
      unsubscribeFirestoreListenersRef.current = null;

      if (uid !== 'myquiz_owner') {
        realtimeFirestoreActiveRef.current = false;
        return;
      }

      realtimeFirestoreActiveRef.current = true;
      unsubscribeFirestoreListenersRef.current = subscribeToQuestionBankRealtime(db, {
        onSubjects: setSubjects,
        onPapers: setPapers,
        onQuestions: setQuestions,
        onPermissionDenied: () => {
          void (async () => {
            try {
              const st = await api.authStatus();
              if (!st.authenticated) {
                clearLocalSessionAndLock(
                  'Your session was revoked or passcode was changed. Unlock to resume your workspace.'
                );
              }
            } catch {
              // ignore transient network failures
            }
          })();
        },
      });
    };

    const unsubAuth = onAuthStateChanged(auth, (user) => {
      attachForOwner(user?.uid);
    });

    if (auth.currentUser?.uid === 'myquiz_owner' && !unsubscribeFirestoreListenersRef.current) {
      attachForOwner(auth.currentUser.uid);
    }

    return () => {
      unsubAuth();
      realtimeFirestoreActiveRef.current = false;
      unsubscribeFirestoreListenersRef.current?.();
      unsubscribeFirestoreListenersRef.current = null;
    };
  }, [authenticated, clearLocalSessionAndLock]);

  // Non-blocking startup loader: deferred modules (quizzes, attempts, documents, analytics,
  // chapters, settings) safely fall back to defaults if unavailable so Question Zone & Admin Zone
  // always load cleanly on Vercel without hanging on 404s.
  // When Firestore real-time listeners are active, subjects/papers/questions stream live via onSnapshot.
  const refreshAll = useCallback(async () => {
    setLoadingData(true);
    try {
      const useRealtimeBank = realtimeFirestoreActiveRef.current;
      const [
        subsRes,
        chapsRes,
        ppsRes,
        qsRes,
        qzsRes,
        attsRes,
        docsRes,
        anaRes,
        setsRes,
      ] = await Promise.allSettled([
        useRealtimeBank ? Promise.reject(new Error('realtime')) : api.getSubjects(),
        api.getChapters(),
        useRealtimeBank ? Promise.reject(new Error('realtime')) : api.getPapers(),
        useRealtimeBank ? Promise.reject(new Error('realtime')) : api.getQuestions(),
        api.getQuizzes(),
        api.getAttempts(),
        api.getDocuments(),
        api.getAnalyticsOverview(),
        api.getSettings(),
      ]);

      if (!realtimeFirestoreActiveRef.current) {
        if (subsRes.status === 'fulfilled') setSubjects(subsRes.value);
        if (ppsRes.status === 'fulfilled') setPapers(ppsRes.value);
        if (qsRes.status === 'fulfilled') setQuestions(qsRes.value);
      }
      if (chapsRes.status === 'fulfilled') setChapters(chapsRes.value);
      if (qzsRes.status === 'fulfilled') setQuizzes(qzsRes.value);
      if (attsRes.status === 'fulfilled') setAttempts(attsRes.value);
      if (docsRes.status === 'fulfilled') setDocuments(docsRes.value);
      if (anaRes.status === 'fulfilled') setAnalytics(anaRes.value);
      const resolvedSettings = setsRes.status === 'fulfilled' ? setsRes.value : DEFAULT_SETTINGS;
      if (setsRes.status === 'fulfilled') setSettings(resolvedSettings);

      if (!hasResolvedInitialWorkspaceRef.current) {
        hasResolvedInitialWorkspaceRef.current = true;
        if (resolvedSettings.rememberWorkspace && resolvedSettings.lastWorkspace) {
          setActiveWorkspace(resolvedSettings.lastWorkspace);
          setRoute(defaultRouteForWorkspace(resolvedSettings.lastWorkspace));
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
      void refreshAll();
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
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const ch = new BroadcastChannel('myquiz_auth');
        ch.postMessage({ type: 'logout' });
        ch.close();
      }
      window.localStorage.setItem('myquiz_auth_logout_at', String(Date.now()));
    } catch {
      // non-fatal if storage/broadcast unavailable
    }
    clearLocalSessionAndLock('Workspace locked. Unlock with your passcode to continue.');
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
