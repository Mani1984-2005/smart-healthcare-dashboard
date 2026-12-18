import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import pool from '../src/config/db.js';
import rbacRoutes from '../src/routes/rbac.routes.js';
import appointmentsRoutes from '../src/routes/appointments.routes.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { mintDevToken } from '../src/services/keycloakAdapter.service.js';
import { clearRevokedTokensForTests } from '../src/services/tokenRevocation.service.js';
import {
  getOrProvisionUser,
  assignRole,
  revokeRole,
  invalidatePermissionsCache,
} from '../src/services/rbac.service.js';
import * as rbacRepo from '../src/repositories/rbac.repository.js';
import { ROLES } from '../src/config/roles.js';

const ORIGINAL_AUTH_ENABLED = process.env.AUTH_ENABLED;
const ORIGINAL_JWKS = process.env.KEYCLOAK_JWKS_URI;

async function withServer(mountFn, fn) {
  const app = express();
  app.use(express.json());
  mountFn(app);
  app.use(errorHandler);
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

describe('Phase 1.3D — RBAC Query Consolidation & Auth Regression', () => {
  afterEach(async () => {
    process.env.AUTH_ENABLED = ORIGINAL_AUTH_ENABLED;
    if (ORIGINAL_JWKS === undefined) delete process.env.KEYCLOAK_JWKS_URI;
    else process.env.KEYCLOAK_JWKS_URI = ORIGINAL_JWKS;
    invalidatePermissionsCache();
    await clearRevokedTokensForTests();
  });

  it('consolidates user+roles into 1 query for existing users and handles 0, 1, multiple, and missing users cleanly', async () => {
    // Seed user with multiple roles (including duplicate assign attempt)
    const missing = await getOrProvisionUser({
      subject: 'sub-consol-multi-1',
      email: 'multi1@medicare.local',
      fullName: 'Multi Role User',
      tokenRoles: [ROLES.DOCTOR, ROLES.NURSE, ROLES.DOCTOR],
    });
    assert.deepEqual([...missing.roles].sort(), [ROLES.DOCTOR, ROLES.NURSE]);

    // Verify no duplicate user_roles rows exist
    const dupCheck = await pool.query(
      `SELECT role_id, COUNT(*)::int AS cnt FROM user_roles WHERE user_id = $1 GROUP BY role_id`,
      [missing.user.id]
    );
    assert.ok(dupCheck.rows.every((r) => r.cnt === 1));

    // Measure queries executed by getOrProvisionUser on an existing user
    const origQuery = pool.query.bind(pool);
    const seenSql = [];
    pool.query = async (sql, params) => {
      if (typeof sql === 'string') seenSql.push(sql);
      return origQuery(sql, params);
    };
    try {
      const hit = await getOrProvisionUser({
        subject: 'sub-consol-multi-1',
        email: 'multi1@medicare.local',
        fullName: 'Multi Role User',
        tokenRoles: [ROLES.DOCTOR],
      });
      assert.deepEqual([...hit.roles].sort(), [ROLES.DOCTOR, ROLES.NURSE]);
      assert.equal(seenSql.length, 1, 'Expected exactly 1 SQL query for existing provisioned user');
      assert.ok(seenSql[0].includes('LEFT JOIN user_roles'));
    } finally {
      pool.query = origQuery;
    }

    // Zero-role user without token roles falls back to patient
    const zeroUser = await rbacRepo.upsertUserFromToken({
      subject: 'sub-consol-zero-1',
      email: 'zero1@medicare.local',
      fullName: 'Zero Role User',
    });
    assert.ok(zeroUser.id);
    const zeroRes = await getOrProvisionUser({
      subject: 'sub-consol-zero-1',
      email: 'zero1@medicare.local',
      fullName: 'Zero Role User',
      tokenRoles: [],
    });
    assert.deepEqual(zeroRes.roles, [ROLES.PATIENT]);
  });

  it('preserves inactive user 403, revoked token 401, immediate role revocation, and cross-patient 403 under AUTH_ENABLED=true', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;
    if (pool.__isPglite) {
      await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS patient_id TEXT`);
    }

    // Seed patient + user mapping
    const pRes = await pool.query(
      `INSERT INTO patients (mrn, full_name, gender, phone)
       VALUES ('MRN-13D-1', 'Patient 13D', 'other', '9998887776')
       RETURNING id`
    );
    const patientId = pRes.rows[0].id;
    const p2Res = await pool.query(
      `INSERT INTO patients (mrn, full_name, gender, phone)
       VALUES ('MRN-13D-2', 'Patient 13D Two', 'other', '9998887775')
       RETURNING id`
    );
    const otherPatientId = p2Res.rows[0].id;

    const u = await rbacRepo.upsertUserFromToken({
      subject: 'sub-13d-auth-1',
      email: 'auth13d@medicare.local',
      fullName: 'Auth 13D',
    });
    const colCheck = await pool.query(
      `SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'patient_id'`
    );
    if (colCheck.rows.length > 0) {
      await pool.query(`UPDATE users SET patient_id = $1 WHERE id = $2`, [patientId, u.id]);
    }
    await assignRole(u.id, ROLES.PATIENT);

    const token = mintDevToken({
      subject: 'sub-13d-auth-1',
      email: 'auth13d@medicare.local',
      fullName: 'Auth 13D',
      roles: [ROLES.PATIENT],
      patientId,
    });

    await withServer(
      (app) => {
        app.use('/api/auth', rbacRoutes);
        app.use('/api/appointments', appointmentsRoutes);
      },
      async (baseUrl) => {
        // 1. Valid user succeeds
        const me = await fetch(`${baseUrl}/api/auth/me`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(me.status, 200);

        // 2. Cross-patient query is denied (403)
        const cross = await fetch(`${baseUrl}/api/appointments?patientId=${otherPatientId}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(cross.status, 403);

        // 3. Immediate role revocation + permission change
        await assignRole(u.id, ROLES.DOCTOR);
        const docToken = mintDevToken({
          subject: 'sub-13d-auth-1',
          email: 'auth13d@medicare.local',
          fullName: 'Auth 13D',
          roles: [ROLES.DOCTOR],
          patientId,
        });
        const adminRolesCheck1 = await fetch(`${baseUrl}/api/auth/me`, {
          headers: { Authorization: `Bearer ${docToken}` },
        });
        const me1Json = await adminRolesCheck1.json();
        assert.ok(me1Json.data.roles.includes(ROLES.DOCTOR));

        await revokeRole(u.id, ROLES.DOCTOR);
        const adminRolesCheck2 = await fetch(`${baseUrl}/api/auth/me`, {
          headers: { Authorization: `Bearer ${docToken}` },
        });
        const me2Json = await adminRolesCheck2.json();
        assert.equal(me2Json.data.roles.includes(ROLES.DOCTOR), false);

        // 4. Inactive user -> 403 USER_DISABLED
        await pool.query(`UPDATE users SET is_active = false WHERE id = $1`, [u.id]);
        const disabled = await fetch(`${baseUrl}/api/auth/me`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(disabled.status, 403);
        await pool.query(`UPDATE users SET is_active = true WHERE id = $1`, [u.id]);

        // 5. Revoked token -> 401 TOKEN_REVOKED
        const logout = await fetch(`${baseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(logout.status, 200);
        const replay = await fetch(`${baseUrl}/api/auth/me`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(replay.status, 401);
      }
    );
  });
});
