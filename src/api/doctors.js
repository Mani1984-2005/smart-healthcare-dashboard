import { apiClient } from "./client.js";

/**
 * Fetch doctors visible to the authenticated user's tenant.
 * @param {{ specialty?: string, name?: string }} [filters]
 * @returns {Promise<Array<object>>}
 */
export async function fetchDoctors(filters = {}) {
  const params = new URLSearchParams();
  if (filters.specialty) params.set("specialty", filters.specialty);
  if (filters.name) params.set("name", filters.name);
  const qs = params.toString();
  const { data } = await apiClient.get(`/doctors${qs ? `?${qs}` : ""}`);
  const payload = data?.data ?? data;
  return Array.isArray(payload) ? payload : [];
}

/**
 * Fetch distinct doctor specialties available in the authenticated user's tenant.
 * @returns {Promise<string[]>}
 */
export async function fetchSpecialties() {
  const { data } = await apiClient.get("/doctors/specialties");
  const payload = data?.data ?? data;
  return Array.isArray(payload) ? payload : [];
}
