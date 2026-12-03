// tests/medgemmaClinicalAi.test.js
//
// Phase 3 frontend verification suite for MedGemma AI Clinical Assistant:
//  - API client exports & pure state classification helpers
//  - Honest MODEL NOT CONFIGURED / unavailable / timeout state rendering helpers
//  - Role task-scoping & non-mutating clinician verification record helpers
//  - Routing (/clinical-ai), Navbar navigation, OCR handoff, all 10 modular
//    clinical-ai components, zero browser-storage PHI leaks, zero raw HTML injection

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  MEDGEMMA_MANDATORY_DISCLAIMER,
  MEDGEMMA_TASK_MODES,
  MODEL_STATUS_META,
  getModelStatusMeta,
  classifyMedGemmaError,
  canRoleAccessTask,
  buildClinicianVerificationState,
  fetchMedGemmaStatus,
  queryMedGemmaClinical,
  analyzeClinicalDocument,
  analyzePrescriptionOcrWithMedGemma,
  fetchClinicalEvidence,
} from "../src/api/medgemma.js";

const ROOT = process.cwd();

describe("Phase 3 — Frontend MedGemma API client & UI state helpers", () => {
  test("exports all required MedGemma API functions and clinical task modes", () => {
    assert.equal(typeof fetchMedGemmaStatus, "function");
    assert.equal(typeof queryMedGemmaClinical, "function");
    assert.equal(typeof analyzeClinicalDocument, "function");
    assert.equal(typeof analyzePrescriptionOcrWithMedGemma, "function");
    assert.equal(typeof fetchClinicalEvidence, "function");
    assert.match(MEDGEMMA_MANDATORY_DISCLAIMER, /NOT a medical diagnosis/i);
    assert.equal(MEDGEMMA_TASK_MODES.length, 7);
    assert.ok(MEDGEMMA_TASK_MODES.some((m) => m.id === "ocr_analysis"));
    assert.ok(MEDGEMMA_TASK_MODES.some((m) => m.id === "lab_explanation"));
  });

  test("maps MODEL_NOT_CONFIGURED, READY, TIMEOUT, and SAFETY_REJECTED statuses cleanly", () => {
    assert.equal(getModelStatusMeta("MODEL_NOT_CONFIGURED").label, "MODEL NOT CONFIGURED");
    assert.equal(getModelStatusMeta("MODEL_NOT_CONFIGURED").tone, "amber");
    assert.equal(getModelStatusMeta("READY").tone, "teal");
    assert.equal(getModelStatusMeta("MODEL_TIMEOUT").tone, "coral");
    assert.equal(getModelStatusMeta("SAFETY_REJECTED").tone, "coral");
    assert.ok(MODEL_STATUS_META.MODEL_NOT_CONFIGURED.description.includes("MedGemma 1.5 4B"));
  });

  test("classifies HTTP 401, 403, 400, 429, and AbortError cleanly", () => {
    assert.equal(classifyMedGemmaError({ name: "AbortError" }).cancelled, true);
    assert.equal(classifyMedGemmaError({ status: 401 }).code, "UNAUTHORIZED");
    assert.equal(classifyMedGemmaError({ status: 403 }).code, "FORBIDDEN");
    assert.equal(classifyMedGemmaError({ status: 400 }).code, "BAD_REQUEST");
    assert.equal(classifyMedGemmaError({ status: 429 }).code, "RATE_LIMIT_EXCEEDED");
  });

  test("enforces role task filtering and non-mutating clinician verification helper", () => {
    assert.equal(canRoleAccessTask(["clinical_qa"], "clinical_qa"), true);
    assert.equal(canRoleAccessTask(["clinical_qa"], "ocr_analysis"), false);

    const record = buildClinicianVerificationState({
      reviewerRole: "Doctor",
      note: "Checked INR and allergy profile",
      status: "verified_by_clinician",
    });
    assert.equal(record.mutatesPrescription, false);
    assert.equal(record.reviewerRole, "Doctor");
    assert.equal(record.status, "verified_by_clinician");
    assert.ok(record.acknowledgedAt);
  });
});

describe("Phase 3 — Modular components, routing, OCR integration & PHI hygiene", () => {
  const expectedComponents = [
    "ClinicalChatInterface.jsx",
    "ClinicalInputPanel.jsx",
    "AIResponsePanel.jsx",
    "ClinicalSummaryCard.jsx",
    "EvidenceReferences.jsx",
    "SafetyWarningPanel.jsx",
    "ConfidenceIndicator.jsx",
    "ModelStatusIndicator.jsx",
    "DocumentAnalysisPanel.jsx",
    "ClinicalHistoryContext.jsx",
  ];

  test("all 10 modular clinical-ai components exist with zero browser-storage PHI leaks or raw HTML injection", () => {
    for (const fileName of expectedComponents) {
      const fullPath = path.join(ROOT, "src/components/clinical-ai", fileName);
      assert.ok(fs.existsSync(fullPath), `Missing component: ${fileName}`);
      const src = fs.readFileSync(fullPath, "utf8");
      assert.ok(
        !/\b(localStorage|sessionStorage)\b/.test(src),
        `${fileName} must not persist clinical inputs/outputs in browser storage`
      );
      assert.ok(
        !/dangerouslySetInnerHTML/.test(src),
        `${fileName} must never inject raw HTML`
      );
    }

    const pageSrc = fs.readFileSync(
      path.join(ROOT, "src/pages/AiClinicalAssistantPage.jsx"),
      "utf8"
    );
    assert.ok(!/\b(localStorage|sessionStorage)\b/.test(pageSrc));
    assert.ok(pageSrc.includes("ClinicalChatInterface"));
  });

  test("App.jsx mounts /clinical-ai alongside /clinical-assistant and Navbar includes AI Clinical Assistant", () => {
    const appSrc = fs.readFileSync(path.join(ROOT, "src/App.jsx"), "utf8");
    const navSrc = fs.readFileSync(path.join(ROOT, "src/components/Navbar.jsx"), "utf8");
    const ocrSrc = fs.readFileSync(path.join(ROOT, "src/pages/PrescriptionOcrPage.jsx"), "utf8");

    assert.ok(appSrc.includes('lazy(() => import("./pages/AiClinicalAssistantPage"))'));
    assert.ok(appSrc.includes('path="/clinical-ai"'));
    assert.ok(appSrc.includes('path="/clinical-assistant"'));
    assert.ok(navSrc.includes('"AI Clinical Assistant"'));
    assert.ok(navSrc.includes('"Clinical AI"'));
    assert.ok(ocrSrc.includes('navigate("/clinical-ai"'));
  });

  test("AIResponsePanel explicitly renders MODEL NOT CONFIGURED and 4-layer attribution", () => {
    const respSrc = fs.readFileSync(
      path.join(ROOT, "src/components/clinical-ai/AIResponsePanel.jsx"),
      "utf8"
    );
    const summarySrc = fs.readFileSync(
      path.join(ROOT, "src/components/clinical-ai/ClinicalSummaryCard.jsx"),
      "utf8"
    );
    const evidenceSrc = fs.readFileSync(
      path.join(ROOT, "src/components/clinical-ai/EvidenceReferences.jsx"),
      "utf8"
    );

    assert.ok(respSrc.includes("MODEL NOT CONFIGURED"));
    assert.ok(respSrc.includes("Pending Clinician Verification"));
    assert.ok(summarySrc.includes("User-Supplied Facts"));
    assert.ok(summarySrc.includes("Document-Extracted Facts"));
    assert.ok(summarySrc.includes("AI-Generated Clinical Interpretation"));
    assert.ok(evidenceSrc.includes("Not Externally Verified"));
  });
});
