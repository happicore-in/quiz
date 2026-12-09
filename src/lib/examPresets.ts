export interface ExamSubjectSubOption {
  id: string;
  label: string;
  subjectName: string;
}

export interface ExamSubjectPreset {
  id: string;
  label: string;
  /** Stored subject name in SQLite `subjects.name` when no subOption is required */
  subjectName: string;
  subOptionKind?: 'language_ii' | 'subject_stream';
  subOptionLabel?: string;
  subOptions?: ExamSubjectSubOption[];
}

export interface ExamPreset {
  id: string;
  label: string;
  shortLabel: string;
  subjects: ExamSubjectPreset[];
}

export const EXAM_PRESETS: ExamPreset[] = [
  {
    id: 'uptet_paper_1',
    label: 'UPTET Paper 1 (Class 1–5)',
    shortLabel: 'UPTET Paper 1',
    subjects: [
      {
        id: 'cdp',
        label: 'Child Development & Pedagogy (बाल विकास एवं शिक्षण विधि)',
        subjectName: 'Child Development & Pedagogy (बाल विकास एवं शिक्षण विधि)',
      },
      {
        id: 'lang_1_hindi',
        label: 'Language I — Hindi (अनिवार्य)',
        subjectName: 'Language I — Hindi (अनिवार्य)',
      },
      {
        id: 'lang_2',
        label: 'Language II — English / Urdu / Sanskrit',
        subjectName: 'Language II',
        subOptionKind: 'language_ii',
        subOptionLabel: 'Select Language II Choice (द्वितीय भाषा चुनें)',
        subOptions: [
          {
            id: 'english',
            label: 'English (अंग्रेजी)',
            subjectName: 'Language II — English',
          },
          {
            id: 'urdu',
            label: 'Urdu (उर्दू)',
            subjectName: 'Language II — Urdu',
          },
          {
            id: 'sanskrit',
            label: 'Sanskrit (संस्कृत)',
            subjectName: 'Language II — Sanskrit',
          },
        ],
      },
      {
        id: 'mathematics',
        label: 'Mathematics (गणित)',
        subjectName: 'Mathematics (गणित)',
      },
      {
        id: 'evs',
        label: 'Environmental Studies — EVS (पर्यावरण अध्ययन)',
        subjectName: 'Environmental Studies — EVS (पर्यावरण अध्ययन)',
      },
    ],
  },
  {
    id: 'uptet_paper_2',
    label: 'UPTET Paper 2 (Class 6–8)',
    shortLabel: 'UPTET Paper 2',
    subjects: [
      {
        id: 'cdp',
        label: 'Child Development & Pedagogy (बाल विकास एवं शिक्षण विधि)',
        subjectName: 'Child Development & Pedagogy (बाल विकास एवं शिक्षण विधि)',
      },
      {
        id: 'lang_1_hindi',
        label: 'Language I — Hindi (अनिवार्य)',
        subjectName: 'Language I — Hindi (अनिवार्य)',
      },
      {
        id: 'lang_2',
        label: 'Language II — English / Urdu / Sanskrit',
        subjectName: 'Language II',
        subOptionKind: 'language_ii',
        subOptionLabel: 'Select Language II Choice (द्वितीय भाषा चुनें)',
        subOptions: [
          {
            id: 'english',
            label: 'English (अंग्रेजी)',
            subjectName: 'Language II — English',
          },
          {
            id: 'urdu',
            label: 'Urdu (उर्दू)',
            subjectName: 'Language II — Urdu',
          },
          {
            id: 'sanskrit',
            label: 'Sanskrit (संस्कृत)',
            subjectName: 'Language II — Sanskrit',
          },
        ],
      },
      {
        id: 'subject_specific',
        label: 'Subject Specific (Mathematics & Science / Social Studies)',
        subjectName: 'Subject Specific',
        subOptionKind: 'subject_stream',
        subOptionLabel: 'Select Subject Stream (विषय वर्ग चुनें)',
        subOptions: [
          {
            id: 'math_science',
            label: 'Mathematics & Science (गणित एवं विज्ञान)',
            subjectName: 'Mathematics & Science (गणित एवं विज्ञान)',
          },
          {
            id: 'social_studies',
            label: 'Social Studies / Social Science (सामाजिक अध्ययन)',
            subjectName: 'Social Studies / Social Science (सामाजिक अध्ययन)',
          },
        ],
      },
    ],
  },
];

export function resolveSelectedSubjectName(
  examId: string,
  subjectPresetId: string,
  subOptionId: string
): string | null {
  const exam = EXAM_PRESETS.find((e) => e.id === examId);
  if (!exam) return null;
  const subj = exam.subjects.find((s) => s.id === subjectPresetId);
  if (!subj) return null;
  if (subj.subOptions && subj.subOptions.length > 0) {
    const sub = subj.subOptions.find((o) => o.id === subOptionId);
    return sub ? sub.subjectName : null;
  }
  return subj.subjectName;
}

export function matchPresetFromSavedPaper(
  examName: string | null | undefined,
  subjectName: string | null | undefined
): { examId: string; subjectPresetId: string; subOptionId: string } {
  const normalizedExam = (examName ?? '').trim().toLowerCase();
  const normalizedSubj = (subjectName ?? '').trim().toLowerCase();

  let matchedExam = EXAM_PRESETS.find(
    (e) =>
      e.label.toLowerCase() === normalizedExam ||
      e.shortLabel.toLowerCase() === normalizedExam ||
      e.id.toLowerCase() === normalizedExam
  );

  if (!matchedExam && normalizedExam.includes('paper 2')) {
    matchedExam = EXAM_PRESETS.find((e) => e.id === 'uptet_paper_2');
  } else if (!matchedExam && normalizedExam.includes('paper 1')) {
    matchedExam = EXAM_PRESETS.find((e) => e.id === 'uptet_paper_1');
  }

  const candidateExams = matchedExam ? [matchedExam] : EXAM_PRESETS;
  for (const exam of candidateExams) {
    for (const subj of exam.subjects) {
      if (subj.subOptions) {
        const sub = subj.subOptions.find(
          (o) =>
            o.subjectName.toLowerCase() === normalizedSubj ||
            o.label.toLowerCase() === normalizedSubj
        );
        if (sub) {
          return { examId: exam.id, subjectPresetId: subj.id, subOptionId: sub.id };
        }
      } else if (
        subj.subjectName.toLowerCase() === normalizedSubj ||
        subj.label.toLowerCase() === normalizedSubj
      ) {
        return { examId: exam.id, subjectPresetId: subj.id, subOptionId: '' };
      }
    }
  }

  return {
    examId: matchedExam?.id ?? '',
    subjectPresetId: '',
    subOptionId: '',
  };
}
