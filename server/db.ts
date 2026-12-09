import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = process.env.MYQUIZ_DATA_DIR
  ? path.resolve(process.env.MYQUIZ_DATA_DIR)
  : path.resolve(process.cwd(), 'data');
export const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');
const DB_PATH = path.resolve(DATA_DIR, 'myquiz.db');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

export const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

export const UNCLASSIFIED_SUBJECT_ID = 'sub_unclassified';

function ensureColumn(table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS subjects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chapters (
      id TEXT PRIMARY KEY,
      subject_id TEXT NOT NULL,
      name TEXT NOT NULL,
      order_index INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size INTEGER NOT NULL DEFAULT 0,
      storage_path TEXT NOT NULL DEFAULT '',
      doc_type TEXT NOT NULL,
      extracted_text TEXT NOT NULL DEFAULT '',
      page_count INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'processed',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS question_banks (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      exam_name TEXT NOT NULL DEFAULT '',
      subject_id TEXT NOT NULL,
      chapter_id TEXT,
      year TEXT,
      language TEXT NOT NULL DEFAULT 'English',
      total_questions_expected INTEGER NOT NULL DEFAULT 0,
      source_document_id TEXT,
      answer_key_document_id TEXT,
      detected_subjects_json TEXT NOT NULL DEFAULT '[]',
      answer_match_summary_json TEXT NOT NULL DEFAULT '{}',
      import_method TEXT NOT NULL DEFAULT 'manual',
      status TEXT NOT NULL DEFAULT 'draft',
      created_at TEXT NOT NULL,
      updated_at TEXT,
      FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE RESTRICT,
      FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE SET NULL,
      FOREIGN KEY (source_document_id) REFERENCES documents(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS questions (
      id TEXT PRIMARY KEY,
      question_number INTEGER NOT NULL,
      original_text TEXT NOT NULL,
      english_translation TEXT,
      option_a TEXT NOT NULL DEFAULT '',
      option_b TEXT NOT NULL DEFAULT '',
      option_c TEXT NOT NULL DEFAULT '',
      option_d TEXT NOT NULL DEFAULT '',
      option_a_en TEXT,
      option_b_en TEXT,
      option_c_en TEXT,
      option_d_en TEXT,
      correct_answer TEXT,
      explanation TEXT,
      subject_id TEXT NOT NULL,
      chapter_id TEXT,
      source_paper_id TEXT NOT NULL,
      section_label TEXT,
      language TEXT NOT NULL DEFAULT 'English',
      classification_confidence REAL,
      classification_status TEXT NOT NULL DEFAULT 'manual',
      difficulty TEXT,
      verification_status TEXT NOT NULL DEFAULT 'pending',
      answer_status TEXT NOT NULL DEFAULT 'unmatched',
      flagged_issues_json TEXT NOT NULL DEFAULT '[]',
      raw_source_text TEXT NOT NULL DEFAULT '',
      page_number INTEGER,
      extraction_provider TEXT NOT NULL DEFAULT 'pdfjs',
      extraction_status TEXT NOT NULL DEFAULT 'extracted',
      normalized_hash TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE RESTRICT,
      FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE SET NULL,
      FOREIGN KEY (source_paper_id) REFERENCES question_banks(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS answer_keys (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL,
      document_id TEXT,
      raw_input TEXT NOT NULL DEFAULT '',
      mappings_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      FOREIGN KEY (paper_id) REFERENCES question_banks(id) ON DELETE CASCADE,
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS quizzes (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category_type TEXT NOT NULL DEFAULT 'practice_set',
      subject_id TEXT,
      chapter_id TEXT,
      paper_id TEXT,
      question_ids_json TEXT NOT NULL DEFAULT '[]',
      duration_minutes INTEGER NOT NULL DEFAULT 30,
      positive_marks REAL NOT NULL DEFAULT 1,
      negative_marks REAL NOT NULL DEFAULT 0.25,
      order_mode TEXT NOT NULL DEFAULT 'sequential',
      mode TEXT NOT NULL DEFAULT 'exam',
      difficulty TEXT,
      published INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS attempts (
      id TEXT PRIMARY KEY,
      quiz_id TEXT NOT NULL,
      quiz_title TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'exam',
      status TEXT NOT NULL DEFAULT 'in_progress',
      question_order_json TEXT NOT NULL DEFAULT '[]',
      duration_seconds INTEGER NOT NULL DEFAULT 1800,
      time_remaining_seconds INTEGER NOT NULL DEFAULT 1800,
      positive_marks REAL NOT NULL DEFAULT 1,
      negative_marks REAL NOT NULL DEFAULT 0.25,
      total_questions INTEGER NOT NULL DEFAULT 0,
      attempted_count INTEGER NOT NULL DEFAULT 0,
      correct_count INTEGER NOT NULL DEFAULT 0,
      incorrect_count INTEGER NOT NULL DEFAULT 0,
      unattempted_count INTEGER NOT NULL DEFAULT 0,
      positive_score REAL NOT NULL DEFAULT 0,
      negative_score REAL NOT NULL DEFAULT 0,
      final_score REAL NOT NULL DEFAULT 0,
      accuracy_pct REAL NOT NULL DEFAULT 0,
      total_time_taken_seconds INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      submitted_at TEXT,
      locked INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS responses (
      id TEXT PRIMARY KEY,
      attempt_id TEXT NOT NULL,
      question_id TEXT NOT NULL,
      selected_answer TEXT,
      status TEXT NOT NULL DEFAULT 'not_visited',
      time_spent_seconds INTEGER NOT NULL DEFAULT 0,
      is_correct INTEGER,
      updated_at TEXT NOT NULL,
      UNIQUE (attempt_id, question_id),
      FOREIGN KEY (attempt_id) REFERENCES attempts(id) ON DELETE CASCADE,
      FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS revoked_tokens (
      jti TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS google_document_sources (
      id TEXT PRIMARY KEY,
      google_doc_id TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      url TEXT NOT NULL DEFAULT '',
      exam_preset TEXT NOT NULL DEFAULT '',
      subject_id TEXT NOT NULL DEFAULT 'sub_unclassified',
      chapter_id TEXT,
      paper_id TEXT,
      last_modified_time TEXT,
      last_content_hash TEXT NOT NULL DEFAULT '',
      last_synced_at TEXT,
      question_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'linked',
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS google_sync_logs (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      google_doc_id TEXT NOT NULL,
      doc_title TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL DEFAULT 'sync',
      new_count INTEGER NOT NULL DEFAULT 0,
      updated_count INTEGER NOT NULL DEFAULT 0,
      unchanged_count INTEGER NOT NULL DEFAULT 0,
      duplicate_count INTEGER NOT NULL DEFAULT 0,
      conflict_count INTEGER NOT NULL DEFAULT 0,
      removed_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'completed',
      summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_questions_paper ON questions(source_paper_id);
    CREATE INDEX IF NOT EXISTS idx_questions_subject ON questions(subject_id);
    CREATE INDEX IF NOT EXISTS idx_questions_hash ON questions(normalized_hash);
    CREATE INDEX IF NOT EXISTS idx_responses_attempt ON responses(attempt_id);
    CREATE INDEX IF NOT EXISTS idx_attempts_quiz ON attempts(quiz_id);
    CREATE INDEX IF NOT EXISTS idx_revoked_tokens_exp ON revoked_tokens(expires_at);
    CREATE INDEX IF NOT EXISTS idx_gdocs_sources_doc_id ON google_document_sources(google_doc_id);
    CREATE INDEX IF NOT EXISTS idx_gdocs_logs_source ON google_sync_logs(source_id);
  `);

  // Safe additive migrations for existing databases (non-destructive)
  ensureColumn('question_banks', 'answer_key_document_id', 'TEXT');
  ensureColumn('question_banks', 'detected_subjects_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('question_banks', 'answer_match_summary_json', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn('question_banks', 'updated_at', 'TEXT');

  ensureColumn('questions', 'section_label', 'TEXT');
  ensureColumn('questions', 'language', "TEXT NOT NULL DEFAULT 'English'");
  ensureColumn('questions', 'classification_confidence', 'REAL');
  ensureColumn('questions', 'classification_status', "TEXT NOT NULL DEFAULT 'manual'");
  ensureColumn('questions', 'raw_source_text', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('questions', 'page_number', 'INTEGER');
  ensureColumn('questions', 'extraction_provider', "TEXT NOT NULL DEFAULT 'pdfjs'");
  ensureColumn('questions', 'extraction_status', "TEXT NOT NULL DEFAULT 'extracted'");
  ensureColumn('questions', 'source_type', "TEXT NOT NULL DEFAULT 'upload'");
  ensureColumn('questions', 'google_doc_id', 'TEXT');
  ensureColumn('questions', 'google_doc_fingerprint', 'TEXT');
  ensureColumn('questions', 'google_source_id', 'TEXT');
  ensureColumn('questions', 'manually_edited', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('questions', 'sync_status', "TEXT NOT NULL DEFAULT 'local'");
  ensureColumn('questions', 'last_synced_at', 'TEXT');

  db.exec('CREATE INDEX IF NOT EXISTS idx_questions_gdoc ON questions(google_doc_id);');
  db.exec('UPDATE question_banks SET updated_at = created_at WHERE updated_at IS NULL;');

  const now = new Date().toISOString();

  // Ensure built-in "Unclassified" subject exists so FK constraints stay intact
  const existingUnclassified = db
    .prepare('SELECT id FROM subjects WHERE id = ?')
    .get(UNCLASSIFIED_SUBJECT_ID);
  if (!existingUnclassified) {
    db.prepare(
      'INSERT INTO subjects (id, name, code, description, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(
      UNCLASSIFIED_SUBJECT_ID,
      'Unclassified',
      'UNC',
      'Questions awaiting manual subject assignment or with low automatic classification confidence.',
      now
    );
  }

  const existingPrefs = db.prepare('SELECT key FROM settings WHERE key = ?').get('app_preferences');
  if (!existingPrefs) {
    db.prepare('INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)').run(
      'app_preferences',
      JSON.stringify({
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
      }),
      now
    );
  }
}

export function normalizeQuestionHash(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim()
    .slice(0, 240);
}
