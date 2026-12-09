import React from 'react';
import { ArrowRight, BookOpenCheck, Lock, Moon, ShieldCheck, Sun } from 'lucide-react';
import type { WorkspaceId } from '../types.ts';

export function WorkspaceSelector({
  publishedPapersCount,
  completedAttemptsCount,
  uploadedPapersCount,
  totalQuestionsCount,
  lastWorkspace,
  rememberWorkspace,
  onToggleRemember,
  onSelectWorkspace,
  theme,
  onToggleTheme,
  onLockWorkspace,
}: {
  publishedPapersCount: number;
  completedAttemptsCount: number;
  uploadedPapersCount: number;
  totalQuestionsCount: number;
  lastWorkspace: WorkspaceId | null;
  rememberWorkspace: boolean;
  onToggleRemember: (remember: boolean) => void;
  onSelectWorkspace: (workspace: WorkspaceId) => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onLockWorkspace: () => void;
}) {
  return (
    <div className="min-h-screen bg-[#F8FAFC] dark:bg-slate-950 text-[#0F172A] dark:text-slate-100 flex flex-col">
      {/* Minimal Header */}
      <header className="h-16 px-4 sm:px-8 border-b border-slate-200/80 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-[#2563EB] text-white flex items-center justify-center font-bold text-sm">
            MQ
          </div>
          <span className="font-display font-bold text-base tracking-tight text-[#0F172A] dark:text-white">
            MyQuiz AI
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="Toggle color theme"
            className="p-2 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={onLockWorkspace}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <Lock className="w-3.5 h-3.5" />
            Lock Workspace
          </button>
        </div>
      </header>

      {/* Centered Two-Workspace Entry Screen */}
      <main className="flex-1 flex flex-col items-center justify-center px-4 py-12 sm:py-16">
        <div className="w-full max-w-4xl space-y-10">
          <div className="text-center max-w-xl mx-auto space-y-2.5">
            <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#0F172A] dark:text-white">
              Choose your workspace
            </h1>
            <p className="text-sm sm:text-base text-[#64748B] dark:text-slate-400">
              Select where you want to work now. You can switch between workspaces anytime from the top header.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* A. Question Zone */}
            <button
              type="button"
              data-testid="workspace-card-question"
              onClick={() => onSelectWorkspace('question')}
              className="group text-left bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 hover:border-[#2563EB] dark:hover:border-blue-500 rounded-2xl p-7 sm:p-8 shadow-xs hover:shadow-md transition-all cursor-pointer flex flex-col justify-between min-h-[260px]"
            >
              <div>
                <div className="flex items-start justify-between gap-4">
                  <div className="w-12 h-12 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-[#2563EB] dark:text-blue-400 flex items-center justify-center shrink-0">
                    <BookOpenCheck className="w-6 h-6" />
                  </div>
                  {lastWorkspace === 'question' && (
                    <span className="text-xs font-medium text-[#2563EB] dark:text-blue-400">Last visited</span>
                  )}
                </div>

                <h2 className="mt-6 font-display text-2xl font-bold text-[#0F172A] dark:text-white tracking-tight">
                  Question Zone
                </h2>
                <p className="mt-2 text-sm text-[#64748B] dark:text-slate-400 leading-relaxed">
                  Practice, attempt and review question papers.
                </p>
              </div>

              <div className="mt-8 pt-5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-4">
                <div className="text-xs text-[#64748B] dark:text-slate-400 tabular-nums">
                  {publishedPapersCount} published {publishedPapersCount === 1 ? 'paper' : 'papers'} ·{' '}
                  {completedAttemptsCount} completed {completedAttemptsCount === 1 ? 'attempt' : 'attempts'}
                </div>
                <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#2563EB] dark:text-blue-400 group-hover:translate-x-0.5 transition-transform shrink-0">
                  Enter
                  <ArrowRight className="w-4 h-4" />
                </span>
              </div>
            </button>

            {/* B. Admin Zone */}
            <button
              type="button"
              data-testid="workspace-card-admin"
              onClick={() => onSelectWorkspace('admin')}
              className="group text-left bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 hover:border-[#2563EB] dark:hover:border-blue-500 rounded-2xl p-7 sm:p-8 shadow-xs hover:shadow-md transition-all cursor-pointer flex flex-col justify-between min-h-[260px]"
            >
              <div>
                <div className="flex items-start justify-between gap-4">
                  <div className="w-12 h-12 rounded-xl bg-slate-100 dark:bg-slate-800 text-[#0F172A] dark:text-slate-100 group-hover:bg-blue-50 group-hover:text-[#2563EB] dark:group-hover:bg-blue-950/60 dark:group-hover:text-blue-400 transition-colors flex items-center justify-center shrink-0">
                    <ShieldCheck className="w-6 h-6" />
                  </div>
                  {lastWorkspace === 'admin' && (
                    <span className="text-xs font-medium text-[#2563EB] dark:text-blue-400">Last visited</span>
                  )}
                </div>

                <h2 className="mt-6 font-display text-2xl font-bold text-[#0F172A] dark:text-white tracking-tight">
                  Admin Zone
                </h2>
                <p className="mt-2 text-sm text-[#64748B] dark:text-slate-400 leading-relaxed">
                  Upload papers, manage questions and create quizzes.
                </p>
              </div>

              <div className="mt-8 pt-5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-4">
                <div className="text-xs text-[#64748B] dark:text-slate-400 tabular-nums">
                  {uploadedPapersCount} uploaded {uploadedPapersCount === 1 ? 'paper' : 'papers'} ·{' '}
                  {totalQuestionsCount} {totalQuestionsCount === 1 ? 'question' : 'questions'}
                </div>
                <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#2563EB] dark:text-blue-400 group-hover:translate-x-0.5 transition-transform shrink-0">
                  Enter
                  <ArrowRight className="w-4 h-4" />
                </span>
              </div>
            </button>
          </div>

          <div className="flex items-center justify-center">
            <label className="inline-flex items-center gap-2.5 text-xs sm:text-sm text-[#64748B] dark:text-slate-400 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={rememberWorkspace}
                onChange={(e) => onToggleRemember(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-[#2563EB] focus:ring-[#2563EB]"
              />
              Remember my last selected workspace on next visit
            </label>
          </div>
        </div>
      </main>
    </div>
  );
}
