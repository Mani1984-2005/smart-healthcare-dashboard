// backend/tests/ocrService.test.js
// OCR engine decision logic: PaddleOCR success/failure, Tesseract
// fallback enabled/disabled, PDF extraction. Uses a fake local
// PaddleOCR endpoint and a stubbed Tesseract runner (no downloads).

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'child_process';
import fs from 'fs/promises';
import http from 'http';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { fileURLToPath } from 'url';

const execFileAsync = promisify(execFile);

const FIXTURES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures'
);
const PNG_FIXTURE = path.join(FIXTURES, 'synthetic_prescription.png');
const PDF_FIXTURE = path.join(FIXTURES, 'sample_text_prescription.pdf');
const FAKE_TOKEN = 'ocr-service-test-token';

let fake;
let ocr;
let env;

let mode = 'success';
const calls = { tesseract: [] };

before(async () => {
  process.env.OCR_ENGINE = 'paddleocr';
  process.env.OCR_FALLBACK_TO_TESSERACT = 'false';
  process.env.PADDLEOCR_API_TOKEN = FAKE_TOKEN;

  fake = http.createServer((req, res) => {
    req.resume();
    if (mode === 'fail') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ detail: 'OCR processing failed.' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        success: true,
        text: 'PARACETAMOL 500MG',
        confidence: 88.25,
        duration_ms: 10,
        line_count: 1,
      })
    );
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  process.env.PADDLEOCR_URL = `http://127.0.0.1:${fake.address().port}`;

  ocr = await import('../src/services/ocr.service.js');
  env = (await import('../src/config/env.js')).env;

  ocr.__setTesseractRunnerForTests(async (imagePath) => {
    calls.tesseract.push(imagePath);
    return {
      text: 'STUB TESSERACT OUTPUT',
      confidence: 77,
      durationMs: 3,
      engine: 'tesseract.js',
    };
  });
});

after(async () => {
  if (fake) await new Promise((r) => fake.close(r));
});

describe('PaddleOCR engine', () => {
  test('returns text, confidence, duration and engine label on success', async () => {
    mode = 'success';
    const result = await ocr.runImageOcr(PNG_FIXTURE);
    assert.equal(result.text, 'PARACETAMOL 500MG');
    assert.equal(result.confidence, 88.25);
    assert.equal(result.engine, 'PaddleOCR');
    assert.ok(typeof result.durationMs === 'number' && result.durationMs >= 0);
  });

  test('failure with fallback disabled throws and never invokes Tesseract', async () => {
    mode = 'fail';
    env.ocrFallbackToTesseract = false;
    const before = calls.tesseract.length;

    await assert.rejects(
      () => ocr.runImageOcr(PNG_FIXTURE),
      (err) => {
        assert.match(err.message, /PaddleOCR request failed with HTTP 500/);
        assert.ok(
          !err.message.includes(FAKE_TOKEN),
          'error messages must not leak the API token'
        );
        return true;
      }
    );

    assert.equal(calls.tesseract.length, before, 'Tesseract must not run');
    env.ocrFallbackToTesseract = false;
  });

  test('failure with fallback enabled delegates to the Tesseract runner', async () => {
    mode = 'fail';
    env.ocrFallbackToTesseract = true;
    const before = calls.tesseract.length;

    try {
      const result = await ocr.runImageOcr(PNG_FIXTURE);
      assert.equal(result.engine, 'tesseract.js');
      assert.equal(result.text, 'STUB TESSERACT OUTPUT');
      assert.equal(calls.tesseract.length, before + 1);
      assert.equal(calls.tesseract.at(-1), PNG_FIXTURE);
    } finally {
      env.ocrFallbackToTesseract = false;
      mode = 'success';
    }
  });

  test('OCR_ENGINE=tesseract goes straight to the Tesseract runner', async () => {
    const original = env.ocrEngine;
    env.ocrEngine = 'tesseract';
    const before = calls.tesseract.length;
    try {
      const result = await ocr.runImageOcr(PNG_FIXTURE);
      assert.equal(result.engine, 'tesseract.js');
      assert.equal(calls.tesseract.length, before + 1);
    } finally {
      env.ocrEngine = original;
    }
  });

  test('unsupported OCR engine is rejected', async () => {
    const original = env.ocrEngine;
    env.ocrEngine = 'cloud-ocr';
    try {
      await assert.rejects(
        () => ocr.runImageOcr(PNG_FIXTURE),
        /Unsupported OCR engine: cloud-ocr/
      );
    } finally {
      env.ocrEngine = original;
    }
  });
});

describe('PDF extraction (pdf-parse)', () => {
  test('extracts the embedded text layer with engine label pdf-parse', async () => {
    const result = await ocr.runPdfExtraction(PDF_FIXTURE);
    assert.equal(result.engine, 'pdf-parse');
    assert.match(result.text, /PARACETAMOL 500MG TAB/);
    assert.equal(result.confidence, 95);
    assert.ok(result.durationMs >= 0);
  });

  test('non-PDF input rejects with clear corrupted-PDF error instead of returning fake text', async () => {
    await assert.rejects(
      () => ocr.runPdfExtraction(PNG_FIXTURE),
      /Corrupted or unreadable PDF document/
    );
  });

  test('resolveGhostscriptExecutable discovers Ghostscript on PATH, rejects invalid GHOSTSCRIPT_PATH, and fails clearly when missing (mocked)', async () => {
    const prevGs = process.env.GHOSTSCRIPT_PATH;
    delete process.env.GHOSTSCRIPT_PATH;
    try {
      ocr.__setExecFileRunnerForTests(async (cmd) => {
        if (cmd === 'gswin64c.exe' || cmd === 'gs') {
          return { stdout: '10.04.0', stderr: '' };
        }
        throw new Error('ENOENT');
      });

      const exe = await ocr.resolveGhostscriptExecutable();
      assert.ok(exe === 'gswin64c.exe' || exe === 'gs');

      ocr.__setExecFileRunnerForTests(async () => {
        throw new Error('ENOENT');
      });
      await assert.rejects(
        () => ocr.resolveGhostscriptExecutable(),
        /Ghostscript executable not found on PATH/
      );

      process.env.GHOSTSCRIPT_PATH = 'nonexistent-ghostscript-binary-12345';
      await assert.rejects(
        () => ocr.resolveGhostscriptExecutable(),
        /Configured Ghostscript executable .* failed to execute/
      );
    } finally {
      ocr.__setExecFileRunnerForTests(null);
      if (prevGs === undefined) delete process.env.GHOSTSCRIPT_PATH;
      else process.env.GHOSTSCRIPT_PATH = prevGs;
    }
  });

  test('scanned PDF fallback renders pages, invokes cleanup, and flags truncation when capped', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'medicare-ocr-test-'));
    const emptyPdfPath = path.join(tmpDir, 'blank.pdf');
    let cleanedUp = false;

    // Minimal valid single-page PDF with zero text (triggers scanned PDF path)
    const minimalBlankPdf = [
      '%PDF-1.4',
      '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
      '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
      '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj',
      'xref',
      '0 4',
      '0000000000 65535 f ',
      '0000000009 00000 n ',
      '0000000058 00000 n ',
      '0000000115 00000 n ',
      'trailer << /Size 4 /Root 1 0 R >>',
      'startxref',
      '190',
      '%%EOF',
    ].join('\n');
    await fs.writeFile(emptyPdfPath, minimalBlankPdf);

    mode = 'success';
    ocr.__setPdfPageRendererForTests(async () => ({
      pageImagePaths: [PNG_FIXTURE],
      cleanup: async () => {
        cleanedUp = true;
      },
    }));

    try {
      const result = await ocr.runPdfExtraction(emptyPdfPath, { maxPages: 1 });
      assert.equal(result.isScannedPdf, true);
      assert.equal(result.pagesProcessed, 1);
      assert.equal(result.truncated, false);
      assert.deepEqual(result.warnings, []);
      assert.equal(cleanedUp, true);
      assert.match(result.text, /PARACETAMOL 500MG/);

      // 2-page blank PDF capped at maxPages=1 must report truncation warning
      const twoPagePdfPath = path.join(tmpDir, 'two-page-blank.pdf');
      const twoPageBlankPdf = [
        '%PDF-1.4',
        '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
        '2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj',
        '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj',
        '4 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj',
        'xref',
        '0 5',
        '0000000000 65535 f ',
        '0000000009 00000 n ',
        '0000000058 00000 n ',
        '0000000121 00000 n ',
        '0000000188 00000 n ',
        'trailer << /Size 5 /Root 1 0 R >>',
        'startxref',
        '255',
        '%%EOF',
      ].join('\n');
      await fs.writeFile(twoPagePdfPath, twoPageBlankPdf);
      const truncatedRes = await ocr.runPdfExtraction(twoPagePdfPath, { maxPages: 1 });
      assert.equal(truncatedRes.pageCount, 2);
      assert.equal(truncatedRes.pagesProcessed, 1);
      assert.equal(truncatedRes.truncated, true);
      assert.equal(truncatedRes.warnings.length, 1);
      assert.match(truncatedRes.warnings[0], /only the first 1 pages were processed/i);
    } finally {
      ocr.__setPdfPageRendererForTests(null);
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  test('integration: real Ghostscript executable discovery on host PATH', async (t) => {
    const prevGs = process.env.GHOSTSCRIPT_PATH;
    delete process.env.GHOSTSCRIPT_PATH;
    const candidates =
      process.platform === 'win32'
        ? ['gswin64c.exe', 'gswin32c.exe', 'gs']
        : ['gs'];
    let installed = false;
    for (const c of candidates) {
      try {
        await execFileAsync(c, ['--version'], { timeout: 3000 });
        installed = true;
        break;
      } catch {
        // continue
      }
    }
    if (!installed) {
      if (prevGs !== undefined) process.env.GHOSTSCRIPT_PATH = prevGs;
      t.skip('Ghostscript binary is not installed on host PATH');
      return;
    }

    try {
      const exe = await ocr.resolveGhostscriptExecutable();
      assert.ok(typeof exe === 'string' && exe.length > 0);
    } finally {
      if (prevGs !== undefined) process.env.GHOSTSCRIPT_PATH = prevGs;
    }
  });
});
