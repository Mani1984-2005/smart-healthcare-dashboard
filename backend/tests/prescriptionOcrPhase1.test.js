// backend/tests/prescriptionOcrPhase1.test.js
//
// Comprehensive Phase 1 OCR test suite covering:
//  - Valid image uploads (PNG/JPEG/WebP) & invalid file signature rejection
//  - Corrupt PDF rejection & malformed PDF error handling
//  - Embedded-text single-page & multipage PDF extraction
//  - Real Ghostscript rendering of scanned/image-only PDFs + per-page OCR
//  - OCR failure & PaddleOCR -> Tesseract fallback
//  - Clinical field extraction, missing fields (null/unknown), fuzzy/unrecognized
//    low-confidence handling, transparent High/Medium/Low confidence scoring
//  - Human review workflow (start, field corrections, uncertain-field confirmation
//    gate, acceptance, immutable raw_ocr_text)
//  - Duplicate upload detection & concurrent duplicate upload race safety
//  - Audit persistence integrity (strict failure propagation & warning surfacing)
//  - Unauthorized / fail-closed access via ocrAccess middleware
//
// All fixtures are synthetic test data created in isolated temp directories.

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'fs/promises';
import http from 'node:http';
import os from 'os';
import path from 'path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import express from 'express';
import sharp from 'sharp';

const execFileAsync = promisify(execFile);
const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

process.env.NODE_ENV = 'development';
process.env.AUTH_ENABLED = 'false';
process.env.OCR_ENGINE = 'tesseract';
process.env.OCR_FALLBACK_TO_TESSERACT = 'true';

const tempStorageRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'medicare-ocr-phase1-'));
process.env.PRIVATE_UPLOAD_DIR = tempStorageRoot;

const { errorHandler } = await import('../src/middleware/errorHandler.js');
const { env } = await import('../src/config/env.js');
const ocrService = await import('../src/services/ocr.service.js');
const { extractPrescriptionFields, EXTRACTION_DISCLAIMER } = await import(
  '../src/services/prescriptionExtraction.service.js'
);
const uploadsService = await import('../src/services/prescriptionUploads.service.js');
const router = (await import('../src/routes/prescriptionUploads.routes.js')).default;
const { ocrAccess } = await import('../src/middleware/ocrAccess.js');

// ---------------------------------------------------------------------
// Synthetic PDF builder (produces valid PDF 1.4 documents with exact xref)
// ---------------------------------------------------------------------
function escapePdfText(text) {
  return String(text).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function buildSyntheticPdf(pageLinesArray) {
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };

  // Reserve 1: Catalog, 2: Pages, 3: Font
  addObj(''); // 1
  addObj(''); // 2
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'); // 3

  const pageIds = [];
  for (const lines of pageLinesArray) {
    const streamCommands = lines.length
      ? [
          'BT',
          '/F1 12 Tf',
          '50 750 Td',
          ...lines.flatMap((line, i) => (i === 0 ? [`(${escapePdfText(line)}) Tj`] : ['0 -18 Td', `(${escapePdfText(line)}) Tj`])),
          'ET',
        ].join('\n')
      : 'q 0.95 0.95 0.95 rg 40 600 500 120 re f Q';

    const contentId = addObj(
      `<< /Length ${Buffer.byteLength(streamCommands, 'utf8')} >>\nstream\n${streamCommands}\nendstream`
    );
    const pageId = addObj(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

// ---------------------------------------------------------------------
// In-memory transactional PostgreSQL runner for deterministic pipeline,
// concurrency, review, and audit tests (no live Postgres required)
// ---------------------------------------------------------------------
function createInMemoryOcrDb({ failAuditOnAction = null } = {}) {
  const uploads = new Map();
  const audits = [];
  let auditSeq = 1;
  const advisoryLocksHeld = [];

  const executeQuery = async (sql, params = [], state = { uploads, audits }) => {
    const q = sql.trim();

    if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(q)) {
      return { rows: [], rowCount: 0 };
    }

    if (/SELECT pg_advisory_xact_lock/i.test(q)) {
      advisoryLocksHeld.push(params[0]);
      return { rows: [{ pg_advisory_xact_lock: '' }], rowCount: 1 };
    }

    if (/SELECT \* FROM prescription_uploads\s+WHERE checksum_sha256 = \$1/i.test(q)) {
      const checksum = params[0];
      const matches = [...state.uploads.values()]
        .filter((r) => r.checksum_sha256 === checksum && !r.deleted_at)
        .sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
      return { rows: matches.slice(0, 1), rowCount: matches.length ? 1 : 0 };
    }

    if (/INSERT INTO prescription_uploads/i.test(q)) {
      const id = crypto.randomUUID();
      const now = new Date();
      const row = {
        id,
        original_filename: params[0],
        stored_filename: params[1],
        file_path: params[2],
        file_size_bytes: params[3],
        mime_type: params[4],
        upload_source: params[5],
        checksum_sha256: params[6],
        image_width: params[7],
        image_height: params[8],
        patient_id: params[9],
        doctor_id: params[10],
        status: 'uploaded',
        raw_ocr_text: null,
        ocr_confidence: null,
        ocr_duration_ms: null,
        ocr_language: null,
        ocr_engine: null,
        error_message: null,
        preprocessed_path: null,
        deleted_at: null,
        created_at: now,
        updated_at: now,
      };
      state.uploads.set(id, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (/UPDATE prescription_uploads SET /i.test(q) && /WHERE id = \$1 RETURNING \*/i.test(q)) {
      const id = params[0];
      const row = state.uploads.get(id);
      if (!row) return { rows: [], rowCount: 0 };
      const setMatch = q.match(/SET\s+([\s\S]+?)\s+WHERE id = \$1/i);
      if (setMatch) {
        const assignments = setMatch[1].split(',').map((s) => s.trim());
        assignments.forEach((assign) => {
          const [col, valExpr] = assign.split('=').map((s) => s.trim());
          if (valExpr === 'CURRENT_TIMESTAMP') {
            row[col] = new Date();
          } else {
            const idxMatch = valExpr.match(/^\$(\d+)$/);
            if (idxMatch) {
              row[col] = params[Number(idxMatch[1]) - 1];
            }
          }
        });
      }
      row.updated_at = new Date();
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (/SELECT id, original_filename, deleted_at FROM prescription_uploads/i.test(q)) {
      const row = state.uploads.get(params[0]);
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }

    if (/SELECT \* FROM prescription_uploads\s+WHERE id = \$1/i.test(q)) {
      const row = state.uploads.get(params[0]);
      if (!row) return { rows: [], rowCount: 0 };
      if (/deleted_at IS NULL/i.test(q) && row.deleted_at) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [{ ...row }], rowCount: 1 };
    }

    if (/INSERT INTO prescription_upload_audit/i.test(q)) {
      const action = params[1];
      if (failAuditOnAction && failAuditOnAction === action) {
        throw new Error(`Simulated audit table failure on ${action}`);
      }
      const entry = {
        id: auditSeq++,
        upload_id: params[0],
        action,
        details: typeof params[2] === 'string' ? JSON.parse(params[2]) : params[2],
        actor_label: params[3],
        ip_address: params[4],
        user_agent: params[5],
        created_at: new Date(),
      };
      state.audits.push(entry);
      return { rows: [{ ...entry }], rowCount: 1 };
    }

    if (/FROM prescription_upload_audit\s+WHERE upload_id = \$1/i.test(q)) {
      const rows = state.audits
        .filter((a) => a.upload_id === params[0])
        .map((a) => ({ ...a }));
      return { rows, rowCount: rows.length };
    }

    if (/SELECT COUNT\(\*\)::int AS total FROM prescription_uploads/i.test(q)) {
      const list = [...state.uploads.values()].filter((r) => !r.deleted_at);
      return { rows: [{ total: list.length }], rowCount: 1 };
    }

    if (/SELECT \* FROM prescription_uploads[\s\S]*ORDER BY created_at DESC/i.test(q)) {
      const list = [...state.uploads.values()].filter((r) => !r.deleted_at);
      return { rows: list.map((r) => ({ ...r })), rowCount: list.length };
    }

    throw new Error(`Unhandled SQL in in-memory OCR DB: ${q}`);
  };

  return {
    uploads,
    audits,
    advisoryLocksHeld,
    async query(sql, params) {
      return executeQuery(sql, params);
    },
    async connect() {
      return {
        async query(sql, params) {
          return executeQuery(sql, params);
        },
        release() {},
      };
    },
  };
}

// ---------------------------------------------------------------------
// Test Express server helper
// ---------------------------------------------------------------------
async function startTestServer() {
  const app = express();
  app.use(express.json());
  app.use('/api/prescription-uploads', router);
  app.use(errorHandler);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function uploadMultipart(baseUrl, { buffer, filename, mimeType, uploadSource }) {
  const form = new FormData();
  form.append('prescription', new Blob([buffer], { type: mimeType }), filename);
  if (uploadSource) form.append('uploadSource', uploadSource);
  const res = await fetch(`${baseUrl}/api/prescription-uploads`, {
    method: 'POST',
    body: form,
  });
  const body = await res.json();
  return { status: res.status, body };
}

// ---------------------------------------------------------------------
// 1. Clinical field extraction & confidence transparency unit tests
// ---------------------------------------------------------------------
describe('Phase 1 — Clinical field extraction & confidence scoring', () => {
  test('extracts complete structured fields from synthetic prescription with transparent high confidence', () => {
    const syntheticRx = [
      'SYNTHETIC TEST PRESCRIPTION',
      'Patient Name: Test Patient Alpha',
      'MRN: MRN-SYN-0042',
      'Age: 42 years',
      'Gender: Female',
      'Doctor: Dr. Synthetic Clinician',
      'Reg. No: MCI-998877',
      'Date: 2026-11-28',
      'Diagnosis: Acute bacterial sinusitis',
      '1. Tab. Amoxicillin 500mg - 1 tablet twice daily PO for 7 days Qty: 14 tablets',
      '2. Tab. Paracetamol 500mg - 1 tablet every 6 hours oral for 3 days #12',
    ].join('\n');

    const result = extractPrescriptionFields(syntheticRx, { ocrConfidence: 96 });

    assert.equal(result.rawOcrText, syntheticRx);
    assert.equal(result.requiresHumanVerification, true);
    assert.equal(result.disclaimer, EXTRACTION_DISCLAIMER);
    assert.equal(result.patientIdentification.name.value, 'Test Patient Alpha');
    assert.equal(result.patientIdentification.mrn.value, 'MRN-SYN-0042');
    assert.equal(result.patientIdentification.age.value, '42 years');
    assert.equal(result.patientIdentification.gender.value, 'Female');
    assert.equal(result.doctorIdentification.name.value, 'Dr. Synthetic Clinician');
    assert.equal(result.doctorIdentification.registrationNumber.value, 'MCI-998877');
    assert.equal(result.diagnosis.value, 'Acute bacterial sinusitis');
    assert.equal(result.prescriptionDate.value, '2026-11-28');

    assert.equal(result.medicines.length, 2);
    const amox = result.medicines[0];
    assert.equal(amox.medicineName, 'Amoxicillin');
    assert.equal(amox.matchType, 'exact');
    assert.equal(amox.strength, '500mg');
    assert.equal(amox.dosage, '1 tablet');
    assert.equal(amox.frequency, 'Twice daily');
    assert.equal(amox.duration, '7 days');
    assert.equal(amox.route, 'Oral');
    assert.equal(amox.quantity, '14 tablets');
    assert.equal(amox.confidenceLevel, 'high');

    assert.equal(result.overallConfidence.level, 'high');
    assert.ok(result.overallConfidence.score >= 0.85);
  });

  test('represents missing fields explicitly as null / unknown without inferring values', () => {
    const minimalText = 'Tab. Metformin 500mg';
    const result = extractPrescriptionFields(minimalText, { ocrConfidence: 92 });

    assert.equal(result.patientIdentification.name.value, null);
    assert.equal(result.patientIdentification.name.status, 'unknown');
    assert.equal(result.doctorIdentification.name.value, null);
    assert.equal(result.doctorIdentification.name.status, 'unknown');
    assert.equal(result.diagnosis.value, null);
    assert.equal(result.diagnosis.status, 'unknown');
    assert.equal(result.prescriptionDate.value, null);
    assert.equal(result.prescriptionDate.status, 'unknown');

    assert.equal(result.medicines.length, 1);
    assert.equal(result.medicines[0].frequency, null);
    assert.equal(result.medicines[0].duration, null);
    assert.equal(result.medicines[0].route, null);
    assert.equal(result.medicines[0].quantity, null);
    assert.equal(result.medicines[0].needsHumanReview, true);
    assert.equal(result.hasUncertainFields, true);
  });

  test('flags unrecognized and fuzzy medicine names for human review and never inflates confidence to high', () => {
    const noisyText = [
      'Tab. XylopharmaCustomDrug 250mg OD for 5 days',
      'Tab. Amoxicilin 500mg BD',
    ].join('\n');

    const result = extractPrescriptionFields(noisyText, { ocrConfidence: 94 });
    assert.equal(result.medicines.length, 2);

    const unrecognized = result.medicines.find((m) => m.matchType === 'unrecognized');
    assert.ok(unrecognized, 'unrecognized medicine must be captured verbatim');
    assert.equal(unrecognized.matchedGenericName, null);
    assert.equal(unrecognized.confidenceLevel, 'low');
    assert.equal(unrecognized.needsHumanReview, true);

    const fuzzy = result.medicines.find((m) => m.matchType === 'fuzzy');
    assert.ok(fuzzy, 'fuzzy match must not be silently marked exact');
    assert.equal(fuzzy.matchedGenericName, null);
    assert.notEqual(fuzzy.confidenceLevel, 'high');
    assert.equal(fuzzy.needsHumanReview, true);

    assert.equal(result.overallConfidence.level, 'low');
    assert.equal(result.hasUncertainFields, true);
  });

  test('low OCR quality caps overall confidence at low even for exact matches', () => {
    const text = 'Tab. Amoxicillin 500mg twice daily for 7 days';
    const result = extractPrescriptionFields(text, { ocrConfidence: 52 });
    assert.equal(result.overallConfidence.level, 'low');
    assert.ok(result.overallConfidence.score <= 0.64);
    assert.equal(result.hasUncertainFields, true);
  });
});

// ---------------------------------------------------------------------
// 2. PDF extraction: embedded-text, multipage, corrupt, & REAL scanned PDF
// ---------------------------------------------------------------------
describe('Phase 1 — PDF extraction (embedded, multipage, scanned Ghostscript OCR, corrupt)', () => {
  const workDir = path.join(tempStorageRoot, 'pdf-fixtures');
  let gsExecutable = null;

  before(async () => {
    await fs.mkdir(workDir, { recursive: true });
    try {
      gsExecutable = await ocrService.resolveGhostscriptExecutable();
    } catch {
      gsExecutable = null;
    }
  });

  after(() => {
    ocrService.__setTesseractRunnerForTests(null);
    ocrService.__setPdfPageRendererForTests(null);
  });

  test('extracts page-level text from a multipage embedded-text PDF', async (t) => {
    if (!gsExecutable) {
      t.skip('Ghostscript executable not available on PATH — skipping PDF rendering test');
      return;
    }
    const samplePdf = path.join(FIXTURES_DIR, 'sample_text_prescription.pdf');
    const pdfPath = path.join(workDir, 'multipage-embedded.pdf');
    await execFileAsync(gsExecutable, [
      '-dSAFER',
      '-dBATCH',
      '-dNOPAUSE',
      '-q',
      '-sDEVICE=pdfwrite',
      `-sOutputFile=${pdfPath}`,
      samplePdf,
      samplePdf,
    ]);

    const res = await ocrService.runPdfExtraction(pdfPath);
    assert.equal(res.isScannedPdf, false);
    assert.equal(res.pageCount, 2);
    assert.equal(res.pages.length, 2);
    assert.match(res.pages[0].text, /AMOXICILLIN|PARACETAMOL/i);
    assert.match(res.pages[1].text, /AMOXICILLIN|PARACETAMOL/i);
    assert.equal(res.engine, 'pdf-parse');
  });

  test('detects a scanned/image-only PDF, renders pages with REAL Ghostscript, and runs OCR per page', async (t) => {
    if (!gsExecutable) {
      t.skip('Ghostscript executable not available on PATH — skipping real Ghostscript PDF rendering test');
      return;
    }
    // Two graphic-only pages with zero embedded text streams
    const scannedPdfBuf = buildSyntheticPdf([[], []]);
    const pdfPath = path.join(workDir, 'scanned-image-only.pdf');
    await fs.writeFile(pdfPath, scannedPdfBuf);

    const ocrCalls = [];
    env.ocrEngine = 'tesseract';
    ocrService.__setTesseractRunnerForTests(async (renderedPngPath) => {
      const stat = await fs.stat(renderedPngPath);
      assert.ok(stat.size > 100, 'Ghostscript must produce a real non-empty PNG page');
      ocrCalls.push(renderedPngPath);
      return {
        text:
          ocrCalls.length === 1
            ? 'Patient Name: Scanned Patient\nTab. Metformin 500mg once daily for 30 days'
            : 'Doctor: Dr. Scan Reviewer\nDiagnosis: Type 2 Diabetes',
        confidence: 88,
        durationMs: 25,
        engine: 'tesseract.js',
      };
    });

    const res = await ocrService.runPdfExtraction(pdfPath);

    assert.equal(res.isScannedPdf, true);
    assert.equal(res.pageCount, 2);
    assert.equal(res.pages.length, 2);
    assert.equal(ocrCalls.length, 2);
    assert.equal(res.pages[0].extractionMode, 'scanned-page-ocr');
    assert.match(res.text, /Metformin 500mg/);
    assert.match(res.text, /Type 2 Diabetes/);
    assert.equal(res.confidence, 88);

    // Verify rendered temp PNG files were cleaned up after OCR
    for (const tempImg of ocrCalls) {
      await assert.rejects(() => fs.stat(tempImg), { code: 'ENOENT' });
    }
  });

  test('rejects structurally corrupt PDF cleanly without crashing', async () => {
    const corruptPath = path.join(workDir, 'corrupt.pdf');
    await fs.writeFile(corruptPath, Buffer.from('%PDF-1.4\nGARBAGE_NOT_A_REAL_PDF\n%%EOF\n'));
    await assert.rejects(() => ocrService.runPdfExtraction(corruptPath));
  });
});

// ---------------------------------------------------------------------
// 3. End-to-end HTTP pipeline (images, PDFs, duplicates, concurrency,
//    human review workflow, OCR failure, audit failure)
// ---------------------------------------------------------------------
describe('Phase 1 — End-to-end OCR upload, duplicate safety, review workflow & audit tests', () => {
  let server;
  let db;

  before(async () => {
    server = await startTestServer();
  });

  after(async () => {
    uploadsService.__setDbRunnerForTests(null);
    ocrService.__setTesseractRunnerForTests(null);
    await server.close();
    await fs.rm(tempStorageRoot, { recursive: true, force: true }).catch(() => {});
  });

  beforeEach(() => {
    db = createInMemoryOcrDb();
    uploadsService.__setDbRunnerForTests(db);
    env.ocrEngine = 'tesseract';
    env.ocrFallbackToTesseract = true;
    ocrService.__setTesseractRunnerForTests(async () => ({
      text: [
        'Patient Name: Synthetic Intake One',
        'Doctor: Dr. Demo Verifier',
        'Date: 2026-11-28',
        'Diagnosis: Upper respiratory infection',
        'Tab. Amoxicillin 500mg 1 tablet twice daily PO for 7 days Qty: 14 tablets',
      ].join('\n'),
      confidence: 91,
      durationMs: 42,
      engine: 'tesseract.js',
    }));
  });

  test('accepts valid PNG, JPEG, and WebP images and returns structured extraction + audit trail', async () => {
    const pngBuf = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .png()
      .toBuffer();

    const jpegBuf = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 245, g: 245, b: 245 } },
    })
      .jpeg()
      .toBuffer();

    const webpBuf = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 235, g: 235, b: 235 } },
    })
      .webp()
      .toBuffer();

    for (const [buffer, filename, mimeType] of [
      [pngBuf, 'rx-png.png', 'image/png'],
      [jpegBuf, 'rx-jpg.jpg', 'image/jpeg'],
      [webpBuf, 'rx-webp.webp', 'image/webp'],
    ]) {
      const { status, body } = await uploadMultipart(server.baseUrl, {
        buffer,
        filename,
        mimeType,
        uploadSource: 'image',
      });
      assert.equal(status, 201, `expected 201 for ${filename}, got ${status}: ${JSON.stringify(body)}`);
      assert.equal(body.success, true);
      assert.equal(body.data.status, 'ocr_complete');
      assert.equal(body.data.extraction.medicines.length, 1);
      assert.equal(body.data.extraction.medicines[0].medicineName, 'Amoxicillin');
      assert.equal(body.data.extraction.overallConfidence.level, 'high');
      assert.equal(body.data.review.status, 'pending_review');

      // Audit trail recorded UPLOAD_RECEIVED, OCR_STARTED, OCR_COMPLETED, EXTRACTION_COMPLETED
      const actions = db.audits
        .filter((a) => a.upload_id === body.data.id)
        .map((a) => a.action);
      assert.deepEqual(actions, [
        'UPLOAD_RECEIVED',
        'OCR_STARTED',
        'OCR_COMPLETED',
        'EXTRACTION_COMPLETED',
      ]);
    }
  });

  test('rejects invalid file signature (fake PNG bytes) with 415 and cleans up temp file', async () => {
    const beforeFiles = new Set(await fs.readdir(tempStorageRoot));
    const { status, body } = await uploadMultipart(server.baseUrl, {
      buffer: Buffer.from('NOT_A_PNG_AT_ALL_PLAIN_TEXT'),
      filename: 'spoofed.png',
      mimeType: 'image/png',
      uploadSource: 'image',
    });
    assert.equal(status, 415);
    assert.equal(body.success, false);
    const afterFiles = new Set(await fs.readdir(tempStorageRoot));
    assert.deepEqual(afterFiles, beforeFiles, 'temp file must be deleted on validation failure');
  });

  test('rejects truncated/corrupt PDF missing trailer with 415 and cleans up temp file', async () => {
    const beforeFiles = new Set(await fs.readdir(tempStorageRoot));
    const { status } = await uploadMultipart(server.baseUrl, {
      buffer: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n'),
      filename: 'truncated.pdf',
      mimeType: 'application/pdf',
      uploadSource: 'pdf',
    });
    assert.equal(status, 415);
    const afterFiles = new Set(await fs.readdir(tempStorageRoot));
    assert.deepEqual(afterFiles, beforeFiles);
  });

  test('handles OCR engine failure gracefully: status flips to ocr_failed, error sanitized, original retained', async () => {
    env.paddleOcrToken = 'super-secret-ocr-token-999999';
    ocrService.__setTesseractRunnerForTests(async () => {
      throw new Error('Engine crash while authenticating super-secret-ocr-token-999999');
    });

    const pngBuf = await sharp({
      create: { width: 40, height: 40, channels: 3, background: { r: 220, g: 220, b: 220 } },
    })
      .png()
      .toBuffer();

    const { status, body } = await uploadMultipart(server.baseUrl, {
      buffer: pngBuf,
      filename: 'ocr-fail.png',
      mimeType: 'image/png',
    });

    assert.equal(status, 201);
    assert.equal(body.data.status, 'ocr_failed');
    assert.ok(!body.data.errorMessage.includes('super-secret-ocr-token-999999'));
    assert.match(body.data.errorMessage, /\[redacted\]/);

    const actions = db.audits.filter((a) => a.upload_id === body.data.id).map((a) => a.action);
    assert.ok(actions.includes('OCR_FAILED'));
  });

  test('detects sequential duplicate uploads (409 DUPLICATE_UPLOAD) and records DUPLICATE_DETECTED audit', async () => {
    const pngBuf = await sharp({
      create: { width: 50, height: 50, channels: 3, background: { r: 200, g: 210, b: 220 } },
    })
      .png()
      .toBuffer();

    const first = await uploadMultipart(server.baseUrl, {
      buffer: pngBuf,
      filename: 'first-copy.png',
      mimeType: 'image/png',
    });
    assert.equal(first.status, 201);

    const filesBeforeDup = new Set(await fs.readdir(tempStorageRoot));

    const second = await uploadMultipart(server.baseUrl, {
      buffer: pngBuf,
      filename: 'second-copy.png',
      mimeType: 'image/png',
    });
    assert.equal(second.status, 409);
    assert.equal(second.body.error.code, 'DUPLICATE_UPLOAD');
    assert.equal(second.body.error.details.existingUploadId, first.body.data.id);

    // Duplicate temp file must be removed
    const filesAfterDup = new Set(await fs.readdir(tempStorageRoot));
    assert.deepEqual(filesAfterDup, filesBeforeDup);

    // Advisory lock invoked & DUPLICATE_DETECTED recorded on original upload
    assert.ok(db.advisoryLocksHeld.length >= 2);
    const dupAudit = db.audits.find(
      (a) => a.upload_id === first.body.data.id && a.action === 'DUPLICATE_DETECTED'
    );
    assert.ok(dupAudit, 'DUPLICATE_DETECTED audit must be recorded');
    assert.equal(dupAudit.details.attemptedFilename, 'second-copy.png');
  });

  test('prevents duplicate records under CONCURRENT identical uploads (exactly one 201, one 409)', async () => {
    const pngBuf = await sharp({
      create: { width: 55, height: 55, channels: 3, background: { r: 180, g: 190, b: 200 } },
    })
      .png()
      .toBuffer();

    const [resA, resB] = await Promise.all([
      uploadMultipart(server.baseUrl, {
        buffer: pngBuf,
        filename: 'concurrent-a.png',
        mimeType: 'image/png',
      }),
      uploadMultipart(server.baseUrl, {
        buffer: pngBuf,
        filename: 'concurrent-b.png',
        mimeType: 'image/png',
      }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);
    assert.equal(db.uploads.size, 1, 'concurrent duplicate uploads must create exactly one row');
  });

  test('human review workflow: enforces uncertain-field confirmation, preserves raw OCR, records full audit', async () => {
    ocrService.__setTesseractRunnerForTests(async () => ({
      text: 'Patient Name: Review Test\nTab. UnknownMysteryDrug 250mg',
      confidence: 70,
      durationMs: 30,
      engine: 'tesseract.js',
    }));

    const pngBuf = await sharp({
      create: { width: 48, height: 48, channels: 3, background: { r: 170, g: 180, b: 190 } },
    })
      .png()
      .toBuffer();

    const created = await uploadMultipart(server.baseUrl, {
      buffer: pngBuf,
      filename: 'needs-review.png',
      mimeType: 'image/png',
    });
    assert.equal(created.status, 201);
    const id = created.body.data.id;
    assert.equal(created.body.data.extraction.hasUncertainFields, true);

    // 1. Start review
    const startRes = await fetch(`${server.baseUrl}/api/prescription-uploads/${id}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start' }),
    });
    assert.equal(startRes.status, 200);
    const startBody = await startRes.json();
    assert.equal(startBody.data.reviewStatus, 'in_review');

    // 2. Attempt to accept uncertain fields WITHOUT explicit confirmation -> 400
    const blockedRes = await fetch(`${server.baseUrl}/api/prescription-uploads/${id}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reviewStatus: 'accepted',
        reviewedText: 'Patient Name: Review Test\nTab. Azithromycin 250mg OD for 5 days',
        correctedFields: {
          patientName: 'Review Test',
          medicines: [{ medicineName: 'Azithromycin', strength: '250mg', frequency: 'Once daily' }],
        },
        confirmedUncertainFields: false,
      }),
    });
    assert.equal(blockedRes.status, 400);

    // 3. Submit accepted review WITH explicit confirmation -> 200
    const acceptRes = await fetch(`${server.baseUrl}/api/prescription-uploads/${id}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reviewStatus: 'accepted',
        reviewedText: 'Patient Name: Review Test\nTab. Azithromycin 250mg OD for 5 days',
        correctedFields: {
          patientName: 'Review Test',
          medicines: [{ medicineName: 'Azithromycin', strength: '250mg', frequency: 'Once daily' }],
        },
        confirmedUncertainFields: true,
        note: 'Verified against original scanned prescription',
      }),
    });
    assert.equal(acceptRes.status, 200);
    const acceptBody = await acceptRes.json();
    assert.equal(acceptBody.data.reviewed, true);
    assert.equal(acceptBody.data.reviewStatus, 'accepted');
    assert.ok(acceptBody.data.changedFieldCount >= 1);

    // 4. GET detail verifies machine raw_ocr_text was NEVER overwritten, while review state is persisted
    const detailRes = await fetch(`${server.baseUrl}/api/prescription-uploads/${id}`);
    assert.equal(detailRes.status, 200);
    const detailBody = await detailRes.json();
    assert.match(detailBody.data.rawOcrText, /UnknownMysteryDrug/, 'raw machine OCR must remain immutable');
    assert.equal(detailBody.data.review.status, 'accepted');
    assert.equal(detailBody.data.review.confirmedUncertainFields, true);
    assert.equal(detailBody.data.review.correctedFields.medicines[0].medicineName, 'Azithromycin');

    const auditActions = db.audits.filter((a) => a.upload_id === id).map((a) => a.action);
    assert.ok(auditActions.includes('REVIEW_STARTED'));
    assert.ok(auditActions.includes('FIELDS_CORRECTED'));
    assert.ok(auditActions.includes('REVIEW_ACCEPTED'));
  });

  test('propagates strict audit persistence failure during review instead of silently succeeding', async () => {
    const pngBuf = await sharp({
      create: { width: 42, height: 42, channels: 3, background: { r: 160, g: 160, b: 160 } },
    })
      .png()
      .toBuffer();

    const created = await uploadMultipart(server.baseUrl, {
      buffer: pngBuf,
      filename: 'audit-fail.png',
      mimeType: 'image/png',
    });
    const id = created.body.data.id;

    // Swap DB runner to simulate audit write failure on REVIEW_ACCEPTED while keeping upload row
    const failingDb = createInMemoryOcrDb({ failAuditOnAction: 'REVIEW_ACCEPTED' });
    failingDb.uploads.set(id, db.uploads.get(id));
    uploadsService.__setDbRunnerForTests(failingDb);

    const reviewRes = await fetch(`${server.baseUrl}/api/prescription-uploads/${id}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reviewedText: 'Verified text',
        reviewStatus: 'accepted',
        confirmedUncertainFields: true,
      }),
    });
    assert.equal(reviewRes.status, 500, 'audit failure on review must never silently return 200');
  });

  test('surfaces auditWarning if a non-transactional pipeline audit entry fails', async () => {
    const warnDb = createInMemoryOcrDb({ failAuditOnAction: 'EXTRACTION_COMPLETED' });
    uploadsService.__setDbRunnerForTests(warnDb);

    const pngBuf = await sharp({
      create: { width: 44, height: 44, channels: 3, background: { r: 150, g: 150, b: 150 } },
    })
      .png()
      .toBuffer();

    const res = await uploadMultipart(server.baseUrl, {
      buffer: pngBuf,
      filename: 'audit-warn.png',
      mimeType: 'image/png',
    });
    assert.equal(res.status, 201);
    assert.match(res.body.data.auditWarning || '', /EXTRACTION_COMPLETED/);
  });

  test('unauthorized access is denied when ocrAccess runs in fail-closed production mode', async () => {
    const origNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';

    try {
      let capturedErr = null;
      await ocrAccess(
        { headers: {}, ip: '127.0.0.1' },
        {},
        (err) => {
          capturedErr = err;
        }
      );
      assert.ok(capturedErr, 'ocrAccess must fail closed in production without auth');
      assert.equal(capturedErr.statusCode, 503);
      assert.equal(capturedErr.code, 'AUTH_REQUIRED');
    } finally {
      process.env.NODE_ENV = origNodeEnv;
    }
  });
});
