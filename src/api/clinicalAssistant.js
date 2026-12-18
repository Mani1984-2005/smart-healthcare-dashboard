// src/api/clinicalAssistant.js
// Client API layer for MediCare Pro Clinical Decision Support (MedGemma + safety rules).
// All calls forward optional AbortSignal through apiClient and never store tokens in Web Storage.

import { apiClient } from './client.js';

export const CLINICAL_AI_DISCLAIMER =
  'Clinical decision support output is an unverified advisory suggestion only. It is NOT a diagnosis or autonomous prescription and must be reviewed and verified by a licensed healthcare professional before clinical action.';

function parseCommaList(input) {
  if (Array.isArray(input)) {
    return input.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof input === 'string' && input.trim()) {
    return input
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

/** Fetch safe non-secret Clinical AI provider readiness status. */
export async function fetchClinicalAssistantStatus(config = {}) {
  const { data } = await apiClient.get('/clinical-assistant/status', config);
  return data.data;
}

/** Submit a clinician decision-support query to MedGemma / deterministic safety rules. */
export async function queryClinicalAssistant(
  {
    query,
    sessionId = undefined,
    prescriptionId = undefined,
    patientId = undefined,
    currentMedicines = [],
    knownAllergies = [],
    diagnosisText = '',
  } = {},
  config = {}
) {
  const payload = {
    question: String(query || '').trim(),
    ...(sessionId ? { sessionId } : {}),
    ...(prescriptionId ? { prescriptionId } : {}),
    ...(patientId ? { patientId } : {}),
    currentMedicines: parseCommaList(currentMedicines),
    knownAllergies: parseCommaList(knownAllergies),
    ...(diagnosisText && String(diagnosisText).trim()
      ? { diagnosisText: String(diagnosisText).trim() }
      : {}),
  };

  const { data } = await apiClient.post('/clinical-assistant/query', payload, config);
  return data.data;
}

/** Retrieve all messages in an existing Clinical AI session. */
export async function fetchClinicalAssistantSession(sessionId, config = {}) {
  const { data } = await apiClient.get(`/clinical-assistant/sessions/${sessionId}`, config);
  return data.data;
}

/** Retrieve Clinical AI history linked to a prescription record. */
export async function fetchPrescriptionAssistantHistory(prescriptionId, config = {}) {
  const { data } = await apiClient.get(
    `/clinical-assistant/prescriptions/${prescriptionId}`,
    config
  );
  return data.data;
}
