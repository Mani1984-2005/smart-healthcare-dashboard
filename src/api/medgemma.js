// src/api/medgemma.js
//
// Frontend API client and pure clinical-UI state helpers for Phase 3
// MedGemma Clinical Intelligence (/api/medgemma/*).
//
// Strictly keeps API keys/endpoints server-side and never persists clinical
// prompts, responses, or patient data in browser storage.

import { apiClient } from "./client.js";

export const MEDGEMMA_MANDATORY_DISCLAIMER =
  "AI-generated clinical support (MedGemma) — NOT a medical diagnosis, prescription, or treatment order. All AI insights, summaries, and medication flags must be independently reviewed and verified by a qualified licensed healthcare professional before clinical use.";

export const MEDGEMMA_TASK_MODES = Object.freeze([
  {
    id: "clinical_qa",
    label: "Clinical Q&A",
    shortLabel: "Clinical Q&A",
    description: "Evidence-framed clinical question answering with uncertainty and limitations.",
    placeholder:
      "e.g., What bleeding monitoring and interaction precautions apply when reviewing Warfarin 5mg alongside Aspirin 75mg?",
  },
  {
    id: "document_summary",
    label: "Document Summary",
    shortLabel: "Doc Summary",
    description: "Structured summarization of clinical notes, discharge summaries, or referral letters.",
    placeholder:
      "Optional focus question (or paste a clinical document in the Document Analysis panel)...",
  },
  {
    id: "lab_explanation",
    label: "Lab Explanation",
    shortLabel: "Lab Report",
    description: "Interpret laboratory panel results and flag missing context or critical values.",
    placeholder:
      "e.g., Explain HbA1c 8.4%, Creatinine 1.6 mg/dL, eGFR 44 mL/min for clinician review.",
  },
  {
    id: "prescription_interpretation",
    label: "Prescription Review",
    shortLabel: "Prescription",
    description: "Interpret prescription instructions and flag dosing/verification items for pharmacists.",
    placeholder:
      "e.g., Interpret this prescription text and list items that require pharmacist verification.",
  },
  {
    id: "medication_safety",
    label: "Medication Safety",
    shortLabel: "Med Safety",
    description: "Medication information, interaction-risk flagging, and allergy checks for professional verification.",
    placeholder:
      "e.g., Review listed medicines and documented allergies for potential contraindications.",
  },
  {
    id: "patient_history_summary",
    label: "History Summary",
    shortLabel: "History",
    description: "Summarize authorized patient clinical history context and identify missing details.",
    placeholder:
      "e.g., Summarize key active conditions, medications, and gaps in this clinical history.",
  },
  {
    id: "ocr_analysis",
    label: "OCR Prescription",
    shortLabel: "OCR Analysis",
    description: "Read-only MedGemma interpretation of an existing Prescription OCR upload without mutating OCR records.",
    placeholder:
      "Optional clinician/pharmacist question about the selected Prescription OCR upload...",
  },
]);

export const MODEL_STATUS_META = Object.freeze({
  READY: {
    label: "MedGemma Connected",
    tone: "teal",
    description: "Configured MedGemma inference endpoint is available for clinician-assisted queries.",
  },
  SUCCESS: {
    label: "MedGemma Response Ready",
    tone: "teal",
    description: "Structured MedGemma interpretation completed; mandatory human clinician verification required.",
  },
  MODEL_NOT_CONFIGURED: {
    label: "MODEL NOT CONFIGURED",
    tone: "amber",
    description:
      "No MedGemma 1.5 4B inference endpoint is configured on the server. Deterministic drug-safety and curated reference portals remain available and clearly labelled as non-AI.",
  },
  MODEL_UNAVAILABLE: {
    label: "Model Unavailable",
    tone: "coral",
    description: "Configured MedGemma inference service could not be reached.",
  },
  MODEL_TIMEOUT: {
    label: "Request Timed Out",
    tone: "coral",
    description: "MedGemma inference exceeded the configured timeout threshold.",
  },
  MODEL_INVALID_RESPONSE: {
    label: "Invalid Model Output",
    tone: "coral",
    description: "Upstream response could not be parsed as valid clinical JSON and was rejected.",
  },
  SAFETY_REJECTED: {
    label: "Blocked by Safety Guardrails",
    tone: "coral",
    description: "AI output failed clinical safety verification and was withheld.",
  },
});

export function getModelStatusMeta(status) {
  return (
    MODEL_STATUS_META[status] || {
      label: status || "Unknown Status",
      tone: "slate",
      description: "Inspect backend MedGemma status configuration.",
    }
  );
}

export function classifyMedGemmaError(err) {
  if (err?.name === "AbortError") {
    return {
      code: "ABORTED",
      cancelled: true,
      message: "Clinical AI request cancelled.",
    };
  }
  const status = err?.status || err?.response?.status || null;
  const code = err?.data?.error?.code || err?.code || "REQUEST_FAILED";
  const serverMessage = err?.data?.error?.message || err?.message;

  if (status === 401) {
    return {
      code: "UNAUTHORIZED",
      cancelled: false,
      message: "Authentication required. Please sign in to access the AI Clinical Assistant.",
    };
  }
  if (status === 403) {
    return {
      code: "FORBIDDEN",
      cancelled: false,
      message:
        serverMessage ||
        "Your current role does not have permission to execute this clinical AI workflow.",
    };
  }
  if (status === 400) {
    return {
      code: "BAD_REQUEST",
      cancelled: false,
      message: serverMessage || "Please check your clinical inputs and try again.",
    };
  }
  if (status === 429) {
    return {
      code: "RATE_LIMIT_EXCEEDED",
      cancelled: false,
      message: "Clinical AI request limit reached. Please pause briefly and retry.",
    };
  }
  return {
    code,
    cancelled: false,
    message: serverMessage || "Unable to complete the clinical AI request.",
  };
}

export function canRoleAccessTask(allowedTasks, taskId) {
  if (!Array.isArray(allowedTasks) || allowedTasks.length === 0) return true;
  return allowedTasks.includes(taskId);
}

/**
 * Pure helper creating a local session-only clinician review acknowledgment
 * record. Strictly UI-only — never mutates prescriptions or approves dispensing.
 */
export function buildClinicianVerificationState({ reviewerRole = "Clinician", note = "", status = "verified_by_clinician" } = {}) {
  return {
    status,
    reviewerRole,
    note: String(note || "").trim().slice(0, 300),
    acknowledgedAt: new Date().toISOString(),
    mutatesPrescription: false,
  };
}

export async function fetchMedGemmaStatus({ signal } = {}) {
  const { data } = await apiClient.get("/medgemma/status", { signal });
  return data?.data ?? data;
}

export async function queryMedGemmaClinical(payload, { signal } = {}) {
  const { data } = await apiClient.post("/medgemma/query", payload, { signal });
  return data?.data ?? data;
}

export async function analyzeClinicalDocument(payload, { signal } = {}) {
  const { data } = await apiClient.post("/medgemma/analyze-document", payload, { signal });
  return data?.data ?? data;
}

export async function analyzePrescriptionOcrWithMedGemma(uploadId, payload = {}, { signal } = {}) {
  const safeId = encodeURIComponent(String(uploadId || "").trim());
  const { data } = await apiClient.post(`/medgemma/analyze-ocr/${safeId}`, payload, { signal });
  return data?.data ?? data;
}

export async function fetchClinicalEvidence(params = {}, { signal } = {}) {
  const query = new URLSearchParams();
  if (params.q) query.set("q", params.q);
  if (Array.isArray(params.medicines) && params.medicines.length > 0) {
    query.set("medicines", params.medicines.join(","));
  }
  if (Array.isArray(params.allergies) && params.allergies.length > 0) {
    query.set("allergies", params.allergies.join(","));
  }
  if (params.diagnosis) query.set("diagnosis", params.diagnosis);
  if (params.taskType) query.set("taskType", params.taskType);
  const qs = query.toString();
  const { data } = await apiClient.get(`/medgemma/evidence${qs ? `?${qs}` : ""}`, { signal });
  return data?.data ?? data;
}
