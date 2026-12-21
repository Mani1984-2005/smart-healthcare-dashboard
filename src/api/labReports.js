import { apiClient } from "./client.js";

/**
 * Fetch lab reports for a specific patient.
 * @param {string} patientId
 * @returns {Promise<Array<object>>}
 */
export async function fetchPatientLabReports(patientId) {
  if (!patientId) return [];
  const { data } = await apiClient.get(`/patients/${encodeURIComponent(patientId)}/lab-reports`);
  const payload = data?.data ?? data;
  return Array.isArray(payload) ? payload : [];
}

/**
 * Fetch a single lab report by ID (includes safetyFlags).
 * @param {string} id
 * @returns {Promise<{ data: object, safetyFlags?: Array<object> }>}
 */
export async function fetchLabReportById(id) {
  const { data } = await apiClient.get(`/lab-reports/${encodeURIComponent(id)}`);
  return data;
}

/**
 * Create a lab report via POST /api/lab-reports.
 * @param {{ patientId: string, testName: string, resultValue: string, unit?: string, referenceRange?: string, abnormalFlag?: string, reportDate?: string, prescriptionId?: string, notes?: string }} payload
 * @returns {Promise<object>}
 */
export async function createLabReport(payload) {
  const { data } = await apiClient.post("/lab-reports", payload);
  return data?.data ?? data;
}
