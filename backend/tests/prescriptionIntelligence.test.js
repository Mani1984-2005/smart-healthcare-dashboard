// backend/tests/prescriptionIntelligence.test.js
//
// Comprehensive automated test suite for MediCare Pro Advanced Prescription OCR
// & Medicine Intelligence covering:
//  1. Image Validation & Preprocessing (clear printed, rotated/skewed, blurry,
//     low-res, handwritten/low-confidence escalation, blank/empty, corrupted,
//     unsupported file type)
//  2. Multi-Attribute Medicine Catalogue Matching (exact, different strength,
//     different dosage form, brand/generic, safe abbreviation, similar/typo,
//     duplicates, unmatched, advisory alternatives, catalogue search)
//  3. Clinical Safety, Pharmacist Verification, Rejection & RBAC Enforcement
//     (low confidence gate, missing dosage/duration, pharmacist correction,
//     rejected prescription, unauthorized user, unauthorized dispensing attempt)

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'fs/promises';
import http from 'node:http';
import os from 'os';
import path from 'path';
import express from 'express';
import sharp from 'sharp';

process.env.NODE_ENV = 'development';
process.env.AUTH_ENABLED = 'false';
process.env.OCR_ENGINE = 'tesseract';
process.env.OCR_FALLBACK_TO_TESSERACT = 'true';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'medicare-rx-intel-'));
process.env.PRIVATE_STORAGE_DIR = tempRoot;

const { errorHandler } = await import('../src/middleware/errorHandler.js');
const { validateImageQuality, preprocessImage } = await import(
  '../src/services/imagePreprocess.service.js'
);
const { extractPrescriptionFields } = await import(
  '../src/services/prescriptionExtraction.service.js'
);
const {
  matchSingleMedicine,
  matchPrescriptionMedicines,
  searchMedicineCatalogue,
} = await import('../src/services/medicineMatching.service.js');
const { evaluatePrescriptionConfidence, classifyPercentageTier } = await import(
  '../src/services/confidenceEngine.service.js'
);
const ocrService = await import('../src/services/ocr.service.js');
const uploadsService = await import('../src/services/prescriptionUploads.service.js');
const uploadsRouter = (await import('../src/routes/prescriptionUploads.routes.js')).default;
const { requirePermission, requireAnyPermission } = await import('../src/middleware/authorize.js');
const { authEnv } = await import('../src/config/authEnv.js');
const { PERMISSIONS, DEFAULT_ROLE_PERMISSIONS, ROLES } = await import('../src/config/roles.js');

// Helper: render synthetic prescription PNG via SVG + sharp
async function renderSyntheticPrescriptionPng({
  width = 900,
  height = 500,
  rotateDeg = 0,
  blurSigma = 0,
  lines = [
    'CITY HOSPITAL CLINIC',
    'Patient Name: Priya Nair',
    'Doctor: Dr. Arjun Mehta',
    'Date: 2026-12-01',
    '1. Tab. Paracetamol 500mg 1 tab twice daily for 5 days after food',
    '2. Cap. Amoxicillin 500mg 1 cap three times daily for 7 days',
  ],
  fontFamily = 'DejaVu Sans, Arial, sans-serif',
  fontSize = 24,
} = {}) {
  const textElements = lines
    .map(
      (line, idx) =>
        `<text x="48" y="${64 + idx * 52}" font-family="${fontFamily}" font-size="${fontSize}" fill="#111111">${line
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')}</text>`
    )
    .join('\n');

  const svg = Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#ffffff"/>
      <g transform="rotate(${rotateDeg} ${width / 2} ${height / 2})">
        ${textElements}
      </g>
    </svg>`
  );

  let pipeline = sharp(svg).png();
  if (blurSigma > 0) {
    pipeline = sharp(await pipeline.toBuffer()).blur(blurSigma).png();
  }
  return pipeline.toBuffer();
}

function createInMemoryOcrDb() {
  const uploads = new Map();
  const audits = [];
  let auditSeq = 1;

  const executeQuery = async (sql, params = []) => {
    const q = sql.trim();
    if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(q)) return { rows: [], rowCount: 0 };
    if (/SELECT pg_advisory_xact_lock/i.test(q)) return { rows: [{ pg_advisory_xact_lock: '' }], rowCount: 1 };

    if (/SELECT \* FROM prescription_uploads\s+WHERE checksum_sha256 = \$1/i.test(q)) {
      const matches = [...uploads.values()].filter((r) => r.checksum_sha256 === params[0] && !r.deleted_at);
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
      uploads.set(id, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (/UPDATE prescription_uploads SET /i.test(q) && /WHERE id = \$1 RETURNING \*/i.test(q)) {
      const row = uploads.get(params[0]);
      if (!row) return { rows: [], rowCount: 0 };
      const setMatch = q.match(/SET\s+([\s\S]+?)\s+WHERE id = \$1/i);
      if (setMatch) {
        setMatch[1].split(',').forEach((assign) => {
          const [col, valExpr] = assign.split('=').map((s) => s.trim());
          const idxMatch = valExpr.match(/^\$(\d+)$/);
          if (idxMatch) row[col] = params[Number(idxMatch[1]) - 1];
        });
      }
      row.updated_at = new Date();
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (/SELECT \* FROM prescription_uploads\s+WHERE id = \$1/i.test(q)) {
      const row = uploads.get(params[0]);
      if (!row || (/deleted_at IS NULL/i.test(q) && row.deleted_at)) return { rows: [], rowCount: 0 };
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (/INSERT INTO prescription_upload_audit/i.test(q)) {
      const entry = {
        id: auditSeq++,
        upload_id: params[0],
        action: params[1],
        details: typeof params[2] === 'string' ? JSON.parse(params[2]) : params[2],
        actor_label: params[3],
        ip_address: params[4],
        user_agent: params[5],
        created_at: new Date(),
      };
      audits.push(entry);
      return { rows: [{ ...entry }], rowCount: 1 };
    }
    if (/FROM prescription_upload_audit\s+WHERE upload_id = \$1/i.test(q)) {
      const rows = audits.filter((a) => a.upload_id === params[0]).map((a) => ({ ...a }));
      return { rows, rowCount: rows.length };
    }
    if (/SELECT COUNT\(\*\)::int AS total FROM prescription_uploads/i.test(q)) {
      return { rows: [{ total: uploads.size }], rowCount: 1 };
    }
    if (/SELECT \* FROM prescription_uploads[\s\S]*ORDER BY created_at DESC/i.test(q)) {
      return { rows: [...uploads.values()].map((r) => ({ ...r })), rowCount: uploads.size };
    }
    throw new Error(`Unhandled SQL: ${q}`);
  };

  return {
    uploads,
    audits,
    query: executeQuery,
    connect: async () => ({ query: executeQuery, release: () => {} }),
  };
}

// =====================================================================
// 1. OCR & IMAGE PREPROCESSING TESTS
// =====================================================================
describe('1. Image Validation & Preprocessing Pipeline', () => {
  const workDir = path.join(tempRoot, 'img-tests');

  before(async () => {
    await fs.mkdir(workDir, { recursive: true });
  });

  after(async () => {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  });

  test('clear printed prescription preprocesses cleanly on a derived copy and preserves original', async () => {
    const buf = await renderSyntheticPrescriptionPng();
    const imgPath = path.join(workDir, 'clear-printed.png');
    await fs.writeFile(imgPath, buf);
    const origStat = await fs.stat(imgPath);

    const pre = await preprocessImage(imgPath);
    assert.notEqual(pre.preprocessedPath, imgPath, 'must create a derived copy');
    assert.equal(pre.quality.isBlank, false);
    assert.equal(pre.quality.isLowResolution, false);
    assert.ok(pre.stepsApplied.includes('exif_orientation'));
    assert.ok(pre.stepsApplied.includes('grayscale'));
    assert.ok(pre.stepsApplied.includes('adaptive_illumination_binarization'));

    // Original image untouched
    const afterStat = await fs.stat(imgPath);
    assert.equal(afterStat.size, origStat.size);
    await fs.unlink(pre.preprocessedPath).catch(() => {});
  });

  test('rotated / skewed image undergoes deskew estimation and orientation preprocessing', async () => {
    const buf = await renderSyntheticPrescriptionPng({ rotateDeg: 4 });
    const imgPath = path.join(workDir, 'rotated-skewed.png');
    await fs.writeFile(imgPath, buf);

    const pre = await preprocessImage(imgPath);
    assert.equal(pre.quality.isBlank, false);
    assert.ok(pre.width > 0 && pre.height > 0);
    assert.equal(typeof pre.deskewAngleDeg, 'number');
    await fs.unlink(pre.preprocessedPath).catch(() => {});
  });

  test('blurred image is detected as blurry with an explicit pharmacist warning', async () => {
    const buf = await renderSyntheticPrescriptionPng({ blurSigma: 12 });
    const imgPath = path.join(workDir, 'blurred.png');
    await fs.writeFile(imgPath, buf);

    const quality = await validateImageQuality(imgPath);
    assert.equal(quality.isBlurry, true, `expected blurry detection (sharpness=${quality.sharpnessScore})`);
    assert.ok(quality.warnings.some((w) => /blurry/i.test(w)));
  });

  test('low-resolution image is flagged and upscaled during preprocessing', async () => {
    const buf = await renderSyntheticPrescriptionPng({ width: 240, height: 140, fontSize: 11 });
    const imgPath = path.join(workDir, 'low-res.png');
    await fs.writeFile(imgPath, buf);

    const pre = await preprocessImage(imgPath);
    assert.equal(pre.quality.isLowResolution, true);
    assert.ok(pre.stepsApplied.includes('resolution_upscale'));
    assert.ok(pre.width > pre.originalWidth, 'low-res scan must be upscaled');
    await fs.unlink(pre.preprocessedPath).catch(() => {});
  });

  test('empty / blank white image is explicitly flagged as blank', async () => {
    const blankBuf = await sharp({
      create: { width: 400, height: 300, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .png()
      .toBuffer();
    const imgPath = path.join(workDir, 'blank.png');
    await fs.writeFile(imgPath, blankBuf);

    const quality = await validateImageQuality(imgPath);
    assert.equal(quality.isBlank, true);
    assert.ok(quality.warnings.some((w) => /blank/i.test(w)));
  });

  test('corrupted image bytes fail validation cleanly', async () => {
    const corruptPath = path.join(workDir, 'corrupt.png');
    await fs.writeFile(corruptPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03]));
    await assert.rejects(() => validateImageQuality(corruptPath));
  });

  test('handwritten-style low-confidence OCR escalates to review_required honestly without claiming accuracy', () => {
    const rawHandwritten = 'Tab. Amox??? 500mg ???\n~~garbled###$$$line~~';
    const extraction = extractPrescriptionFields(rawHandwritten, { ocrConfidence: 48 });
    const matching = matchPrescriptionMedicines(extraction.medicines);
    const conf = evaluatePrescriptionConfidence({
      ocrConfidence: 48,
      ocrEngine: 'tesseract.js',
      ocrDiagnostics: { wordCount: 8, lowConfidenceWordCount: 6, lowConfidenceRatio: 0.75, suspectedHandwriting: true },
      extraction,
      medicineMatching: matching,
    });

    assert.equal(conf.ocrConfidence.tier, 'low');
    assert.equal(conf.hasLowConfidenceField, true);
    assert.equal(conf.hasEscalations, true);
    assert.equal(conf.requiresPharmacistReview, true);
    assert.ok(conf.escalationReasons.some((r) => /handwriting/i.test(r)));
    assert.ok(extraction.unreadableSegments.length >= 1);
  });
});

// =====================================================================
// 2. MEDICINE INTELLIGENCE & CATALOGUE MATCHING TESTS
// =====================================================================
describe('2. Medicine Intelligence & Catalogue Matching', () => {
  test('exact match (name + strength + dosage form) produces High overall match', () => {
    const res = matchSingleMedicine({
      medicineName: 'Paracetamol',
      rawMedicineText: 'Paracetamol',
      strength: '500mg',
      dosageForm: 'tablet',
    });

    assert.equal(res.matchStatus, 'EXACT_MATCH');
    assert.equal(res.overallMatch, 'High');
    assert.equal(res.topCandidate.genericName, 'Paracetamol');
    assert.equal(res.topCandidate.attributeExplanation.nameMatch, 'High');
    assert.equal(res.topCandidate.attributeExplanation.strengthMatch, 'Exact');
    assert.equal(res.topCandidate.attributeExplanation.formMatch, 'Exact');
    assert.ok(res.matchConfidence >= 90);
  });

  test('same medicine with DIFFERENT strength is NEVER treated as exact match', () => {
    const res = matchSingleMedicine({
      medicineName: 'Paracetamol',
      rawMedicineText: 'Paracetamol',
      strength: '750mg', // catalogue has 500mg, 650mg, 1000mg
      dosageForm: 'tablet',
    });

    assert.notEqual(res.matchStatus, 'EXACT_MATCH');
    assert.equal(res.matchStatus, 'REVIEW_REQUIRED');
    assert.equal(res.overallMatch, 'Requires review');
    assert.equal(res.topCandidate.attributeExplanation.strengthMatch, 'Different');
    assert.equal(res.requiresPharmacistReview, true);
    assert.ok(res.matchConfidence < 70, 'strength mismatch must cap confidence below 70%');
  });

  test('same medicine with DIFFERENT dosage form is NEVER treated as exact match', () => {
    const res = matchSingleMedicine({
      medicineName: 'Metformin',
      rawMedicineText: 'Metformin',
      strength: '500mg',
      dosageForm: 'syrup', // catalogue only lists tablet
    });

    assert.notEqual(res.matchStatus, 'EXACT_MATCH');
    assert.equal(res.matchStatus, 'REVIEW_REQUIRED');
    assert.equal(res.overallMatch, 'Requires review');
    assert.equal(res.topCandidate.attributeExplanation.formMatch, 'Different');
    assert.equal(res.requiresPharmacistReview, true);
    assert.ok(res.matchConfidence < 70);
  });

  test('brand/generic relationships resolve accurately (Crocin -> Paracetamol, Augmentin -> Amoxicillin-Clavulanate)', () => {
    const crocin = matchSingleMedicine({
      medicineName: 'Crocin',
      rawMedicineText: 'Crocin',
      strength: '500mg',
      dosageForm: 'tablet',
    });
    assert.equal(crocin.topCandidate.genericName, 'Paracetamol');
    assert.equal(crocin.topCandidate.matchKind, 'exact_brand');
    assert.equal(crocin.matchStatus, 'EXACT_MATCH');

    const augmentin = matchSingleMedicine({
      medicineName: 'Augmentin',
      rawMedicineText: 'Augmentin',
      strength: '625mg',
      dosageForm: 'tablet',
    });
    assert.equal(augmentin.topCandidate.genericName, 'Amoxicillin-Clavulanate');
    assert.equal(augmentin.topCandidate.matchKind, 'exact_brand');
  });

  test('safe abbreviation PCM resolves to Paracetamol while keeping explanation transparent', () => {
    const pcm = matchSingleMedicine({
      medicineName: 'PCM',
      rawMedicineText: 'PCM',
      strength: '500mg',
      dosageForm: 'tablet',
    });
    assert.equal(pcm.topCandidate.genericName, 'Paracetamol');
    assert.equal(pcm.topCandidate.matchKind, 'abbreviation');
  });

  test('similar / misspelled medicine name is flagged Partial / Requires review and never auto-exact', () => {
    const typo = matchSingleMedicine({
      medicineName: 'Metformn',
      rawMedicineText: 'Metformn',
      strength: '500mg',
      dosageForm: 'tablet',
    });
    assert.equal(typo.topCandidate.genericName, 'Metformin');
    assert.equal(typo.topCandidate.attributeExplanation.nameMatch, 'Partial');
    assert.equal(typo.overallMatch, 'Requires review');
    assert.equal(typo.requiresPharmacistReview, true);
  });

  test('duplicate medicines (same generic via brand + generic) are detected and flagged', () => {
    const result = matchPrescriptionMedicines([
      { medicineName: 'Paracetamol', strength: '500mg', dosageForm: 'tablet' },
      { medicineName: 'Crocin', strength: '500mg', dosageForm: 'tablet' },
    ]);

    assert.equal(result.duplicateCount, 1);
    assert.equal(result.duplicates[0].genericName, 'Paracetamol');
    assert.equal(result.items[0].isDuplicate, true);
    assert.equal(result.items[1].isDuplicate, true);
    assert.equal(result.items[0].requiresPharmacistReview, true);
  });

  test('unmatched medicine is marked UNMATCHED with zero fabricated candidates', () => {
    const res = matchSingleMedicine({
      medicineName: 'Zylotraxin',
      rawMedicineText: 'Zylotraxin',
      strength: '250mg',
      dosageForm: 'tablet',
    });

    assert.equal(res.matchStatus, 'UNMATCHED');
    assert.equal(res.overallMatch, 'Unmatched');
    assert.equal(res.topCandidate, null);
    assert.deepEqual(res.candidates, []);
    assert.equal(res.requiresPharmacistReview, true);
  });

  test('catalogue search returns matching formulary entries for pharmacist manual selection', () => {
    const hits = searchMedicineCatalogue('amox');
    assert.ok(hits.some((h) => h.genericName === 'Amoxicillin'));
    assert.ok(hits.some((h) => h.genericName === 'Amoxicillin-Clavulanate'));
  });

  test('confidence tier thresholds match High 90-100%, Medium 70-89%, Low <70%, and null Unavailable', () => {
    assert.equal(classifyPercentageTier(95), 'high');
    assert.equal(classifyPercentageTier(90), 'high');
    assert.equal(classifyPercentageTier(89), 'medium');
    assert.equal(classifyPercentageTier(70), 'medium');
    assert.equal(classifyPercentageTier(69), 'low');
    assert.equal(classifyPercentageTier(null), 'unavailable');
  });
});

// =====================================================================
// 3. SAFETY, VERIFICATION WORKFLOW & RBAC TESTS
// =====================================================================
describe('3. Clinical Safety, Pharmacist Verification & RBAC Enforcement', () => {
  let server;
  let baseUrl;
  let db;

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/prescription-uploads', uploadsRouter);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    uploadsService.__setDbRunnerForTests(null);
    ocrService.__setTesseractRunnerForTests(null);
    await new Promise((r) => server.close(r));
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  });

  beforeEach(() => {
    db = createInMemoryOcrDb();
    uploadsService.__setDbRunnerForTests(db);
  });

  async function postSampleUpload(ocrText, confidence = 85) {
    ocrService.__setTesseractRunnerForTests(async () => ({
      text: ocrText,
      confidence,
      durationMs: 20,
      engine: 'tesseract.js',
    }));
    const pngBuf = await renderSyntheticPrescriptionPng();
    const form = new FormData();
    form.append('prescription', new Blob([pngBuf], { type: 'image/png' }), 'rx-sample.png');
    form.append('uploadSource', 'image');
    const res = await fetch(`${baseUrl}/api/prescription-uploads`, { method: 'POST', body: form });
    return { status: res.status, body: await res.json() };
  }

  test('rejects unsupported file type (spoofed executable as .png) with 415', async () => {
    const form = new FormData();
    form.append('prescription', new Blob([Buffer.from('MZ\x90\x00FAKE_EXE_BYTES')], { type: 'image/png' }), 'malware.png');
    form.append('uploadSource', 'image');
    const res = await fetch(`${baseUrl}/api/prescription-uploads`, { method: 'POST', body: form });
    assert.equal(res.status, 415);
  });

  test('missing dosage and missing duration remain null and trigger review_required', async () => {
    const { status, body } = await postSampleUpload('Patient Name: Kavita Rao\nTab. Metformin\n', 92);
    assert.equal(status, 201);
    assert.equal(body.data.workflowState, 'review_required');
    const med = body.data.extraction.medicines[0];
    assert.equal(med.strength, null);
    assert.equal(med.dosage, null);
    assert.equal(med.duration, null);
    assert.ok(body.data.confidenceSummary.escalationReasons.some((r) => /duration/i.test(r)));
    assert.ok(body.data.confidenceSummary.escalationReasons.some((r) => /dosage|strength/i.test(r)));
  });

  test('pharmacist correction preserves immutable raw OCR text, allows re-matching, and verifies without autonomous dispensing', async () => {
    const { body } = await postSampleUpload(
      'Hospital: Mercy General Hospital\nPatient Name: Ravi Kumar\nDoctor: Dr. S. Patel\nTab. Paracetamol 750mg 1 tablet twice daily after food',
      93
    );
    const id = body.data.id;
    assert.equal(body.data.extraction.hospitalClinic.value, 'Mercy General Hospital');
    assert.equal(body.data.medicineMatching.items[0].matchStatus, 'REVIEW_REQUIRED');

    // Attempt verification WITHOUT explicit confirmation -> blocked 400
    const blocked = await fetch(`${baseUrl}/api/prescription-uploads/${id}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reviewStatus: 'accepted',
        reviewedText: 'Tab. Paracetamol 500mg 1 tablet twice daily for 5 days',
        confirmedUncertainFields: false,
      }),
    });
    assert.equal(blocked.status, 400);

    // Re-match after pharmacist corrects 750mg -> 500mg
    const rematchRes = await fetch(`${baseUrl}/api/prescription-uploads/${id}/match`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        medicines: [{ medicineName: 'Paracetamol', strength: '500mg', dosageForm: 'tablet' }],
      }),
    });
    assert.equal(rematchRes.status, 200);
    const rematchJson = await rematchRes.json();
    assert.equal(rematchJson.data.medicineMatching.items[0].matchStatus, 'EXACT_MATCH');

    // Explicit pharmacist verification
    const verifyRes = await fetch(`${baseUrl}/api/prescription-uploads/${id}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reviewStatus: 'accepted',
        reviewedText: 'Tab. Paracetamol 500mg 1 tablet twice daily for 5 days after food',
        correctedFields: {
          patientName: 'Ravi Kumar',
          medicines: [{ medicineName: 'Paracetamol', strength: '500mg', dosageForm: 'tablet', duration: '5 days' }],
        },
        confirmedUncertainFields: true,
        note: 'Verified with prescriber',
      }),
    });
    assert.equal(verifyRes.status, 200);
    const verifyJson = await verifyRes.json();
    assert.equal(verifyJson.data.workflowState, 'pharmacist_verified');
    assert.equal(verifyJson.data.readyForDispensingHandoff, true);
    assert.equal(verifyJson.data.dispensingAuthorized, false, 'OCR verification must never autonomously dispense');

    // Detail endpoint retains original rawOcrText verbatim
    const detailRes = await fetch(`${baseUrl}/api/prescription-uploads/${id}`);
    const detailJson = await detailRes.json();
    assert.match(detailJson.data.rawOcrText, /750mg/, 'raw OCR text must stay immutable');
    assert.equal(detailJson.data.workflowState, 'pharmacist_verified');
  });

  test('rejected prescription requires a reason, transitions to rejected, and blocks dispensing handoff', async () => {
    const { body } = await postSampleUpload('Illegible handwriting ???', 42);
    const id = body.data.id;

    // Missing reason -> 400
    const noReason = await fetch(`${baseUrl}/api/prescription-uploads/${id}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reviewStatus: 'rejected' }),
    });
    assert.equal(noReason.status, 400);

    // Valid rejection with reason -> 200
    const rejected = await fetch(`${baseUrl}/api/prescription-uploads/${id}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reviewStatus: 'rejected',
        rejectionReason: 'Handwritten prescription illegible; requested clear reissue from prescriber.',
      }),
    });
    assert.equal(rejected.status, 200);
    const rejJson = await rejected.json();
    assert.equal(rejJson.data.workflowState, 'rejected');
    assert.equal(rejJson.data.rejected, true);
    assert.equal(rejJson.data.readyForDispensingHandoff, false);

    const detail = await (await fetch(`${baseUrl}/api/prescription-uploads/${id}`)).json();
    assert.equal(detail.data.workflowState, 'rejected');
    assert.equal(detail.data.review.rejected, true);
    assert.match(detail.data.review.rejectionReason, /illegible/i);
  });

  test('catalogue endpoint returns formulary matches', async () => {
    const res = await fetch(`${baseUrl}/api/prescription-uploads/catalogue?q=paracetamol`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.success, true);
    assert.ok(json.data.some((d) => d.genericName === 'Paracetamol'));
  });

  test('RBAC rejects unauthorized user on review and rejects unauthorized dispensing attempt', () => {
    const originalAuthEnabled = process.env.AUTH_ENABLED;
    process.env.AUTH_ENABLED = 'true';
    assert.equal(authEnv.authEnabled, true);
    try {
      const reviewGuard = requireAnyPermission(PERMISSIONS.PRESCRIPTION_WRITE, PERMISSIONS.PHARMACY_DISPENSE);
      const dispenseGuard = requirePermission(PERMISSIONS.PHARMACY_DISPENSE);

      // Unauthorized user (patient) attempting review -> 403
      let patientErr = null;
      reviewGuard({ permissions: DEFAULT_ROLE_PERMISSIONS[ROLES.PATIENT] }, {}, (err) => {
        patientErr = err;
      });
      assert.ok(patientErr, 'patient must be blocked from pharmacist review');
      assert.equal(patientErr.statusCode, 403);

      // Pharmacist IS authorized for review & dispensing
      let pharmReviewErr = null;
      reviewGuard({ permissions: DEFAULT_ROLE_PERMISSIONS[ROLES.PHARMACIST] }, {}, (err) => {
        pharmReviewErr = err;
      });
      assert.equal(pharmReviewErr, undefined);

      // Unauthorized dispensing attempt (doctor lacking pharmacy:dispense) -> 403
      let doctorDispenseErr = null;
      dispenseGuard({ permissions: DEFAULT_ROLE_PERMISSIONS[ROLES.DOCTOR] }, {}, (err) => {
        doctorDispenseErr = err;
      });
      assert.ok(doctorDispenseErr, 'doctor without pharmacy:dispense must be blocked from dispensing');
      assert.equal(doctorDispenseErr.statusCode, 403);
    } finally {
      process.env.AUTH_ENABLED = originalAuthEnabled;
    }
  });
});
