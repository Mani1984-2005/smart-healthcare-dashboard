import { createWorker } from 'tesseract.js';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { Blob } from 'node:buffer';

import { env } from '../config/env.js';
import { createConcurrencyLimiter } from '../utils/concurrencyLimiter.js';
import { logger } from '../utils/logger.js';

let workerPromise = null;
const customOcrEngines = new Map();

const ocrLimiter = createConcurrencyLimiter({
  maxConcurrent: env.maxConcurrentOcr,
  maxQueueWaitMs: env.maxOcrQueueWaitMs,
  busyCode: 'OCR_BUSY',
  busyMessage: 'OCR service is busy. Please retry shortly.',
});

function createAbortError(message, code = 'OCR_ABORTED') {
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = code;
  return err;
}

function throwIfAborted(signal, contextMessage = 'OCR operation aborted') {
  if (signal?.aborted) {
    const reasonMsg =
      signal.reason instanceof Error
        ? signal.reason.message
        : typeof signal.reason === 'string' && signal.reason.trim()
          ? signal.reason
          : contextMessage;
    throw createAbortError(reasonMsg, 'OCR_ABORTED');
  }
}

export function isAbortError(err) {
  return Boolean(
    err &&
      (err.name === 'AbortError' ||
        err.name === 'TimeoutError' ||
        err.code === 'OCR_ABORTED' ||
        err.code === 'ABORT_ERR')
  );
}

/**
 * Combines an optional caller AbortSignal with an upper-bound timeout signal.
 * Returns a cleanup callback to avoid leaking timers or event listeners.
 */
function combineAbortSignals(callerSignal, timeoutMs) {
  const controller = new AbortController();
  let timer = null;

  const abortWith = (err) => {
    if (!controller.signal.aborted) {
      controller.abort(err);
    }
  };

  const onCallerAbort = () => {
    const raw = callerSignal?.reason;
    const reason = isAbortError(raw)
      ? raw
      : createAbortError(
          raw instanceof Error
            ? raw.message
            : typeof raw === 'string' && raw.trim()
              ? raw
              : 'OCR request aborted by caller',
          'OCR_ABORTED'
        );
    abortWith(reason);
  };

  if (callerSignal?.aborted) {
    onCallerAbort();
  } else if (callerSignal) {
    callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }

  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      const err = new Error(`PaddleOCR request timed out after ${timeoutMs}ms`);
      err.name = 'TimeoutError';
      err.code = 'OCR_TIMEOUT';
      abortWith(err);
    }, timeoutMs);
    timer.unref?.();
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (callerSignal) {
        callerSignal.removeEventListener('abort', onCallerAbort);
      }
    },
  };
}

export function getOcrConcurrencyStats() {
  return ocrLimiter.getStats();
}

export function __configureOcrConcurrencyForTests({ maxConcurrent, maxQueueWaitMs } = {}) {
  ocrLimiter.configure({ maxConcurrent, maxQueueWaitMs });
}

export function resolvePaddleOcrTimeoutMs() {
  return env.paddleOcrTimeoutMs;
}

/**
 * Registers a pluggable OCR engine runner for modular engine extensibility.
 */
export function registerOcrEngine(name, runner) {
  if (typeof name !== 'string' || !name.trim() || typeof runner !== 'function') {
    throw new Error('registerOcrEngine requires a non-empty name and runner function');
  }
  customOcrEngines.set(name.toLowerCase().trim(), runner);
}

export function getOcrEngineInfo() {
  return {
    configuredEngine: env.ocrEngine,
    fallbackToTesseract: Boolean(env.ocrFallbackToTesseract),
    language: env.ocrLang,
    registeredEngines: ['tesseract', 'paddleocr', ...customOcrEngines.keys()],
  };
}

const TESSERACT_CACHE_DIR = path.join(os.tmpdir(), 'medicare-tesseract-cache');

async function getWorker() {
  if (!workerPromise) {
    workerPromise = fs
      .mkdir(TESSERACT_CACHE_DIR, { recursive: true })
      .then(() => createWorker(env.ocrLang, 1, { cachePath: TESSERACT_CACHE_DIR }))
      .then(async (worker) => {
        if (typeof worker.setParameters === 'function') {
          await worker
            .setParameters({
              tessedit_pageseg_mode: '6',
              preserve_interword_spaces: '1',
            })
            .catch(() => {});
        }
        return worker;
      })
      .catch((err) => {
        workerPromise = null;
        throw err;
      });
  }

  return workerPromise;
}

async function runTesseractOcr(imagePath, { signal } = {}) {
  // Honest cancellation boundary: tesseract.js worker recognize() does not
  // support reliable mid-page abort, so check before starting and after return.
  throwIfAborted(signal, 'Tesseract OCR aborted before recognition started');
  const start = Date.now();
  const worker = await getWorker();
  throwIfAborted(signal, 'Tesseract OCR aborted after worker initialization');

  try {
    const { data } = await worker.recognize(imagePath);
    throwIfAborted(signal, 'Tesseract OCR aborted before returning result');
    const durationMs = Date.now() - start;

    const words = Array.isArray(data.words) ? data.words : [];
    const wordCount = words.length;
    const lowConfidenceWordCount = words.filter(
      (w) => typeof w?.confidence === 'number' && w.confidence < 70
    ).length;
    const lowConfidenceRatio =
      wordCount > 0 ? Number((lowConfidenceWordCount / wordCount).toFixed(2)) : null;
    const overallConf =
      typeof data.confidence === 'number' && !Number.isNaN(data.confidence)
        ? Number(data.confidence.toFixed(2))
        : null;
    const suspectedHandwriting =
      (overallConf !== null && overallConf < 60 && wordCount >= 3) ||
      (lowConfidenceRatio !== null && lowConfidenceRatio >= 0.45 && wordCount >= 4);

    // Never log raw prescription text — log only safe telemetry
    logger.info('Tesseract OCR completed', {
      durationMs,
      confidence: overallConf,
      wordCount,
      lowConfidenceWordCount,
    });

    return {
      text: (data.text || '').trim(),
      confidence: overallConf,
      durationMs,
      engine: 'tesseract.js',
      diagnostics: {
        wordCount,
        lowConfidenceWordCount,
        lowConfidenceRatio,
        suspectedHandwriting,
      },
    };
  } catch (err) {
    logger.error('Tesseract OCR failed', {
      error: err.message,
    });

    throw err;
  }
}

// Runner used for direct `tesseract` engine mode and for the optional
// PaddleOCR fallback (see the test seam below).
let tesseractRunner = runTesseractOcr;

async function runPaddleOcr(imagePath, { signal } = {}) {
  throwIfAborted(signal, 'PaddleOCR aborted before request started');
  const start = Date.now();

  if (!env.paddleOcrToken) {
    throw new Error('PaddleOCR API token is not configured');
  }

  const imageBuffer = await fs.readFile(imagePath);
  throwIfAborted(signal, 'PaddleOCR aborted after reading image');
  const formData = new FormData();

  // The PaddleOCR service validates the declared content type against the
  // actual image format, so derive it from the real file extension.
  const mimeByExt = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
  };
  const blobType =
    mimeByExt[path.extname(imagePath).toLowerCase()] || 'image/png';

  formData.append(
    'file',
    new Blob([imageBuffer], { type: blobType }),
    path.basename(imagePath)
  );

  const timeoutMs = resolvePaddleOcrTimeoutMs();
  const { signal: combinedSignal, cleanup } = combineAbortSignals(signal, timeoutMs);

  let response;
  let result;
  try {
    response = await fetch(`${env.paddleOcrUrl}/ocr`, {
      method: 'POST',
      headers: {
        'X-API-Key': env.paddleOcrToken,
      },
      body: formData,
      signal: combinedSignal,
    });

    if (!response.ok) {
      throw new Error(`PaddleOCR request failed with HTTP ${response.status}`);
    }

    result = await response.json();
  } finally {
    cleanup();
  }

  throwIfAborted(signal, 'PaddleOCR aborted before accepting response');

  if (result.success !== true || typeof result.text !== 'string') {
    throw new Error('PaddleOCR returned an invalid response');
  }

  const durationMs = Date.now() - start;

  logger.info('PaddleOCR completed', {
    durationMs,
    confidence: result.confidence ?? null,
    lineCount: result.line_count ?? null,
  });

  return {
    text: result.text.trim(),
    confidence: result.confidence ?? null,
    durationMs,
    engine: 'PaddleOCR',
  };
}

export async function runImageOcr(imagePath, { signal } = {}) {
  throwIfAborted(signal, 'OCR aborted before acquiring concurrency slot');

  return ocrLimiter.run(
    async () => {
      throwIfAborted(signal, 'OCR aborted before engine dispatch');
      const engineKey = String(env.ocrEngine || 'tesseract').toLowerCase().trim();

      if (customOcrEngines.has(engineKey)) {
        return customOcrEngines.get(engineKey)(imagePath, { signal });
      }

      if (engineKey === 'tesseract') {
        return tesseractRunner(imagePath, { signal });
      }

      if (engineKey !== 'paddleocr') {
        throw new Error(`Unsupported OCR engine: ${env.ocrEngine}`);
      }

      try {
        return await runPaddleOcr(imagePath, { signal });
      } catch (err) {
        // Never trigger Tesseract fallback after caller abort or timeout.
        if (signal?.aborted || isAbortError(err)) {
          logger.warn('PaddleOCR aborted or timed out — skipping Tesseract fallback', {
            error: err.message,
            code: err.code || err.name,
          });
          throw err;
        }

        logger.error('PaddleOCR failed', {
          error: err.message,
          fallbackEnabled: env.ocrFallbackToTesseract,
        });

        if (!env.ocrFallbackToTesseract) {
          throw err;
        }

        logger.warn('Using Tesseract fallback');

        return tesseractRunner(imagePath, { signal });
      }
    },
    { signal }
  );
}

// ---------------------------------------------------------------------
// Test seam: lets automated tests substitute the Tesseract runner so the
// fallback decision logic can be verified without downloading language
// data. Production behavior is unchanged (the real runner is the default).
// ---------------------------------------------------------------------
export function __setTesseractRunnerForTests(runner) {
  tesseractRunner = runner || runTesseractOcr;
}
const execFileAsync = promisify(execFile);
let execFileRunner = execFileAsync;

export function __setExecFileRunnerForTests(runner) {
  execFileRunner = runner || execFileAsync;
}

const SCANNED_PDF_MIN_TEXT_CHARS = 20;
const DEFAULT_MAX_SCANNED_PDF_PAGES = 10;

/**
 * Resolves the Ghostscript executable across Windows and POSIX platforms.
 * Precedence:
 *   1. Explicit GHOSTSCRIPT_PATH (or GS_PATH) environment variable
 *   2. PATH-based discovery (Windows: gswin64c.exe / gswin32c.exe / gs; POSIX: gs)
 */
export async function resolveGhostscriptExecutable() {
  const explicit = (process.env.GHOSTSCRIPT_PATH || process.env.GS_PATH || '').trim();
  if (explicit) {
    try {
      await execFileRunner(explicit, ['--version'], { timeout: 5000 });
      return explicit;
    } catch (err) {
      throw new Error(
        `Configured Ghostscript executable "${explicit}" failed to execute: ${err.message}`
      );
    }
  }

  const candidates =
    process.platform === 'win32'
      ? ['gswin64c.exe', 'gswin64c', 'gswin32c.exe', 'gswin32c', 'gs']
      : ['gs'];

  for (const candidate of candidates) {
    try {
      await execFileRunner(candidate, ['--version'], { timeout: 5000 });
      return candidate;
    } catch {
      // Try next candidate on PATH
    }
  }

  throw new Error(
    `Ghostscript executable not found on PATH (tried: ${candidates.join(', ')}). ` +
      'Install Ghostscript or set GHOSTSCRIPT_PATH.'
  );
}

async function renderPdfPagesWithGhostscript(
  pdfPath,
  maxPages = DEFAULT_MAX_SCANNED_PDF_PAGES,
  { signal } = {}
) {
  throwIfAborted(signal, 'Ghostscript rendering aborted before launch');
  const gsExe = await resolveGhostscriptExecutable();
  throwIfAborted(signal, 'Ghostscript rendering aborted after executable lookup');
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'medicare-pdf-ocr-'));
  const outputPattern = path.join(tempDir, 'page-%03d.png');

  try {
    await execFileRunner(
      gsExe,
      [
        '-dSAFER',
        '-dBATCH',
        '-dNOPAUSE',
        '-q',
        '-sDEVICE=png16m',
        '-r200',
        `-dLastPage=${Math.max(1, Math.min(maxPages, 25))}`,
        `-sOutputFile=${outputPattern}`,
        pdfPath,
      ],
      { timeout: 60000, maxBuffer: 10 * 1024 * 1024, signal }
    );

    const files = (await fs.readdir(tempDir))
      .filter((f) => /^page-\d+\.png$/i.test(f))
      .sort()
      .map((f) => path.join(tempDir, f));

    return {
      pageImagePaths: files,
      cleanup: async () => {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      },
    };
  } catch (err) {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

let pdfPageRenderer = renderPdfPagesWithGhostscript;

// Test seam for substituting PDF page rendering in unit/integration tests.
export function __setPdfPageRendererForTests(renderer) {
  pdfPageRenderer = renderer || renderPdfPagesWithGhostscript;
}

export async function runPdfExtraction(
  pdfPath,
  { ocrScannedPages = true, maxPages = DEFAULT_MAX_SCANNED_PDF_PAGES, signal } = {}
) {
  throwIfAborted(signal, 'PDF extraction aborted before reading file');
  const start = Date.now();
  const pdfParse = (await import('pdf-parse')).default;
  const rawBuffer = await fs.readFile(pdfPath);
  throwIfAborted(signal, 'PDF extraction aborted after reading file');
  // Copy into a dedicated zero-offset Uint8Array so pdf.js v1.10.100 never
  // reads unrelated bytes from Node's shared Buffer.poolSize slab on small PDFs.
  const buffer = Uint8Array.from(rawBuffer);

  const pageTexts = [];
  const pagerender = (pageData) =>
    pageData.getTextContent().then((textContent) => {
      let lastY;
      let text = '';
      for (const item of textContent.items) {
        if (lastY === item.transform[5] || lastY === undefined) {
          text += item.str;
        } else {
          text += `\n${item.str}`;
        }
        lastY = item.transform[5];
      }
      pageTexts.push(text.trim());
      return text;
    });

  let result;
  try {
    result = await pdfParse(buffer, { pagerender });
  } catch (err) {
    const rawMsg = String(err?.message || '');
    const isPasswordProtected =
      err?.name === 'PasswordException' ||
      /password|encrypted/i.test(rawMsg);
    logger.error('PDF extraction failed', {
      error: rawMsg,
      isPasswordProtected,
    });
    if (isPasswordProtected) {
      throw new Error(
        'Encrypted or password-protected PDFs are not supported. Please upload an unlocked PDF or image.'
      );
    }
    throw new Error('Corrupted or unreadable PDF document.');
  }

  const effectiveMaxPages = Math.max(
    1,
    Math.min(Number(maxPages) || DEFAULT_MAX_SCANNED_PDF_PAGES, 25)
  );
  const pageCount = Number(result.numpages || pageTexts.length || 0);
  const embeddedPages =
    pageTexts.length > 0
      ? pageTexts.map((t, i) => ({
          pageNumber: i + 1,
          text: t,
          charCount: t.length,
          extractionMode: 'embedded-text',
        }))
      : [
          {
            pageNumber: 1,
            text: (result.text || '').trim(),
            charCount: (result.text || '').trim().length,
            extractionMode: 'embedded-text',
          },
        ];

  const embeddedText = embeddedPages
    .map((p) => p.text)
    .filter(Boolean)
    .join('\n\n')
    .trim();
  const nonWhitespaceChars = embeddedText.replace(/\s+/g, '').length;
  const isScannedPdf = nonWhitespaceChars < SCANNED_PDF_MIN_TEXT_CHARS;

  if (!isScannedPdf || !ocrScannedPages) {
    const durationMs = Date.now() - start;
    logger.info('PDF text extraction completed', {
      durationMs,
      chars: embeddedText.length,
      pageCount,
      isScannedPdf,
    });

    return {
      text: embeddedText,
      confidence: embeddedText.length > 0 ? 95 : 0,
      durationMs,
      engine: 'pdf-parse',
      pageCount,
      pagesProcessed: embeddedPages.length,
      truncated: false,
      warnings: [],
      isScannedPdf,
      pages: embeddedPages,
    };
  }

  // Image-only / scanned PDF detected: render pages and run the configured
  // OCR pipeline (PaddleOCR primary + optional Tesseract fallback) per page.
  logger.info('Scanned/image-only PDF detected — rendering pages for OCR', {
    pageCount,
    maxPages: effectiveMaxPages,
  });

  let rendered;
  try {
    throwIfAborted(signal, 'Scanned PDF rendering aborted before launch');
    rendered = await pdfPageRenderer(pdfPath, effectiveMaxPages, { signal });
  } catch (renderErr) {
    if (signal?.aborted || isAbortError(renderErr)) {
      throw renderErr;
    }
    logger.error('Scanned PDF page rendering failed', { error: renderErr.message });
    throw new Error(
      `Scanned/image-only PDF detected, but page rendering failed: ${renderErr.message}`
    );
  }

  try {
    const pageImagePaths = rendered?.pageImagePaths || [];
    if (pageImagePaths.length === 0) {
      throw new Error('Scanned/image-only PDF produced no renderable pages for OCR');
    }

    const ocrPages = [];
    const enginesUsed = new Set();
    const confidences = [];

    for (let i = 0; i < pageImagePaths.length; i++) {
      throwIfAborted(signal, `Scanned PDF OCR aborted before page ${i + 1}`);
      const pageResult = await runImageOcr(pageImagePaths[i], { signal });
      if (pageResult.engine) enginesUsed.add(pageResult.engine);
      if (typeof pageResult.confidence === 'number') {
        confidences.push(pageResult.confidence);
      }
      ocrPages.push({
        pageNumber: i + 1,
        text: (pageResult.text || '').trim(),
        charCount: (pageResult.text || '').trim().length,
        confidence: pageResult.confidence ?? null,
        engine: pageResult.engine ?? null,
        extractionMode: 'scanned-page-ocr',
      });
    }

    const combinedText = ocrPages
      .map((p) => p.text)
      .filter(Boolean)
      .join('\n\n')
      .trim();
    const avgConfidence =
      confidences.length > 0
        ? Number((confidences.reduce((a, b) => a + b, 0) / confidences.length).toFixed(2))
        : null;
    const primaryEngine = [...enginesUsed].join('+') || env.ocrEngine;
    const durationMs = Date.now() - start;

    const totalPages = Math.max(pageCount, ocrPages.length);
    const truncated = totalPages > ocrPages.length;
    const warnings = truncated
      ? [
          `Scanned PDF has ${totalPages} pages; only the first ${ocrPages.length} pages were processed (limit: ${effectiveMaxPages}). Remaining pages were not processed.`,
        ]
      : [];

    if (truncated) {
      logger.warn('Scanned PDF truncated at maxPages limit', {
        pageCount: totalPages,
        pagesProcessed: ocrPages.length,
        maxPages: effectiveMaxPages,
      });
    }

    logger.info('Scanned PDF OCR completed', {
      durationMs,
      pageCount: totalPages,
      pagesProcessed: ocrPages.length,
      truncated,
      engine: primaryEngine,
      confidence: avgConfidence,
    });

    return {
      text: combinedText,
      confidence: avgConfidence,
      durationMs,
      engine: `${primaryEngine} (scanned-pdf)`,
      pageCount: totalPages,
      pagesProcessed: ocrPages.length,
      truncated,
      warnings,
      isScannedPdf: true,
      pages: ocrPages,
    };
  } finally {
    if (typeof rendered?.cleanup === 'function') {
      await rendered.cleanup();
    }
  }
}

export async function terminateOcrWorker() {
  const pending = workerPromise;
  workerPromise = null;
  if (!pending) return;

  try {
    const worker = await pending;
    if (worker && typeof worker.terminate === 'function') {
      await worker.terminate();
    }
  } catch (err) {
    logger.warn('Failed to terminate OCR worker cleanly', {
      error: err?.message || String(err),
    });
  }
}
