import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import { db, initDatabase, normalizeQuestionHash, UNCLASSIFIED_SUBJECT_ID, UPLOADS_DIR } from './server/db.ts';
import {
  claimInitialPasscode,
  clearSessionCookie,
  extractAuthFromRequest,
  getAllowedOrigins,
  getAuthSource,
  hasConfiguredSessionSecret,
  isAuthConfigured,
  issueToken,
  requireAuth,
  revokeToken,
  setSessionCookie,
  updateClaimedPasscode,
  verifyPasscode,
  verifyToken,
} from './server/auth.ts';
import {
  computeExtractionStatus,
  matchAnswerKeyToQuestions,
  parseAnswerKeyText,
  parseRawQuestionText,
  parseSingleQuestionBlock,
  type ParsedAnswerItem,
  type ParsedQuestionItem,
} from './server/parser.ts';
import {
  classifyPaperQuestions,
  detectPaperMetadata,
  detectTextLanguage,
} from './server/classifier.ts';
import {
  extractAnswerKeyFromImagesWithProvider,
  extractQuestionsFromImagesWithProvider,
  getOcrSystemHealth,
  isGeminiConfigured,
  normalizeLanguageOption,
  normalizeProviderSetting,
  OcrProcessingError,
  reprocessSingleQuestion,
  runSingleImageOcrTest,
  structureQuestionsFromExtractedText,
  verifyGeminiConnectivity,
  type ImagePartInput,
  type OcrPageReport,
  type ResolvedOcrProvider,
} from './server/ocr.ts';
import { syncGeminiApiKeyFromEnv } from './server/geminiConfig.ts';
import { runFirebaseServerHealthCheck } from './server/firebaseBackend.ts';
import {
  computeGoogleDocSyncDiff,
  computeQuestionFingerprints,
  detectTextLanguage as detectGoogleDocLanguage,
  extractGoogleDocId,
  fetchGoogleDocLive,
  parseGoogleDocContent,
  type ExistingBankHashRow,
  type ExistingLinkedQuestionRow,
  type GoogleDocOptionKey,
  type GoogleDocSyncPreview,
} from './server/googleDocs.ts';

// Map existing Hydrogen secret `GeminiAPIKey` internally to `GEMINI_API_KEY` at startup
syncGeminiApiKeyFromEnv();
initDatabase();

const app = express();
app.set('trust proxy', 1);

// Strict allowlisted CORS (never wildcard) for split frontend/backend production hosting (e.g. Vercel -> persistent Node host)
app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    const normalizedOrigin = origin.replace(/\/+$/, '');
    if (getAllowedOrigins().has(normalizedOrigin)) {
      res.setHeader('Access-Control-Allow-Origin', normalizedOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Requested-With, X-Google-Access-Token'
      );
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
  }
  next();
});

app.use(express.json({ limit: '150mb' }));

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 10 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME_TYPES.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error(`Unsupported file type: ${file.mimetype}. Allowed: PDF, PNG, JPG, WEBP.`));
    }
  },
});

function genId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
}

function getAppPreferences(): Record<string, unknown> {
  const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get('app_preferences') as
    | { value_json: string }
    | undefined;
  let parsed: Record<string, unknown> = {};
  if (row?.value_json) {
    try {
      parsed = JSON.parse(row.value_json) as Record<string, unknown>;
    } catch {
      parsed = {};
    }
  }
  return {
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
    ...parsed,
  };
}

// Health check (public, non-sensitive runtime status only)
app.get('/api/health', (_req, res) => {
  const ocrHealth = getOcrSystemHealth(getAppPreferences());
  res.json({
    ok: true,
    ocr: {
      tesseractAvailable: ocrHealth.providers.tesseract.available,
      englishModelAvailable: ocrHealth.tesseract.englishModelAvailable,
      hindiModelAvailable: ocrHealth.tesseract.hindiModelAvailable,
      geminiConfigured: ocrHealth.providers.gemini.configured,
      workerStatus: ocrHealth.tesseract.workerStatus,
      noWindowsExecutableRequired: true,
    },
  });
});

// Auth routes
app.get('/api/auth/status', (req, res) => {
  const { token } = extractAuthFromRequest(req);
  const authenticated = token ? verifyToken(token) : false;
  res.json({
    configured: isAuthConfigured(),
    authSource: getAuthSource(),
    authenticated,
    sessionSecretConfigured: hasConfiguredSessionSecret(),
  });
});

app.post('/api/auth/setup', (req, res) => {
  const { passcode } = req.body as { passcode?: string };
  if (typeof passcode !== 'string') {
    res.status(400).json({ error: 'Passcode is required.' });
    return;
  }
  const result = claimInitialPasscode(passcode);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  const token = issueToken();
  setSessionCookie(req, res, token);
  res.json({ token, configured: true });
});

app.post('/api/auth/login', (req, res) => {
  if (!isAuthConfigured()) {
    res.status(400).json({ error: 'Passcode has not been configured yet.' });
    return;
  }
  const { passcode } = req.body as { passcode?: string };
  if (typeof passcode !== 'string' || !verifyPasscode(passcode)) {
    res.status(401).json({ error: 'Invalid passcode.' });
    return;
  }
  const token = issueToken();
  setSessionCookie(req, res, token);
  res.json({ token });
});

app.post('/api/auth/logout', (req, res) => {
  const { token } = extractAuthFromRequest(req);
  if (token) {
    revokeToken(token);
  }
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.post('/api/auth/change-passcode', requireAuth, (req, res) => {
  const { currentPasscode, nextPasscode } = req.body as { currentPasscode?: string; nextPasscode?: string };
  if (typeof currentPasscode !== 'string' || typeof nextPasscode !== 'string') {
    res.status(400).json({ error: 'Current and new passcodes are required.' });
    return;
  }
  const result = updateClaimedPasscode(currentPasscode, nextPasscode);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  const freshToken = issueToken();
  setSessionCookie(req, res, freshToken);
  res.json({ ok: true, token: freshToken });
});

// Protected API router
const api = express.Router();
api.use(requireAuth);

// Subjects & Chapters
api.get('/subjects', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT s.*,
        (SELECT COUNT(*) FROM chapters c WHERE c.subject_id = s.id) as chapter_count,
        (SELECT COUNT(*) FROM questions q WHERE q.subject_id = s.id) as question_count
       FROM subjects s
       ORDER BY CASE WHEN s.id = '${UNCLASSIFIED_SUBJECT_ID}' THEN 1 ELSE 0 END, s.name ASC`
    )
    .all() as Array<Record<string, unknown>>;

  res.json(
    rows.map((r) => ({
      id: r.id,
      name: r.name,
      code: r.code,
      description: r.description,
      chapterCount: Number(r.chapter_count ?? 0),
      questionCount: Number(r.question_count ?? 0),
      createdAt: r.created_at,
    }))
  );
});

api.post('/subjects', (req, res) => {
  const { name, code, description } = req.body as { name?: string; code?: string; description?: string };
  if (!name || typeof name !== 'string' || !name.trim()) {
    res.status(400).json({ error: 'Subject name is required.' });
    return;
  }
  const id = genId('sub');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO subjects (id, name, code, description, created_at) VALUES (?, ?, ?, ?, ?)').run(
    id,
    name.trim(),
    (code ?? '').trim(),
    (description ?? '').trim(),
    now
  );
  res.status(201).json({
    id,
    name: name.trim(),
    code: (code ?? '').trim(),
    description: (description ?? '').trim(),
    chapterCount: 0,
    questionCount: 0,
    createdAt: now,
  });
});

api.patch('/subjects/:id', (req, res) => {
  const { id } = req.params;
  const { name, code, description } = req.body as { name?: string; code?: string; description?: string };
  const existing = db.prepare('SELECT * FROM subjects WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Subject not found.' });
    return;
  }
  db.prepare('UPDATE subjects SET name = ?, code = ?, description = ? WHERE id = ?').run(
    typeof name === 'string' && name.trim() ? name.trim() : String(existing.name ?? ''),
    typeof code === 'string' ? code.trim() : String(existing.code ?? ''),
    typeof description === 'string' ? description.trim() : String(existing.description ?? ''),
    id
  );
  res.json({ ok: true });
});

api.delete('/subjects/:id', (req, res) => {
  const { id } = req.params;
  if (id === UNCLASSIFIED_SUBJECT_ID) {
    res.status(400).json({ error: 'Cannot delete the built-in Unclassified category.' });
    return;
  }
  const qCount = db.prepare('SELECT COUNT(*) as cnt FROM questions WHERE subject_id = ?').get(id) as { cnt: number };
  const pCount = db.prepare('SELECT COUNT(*) as cnt FROM question_banks WHERE subject_id = ?').get(id) as { cnt: number };
  if (qCount.cnt > 0 || pCount.cnt > 0) {
    res.status(400).json({ error: 'Cannot delete subject while question papers or questions reference it.' });
    return;
  }
  db.prepare('DELETE FROM subjects WHERE id = ?').run(id);
  res.json({ ok: true });
});

api.get('/chapters', (req, res) => {
  const subjectId = typeof req.query.subjectId === 'string' ? req.query.subjectId : null;
  const sql = subjectId
    ? `SELECT c.*, s.name as subject_name,
        (SELECT COUNT(*) FROM questions q WHERE q.chapter_id = c.id) as question_count
       FROM chapters c JOIN subjects s ON c.subject_id = s.id
       WHERE c.subject_id = ? ORDER BY c.order_index ASC, c.name ASC`
    : `SELECT c.*, s.name as subject_name,
        (SELECT COUNT(*) FROM questions q WHERE q.chapter_id = c.id) as question_count
       FROM chapters c JOIN subjects s ON c.subject_id = s.id
       ORDER BY s.name ASC, c.order_index ASC, c.name ASC`;

  const rows = (subjectId ? db.prepare(sql).all(subjectId) : db.prepare(sql).all()) as Array<Record<string, unknown>>;
  res.json(
    rows.map((r) => ({
      id: r.id,
      subjectId: r.subject_id,
      subjectName: r.subject_name,
      name: r.name,
      orderIndex: Number(r.order_index ?? 1),
      questionCount: Number(r.question_count ?? 0),
      createdAt: r.created_at,
    }))
  );
});

api.post('/chapters', (req, res) => {
  const { subjectId, name, orderIndex } = req.body as { subjectId?: string; name?: string; orderIndex?: number };
  if (!subjectId || !name || !name.trim()) {
    res.status(400).json({ error: 'subjectId and chapter name are required.' });
    return;
  }
  const subj = db.prepare('SELECT id, name FROM subjects WHERE id = ?').get(subjectId) as { id: string; name: string } | undefined;
  if (!subj) {
    res.status(404).json({ error: 'Parent subject not found.' });
    return;
  }
  const id = genId('chap');
  const now = new Date().toISOString();
  const idx = typeof orderIndex === 'number' ? orderIndex : 1;
  db.prepare('INSERT INTO chapters (id, subject_id, name, order_index, created_at) VALUES (?, ?, ?, ?, ?)').run(
    id,
    subjectId,
    name.trim(),
    idx,
    now
  );
  res.status(201).json({
    id,
    subjectId,
    subjectName: subj.name,
    name: name.trim(),
    orderIndex: idx,
    questionCount: 0,
    createdAt: now,
  });
});

api.delete('/chapters/:id', (req, res) => {
  const { id } = req.params;
  db.prepare('DELETE FROM chapters WHERE id = ?').run(id);
  res.json({ ok: true });
});

// Documents upload & history
api.post('/documents/upload', upload.array('files', 10), (req, res) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  const docType = req.body.docType === 'answer_key' ? 'answer_key' : 'question_paper';
  const extractedText = typeof req.body.extractedText === 'string' ? req.body.extractedText : '';
  const pageCount = Number(req.body.pageCount ?? 1) || 1;

  if (files.length === 0 && !extractedText.trim()) {
    res.status(400).json({ error: 'At least one valid file or pasted text is required.' });
    return;
  }

  const now = new Date().toISOString();
  const createdDocs: Array<Record<string, unknown>> = [];

  if (files.length > 0) {
    for (const file of files) {
      const id = genId('doc');
      const ext = path.extname(file.originalname).replace(/[^a-zA-Z0-9.]/g, '') || '.bin';
      const safeName = `${id}${ext}`;
      const targetPath = path.resolve(UPLOADS_DIR, safeName);
      if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid upload path.' });
        return;
      }
      fs.writeFileSync(targetPath, file.buffer);
      db.prepare(
        `INSERT INTO documents (id, file_name, mime_type, file_size, storage_path, doc_type, extracted_text, page_count, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        file.originalname,
        file.mimetype,
        file.size,
        safeName,
        docType,
        extractedText,
        pageCount,
        'processed',
        now
      );
      createdDocs.push({
        id,
        fileName: file.originalname,
        mimeType: file.mimetype,
        fileSize: file.size,
        storagePath: safeName,
        docType,
        extractedText,
        pageCount,
        status: 'processed',
        createdAt: now,
      });
    }
  } else {
    const id = genId('doc');
    const safeName = `${id}.txt`;
    const targetPath = path.resolve(UPLOADS_DIR, safeName);
    fs.writeFileSync(targetPath, extractedText, 'utf8');
    db.prepare(
      `INSERT INTO documents (id, file_name, mime_type, file_size, storage_path, doc_type, extracted_text, page_count, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      docType === 'answer_key' ? 'Pasted Answer Key.txt' : 'Pasted Question Paper.txt',
      'text/plain',
      Buffer.byteLength(extractedText, 'utf8'),
      safeName,
      docType,
      extractedText,
      1,
      'processed',
      now
    );
    createdDocs.push({
      id,
      fileName: docType === 'answer_key' ? 'Pasted Answer Key.txt' : 'Pasted Question Paper.txt',
      mimeType: 'text/plain',
      fileSize: Buffer.byteLength(extractedText, 'utf8'),
      storagePath: safeName,
      docType,
      extractedText,
      pageCount: 1,
      status: 'processed',
      createdAt: now,
    });
  }

  res.status(201).json({ documents: createdDocs });
});

api.get('/documents', (_req, res) => {
  const rows = db.prepare('SELECT * FROM documents ORDER BY created_at DESC LIMIT 100').all() as Array<Record<string, unknown>>;
  res.json(
    rows.map((r) => ({
      id: r.id,
      fileName: r.file_name,
      mimeType: r.mime_type,
      fileSize: Number(r.file_size ?? 0),
      storagePath: r.storage_path,
      docType: r.doc_type,
      extractedText: r.extracted_text,
      pageCount: Number(r.page_count ?? 1),
      status: r.status,
      createdAt: r.created_at,
    }))
  );
});

api.get('/documents/:id/file', (req, res) => {
  const { id } = req.params;
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!doc || typeof doc.storage_path !== 'string' || !doc.storage_path) {
    res.status(404).json({ error: 'Source document not found.' });
    return;
  }
  const safePath = path.resolve(UPLOADS_DIR, path.basename(doc.storage_path));
  if (!safePath.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(safePath)) {
    res.status(404).json({ error: 'Stored file missing on disk.' });
    return;
  }
  const safeDownloadName = String(doc.file_name || 'document').replace(/[\r\n"]/g, '');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', String(doc.mime_type || 'application/octet-stream'));
  res.setHeader('Content-Disposition', `inline; filename="${safeDownloadName}"`);
  fs.createReadStream(safePath).pipe(res);
});

// Extraction & OCR endpoints
function annotateDuplicates(extracted: ParsedQuestionItem[]) {
  const existingRows = db
    .prepare(
      `SELECT q.id, q.question_number, q.normalized_hash, b.name as paper_name
       FROM questions q LEFT JOIN question_banks b ON q.source_paper_id = b.id`
    )
    .all() as Array<{ id: string; question_number: number; normalized_hash: string; paper_name: string | null }>;

  const hashMap = new Map<string, { questionNumber: number; paperName: string }>();
  for (const row of existingRows) {
    if (row.normalized_hash) {
      hashMap.set(row.normalized_hash, {
        questionNumber: row.question_number,
        paperName: row.paper_name ?? 'Existing Paper',
      });
    }
  }

  const qNumCounts = new Map<number, number>();
  for (const item of extracted) {
    qNumCounts.set(item.questionNumber, (qNumCounts.get(item.questionNumber) ?? 0) + 1);
  }

  const seenInBatch = new Set<string>();
  let duplicateCount = 0;

  const drafts = extracted.map((item) => {
    const cleanIssues = (item.flaggedIssues ?? []).filter(
      (iss) =>
        !iss.startsWith('Possible duplicate of') &&
        iss !== 'Possible duplicate within this document' &&
        !iss.startsWith('Duplicate question number (Q')
    );

    let isDup = false;
    if ((qNumCounts.get(item.questionNumber) ?? 0) > 1) {
      cleanIssues.push(`Duplicate question number (Q${item.questionNumber}) in source paper`);
      isDup = true;
    }

    const h = normalizeQuestionHash(item.originalText ?? '');
    if (h) {
      const existingDup = hashMap.get(h);
      if (existingDup) {
        cleanIssues.push(`Possible duplicate of Q${existingDup.questionNumber} in "${existingDup.paperName}"`);
        isDup = true;
      } else if (seenInBatch.has(h)) {
        cleanIssues.push('Possible duplicate within this document');
        isDup = true;
      }
      seenInBatch.add(h);
    }
    if (isDup) duplicateCount++;

    const extractionStatus = computeExtractionStatus({
      originalText: item.originalText ?? '',
      optionA: item.optionA ?? '',
      optionB: item.optionB ?? '',
      optionC: item.optionC ?? '',
      optionD: item.optionD ?? '',
      flaggedIssues: cleanIssues,
    });
    const verificationStatus = cleanIssues.length > 0 || extractionStatus !== 'extracted' ? 'needs_review' : 'pending';
    return {
      ...item,
      extractionStatus,
      verificationStatus,
      flaggedIssues: cleanIssues,
    };
  });

  return { drafts, duplicateCount };
}

// OCR Runtime Health & Diagnostic Test Endpoints
api.get('/ocr/health', (_req, res) => {
  const prefs = getAppPreferences();
  res.json(getOcrSystemHealth(prefs));
});

api.post('/ocr/gemini-check', async (_req, res) => {
  const report = await verifyGeminiConnectivity();
  res.status(report.ok ? 200 : 503).json(report);
});

const ocrTestUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error(`Unsupported image type for OCR test: ${file.mimetype}. Upload PNG, JPG, or WEBP.`));
    }
  },
});

api.post('/ocr/test', (req, res, next) => {
  const ct = String(req.headers['content-type'] ?? '').toLowerCase();
  if (ct.includes('multipart/form-data')) {
    ocrTestUpload.single('file')(req, res, (err) => {
      if (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid image upload.' });
        return;
      }
      next();
    });
    return;
  }
  next();
}, async (req, res) => {
  try {
    const prefs = getAppPreferences();
    const body = (req.body ?? {}) as {
      mimeType?: string;
      base64Data?: string;
      provider?: string;
      language?: string;
      preprocess?: string | boolean;
    };

    let imageBuffer: Buffer | null = null;
    let mimeType = 'image/png';

    if (req.file?.buffer) {
      imageBuffer = req.file.buffer;
      mimeType = req.file.mimetype || 'image/png';
    } else if (typeof body.base64Data === 'string' && body.base64Data.trim()) {
      const stripped = body.base64Data.includes(',')
        ? body.base64Data.slice(body.base64Data.indexOf(',') + 1)
        : body.base64Data;
      imageBuffer = Buffer.from(stripped, 'base64');
      mimeType = typeof body.mimeType === 'string' && body.mimeType.trim() ? body.mimeType.trim() : 'image/png';
    }

    if (!imageBuffer || imageBuffer.length < 16) {
      res.status(400).json({ error: 'Please upload a valid PNG, JPG, or WEBP image to test OCR.' });
      return;
    }

    const provider = body.provider ? normalizeProviderSetting(body.provider) : normalizeProviderSetting(prefs.ocrProvider);
    const language = body.language ? normalizeLanguageOption(body.language) : normalizeLanguageOption(prefs.ocrLanguage);
    const preprocess =
      body.preprocess !== undefined
        ? body.preprocess === true || body.preprocess === 'true'
        : prefs.ocrPreprocess !== false;

    const result = await runSingleImageOcrTest(imageBuffer, mimeType, {
      provider,
      language,
      preprocess,
      geminiFallbackEnabled: Boolean(prefs.ocrGeminiFallbackEnabled),
    });

    res.json(result);
  } catch (err) {
    const status = err instanceof OcrProcessingError ? err.statusCode : 500;
    const message = err instanceof Error ? err.message : 'OCR test failed.';
    res.status(status).json({ error: message });
  }
});

api.post('/extract/questions', async (req, res) => {
  try {
    const { mode, text, images, useAiStructuring, provider, language, preprocess, skipAiFallback, sequentialRenumber } = req.body as {
      mode?: 'text' | 'images';
      text?: string;
      images?: ImagePartInput[];
      useAiStructuring?: boolean;
      provider?: string;
      language?: string;
      preprocess?: boolean;
      skipAiFallback?: boolean;
      sequentialRenumber?: boolean;
    };

    const prefs = getAppPreferences();
    let extracted: ParsedQuestionItem[] = [];
    let resolvedProvider: ResolvedOcrProvider = 'pdfjs';
    let pageReports: OcrPageReport[] = [];
    let rawText = '';

    if (mode === 'images') {
      if (!Array.isArray(images) || images.length === 0) {
        res.status(400).json({ error: 'No page images provided for OCR extraction.' });
        return;
      }
      const ocrResult = await extractQuestionsFromImagesWithProvider(images, {
        provider: provider !== undefined ? normalizeProviderSetting(provider) : normalizeProviderSetting(prefs.ocrProvider),
        language: language !== undefined ? normalizeLanguageOption(language) : normalizeLanguageOption(prefs.ocrLanguage),
        geminiFallbackEnabled: Boolean(prefs.ocrGeminiFallbackEnabled),
        preprocess: preprocess !== undefined ? Boolean(preprocess) : prefs.ocrPreprocess !== false,
      });
      extracted = ocrResult.items;
      resolvedProvider = ocrResult.provider;
      pageReports = ocrResult.pageReports;
      rawText = ocrResult.rawText;
    } else if (mode === 'text') {
      const raw = (text ?? '').trim();
      if (!raw) {
        res.status(400).json({ error: 'No text provided to extract questions from.' });
        return;
      }
      rawText = raw;
      if (useAiStructuring && !skipAiFallback) {
        extracted = await structureQuestionsFromExtractedText(raw);
        resolvedProvider = 'gemini';
      } else {
        extracted = parseRawQuestionText(raw, skipAiFallback ? 'paste' : 'pdfjs');
        resolvedProvider = 'pdfjs';
        if (extracted.length === 0 && skipAiFallback) {
          // Preserve single pasted question even if options are missing so user can edit options cleanly
          extracted = [parseSingleQuestionBlock(raw, { questionNumberHint: 1, provider: 'paste' })];
        } else if (extracted.length === 0 && !skipAiFallback && isGeminiConfigured()) {
          extracted = await structureQuestionsFromExtractedText(raw);
          resolvedProvider = 'gemini';
        }
      }
      if (sequentialRenumber && extracted.length > 0) {
        extracted = extracted.map((item, idx) => {
          const filteredIssues = (item.flaggedIssues ?? []).filter(
            (iss) => !iss.toLowerCase().startsWith('duplicate question number')
          );
          const nextItem: ParsedQuestionItem = {
            ...item,
            questionNumber: idx + 1,
            flaggedIssues: filteredIssues,
          };
          nextItem.extractionStatus = computeExtractionStatus(nextItem);
          return nextItem;
        });
      }
    } else {
      res.status(400).json({ error: 'Invalid extraction mode.' });
      return;
    }

    const { drafts, duplicateCount } = annotateDuplicates(extracted);
    res.json({ items: drafts, duplicateCount, provider: resolvedProvider, pageReports, rawText });
  } catch (err) {
    const status = err instanceof OcrProcessingError ? err.statusCode : 500;
    const message = err instanceof Error ? err.message : 'Question extraction failed.';
    res.status(status).json({ error: message });
  }
});

api.post('/extract/reprocess-question', async (req, res) => {
  try {
    const { rawSourceText, questionNumber, pageNumber, sectionLabel, pageImage, useGemini, language, preprocess } =
      req.body as {
        rawSourceText?: string;
        questionNumber?: number;
        pageNumber?: number | null;
        sectionLabel?: string | null;
        pageImage?: ImagePartInput | null;
        useGemini?: boolean;
        language?: string;
        preprocess?: boolean;
      };

    const prefs = getAppPreferences();
    const { item, provider } = await reprocessSingleQuestion({
      rawSourceText: String(rawSourceText ?? ''),
      questionNumberHint: Number(questionNumber) || 1,
      pageNumber: typeof pageNumber === 'number' ? pageNumber : null,
      sectionLabel: sectionLabel ?? null,
      pageImage: pageImage ?? null,
      useGemini: Boolean(useGemini),
      language: language !== undefined ? normalizeLanguageOption(language) : normalizeLanguageOption(prefs.ocrLanguage),
      preprocess: preprocess !== undefined ? Boolean(preprocess) : prefs.ocrPreprocess !== false,
    });

    const { drafts } = annotateDuplicates([item]);
    // Never auto-verify reprocessed questions
    const reprocessed = {
      ...drafts[0],
      verificationStatus: drafts[0].extractionStatus === 'extracted' ? 'pending' : 'needs_review',
    };
    res.json({ item: reprocessed, provider });
  } catch (err) {
    const status = err instanceof OcrProcessingError ? err.statusCode : 500;
    const message = err instanceof Error ? err.message : 'Question reprocessing failed.';
    res.status(status).json({ error: message });
  }
});

api.post('/extract/questions/check-duplicates', (req, res) => {
  const { items } = req.body as { items?: ParsedQuestionItem[] };
  if (!Array.isArray(items)) {
    res.status(400).json({ error: 'items array is required.' });
    return;
  }
  const { drafts, duplicateCount } = annotateDuplicates(items);
  res.json({ items: drafts, duplicateCount });
});

api.post('/extract/answer-key', async (req, res) => {
  try {
    const { mode, text, images, provider, language, preprocess } = req.body as {
      mode?: 'text' | 'images';
      text?: string;
      images?: ImagePartInput[];
      provider?: string;
      language?: string;
      preprocess?: boolean;
    };

    const prefs = getAppPreferences();
    let items: ParsedAnswerItem[] = [];
    let resolvedProvider: ResolvedOcrProvider = 'pdfjs';
    let pageReports: OcrPageReport[] = [];
    let rawText = '';

    if (mode === 'images') {
      if (!Array.isArray(images) || images.length === 0) {
        res.status(400).json({ error: 'No answer key images provided for OCR.' });
        return;
      }
      const ocrResult = await extractAnswerKeyFromImagesWithProvider(images, {
        provider: provider !== undefined ? normalizeProviderSetting(provider) : normalizeProviderSetting(prefs.ocrProvider),
        language: language !== undefined ? normalizeLanguageOption(language) : normalizeLanguageOption(prefs.ocrLanguage),
        geminiFallbackEnabled: Boolean(prefs.ocrGeminiFallbackEnabled),
        preprocess: preprocess !== undefined ? Boolean(preprocess) : prefs.ocrPreprocess !== false,
      });
      items = ocrResult.items;
      resolvedProvider = ocrResult.provider;
      pageReports = ocrResult.pageReports;
      rawText = ocrResult.rawText;
    } else if (mode === 'text') {
      const raw = (text ?? '').trim();
      if (!raw) {
        res.status(400).json({ error: 'No answer key text provided.' });
        return;
      }
      rawText = raw;
      items = parseAnswerKeyText(raw);
      resolvedProvider = 'pdfjs';
    } else {
      res.status(400).json({ error: 'Invalid mode.' });
      return;
    }

    res.json({ items, provider: resolvedProvider, pageReports, rawText });
  } catch (err) {
    const status = err instanceof OcrProcessingError ? err.statusCode : 500;
    const message = err instanceof Error ? err.message : 'Answer key extraction failed.';
    res.status(status).json({ error: message });
  }
});

function ensureUnclassifiedSubjectExists(now: string): void {
  const row = db.prepare('SELECT id FROM subjects WHERE id = ?').get(UNCLASSIFIED_SUBJECT_ID);
  if (!row) {
    db.prepare('INSERT INTO subjects (id, name, code, description, created_at) VALUES (?, ?, ?, ?, ?)').run(
      UNCLASSIFIED_SUBJECT_ID,
      'Unclassified',
      'UNC',
      'Questions awaiting manual subject assignment or with low automatic classification confidence.',
      now
    );
  }
}

function makeSubjectCode(name: string): string {
  const words = name
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 'SUB';
  if (words.length === 1) return words[0].slice(0, 4).toUpperCase();
  return words
    .map((w) => w[0])
    .join('')
    .slice(0, 4)
    .toUpperCase();
}

function resolveOrCreateSubjectId(
  subjectId: string | null | undefined,
  subjectName: string | null | undefined,
  now: string
): string {
  ensureUnclassifiedSubjectExists(now);

  if (subjectId && subjectId.trim()) {
    const existing = db.prepare('SELECT id FROM subjects WHERE id = ?').get(subjectId.trim()) as
      | { id: string }
      | undefined;
    if (existing) return existing.id;
  }

  const trimmedName = (subjectName ?? '').trim();
  if (!trimmedName || trimmedName.toLowerCase() === 'unclassified') {
    return UNCLASSIFIED_SUBJECT_ID;
  }

  const byName = db.prepare('SELECT id FROM subjects WHERE LOWER(name) = LOWER(?)').get(trimmedName) as
    | { id: string }
    | undefined;
  if (byName) return byName.id;

  const newId = genId('sub');
  db.prepare('INSERT INTO subjects (id, name, code, description, created_at) VALUES (?, ?, ?, ?, ?)').run(
    newId,
    trimmedName,
    makeSubjectCode(trimmedName),
    'Auto-created during question paper analysis.',
    now
  );
  return newId;
}

function resolveOrCreateChapterId(
  subjectId: string,
  chapterId: string | null | undefined,
  chapterName: string | null | undefined,
  now: string
): string | null {
  if (chapterId && chapterId.trim()) {
    const existing = db
      .prepare('SELECT id FROM chapters WHERE id = ? AND subject_id = ?')
      .get(chapterId.trim(), subjectId) as { id: string } | undefined;
    if (existing) return existing.id;
  }

  if (subjectId === UNCLASSIFIED_SUBJECT_ID) return null;

  const trimmedName = (chapterName ?? '').trim();
  if (!trimmedName || trimmedName.toLowerCase() === 'unclassified') {
    return null;
  }

  const byName = db
    .prepare('SELECT id FROM chapters WHERE subject_id = ? AND LOWER(name) = LOWER(?)')
    .get(subjectId, trimmedName) as { id: string } | undefined;
  if (byName) return byName.id;

  const countRow = db
    .prepare('SELECT COUNT(*) as cnt FROM chapters WHERE subject_id = ?')
    .get(subjectId) as { cnt: number };
  const newId = genId('chap');
  db.prepare('INSERT INTO chapters (id, subject_id, name, order_index, created_at) VALUES (?, ?, ?, ?, ?)').run(
    newId,
    subjectId,
    trimmedName,
    Number(countRow.cnt ?? 0) + 1,
    now
  );
  return newId;
}

function getPaperSubjectCounts(paperId: string): Array<{ subjectId: string; subjectName: string; count: number }> {
  const rows = db
    .prepare(
      `SELECT q.subject_id, COALESCE(s.name, 'Unclassified') as subject_name, COUNT(*) as cnt
       FROM questions q
       LEFT JOIN subjects s ON q.subject_id = s.id
       WHERE q.source_paper_id = ?
       GROUP BY q.subject_id, s.name
       ORDER BY CASE WHEN q.subject_id = ? THEN 1 ELSE 0 END, cnt DESC, s.name ASC`
    )
    .all(paperId, UNCLASSIFIED_SUBJECT_ID) as Array<{ subject_id: string; subject_name: string; cnt: number }>;

  return rows.map((r) => ({
    subjectId: r.subject_id,
    subjectName: r.subject_name,
    count: Number(r.cnt ?? 0),
  }));
}

function refreshPaperSummary(paperId: string, now: string): Array<{ subjectId: string; subjectName: string; count: number }> {
  const counts = getPaperSubjectCounts(paperId);
  const primarySubjectId =
    counts.find((c) => c.subjectId !== UNCLASSIFIED_SUBJECT_ID)?.subjectId ?? UNCLASSIFIED_SUBJECT_ID;
  db.prepare('UPDATE question_banks SET subject_id = ?, detected_subjects_json = ?, updated_at = ? WHERE id = ?').run(
    primarySubjectId,
    JSON.stringify(counts),
    now,
    paperId
  );
  return counts;
}

// Smart Automatic PDF / Question Paper Analysis (metadata + subject/chapter classification + optional answer key match)
api.post('/papers/analyze', async (req, res) => {
  try {
    const {
      rawText,
      fileName,
      extractedQuestions,
      answerKeyText,
      parsedAnswerItems,
      extractionProvider,
      allowAiAssist,
    } = req.body as {
      rawText?: string;
      fileName?: string;
      extractedQuestions?: ParsedQuestionItem[];
      answerKeyText?: string;
      parsedAnswerItems?: ParsedAnswerItem[];
      extractionProvider?: 'pdfjs' | 'tesseract' | 'gemini' | 'paste';
      allowAiAssist?: boolean;
    };

    const effectiveProvider: 'pdfjs' | 'tesseract' | 'gemini' | 'paste' =
      extractionProvider === 'tesseract' ||
      extractionProvider === 'gemini' ||
      extractionProvider === 'paste' ||
      extractionProvider === 'pdfjs'
        ? extractionProvider
        : 'pdfjs';

    let baseQuestions: ParsedQuestionItem[] =
      Array.isArray(extractedQuestions) && extractedQuestions.length > 0
        ? extractedQuestions.map((q, idx) => ({
            questionNumber: Number(q.questionNumber) || idx + 1,
            originalText: String(q.originalText ?? ''),
            englishTranslation: q.englishTranslation ?? null,
            optionA: String(q.optionA ?? ''),
            optionB: String(q.optionB ?? ''),
            optionC: String(q.optionC ?? ''),
            optionD: String(q.optionD ?? ''),
            explanation: q.explanation ?? null,
            difficulty: q.difficulty ?? null,
            sectionLabel: q.sectionLabel ?? null,
            pageNumber: typeof q.pageNumber === 'number' ? q.pageNumber : null,
            rawSourceText: String(q.rawSourceText ?? ''),
            extractionProvider: q.extractionProvider ?? effectiveProvider,
            extractionStatus: q.extractionStatus,
            flaggedIssues: Array.isArray(q.flaggedIssues) ? q.flaggedIssues : [],
          }))
        : parseRawQuestionText(rawText ?? '', effectiveProvider);

    // Optional source-grounded Gemini structured recovery ONLY when explicitly allowed or fallback enabled,
    // and deterministic parsing returned 0 questions or left incomplete items with substantial raw source text.
    const prefs = getAppPreferences();
    const canAssistWithGemini =
      (Boolean(allowAiAssist) || Boolean(prefs.ocrGeminiFallbackEnabled)) && isGeminiConfigured();

    if (canAssistWithGemini && typeof rawText === 'string' && rawText.trim().length > 20) {
      if (baseQuestions.length === 0) {
        try {
          const assisted = await structureQuestionsFromExtractedText(rawText.trim());
          if (assisted.length > 0) {
            baseQuestions = assisted;
          }
        } catch {
          // Never fail paper analysis if optional Gemini assist encounters an upstream error
        }
      } else {
        const incompleteIndices = baseQuestions
          .map((q, idx) => ({ q, idx }))
          .filter(
            ({ q }) =>
              q.extractionStatus === 'incomplete' &&
              (q.rawSourceText ?? '').trim().length >= 35 &&
              (!q.optionA || !q.optionB || !q.optionC)
          )
          .slice(0, 8);

        if (incompleteIndices.length > 0) {
          try {
            const combinedIncomplete = incompleteIndices
              .map(({ q }) => q.rawSourceText || `${q.questionNumber}. ${q.originalText}`)
              .join('\n\n');
            const assisted = await structureQuestionsFromExtractedText(combinedIncomplete);
            const assistedByNum = new Map(assisted.map((a) => [a.questionNumber, a]));
            for (const { q, idx } of incompleteIndices) {
              const recovered = assistedByNum.get(q.questionNumber);
              if (!recovered) continue;
              const prevFilled = [q.optionA, q.optionB, q.optionC, q.optionD].filter(Boolean).length;
              const recFilled = [recovered.optionA, recovered.optionB, recovered.optionC, recovered.optionD].filter(
                Boolean
              ).length;
              if (recFilled > prevFilled) {
                baseQuestions[idx] = {
                  ...q,
                  originalText: recovered.originalText || q.originalText,
                  optionA: recovered.optionA || q.optionA,
                  optionB: recovered.optionB || q.optionB,
                  optionC: recovered.optionC || q.optionC,
                  optionD: recovered.optionD || q.optionD,
                  extractionProvider: 'gemini',
                  flaggedIssues: recovered.flaggedIssues,
                  extractionStatus: recovered.extractionStatus,
                };
              }
            }
          } catch {
            // Preserve deterministic parsed results intact
          }
        }
      }
    }

    const { drafts: dupChecked, duplicateCount } = annotateDuplicates(baseQuestions);

    const existingSubjects = db.prepare('SELECT id, name FROM subjects').all() as Array<{ id: string; name: string }>;
    const existingChapters = db.prepare('SELECT id, subject_id, name FROM chapters').all() as Array<{
      id: string;
      subject_id: string;
      name: string;
    }>;

    const subjectByName = new Map(existingSubjects.map((s) => [s.name.toLowerCase(), s]));
    const chapterByKey = new Map(existingChapters.map((c) => [`${c.subject_id}::${c.name.toLowerCase()}`, c]));

    const { questions: classified, subjectBreakdown, usedAiEnhancement } = await classifyPaperQuestions(
      dupChecked,
      existingSubjects.map((s) => s.name)
    );

    const dupMap = new Map(dupChecked.map((d, i) => [i, d]));
    const enrichedDrafts = classified.map((c, idx) => {
      const dupInfo = dupMap.get(idx);
      const matchedSubj =
        c.detectedSubject === 'Unclassified'
          ? { id: UNCLASSIFIED_SUBJECT_ID, name: 'Unclassified' }
          : subjectByName.get(c.detectedSubject.toLowerCase()) ?? null;
      const matchedChap =
        matchedSubj && c.detectedChapter
          ? chapterByKey.get(`${matchedSubj.id}::${c.detectedChapter.toLowerCase()}`) ?? null
          : null;

      return {
        ...c,
        rawSourceText: dupInfo?.rawSourceText ?? c.rawSourceText ?? '',
        pageNumber: dupInfo?.pageNumber ?? c.pageNumber ?? null,
        extractionProvider: dupInfo?.extractionProvider ?? c.extractionProvider ?? effectiveProvider,
        extractionStatus: dupInfo?.extractionStatus ?? c.extractionStatus ?? 'extracted',
        verificationStatus: dupInfo?.verificationStatus ?? ((c.flaggedIssues?.length ?? 0) > 0 ? 'needs_review' : 'pending'),
        flaggedIssues: dupInfo?.flaggedIssues ?? c.flaggedIssues ?? [],
        subjectId: matchedSubj?.id ?? null,
        chapterId: matchedChap?.id ?? null,
      };
    });

    const combinedRawForMeta =
      (rawText ?? '').trim() ||
      enrichedDrafts.map((q) => `${q.originalText} ${q.optionA} ${q.optionB} ${q.optionC} ${q.optionD}`).join('\n');
    const metadata = detectPaperMetadata(combinedRawForMeta, fileName ?? null, enrichedDrafts);

    let parsedAnswers: ParsedAnswerItem[] = [];
    if (Array.isArray(parsedAnswerItems) && parsedAnswerItems.length > 0) {
      parsedAnswers = parsedAnswerItems;
    } else if (typeof answerKeyText === 'string' && answerKeyText.trim()) {
      parsedAnswers = parseAnswerKeyText(answerKeyText);
    }

    const answerMatching =
      parsedAnswers.length > 0 ? matchAnswerKeyToQuestions(enrichedDrafts, parsedAnswers) : null;

    res.json({
      metadata,
      items: enrichedDrafts,
      duplicateCount,
      subjectBreakdown,
      usedAiEnhancement,
      answerMatching,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Paper analysis failed.' });
  }
});

// Question Papers (question_banks) & Questions
api.get('/papers', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT b.*, s.name as subject_name, c.name as chapter_name,
        d.file_name as source_file_name,
        akd.file_name as answer_key_file_name,
        (SELECT COUNT(*) FROM questions q WHERE q.source_paper_id = b.id) as extracted_count,
        (SELECT COUNT(*) FROM questions q WHERE q.source_paper_id = b.id AND q.verification_status = 'verified') as verified_count,
        (SELECT COUNT(*) FROM questions q WHERE q.source_paper_id = b.id AND q.correct_answer IS NOT NULL) as matched_answer_count,
        (SELECT COUNT(*) FROM questions q WHERE q.source_paper_id = b.id AND q.answer_status = 'verified' AND q.correct_answer IS NOT NULL) as verified_answer_count,
        (SELECT COUNT(*) FROM questions q WHERE q.source_paper_id = b.id AND q.subject_id = '${UNCLASSIFIED_SUBJECT_ID}') as unclassified_count,
        (SELECT qz.id FROM quizzes qz WHERE qz.paper_id = b.id AND qz.published = 1 ORDER BY qz.updated_at DESC LIMIT 1) as published_quiz_id
       FROM question_banks b
       LEFT JOIN subjects s ON b.subject_id = s.id
       LEFT JOIN chapters c ON b.chapter_id = c.id
       LEFT JOIN documents d ON b.source_document_id = d.id
       LEFT JOIN documents akd ON b.answer_key_document_id = akd.id
       ORDER BY COALESCE(b.updated_at, b.created_at) DESC`
    )
    .all() as Array<Record<string, unknown>>;

  res.json(
    rows.map((r) => {
      const paperId = String(r.id);
      const detectedSubjects = getPaperSubjectCounts(paperId);
      let answerMatchSummary: Record<string, unknown> | null = null;
      try {
        const parsed = JSON.parse(String(r.answer_match_summary_json || '{}')) as Record<string, unknown>;
        if (parsed && Object.keys(parsed).length > 0) answerMatchSummary = parsed;
      } catch {
        answerMatchSummary = null;
      }

      const extractedCount = Number(r.extracted_count ?? 0);
      const matchedAnswerCount = Number(r.matched_answer_count ?? 0);
      const verifiedAnswerCount = Number(r.verified_answer_count ?? 0);
      const answerMatchStatus =
        extractedCount === 0
          ? 'no_questions'
          : verifiedAnswerCount === extractedCount
            ? 'verified'
            : matchedAnswerCount > 0
              ? 'partial_or_pending'
              : 'no_key';

      return {
        id: paperId,
        name: r.name,
        examName: r.exam_name,
        subjectId: r.subject_id,
        subjectName: r.subject_name ?? '',
        chapterId: r.chapter_id ?? null,
        chapterName: r.chapter_name ?? null,
        year: r.year ?? null,
        language: r.language,
        totalQuestionsExpected: Number(r.total_questions_expected ?? 0),
        extractedCount,
        verifiedCount: Number(r.verified_count ?? 0),
        matchedAnswerCount,
        verifiedAnswerCount,
        unclassifiedCount: Number(r.unclassified_count ?? 0),
        detectedSubjects,
        answerMatchStatus,
        answerMatchSummary,
        sourceDocumentId: r.source_document_id ?? null,
        sourceFileName: r.source_file_name ?? null,
        answerKeyDocumentId: r.answer_key_document_id ?? null,
        answerKeyFileName: r.answer_key_file_name ?? null,
        publishedQuizId: r.published_quiz_id ?? null,
        importMethod: r.import_method,
        status: r.status,
        createdAt: r.created_at,
        updatedAt: r.updated_at ?? r.created_at,
      };
    })
  );
});

api.get('/papers/:id/detail', (req, res) => {
  const { id } = req.params;
  const paper = db
    .prepare(
      `SELECT b.*, s.name as subject_name, c.name as chapter_name,
        d.file_name as source_file_name, d.mime_type as source_mime_type, d.page_count as source_page_count,
        akd.file_name as answer_key_file_name, akd.mime_type as answer_key_mime_type
       FROM question_banks b
       LEFT JOIN subjects s ON b.subject_id = s.id
       LEFT JOIN chapters c ON b.chapter_id = c.id
       LEFT JOIN documents d ON b.source_document_id = d.id
       LEFT JOIN documents akd ON b.answer_key_document_id = akd.id
       WHERE b.id = ?`
    )
    .get(id) as Record<string, unknown> | undefined;

  if (!paper) {
    res.status(404).json({ error: 'Question paper not found.' });
    return;
  }

  const questionRows = db
    .prepare(
      `SELECT q.*, s.name as subject_name, c.name as chapter_name, b.name as paper_name, b.exam_name as exam_name
       FROM questions q
       LEFT JOIN subjects s ON q.subject_id = s.id
       LEFT JOIN chapters c ON q.chapter_id = c.id
       LEFT JOIN question_banks b ON q.source_paper_id = b.id
       WHERE q.source_paper_id = ?
       ORDER BY q.question_number ASC`
    )
    .all(id) as Array<Record<string, unknown>>;

  const latestAnswerKey = db
    .prepare('SELECT * FROM answer_keys WHERE paper_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(id) as Record<string, unknown> | undefined;

  const linkedQuiz = db
    .prepare('SELECT id, title, published, duration_minutes, positive_marks, negative_marks, order_mode, mode FROM quizzes WHERE paper_id = ? ORDER BY updated_at DESC LIMIT 1')
    .get(id) as Record<string, unknown> | undefined;

  let answerMatchSummary: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(String(paper.answer_match_summary_json || '{}')) as Record<string, unknown>;
    if (parsed && Object.keys(parsed).length > 0) answerMatchSummary = parsed;
  } catch {
    answerMatchSummary = null;
  }

  const questions = questionRows.map(mapQuestionRow);
  const detectedSubjects = getPaperSubjectCounts(id);

  res.json({
    paper: {
      id: paper.id,
      name: paper.name,
      examName: paper.exam_name,
      subjectId: paper.subject_id,
      subjectName: paper.subject_name ?? '',
      chapterId: paper.chapter_id ?? null,
      chapterName: paper.chapter_name ?? null,
      year: paper.year ?? null,
      language: paper.language,
      totalQuestionsExpected: Number(paper.total_questions_expected ?? questions.length),
      extractedCount: questions.length,
      verifiedCount: questions.filter((q) => q.verificationStatus === 'verified').length,
      matchedAnswerCount: questions.filter((q) => Boolean(q.correctAnswer)).length,
      verifiedAnswerCount: questions.filter((q) => q.answerStatus === 'verified' && Boolean(q.correctAnswer)).length,
      unclassifiedCount: questions.filter((q) => q.subjectId === UNCLASSIFIED_SUBJECT_ID).length,
      detectedSubjects,
      answerMatchSummary,
      sourceDocumentId: paper.source_document_id ?? null,
      sourceFileName: paper.source_file_name ?? null,
      answerKeyDocumentId: paper.answer_key_document_id ?? null,
      answerKeyFileName: paper.answer_key_file_name ?? null,
      publishedQuizId: linkedQuiz && Boolean(linkedQuiz.published) ? linkedQuiz.id : null,
      importMethod: paper.import_method,
      status: paper.status,
      createdAt: paper.created_at,
      updatedAt: paper.updated_at ?? paper.created_at,
    },
    questions,
    latestAnswerKey: latestAnswerKey
      ? {
          id: latestAnswerKey.id,
          documentId: latestAnswerKey.document_id ?? null,
          rawInput: String(latestAnswerKey.raw_input ?? ''),
          mappings: JSON.parse(String(latestAnswerKey.mappings_json || '[]')),
          createdAt: latestAnswerKey.created_at,
        }
      : null,
    linkedQuiz: linkedQuiz
      ? {
          id: linkedQuiz.id,
          title: linkedQuiz.title,
          published: Boolean(linkedQuiz.published),
          durationMinutes: Number(linkedQuiz.duration_minutes ?? 30),
          positiveMarks: Number(linkedQuiz.positive_marks ?? 1),
          negativeMarks: Number(linkedQuiz.negative_marks ?? 0.25),
          orderMode: linkedQuiz.order_mode,
          mode: linkedQuiz.mode,
        }
      : null,
  });
});

interface UnifiedQuestionInput extends ParsedQuestionItem {
  id?: string;
  verificationStatus?: string;
  subjectId?: string | null;
  subjectName?: string | null;
  detectedSubject?: string | null;
  chapterId?: string | null;
  chapterName?: string | null;
  detectedChapter?: string | null;
  language?: string | null;
  classificationConfidence?: number | null;
  classificationStatus?: string | null;
  correctAnswer?: 'A' | 'B' | 'C' | 'D' | null;
  answerStatus?: 'unmatched' | 'pending_review' | 'verified';
}

interface UnifiedPaperPayload {
  name?: string;
  examName?: string;
  subjectId?: string | null;
  chapterId?: string | null;
  year?: string | null;
  language?: string;
  totalQuestionsExpected?: number;
  sourceDocumentId?: string | null;
  answerKeyDocumentId?: string | null;
  answerKeyRawInput?: string;
  answerKeyMappings?: Array<{
    questionNumber: number;
    answer: 'A' | 'B' | 'C' | 'D' | null;
    rawAnswer?: string;
    status?: 'unmatched' | 'pending_review' | 'verified';
    conflictNote?: string | null;
  }>;
  answerMatchSummary?: Record<string, unknown> | null;
  importMethod?: string;
  questions?: UnifiedQuestionInput[];
  publishQuiz?: boolean;
  quizConfig?: {
    title?: string;
    description?: string;
    durationMinutes?: number;
    positiveMarks?: number;
    negativeMarks?: number;
    orderMode?: 'sequential' | 'random';
    mode?: 'exam' | 'practice';
  };
}

function upsertPaperWorkflow(existingPaperId: string | null, payload: UnifiedPaperPayload) {
  const {
    name,
    examName,
    subjectId,
    chapterId,
    year,
    language,
    totalQuestionsExpected,
    sourceDocumentId,
    answerKeyDocumentId,
    answerKeyRawInput,
    answerKeyMappings,
    answerMatchSummary,
    importMethod,
    questions,
    publishQuiz,
    quizConfig,
  } = payload;

  if (!name?.trim()) {
    return { statusCode: 400, error: 'Paper title is required.' };
  }
  if (!Array.isArray(questions) || questions.length === 0) {
    return { statusCode: 400, error: 'At least one extracted question is required to save a paper.' };
  }

  // Strict publish gate: every question must be verified AND have a verified A/B/C/D answer
  const mappingByQNum = new Map<
    number,
    { answer: 'A' | 'B' | 'C' | 'D' | null; rawAnswer?: string; status?: string; conflictNote?: string | null }
  >();
  if (Array.isArray(answerKeyMappings)) {
    for (const m of answerKeyMappings) {
      mappingByQNum.set(Number(m.questionNumber), m);
    }
  }

  const normalizedItems = questions.map((q, i) => {
    const qNum = Number(q.questionNumber) || i + 1;
    const mapping = mappingByQNum.get(qNum);
    const rawAns = mapping !== undefined ? mapping.answer : q.correctAnswer ?? null;
    const validAns =
      rawAns === 'A' || rawAns === 'B' || rawAns === 'C' || rawAns === 'D' ? rawAns : null;

    const rawAnsStatus = mapping?.status ?? q.answerStatus;
    const ansStatus: 'unmatched' | 'pending_review' | 'verified' = !validAns
      ? 'unmatched'
      : rawAnsStatus === 'verified'
        ? 'verified'
        : 'pending_review';

    const vStatus: 'verified' | 'needs_review' | 'pending' =
      q.verificationStatus === 'verified' ||
      q.verificationStatus === 'needs_review' ||
      q.verificationStatus === 'pending'
        ? q.verificationStatus
        : (q.flaggedIssues?.length ?? 0) > 0
          ? 'needs_review'
          : 'pending';

    return {
      ...q,
      questionNumber: qNum,
      validAns,
      ansStatus,
      vStatus,
    };
  });

  if (publishQuiz) {
    const unverifiedQuestions = normalizedItems.filter(
      (item) =>
        item.vStatus !== 'verified' ||
        !item.originalText?.trim() ||
        !item.optionA?.trim() ||
        !item.optionB?.trim() ||
        !item.optionC?.trim() ||
        !item.optionD?.trim()
    );
    const unverifiedAnswers = normalizedItems.filter(
      (item) => item.ansStatus !== 'verified' || !item.validAns
    );
    if (unverifiedQuestions.length > 0 || unverifiedAnswers.length > 0) {
      return {
        statusCode: 400,
        error: `Cannot publish paper yet: ${unverifiedQuestions.length} question(s) and ${unverifiedAnswers.length} answer mapping(s) still require manual verification.`,
      };
    }
  }

  const now = new Date().toISOString();
  const paperId = existingPaperId ?? genId('paper');
  const existingRow = existingPaperId
    ? (db.prepare('SELECT * FROM question_banks WHERE id = ?').get(existingPaperId) as Record<string, unknown> | undefined)
    : undefined;
  if (existingPaperId && !existingRow) {
    return { statusCode: 404, error: 'Question paper not found.' };
  }

  // Backward compatibility: if caller explicitly passed a top-level subjectId that doesn't exist, validate it
  if (subjectId && subjectId.trim()) {
    const subjExists = db.prepare('SELECT id FROM subjects WHERE id = ?').get(subjectId.trim());
    if (!subjExists) {
      return { statusCode: 404, error: 'Selected subject does not exist.' };
    }
  }

  db.exec('BEGIN');
  try {
    ensureUnclassifiedSubjectExists(now);

    const hasNeedsReview = normalizedItems.some(
      (q) => q.vStatus === 'needs_review' || (q.flaggedIssues?.length ?? 0) > 0
    );
    const allQuestionsVerified = normalizedItems.every((q) => q.vStatus === 'verified');
    const allAnswersVerified = normalizedItems.every((q) => q.ansStatus === 'verified' && Boolean(q.validAns));
    const paperStatus =
      allQuestionsVerified && allAnswersVerified
        ? 'verified'
        : hasNeedsReview
          ? 'needs_review'
          : allQuestionsVerified
            ? 'verified'
            : 'draft';

    const fallbackSubjectId = resolveOrCreateSubjectId(subjectId, null, now);
    const resolvedQuestions = normalizedItems.map((q) => {
      const qSubjId =
        q.subjectId || q.detectedSubject || q.subjectName
          ? resolveOrCreateSubjectId(q.subjectId, q.detectedSubject ?? q.subjectName, now)
          : fallbackSubjectId;
      const qChapId =
        q.chapterId || q.detectedChapter || q.chapterName
          ? resolveOrCreateChapterId(qSubjId, q.chapterId, q.detectedChapter ?? q.chapterName, now)
          : chapterId
            ? resolveOrCreateChapterId(qSubjId, chapterId, null, now)
            : null;
      const qLang =
        q.language?.trim() ||
        detectTextLanguage(`${q.originalText ?? ''} ${q.optionA ?? ''} ${q.optionB ?? ''}`);
      const cStatus =
        qSubjId === UNCLASSIFIED_SUBJECT_ID
          ? 'unclassified'
          : q.classificationStatus === 'auto' || q.classificationStatus === 'manual' || q.classificationStatus === 'unclassified'
            ? q.classificationStatus
            : 'manual';

      return { ...q, resolvedSubjectId: qSubjId, resolvedChapterId: qChapId, resolvedLanguage: qLang, cStatus };
    });

    const primarySubjectId =
      resolvedQuestions.find((q) => q.resolvedSubjectId !== UNCLASSIFIED_SUBJECT_ID)?.resolvedSubjectId ??
      fallbackSubjectId;

    const detectedLang =
      language?.trim() ||
      (existingRow ? String(existingRow.language ?? 'English') : detectTextLanguage(resolvedQuestions.map((q) => q.originalText).join(' ')));

    const effectiveSourceDocId =
      sourceDocumentId !== undefined
        ? sourceDocumentId || null
        : existingRow
          ? (existingRow.source_document_id as string | null) ?? null
          : null;
    const effectiveAkDocId =
      answerKeyDocumentId !== undefined
        ? answerKeyDocumentId || null
        : existingRow
          ? (existingRow.answer_key_document_id as string | null) ?? null
          : null;
    const effectiveMatchSummaryJson =
      answerMatchSummary !== undefined
        ? JSON.stringify(answerMatchSummary ?? {})
        : existingRow
          ? String(existingRow.answer_match_summary_json ?? '{}')
          : '{}';

    if (!existingPaperId) {
      db.prepare(
        `INSERT INTO question_banks (
          id, name, exam_name, subject_id, chapter_id, year, language,
          total_questions_expected, source_document_id, answer_key_document_id,
          detected_subjects_json, answer_match_summary_json, import_method, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?)`
      ).run(
        paperId,
        name.trim(),
        (examName ?? '').trim(),
        primarySubjectId,
        chapterId || null,
        year?.trim() || null,
        detectedLang,
        Number(totalQuestionsExpected ?? resolvedQuestions.length) || resolvedQuestions.length,
        effectiveSourceDocId,
        effectiveAkDocId,
        effectiveMatchSummaryJson,
        importMethod || 'pdf_text',
        paperStatus,
        now,
        now
      );
    } else {
      db.prepare(
        `UPDATE question_banks SET
          name = ?, exam_name = ?, subject_id = ?, chapter_id = ?, year = ?, language = ?,
          total_questions_expected = ?, source_document_id = ?, answer_key_document_id = ?,
          answer_match_summary_json = ?, status = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        name.trim(),
        examName !== undefined ? examName.trim() : String(existingRow?.exam_name ?? ''),
        primarySubjectId,
        chapterId !== undefined ? chapterId || null : (existingRow?.chapter_id as string | null) ?? null,
        year !== undefined ? year?.trim() || null : (existingRow?.year as string | null) ?? null,
        detectedLang,
        Number(totalQuestionsExpected ?? resolvedQuestions.length) || resolvedQuestions.length,
        effectiveSourceDocId,
        effectiveAkDocId,
        effectiveMatchSummaryJson,
        paperStatus,
        now,
        paperId
      );
    }

    const existingQuestions = existingPaperId
      ? (db.prepare('SELECT id FROM questions WHERE source_paper_id = ?').all(paperId) as Array<{ id: string }>)
      : [];
    const existingQIdSet = new Set(existingQuestions.map((r) => r.id));
    const keptQIds = new Set<string>();
    const savedQuestionIds: string[] = [];
    const touchedUnverifiedIds: string[] = [];

    const insertQ = db.prepare(
      `INSERT INTO questions (
        id, question_number, original_text, english_translation,
        option_a, option_b, option_c, option_d,
        option_a_en, option_b_en, option_c_en, option_d_en,
        correct_answer, explanation, subject_id, chapter_id, source_paper_id,
        section_label, language, classification_confidence, classification_status,
        difficulty, verification_status, answer_status, flagged_issues_json,
        raw_source_text, page_number, extraction_provider, extraction_status,
        normalized_hash, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const updateQ = db.prepare(
      `UPDATE questions SET
        question_number = ?, original_text = ?, english_translation = ?,
        option_a = ?, option_b = ?, option_c = ?, option_d = ?,
        correct_answer = ?, explanation = ?, subject_id = ?, chapter_id = ?,
        section_label = ?, language = ?, classification_confidence = ?, classification_status = ?,
        difficulty = ?, verification_status = ?, answer_status = ?, flagged_issues_json = ?,
        raw_source_text = ?, page_number = ?, extraction_provider = ?, extraction_status = ?,
        normalized_hash = ?, updated_at = ?
       WHERE id = ? AND source_paper_id = ?`
    );

    const savedMappings: Array<{
      questionNumber: number;
      matchedQuestionId: string;
      answer: 'A' | 'B' | 'C' | 'D' | null;
      rawAnswer: string;
      status: 'unmatched' | 'pending_review' | 'verified';
      conflictNote: string | null;
    }> = [];

    for (const q of resolvedQuestions) {
      const canUpdate = Boolean(q.id && existingQIdSet.has(q.id));
      const qId = canUpdate ? q.id! : genId('q');
      keptQIds.add(qId);
      savedQuestionIds.push(qId);

      if (q.vStatus !== 'verified' || q.ansStatus !== 'verified' || !q.validAns) {
        touchedUnverifiedIds.push(qId);
      }

      const computedExStatus =
        q.extractionStatus === 'extracted' ||
        q.extractionStatus === 'needs_review' ||
        q.extractionStatus === 'incomplete' ||
        q.extractionStatus === 'duplicate'
          ? q.extractionStatus
          : computeExtractionStatus({
              originalText: q.originalText ?? '',
              optionA: q.optionA ?? '',
              optionB: q.optionB ?? '',
              optionC: q.optionC ?? '',
              optionD: q.optionD ?? '',
              flaggedIssues: q.flaggedIssues ?? [],
            });
      const qProvider =
        q.extractionProvider ||
        (importMethod === 'paste_text' ? 'paste' : importMethod?.includes('ocr') ? 'tesseract' : 'pdfjs');
      const qPageNum = typeof q.pageNumber === 'number' && q.pageNumber > 0 ? Math.round(q.pageNumber) : null;
      const qRawSource = String(q.rawSourceText ?? '').trim();

      if (canUpdate) {
        updateQ.run(
          q.questionNumber,
          (q.originalText ?? '').trim(),
          q.englishTranslation?.trim() || null,
          (q.optionA ?? '').trim(),
          (q.optionB ?? '').trim(),
          (q.optionC ?? '').trim(),
          (q.optionD ?? '').trim(),
          q.validAns,
          q.explanation?.trim() || null,
          q.resolvedSubjectId,
          q.resolvedChapterId,
          q.sectionLabel?.trim() || null,
          q.resolvedLanguage,
          typeof q.classificationConfidence === 'number' ? q.classificationConfidence : null,
          q.cStatus,
          q.difficulty?.trim() || null,
          q.vStatus,
          q.ansStatus,
          JSON.stringify(q.flaggedIssues ?? []),
          qRawSource,
          qPageNum,
          qProvider,
          computedExStatus,
          normalizeQuestionHash(q.originalText ?? ''),
          now,
          qId,
          paperId
        );
      } else {
        insertQ.run(
          qId,
          q.questionNumber,
          (q.originalText ?? '').trim(),
          q.englishTranslation?.trim() || null,
          (q.optionA ?? '').trim(),
          (q.optionB ?? '').trim(),
          (q.optionC ?? '').trim(),
          (q.optionD ?? '').trim(),
          null,
          null,
          null,
          null,
          q.validAns,
          q.explanation?.trim() || null,
          q.resolvedSubjectId,
          q.resolvedChapterId,
          paperId,
          q.sectionLabel?.trim() || null,
          q.resolvedLanguage,
          typeof q.classificationConfidence === 'number' ? q.classificationConfidence : null,
          q.cStatus,
          q.difficulty?.trim() || null,
          q.vStatus,
          q.ansStatus,
          JSON.stringify(q.flaggedIssues ?? []),
          qRawSource,
          qPageNum,
          qProvider,
          computedExStatus,
          normalizeQuestionHash(q.originalText ?? ''),
          now,
          now
        );
      }

      const rawMap = mappingByQNum.get(q.questionNumber);
      savedMappings.push({
        questionNumber: q.questionNumber,
        matchedQuestionId: qId,
        answer: q.validAns,
        rawAnswer: rawMap?.rawAnswer ?? (q.validAns ?? ''),
        status: q.ansStatus,
        conflictNote: rawMap?.conflictNote ?? null,
      });
    }

    // Delete removed questions when editing an existing draft
    if (existingPaperId) {
      const removedIds = Array.from(existingQIdSet).filter((id) => !keptQIds.has(id));
      if (removedIds.length > 0) {
        const placeholders = removedIds.map(() => '?').join(',');
        db.prepare(`DELETE FROM questions WHERE id IN (${placeholders})`).run(...removedIds);
        pruneDeletedQuestionsFromQuizzes(removedIds, now);
      }
      if (touchedUnverifiedIds.length > 0) {
        syncPublishedQuizzesForQuestions(touchedUnverifiedIds, now);
      }
    }

    // Persist answer key audit record if answer key was supplied or updated
    if (
      (answerKeyMappings && answerKeyMappings.length > 0) ||
      (answerKeyRawInput && answerKeyRawInput.trim()) ||
      answerKeyDocumentId
    ) {
      db.prepare(
        'INSERT INTO answer_keys (id, paper_id, document_id, raw_input, mappings_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(
        genId('ak'),
        paperId,
        effectiveAkDocId,
        answerKeyRawInput ?? '',
        JSON.stringify(savedMappings),
        now
      );
    }

    const detectedSubjects = refreshPaperSummary(paperId, now);

    let publishedQuizId: string | null = null;
    if (publishQuiz) {
      const prefsRow = db.prepare('SELECT value_json FROM settings WHERE key = ?').get('app_preferences') as
        | { value_json: string }
        | undefined;
      const prefs = prefsRow ? (JSON.parse(prefsRow.value_json) as Record<string, unknown>) : {};
      const defaultPos = Number(prefs.defaultPositiveMarks ?? 1);
      const defaultNeg = Number(prefs.defaultNegativeMarks ?? 0.25);
      const defaultDur = Math.max(5, Math.min(180, Math.ceil(savedQuestionIds.length * 1.2)));

      const existingQuiz = db
        .prepare('SELECT id FROM quizzes WHERE paper_id = ? ORDER BY updated_at DESC LIMIT 1')
        .get(paperId) as { id: string } | undefined;

      const qzTitle = quizConfig?.title?.trim() || name.trim();
      const qzDesc =
        quizConfig?.description?.trim() ||
        `Published question paper (${savedQuestionIds.length} verified questions).`;
      const qzDur = Number(quizConfig?.durationMinutes ?? defaultDur) || defaultDur;
      const qzPos = typeof quizConfig?.positiveMarks === 'number' ? quizConfig.positiveMarks : defaultPos;
      const qzNeg = typeof quizConfig?.negativeMarks === 'number' ? quizConfig.negativeMarks : defaultNeg;
      const qzOrder = quizConfig?.orderMode === 'random' ? 'random' : 'sequential';
      const qzMode = quizConfig?.mode === 'practice' ? 'practice' : 'exam';

      if (existingQuiz) {
        db.prepare(
          `UPDATE quizzes SET
            title = ?, description = ?, subject_id = ?, question_ids_json = ?,
            duration_minutes = ?, positive_marks = ?, negative_marks = ?,
            order_mode = ?, mode = ?, published = 1, updated_at = ?
           WHERE id = ?`
        ).run(
          qzTitle,
          qzDesc,
          primarySubjectId,
          JSON.stringify(savedQuestionIds),
          qzDur,
          qzPos,
          qzNeg,
          qzOrder,
          qzMode,
          now,
          existingQuiz.id
        );
        publishedQuizId = existingQuiz.id;
      } else {
        const newQuizId = genId('quiz');
        const categoryType = importMethod === 'manual' ? 'practice_set' : 'previous_year';
        db.prepare(
          `INSERT INTO quizzes (
            id, title, description, category_type, subject_id, chapter_id, paper_id,
            question_ids_json, duration_minutes, positive_marks, negative_marks,
            order_mode, mode, difficulty, published, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?)`
        ).run(
          newQuizId,
          qzTitle,
          qzDesc,
          categoryType,
          primarySubjectId,
          paperId,
          JSON.stringify(savedQuestionIds),
          qzDur,
          qzPos,
          qzNeg,
          qzOrder,
          qzMode,
          now,
          now
        );
        publishedQuizId = newQuizId;
      }
    }

    db.exec('COMMIT');
    return {
      statusCode: existingPaperId ? 200 : 201,
      data: {
        paperId,
        importedCount: savedQuestionIds.length,
        detectedSubjects,
        status: paperStatus,
        publishedQuizId,
      },
    };
  } catch (err) {
    db.exec('ROLLBACK');
    return {
      statusCode: 500,
      error: err instanceof Error ? err.message : 'Failed to save question paper.',
    };
  }
}

api.post('/papers/import', (req, res) => {
  const result = upsertPaperWorkflow(null, req.body as UnifiedPaperPayload);
  if ('error' in result) {
    res.status(result.statusCode).json({ error: result.error });
    return;
  }
  res.status(result.statusCode).json(result.data);
});

api.put('/papers/:id/workflow', (req, res) => {
  const result = upsertPaperWorkflow(req.params.id, req.body as UnifiedPaperPayload);
  if ('error' in result) {
    res.status(result.statusCode).json({ error: result.error });
    return;
  }
  res.status(result.statusCode).json(result.data);
});

function pruneDeletedQuestionsFromQuizzes(deletedIds: string[], now: string): void {
  if (deletedIds.length === 0) return;
  const delSet = new Set(deletedIds);
  const quizRows = db.prepare('SELECT id, question_ids_json, published FROM quizzes').all() as Array<{
    id: string;
    question_ids_json: string;
    published: number;
  }>;
  const upd = db.prepare('UPDATE quizzes SET question_ids_json = ?, published = ?, updated_at = ? WHERE id = ?');
  for (const qz of quizRows) {
    let qIds: string[] = [];
    try {
      qIds = JSON.parse(String(qz.question_ids_json || '[]')) as string[];
    } catch {
      qIds = [];
    }
    const filtered = qIds.filter((id) => !delSet.has(id));
    if (filtered.length !== qIds.length) {
      const nextPublished = filtered.length === 0 ? 0 : qz.published;
      upd.run(JSON.stringify(filtered), nextPublished, now, qz.id);
    }
  }
}

function syncPublishedQuizzesForQuestions(changedQuestionIds: string[], now: string): void {
  if (changedQuestionIds.length === 0) return;
  const changedSet = new Set(changedQuestionIds);
  const publishedQuizzes = db
    .prepare('SELECT id, question_ids_json FROM quizzes WHERE published = 1')
    .all() as Array<{ id: string; question_ids_json: string }>;
  const unpublishStmt = db.prepare('UPDATE quizzes SET published = 0, updated_at = ? WHERE id = ?');
  for (const qz of publishedQuizzes) {
    let qIds: string[] = [];
    try {
      qIds = JSON.parse(String(qz.question_ids_json || '[]')) as string[];
    } catch {
      qIds = [];
    }
    if (!qIds.some((id) => changedSet.has(id))) continue;
    const { verifiedReady } = computeQuizReadiness(qIds);
    if (!verifiedReady) {
      unpublishStmt.run(now, qz.id);
    }
  }
}

api.delete('/papers/:id', (req, res) => {
  const { id } = req.params;
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    const qRows = db.prepare('SELECT id FROM questions WHERE source_paper_id = ?').all(id) as Array<{ id: string }>;
    const deletedIds = qRows.map((r) => r.id);
    db.prepare('DELETE FROM question_banks WHERE id = ?').run(id);
    pruneDeletedQuestionsFromQuizzes(deletedIds, now);
    db.exec('COMMIT');
    res.json({ ok: true });
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete paper.' });
  }
});

function mapQuestionRow(r: Record<string, unknown>) {
  let issues: string[] = [];
  try {
    issues = JSON.parse(String(r.flagged_issues_json || '[]')) as string[];
  } catch {
    issues = [];
  }
  return {
    id: r.id,
    questionNumber: Number(r.question_number),
    originalText: r.original_text,
    englishTranslation: r.english_translation ?? null,
    optionA: r.option_a,
    optionB: r.option_b,
    optionC: r.option_c,
    optionD: r.option_d,
    optionAEn: r.option_a_en ?? null,
    optionBEn: r.option_b_en ?? null,
    optionCEn: r.option_c_en ?? null,
    optionDEn: r.option_d_en ?? null,
    correctAnswer: r.correct_answer ?? null,
    explanation: r.explanation ?? null,
    subjectId: r.subject_id,
    subjectName: r.subject_name ?? 'Unclassified',
    chapterId: r.chapter_id ?? null,
    chapterName: r.chapter_name ?? null,
    sourcePaperId: r.source_paper_id,
    sourcePaperName: r.paper_name ?? '',
    examName: r.exam_name ? String(r.exam_name) : '',
    sectionLabel: r.section_label ?? null,
    language: r.language ?? 'English',
    classificationConfidence:
      r.classification_confidence !== null && r.classification_confidence !== undefined
        ? Number(r.classification_confidence)
        : null,
    classificationStatus: r.classification_status ?? 'manual',
    difficulty: r.difficulty ?? null,
    verificationStatus: r.verification_status,
    answerStatus: r.answer_status,
    flaggedIssues: issues,
    rawSourceText: String(r.raw_source_text ?? ''),
    pageNumber: r.page_number !== null && r.page_number !== undefined ? Number(r.page_number) : null,
    extractionProvider: String(r.extraction_provider ?? 'pdfjs'),
    extractionStatus: String(r.extraction_status ?? 'extracted'),
    sourceType: String(r.source_type ?? 'upload'),
    googleDocId: r.google_doc_id ? String(r.google_doc_id) : null,
    googleDocFingerprint: r.google_doc_fingerprint ? String(r.google_doc_fingerprint) : null,
    googleSourceId: r.google_source_id ? String(r.google_source_id) : null,
    manuallyEdited: Boolean(r.manually_edited),
    syncStatus: String(r.sync_status ?? 'local'),
    lastSyncedAt: r.last_synced_at ? String(r.last_synced_at) : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

api.get('/questions', (req, res) => {
  const { subjectId, chapterId, paperId, verificationStatus, answerStatus, language, search } = req.query as Record<
    string,
    string | undefined
  >;

  const where: string[] = [];
  const params: Array<string> = [];

  if (subjectId) {
    where.push('q.subject_id = ?');
    params.push(subjectId);
  }
  if (chapterId) {
    if (chapterId === '__unclassified__') {
      where.push('q.chapter_id IS NULL');
    } else {
      where.push('q.chapter_id = ?');
      params.push(chapterId);
    }
  }
  if (paperId) {
    where.push('q.source_paper_id = ?');
    params.push(paperId);
  }
  if (verificationStatus) {
    where.push('q.verification_status = ?');
    params.push(verificationStatus);
  }
  if (answerStatus) {
    where.push('q.answer_status = ?');
    params.push(answerStatus);
  }
  if (language) {
    where.push('q.language = ?');
    params.push(language);
  }
  if (search?.trim()) {
    where.push('(q.original_text LIKE ? OR q.english_translation LIKE ? OR q.option_a LIKE ? OR q.option_b LIKE ? OR q.section_label LIKE ?)');
    const term = `%${search.trim()}%`;
    params.push(term, term, term, term, term);
  }

  const sql = `
    SELECT q.*, s.name as subject_name, c.name as chapter_name, b.name as paper_name, b.exam_name as exam_name
    FROM questions q
    LEFT JOIN subjects s ON q.subject_id = s.id
    LEFT JOIN chapters c ON q.chapter_id = c.id
    LEFT JOIN question_banks b ON q.source_paper_id = b.id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY b.created_at DESC, q.question_number ASC
    LIMIT 1000
  `;

  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  res.json(rows.map(mapQuestionRow));
});

api.post('/questions', (req, res) => {
  const b = req.body as Record<string, unknown>;
  const subjectId = String(b.subjectId ?? '');
  const sourcePaperId = String(b.sourcePaperId ?? '');
  const originalText = String(b.originalText ?? '').trim();
  if (!subjectId || !sourcePaperId || !originalText) {
    res.status(400).json({ error: 'subjectId, sourcePaperId, and originalText are required.' });
    return;
  }
  const id = genId('q');
  const now = new Date().toISOString();
  const correctAnswer =
    b.correctAnswer === 'A' || b.correctAnswer === 'B' || b.correctAnswer === 'C' || b.correctAnswer === 'D'
      ? b.correctAnswer
      : null;

  db.prepare(
    `INSERT INTO questions (
      id, question_number, original_text, english_translation,
      option_a, option_b, option_c, option_d,
      option_a_en, option_b_en, option_c_en, option_d_en,
      correct_answer, explanation, subject_id, chapter_id, source_paper_id,
      difficulty, verification_status, answer_status, flagged_issues_json,
      normalized_hash, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    Number(b.questionNumber ?? 1),
    originalText,
    b.englishTranslation ? String(b.englishTranslation).trim() : null,
    String(b.optionA ?? '').trim(),
    String(b.optionB ?? '').trim(),
    String(b.optionC ?? '').trim(),
    String(b.optionD ?? '').trim(),
    b.optionAEn ? String(b.optionAEn).trim() : null,
    b.optionBEn ? String(b.optionBEn).trim() : null,
    b.optionCEn ? String(b.optionCEn).trim() : null,
    b.optionDEn ? String(b.optionDEn).trim() : null,
    correctAnswer,
    b.explanation ? String(b.explanation).trim() : null,
    subjectId,
    b.chapterId ? String(b.chapterId) : null,
    sourcePaperId,
    b.difficulty ? String(b.difficulty) : null,
    b.verificationStatus === 'verified' ? 'verified' : 'pending',
    correctAnswer && b.answerStatus === 'verified' ? 'verified' : correctAnswer ? 'pending_review' : 'unmatched',
    '[]',
    normalizeQuestionHash(originalText),
    now,
    now
  );
  res.status(201).json({ id });
});

api.patch('/questions/:id', (req, res) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM questions WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Question not found.' });
    return;
  }

  const b = req.body as Record<string, unknown>;
  const now = new Date().toISOString();
  const nextOrig = typeof b.originalText === 'string' ? b.originalText.trim() : String(existing.original_text);
  const nextAns =
    b.correctAnswer === null
      ? null
      : b.correctAnswer === 'A' || b.correctAnswer === 'B' || b.correctAnswer === 'C' || b.correctAnswer === 'D'
        ? b.correctAnswer
        : existing.correct_answer;

  const nextVerStatus =
    b.verificationStatus === 'verified' || b.verificationStatus === 'needs_review' || b.verificationStatus === 'pending'
      ? b.verificationStatus
      : existing.verification_status;

  const nextAnsStatus =
    b.answerStatus === 'verified' || b.answerStatus === 'pending_review' || b.answerStatus === 'unmatched'
      ? b.answerStatus
      : nextAns === null
        ? 'unmatched'
        : existing.answer_status;

  const nextSubjectId = typeof b.subjectId === 'string' ? b.subjectId : String(existing.subject_id ?? '');
  const nextChapterId =
    b.chapterId !== undefined
      ? b.chapterId
        ? String(b.chapterId)
        : null
      : (existing.chapter_id as string | null) ?? null;
  const nextClassificationStatus =
    nextSubjectId === UNCLASSIFIED_SUBJECT_ID
      ? 'unclassified'
      : typeof b.subjectId === 'string' || b.chapterId !== undefined
        ? 'manual'
        : String(existing.classification_status ?? 'manual');

  const nextManuallyEdited =
    typeof b.manuallyEdited === 'boolean'
      ? b.manuallyEdited
        ? 1
        : 0
      : existing.source_type === 'google_docs' || existing.google_doc_id
        ? 1
        : Number(existing.manually_edited ?? 0);

  db.prepare(
    `UPDATE questions SET
      question_number = ?, original_text = ?, english_translation = ?,
      option_a = ?, option_b = ?, option_c = ?, option_d = ?,
      option_a_en = ?, option_b_en = ?, option_c_en = ?, option_d_en = ?,
      correct_answer = ?, explanation = ?, subject_id = ?, chapter_id = ?,
      section_label = ?, language = ?, classification_status = ?,
      difficulty = ?, verification_status = ?, answer_status = ?,
      flagged_issues_json = ?, normalized_hash = ?, manually_edited = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    typeof b.questionNumber === 'number' ? b.questionNumber : Number(existing.question_number),
    nextOrig,
    b.englishTranslation !== undefined
      ? b.englishTranslation
        ? String(b.englishTranslation).trim()
        : null
      : (existing.english_translation as string | null) ?? null,
    typeof b.optionA === 'string' ? b.optionA.trim() : String(existing.option_a ?? ''),
    typeof b.optionB === 'string' ? b.optionB.trim() : String(existing.option_b ?? ''),
    typeof b.optionC === 'string' ? b.optionC.trim() : String(existing.option_c ?? ''),
    typeof b.optionD === 'string' ? b.optionD.trim() : String(existing.option_d ?? ''),
    b.optionAEn !== undefined
      ? b.optionAEn
        ? String(b.optionAEn).trim()
        : null
      : (existing.option_a_en as string | null) ?? null,
    b.optionBEn !== undefined
      ? b.optionBEn
        ? String(b.optionBEn).trim()
        : null
      : (existing.option_b_en as string | null) ?? null,
    b.optionCEn !== undefined
      ? b.optionCEn
        ? String(b.optionCEn).trim()
        : null
      : (existing.option_c_en as string | null) ?? null,
    b.optionDEn !== undefined
      ? b.optionDEn
        ? String(b.optionDEn).trim()
        : null
      : (existing.option_d_en as string | null) ?? null,
    (nextAns as string | null) ?? null,
    b.explanation !== undefined
      ? b.explanation
        ? String(b.explanation).trim()
        : null
      : (existing.explanation as string | null) ?? null,
    nextSubjectId,
    nextChapterId,
    b.sectionLabel !== undefined
      ? b.sectionLabel
        ? String(b.sectionLabel).trim()
        : null
      : (existing.section_label as string | null) ?? null,
    typeof b.language === 'string' && b.language.trim() ? b.language.trim() : String(existing.language ?? 'English'),
    nextClassificationStatus,
    b.difficulty !== undefined
      ? b.difficulty
        ? String(b.difficulty)
        : null
      : (existing.difficulty as string | null) ?? null,
    String(nextVerStatus),
    String(nextAnsStatus),
    Array.isArray(b.flaggedIssues) ? JSON.stringify(b.flaggedIssues) : String(existing.flagged_issues_json ?? '[]'),
    normalizeQuestionHash(nextOrig),
    nextManuallyEdited,
    now,
    id
  );

  if (existing.source_paper_id) {
    refreshPaperSummary(String(existing.source_paper_id), now);
  }

  if (nextVerStatus !== 'verified' || nextAnsStatus !== 'verified' || !nextAns) {
    syncPublishedQuizzesForQuestions([id], now);
  }

  const updated = db
    .prepare(
      `SELECT q.*, s.name as subject_name, c.name as chapter_name, b.name as paper_name
       FROM questions q
       LEFT JOIN subjects s ON q.subject_id = s.id
       LEFT JOIN chapters c ON q.chapter_id = c.id
       LEFT JOIN question_banks b ON q.source_paper_id = b.id
       WHERE q.id = ?`
    )
    .get(id) as Record<string, unknown>;

  res.json(mapQuestionRow(updated));
});

api.delete('/questions/:id', (req, res) => {
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM questions WHERE id = ?').run(req.params.id);
    pruneDeletedQuestionsFromQuizzes([req.params.id], now);
    db.exec('COMMIT');
    res.json({ ok: true });
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete question.' });
  }
});

api.post('/questions/bulk-delete', (req, res) => {
  const { ids } = req.body as { ids?: string[] };
  if (!Array.isArray(ids) || ids.length === 0) {
    res.status(400).json({ error: 'No question IDs provided.' });
    return;
  }
  const cleanIds = ids.map(String);
  const now = new Date().toISOString();
  const placeholders = cleanIds.map(() => '?').join(',');
  db.exec('BEGIN');
  try {
    db.prepare(`DELETE FROM questions WHERE id IN (${placeholders})`).run(...cleanIds);
    pruneDeletedQuestionsFromQuizzes(cleanIds, now);
    db.exec('COMMIT');
    res.json({ ok: true, deletedCount: cleanIds.length });
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to bulk delete questions.' });
  }
});

api.post('/questions/bulk-verify', (req, res) => {
  const { ids } = req.body as { ids?: string[] };
  if (!Array.isArray(ids) || ids.length === 0) {
    res.status(400).json({ error: 'No question IDs provided.' });
    return;
  }
  const now = new Date().toISOString();
  const placeholders = ids.map(() => '?').join(',');
  db.prepare(
    `UPDATE questions SET verification_status = 'verified', flagged_issues_json = '[]', updated_at = ?
     WHERE id IN (${placeholders}) AND original_text != '' AND option_a != '' AND option_b != '' AND option_c != '' AND option_d != ''`
  ).run(now, ...ids);
  res.json({ ok: true });
});

api.post('/questions/bulk-assign-subject', (req, res) => {
  const { ids, subjectId, chapterId } = req.body as {
    ids?: string[];
    subjectId?: string;
    chapterId?: string | null;
  };
  if (!Array.isArray(ids) || ids.length === 0 || !subjectId) {
    res.status(400).json({ error: 'Question IDs and target subjectId are required.' });
    return;
  }
  const subj = db.prepare('SELECT id FROM subjects WHERE id = ?').get(subjectId);
  if (!subj) {
    res.status(404).json({ error: 'Target subject not found.' });
    return;
  }
  const cleanIds = ids.map(String);
  const now = new Date().toISOString();
  const placeholders = cleanIds.map(() => '?').join(',');
  const cStatus = subjectId === UNCLASSIFIED_SUBJECT_ID ? 'unclassified' : 'manual';

  db.exec('BEGIN');
  try {
    const affectedPapers = db
      .prepare(`SELECT DISTINCT source_paper_id FROM questions WHERE id IN (${placeholders})`)
      .all(...cleanIds) as Array<{ source_paper_id: string }>;

    db.prepare(
      `UPDATE questions SET subject_id = ?, chapter_id = ?, classification_status = ?, updated_at = ?
       WHERE id IN (${placeholders})`
    ).run(subjectId, chapterId || null, cStatus, now, ...cleanIds);

    for (const p of affectedPapers) {
      refreshPaperSummary(p.source_paper_id, now);
    }

    db.exec('COMMIT');
    res.json({ ok: true, updatedCount: cleanIds.length });
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to assign subject.' });
  }
});

api.get('/questions/export', (req, res) => {
  const format = req.query.format === 'csv' ? 'csv' : 'json';
  const paperId = typeof req.query.paperId === 'string' ? req.query.paperId : null;
  const rows = (
    paperId
      ? db
          .prepare(
            `SELECT q.*, s.name as subject_name, c.name as chapter_name, b.name as paper_name
             FROM questions q LEFT JOIN subjects s ON q.subject_id = s.id
             LEFT JOIN chapters c ON q.chapter_id = c.id LEFT JOIN question_banks b ON q.source_paper_id = b.id
             WHERE q.source_paper_id = ? ORDER BY q.question_number ASC`
          )
          .all(paperId)
      : db
          .prepare(
            `SELECT q.*, s.name as subject_name, c.name as chapter_name, b.name as paper_name
             FROM questions q LEFT JOIN subjects s ON q.subject_id = s.id
             LEFT JOIN chapters c ON q.chapter_id = c.id LEFT JOIN question_banks b ON q.source_paper_id = b.id
             ORDER BY b.created_at DESC, q.question_number ASC`
          )
          .all()
  ) as Array<Record<string, unknown>>;

  const mapped = rows.map(mapQuestionRow);
  if (format === 'csv') {
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const headers = [
      'ID',
      'QNo',
      'Paper',
      'Subject',
      'Chapter',
      'OriginalText',
      'EnglishTranslation',
      'OptionA',
      'OptionB',
      'OptionC',
      'OptionD',
      'CorrectAnswer',
      'VerificationStatus',
      'AnswerStatus',
    ];
    const lines = [
      headers.join(','),
      ...mapped.map((q) =>
        [
          esc(q.id),
          q.questionNumber,
          esc(q.sourcePaperName),
          esc(q.subjectName),
          esc(q.chapterName),
          esc(q.originalText),
          esc(q.englishTranslation),
          esc(q.optionA),
          esc(q.optionB),
          esc(q.optionC),
          esc(q.optionD),
          esc(q.correctAnswer),
          esc(q.verificationStatus),
          esc(q.answerStatus),
        ].join(',')
      ),
    ];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="myquiz_questions.csv"');
    res.send(lines.join('\n'));
    return;
  }

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="myquiz_questions.json"');
  res.send(JSON.stringify(mapped, null, 2));
});

// Answer Keys & Matching
api.get('/answer-keys', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT ak.*, b.name as paper_name FROM answer_keys ak
       LEFT JOIN question_banks b ON ak.paper_id = b.id ORDER BY ak.created_at DESC LIMIT 50`
    )
    .all() as Array<Record<string, unknown>>;

  res.json(
    rows.map((r) => ({
      id: r.id,
      paperId: r.paper_id,
      paperName: r.paper_name ?? '',
      documentId: r.document_id ?? null,
      rawInput: r.raw_input,
      mappings: JSON.parse(String(r.mappings_json || '[]')),
      createdAt: r.created_at,
    }))
  );
});

api.post('/answer-keys/match', (req, res) => {
  const { paperId, parsedItems } = req.body as { paperId?: string; parsedItems?: ParsedAnswerItem[] };
  if (!paperId || !Array.isArray(parsedItems)) {
    res.status(400).json({ error: 'paperId and parsedItems are required.' });
    return;
  }

  const paperQuestions = db
    .prepare('SELECT id, question_number, original_text, correct_answer, answer_status FROM questions WHERE source_paper_id = ? ORDER BY question_number ASC')
    .all(paperId) as Array<{
    id: string;
    question_number: number;
    original_text: string;
    correct_answer: string | null;
    answer_status: string;
  }>;

  const qByNum = new Map<number, (typeof paperQuestions)[number]>();
  for (const q of paperQuestions) {
    qByNum.set(q.question_number, q);
  }

  const keyByNum = new Map<number, ParsedAnswerItem>();
  for (const item of parsedItems) {
    keyByNum.set(item.questionNumber, item);
  }

  const allNums = new Set<number>([...qByNum.keys(), ...keyByNum.keys()]);
  const sorted = Array.from(allNums).sort((a, b) => a - b);

  const table = sorted.map((num) => {
    const q = qByNum.get(num) ?? null;
    const k = keyByNum.get(num) ?? null;

    let status: 'unmatched' | 'pending_review' | 'verified' = 'unmatched';
    let conflictNote = k?.conflictNote ?? null;

    if (q && k) {
      if (k.answer && !k.conflictNote) {
        status = 'pending_review';
      } else {
        status = 'pending_review';
        if (!k.answer && !conflictNote) conflictNote = 'Answer could not be parsed cleanly.';
      }
    } else if (q && !k) {
      status = 'unmatched';
      conflictNote = 'Missing answer in uploaded answer key.';
    } else if (!q && k) {
      status = 'unmatched';
      conflictNote = `No question Q${num} exists in the selected paper.`;
    }

    return {
      questionNumber: num,
      matchedQuestionId: q?.id ?? null,
      questionPreview: q ? q.original_text.slice(0, 120) : null,
      answer: k?.answer ?? (q?.correct_answer as 'A' | 'B' | 'C' | 'D' | null) ?? null,
      rawAnswer: k?.rawAnswer ?? '',
      status,
      conflictNote,
    };
  });

  res.json({ rows: table });
});

api.post('/answer-keys/apply', (req, res) => {
  const { paperId, documentId, rawInput, mappings } = req.body as {
    paperId?: string;
    documentId?: string | null;
    rawInput?: string;
    mappings?: Array<{
      questionNumber: number;
      matchedQuestionId: string | null;
      answer: 'A' | 'B' | 'C' | 'D' | null;
      rawAnswer: string;
      status: 'unmatched' | 'pending_review' | 'verified';
      conflictNote: string | null;
    }>;
  };

  if (!paperId || !Array.isArray(mappings)) {
    res.status(400).json({ error: 'paperId and mappings are required.' });
    return;
  }

  const akId = genId('ak');
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    db.prepare(
      'INSERT INTO answer_keys (id, paper_id, document_id, raw_input, mappings_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(akId, paperId, documentId || null, rawInput ?? '', JSON.stringify(mappings), now);

    const upd = db.prepare('UPDATE questions SET correct_answer = ?, answer_status = ?, updated_at = ? WHERE id = ?');
    const touchedIds: string[] = [];
    for (const row of mappings) {
      if (!row.matchedQuestionId) continue;
      const validAns = row.answer === 'A' || row.answer === 'B' || row.answer === 'C' || row.answer === 'D' ? row.answer : null;
      const nextStatus = validAns ? (row.status === 'verified' ? 'verified' : 'pending_review') : 'unmatched';
      upd.run(validAns, nextStatus, now, row.matchedQuestionId);
      if (nextStatus !== 'verified') {
        touchedIds.push(row.matchedQuestionId);
      }
    }

    if (documentId) {
      db.prepare('UPDATE question_banks SET answer_key_document_id = ?, updated_at = ? WHERE id = ?').run(
        documentId,
        now,
        paperId
      );
    }

    syncPublishedQuizzesForQuestions(touchedIds, now);
    db.exec('COMMIT');
    res.status(201).json({ id: akId, appliedCount: mappings.filter((m) => m.matchedQuestionId).length });
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to apply answer key.' });
  }
});

// Quizzes & Quiz Engine
function computeQuizReadiness(questionIds: string[]) {
  if (questionIds.length === 0) return { verifiedReady: false, unverifiedCount: 0 };
  const placeholders = questionIds.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT id, verification_status, answer_status, correct_answer FROM questions WHERE id IN (${placeholders})`)
    .all(...questionIds) as Array<{
    id: string;
    verification_status: string;
    answer_status: string;
    correct_answer: string | null;
  }>;

  const foundMap = new Map(rows.map((r) => [r.id, r]));
  let unverifiedCount = 0;
  for (const id of questionIds) {
    const q = foundMap.get(id);
    if (!q || q.verification_status !== 'verified' || q.answer_status !== 'verified' || !q.correct_answer) {
      unverifiedCount++;
    }
  }
  return { verifiedReady: unverifiedCount === 0 && questionIds.length > 0, unverifiedCount };
}

api.get('/quizzes', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT qz.*, s.name as subject_name, c.name as chapter_name, b.name as paper_name,
        (SELECT COUNT(*) FROM attempts a WHERE a.quiz_id = qz.id AND a.locked = 1) as attempt_count,
        (SELECT a.accuracy_pct FROM attempts a WHERE a.quiz_id = qz.id AND a.locked = 1 ORDER BY a.submitted_at DESC LIMIT 1) as last_score_pct
       FROM quizzes qz
       LEFT JOIN subjects s ON qz.subject_id = s.id
       LEFT JOIN chapters c ON qz.chapter_id = c.id
       LEFT JOIN question_banks b ON qz.paper_id = b.id
       ORDER BY qz.created_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  res.json(
    rows.map((r) => {
      const qIds = JSON.parse(String(r.question_ids_json || '[]')) as string[];
      const { verifiedReady, unverifiedCount } = computeQuizReadiness(qIds);
      let detectedSubjects: string[] = [];
      if (qIds.length > 0) {
        const placeholders = qIds.map(() => '?').join(',');
        const subjRows = db
          .prepare(
            `SELECT COALESCE(s.name, 'Unclassified') as name, COUNT(*) as cnt
             FROM questions q LEFT JOIN subjects s ON q.subject_id = s.id
             WHERE q.id IN (${placeholders})
             GROUP BY s.name
             ORDER BY CASE WHEN s.name = 'Unclassified' THEN 1 ELSE 0 END, cnt DESC, s.name ASC`
          )
          .all(...qIds) as Array<{ name: string; cnt: number }>;
        detectedSubjects = subjRows.map((s) => s.name);
        if (detectedSubjects.length > 1) {
          detectedSubjects = detectedSubjects.filter((n) => n !== 'Unclassified');
        }
      }
      const positiveMarks = Number(r.positive_marks ?? 1);
      return {
        id: r.id,
        title: r.title,
        description: r.description,
        categoryType: r.category_type,
        subjectId: r.subject_id ?? null,
        subjectName: r.subject_name ?? null,
        detectedSubjects,
        chapterId: r.chapter_id ?? null,
        chapterName: r.chapter_name ?? null,
        paperId: r.paper_id ?? null,
        paperName: r.paper_name ?? null,
        questionIds: qIds,
        questionCount: qIds.length,
        durationMinutes: Number(r.duration_minutes ?? 30),
        positiveMarks,
        negativeMarks: Number(r.negative_marks ?? 0.25),
        totalMarks: Number((qIds.length * positiveMarks).toFixed(2)),
        orderMode: r.order_mode,
        mode: r.mode,
        difficulty: r.difficulty ?? null,
        published: Boolean(r.published),
        verifiedReady,
        unverifiedCount,
        attemptCount: Number(r.attempt_count ?? 0),
        lastScorePct: r.last_score_pct !== null && r.last_score_pct !== undefined ? Number(r.last_score_pct) : null,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      };
    })
  );
});

api.post('/quizzes', (req, res) => {
  const b = req.body as Record<string, unknown>;
  const title = String(b.title ?? '').trim();
  const questionIds = Array.isArray(b.questionIds) ? b.questionIds.map(String) : [];
  if (!title || questionIds.length === 0) {
    res.status(400).json({ error: 'Quiz title and at least one question are required.' });
    return;
  }

  const wantsPublish = Boolean(b.published);
  const { verifiedReady, unverifiedCount } = computeQuizReadiness(questionIds);
  if (wantsPublish && !verifiedReady) {
    res.status(400).json({
      error: `Cannot publish quiz yet: ${unverifiedCount} question(s) still require question or answer verification.`,
    });
    return;
  }

  const id = genId('quiz');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO quizzes (
      id, title, description, category_type, subject_id, chapter_id, paper_id,
      question_ids_json, duration_minutes, positive_marks, negative_marks,
      order_mode, mode, difficulty, published, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    title,
    String(b.description ?? '').trim(),
    String(b.categoryType ?? 'practice_set'),
    b.subjectId ? String(b.subjectId) : null,
    b.chapterId ? String(b.chapterId) : null,
    b.paperId ? String(b.paperId) : null,
    JSON.stringify(questionIds),
    Number(b.durationMinutes ?? 30) || 30,
    Number(b.positiveMarks ?? 1) || 1,
    Number(b.negativeMarks ?? 0.25) || 0,
    b.orderMode === 'random' ? 'random' : 'sequential',
    b.mode === 'practice' ? 'practice' : 'exam',
    b.difficulty ? String(b.difficulty) : null,
    wantsPublish ? 1 : 0,
    now,
    now
  );

  res.status(201).json({ id, verifiedReady, unverifiedCount });
});

api.patch('/quizzes/:id', (req, res) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM quizzes WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Quiz not found.' });
    return;
  }

  const b = req.body as Record<string, unknown>;
  const qIds = Array.isArray(b.questionIds)
    ? b.questionIds.map(String)
    : (JSON.parse(String(existing.question_ids_json || '[]')) as string[]);

  const nextPublished = b.published !== undefined ? Boolean(b.published) : Boolean(existing.published);
  const { verifiedReady, unverifiedCount } = computeQuizReadiness(qIds);

  if (nextPublished && !verifiedReady) {
    res.status(400).json({
      error: `Quiz cannot be published until all ${unverifiedCount} pending/unverified question(s) and answer mappings are verified.`,
    });
    return;
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE quizzes SET
      title = ?, description = ?, duration_minutes = ?, positive_marks = ?, negative_marks = ?,
      order_mode = ?, mode = ?, question_ids_json = ?, published = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    typeof b.title === 'string' && b.title.trim() ? b.title.trim() : String(existing.title ?? ''),
    typeof b.description === 'string' ? b.description.trim() : String(existing.description ?? ''),
    typeof b.durationMinutes === 'number' ? b.durationMinutes : Number(existing.duration_minutes ?? 30),
    typeof b.positiveMarks === 'number' ? b.positiveMarks : Number(existing.positive_marks ?? 1),
    typeof b.negativeMarks === 'number' ? b.negativeMarks : Number(existing.negative_marks ?? 0.25),
    b.orderMode === 'random' || b.orderMode === 'sequential' ? b.orderMode : String(existing.order_mode ?? 'sequential'),
    b.mode === 'practice' || b.mode === 'exam' ? b.mode : String(existing.mode ?? 'exam'),
    JSON.stringify(qIds),
    nextPublished ? 1 : 0,
    now,
    id
  );

  res.json({ ok: true, verifiedReady, unverifiedCount });
});

api.delete('/quizzes/:id', (req, res) => {
  db.prepare('DELETE FROM quizzes WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// Start quiz attempt with configurable overrides
api.post('/quizzes/:id/start', (req, res) => {
  const { id } = req.params;
  const quiz = db.prepare('SELECT * FROM quizzes WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!quiz) {
    res.status(404).json({ error: 'Quiz not found.' });
    return;
  }

  const cfg = req.body as {
    questionCount?: number;
    durationMinutes?: number;
    orderMode?: 'sequential' | 'random';
    positiveMarks?: number;
    negativeMarks?: number;
    mode?: 'exam' | 'practice';
    selectedQuestionIds?: string[];
  };

  if (!quiz.published) {
    res.status(400).json({ error: 'Cannot start an unpublished quiz. Verify all questions and publish it first.' });
    return;
  }

  let pool = JSON.parse(String(quiz.question_ids_json || '[]')) as string[];
  if (Array.isArray(cfg.selectedQuestionIds) && cfg.selectedQuestionIds.length > 0) {
    const allowed = new Set(pool);
    pool = cfg.selectedQuestionIds.filter((qId) => allowed.has(qId));
  }

  const { verifiedReady, unverifiedCount } = computeQuizReadiness(pool);
  if (!verifiedReady) {
    res.status(400).json({
      error: `Cannot start quiz: ${unverifiedCount} question(s) are not fully verified.`,
    });
    return;
  }

  const orderMode = cfg.orderMode === 'random' || cfg.orderMode === 'sequential' ? cfg.orderMode : String(quiz.order_mode);
  if (orderMode === 'random') {
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
  }

  const targetCount =
    typeof cfg.questionCount === 'number' && cfg.questionCount > 0 ? Math.min(cfg.questionCount, pool.length) : pool.length;
  const orderedIds = pool.slice(0, targetCount);

  if (orderedIds.length === 0) {
    res.status(400).json({ error: 'No questions selected for this attempt.' });
    return;
  }

  const durationMinutes =
    typeof cfg.durationMinutes === 'number' && cfg.durationMinutes > 0
      ? cfg.durationMinutes
      : Number(quiz.duration_minutes ?? 30);
  const durationSeconds = Math.round(durationMinutes * 60);
  const positiveMarks = typeof cfg.positiveMarks === 'number' ? cfg.positiveMarks : Number(quiz.positive_marks ?? 1);
  const negativeMarks = typeof cfg.negativeMarks === 'number' ? cfg.negativeMarks : Number(quiz.negative_marks ?? 0.25);
  const mode = cfg.mode === 'practice' || cfg.mode === 'exam' ? cfg.mode : (quiz.mode as 'exam' | 'practice');

  const attemptId = genId('att');
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO attempts (
        id, quiz_id, quiz_title, mode, status, question_order_json,
        duration_seconds, time_remaining_seconds, positive_marks, negative_marks,
        total_questions, started_at, locked
      ) VALUES (?, ?, ?, ?, 'in_progress', ?, ?, ?, ?, ?, ?, ?, 0)`
    ).run(
      attemptId,
      id,
      String(quiz.title),
      mode,
      JSON.stringify(orderedIds),
      durationSeconds,
      durationSeconds,
      positiveMarks,
      negativeMarks,
      orderedIds.length,
      now
    );

    const insertResp = db.prepare(
      `INSERT INTO responses (id, attempt_id, question_id, selected_answer, status, time_spent_seconds, is_correct, updated_at)
       VALUES (?, ?, ?, NULL, 'not_visited', 0, NULL, ?)`
    );
    for (const qId of orderedIds) {
      insertResp.run(genId('resp'), attemptId, qId, now);
    }

    db.exec('COMMIT');
    res.status(201).json({ attemptId });
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to start quiz attempt.' });
  }
});

function mapAttemptRow(r: Record<string, unknown>) {
  return {
    id: r.id,
    quizId: r.quiz_id,
    quizTitle: r.quiz_title,
    mode: r.mode,
    status: r.status,
    questionOrder: JSON.parse(String(r.question_order_json || '[]')) as string[],
    durationSeconds: Number(r.duration_seconds),
    timeRemainingSeconds: Number(r.time_remaining_seconds),
    positiveMarks: Number(r.positive_marks),
    negativeMarks: Number(r.negative_marks),
    totalQuestions: Number(r.total_questions),
    attemptedCount: Number(r.attempted_count ?? 0),
    correctCount: Number(r.correct_count ?? 0),
    incorrectCount: Number(r.incorrect_count ?? 0),
    unattemptedCount: Number(r.unattempted_count ?? 0),
    positiveScore: Number(r.positive_score ?? 0),
    negativeScore: Number(r.negative_score ?? 0),
    finalScore: Number(r.final_score ?? 0),
    accuracyPct: Number(r.accuracy_pct ?? 0),
    totalTimeTakenSeconds: Number(r.total_time_taken_seconds ?? 0),
    startedAt: r.started_at,
    submittedAt: r.submitted_at ?? null,
    locked: Boolean(r.locked),
  };
}

api.get('/attempts', (_req, res) => {
  const rows = db.prepare('SELECT * FROM attempts ORDER BY started_at DESC LIMIT 100').all() as Array<Record<string, unknown>>;
  res.json(rows.map(mapAttemptRow));
});

function buildAttemptDetail(attemptId: string) {
  const attRow = db.prepare('SELECT * FROM attempts WHERE id = ?').get(attemptId) as Record<string, unknown> | undefined;
  if (!attRow) return null;
  const attempt = mapAttemptRow(attRow);
  const qIds = attempt.questionOrder;
  const questionsMap = new Map<string, ReturnType<typeof mapQuestionRow>>();
  if (qIds.length > 0) {
    const placeholders = qIds.map(() => '?').join(',');
    const qRows = db
      .prepare(
        `SELECT q.*, s.name as subject_name, c.name as chapter_name, b.name as paper_name
         FROM questions q
         LEFT JOIN subjects s ON q.subject_id = s.id
         LEFT JOIN chapters c ON q.chapter_id = c.id
         LEFT JOIN question_banks b ON q.source_paper_id = b.id
         WHERE q.id IN (${placeholders})`
      )
      .all(...qIds) as Array<Record<string, unknown>>;

    for (const qr of qRows) {
      const mapped = mapQuestionRow(qr);
      if (!attempt.locked && attempt.mode === 'exam') {
        mapped.correctAnswer = null;
        mapped.explanation = null;
      }
      questionsMap.set(String(qr.id), mapped);
    }
  }

  const orderedQuestions = qIds.map((id) => questionsMap.get(id)).filter((x): x is NonNullable<typeof x> => Boolean(x));
  const respRows = db.prepare('SELECT * FROM responses WHERE attempt_id = ?').all(attemptId) as Array<Record<string, unknown>>;
  const responses: Record<string, unknown> = {};
  for (const r of respRows) {
    responses[String(r.question_id)] = {
      id: r.id,
      attemptId: r.attempt_id,
      questionId: r.question_id,
      selectedAnswer: r.selected_answer ?? null,
      status: r.status,
      timeSpentSeconds: Number(r.time_spent_seconds ?? 0),
      isCorrect: r.is_correct === null || r.is_correct === undefined ? null : Boolean(r.is_correct),
      updatedAt: r.updated_at,
    };
  }

  return { attempt, questions: orderedQuestions, responses };
}

api.get('/attempts/:id', (req, res) => {
  const detail = buildAttemptDetail(req.params.id);
  if (!detail) {
    res.status(404).json({ error: 'Attempt not found.' });
    return;
  }
  res.json(detail);
});

api.put('/attempts/:id/responses/:questionId', (req, res) => {
  const { id, questionId } = req.params;
  const att = db.prepare('SELECT locked, mode FROM attempts WHERE id = ?').get(id) as
    | { locked: number; mode: string }
    | undefined;
  if (!att) {
    res.status(404).json({ error: 'Attempt not found.' });
    return;
  }
  if (att.locked) {
    res.status(403).json({ error: 'Attempt is already submitted and locked.' });
    return;
  }

  const { selectedAnswer, status, timeSpentSeconds, timeRemainingSeconds } = req.body as {
    selectedAnswer?: 'A' | 'B' | 'C' | 'D' | null;
    status?: string;
    timeSpentSeconds?: number;
    timeRemainingSeconds?: number;
  };

  const validAns =
    selectedAnswer === 'A' || selectedAnswer === 'B' || selectedAnswer === 'C' || selectedAnswer === 'D'
      ? selectedAnswer
      : null;

  const allowedStatuses = new Set(['not_visited', 'not_answered', 'answered', 'marked_review', 'answered_marked']);
  const nextStatus = status && allowedStatuses.has(status) ? status : validAns ? 'answered' : 'not_answered';
  const now = new Date().toISOString();

  let isCorrectVal: number | null = null;
  if (att.mode === 'practice' && validAns) {
    const q = db.prepare('SELECT correct_answer FROM questions WHERE id = ?').get(questionId) as
      | { correct_answer: string | null }
      | undefined;
    if (q?.correct_answer) {
      isCorrectVal = q.correct_answer === validAns ? 1 : 0;
    }
  }

  db.prepare(
    `UPDATE responses SET selected_answer = ?, status = ?, time_spent_seconds = ?, is_correct = ?, updated_at = ?
     WHERE attempt_id = ? AND question_id = ?`
  ).run(validAns, nextStatus, Math.max(0, Math.round(Number(timeSpentSeconds ?? 0))), isCorrectVal, now, id, questionId);

  if (typeof timeRemainingSeconds === 'number') {
    db.prepare('UPDATE attempts SET time_remaining_seconds = ? WHERE id = ?').run(
      Math.max(0, Math.round(timeRemainingSeconds)),
      id
    );
  }

  res.json({ ok: true, isCorrect: isCorrectVal === null ? null : Boolean(isCorrectVal) });
});

api.post('/attempts/:id/submit', (req, res) => {
  const { id } = req.params;
  const { timedOut, timeRemainingSeconds } = req.body as { timedOut?: boolean; timeRemainingSeconds?: number };

  const attRow = db.prepare('SELECT * FROM attempts WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!attRow) {
    res.status(404).json({ error: 'Attempt not found.' });
    return;
  }
  if (attRow.locked) {
    res.json(buildAttemptDetail(id));
    return;
  }

  const qIds = JSON.parse(String(attRow.question_order_json || '[]')) as string[];
  const respRows = db.prepare('SELECT * FROM responses WHERE attempt_id = ?').all(id) as Array<Record<string, unknown>>;
  const respMap = new Map(respRows.map((r) => [String(r.question_id), r]));

  const placeholders = qIds.map(() => '?').join(',');
  const qRows =
    qIds.length > 0
      ? (db
          .prepare(`SELECT id, correct_answer FROM questions WHERE id IN (${placeholders})`)
          .all(...qIds) as Array<{ id: string; correct_answer: string | null }>)
      : [];
  const qMap = new Map(qRows.map((q) => [q.id, q]));

  let attemptedCount = 0;
  let correctCount = 0;
  let incorrectCount = 0;
  let unattemptedCount = 0;
  let sumQuestionTime = 0;

  const updResp = db.prepare('UPDATE responses SET is_correct = ?, updated_at = ? WHERE attempt_id = ? AND question_id = ?');
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    for (const qId of qIds) {
      const resp = respMap.get(qId);
      const q = qMap.get(qId);
      const selected = resp?.selected_answer ? String(resp.selected_answer) : null;
      sumQuestionTime += Number(resp?.time_spent_seconds ?? 0);

      if (!selected) {
        unattemptedCount++;
        updResp.run(null, now, id, qId);
      } else {
        attemptedCount++;
        const isCorrect = q?.correct_answer ? selected === q.correct_answer : false;
        if (isCorrect) {
          correctCount++;
          updResp.run(1, now, id, qId);
        } else {
          incorrectCount++;
          updResp.run(0, now, id, qId);
        }
      }
    }

    const posMarks = Number(attRow.positive_marks ?? 1);
    const negMarks = Number(attRow.negative_marks ?? 0.25);
    const positiveScore = Number((correctCount * posMarks).toFixed(2));
    const negativeScore = Number((incorrectCount * negMarks).toFixed(2));
    const finalScore = Number((positiveScore - negativeScore).toFixed(2));
    const accuracyPct = attemptedCount > 0 ? Number(((correctCount / attemptedCount) * 100).toFixed(1)) : 0;

    const durSec = Number(attRow.duration_seconds ?? 0);
    const remSec =
      typeof timeRemainingSeconds === 'number'
        ? Math.max(0, Math.round(timeRemainingSeconds))
        : Number(attRow.time_remaining_seconds ?? 0);
    const elapsedByClock = Math.max(0, durSec - remSec);
    const totalTimeTakenSeconds = Math.max(elapsedByClock, sumQuestionTime);

    db.prepare(
      `UPDATE attempts SET
        status = ?, time_remaining_seconds = ?, attempted_count = ?, correct_count = ?,
        incorrect_count = ?, unattempted_count = ?, positive_score = ?, negative_score = ?,
        final_score = ?, accuracy_pct = ?, total_time_taken_seconds = ?, submitted_at = ?, locked = 1
       WHERE id = ?`
    ).run(
      timedOut ? 'timed_out' : 'submitted',
      remSec,
      attemptedCount,
      correctCount,
      incorrectCount,
      unattemptedCount,
      positiveScore,
      negativeScore,
      finalScore,
      accuracyPct,
      totalTimeTakenSeconds,
      now,
      id
    );

    db.exec('COMMIT');
    res.json(buildAttemptDetail(id));
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to submit attempt.' });
  }
});

// Analytics & Wrong Questions
api.get('/analytics/overview', (_req, res) => {
  const lockedAttempts = db
    .prepare('SELECT * FROM attempts WHERE locked = 1 ORDER BY submitted_at ASC')
    .all() as Array<Record<string, unknown>>;

  const totalTests = lockedAttempts.length;
  const avgAccuracy =
    totalTests > 0
      ? Number(
          (
            lockedAttempts.reduce((acc, a) => acc + Number(a.accuracy_pct ?? 0), 0) / totalTests
          ).toFixed(1)
        )
      : 0;

  const subjectStats = db
    .prepare(
      `SELECT s.id as subject_id, s.name as subject_name,
        COUNT(r.id) as total_responses,
        SUM(CASE WHEN r.selected_answer IS NOT NULL THEN 1 ELSE 0 END) as attempted,
        SUM(CASE WHEN r.is_correct = 1 THEN 1 ELSE 0 END) as correct,
        SUM(CASE WHEN r.is_correct = 0 THEN 1 ELSE 0 END) as incorrect,
        AVG(r.time_spent_seconds) as avg_time_seconds
       FROM responses r
       JOIN attempts a ON r.attempt_id = a.id AND a.locked = 1
       JOIN questions q ON r.question_id = q.id
       JOIN subjects s ON q.subject_id = s.id
       GROUP BY s.id, s.name
       ORDER BY s.name ASC`
    )
    .all() as Array<Record<string, unknown>>;

  const chapterStats = db
    .prepare(
      `SELECT c.id as chapter_id, c.name as chapter_name, s.name as subject_name,
        COUNT(r.id) as total_responses,
        SUM(CASE WHEN r.selected_answer IS NOT NULL THEN 1 ELSE 0 END) as attempted,
        SUM(CASE WHEN r.is_correct = 1 THEN 1 ELSE 0 END) as correct,
        SUM(CASE WHEN r.is_correct = 0 THEN 1 ELSE 0 END) as incorrect,
        AVG(r.time_spent_seconds) as avg_time_seconds
       FROM responses r
       JOIN attempts a ON r.attempt_id = a.id AND a.locked = 1
       JOIN questions q ON r.question_id = q.id
       JOIN chapters c ON q.chapter_id = c.id
       JOIN subjects s ON q.subject_id = s.id
       GROUP BY c.id, c.name, s.name
       ORDER BY s.name ASC, c.name ASC`
    )
    .all() as Array<Record<string, unknown>>;

  const wrongRows = db
    .prepare(
      `SELECT q.*, s.name as subject_name, c.name as chapter_name, b.name as paper_name,
        r.selected_answer as last_selected_answer, r.updated_at as last_wrong_at,
        a.quiz_title as last_quiz_title,
        COUNT(r.id) as wrong_count
       FROM responses r
       JOIN attempts a ON r.attempt_id = a.id AND a.locked = 1
       JOIN questions q ON r.question_id = q.id
       LEFT JOIN subjects s ON q.subject_id = s.id
       LEFT JOIN chapters c ON q.chapter_id = c.id
       LEFT JOIN question_banks b ON q.source_paper_id = b.id
       WHERE r.is_correct = 0
       GROUP BY q.id
       ORDER BY MAX(r.updated_at) DESC`
    )
    .all() as Array<Record<string, unknown>>;

  res.json({
    summary: {
      completedTests: totalTests,
      averageAccuracy: avgAccuracy,
      totalWrongQuestions: wrongRows.length,
    },
    trends: lockedAttempts.map((a) => ({
      attemptId: a.id,
      quizTitle: a.quiz_title,
      submittedAt: a.submitted_at,
      finalScore: Number(a.final_score ?? 0),
      accuracyPct: Number(a.accuracy_pct ?? 0),
      correctCount: Number(a.correct_count ?? 0),
      incorrectCount: Number(a.incorrect_count ?? 0),
      unattemptedCount: Number(a.unattempted_count ?? 0),
      totalQuestions: Number(a.total_questions ?? 0),
      totalTimeTakenSeconds: Number(a.total_time_taken_seconds ?? 0),
    })),
    subjectPerformance: subjectStats.map((r) => {
      const attempted = Number(r.attempted ?? 0);
      const correct = Number(r.correct ?? 0);
      return {
        subjectId: r.subject_id,
        subjectName: r.subject_name,
        totalResponses: Number(r.total_responses ?? 0),
        attempted,
        correct,
        incorrect: Number(r.incorrect ?? 0),
        accuracyPct: attempted > 0 ? Number(((correct / attempted) * 100).toFixed(1)) : 0,
        avgTimeSeconds: Number(Number(r.avg_time_seconds ?? 0).toFixed(1)),
      };
    }),
    chapterPerformance: chapterStats.map((r) => {
      const attempted = Number(r.attempted ?? 0);
      const correct = Number(r.correct ?? 0);
      return {
        chapterId: r.chapter_id,
        chapterName: r.chapter_name,
        subjectName: r.subject_name,
        totalResponses: Number(r.total_responses ?? 0),
        attempted,
        correct,
        incorrect: Number(r.incorrect ?? 0),
        accuracyPct: attempted > 0 ? Number(((correct / attempted) * 100).toFixed(1)) : 0,
        avgTimeSeconds: Number(Number(r.avg_time_seconds ?? 0).toFixed(1)),
      };
    }),
    wrongQuestions: wrongRows.map((r) => ({
      ...mapQuestionRow(r),
      lastSelectedAnswer: r.last_selected_answer ?? null,
      lastWrongAt: r.last_wrong_at,
      lastQuizTitle: r.last_quiz_title,
      wrongCount: Number(r.wrong_count ?? 1),
    })),
  });
});

api.post('/quizzes/retake-wrong', (req, res) => {
  const { questionIds, title, mode } = req.body as {
    questionIds?: string[];
    title?: string;
    mode?: 'exam' | 'practice';
  };
  if (!Array.isArray(questionIds) || questionIds.length === 0) {
    res.status(400).json({ error: 'Select at least one incorrect question to retake.' });
    return;
  }

  const { verifiedReady, unverifiedCount } = computeQuizReadiness(questionIds);
  if (!verifiedReady) {
    res.status(400).json({
      error: `${unverifiedCount} selected question(s) are not verified yet.`,
    });
    return;
  }

  const quizId = genId('quiz');
  const now = new Date().toISOString();
  const quizTitle = title?.trim() || `Wrong Questions Practice (${questionIds.length} Qs)`;
  const durationMinutes = Math.max(5, Math.ceil(questionIds.length * 1.5));

  db.prepare(
    `INSERT INTO quizzes (
      id, title, description, category_type, subject_id, chapter_id, paper_id,
      question_ids_json, duration_minutes, positive_marks, negative_marks,
      order_mode, mode, difficulty, published, created_at, updated_at
    ) VALUES (?, ?, ?, 'wrong_questions', NULL, NULL, NULL, ?, ?, 1, 0.25, 'sequential', ?, NULL, 1, ?, ?)`
  ).run(quizId, quizTitle, 'Targeted retake of previously missed questions.', JSON.stringify(questionIds), durationMinutes, mode === 'exam' ? 'exam' : 'practice', now, now);

  res.status(201).json({ quizId });
});

// Settings & Full Backup
api.get('/settings', (_req, res) => {
  res.json(getAppPreferences());
});

api.patch('/settings', (req, res) => {
  const current = getAppPreferences();
  const body = (req.body ?? {}) as Record<string, unknown>;
  const patch: Record<string, unknown> = {};

  if (typeof body.defaultPositiveMarks === 'number' && Number.isFinite(body.defaultPositiveMarks)) {
    patch.defaultPositiveMarks = body.defaultPositiveMarks;
  }
  if (typeof body.defaultNegativeMarks === 'number' && Number.isFinite(body.defaultNegativeMarks)) {
    patch.defaultNegativeMarks = body.defaultNegativeMarks;
  }
  if (typeof body.defaultDurationMinutes === 'number' && Number.isFinite(body.defaultDurationMinutes) && body.defaultDurationMinutes >= 1) {
    patch.defaultDurationMinutes = Math.round(body.defaultDurationMinutes);
  }
  if (body.preferredLanguage === 'original' || body.preferredLanguage === 'english' || body.preferredLanguage === 'bilingual') {
    patch.preferredLanguage = body.preferredLanguage;
  }
  if (body.theme === 'light' || body.theme === 'dark') {
    patch.theme = body.theme;
  }
  if (body.lastWorkspace === null || body.lastWorkspace === 'question' || body.lastWorkspace === 'admin') {
    patch.lastWorkspace = body.lastWorkspace;
  }
  if (typeof body.rememberWorkspace === 'boolean') {
    patch.rememberWorkspace = body.rememberWorkspace;
  }
  if (body.ocrProvider !== undefined) {
    if (!['auto', 'pdfjs', 'tesseract', 'gemini'].includes(String(body.ocrProvider))) {
      res.status(400).json({ error: 'Invalid ocrProvider. Allowed: auto, pdfjs, tesseract, gemini.' });
      return;
    }
    patch.ocrProvider = normalizeProviderSetting(body.ocrProvider);
  }
  if (body.ocrLanguage !== undefined) {
    if (!['hin+eng', 'eng', 'hin'].includes(String(body.ocrLanguage))) {
      res.status(400).json({ error: 'Invalid ocrLanguage. Allowed: hin+eng, eng, hin.' });
      return;
    }
    patch.ocrLanguage = normalizeLanguageOption(body.ocrLanguage);
  }
  if (typeof body.ocrGeminiFallbackEnabled === 'boolean') {
    patch.ocrGeminiFallbackEnabled = body.ocrGeminiFallbackEnabled;
  }
  if (typeof body.ocrPreprocess === 'boolean') {
    patch.ocrPreprocess = body.ocrPreprocess;
  }

  const next = { ...current, ...patch };
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
  ).run('app_preferences', JSON.stringify(next), now);
  res.json(next);
});

interface UploadedFileBackupEntry {
  documentId: string;
  storagePath: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  sha256: string;
  base64Data: string;
}

function computeBackupChecksum(collections: {
  appPreferences: unknown;
  subjects: unknown[];
  chapters: unknown[];
  documents: unknown[];
  questionBanks: unknown[];
  questions: unknown[];
  answerKeys: unknown[];
  quizzes: unknown[];
  attempts: unknown[];
  responses: unknown[];
  uploadedFiles: Array<{ storagePath: string; sha256: string }>;
  googleDocumentSources?: unknown[];
  googleSyncLogs?: unknown[];
}): string {
  const hash = crypto.createHash('sha256');
  const payload: Record<string, unknown> = {
    appPreferences: collections.appPreferences,
    subjects: collections.subjects,
    chapters: collections.chapters,
    documents: collections.documents,
    questionBanks: collections.questionBanks,
    questions: collections.questions,
    answerKeys: collections.answerKeys,
    quizzes: collections.quizzes,
    attempts: collections.attempts,
    responses: collections.responses,
    uploadedFiles: collections.uploadedFiles.map((f) => ({ storagePath: f.storagePath, sha256: f.sha256 })),
  };
  if (collections.googleDocumentSources !== undefined || collections.googleSyncLogs !== undefined) {
    payload.googleDocumentSources = collections.googleDocumentSources ?? [];
    payload.googleSyncLogs = collections.googleSyncLogs ?? [];
  }
  hash.update(JSON.stringify(payload));
  return hash.digest('hex');
}

const ALLOWED_BACKUP_EXTENSIONS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.txt']);
const ALLOWED_BACKUP_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'text/plain',
]);

function isSafeStorageFileName(raw: string): boolean {
  if (!raw || raw.includes('..') || raw.includes('/') || raw.includes('\\') || raw.includes('\0')) {
    return false;
  }
  const base = path.basename(raw);
  if (base !== raw || base.startsWith('.')) return false;
  const ext = path.extname(base).toLowerCase();
  return ALLOWED_BACKUP_EXTENSIONS.has(ext);
}

function validateBackupPayload(backup: Record<string, unknown> | null | undefined, mode: 'replace' | 'merge') {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!backup || typeof backup !== 'object' || Array.isArray(backup)) {
    return {
      valid: false,
      errors: ['Backup payload must be a JSON object.'],
      warnings,
      summary: null,
    };
  }

  const version = backup.version === undefined ? 1 : Number(backup.version);
  if (version !== 1 && version !== 2 && version !== 3) {
    errors.push(`Unsupported backup archive version "${String(backup.version)}". Expected 1, 2, or 3.`);
  }

  const subjects = Array.isArray(backup.subjects) ? (backup.subjects as Array<Record<string, unknown>>) : null;
  const chapters = Array.isArray(backup.chapters) ? (backup.chapters as Array<Record<string, unknown>>) : null;
  const documents = Array.isArray(backup.documents) ? (backup.documents as Array<Record<string, unknown>>) : [];
  const questionBanks = Array.isArray(backup.questionBanks) ? (backup.questionBanks as Array<Record<string, unknown>>) : null;
  const questions = Array.isArray(backup.questions) ? (backup.questions as Array<Record<string, unknown>>) : null;
  const answerKeys = Array.isArray(backup.answerKeys) ? (backup.answerKeys as Array<Record<string, unknown>>) : [];
  const quizzes = Array.isArray(backup.quizzes) ? (backup.quizzes as Array<Record<string, unknown>>) : null;
  const attempts = Array.isArray(backup.attempts) ? (backup.attempts as Array<Record<string, unknown>>) : [];
  const responses = Array.isArray(backup.responses) ? (backup.responses as Array<Record<string, unknown>>) : [];
  const uploadedFiles = Array.isArray(backup.uploadedFiles)
    ? (backup.uploadedFiles as Array<Record<string, unknown>>)
    : [];
  const googleDocumentSources = Array.isArray(backup.googleDocumentSources)
    ? (backup.googleDocumentSources as Array<Record<string, unknown>>)
    : [];
  const googleSyncLogs = Array.isArray(backup.googleSyncLogs)
    ? (backup.googleSyncLogs as Array<Record<string, unknown>>)
    : [];

  if (!subjects || !chapters || !questionBanks || !questions || !quizzes) {
    errors.push('Missing required backup collections (subjects, chapters, questionBanks, questions, quizzes).');
    return { valid: false, errors, warnings, summary: null };
  }

  // Verify manifest checksum & counts
  const manifest = backup.manifest as Record<string, unknown> | undefined;
  if ((version === 2 || version === 3) && (!manifest || typeof manifest !== 'object' || Array.isArray(manifest))) {
    errors.push(`Invalid backup manifest: version ${version} archives require a manifest object.`);
  } else if (manifest !== undefined) {
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || typeof manifest.checksum !== 'string' || !/^[a-f0-9]{64}$/i.test(manifest.checksum)) {
      errors.push('Invalid backup manifest: missing or malformed SHA-256 checksum.');
    } else {
      const expected = computeBackupChecksum({
        appPreferences: backup.appPreferences ?? null,
        subjects,
        chapters,
        documents,
        questionBanks,
        questions,
        answerKeys,
        quizzes,
        attempts,
        responses,
        uploadedFiles: uploadedFiles.map((f) => ({
          storagePath: String(f.storagePath ?? ''),
          sha256: String(f.sha256 ?? ''),
        })),
        ...(version === 3 ? { googleDocumentSources, googleSyncLogs } : {}),
      });
      if (expected !== manifest.checksum) {
        errors.push('Backup checksum mismatch: file may be corrupted or modified externally.');
      }

      if (manifest.counts && typeof manifest.counts === 'object' && !Array.isArray(manifest.counts)) {
        const c = manifest.counts as Record<string, unknown>;
        const countChecks: Array<[string, number]> = [
          ['subjects', subjects.length],
          ['chapters', chapters.length],
          ['documents', documents.length],
          ['uploadedFiles', uploadedFiles.length],
          ['questionBanks', questionBanks.length],
          ['questions', questions.length],
          ['answerKeys', answerKeys.length],
          ['quizzes', quizzes.length],
          ['attempts', attempts.length],
          ['responses', responses.length],
          ...(version === 3
            ? ([
                ['googleDocumentSources', googleDocumentSources.length],
                ['googleSyncLogs', googleSyncLogs.length],
              ] as Array<[string, number]>)
            : []),
        ];
        for (const [k, actualLen] of countChecks) {
          if (c[k] !== undefined && Number(c[k]) !== actualLen) {
            errors.push(`Invalid backup manifest: count mismatch for "${k}" (${String(c[k])} declared vs ${actualLen} found).`);
          }
        }
      }
    }
  } else {
    warnings.push('Legacy backup format without manifest checksum or archived binary files.');
  }

  // Existing DB IDs allowed as parent references in merge mode
  const subjectIds = new Set<string>(
    mode === 'merge'
      ? (db.prepare('SELECT id FROM subjects').all() as Array<{ id: string }>).map((r) => r.id)
      : []
  );
  for (const s of subjects) {
    if (!s || typeof s.id !== 'string' || !s.id.trim() || typeof s.name !== 'string' || !s.name.trim()) {
      errors.push('Invalid subject entry missing id or name.');
    } else {
      subjectIds.add(s.id);
    }
  }

  const chapterIds = new Set<string>(
    mode === 'merge'
      ? (db.prepare('SELECT id FROM chapters').all() as Array<{ id: string }>).map((r) => r.id)
      : []
  );
  for (const c of chapters) {
    if (!c || typeof c.id !== 'string' || !c.id.trim() || typeof c.name !== 'string' || !c.name.trim()) {
      errors.push('Invalid chapter entry missing id or name.');
      continue;
    }
    if (typeof c.subject_id !== 'string' || !subjectIds.has(c.subject_id)) {
      errors.push(`Chapter "${c.name}" references missing subject "${String(c.subject_id ?? '')}".`);
    }
    chapterIds.add(c.id);
  }

  const documentIds = new Set<string>(
    mode === 'merge'
      ? (db.prepare('SELECT id FROM documents').all() as Array<{ id: string }>).map((r) => r.id)
      : []
  );
  const archiveDocStorageMap = new Map<string, string>();
  for (const d of documents) {
    if (!d || typeof d.id !== 'string' || !d.id.trim() || typeof d.file_name !== 'string') {
      errors.push('Invalid document entry missing id or file_name.');
      continue;
    }
    if (typeof d.storage_path === 'string' && d.storage_path.length > 0) {
      if (!isSafeStorageFileName(d.storage_path)) {
        errors.push(`Document "${d.file_name}" has unsafe or unsupported storage_path "${d.storage_path}".`);
      } else {
        archiveDocStorageMap.set(d.storage_path, d.id);
      }
    }
    documentIds.add(d.id);
  }

  const paperIds = new Set<string>(
    mode === 'merge'
      ? (db.prepare('SELECT id FROM question_banks').all() as Array<{ id: string }>).map((r) => r.id)
      : []
  );
  for (const b of questionBanks) {
    if (!b || typeof b.id !== 'string' || !b.id.trim() || typeof b.name !== 'string') {
      errors.push('Invalid question paper entry missing id or name.');
      continue;
    }
    if (typeof b.subject_id !== 'string' || !subjectIds.has(b.subject_id)) {
      errors.push(`Paper "${b.name}" references missing subject "${String(b.subject_id ?? '')}".`);
    }
    if (b.chapter_id !== null && b.chapter_id !== undefined && (typeof b.chapter_id !== 'string' || !chapterIds.has(b.chapter_id))) {
      errors.push(`Paper "${b.name}" references missing chapter.`);
    }
    if (b.source_document_id !== null && b.source_document_id !== undefined && (typeof b.source_document_id !== 'string' || !documentIds.has(b.source_document_id))) {
      errors.push(`Paper "${b.name}" references missing source document.`);
    }
    if (b.answer_key_document_id !== null && b.answer_key_document_id !== undefined && (typeof b.answer_key_document_id !== 'string' || !documentIds.has(b.answer_key_document_id))) {
      errors.push(`Paper "${b.name}" references missing answer key document.`);
    }
    paperIds.add(b.id);
  }

  const questionIds = new Set<string>(
    mode === 'merge'
      ? (db.prepare('SELECT id FROM questions').all() as Array<{ id: string }>).map((r) => r.id)
      : []
  );
  for (const q of questions) {
    if (!q || typeof q.id !== 'string' || !q.id.trim()) {
      errors.push('Invalid question entry missing id.');
      continue;
    }
    if (typeof q.subject_id !== 'string' || !subjectIds.has(q.subject_id)) {
      errors.push(`Question "${q.id}" references missing subject.`);
    }
    if (q.chapter_id !== null && q.chapter_id !== undefined && (typeof q.chapter_id !== 'string' || !chapterIds.has(q.chapter_id))) {
      errors.push(`Question "${q.id}" references missing chapter.`);
    }
    if (typeof q.source_paper_id !== 'string' || !paperIds.has(q.source_paper_id)) {
      errors.push(`Question "${q.id}" references missing source paper.`);
    }
    questionIds.add(q.id);
  }

  for (const ak of answerKeys) {
    if (!ak || typeof ak.id !== 'string' || typeof ak.paper_id !== 'string' || !paperIds.has(ak.paper_id)) {
      errors.push(`Answer key "${String(ak?.id ?? '')}" references missing paper.`);
    }
    if (ak && ak.document_id !== null && ak.document_id !== undefined && (typeof ak.document_id !== 'string' || !documentIds.has(ak.document_id))) {
      errors.push(`Answer key "${String(ak?.id ?? '')}" references missing document.`);
    }
  }

  const quizIds = new Set<string>(
    mode === 'merge'
      ? (db.prepare('SELECT id FROM quizzes').all() as Array<{ id: string }>).map((r) => r.id)
      : []
  );
  for (const qz of quizzes) {
    if (!qz || typeof qz.id !== 'string' || !qz.id.trim() || typeof qz.title !== 'string') {
      errors.push('Invalid quiz entry missing id or title.');
      continue;
    }
    if (qz.subject_id !== null && qz.subject_id !== undefined && (typeof qz.subject_id !== 'string' || !subjectIds.has(qz.subject_id))) {
      errors.push(`Quiz "${qz.title}" references missing subject.`);
    }
    if (qz.chapter_id !== null && qz.chapter_id !== undefined && (typeof qz.chapter_id !== 'string' || !chapterIds.has(qz.chapter_id))) {
      errors.push(`Quiz "${qz.title}" references missing chapter.`);
    }
    if (qz.paper_id !== null && qz.paper_id !== undefined && (typeof qz.paper_id !== 'string' || !paperIds.has(qz.paper_id))) {
      errors.push(`Quiz "${qz.title}" references missing paper.`);
    }
    quizIds.add(qz.id);
  }

  const attemptIds = new Set<string>(
    mode === 'merge'
      ? (db.prepare('SELECT id FROM attempts').all() as Array<{ id: string }>).map((r) => r.id)
      : []
  );
  for (const a of attempts) {
    if (!a || typeof a.id !== 'string' || typeof a.quiz_id !== 'string' || !quizIds.has(a.quiz_id)) {
      errors.push(`Attempt "${String(a?.id ?? '')}" references missing quiz.`);
      continue;
    }
    attemptIds.add(a.id);
  }

  for (const r of responses) {
    if (!r || typeof r.id !== 'string' || typeof r.attempt_id !== 'string' || !attemptIds.has(r.attempt_id)) {
      errors.push(`Response "${String(r?.id ?? '')}" references missing attempt.`);
    }
    if (typeof r.question_id !== 'string' || !questionIds.has(r.question_id)) {
      errors.push(`Response "${String(r?.id ?? '')}" references missing question.`);
    }
  }

  // Validate embedded uploaded files strictly against allowlist & document records
  const restoredStoragePaths = new Set<string>();
  for (const uf of uploadedFiles) {
    const sp = typeof uf?.storagePath === 'string' ? uf.storagePath : '';
    if (!isSafeStorageFileName(sp)) {
      errors.push(`Unsafe or unexpected uploaded file path "${sp}".`);
      continue;
    }
    if (typeof uf.mimeType === 'string' && uf.mimeType && !ALLOWED_BACKUP_MIMES.has(uf.mimeType)) {
      errors.push(`Uploaded file "${sp}" has disallowed MIME type "${uf.mimeType}".`);
      continue;
    }
    const matchingDocId = archiveDocStorageMap.get(sp);
    if (!matchingDocId || (typeof uf.documentId === 'string' && uf.documentId !== matchingDocId)) {
      errors.push(`Unexpected uploaded file "${sp}" is not linked to any document record in the archive.`);
      continue;
    }
    if (typeof uf.base64Data !== 'string' || !uf.base64Data.trim()) {
      errors.push(`Uploaded file "${sp}" is missing binary data.`);
      continue;
    }
    const buf = Buffer.from(uf.base64Data, 'base64');
    if (buf.length === 0) {
      errors.push(`Uploaded file "${sp}" decoded to empty content.`);
      continue;
    }
    if (buf.length > 26 * 1024 * 1024) {
      errors.push(`Uploaded file "${sp}" exceeds maximum file limit.`);
      continue;
    }
    if (typeof uf.sha256 === 'string' && uf.sha256) {
      const actualHash = crypto.createHash('sha256').update(buf).digest('hex');
      if (actualHash !== uf.sha256) {
        errors.push(`Uploaded file "${sp}" failed SHA-256 integrity check.`);
      }
    }
    restoredStoragePaths.add(sp);
  }

  if (documents.length > 0 && uploadedFiles.length === 0) {
    warnings.push(
      `This backup lists ${documents.length} document record(s) without embedded file attachments (metadata only).`
    );
  } else {
    const missingAttachments = documents.filter(
      (d) => typeof d.storage_path === 'string' && d.storage_path && !restoredStoragePaths.has(d.storage_path)
    );
    if (missingAttachments.length > 0) {
      warnings.push(`${missingAttachments.length} document record(s) do not have embedded binary files in the archive.`);
    }
  }

  return {
    valid: errors.length === 0,
    errors: errors.slice(0, 20),
    warnings,
    summary: {
      version: Number(backup.version ?? 1),
      exportedAt: typeof backup.exportedAt === 'string' ? backup.exportedAt : null,
      counts: {
        subjects: subjects.length,
        chapters: chapters.length,
        documents: documents.length,
        uploadedFiles: uploadedFiles.length,
        questionBanks: questionBanks.length,
        questions: questions.length,
        answerKeys: answerKeys.length,
        quizzes: quizzes.length,
        attempts: attempts.length,
        responses: responses.length,
        googleDocumentSources: googleDocumentSources.length,
        googleSyncLogs: googleSyncLogs.length,
      },
    },
  };
}

api.get('/backup/export', (_req, res) => {
  const prefsRow = db.prepare('SELECT value_json FROM settings WHERE key = ?').get('app_preferences') as
    | { value_json: string }
    | undefined;
  const appPreferences = prefsRow ? JSON.parse(prefsRow.value_json) : null;
  const subjects = db.prepare('SELECT * FROM subjects').all() as Array<Record<string, unknown>>;
  const chapters = db.prepare('SELECT * FROM chapters').all() as Array<Record<string, unknown>>;
  const documents = db.prepare('SELECT * FROM documents').all() as Array<Record<string, unknown>>;
  const questionBanks = db.prepare('SELECT * FROM question_banks').all() as Array<Record<string, unknown>>;
  const questions = db.prepare('SELECT * FROM questions').all() as Array<Record<string, unknown>>;
  const answerKeys = db.prepare('SELECT * FROM answer_keys').all() as Array<Record<string, unknown>>;
  const quizzes = db.prepare('SELECT * FROM quizzes').all() as Array<Record<string, unknown>>;
  const attempts = db.prepare('SELECT * FROM attempts').all() as Array<Record<string, unknown>>;
  const responses = db.prepare('SELECT * FROM responses').all() as Array<Record<string, unknown>>;
  const googleDocumentSources = db.prepare('SELECT * FROM google_document_sources').all() as Array<Record<string, unknown>>;
  const googleSyncLogs = db.prepare('SELECT * FROM google_sync_logs').all() as Array<Record<string, unknown>>;

  const uploadedFiles: UploadedFileBackupEntry[] = [];
  const missingFiles: string[] = [];
  const seenPaths = new Set<string>();

  for (const doc of documents) {
    const rawStorage = typeof doc.storage_path === 'string' ? doc.storage_path : '';
    const safeName = path.basename(rawStorage);
    if (!safeName || seenPaths.has(safeName)) continue;
    seenPaths.add(safeName);

    const resolved = path.resolve(UPLOADS_DIR, safeName);
    if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
      missingFiles.push(safeName);
      continue;
    }

    const buf = fs.readFileSync(resolved);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    uploadedFiles.push({
      documentId: String(doc.id),
      storagePath: safeName,
      fileName: String(doc.file_name ?? safeName),
      mimeType: String(doc.mime_type ?? 'application/octet-stream'),
      fileSize: buf.length,
      sha256,
      base64Data: buf.toString('base64'),
    });
  }

  const checksum = computeBackupChecksum({
    appPreferences,
    subjects,
    chapters,
    documents,
    questionBanks,
    questions,
    answerKeys,
    quizzes,
    attempts,
    responses,
    uploadedFiles,
    googleDocumentSources,
    googleSyncLogs,
  });

  const payload = {
    version: 3,
    exportedAt: new Date().toISOString(),
    manifest: {
      checksum,
      counts: {
        subjects: subjects.length,
        chapters: chapters.length,
        documents: documents.length,
        uploadedFiles: uploadedFiles.length,
        questionBanks: questionBanks.length,
        questions: questions.length,
        answerKeys: answerKeys.length,
        quizzes: quizzes.length,
        attempts: attempts.length,
        responses: responses.length,
        googleDocumentSources: googleDocumentSources.length,
        googleSyncLogs: googleSyncLogs.length,
      },
      missingFiles,
    },
    appPreferences,
    subjects,
    chapters,
    documents,
    questionBanks,
    questions,
    answerKeys,
    quizzes,
    attempts,
    responses,
    uploadedFiles,
    googleDocumentSources,
    googleSyncLogs,
  };
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="myquiz_ai_backup.json"');
  res.send(JSON.stringify(payload, null, 2));
});

api.post('/backup/validate', (req, res) => {
  const body = req.body as {
    backup?: Record<string, unknown>;
    mode?: 'replace' | 'merge';
  };
  const backup = body?.backup ?? (body as unknown as Record<string, unknown>);
  const mode = body?.mode === 'merge' ? 'merge' : 'replace';
  const validation = validateBackupPayload(backup, mode);
  res.json(validation);
});

api.post('/backup/restore', (req, res) => {
  const body = req.body as {
    backup?: Record<string, unknown>;
    mode?: 'replace' | 'merge';
  };
  const backup = body?.backup ?? (body as unknown as Record<string, unknown>);
  const mode = body?.mode === 'merge' ? 'merge' : 'replace';

  const validation = validateBackupPayload(backup, mode);
  if (!validation.valid) {
    res.status(400).json({
      error: validation.errors[0] || 'Backup validation failed before restore.',
      errors: validation.errors,
    });
    return;
  }

  const subjects = backup.subjects as Array<Record<string, unknown>>;
  const chapters = backup.chapters as Array<Record<string, unknown>>;
  const documents = Array.isArray(backup.documents) ? (backup.documents as Array<Record<string, unknown>>) : [];
  const questionBanks = backup.questionBanks as Array<Record<string, unknown>>;
  const questions = backup.questions as Array<Record<string, unknown>>;
  const answerKeys = Array.isArray(backup.answerKeys) ? (backup.answerKeys as Array<Record<string, unknown>>) : [];
  const quizzes = backup.quizzes as Array<Record<string, unknown>>;
  const attempts = Array.isArray(backup.attempts) ? (backup.attempts as Array<Record<string, unknown>>) : [];
  const responses = Array.isArray(backup.responses) ? (backup.responses as Array<Record<string, unknown>>) : [];
  const uploadedFiles = Array.isArray(backup.uploadedFiles)
    ? (backup.uploadedFiles as Array<Record<string, unknown>>)
    : [];
  const googleDocumentSources = Array.isArray(backup.googleDocumentSources)
    ? (backup.googleDocumentSources as Array<Record<string, unknown>>)
    : [];
  const googleSyncLogs = Array.isArray(backup.googleSyncLogs)
    ? (backup.googleSyncLogs as Array<Record<string, unknown>>)
    : [];

  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    if (mode === 'replace') {
      db.exec(`
        DELETE FROM google_sync_logs;
        DELETE FROM google_document_sources;
        DELETE FROM responses;
        DELETE FROM attempts;
        DELETE FROM quizzes;
        DELETE FROM answer_keys;
        DELETE FROM questions;
        DELETE FROM question_banks;
        DELETE FROM documents;
        DELETE FROM chapters;
        DELETE FROM subjects;
      `);
    }

    const insSubject = db.prepare(
      `INSERT INTO subjects (id, name, code, description, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, code = excluded.code, description = excluded.description`
    );
    for (const r of subjects) {
      insSubject.run(String(r.id), String(r.name), String(r.code ?? ''), String(r.description ?? ''), String(r.created_at ?? now));
    }

    const insChapter = db.prepare(
      `INSERT INTO chapters (id, subject_id, name, order_index, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET subject_id = excluded.subject_id, name = excluded.name, order_index = excluded.order_index`
    );
    for (const r of chapters) {
      insChapter.run(String(r.id), String(r.subject_id), String(r.name), Number(r.order_index ?? 1), String(r.created_at ?? now));
    }

    const insDoc = db.prepare(
      `INSERT INTO documents (id, file_name, mime_type, file_size, storage_path, doc_type, extracted_text, page_count, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         file_name = excluded.file_name, mime_type = excluded.mime_type, file_size = excluded.file_size,
         storage_path = excluded.storage_path, doc_type = excluded.doc_type, extracted_text = excluded.extracted_text,
         page_count = excluded.page_count, status = excluded.status`
    );
    for (const r of documents) {
      insDoc.run(
        String(r.id),
        String(r.file_name),
        String(r.mime_type ?? 'text/plain'),
        Number(r.file_size ?? 0),
        String(r.storage_path ?? ''),
        String(r.doc_type ?? 'question_paper'),
        String(r.extracted_text ?? ''),
        Number(r.page_count ?? 1),
        String(r.status ?? 'processed'),
        String(r.created_at ?? now)
      );
    }

    const insBank = db.prepare(
      `INSERT INTO question_banks (
         id, name, exam_name, subject_id, chapter_id, year, language,
         total_questions_expected, source_document_id, answer_key_document_id,
         detected_subjects_json, answer_match_summary_json, import_method, status, created_at, updated_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name, exam_name = excluded.exam_name, subject_id = excluded.subject_id,
         chapter_id = excluded.chapter_id, year = excluded.year, language = excluded.language,
         total_questions_expected = excluded.total_questions_expected, source_document_id = excluded.source_document_id,
         answer_key_document_id = excluded.answer_key_document_id,
         detected_subjects_json = excluded.detected_subjects_json,
         answer_match_summary_json = excluded.answer_match_summary_json,
         import_method = excluded.import_method, status = excluded.status, updated_at = excluded.updated_at`
    );
    for (const r of questionBanks) {
      insBank.run(
        String(r.id),
        String(r.name),
        String(r.exam_name ?? ''),
        String(r.subject_id),
        r.chapter_id ? String(r.chapter_id) : null,
        r.year ? String(r.year) : null,
        String(r.language ?? 'English'),
        Number(r.total_questions_expected ?? 0),
        r.source_document_id ? String(r.source_document_id) : null,
        r.answer_key_document_id ? String(r.answer_key_document_id) : null,
        String(r.detected_subjects_json ?? '[]'),
        String(r.answer_match_summary_json ?? '{}'),
        String(r.import_method ?? 'manual'),
        String(r.status ?? 'draft'),
        String(r.created_at ?? now),
        String(r.updated_at ?? r.created_at ?? now)
      );
    }

    const insQ = db.prepare(
      `INSERT INTO questions (
        id, question_number, original_text, english_translation,
        option_a, option_b, option_c, option_d,
        option_a_en, option_b_en, option_c_en, option_d_en,
        correct_answer, explanation, subject_id, chapter_id, source_paper_id,
        section_label, language, classification_confidence, classification_status,
        difficulty, verification_status, answer_status, flagged_issues_json,
        raw_source_text, page_number, extraction_provider, extraction_status,
        normalized_hash, source_type, google_doc_id, google_doc_fingerprint,
        google_source_id, manually_edited, sync_status, last_synced_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        question_number = excluded.question_number, original_text = excluded.original_text,
        english_translation = excluded.english_translation,
        option_a = excluded.option_a, option_b = excluded.option_b, option_c = excluded.option_c, option_d = excluded.option_d,
        option_a_en = excluded.option_a_en, option_b_en = excluded.option_b_en, option_c_en = excluded.option_c_en, option_d_en = excluded.option_d_en,
        correct_answer = excluded.correct_answer, explanation = excluded.explanation,
        subject_id = excluded.subject_id, chapter_id = excluded.chapter_id, source_paper_id = excluded.source_paper_id,
        section_label = excluded.section_label, language = excluded.language,
        classification_confidence = excluded.classification_confidence, classification_status = excluded.classification_status,
        difficulty = excluded.difficulty, verification_status = excluded.verification_status,
        answer_status = excluded.answer_status, flagged_issues_json = excluded.flagged_issues_json,
        raw_source_text = excluded.raw_source_text, page_number = excluded.page_number,
        extraction_provider = excluded.extraction_provider, extraction_status = excluded.extraction_status,
        normalized_hash = excluded.normalized_hash, source_type = excluded.source_type,
        google_doc_id = excluded.google_doc_id, google_doc_fingerprint = excluded.google_doc_fingerprint,
        google_source_id = excluded.google_source_id, manually_edited = excluded.manually_edited,
        sync_status = excluded.sync_status, last_synced_at = excluded.last_synced_at,
        updated_at = excluded.updated_at`
    );
    for (const r of questions) {
      insQ.run(
        String(r.id),
        Number(r.question_number ?? 1),
        String(r.original_text ?? ''),
        r.english_translation ? String(r.english_translation) : null,
        String(r.option_a ?? ''),
        String(r.option_b ?? ''),
        String(r.option_c ?? ''),
        String(r.option_d ?? ''),
        r.option_a_en ? String(r.option_a_en) : null,
        r.option_b_en ? String(r.option_b_en) : null,
        r.option_c_en ? String(r.option_c_en) : null,
        r.option_d_en ? String(r.option_d_en) : null,
        r.correct_answer ? String(r.correct_answer) : null,
        r.explanation ? String(r.explanation) : null,
        String(r.subject_id),
        r.chapter_id ? String(r.chapter_id) : null,
        String(r.source_paper_id),
        r.section_label ? String(r.section_label) : null,
        String(r.language ?? 'English'),
        r.classification_confidence !== null && r.classification_confidence !== undefined
          ? Number(r.classification_confidence)
          : null,
        String(r.classification_status ?? 'manual'),
        r.difficulty ? String(r.difficulty) : null,
        String(r.verification_status ?? 'pending'),
        String(r.answer_status ?? 'unmatched'),
        String(r.flagged_issues_json ?? '[]'),
        String(r.raw_source_text ?? ''),
        r.page_number !== null && r.page_number !== undefined ? Number(r.page_number) : null,
        String(r.extraction_provider ?? 'pdfjs'),
        String(r.extraction_status ?? 'extracted'),
        String(r.normalized_hash ?? normalizeQuestionHash(String(r.original_text ?? ''))),
        String(r.source_type ?? 'upload'),
        r.google_doc_id ? String(r.google_doc_id) : null,
        r.google_doc_fingerprint ? String(r.google_doc_fingerprint) : null,
        r.google_source_id ? String(r.google_source_id) : null,
        Number(r.manually_edited ?? 0),
        String(r.sync_status ?? 'local'),
        r.last_synced_at ? String(r.last_synced_at) : null,
        String(r.created_at ?? now),
        String(r.updated_at ?? now)
      );
    }

    const insAk = db.prepare(
      `INSERT INTO answer_keys (id, paper_id, document_id, raw_input, mappings_json, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET paper_id = excluded.paper_id, document_id = excluded.document_id, raw_input = excluded.raw_input, mappings_json = excluded.mappings_json`
    );
    for (const r of answerKeys) {
      insAk.run(
        String(r.id),
        String(r.paper_id),
        r.document_id ? String(r.document_id) : null,
        String(r.raw_input ?? ''),
        String(r.mappings_json ?? '[]'),
        String(r.created_at ?? now)
      );
    }

    const insQuiz = db.prepare(
      `INSERT INTO quizzes (
        id, title, description, category_type, subject_id, chapter_id, paper_id,
        question_ids_json, duration_minutes, positive_marks, negative_marks,
        order_mode, mode, difficulty, published, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title, description = excluded.description, category_type = excluded.category_type,
        subject_id = excluded.subject_id, chapter_id = excluded.chapter_id, paper_id = excluded.paper_id,
        question_ids_json = excluded.question_ids_json, duration_minutes = excluded.duration_minutes,
        positive_marks = excluded.positive_marks, negative_marks = excluded.negative_marks,
        order_mode = excluded.order_mode, mode = excluded.mode, difficulty = excluded.difficulty,
        published = excluded.published, updated_at = excluded.updated_at`
    );
    for (const r of quizzes) {
      insQuiz.run(
        String(r.id),
        String(r.title),
        String(r.description ?? ''),
        String(r.category_type ?? 'practice_set'),
        r.subject_id ? String(r.subject_id) : null,
        r.chapter_id ? String(r.chapter_id) : null,
        r.paper_id ? String(r.paper_id) : null,
        String(r.question_ids_json ?? '[]'),
        Number(r.duration_minutes ?? 30),
        Number(r.positive_marks ?? 1),
        Number(r.negative_marks ?? 0.25),
        String(r.order_mode ?? 'sequential'),
        String(r.mode ?? 'exam'),
        r.difficulty ? String(r.difficulty) : null,
        Number(r.published ?? 0),
        String(r.created_at ?? now),
        String(r.updated_at ?? now)
      );
    }

    const insAtt = db.prepare(
      `INSERT INTO attempts (
        id, quiz_id, quiz_title, mode, status, question_order_json,
        duration_seconds, time_remaining_seconds, positive_marks, negative_marks,
        total_questions, attempted_count, correct_count, incorrect_count,
        unattempted_count, positive_score, negative_score, final_score,
        accuracy_pct, total_time_taken_seconds, started_at, submitted_at, locked
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        quiz_id = excluded.quiz_id, quiz_title = excluded.quiz_title, mode = excluded.mode,
        status = excluded.status, question_order_json = excluded.question_order_json,
        duration_seconds = excluded.duration_seconds, time_remaining_seconds = excluded.time_remaining_seconds,
        positive_marks = excluded.positive_marks, negative_marks = excluded.negative_marks,
        total_questions = excluded.total_questions, attempted_count = excluded.attempted_count,
        correct_count = excluded.correct_count, incorrect_count = excluded.incorrect_count,
        unattempted_count = excluded.unattempted_count, positive_score = excluded.positive_score,
        negative_score = excluded.negative_score, final_score = excluded.final_score,
        accuracy_pct = excluded.accuracy_pct, total_time_taken_seconds = excluded.total_time_taken_seconds,
        submitted_at = excluded.submitted_at, locked = excluded.locked`
    );
    for (const r of attempts) {
      insAtt.run(
        String(r.id),
        String(r.quiz_id),
        String(r.quiz_title),
        String(r.mode ?? 'exam'),
        String(r.status ?? 'in_progress'),
        String(r.question_order_json ?? '[]'),
        Number(r.duration_seconds ?? 1800),
        Number(r.time_remaining_seconds ?? 1800),
        Number(r.positive_marks ?? 1),
        Number(r.negative_marks ?? 0.25),
        Number(r.total_questions ?? 0),
        Number(r.attempted_count ?? 0),
        Number(r.correct_count ?? 0),
        Number(r.incorrect_count ?? 0),
        Number(r.unattempted_count ?? 0),
        Number(r.positive_score ?? 0),
        Number(r.negative_score ?? 0),
        Number(r.final_score ?? 0),
        Number(r.accuracy_pct ?? 0),
        Number(r.total_time_taken_seconds ?? 0),
        String(r.started_at ?? now),
        r.submitted_at ? String(r.submitted_at) : null,
        Number(r.locked ?? 0)
      );
    }

    const insResp = db.prepare(
      `INSERT INTO responses (
        id, attempt_id, question_id, selected_answer, status, time_spent_seconds, is_correct, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        selected_answer = excluded.selected_answer, status = excluded.status,
        time_spent_seconds = excluded.time_spent_seconds, is_correct = excluded.is_correct,
        updated_at = excluded.updated_at`
    );
    for (const r of responses) {
      insResp.run(
        String(r.id),
        String(r.attempt_id),
        String(r.question_id),
        r.selected_answer ? String(r.selected_answer) : null,
        String(r.status ?? 'not_visited'),
        Number(r.time_spent_seconds ?? 0),
        r.is_correct === null || r.is_correct === undefined ? null : Number(r.is_correct),
        String(r.updated_at ?? now)
      );
    }

    const insGdocSrc = db.prepare(
      `INSERT INTO google_document_sources (
        id, google_doc_id, title, url, exam_preset, subject_id, chapter_id, paper_id,
        last_modified_time, last_content_hash, last_synced_at, question_count,
        status, last_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title, url = excluded.url, exam_preset = excluded.exam_preset,
        subject_id = excluded.subject_id, chapter_id = excluded.chapter_id, paper_id = excluded.paper_id,
        last_modified_time = excluded.last_modified_time, last_content_hash = excluded.last_content_hash,
        last_synced_at = excluded.last_synced_at, question_count = excluded.question_count,
        status = excluded.status, last_error = excluded.last_error, updated_at = excluded.updated_at`
    );
    for (const r of googleDocumentSources) {
      if (!r || typeof r.id !== 'string' || typeof r.google_doc_id !== 'string') continue;
      insGdocSrc.run(
        String(r.id),
        String(r.google_doc_id),
        String(r.title ?? 'Google Doc'),
        String(r.url ?? ''),
        String(r.exam_preset ?? ''),
        String(r.subject_id ?? UNCLASSIFIED_SUBJECT_ID),
        r.chapter_id ? String(r.chapter_id) : null,
        r.paper_id ? String(r.paper_id) : null,
        r.last_modified_time ? String(r.last_modified_time) : null,
        String(r.last_content_hash ?? ''),
        r.last_synced_at ? String(r.last_synced_at) : null,
        Number(r.question_count ?? 0),
        String(r.status ?? 'linked'),
        r.last_error ? String(r.last_error) : null,
        String(r.created_at ?? now),
        String(r.updated_at ?? now)
      );
    }

    const insGdocLog = db.prepare(
      `INSERT INTO google_sync_logs (
        id, source_id, google_doc_id, doc_title, action,
        new_count, updated_count, unchanged_count, duplicate_count, conflict_count, removed_count,
        status, summary, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status, summary = excluded.summary`
    );
    for (const r of googleSyncLogs) {
      if (!r || typeof r.id !== 'string' || typeof r.source_id !== 'string') continue;
      insGdocLog.run(
        String(r.id),
        String(r.source_id),
        String(r.google_doc_id ?? ''),
        String(r.doc_title ?? ''),
        String(r.action ?? 'sync'),
        Number(r.new_count ?? 0),
        Number(r.updated_count ?? 0),
        Number(r.unchanged_count ?? 0),
        Number(r.duplicate_count ?? 0),
        Number(r.conflict_count ?? 0),
        Number(r.removed_count ?? 0),
        String(r.status ?? 'completed'),
        String(r.summary ?? ''),
        String(r.created_at ?? now)
      );
    }

    if (backup.appPreferences && typeof backup.appPreferences === 'object') {
      db.prepare(
        `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      ).run(
        'app_preferences',
        JSON.stringify(backup.appPreferences),
        now
      );
    }

    // Snapshot prior UPLOADS_DIR files so disk state rolls back cleanly on any failure
    const previousFileSnapshots = new Map<string, Buffer | null>();
    const activeNames = new Set(uploadedFiles.map((f) => path.basename(String(f.storagePath ?? ''))));
    const preparedFiles: Array<{ safeName: string; targetPath: string; buf: Uint8Array }> = [];
    for (const uf of uploadedFiles) {
      const safeName = path.basename(String(uf.storagePath ?? ''));
      const targetPath = path.resolve(UPLOADS_DIR, safeName);
      if (!safeName || !isSafeStorageFileName(safeName) || !targetPath.startsWith(UPLOADS_DIR + path.sep)) {
        continue;
      }
      preparedFiles.push({
        safeName,
        targetPath,
        buf: Buffer.from(String(uf.base64Data ?? ''), 'base64'),
      });
    }

    try {
      if (mode === 'replace' && fs.existsSync(UPLOADS_DIR)) {
        for (const existingName of fs.readdirSync(UPLOADS_DIR)) {
          if (!activeNames.has(existingName)) {
            const rmPath = path.resolve(UPLOADS_DIR, existingName);
            if (rmPath.startsWith(UPLOADS_DIR + path.sep)) {
              previousFileSnapshots.set(rmPath, fs.readFileSync(rmPath));
              fs.unlinkSync(rmPath);
            }
          }
        }
      }

      let restoredFilesCount = 0;
      for (const item of preparedFiles) {
        if (!previousFileSnapshots.has(item.targetPath)) {
          previousFileSnapshots.set(
            item.targetPath,
            fs.existsSync(item.targetPath) ? fs.readFileSync(item.targetPath) : null
          );
        }
        fs.writeFileSync(item.targetPath, item.buf);
        restoredFilesCount++;
      }

      db.exec('COMMIT');
      res.json({
        ok: true,
        restored: {
          subjects: subjects.length,
          chapters: chapters.length,
          documents: documents.length,
          uploadedFiles: restoredFilesCount,
          questionBanks: questionBanks.length,
          questions: questions.length,
          answerKeys: answerKeys.length,
          quizzes: quizzes.length,
          attempts: attempts.length,
          responses: responses.length,
          googleDocumentSources: googleDocumentSources.length,
          googleSyncLogs: googleSyncLogs.length,
        },
      });
    } catch (diskErr) {
      // Restore modified/deleted files on disk before rethrowing to trigger DB ROLLBACK
      for (const [filePath, prevBuf] of previousFileSnapshots.entries()) {
        try {
          if (prevBuf === null) {
            if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
          } else {
            fs.writeFileSync(filePath, prevBuf);
          }
        } catch {
          // best-effort rollback
        }
      }
      throw diskErr;
    }
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(400).json({ error: err instanceof Error ? err.message : 'Backup restore failed.' });
  }
});

// ==================== GOOGLE DOCS SYNC ENDPOINTS ====================

function mapGoogleDocSourceRow(r: Record<string, unknown>) {
  return {
    id: String(r.id),
    googleDocId: String(r.google_doc_id),
    title: String(r.title),
    url: String(r.url ?? ''),
    examPreset: String(r.exam_preset ?? ''),
    subjectId: String(r.subject_id ?? UNCLASSIFIED_SUBJECT_ID),
    subjectName: r.subject_name ? String(r.subject_name) : 'Unclassified',
    chapterId: r.chapter_id ? String(r.chapter_id) : null,
    paperId: r.paper_id ? String(r.paper_id) : null,
    paperName: r.paper_name ? String(r.paper_name) : null,
    lastModifiedTime: r.last_modified_time ? String(r.last_modified_time) : null,
    lastContentHash: String(r.last_content_hash ?? ''),
    lastSyncedAt: r.last_synced_at ? String(r.last_synced_at) : null,
    questionCount: Number(r.live_question_count ?? r.question_count ?? 0),
    status: String(r.status ?? 'linked'),
    lastError: r.last_error ? String(r.last_error) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

api.get('/google-docs/sources', (_req, res) => {
  const rows = db
    .prepare(
      `SELECT g.*, s.name as subject_name, b.name as paper_name,
              (SELECT COUNT(*) FROM questions q WHERE q.google_doc_id = g.google_doc_id) as live_question_count
       FROM google_document_sources g
       LEFT JOIN subjects s ON g.subject_id = s.id
       LEFT JOIN question_banks b ON g.paper_id = b.id
       ORDER BY COALESCE(g.last_synced_at, g.updated_at) DESC`
    )
    .all() as Array<Record<string, unknown>>;
  res.json(rows.map(mapGoogleDocSourceRow));
});

api.get('/google-docs/logs', (_req, res) => {
  const rows = db
    .prepare('SELECT * FROM google_sync_logs ORDER BY created_at DESC LIMIT 30')
    .all() as Array<Record<string, unknown>>;
  res.json(
    rows.map((r) => ({
      id: String(r.id),
      sourceId: String(r.source_id),
      googleDocId: String(r.google_doc_id),
      docTitle: String(r.doc_title ?? ''),
      action: String(r.action ?? 'sync'),
      newCount: Number(r.new_count ?? 0),
      updatedCount: Number(r.updated_count ?? 0),
      unchangedCount: Number(r.unchanged_count ?? 0),
      duplicateCount: Number(r.duplicate_count ?? 0),
      conflictCount: Number(r.conflict_count ?? 0),
      removedCount: Number(r.removed_count ?? 0),
      status: String(r.status ?? 'completed'),
      summary: String(r.summary ?? ''),
      createdAt: String(r.created_at),
    }))
  );
});

api.post('/google-docs/parse-preview', async (req, res) => {
  try {
    const body = req.body as {
      docUrlOrId?: string;
      rawText?: string;
      title?: string;
      googleDocId?: string;
      url?: string;
    };

    let docId = '';
    let title = '';
    let docUrl = '';
    let modifiedTime: string | null = null;
    let plainText = '';

    if (typeof body.rawText === 'string' && body.rawText.trim()) {
      // Direct text preview path (also supports deterministic parser/sync tests)
      const idCandidate = body.googleDocId || body.docUrlOrId || '';
      if (idCandidate) {
        const extracted = extractGoogleDocId(idCandidate);
        if (!extracted.ok) {
          res.status(400).json({ error: extracted.error });
          return;
        }
        docId = extracted.docId;
        docUrl = body.url?.trim() || extracted.normalizedUrl;
      } else {
        docId = `gdoc_local_${crypto.randomBytes(8).toString('hex')}`;
        docUrl = body.url?.trim() || '';
      }
      title = body.title?.trim() || 'Google Docs Import';
      plainText = body.rawText;
    } else {
      const extracted = extractGoogleDocId(String(body.docUrlOrId ?? ''));
      if (!extracted.ok) {
        res.status(400).json({ error: extracted.error });
        return;
      }
      const googleToken = String(req.headers['x-google-access-token'] ?? '').trim();
      if (!googleToken) {
        res.status(401).json({
          error: 'Google account is not connected. Sign in with Google to fetch this document.',
        });
        return;
      }
      const live = await fetchGoogleDocLive(extracted.docId, googleToken);
      docId = live.docId;
      title = body.title?.trim() || live.title;
      docUrl = live.url;
      modifiedTime = live.modifiedTime;
      plainText = live.plainText;
    }

    if (!plainText.trim()) {
      res.status(400).json({
        error: 'The selected Google Doc appears to be empty. Add numbered MCQs and try again.',
      });
      return;
    }

    const parsed = parseGoogleDocContent(plainText);

    const existingSource = db
      .prepare('SELECT * FROM google_document_sources WHERE google_doc_id = ?')
      .get(docId) as Record<string, unknown> | undefined;

    const existingSourceQuestions = db
      .prepare(
        `SELECT id, question_number, original_text, option_a, option_b, option_c, option_d,
                correct_answer, explanation, normalized_hash, google_doc_fingerprint, manually_edited
         FROM questions
         WHERE google_doc_id = ?
         ORDER BY question_number ASC`
      )
      .all(docId) as unknown as ExistingLinkedQuestionRow[];

    const otherBankHashes = db
      .prepare(
        `SELECT q.id, q.normalized_hash, q.source_paper_id, b.name as paper_name, q.google_doc_id
         FROM questions q
         LEFT JOIN question_banks b ON q.source_paper_id = b.id
         WHERE q.google_doc_id IS NULL OR q.google_doc_id != ?`
      )
      .all(docId) as unknown as ExistingBankHashRow[];

    const diff = computeGoogleDocSyncDiff(parsed.items, existingSourceQuestions, otherBankHashes);

    const preview: GoogleDocSyncPreview = {
      googleDocId: docId,
      title,
      url: docUrl,
      modifiedTime,
      contentHash: parsed.contentHash,
      contentChanged: !existingSource || String(existingSource.last_content_hash ?? '') !== parsed.contentHash,
      existingSourceId: existingSource ? String(existingSource.id) : null,
      existingPaperId: existingSource?.paper_id ? String(existingSource.paper_id) : null,
      existingExamPreset: existingSource?.exam_preset ? String(existingSource.exam_preset) : null,
      existingSubjectId: existingSource?.subject_id ? String(existingSource.subject_id) : null,
      header: parsed.header,
      detectedLanguage: parsed.detectedLanguage,
      items: diff.items,
      removedFromDoc: diff.removedFromDoc,
      counts: diff.counts,
    };

    res.json(preview);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Unable to fetch or parse the Google Doc.',
    });
  }
});

api.post('/google-docs/import-sync', (req, res) => {
  const b = req.body as {
    googleDocId?: string;
    title?: string;
    url?: string;
    modifiedTime?: string | null;
    contentHash?: string;
    examPreset?: string;
    subjectId?: string;
    subjectName?: string;
    chapterId?: string | null;
    paperName?: string;
    markRemovedFromDoc?: boolean;
    removedQuestionIds?: string[];
    items?: Array<{
      questionNumber: number;
      originalText: string;
      optionA: string;
      optionB: string;
      optionC: string;
      optionD: string;
      correctAnswer: GoogleDocOptionKey | null;
      explanation?: string | null;
      sectionLabel?: string | null;
      language?: string;
      rawSourceText?: string;
      diffStatus: 'new' | 'unchanged' | 'modified' | 'conflict' | 'duplicate';
      existingQuestionId?: string | null;
      include?: boolean;
      conflictAction?: 'keep_local' | 'use_doc';
    }>;
  };

  const googleDocId = String(b.googleDocId ?? '').trim();
  const title = String(b.title ?? '').trim() || 'Google Docs Question Paper';
  const items = Array.isArray(b.items) ? b.items : [];

  if (!googleDocId) {
    res.status(400).json({ error: 'googleDocId is required.' });
    return;
  }

  const now = new Date().toISOString();
  const examName = String(b.examPreset ?? '').trim();
  const paperTitle = String(b.paperName ?? title).trim() || title;

  // Resolve subject ID safely (support creating/matching preset subject by name when needed)
  let resolvedSubjectId = String(b.subjectId ?? '').trim();
  if (resolvedSubjectId) {
    const found = db.prepare('SELECT id FROM subjects WHERE id = ?').get(resolvedSubjectId);
    if (!found) resolvedSubjectId = '';
  }
  if (!resolvedSubjectId && b.subjectName?.trim()) {
    const byName = db
      .prepare('SELECT id FROM subjects WHERE LOWER(name) = LOWER(?)')
      .get(b.subjectName.trim()) as { id: string } | undefined;
    if (byName) {
      resolvedSubjectId = byName.id;
    } else {
      resolvedSubjectId = genId('sub');
      const code = b.subjectName
        .trim()
        .replace(/[^A-Za-z0-9\s]/g, '')
        .split(/\s+/)
        .map((w) => w[0] ?? '')
        .join('')
        .toUpperCase()
        .slice(0, 6);
      db.prepare('INSERT INTO subjects (id, name, code, description, created_at) VALUES (?, ?, ?, ?, ?)').run(
        resolvedSubjectId,
        b.subjectName.trim(),
        code || 'SUB',
        'Created during Google Docs sync.',
        now
      );
    }
  }
  if (!resolvedSubjectId) resolvedSubjectId = UNCLASSIFIED_SUBJECT_ID;

  const resolvedChapterId = b.chapterId ? String(b.chapterId) : null;

  db.exec('BEGIN');
  try {
    const existingSource = db
      .prepare('SELECT * FROM google_document_sources WHERE google_doc_id = ?')
      .get(googleDocId) as Record<string, unknown> | undefined;

    const isInitialImport = !existingSource;
    const sourceId = existingSource ? String(existingSource.id) : genId('gsrc');
    let paperId = existingSource?.paper_id ? String(existingSource.paper_id) : '';

    if (paperId) {
      const existsPaper = db.prepare('SELECT id FROM question_banks WHERE id = ?').get(paperId);
      if (!existsPaper) paperId = '';
    }

    const detectedLang = detectGoogleDocLanguage(
      items.map((it) => `${it.originalText} ${it.optionA} ${it.optionB}`).join('\n')
    );

    if (!paperId) {
      paperId = genId('paper');
      db.prepare(
        `INSERT INTO question_banks (
          id, name, exam_name, subject_id, chapter_id, year, language,
          total_questions_expected, source_document_id, answer_key_document_id,
          detected_subjects_json, answer_match_summary_json, import_method, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, '[]', '{}', 'google_docs', 'draft', ?, ?)`
      ).run(paperId, paperTitle, examName, resolvedSubjectId, resolvedChapterId, null, detectedLang, items.length, now, now);
    } else {
      db.prepare(
        `UPDATE question_banks
         SET name = ?, exam_name = ?, subject_id = ?, chapter_id = ?, language = ?, updated_at = ?
         WHERE id = ?`
      ).run(paperTitle, examName, resolvedSubjectId, resolvedChapterId, detectedLang, now, paperId);
    }

    let insertedCount = 0;
    let updatedCount = 0;
    let unchangedCount = 0;
    let skippedDuplicateCount = 0;
    let preservedConflictCount = 0;

    const insertQ = db.prepare(
      `INSERT INTO questions (
        id, question_number, original_text, english_translation,
        option_a, option_b, option_c, option_d,
        option_a_en, option_b_en, option_c_en, option_d_en,
        correct_answer, explanation, subject_id, chapter_id, source_paper_id,
        section_label, language, classification_confidence, classification_status,
        difficulty, verification_status, answer_status, flagged_issues_json,
        raw_source_text, page_number, extraction_provider, extraction_status,
        normalized_hash, source_type, google_doc_id, google_doc_fingerprint,
        google_source_id, manually_edited, sync_status, last_synced_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?, ?, ?, NULL, 'google_docs', ?, ?, 'google_docs', ?, ?, ?, 0, 'synced', ?, ?, ?)`
    );

    const updateQ = db.prepare(
      `UPDATE questions SET
        question_number = ?, original_text = ?,
        option_a = ?, option_b = ?, option_c = ?, option_d = ?,
        correct_answer = ?, explanation = ?, subject_id = ?, chapter_id = ?,
        section_label = ?, language = ?, verification_status = ?, answer_status = ?,
        flagged_issues_json = ?, raw_source_text = ?, extraction_status = ?,
        normalized_hash = ?, google_doc_fingerprint = ?, google_source_id = ?,
        manually_edited = 0, sync_status = 'synced', last_synced_at = ?, updated_at = ?
       WHERE id = ?`
    );

    for (let idx = 0; idx < items.length; idx++) {
      const it = items[idx];
      const include = it.include !== false;

      if (it.diffStatus === 'unchanged') {
        unchangedCount++;
        if (it.existingQuestionId) {
          db.prepare("UPDATE questions SET sync_status = 'synced', last_synced_at = ? WHERE id = ?").run(
            now,
            it.existingQuestionId
          );
        }
        continue;
      }

      if (it.diffStatus === 'duplicate' && !include) {
        skippedDuplicateCount++;
        continue;
      }

      if (it.diffStatus === 'conflict') {
        if (it.conflictAction !== 'use_doc' || !include) {
          preservedConflictCount++;
          if (it.existingQuestionId) {
            db.prepare("UPDATE questions SET sync_status = 'conflict', last_synced_at = ? WHERE id = ?").run(
              now,
              it.existingQuestionId
            );
          }
          continue;
        }
      }

      if (!include) continue;

      const origText = String(it.originalText ?? '').trim();
      const optA = String(it.optionA ?? '').trim();
      const optB = String(it.optionB ?? '').trim();
      const optC = String(it.optionC ?? '').trim();
      const optD = String(it.optionD ?? '').trim();
      if (!origText) continue;

      const ans: GoogleDocOptionKey | null =
        it.correctAnswer === 'A' || it.correctAnswer === 'B' || it.correctAnswer === 'C' || it.correctAnswer === 'D'
          ? it.correctAnswer
          : null;
      const explanation = it.explanation ? String(it.explanation).trim() : null;
      const qIssues: string[] = [];
      if (!optA) qIssues.push('Missing Option A');
      if (!optB) qIssues.push('Missing Option B');
      if (!optC) qIssues.push('Missing Option C');
      if (!optD) qIssues.push('Missing Option D');

      const complete = Boolean(origText && optA && optB && optC && optD);
      const extractionStatus = complete ? 'extracted' : 'incomplete';
      const verificationStatus = complete ? 'verified' : 'needs_review';
      const answerStatus = ans ? 'verified' : 'unmatched';
      const qLang = it.language?.trim() || detectGoogleDocLanguage(`${origText} ${optA} ${optB}`);
      const { contentFingerprint, normalizedHash } = computeQuestionFingerprints({
        originalText: origText,
        optionA: optA,
        optionB: optB,
        optionC: optC,
        optionD: optD,
        correctAnswer: ans,
        explanation,
      });

      if ((it.diffStatus === 'modified' || it.diffStatus === 'conflict') && it.existingQuestionId) {
        updateQ.run(
          Number(it.questionNumber || idx + 1),
          origText,
          optA,
          optB,
          optC,
          optD,
          ans,
          explanation,
          resolvedSubjectId,
          resolvedChapterId,
          it.sectionLabel ? String(it.sectionLabel).trim() : null,
          qLang,
          verificationStatus,
          answerStatus,
          JSON.stringify(qIssues),
          String(it.rawSourceText ?? ''),
          extractionStatus,
          normalizedHash,
          contentFingerprint,
          sourceId,
          now,
          now,
          it.existingQuestionId
        );
        updatedCount++;
      } else {
        const qId = genId('q');
        insertQ.run(
          qId,
          Number(it.questionNumber || idx + 1),
          origText,
          optA,
          optB,
          optC,
          optD,
          ans,
          explanation,
          resolvedSubjectId,
          resolvedChapterId,
          paperId,
          it.sectionLabel ? String(it.sectionLabel).trim() : null,
          qLang,
          resolvedSubjectId === UNCLASSIFIED_SUBJECT_ID ? 'unclassified' : 'manual',
          verificationStatus,
          answerStatus,
          JSON.stringify(qIssues),
          String(it.rawSourceText ?? ''),
          extractionStatus,
          normalizedHash,
          googleDocId,
          contentFingerprint,
          sourceId,
          now,
          now,
          now
        );
        insertedCount++;
      }
    }

    // Never auto-delete questions removed from the Google Doc; optionally flag their sync_status so user knows
    const removedIds = Array.isArray(b.removedQuestionIds) ? b.removedQuestionIds.map(String) : [];
    if (b.markRemovedFromDoc !== false && removedIds.length > 0) {
      const markRemoved = db.prepare(
        "UPDATE questions SET sync_status = 'removed_from_doc', last_synced_at = ? WHERE id = ? AND google_doc_id = ?"
      );
      for (const rId of removedIds) {
        markRemoved.run(now, rId, googleDocId);
      }
    }

    const totalLinkedRow = db
      .prepare('SELECT COUNT(*) as c FROM questions WHERE google_doc_id = ?')
      .get(googleDocId) as { c: number };
    const totalLinkedCount = Number(totalLinkedRow?.c ?? 0);

    const sourceStatus = preservedConflictCount > 0 ? 'needs_review' : 'synced';
    const docUrl = String(b.url ?? '').trim() || `https://docs.google.com/document/d/${googleDocId}/edit`;

    db.prepare(
      `INSERT INTO google_document_sources (
        id, google_doc_id, title, url, exam_preset, subject_id, chapter_id, paper_id,
        last_modified_time, last_content_hash, last_synced_at, question_count,
        status, last_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
      ON CONFLICT(google_doc_id) DO UPDATE SET
        title = excluded.title,
        url = excluded.url,
        exam_preset = excluded.exam_preset,
        subject_id = excluded.subject_id,
        chapter_id = excluded.chapter_id,
        paper_id = excluded.paper_id,
        last_modified_time = excluded.last_modified_time,
        last_content_hash = excluded.last_content_hash,
        last_synced_at = excluded.last_synced_at,
        question_count = excluded.question_count,
        status = excluded.status,
        last_error = NULL,
        updated_at = excluded.updated_at`
    ).run(
      sourceId,
      googleDocId,
      title,
      docUrl,
      examName,
      resolvedSubjectId,
      resolvedChapterId,
      paperId,
      b.modifiedTime ? String(b.modifiedTime) : null,
      String(b.contentHash ?? ''),
      now,
      totalLinkedCount,
      sourceStatus,
      now,
      now
    );

    const summaryParts = [
      `${insertedCount} new`,
      `${updatedCount} updated`,
      `${unchangedCount} unchanged`,
    ];
    if (skippedDuplicateCount > 0) summaryParts.push(`${skippedDuplicateCount} duplicate(s) skipped`);
    if (preservedConflictCount > 0) summaryParts.push(`${preservedConflictCount} manual edit(s) preserved`);
    if (removedIds.length > 0) summaryParts.push(`${removedIds.length} kept locally after removal from doc`);

    db.prepare(
      `INSERT INTO google_sync_logs (
        id, source_id, google_doc_id, doc_title, action,
        new_count, updated_count, unchanged_count, duplicate_count, conflict_count, removed_count,
        status, summary, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)`
    ).run(
      genId('glog'),
      sourceId,
      googleDocId,
      title,
      isInitialImport ? 'import' : 'sync',
      insertedCount,
      updatedCount,
      unchangedCount,
      skippedDuplicateCount,
      preservedConflictCount,
      removedIds.length,
      summaryParts.join(' · '),
      now
    );

    refreshPaperSummary(paperId, now);
    db.exec('COMMIT');

    res.json({
      ok: true,
      sourceId,
      paperId,
      insertedCount,
      updatedCount,
      unchangedCount,
      skippedDuplicateCount,
      preservedConflictCount,
      removedKeptLocallyCount: removedIds.length,
      totalLinkedQuestions: totalLinkedCount,
      summary: summaryParts.join(' · '),
    });
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to import/sync Google Doc questions.',
    });
  }
});

api.delete('/google-docs/sources/:id', (req, res) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM google_document_sources WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Linked Google Doc source not found.' });
    return;
  }

  db.exec('BEGIN');
  try {
    // Unlink source cleanly without deleting any questions from the Question Bank
    db.prepare("UPDATE questions SET sync_status = 'local', google_source_id = NULL WHERE google_source_id = ?").run(id);
    db.prepare('DELETE FROM google_document_sources WHERE id = ?').run(id);
    db.exec('COMMIT');
    res.json({ ok: true });
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to unlink Google Doc source.' });
  }
});

// ==================== FIREBASE HEALTH & COMPATIBILITY ====================

api.get('/firebase/health', async (_req, res) => {
  try {
    const report = await runFirebaseServerHealthCheck();
    res.json(report);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Unable to check Firebase connectivity.',
    });
  }
});

app.use('/api', api);

// Explicit JSON 404 for unknown /api/* routes (never fall through to SPA index.html)
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Multer & API error handler
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  res.status(400).json({ error: err.message || 'Request failed.' });
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`MyQuiz AI server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
