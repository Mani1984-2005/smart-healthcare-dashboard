import { apiClient } from "./client.js";

/**
 * Fetch clinical analytics dashboard metrics for the authenticated tenant.
 * @returns {Promise<object>}
 */
export async function fetchAnalyticsDashboard() {
  const { data } = await apiClient.get("/analytics/dashboard");
  return data?.data ?? data ?? {};
}
