/**
 * Derives a canonical cache-isolation key from the authenticated user's
 * identity and verified hospital/tenant binding.
 * Harmless token refreshes with the same user and tenant produce the same key.
 */
export function getCacheSessionKey(user) {
  if (!user) return "anonymous";
  const uid = user.uid || user.sub || user.id || "unknown";
  const tenant =
    user.hospital_id || user.hospitalId || user.tenantId || user.tenant_id || "default";
  return `${String(uid)}::${String(tenant)}`;
}

/**
 * Cancels any in-flight queries from a previous identity/tenant so stale
 * responses cannot repopulate the cache, then clears all cached entries.
 */
export async function clearTenantQueryCache(queryClient) {
  if (!queryClient) return;
  await queryClient.cancelQueries();
  queryClient.clear();
}
