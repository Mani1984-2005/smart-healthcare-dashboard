import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import pool from '../src/config/db.js';
import {
  resolvePermissions,
  invalidatePermissionsCache,
} from '../src/services/rbac.service.js';

describe('Phase 1.3B — RBAC Permission Cache & Invalidation', () => {
  it('caches role_permissions reads, returns defensive copies, invalidates cleanly, and does not cache DB failures', async () => {
    invalidatePermissionsCache();
    const origQuery = pool.query.bind(pool);
    let selectCount = 0;
    let shouldFail = false;

    pool.query = async (sql, params) => {
      if (typeof sql === 'string' && sql.includes('FROM permissions p')) {
        selectCount += 1;
        if (shouldFail) throw new Error('transient db outage');
        return { rows: [{ key: 'patient:read' }, { key: 'appointment:read' }] };
      }
      return origQuery(sql, params);
    };

    try {
      // 1. Transient failure -> FAILS CLOSED: deny (no default grant) and do
      // NOT poison the cache (V-9: defaults on outage granted admin roles
      // every permission and silently undid deliberate revocations).
      shouldFail = true;
      const deniedPerms = await resolvePermissions(['doctor']);
      assert.deepEqual(deniedPerms, []);
      assert.equal(selectCount, 1);

      // 2. Recovery -> hits DB and populates cache
      shouldFail = false;
      const first = await resolvePermissions(['doctor']);
      assert.deepEqual(first, ['patient:read', 'appointment:read']);
      assert.equal(selectCount, 2);

      // Mutating returned array must not mutate cache
      first.push('tampered:perm');

      // 3. Cache hit -> no additional DB query, normalized key order ['doctor'] vs ['doctor', 'doctor']
      const second = await resolvePermissions(['doctor', 'doctor']);
      assert.deepEqual(second, ['patient:read', 'appointment:read']);
      assert.equal(selectCount, 2);

      // 4. Explicit invalidation -> next call re-queries DB
      invalidatePermissionsCache();
      const third = await resolvePermissions(['doctor']);
      assert.deepEqual(third, ['patient:read', 'appointment:read']);
      assert.equal(selectCount, 3);

      // 5. RBAC_PERMISSION_CACHE_TTL_MS=0 disables caching (multi-instance strict mode)
      process.env.RBAC_PERMISSION_CACHE_TTL_MS = '0';
      await resolvePermissions(['doctor']);
      await resolvePermissions(['doctor']);
      assert.equal(selectCount, 5);
    } finally {
      delete process.env.RBAC_PERMISSION_CACHE_TTL_MS;
      pool.query = origQuery;
      invalidatePermissionsCache();
    }
  });
});
