import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import sharp, { type Metadata as SharpMetadata } from 'sharp';
import Tesseract, { OEM, PSM, type Worker } from 'tesseract.js';
import { OcrProcessingError } from './ocrErrors.ts';

const require = createRequire(import.meta.url);

export type OcrLanguageOption = 'hin+eng' | 'eng' | 'hin';
export type WorkerHealthState = 'idle' | 'initializing' | 'ready' | 'busy' | 'error';

export interface TesseractOcrOptions {
  language?: string;
  preprocess?: boolean;
  timeoutMs?: number;
  pageNumber?: number;
  /** Internal testing/override hook — never populated from untrusted HTTP input */
  langPathOverride?: string;
  /** Internal testing hook to bypass bundled local staging */
  skipBundledStage?: boolean;
}

export interface TesseractOcrResult {
  text: string;
  confidence: number;
  language: string;
  provider: 'tesseract';
  durationMs: number;
  preprocessingApplied: string[];
  detectedRotationDeg: number;
  lowConfidence: boolean;
  warnings: string[];
  workerReused: boolean;
}

export interface TesseractHealthReport {
  packageAvailable: boolean;
  packageVersion: string;
  workerStatus: WorkerHealthState;
  workerLanguage: string | null;
  queueDepth: number;
  englishModelAvailable: boolean;
  hindiModelAvailable: boolean;
  languageDataMethod: 'bundled_local_cache' | 'remote_cdn';
  cachedLanguages: string[];
  lastError: string | null;
  noWindowsExecutableRequired: true;
}

const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB decoded cap
const MAX_IMAGE_PIXELS = 25_000_000; // ~5000x5000 cap to protect WASM memory
const DEFAULT_OCR_TIMEOUT_MS = 45_000;
const WORKER_IDLE_TIMEOUT_MS = 45_000;
const LOW_CONFIDENCE_THRESHOLD = 55;

function getTessdataDir(): string {
  return path.resolve(process.cwd(), 'data', 'tessdata');
}

function getInstalledPackageVersion(pkgName: string): string {
  try {
    const pkg = require(`${pkgName}/package.json`) as { version?: string };
    return pkg?.version ?? 'unknown';
  } catch {
    return 'unavailable';
  }
}

function resolveBundledTrainedDataPath(langCode: 'eng' | 'hin'): string | null {
  try {
    const pkgJsonPath = require.resolve(`@tesseract.js-data/${langCode}/package.json`);
    const pkgDir = path.dirname(pkgJsonPath);
    const candidates = [
      path.join(pkgDir, '4.0.0_best_int', `${langCode}.traineddata.gz`),
      path.join(pkgDir, '4.0.0', `${langCode}.traineddata.gz`),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Stages bundled .traineddata.gz language files into local data/tessdata once
 * so Tesseract.js never re-downloads models per page or depends on external CDNs.
 */
export function ensureBundledLanguageModels(): {
  tessdataDir: string;
  englishAvailable: boolean;
  hindiAvailable: boolean;
  cachedLanguages: string[];
} {
  const tessdataDir = getTessdataDir();
  fs.mkdirSync(tessdataDir, { recursive: true });

  for (const lang of ['eng', 'hin'] as const) {
    const targetGz = path.join(tessdataDir, `${lang}.traineddata.gz`);
    const targetRaw = path.join(tessdataDir, `${lang}.traineddata`);
    if (!fs.existsSync(targetGz) && !fs.existsSync(targetRaw)) {
      const bundled = resolveBundledTrainedDataPath(lang);
      if (bundled) {
        fs.copyFileSync(bundled, targetGz);
      }
    }
  }

  const files = fs.existsSync(tessdataDir) ? fs.readdirSync(tessdataDir) : [];
  const cachedSet = new Set<string>();
  for (const f of files) {
    const m = f.match(/^([a-z_]+)\.traineddata(?:\.gz)?$/i);
    if (m) cachedSet.add(m[1].toLowerCase());
  }

  return {
    tessdataDir,
    englishAvailable: cachedSet.has('eng'),
    hindiAvailable: cachedSet.has('hin'),
    cachedLanguages: Array.from(cachedSet).sort(),
  };
}

// Managed singleton worker + sequential FIFO queue to prevent WASM memory exhaustion
let sharedWorker: Worker | null = null;
let sharedWorkerLang: string | null = null;
let sharedWorkerLangPath: string | null = null;
let workerState: WorkerHealthState = 'idle';
let lastWorkerError: string | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let pendingQueueCount = 0;
let queueTail: Promise<void> = Promise.resolve();

function clearIdleTimer(): void {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdleTermination(): void {
  clearIdleTimer();
  idleTimer = setTimeout(() => {
    if (pendingQueueCount === 0 && sharedWorker) {
      void terminateTesseractWorker();
    }
  }, WORKER_IDLE_TIMEOUT_MS);
  if (typeof idleTimer.unref === 'function') {
    idleTimer.unref();
  }
}

export async function terminateTesseractWorker(): Promise<void> {
  clearIdleTimer();
  const w = sharedWorker;
  sharedWorker = null;
  sharedWorkerLang = null;
  sharedWorkerLangPath = null;
  workerState = 'idle';
  if (w) {
    try {
      await w.terminate();
    } catch {
      // ignore termination errors on already-exited workers
    }
  }
}

// Ensure clean worker termination on server shutdown
let shutdownHooksRegistered = false;
function registerShutdownHooks(): void {
  if (shutdownHooksRegistered) return;
  shutdownHooksRegistered = true;
  const cleanup = () => {
    void terminateTesseractWorker();
  };
  process.once('SIGTERM', cleanup);
  process.once('SIGINT', cleanup);
}
registerShutdownHooks();

function enqueueOcrTask<T>(task: () => Promise<T>): Promise<T> {
  pendingQueueCount += 1;
  clearIdleTimer();
  const run = queueTail.then(task, task);
  queueTail = run.then(
    () => {
      pendingQueueCount = Math.max(0, pendingQueueCount - 1);
      if (pendingQueueCount === 0 && sharedWorker) {
        scheduleIdleTermination();
      }
    },
    () => {
      pendingQueueCount = Math.max(0, pendingQueueCount - 1);
      if (pendingQueueCount === 0 && sharedWorker) {
        scheduleIdleTermination();
      }
    }
  );
  return run;
}

function classifyTesseractError(err: unknown, contextLabel: string): OcrProcessingError {
  if (err instanceof OcrProcessingError) return err;
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();

  if (lower.includes('timeout') || lower.includes('timed out')) {
    return new OcrProcessingError(
      `${contextLabel}: Tesseract OCR timed out. Try a clearer image or retry this page.`,
      504,
      true
    );
  }
  if (
    lower.includes('enotfound') ||
    lower.includes('econnrefused') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('fetch failed') ||
    lower.includes('network') ||
    lower.includes('getaddrinfo') ||
    lower.includes('http error') ||
    lower.includes('failed to fetch')
  ) {
    return new OcrProcessingError(
      `${contextLabel}: Network failure while loading OCR language data (${raw}).`,
      503,
      true
    );
  }
  if (
    lower.includes('enoent') ||
    lower.includes('traineddata') ||
    lower.includes('failed loading language') ||
    lower.includes('missing language model') ||
    lower.includes('cannot open')
  ) {
    return new OcrProcessingError(
      `${contextLabel}: Required OCR language model is missing or unreadable (${raw}).`,
      500,
      false
    );
  }
  if (
    lower.includes('out of memory') ||
    lower.includes('oom') ||
    lower.includes('allocation failed') ||
    lower.includes('memory')
  ) {
    return new OcrProcessingError(
      `${contextLabel}: OCR ran out of memory while processing this image. Try lowering image resolution and retrying.`,
      503,
      true
    );
  }
  if (
    lower.includes('unsupported image') ||
    lower.includes('input buffer contains unsupported') ||
    lower.includes('corrupt') ||
    lower.includes('premature end') ||
    lower.includes('vips')
  ) {
    return new OcrProcessingError(
      `${contextLabel}: Invalid or corrupted image file (${raw}).`,
      400,
      false
    );
  }
  return new OcrProcessingError(`${contextLabel}: ${raw || 'Tesseract OCR processing failed.'}`, 500, true);
}

/**
 * Estimates small tilt skew (-12° to +12°) using horizontal ink-projection variance
 * on a lightweight downsampled grayscale bitmap. Fast (<15ms), pure JS, zero disk writes.
 */
async function estimateSmallSkewAngle(grayBuffer: Buffer): Promise<number> {
  try {
    const { data, info } = await sharp(grayBuffer)
      .resize({ width: 480, withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true });

    const w = info.width;
    const h = info.height;
    if (w < 40 || h < 40) return 0;

    // Collect dark ink pixel coordinates (adaptive threshold)
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i];
    const mean = sum / data.length;
    const threshold = Math.min(200, Math.max(90, mean - 22));

    const ptsX: number[] = [];
    const ptsY: number[] = [];
    for (let y = 0; y < h; y++) {
      const rowOffset = y * w;
      for (let x = 0; x < w; x++) {
        if (data[rowOffset + x] < threshold) {
          ptsX.push(x - w / 2);
          ptsY.push(y - h / 2);
        }
      }
    }

    if (ptsX.length < 150) return 0;

    const scoreAngle = (deg: number): number => {
      const rad = (deg * Math.PI) / 180;
      const sin = Math.sin(rad);
      const cos = Math.cos(rad);
      const diag = Math.ceil(Math.hypot(w, h)) + 20;
      const bins = new Int32Array(diag);
      const offset = Math.floor(diag / 2);
      for (let i = 0; i < ptsX.length; i++) {
        const yr = Math.round(ptsX[i] * sin + ptsY[i] * cos) + offset;
        if (yr >= 0 && yr < bins.length) bins[yr] += 1;
      }
      let energy = 0;
      for (let i = 0; i < bins.length; i++) {
        const v = bins[i];
        energy += v * v;
      }
      return energy;
    };

    const zeroScore = scoreAngle(0);
    let bestAngle = 0;
    let bestScore = zeroScore;

    // Coarse scan -12°..+12° step 2°
    for (let deg = -12; deg <= 12; deg += 2) {
      if (deg === 0) continue;
      const sc = scoreAngle(deg);
      if (sc > bestScore) {
        bestScore = sc;
        bestAngle = deg;
      }
    }

    // Fine refine ±1° and ±0.5° around bestAngle
    if (bestAngle !== 0) {
      for (const delta of [-1, -0.5, 0.5, 1]) {
        const candidate = bestAngle + delta;
        const sc = scoreAngle(candidate);
        if (sc > bestScore) {
          bestScore = sc;
          bestAngle = candidate;
        }
      }
    }

    // Only deskew if projection energy improves meaningfully (>5%) and angle is at least 1.5°
    if (Math.abs(bestAngle) >= 1.5 && bestScore > zeroScore * 1.05) {
      return bestAngle;
    }
    return 0;
  } catch {
    return 0;
  }
}

export async function preprocessImageForOcr(
  inputBuffer: Buffer,
  enablePreprocess: boolean,
  contextLabel: string
): Promise<{
  buffer: Buffer;
  steps: string[];
  deskewAngle: number;
  width: number;
  height: number;
}> {
  if (!Buffer.isBuffer(inputBuffer) || inputBuffer.length === 0) {
    throw new OcrProcessingError(`${contextLabel}: Empty image buffer.`, 400, false);
  }
  if (inputBuffer.length > MAX_IMAGE_BYTES) {
    throw new OcrProcessingError(
      `${contextLabel}: Image exceeds the 15 MB per-page safety limit.`,
      413,
      false
    );
  }

  let meta: SharpMetadata;
  try {
    meta = await sharp(inputBuffer, { limitInputPixels: MAX_IMAGE_PIXELS }).metadata();
  } catch (err) {
    throw classifyTesseractError(err, contextLabel);
  }

  if (!meta.width || !meta.height) {
    throw new OcrProcessingError(`${contextLabel}: Unreadable image dimensions.`, 400, false);
  }
  if (meta.width * meta.height > MAX_IMAGE_PIXELS) {
    throw new OcrProcessingError(
      `${contextLabel}: Image resolution (${meta.width}x${meta.height}) exceeds safe memory limits.`,
      413,
      false
    );
  }

  if (!enablePreprocess) {
    const normalizedPng = await sharp(inputBuffer, { limitInputPixels: MAX_IMAGE_PIXELS })
      .rotate()
      .png()
      .toBuffer();
    return {
      buffer: normalizedPng,
      steps: ['exif-orient'],
      deskewAngle: 0,
      width: meta.width,
      height: meta.height,
    };
  }

  const steps: string[] = [];

  // Step 1: Auto-orient via EXIF + flatten transparency to crisp white + grayscale + resolution normalization
  let pipeline = sharp(inputBuffer, { limitInputPixels: MAX_IMAGE_PIXELS })
    .rotate()
    .flatten({ background: '#ffffff' })
    .grayscale();
  steps.push('grayscale');

  let targetWidth = meta.width;
  if (meta.width < 1100) {
    // Upscale low-res scans/screenshots to ~1600px wide for sharper Devanagari & math recognition
    targetWidth = Math.min(1800, Math.round(meta.width * 2));
    pipeline = pipeline.resize({ width: targetWidth, kernel: sharp.kernel.lanczos3 });
    steps.push(`upscale:${targetWidth}px`);
  } else if (meta.width > 2200 || meta.height > 3000) {
    pipeline = pipeline.resize({ width: 2000, height: 2800, fit: 'inside', withoutEnlargement: true });
    steps.push('downscale-cap');
  }

  // Gentle stroke-preserving contrast normalization (avoids clipping thin Devanagari matras or parentheses)
  pipeline = pipeline.normalize().sharpen({ sigma: 0.5 });
  steps.push('contrast-enhance');

  let processed = await pipeline.png().toBuffer();

  // Small-angle deskew (-12°..+12°)
  const skewAngle = await estimateSmallSkewAngle(processed);
  if (skewAngle !== 0) {
    processed = await sharp(processed)
      .rotate(skewAngle, { background: '#ffffff' })
      .png()
      .toBuffer();
    steps.push(`deskew:${skewAngle}deg`);
  }

  const finalMeta = await sharp(processed).metadata();
  return {
    buffer: processed,
    steps,
    deskewAngle: skewAngle,
    width: finalMeta.width ?? meta.width,
    height: finalMeta.height ?? meta.height,
  };
}

async function verifyRemoteLangPathReachable(
  language: string,
  langPath: string,
  contextLabel: string
): Promise<void> {
  const base = langPath.replace(/\/+$/, '');
  const codes = language.split('+');
  for (const code of codes) {
    const url = `${base}/${code}.traineddata.gz`;
    try {
      const res = await fetch(url, {
        method: 'HEAD',
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok && res.status !== 405) {
        throw new OcrProcessingError(
          `${contextLabel}: Network failure while loading OCR language data (${code}.traineddata.gz returned HTTP ${res.status}).`,
          503,
          true
        );
      }
    } catch (err) {
      if (err instanceof OcrProcessingError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      throw new OcrProcessingError(
        `${contextLabel}: Network failure while loading OCR language data from remote host (${msg}).`,
        503,
        true
      );
    }
  }
}

async function getOrCreateWorker(
  language: string,
  langPath: string,
  contextLabel: string
): Promise<{ worker: Worker; reused: boolean }> {
  if (sharedWorker && sharedWorkerLang === language && sharedWorkerLangPath === langPath) {
    return { worker: sharedWorker, reused: true };
  }

  // Safely terminate any prior worker initialized for a different language/path
  if (sharedWorker) {
    await terminateTesseractWorker();
  }

  workerState = 'initializing';
  lastWorkerError = null;

  try {
    const isRemote = /^https?:\/\//i.test(langPath);
    if (isRemote) {
      await verifyRemoteLangPathReachable(language, langPath, contextLabel);
    }

    const worker = await runWithTimeout(
      Tesseract.createWorker(language, OEM.LSTM_ONLY, {
        langPath,
        cachePath: isRemote ? getTessdataDir() : langPath,
        cacheMethod: isRemote ? 'write' : 'none',
        gzip: true,
        errorHandler: (err) => {
          lastWorkerError = err instanceof Error ? err.message : String(err);
        },
      }),
      20_000,
      () => terminateTesseractWorker(),
      contextLabel
    );

    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
      preserve_interword_spaces: '1',
      user_defined_dpi: '300',
    });

    sharedWorker = worker;
    sharedWorkerLang = language;
    sharedWorkerLangPath = langPath;
    workerState = 'ready';
    return { worker, reused: false };
  } catch (err) {
    workerState = 'error';
    const classified = classifyTesseractError(err, contextLabel);
    lastWorkerError = classified.message;
    await terminateTesseractWorker();
    throw classified;
  }
}

async function runWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout: () => Promise<void>,
  contextLabel: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(async () => {
      try {
        await onTimeout();
      } catch {
        // ignore cleanup error
      }
      reject(
        new OcrProcessingError(
          `${contextLabel}: Tesseract OCR exceeded the ${Math.round(timeoutMs / 1000)}s timeout limit. Retry this page.`,
          504,
          true
        )
      );
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function countMeaningfulChars(text: string): number {
  const matches = text.match(/[A-Za-z0-9\u0900-\u097F]/g);
  return matches ? matches.length : 0;
}

/**
 * Recognizes text from a single image buffer using cloud-local Tesseract.js WASM.
 * Uses sequential queue locking, lazy worker init, worker reuse, and in-memory preprocessing.
 */
export async function recognizeImageWithTesseract(
  inputBuffer: Buffer,
  options: TesseractOcrOptions = {}
): Promise<TesseractOcrResult> {
  const startedAt = Date.now();
  const language = (options.language ?? 'hin+eng').trim() || 'hin+eng';
  const enablePreprocess = options.preprocess !== false;
  const timeoutMs = options.timeoutMs ?? DEFAULT_OCR_TIMEOUT_MS;
  const pageTag = options.pageNumber ? `Page ${options.pageNumber}` : 'Image';
  const contextLabel = `Tesseract OCR (${pageTag})`;

  // Validate requested language format (allow e.g. eng, hin, hin+eng; block path injection)
  if (!/^[a-z_]+(?:\+[a-z_]+)*$/i.test(language)) {
    throw new OcrProcessingError(`${contextLabel}: Invalid OCR language code "${language}".`, 400, false);
  }

  let langPath = options.langPathOverride;
  if (!langPath) {
    const staged = options.skipBundledStage
      ? { tessdataDir: getTessdataDir(), cachedLanguages: [] as string[] }
      : ensureBundledLanguageModels();
    langPath = staged.tessdataDir;

    // Verify every requested language model exists locally before invoking WASM
    const parts = language.split('+');
    const missing = parts.filter((code) => {
      const gz = path.join(langPath!, `${code}.traineddata.gz`);
      const raw = path.join(langPath!, `${code}.traineddata`);
      return !fs.existsSync(gz) && !fs.existsSync(raw);
    });
    if (missing.length > 0) {
      throw new OcrProcessingError(
        `${contextLabel}: Missing language model(s): ${missing.join(', ')}. Available local models: ${
          staged.cachedLanguages.join(', ') || 'none'
        }.`,
        500,
        false
      );
    }
  } else if (!/^https?:\/\//i.test(langPath)) {
    // Local path override: confirm every requested model exists
    const parts = language.split('+');
    const missing = parts.filter((code) => {
      const gz = path.join(langPath!, `${code}.traineddata.gz`);
      const raw = path.join(langPath!, `${code}.traineddata`);
      return !fs.existsSync(gz) && !fs.existsSync(raw);
    });
    if (missing.length > 0) {
      throw new OcrProcessingError(
        `${contextLabel}: Missing language model(s) (${missing.join(', ')}) in ${path.basename(langPath)}.`,
        500,
        false
      );
    }
  }

  // Preprocess image in-memory BEFORE entering the worker queue (never modifies original file)
  const prep = await preprocessImageForOcr(inputBuffer, enablePreprocess, contextLabel);

  return enqueueOcrTask(async () => {
    const { worker, reused } = await getOrCreateWorker(language, langPath!, contextLabel);
    workerState = 'busy';

    try {
      const recognizeOne = async (buf: Buffer) => {
        const res = await runWithTimeout(
          worker.recognize(buf),
          timeoutMs,
          () => terminateTesseractWorker(),
          contextLabel
        );
        return {
          text: (res.data.text ?? '').trim(),
          confidence: Math.round(Number(res.data.confidence ?? 0)),
        };
      };

      let best = await recognizeOne(prep.buffer);
      let appliedRotation = prep.deskewAngle;

      // If initial confidence is poor or nearly blank, test 270° (90° CW undo), 90° (90° CCW undo), and 180° rotated scans automatically
      if (enablePreprocess && (best.confidence < 60 || countMeaningfulChars(best.text) < 20)) {
        for (const angle of [270, 90, 180]) {
          const rotatedBuf = await sharp(prep.buffer)
            .rotate(angle, { background: '#ffffff' })
            .png()
            .toBuffer();
          const candidate = await recognizeOne(rotatedBuf);
          const candidateScore =
            candidate.confidence * Math.min(1.8, Math.max(0.25, countMeaningfulChars(candidate.text) / 35));
          const bestScore =
            best.confidence * Math.min(1.8, Math.max(0.25, countMeaningfulChars(best.text) / 35));
          if (candidateScore > bestScore + 8 && countMeaningfulChars(candidate.text) >= countMeaningfulChars(best.text)) {
            best = candidate;
            appliedRotation = angle;
            if (best.confidence >= 72) break;
          }
        }
        if (appliedRotation !== prep.deskewAngle) {
          prep.steps.push(`auto-rotate:${appliedRotation}deg`);
        }
      }

      workerState = sharedWorker ? 'ready' : 'idle';
      const warnings: string[] = [];
      const lowConfidence = best.confidence < LOW_CONFIDENCE_THRESHOLD;
      if (!best.text) {
        warnings.push('No readable text detected on this page — inspect source image manually.');
      } else if (lowConfidence) {
        warnings.push(
          `Low OCR confidence (${best.confidence}%) — image may be blurry, skewed, or degraded. Verify extracted text manually.`
        );
      }

      return {
        text: best.text,
        confidence: best.confidence,
        language,
        provider: 'tesseract',
        durationMs: Date.now() - startedAt,
        preprocessingApplied: prep.steps,
        detectedRotationDeg: appliedRotation,
        lowConfidence,
        warnings,
        workerReused: reused,
      };
    } catch (err) {
      const classified = classifyTesseractError(err, contextLabel);
      lastWorkerError = classified.message;
      workerState = sharedWorker ? 'error' : 'idle';
      throw classified;
    }
  });
}

export function getTesseractHealth(): TesseractHealthReport {
  const version = getInstalledPackageVersion('tesseract.js');
  const packageAvailable = version !== 'unavailable';
  const staged = ensureBundledLanguageModels();

  return {
    packageAvailable,
    packageVersion: version,
    workerStatus: workerState,
    workerLanguage: sharedWorkerLang,
    queueDepth: pendingQueueCount,
    englishModelAvailable: staged.englishAvailable,
    hindiModelAvailable: staged.hindiAvailable,
    languageDataMethod: 'bundled_local_cache',
    cachedLanguages: staged.cachedLanguages,
    lastError: lastWorkerError,
    noWindowsExecutableRequired: true,
  };
}
