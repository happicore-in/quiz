import React, { useState } from 'react';
import { BookOpenCheck, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { api, setAuthToken } from '../lib/api.ts';
import { Button, Card, Input } from './ui/primitives.tsx';

export function AuthGate({
  configured,
  authSource,
  sessionNotice,
  onAuthenticated,
}: {
  configured: boolean;
  authSource: 'env' | 'claimed' | 'unconfigured';
  sessionNotice?: string | null;
  onAuthenticated: () => void;
}) {
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isSetup = !configured;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (passcode.trim().length < 4) {
      setError('Passcode must be at least 4 characters.');
      return;
    }
    if (isSetup && passcode !== confirmPasscode) {
      setError('Passcodes do not match.');
      return;
    }

    setLoading(true);
    try {
      if (isSetup) {
        const res = await api.setupPasscode(passcode);
        setAuthToken(res.token);
      } else {
        const res = await api.login(passcode);
        setAuthToken(res.token);
      }
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] dark:bg-slate-950 flex flex-col items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-md space-y-6">
        <div className="flex items-center gap-3 justify-center">
          <div className="w-10 h-10 rounded-xl bg-[#2563EB] text-white flex items-center justify-center shadow-xs">
            <BookOpenCheck className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-[#0F172A] dark:text-white">MyQuiz AI</h1>
            <p className="text-xs text-[#64748B] dark:text-slate-400">Private Question Bank & Exam Workspace</p>
          </div>
        </div>

        <Card className="p-6 sm:p-7 shadow-sm">
          <div className="flex items-center gap-2.5 mb-2">
            {isSetup ? (
              <ShieldCheck className="w-5 h-5 text-[#2563EB]" />
            ) : (
              <Lock className="w-5 h-5 text-[#2563EB]" />
            )}
            <h2 className="text-lg font-semibold text-[#0F172A] dark:text-white">
              {isSetup ? 'Claim Personal Passcode' : 'Unlock Your Workspace'}
            </h2>
          </div>

          <p className="text-sm text-[#64748B] dark:text-slate-400 mb-5">
            {isSetup
              ? 'Set a private passcode to protect your question papers, answer keys, and exam analytics. This setup locks once claimed.'
              : authSource === 'env'
                ? 'Enter the workspace passcode configured in your environment secrets.'
                : 'Enter your personal passcode to access your question bank and quizzes.'}
          </p>

          {sessionNotice && (
            <div className="mb-4 text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-lg px-3 py-2">
              {sessionNotice}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                {isSetup ? 'Create Passcode' : 'Passcode'}
              </label>
              <Input
                data-testid="auth-passcode-input"
                type="password"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="Minimum 4 characters"
                autoComplete={isSetup ? 'new-password' : 'current-password'}
                autoFocus
                required
              />
            </div>

            {isSetup && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Confirm Passcode
                </label>
                <Input
                  data-testid="auth-confirm-passcode-input"
                  type="password"
                  value={confirmPasscode}
                  onChange={(e) => setConfirmPasscode(e.target.value)}
                  placeholder="Re-enter passcode"
                  autoComplete="new-password"
                  required
                />
              </div>
            )}

            {error && (
              <div className="text-xs text-[#DC2626] dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-lg px-3 py-2">
                {error}
              </div>
            )}

            <Button
              type="submit"
              variant="primary"
              data-testid="auth-submit-btn"
              className="w-full"
              disabled={loading}
            >
              <KeyRound className="w-4 h-4" />
              {loading ? 'Verifying...' : isSetup ? 'Save Passcode & Enter' : 'Unlock MyQuiz AI'}
            </Button>
          </form>
        </Card>
      </div>
    </div>
  );
}
