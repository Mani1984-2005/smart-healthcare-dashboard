import { describe, test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

import { env } from '../src/config/env.js';
import {
  resolvePaddleOcrTimeoutMs,
  runImageOcr,
  runPdfExtraction,
  getOcrConcurrencyStats,
  __configureOcrConcurrencyForTests,
  __setTesseractRunnerForTests,
  __setPdfPageRendererForTests,
} from '../src/services/ocr.service.js';
import { createConcurrencyLimiter } from '../src/utils/concurrencyLimiter.js';
import { requestContextMiddleware } from '../src/middleware/requestContext.js';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

async function makeTempImage() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'm5-ocr-test-'));
  const filePath = path.join(dir, 'sample.png');
  await fs.writeFile(filePath, TINY_PNG);
  return {
    filePath,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }).catch(() => {}),
  };
}

// Minimal valid blank PDF (triggers scanned-PDF OCR fallback in runPdfExtraction)
const BLANK_PDF = Buffer.from(
  '%PDF-1.4\n' +
    '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n' +
    '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/MediaBox[0 0 200 200]/Parent 2 0 R>>endobj\n' +
    'xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n' +
    'trailer<</Size 4/Root 1 0 R>>\nstartxref\n182\n%%EOF\n',
  'latin1'
);

async function makeTempPdf() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'm5-pdf-test-'));
  const pdfPath = path.join(dir, 'blank.pdf');
  const p1 = path.join(dir, 'page-1.png');
  const p2 = path.join(dir, 'page-2.png');
  await fs.writeFile(pdfPath, BLANK_PDF);
  await fs.writeFile(p1, TINY_PNG);
  await fs.writeFile(p2, TINY_PNG);
  return {
    pdfPath,
    pageImagePaths: [p1, p2],
    cleanup: () => fs.rm(dir, { recursive: true, force: true }).catch(() => {}),
  };
}

const savedEnvProps = {
  ocrEngine: env.ocrEngine,
  ocrFallbackToTesseract: env.ocrFallbackToTesseract,
  paddleOcrUrl: env.paddleOcrUrl,
  paddleOcrToken: env.paddleOcrToken,
};

const savedProcessEnv = {
  REQUEST_TIMEOUT_MS: process.env.REQUEST_TIMEOUT_MS,
  OCR_ROUTE_TIMEOUT_MS: process.env.OCR_ROUTE_TIMEOUT_MS,
  PADDLEOCR_TIMEOUT_MS: process.env.PADDLEOCR_TIMEOUT_MS,
};

afterEach(() => {
  Object.assign(env, savedEnvProps);
  for (const [k, v] of Object.entries(savedProcessEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  __setTesseractRunnerForTests(null);
  __setPdfPageRendererForTests(null);
  __configureOcrConcurrencyForTests({ maxConcurrent: 2, maxQueueWaitMs: 15000 });
});

describe('Module 1 — M5 Option B: OCR Timeout Alignment, Cancellation & Concurrency', () => {
  test('1. Timeout alignment: PaddleOCR defaults to 80s and is strictly clamped below OCR route timeout', () => {
    delete process.env.REQUEST_TIMEOUT_MS;
    delete process.env.OCR_ROUTE_TIMEOUT_MS;
    delete process.env.PADDLEOCR_TIMEOUT_MS;

    assert.equal(env.requestTimeoutMs, 30000);
    assert.equal(env.ocrRouteTimeoutMs, 90000);
    assert.equal(resolvePaddleOcrTimeoutMs(), 80000);
    assert.ok(resolvePaddleOcrTimeoutMs() < env.ocrRouteTimeoutMs);

    // Even if operator configures PADDLEOCR_TIMEOUT_MS >= route timeout, clamp strictly below
    process.env.PADDLEOCR_TIMEOUT_MS = '120000';
    assert.equal(resolvePaddleOcrTimeoutMs(), 85000);
    assert.ok(resolvePaddleOcrTimeoutMs() < env.ocrRouteTimeoutMs);

    // If REQUEST_TIMEOUT_MS is raised above 90s without explicit OCR_ROUTE_TIMEOUT_MS, route inherits higher value
    process.env.REQUEST_TIMEOUT_MS = '110000';
    assert.equal(env.ocrRouteTimeoutMs, 110000);
  });

  test('2. Real HTTP abort: caller AbortController and upstream timeout cancel live fetch and skip Tesseract fallback', async () => {
    const tmp = await makeTempImage();
    let serverSawClose = false;
    let fallbackCalled = false;

    const server = http.createServer((req, res) => {
      req.on('close', () => {
        if (!res.writableEnded) {
          serverSawClose = true;
        }
      });
      // Intentionally hold connection open
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    try {
      env.ocrEngine = 'paddleocr';
      env.ocrFallbackToTesseract = true;
      env.paddleOcrUrl = `http://127.0.0.1:${port}`;
      env.paddleOcrToken = 'test-token-not-real';
      process.env.PADDLEOCR_TIMEOUT_MS = '5000';

      __setTesseractRunnerForTests(async () => {
        fallbackCalled = true;
        return { text: 'SHOULD NOT RUN', confidence: 90, durationMs: 1, engine: 'tesseract.js' };
      });

      const controller = new AbortController();
      const abortTimer = setTimeout(() => controller.abort(new Error('CLIENT_DISCONNECT')), 80);

      await assert.rejects(
        () => runImageOcr(tmp.filePath, { signal: controller.signal }),
        (err) => err && (err.name === 'AbortError' || err.code === 'OCR_ABORTED')
      );
      clearTimeout(abortTimer);

      // Give socket close event a brief tick to propagate on loopback
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(serverSawClose, true, 'Upstream HTTP server must observe connection abort');
      assert.equal(fallbackCalled, false, 'Must not run Tesseract fallback after abort');

      // Also verify upstream timeout fires promptly without waiting for 120s
      serverSawClose = false;
      process.env.OCR_ROUTE_TIMEOUT_MS = '10000';
      process.env.PADDLEOCR_TIMEOUT_MS = '120';

      const t0 = Date.now();
      await assert.rejects(
        () => runImageOcr(tmp.filePath),
        (err) => err && (err.name === 'TimeoutError' || err.code === 'OCR_TIMEOUT' || err.name === 'AbortError')
      );
      const elapsed = Date.now() - t0;
      assert.ok(elapsed < 2000, `Expected fast timeout abort, got ${elapsed}ms`);
      assert.equal(fallbackCalled, false, 'Must not run Tesseract fallback after timeout');
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      await tmp.cleanup();
    }
  });

  test('3. Multi-page PDF abort: aborting after page 1 prevents page 2 OCR from starting', async () => {
    const tmp = await makeTempPdf();
    const pagesStarted = [];
    const controller = new AbortController();

    try {
      env.ocrEngine = 'tesseract';
      __setPdfPageRendererForTests(async () => ({
        pageImagePaths: tmp.pageImagePaths,
        cleanup: async () => {},
      }));
      __setTesseractRunnerForTests(async (imgPath) => {
        pagesStarted.push(path.basename(imgPath));
        // Simulate abort occurring right after page 1 finishes
        controller.abort(new Error('REQUEST_TIMEOUT'));
        return { text: 'Page 1 text', confidence: 88, durationMs: 5, engine: 'tesseract.js' };
      });

      await assert.rejects(
        () => runPdfExtraction(tmp.pdfPath, { signal: controller.signal }),
        (err) => err && (err.name === 'AbortError' || err.code === 'OCR_ABORTED')
      );
      assert.deepEqual(pagesStarted, ['page-1.png']);
    } finally {
      await tmp.cleanup();
    }
  });

  test('4. requestContextMiddleware aborts req.signal on client disconnect and on route timeout', async () => {
    // 4a. Client disconnect before response completes
    const req1 = { headers: {}, originalUrl: '/api/prescription-uploads', method: 'POST' };
    const res1 = new EventEmitter();
    res1.headersSent = false;
    res1.writableEnded = false;
    res1.setHeader = () => {};
    res1.json = () => res1;
    res1.send = () => res1;
    res1.status = () => res1;

    await new Promise((resolve) => requestContextMiddleware(req1, res1, resolve));
    assert.ok(req1.requestSignal instanceof AbortSignal);
    assert.equal(req1.requestSignal.aborted, false);
    res1.emit('close');
    assert.equal(req1.requestSignal.aborted, true);

    // 4b. Route timeout emits single 504 GATEWAY_TIMEOUT and aborts req.requestSignal
    process.env.REQUEST_TIMEOUT_MS = '2000';
    const req2 = { headers: {}, originalUrl: '/api/health', method: 'GET' };
    const res2 = new EventEmitter();
    res2.headersSent = false;
    res2.writableEnded = false;
    res2.locals = {};
    const sent = [];
    res2.setHeader = () => {};
    res2.status = (code) => {
      res2.statusCode = code;
      return res2;
    };
    res2.send = (body) => {
      sent.push(body);
      res2.headersSent = true;
      res2.writableEnded = true;
      return res2;
    };
    res2.json = (body) => res2.send(JSON.stringify(body));

    await new Promise((resolve) => requestContextMiddleware(req2, res2, resolve));
    await new Promise((resolve) => setTimeout(resolve, 2100));

    assert.equal(req2.requestSignal.aborted, true);
    assert.equal(req2.timedOut, true);
    assert.equal(res2.statusCode, 504);
    assert.equal(sent.length, 1);
    // Subsequent late handler write must be suppressed
    res2.json({ success: true, data: 'late' });
    assert.equal(sent.length, 1);
  });

  test('5. Bounded OCR concurrency: enforces maxConcurrent, releases once, and returns 503 OCR_BUSY on wait timeout', async () => {
    const tmp = await makeTempImage();
    let active = 0;
    let peak = 0;

    try {
      env.ocrEngine = 'tesseract';
      __configureOcrConcurrencyForTests({ maxConcurrent: 2, maxQueueWaitMs: 150 });

      __setTesseractRunnerForTests(async () => {
        active += 1;
        if (active > peak) peak = active;
        await new Promise((resolve) => setTimeout(resolve, 120));
        active -= 1;
        return { text: 'ok', confidence: 95, durationMs: 120, engine: 'tesseract.js' };
      });

      const results = await Promise.allSettled(
        Array.from({ length: 6 }, () => runImageOcr(tmp.filePath))
      );

      assert.ok(peak <= 2, `Peak concurrency ${peak} exceeded limit 2`);
      assert.equal(getOcrConcurrencyStats().active, 0);
      assert.equal(getOcrConcurrencyStats().queued, 0);

      const busyErrors = results.filter(
        (r) => r.status === 'rejected' && r.reason?.statusCode === 503 && r.reason?.code === 'OCR_BUSY'
      );
      assert.ok(busyErrors.length >= 1, 'Expected at least one 503 OCR_BUSY rejection when queue saturates');

      // Single-release safety check on createConcurrencyLimiter directly
      const limiter = createConcurrencyLimiter({ maxConcurrent: 1, maxQueueWaitMs: 500 });
      const release = await limiter.acquire();
      release();
      release(); // Must be a no-op
      assert.equal(limiter.getStats().active, 0, 'Double release must not drive active count negative');
    } finally {
      await tmp.cleanup();
    }
  });

  test('6. Post-abort persistence guard: controllers check req.signal.aborted before committing ocr_complete or ocr_failed', async () => {
    const uploadsSrc = await fs.readFile(
      path.join(__dirname, '../src/controllers/prescriptionUploads.controller.js'),
      'utf8'
    );
    const rxSrc = await fs.readFile(
      path.join(__dirname, '../src/controllers/prescriptions.controller.js'),
      'utf8'
    );

    assert.match(uploadsSrc, /runPdfExtraction\(file\.path,\s*\{\s*signal:\s*req\.requestSignal\s*\}\)/);
    assert.match(uploadsSrc, /runImageOcr\(preprocessedPath,\s*\{\s*signal:\s*req\.requestSignal\s*\}\)/);
    assert.match(uploadsSrc, /if\s*\(\s*req\.requestSignal\?\.aborted\s*\|\|\s*req\.timedOut\s*\)/);

    assert.match(rxSrc, /runImageOcr\(preprocessedPath,\s*\{\s*signal:\s*req\.requestSignal\s*\}\)/);
    assert.match(rxSrc, /runPdfExtraction\(file\.path,\s*\{\s*signal:\s*req\.requestSignal\s*\}\)/);
    assert.match(rxSrc, /if\s*\(\s*req\.requestSignal\?\.aborted\s*\|\|\s*req\.timedOut\s*\)/);
  });

  test('7. Subprocess termination: AbortController passed to execFile terminates a live child process', async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120);
    const t0 = Date.now();
    try {
      await assert.rejects(
        () =>
          execFileAsync(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
            signal: controller.signal,
            timeout: 10000,
          }),
        (err) => err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')
      );
      const elapsed = Date.now() - t0;
      assert.ok(elapsed < 2500, `Expected child process termination well before 30s, got ${elapsed}ms`);
    } finally {
      clearTimeout(timer);
    }
  });
});
