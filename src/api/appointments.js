import { apiClient } from "./client.js";

/**
 * Fetch appointments for the authenticated user / tenant.
 * @param {{ patientId?: string }} [filters]
 * @returns {Promise<Array<object>>}
 */
export async function fetchAppointments(filters = {}) {
  const params = new URLSearchParams();
  if (filters.patientId) params.set("patientId", filters.patientId);
  const qs = params.toString();
  const { data } = await apiClient.get(`/appointments${qs ? `?${qs}` : ""}`);
  const payload = data?.data ?? data;
  return Array.isArray(payload) ? payload : [];
}

/**
 * Book an appointment via the authenticated backend API.
 * @param {{ patientId: string, doctorId?: string, doctorName?: string, specialty?: string, date: string, time: string, reason?: string }} payload
 * @returns {Promise<object>}
 */
export async function bookAppointment(payload) {
  const { data } = await apiClient.post("/appointments", payload);
  return data?.data ?? data;
}

/**
 * Cancel an appointment by ID.
 * @param {string} id
 * @returns {Promise<object>}
 */
export async function cancelAppointment(id) {
  const { data } = await apiClient.delete(`/appointments/${encodeURIComponent(id)}`);
  return data?.data ?? data;
}

/**
 * Reschedule an appointment by ID.
 * @param {string} id
 * @param {{ date: string, time: string }} payload
 * @returns {Promise<object>}
 */
export async function rescheduleAppointment(id, payload) {
  const { data } = await apiClient.patch(`/appointments/${encodeURIComponent(id)}/reschedule`, payload);
  return data?.data ?? data;
}
