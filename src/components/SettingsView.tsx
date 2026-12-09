import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  FileImage,
  KeyRound,
  RefreshCw,
  Save,
  ScanText,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  OcrLanguageOption,
  OcrProviderSetting,
  OcrSystemHealth,
  OcrTestResult,
} from '../types.ts';
import { api, setAuthToken, type BackupValidationReport } from '../lib/api.ts';
import { formatDateTime } from '../lib/utils.ts';
import { Button, Card, Input, Select, StatusText } from './ui/primitives.tsx';

export function SettingsView({
  settings,
  authSource,
  onSaveSettings,
  onRefreshAll,
}: {
  settings: AppSettings;
  authSource: 'env' | 'claimed' | 'unconfigured';
  onSaveSettings: (next: Partial<AppSettings>) => Promise<void>;
  onRefreshAll: () => Promise<void>;
}) {
  const [pos, setPos] = useState(settings.defaultPositiveMarks);
  const [neg, setNeg] = useState(settings.defaultNegativeMarks);
  const [dur, setDur] = useState(settings.defaultDurationMinutes);
  const [lang, setLang] = useState(settings.preferredLanguage);
  const [theme, setTheme] = useState(settings.theme);
  const [rememberWorkspace, setRememberWorkspace] = useState(Boolean(settings.rememberWorkspace));
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  // OCR provider & diagnostic state
  const [ocrProvider, setOcrProvider] = useState<OcrProviderSetting>(settings.ocrProvider ?? 'auto');
  const [ocrLanguage, setOcrLanguage] = useState<OcrLanguageOption>(settings.ocrLanguage ?? 'hin+eng');
  const [ocrGeminiFallback, setOcrGeminiFallback] = useState(Boolean(settings.ocrGeminiFallbackEnabled));
  const [ocrPreprocess, setOcrPreprocess] = useState(settings.ocrPreprocess !== false);
  const [savingOcr, setSavingOcr] = useState(false);
  const [ocrSaveMsg, setOcrSaveMsg] = useState<string | null>(null);
  const [ocrSaveErr, setOcrSaveErr] = useState<string | null>(null);

  const [ocrHealth, setOcrHealth] = useState<OcrSystemHealth | null>(null);
  const [loadingHealth, setLoadingHealth] = useState(false);
  const [healthErr, setHealthErr] = useState<string | null>(null);

  const [testImageFile, setTestImageFile] = useState<File | null>(null);
  const [runningOcrTest, setRunningOcrTest] = useState(false);
  const [ocrTestResult, setOcrTestResult] = useState<OcrTestResult | null>(null);
  const [ocrTestErr, setOcrTestErr] = useState<string | null>(null);

  const [restoring, setRestoring] = useState(false);
  const [validating, setValidating] = useState(false);
  const [backupMsg, setBackupMsg] = useState<string | null>(null);
  const [backupErr, setBackupErr] = useState<string | null>(null);
  const [pendingBackup, setPendingBackup] = useState<{
    fileName: string;
    data: Record<string, unknown>;
    mode: 'replace' | 'merge';
    report: BackupValidationReport;
  } | null>(null);

  const [curPass, setCurPass] = useState('');
  const [nextPass, setNextPass] = useState('');
  const [passMsg, setPassMsg] = useState<string | null>(null);
  const [passErr, setPassErr] = useState<string | null>(null);

  const loadOcrHealth = useCallback(async () => {
    setLoadingHealth(true);
    setHealthErr(null);
    try {
      const report = await api.getOcrHealth();
      setOcrHealth(report);
    } catch (err) {
      setHealthErr(err instanceof Error ? err.message : 'Unable to check OCR runtime health.');
    } finally {
      setLoadingHealth(false);
    }
  }, []);

  useEffect(() => {
    void loadOcrHealth();
  }, [loadOcrHealth]);

  useEffect(() => {
    setPos(settings.defaultPositiveMarks);
    setNeg(settings.defaultNegativeMarks);
    setDur(settings.defaultDurationMinutes);
    setLang(settings.preferredLanguage);
    setTheme(settings.theme);
    setRememberWorkspace(Boolean(settings.rememberWorkspace));
    setOcrProvider(settings.ocrProvider ?? 'auto');
    setOcrLanguage(settings.ocrLanguage ?? 'hin+eng');
    setOcrGeminiFallback(Boolean(settings.ocrGeminiFallbackEnabled));
    setOcrPreprocess(settings.ocrPreprocess !== false);
  }, [settings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    try {
      await onSaveSettings({
        defaultPositiveMarks: pos,
        defaultNegativeMarks: neg,
        defaultDurationMinutes: dur,
        preferredLanguage: lang,
        theme,
        rememberWorkspace,
      });
      setMsg('Preferences saved.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveOcr = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingOcr(true);
    setOcrSaveMsg(null);
    setOcrSaveErr(null);
    try {
      await onSaveSettings({
        ocrProvider,
        ocrLanguage,
        ocrGeminiFallbackEnabled: ocrGeminiFallback,
        ocrPreprocess,
      });
      setOcrSaveMsg('OCR provider settings saved.');
      await loadOcrHealth();
    } catch (err) {
      setOcrSaveErr(err instanceof Error ? err.message : 'Unable to save OCR settings.');
    } finally {
      setSavingOcr(false);
    }
  };

  const handleRunOcrTest = async () => {
    if (!testImageFile) {
      setOcrTestErr('Select a PNG, JPG, or WEBP sample image first.');
      return;
    }
    setRunningOcrTest(true);
    setOcrTestErr(null);
    setOcrTestResult(null);
    try {
      const res = await api.testOcrImage(testImageFile, {
        provider: ocrProvider,
        language: ocrLanguage,
        preprocess: ocrPreprocess,
      });
      setOcrTestResult(res);
      await loadOcrHealth();
    } catch (err) {
      setOcrTestErr(err instanceof Error ? err.message : 'OCR diagnostic test failed.');
    } finally {
      setRunningOcrTest(false);
    }
  };

  const handleChangePasscode = async (e: React.FormEvent) => {
    e.preventDefault();
    setPassMsg(null);
    setPassErr(null);
    try {
      const res = await api.changePasscode(curPass, nextPass);
      if (res.token) setAuthToken(res.token);
      setCurPass('');
      setNextPass('');
      setPassMsg('Passcode updated successfully. Other sessions have been invalidated.');
    } catch (err) {
      setPassErr(err instanceof Error ? err.message : 'Unable to update passcode.');
    }
  };

  const handleBackup = async () => {
    setBackupErr(null);
    setBackupMsg(null);
    const blob = await api.downloadFullBackup();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `myquiz_ai_backup_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setBackupMsg('Complete backup archive (database + uploaded documents) downloaded.');
  };

  const runValidation = async (
    fileName: string,
    parsed: Record<string, unknown>,
    mode: 'replace' | 'merge'
  ) => {
    setValidating(true);
    setBackupErr(null);
    setBackupMsg(null);
    try {
      const report = await api.validateBackup(parsed, mode);
      setPendingBackup({ fileName, data: parsed, mode, report });
    } catch (err) {
      setBackupErr(err instanceof Error ? err.message : 'Backup validation failed.');
      setPendingBackup(null);
    } finally {
      setValidating(false);
    }
  };

  const handlePickBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBackupErr(null);
    setBackupMsg(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      await runValidation(file.name, parsed, 'replace');
    } catch (err) {
      setBackupErr(err instanceof Error ? err.message : 'Selected file is not valid JSON.');
      setPendingBackup(null);
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingBackup || !pendingBackup.report.valid) return;
    setBackupErr(null);
    setBackupMsg(null);
    setRestoring(true);
    try {
      const res = await api.restoreBackup(pendingBackup.data, pendingBackup.mode);
      await onRefreshAll();
      setBackupMsg(
        `Restored ${res.restored.subjects ?? 0} subject(s), ${res.restored.questionBanks ?? 0} paper(s), ${res.restored.questions ?? 0} question(s), ${res.restored.uploadedFiles ?? 0} archived file(s), ${res.restored.quizzes ?? 0} quiz(zes), and ${res.restored.attempts ?? 0} attempt(s).`
      );
      setPendingBackup(null);
    } catch (err) {
      setBackupErr(err instanceof Error ? err.message : 'Failed to restore backup archive.');
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-white">System Settings</h1>
        <p className="text-sm text-[#64748B] dark:text-slate-400 mt-1">
          Configure default examination parameters, workspace security, and verified database + document backups.
        </p>
      </div>

      <Card className="p-5 sm:p-6">
        <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white mb-4">Examination Defaults</h3>
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Default + Marks
              </label>
              <Input type="number" step="0.25" value={pos} onChange={(e) => setPos(Number(e.target.value))} />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Default - Marks
              </label>
              <Input type="number" step="0.05" value={neg} onChange={(e) => setNeg(Number(e.target.value))} />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Default Duration (min)
              </label>
              <Input type="number" min={1} value={dur} onChange={(e) => setDur(Number(e.target.value) || 30)} />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Preferred Question Display
              </label>
              <Select value={lang} onChange={(e) => setLang(e.target.value as AppSettings['preferredLanguage'])}>
                <option value="original">Original Language (Hindi / English)</option>
                <option value="english">English Translation (When available)</option>
                <option value="bilingual">Bilingual Side-by-Side</option>
              </Select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Theme</label>
              <Select value={theme} onChange={(e) => setTheme(e.target.value as 'light' | 'dark')}>
                <option value="light">Light Workspace</option>
                <option value="dark">Dark Workspace</option>
              </Select>
            </div>
          </div>

          <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={rememberWorkspace}
              onChange={(e) => setRememberWorkspace(e.target.checked)}
              className="rounded border-slate-300 text-[#2563EB] focus:ring-[#2563EB]"
            />
            Automatically open my last selected workspace (Question Zone or Admin Zone) after signing in
          </label>

          {msg && <p className="text-xs text-[#16A34A]">{msg}</p>}

          <div className="flex justify-end">
            <Button type="submit" variant="primary" disabled={saving}>
              <Save className="w-4 h-4" />
              {saving ? 'Saving...' : 'Save Preferences'}
            </Button>
          </div>
        </form>
      </Card>

      {/* OCR Provider & Cloud Tesseract.js Engine Configuration */}
      <Card className="p-5 sm:p-6 space-y-5">
        <div>
          <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white flex items-center gap-2">
            <ScanText className="w-4 h-4 text-[#2563EB]" />
            OCR Engine & Provider Settings
          </h3>
          <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
            Choose how scanned PDFs and question images are recognized. Tesseract.js runs locally inside the cloud Node.js runtime via WebAssembly with bundled Hindi and English models — no external binary or paid API key required.
          </p>
        </div>

        <form onSubmit={handleSaveOcr} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                OCR Provider
              </label>
              <Select
                data-testid="ocr-provider-select"
                value={ocrProvider}
                onChange={(e) => setOcrProvider(e.target.value as OcrProviderSetting)}
              >
                <option value="auto">Auto (PDF.js for digital PDFs → Tesseract.js for scans)</option>
                <option value="pdfjs">PDF.js Only (Native digital PDF text, no image OCR)</option>
                <option value="tesseract">Tesseract.js (Free Cloud WASM OCR)</option>
                <option value="gemini">Gemini Vision OCR (gemini-4-hydrogen)</option>
              </Select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                OCR Recognition Language
              </label>
              <Select
                data-testid="ocr-language-select"
                value={ocrLanguage}
                onChange={(e) => setOcrLanguage(e.target.value as OcrLanguageOption)}
              >
                <option value="hin+eng">Hindi + English (hin+eng)</option>
                <option value="eng">English Only (eng)</option>
                <option value="hin">Hindi Only (hin)</option>
              </Select>
            </div>
          </div>

          <div className="space-y-2.5 pt-1">
            <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={ocrPreprocess}
                onChange={(e) => setOcrPreprocess(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-[#2563EB] focus:ring-[#2563EB]"
              />
              <span>
                Preprocess scanned images in memory before OCR (grayscale, contrast enhancement, auto-deskew, and smart resolution scaling — original uploaded files are never modified)
              </span>
            </label>

            <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={ocrGeminiFallback}
                onChange={(e) => setOcrGeminiFallback(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-[#2563EB] focus:ring-[#2563EB]"
              />
              <span>
                Allow explicit Gemini Vision fallback in Auto mode if Tesseract.js fails
                {ocrHealth && !ocrHealth.providers.gemini.configured
                  ? ' (backend Gemini secret not currently available)'
                  : ''}
              </span>
            </label>
          </div>

          {ocrSaveErr && <p className="text-xs text-[#DC2626]">{ocrSaveErr}</p>}
          {ocrSaveMsg && <p className="text-xs text-[#16A34A]">{ocrSaveMsg}</p>}

          <div className="flex justify-end">
            <Button type="submit" variant="primary" size="sm" disabled={savingOcr} data-testid="save-ocr-settings-btn">
              <Save className="w-3.5 h-3.5" />
              {savingOcr ? 'Saving...' : 'Save OCR Settings'}
            </Button>
          </div>
        </form>

        {/* Live Cloud OCR Runtime Health */}
        <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#64748B] dark:text-slate-400 flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5 text-[#2563EB]" />
              OCR Runtime Health Status
            </h4>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={loadingHealth}
              data-testid="refresh-ocr-health-btn"
              onClick={() => void loadOcrHealth()}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingHealth ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </div>

          {healthErr && <p className="text-xs text-[#DC2626]">{healthErr}</p>}

          {ocrHealth && (
            <div
              data-testid="ocr-health-panel"
              className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-50/70 dark:bg-slate-950/40 border border-slate-200 dark:border-slate-800 rounded-xl p-4"
            >
              <div className="space-y-1">
                <p className="text-[#64748B] dark:text-slate-400">Tesseract.js WASM Runtime</p>
                <div className="flex items-center gap-2 font-medium text-[#0F172A] dark:text-white">
                  <StatusText
                    tone={ocrHealth.providers.tesseract.available ? 'success' : 'danger'}
                    label={
                      ocrHealth.providers.tesseract.available
                        ? `Available (v${ocrHealth.tesseract.packageVersion ?? 'installed'})`
                        : 'Unavailable'
                    }
                  />
                  <span className="text-[#64748B] dark:text-slate-400">
                    · Worker: {ocrHealth.tesseract.workerStatus}
                    {ocrHealth.tesseract.queueDepth > 0 ? ` (${ocrHealth.tesseract.queueDepth} queued)` : ''}
                  </span>
                </div>
              </div>

              <div className="space-y-1">
                <p className="text-[#64748B] dark:text-slate-400">Bundled Language Models</p>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
                  <StatusText
                    tone={ocrHealth.tesseract.englishModelAvailable ? 'success' : 'danger'}
                    label={`English (eng): ${ocrHealth.tesseract.englishModelAvailable ? 'Ready' : 'Missing'}`}
                  />
                  <span className="text-slate-300 dark:text-slate-700">·</span>
                  <StatusText
                    tone={ocrHealth.tesseract.hindiModelAvailable ? 'success' : 'danger'}
                    label={`Hindi (hin): ${ocrHealth.tesseract.hindiModelAvailable ? 'Ready' : 'Missing'}`}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <p className="text-[#64748B] dark:text-slate-400">PDF.js Native Extractor</p>
                <StatusText tone="success" label="Available (Digital PDFs)" />
              </div>

              <div className="space-y-1">
                <p className="text-[#64748B] dark:text-slate-400">Gemini Vision OCR</p>
                <StatusText
                  tone={ocrHealth.providers.gemini.configured ? 'success' : 'neutral'}
                  label={
                    ocrHealth.providers.gemini.configured
                      ? `Configured (${ocrHealth.providers.gemini.model ?? 'gemini-4-hydrogen'})${
                          ocrHealth.providers.gemini.fallbackEnabled ? ' · Auto Fallback On' : ''
                        }`
                      : 'Not configured (Optional)'
                  }
                />
              </div>

              {ocrHealth.tesseract.lastError && (
                <div className="sm:col-span-2 pt-2 border-t border-slate-200 dark:border-slate-800 text-[#DC2626]">
                  Last OCR Error: {ocrHealth.tesseract.lastError}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Interactive Test OCR Section */}
        <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#64748B] dark:text-slate-400">
              Test OCR on a Sample Image
            </h4>
            <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
              Upload a Hindi, English, or bilingual question image to verify real cloud OCR extraction before uploading a full paper.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <label className="inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors px-3.5 py-2 text-xs bg-white dark:bg-slate-800 text-[#0F172A] dark:text-slate-100 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer">
              <FileImage className="w-4 h-4 text-[#2563EB]" />
              <span>{testImageFile ? testImageFile.name : 'Choose Sample Image (PNG/JPG/WEBP)'}</span>
              <input
                data-testid="ocr-test-file-input"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  setTestImageFile(e.target.files?.[0] ?? null);
                  setOcrTestErr(null);
                  setOcrTestResult(null);
                }}
              />
            </label>

            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={!testImageFile || runningOcrTest}
              data-testid="run-ocr-test-btn"
              onClick={handleRunOcrTest}
            >
              <ScanText className="w-3.5 h-3.5" />
              {runningOcrTest ? 'Running OCR...' : 'Test OCR'}
            </Button>
          </div>

          {ocrTestErr && <p className="text-xs text-[#DC2626]">{ocrTestErr}</p>}

          {ocrTestResult && (
            <div
              data-testid="ocr-test-result"
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-2.5 text-xs"
            >
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[#0F172A] dark:text-white font-medium tabular-nums">
                <span>
                  Provider:{' '}
                  {ocrTestResult.provider === 'tesseract'
                    ? 'Tesseract.js'
                    : ocrTestResult.provider === 'gemini'
                      ? 'Gemini Vision'
                      : 'PDF.js'}
                </span>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <span>Language: {ocrTestResult.language}</span>
                {ocrTestResult.confidence !== null && (
                  <>
                    <span className="text-slate-300 dark:text-slate-700">·</span>
                    <StatusText
                      tone={ocrTestResult.lowConfidence ? 'warning' : 'success'}
                      label={`Confidence ${ocrTestResult.confidence}%`}
                    />
                  </>
                )}
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <span>{ocrTestResult.durationMs} ms</span>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <span>{ocrTestResult.parsedPreviewCount} MCQ(s) detected</span>
              </div>

              {ocrTestResult.preprocessingApplied.length > 0 && (
                <p className="text-[#64748B] dark:text-slate-400">
                  Preprocessing: {ocrTestResult.preprocessingApplied.join(', ')}
                </p>
              )}

              {ocrTestResult.warnings.length > 0 && (
                <div className="text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-lg p-2.5 space-y-1">
                  {ocrTestResult.warnings.map((w, i) => (
                    <p key={i}>• {w}</p>
                  ))}
                </div>
              )}

              <div>
                <p className="text-[#64748B] dark:text-slate-400 mb-1">Extracted Text (Verbatim):</p>
                <pre className="whitespace-pre-wrap break-words font-mono text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3 max-h-56 overflow-y-auto text-[#0F172A] dark:text-slate-100">
                  {ocrTestResult.extractedText || '(No readable text detected)'}
                </pre>
              </div>
            </div>
          )}
        </div>
      </Card>

      <Card className="p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">Full Data Backup & Restore</h3>
            <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
              Archive and recover SQLite records together with uploaded PDFs/images, validated by integrity checksum before replacement.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <Button variant="secondary" onClick={handleBackup}>
              <Download className="w-4 h-4" />
              Download Backup
            </Button>
            <label className="inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors px-4 py-2 text-sm bg-white dark:bg-slate-800 text-[#0F172A] dark:text-slate-100 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer">
              <Upload className="w-4 h-4" />
              {validating ? 'Validating...' : 'Select Backup to Restore'}
              <input
                type="file"
                accept="application/json,.json"
                className="hidden"
                disabled={validating || restoring}
                onChange={handlePickBackupFile}
              />
            </label>
          </div>
        </div>

        {pendingBackup && (
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                {pendingBackup.report.valid ? (
                  <ShieldCheck className="w-5 h-5 text-[#16A34A] shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-5 h-5 text-[#DC2626] shrink-0 mt-0.5" />
                )}
                <div>
                  <p className="text-xs font-semibold text-[#0F172A] dark:text-white">
                    {pendingBackup.report.valid ? 'Backup Validated — Ready to Restore' : 'Backup Validation Failed'}
                  </p>
                  <p className="text-xs text-[#64748B] dark:text-slate-400 mt-0.5">
                    File: {pendingBackup.fileName}
                    {pendingBackup.report.summary?.exportedAt
                      ? ` · Exported ${formatDateTime(pendingBackup.report.summary.exportedAt)}`
                      : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPendingBackup(null)}
                aria-label="Cancel restore preview"
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {pendingBackup.report.summary && (
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                  <span className="text-[#64748B]">Subjects</span>
                  <p className="font-semibold tabular-nums">{pendingBackup.report.summary.counts.subjects ?? 0}</p>
                </div>
                <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                  <span className="text-[#64748B]">Papers</span>
                  <p className="font-semibold tabular-nums">{pendingBackup.report.summary.counts.questionBanks ?? 0}</p>
                </div>
                <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                  <span className="text-[#64748B]">Questions</span>
                  <p className="font-semibold tabular-nums">{pendingBackup.report.summary.counts.questions ?? 0}</p>
                </div>
                <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                  <span className="text-[#64748B]">Quizzes / Att.</span>
                  <p className="font-semibold tabular-nums">
                    {pendingBackup.report.summary.counts.quizzes ?? 0} / {pendingBackup.report.summary.counts.attempts ?? 0}
                  </p>
                </div>
                <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                  <span className="text-[#64748B]">Uploaded Files</span>
                  <p className="font-semibold tabular-nums">{pendingBackup.report.summary.counts.uploadedFiles ?? 0}</p>
                </div>
              </div>
            )}

            {pendingBackup.report.errors.length > 0 && (
              <div className="text-xs text-[#DC2626] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-lg p-3 space-y-1">
                {pendingBackup.report.errors.map((err, i) => (
                  <p key={i}>• {err}</p>
                ))}
              </div>
            )}

            {pendingBackup.report.warnings.length > 0 && (
              <div className="text-xs text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-lg p-3 space-y-1">
                {pendingBackup.report.warnings.map((w, i) => (
                  <p key={i}>• {w}</p>
                ))}
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2 text-xs">
                <label className="font-medium text-slate-700 dark:text-slate-300">Mode:</label>
                <Select
                  className="h-8 text-xs w-52"
                  value={pendingBackup.mode}
                  onChange={(e) =>
                    runValidation(
                      pendingBackup.fileName,
                      pendingBackup.data,
                      e.target.value as 'replace' | 'merge'
                    )
                  }
                >
                  <option value="replace">Replace Current Data</option>
                  <option value="merge">Merge with Current Data</option>
                </Select>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="secondary" size="sm" onClick={handleBackup}>
                  <Download className="w-3.5 h-3.5" />
                  Save Current First
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={!pendingBackup.report.valid || restoring}
                  onClick={handleConfirmRestore}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {restoring ? 'Restoring...' : 'Confirm & Restore'}
                </Button>
              </div>
            </div>
          </div>
        )}

        {backupErr && <p className="text-xs text-[#DC2626]">{backupErr}</p>}
        {backupMsg && <p className="text-xs text-[#16A34A]">{backupMsg}</p>}
      </Card>

      <Card className="p-5 sm:p-6 space-y-4">
        <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-[#2563EB]" />
          Workspace Security
        </h3>
        {authSource === 'env' ? (
          <p className="text-xs text-[#64748B] dark:text-slate-400">
            Access passcode is managed via the <code>ADMIN_PASSCODE</code> environment secret.
          </p>
        ) : (
          <form onSubmit={handleChangePasscode} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                type="password"
                value={curPass}
                onChange={(e) => setCurPass(e.target.value)}
                placeholder="Current passcode"
                required
              />
              <Input
                type="password"
                value={nextPass}
                onChange={(e) => setNextPass(e.target.value)}
                placeholder="New passcode (min 4 chars)"
                required
              />
            </div>
            {passErr && <p className="text-xs text-[#DC2626]">{passErr}</p>}
            {passMsg && <p className="text-xs text-[#16A34A]">{passMsg}</p>}
            <Button type="submit" variant="secondary" size="sm">
              Update Passcode
            </Button>
          </form>
        )}
      </Card>
    </div>
  );
}
