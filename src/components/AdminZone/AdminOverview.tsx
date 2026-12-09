import React from 'react';
import { AlertCircle, Database, Edit3, FileSpreadsheet, FileUp, ListChecks } from 'lucide-react';
import type { DocumentRecord, Question, QuestionBank, Quiz, Subject } from '../../types.ts';
import { formatDate } from '../../lib/utils.ts';
import { Button, Card, StatusText } from '../ui/primitives.tsx';
import type { NavRoute } from '../AppShell.tsx';

export function AdminOverview({
  papers,
  questions,
  quizzes,
  subjects,
  documents,
  onNavigate,
  onStartNewUpload,
  onReviewPaper,
}: {
  papers: QuestionBank[];
  questions: Question[];
  quizzes: Quiz[];
  subjects: Subject[];
  documents: DocumentRecord[];
  onNavigate: (route: NavRoute) => void;
  onStartNewUpload: () => void;
  onReviewPaper: (paperId: string) => void;
}) {
  const needsReviewCount = questions.filter((q) => q.verificationStatus !== 'verified').length;
  const unmatchedAnswersCount = questions.filter((q) => q.answerStatus !== 'verified').length;
  const draftQuizzesCount = quizzes.filter((q) => !q.published).length;

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-white">Admin Overview</h1>
          <p className="text-sm text-[#64748B] dark:text-slate-400 mt-1">
            Upload question papers and answer keys together, review automatic subject classification, and publish verified quizzes.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 shrink-0">
          <Button variant="secondary" onClick={() => onNavigate('import-history')}>
            <FileSpreadsheet className="w-4 h-4" />
            Import History
          </Button>
          <Button variant="primary" onClick={onStartNewUpload}>
            <FileUp className="w-4 h-4" />
            Upload Question Paper
          </Button>
        </div>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="p-5">
          <p className="text-xs font-medium text-[#64748B] dark:text-slate-400">Uploaded Papers</p>
          <p className="text-2xl font-bold text-[#0F172A] dark:text-white mt-2 tabular-nums">{papers.length}</p>
          <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1 tabular-nums">
            {documents.length} source file{documents.length === 1 ? '' : 's'} archived
          </p>
        </Card>

        <Card className="p-5">
          <p className="text-xs font-medium text-[#64748B] dark:text-slate-400">Questions Needing Review</p>
          <p className="text-2xl font-bold text-[#0F172A] dark:text-white mt-2 tabular-nums">{needsReviewCount}</p>
          <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1 tabular-nums">
            Out of {questions.length} total questions
          </p>
        </Card>

        <Card className="p-5">
          <p className="text-xs font-medium text-[#64748B] dark:text-slate-400">Unverified Answers</p>
          <p className="text-2xl font-bold text-[#0F172A] dark:text-white mt-2 tabular-nums">
            {unmatchedAnswersCount}
          </p>
          <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1">Require key match & sign-off</p>
        </Card>

        <Card className="p-5">
          <p className="text-xs font-medium text-[#64748B] dark:text-slate-400">Subjects & Draft Quizzes</p>
          <p className="text-2xl font-bold text-[#0F172A] dark:text-white mt-2 tabular-nums">
            {subjects.length} / {draftQuizzesCount}
          </p>
          <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1">Active subjects · Draft quizzes</p>
        </Card>
      </div>

      {/* Quick Actions */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="p-5 flex flex-col justify-between gap-4">
          <div>
            <FileUp className="w-5 h-5 text-[#2563EB] mb-2" />
            <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">Upload & Smart Classification</h3>
            <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1">
              Upload a question paper PDF or image along with its optional answer key for automatic multi-subject detection.
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={onStartNewUpload}>
            Upload Question Paper
          </Button>
        </Card>

        <Card className="p-5 flex flex-col justify-between gap-4">
          <div>
            <Database className="w-5 h-5 text-[#2563EB] mb-2" />
            <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">Question Bank</h3>
            <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1">
              Browse by source paper or subject, bulk assign subjects, manage taxonomy, and verify answers.
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => onNavigate('question-bank')}>
            Open Question Bank
          </Button>
        </Card>

        <Card className="p-5 flex flex-col justify-between gap-4">
          <div>
            <ListChecks className="w-5 h-5 text-[#2563EB] mb-2" />
            <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">Quiz Manager</h3>
            <p className="text-xs text-[#64748B] dark:text-slate-400 mt-1">
              Assemble exams from complete papers, multiple subjects, chapters, or missed questions.
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => onNavigate('quiz-manager')}>
            Manage Quizzes
          </Button>
        </Card>
      </div>

      {/* Recent Papers Status Table */}
      <Card className="overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[#0F172A] dark:text-white">Recent Question Papers</h3>
          <button
            type="button"
            onClick={() => onNavigate('import-history')}
            className="text-xs font-medium text-[#2563EB] hover:underline cursor-pointer"
          >
            View import history
          </button>
        </div>
        {papers.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#64748B] dark:text-slate-400 flex flex-col items-center gap-2">
            <AlertCircle className="w-5 h-5 text-slate-400" />
            No question papers uploaded yet. Start by uploading a PDF, scanned images, or pasting text.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm min-w-[740px]">
              <thead className="bg-slate-50 dark:bg-slate-950/50 text-xs text-[#64748B] dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                <tr>
                  <th className="px-5 py-3 font-medium">Paper Name</th>
                  <th className="px-4 py-3 font-medium">Detected Subjects</th>
                  <th className="px-4 py-3 font-medium text-right">Questions</th>
                  <th className="px-4 py-3 font-medium">Answer Key</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Uploaded</th>
                  <th className="px-5 py-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {papers.slice(0, 8).map((p) => {
                  const verified = p.verifiedCount ?? 0;
                  const extracted = p.extractedCount ?? 0;
                  const verifiedAns = p.verifiedAnswerCount ?? 0;
                  const subjectsSummary =
                    p.detectedSubjects && p.detectedSubjects.length > 0
                      ? p.detectedSubjects.map((s) => `${s.subjectName} (${s.count})`).join(', ')
                      : p.subjectName || 'Unclassified';
                  return (
                    <tr key={p.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="px-5 py-3 font-medium text-[#0F172A] dark:text-white">{p.name}</td>
                      <td className="px-4 py-3 text-xs text-[#64748B] dark:text-slate-400 max-w-[220px] truncate">
                        {subjectsSummary}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">{extracted}</td>
                      <td className="px-4 py-3 text-xs">
                        <StatusText
                          tone={
                            verifiedAns === extracted && extracted > 0
                              ? 'success'
                              : p.answerKeyFileName
                                ? 'warning'
                                : 'neutral'
                          }
                          label={
                            verifiedAns === extracted && extracted > 0
                              ? `${verifiedAns}/${extracted} Verified`
                              : p.answerKeyFileName
                                ? 'Key Attached'
                                : 'Not Uploaded'
                          }
                        />
                      </td>
                      <td className="px-4 py-3">
                        <StatusText
                          tone={verified === extracted && extracted > 0 ? 'success' : 'warning'}
                          label={verified === extracted && extracted > 0 ? 'Verified' : 'Needs Review'}
                        />
                      </td>
                      <td className="px-4 py-3 text-xs text-[#64748B] dark:text-slate-400 tabular-nums whitespace-nowrap">
                        {formatDate(p.createdAt)}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <Button variant="secondary" size="sm" onClick={() => onReviewPaper(p.id)}>
                          <Edit3 className="w-3.5 h-3.5" />
                          Review / Edit
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
