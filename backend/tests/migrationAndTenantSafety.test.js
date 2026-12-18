import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';

import { runMigrations } from '../src/db/migrate.js';
import { mintDevToken } from '../src/services/keycloakAdapter.service.js';
import { ROLES } from '../src/config/roles.js';
import patientsRoutes from '../src/routes/patients.routes.js';
import { authenticate } from '../src/middleware/auth.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import pool from '../src/config/db.js';
import * as rbacRepo from '../src/repositories/rbac.repository.js';

const ORIGINAL_ENV = {
  AUTH_ENABLED: process.env.AUTH_ENABLED,
  NODE_ENV: process.env.NODE_ENV,
  KEYCLOAK_JWKS_URI: process.env.KEYCLOAK_JWKS_URI,
  STRICT_TENANT_ISOLATION: process.env.STRICT_TENANT_ISOLATION,
};

function restoreEnv() {
  for (const [k, v] of Object.entries(ORIGINAL_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

async function withServer(mountFn, runFn) {
  const app = express();
  app.use(express.json());
  mountFn(app);
  app.use(errorHandler);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  try {
    await runFn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('Phase 3.2.2 Migration Safety & Patient Tenant Isolation', () => {
  afterEach(() => {
    restoreEnv();
  });

  it('commits per-file transaction and releases client on migration success', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicare-mig-ok-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'schema.sql'), 'SELECT 1;');
      const events = [];
      let releasedCount = 0;
      const mockPool = {
        async connect() {
          const client = {
            async query(sql) {
              if (sql.includes('information_schema.columns')) {
                events.push('PROBE');
                return { rows: [{ data_type: 'uuid' }] };
              }
              if (sql.includes('CREATE TABLE IF NOT EXISTS public.custom_sql_migrations')) {
                events.push('LEDGER_DDL');
                return { rows: [] };
              }
              if (sql.includes('SELECT checksum FROM public.custom_sql_migrations')) {
                events.push('LEDGER_SELECT');
                return { rows: [] };
              }
              if (sql.includes('INSERT INTO public.custom_sql_migrations')) {
                events.push('LEDGER_INSERT');
                return { rows: [] };
              }
              events.push(sql.trim());
              return { rows: [] };
            },
            release() {
              releasedCount += 1;
              events.push('RELEASE');
            },
          };
          return client;
        },
      };

      const res = await runMigrations(mockPool, tmpDir);
      assert.deepEqual(res.filesApplied, ['schema.sql']);
      assert.deepEqual(res.filesSkipped, []);
      assert.deepEqual(events, ['PROBE', 'RELEASE', 'BEGIN', 'LEDGER_DDL', 'LEDGER_SELECT', 'SELECT 1;', 'LEDGER_INSERT', 'COMMIT', 'RELEASE']);
      assert.equal(releasedCount, 2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rolls back transaction, preserves original error, and releases client on failure', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicare-mig-fail-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'schema.sql'), 'BROKEN SQL;');
      const events = [];
      let releasedCount = 0;
      const mockPool = {
        async connect() {
          return {
            async query(sql) {
              if (sql.includes('information_schema.columns')) {
                return { rows: [{ data_type: 'uuid' }] };
              }
              if (sql.includes('CREATE TABLE IF NOT EXISTS public.custom_sql_migrations')) {
                return { rows: [] };
              }
              if (sql.includes('SELECT checksum FROM public.custom_sql_migrations')) {
                return { rows: [] };
              }
              events.push(sql.trim());
              if (sql.includes('BROKEN SQL')) {
                throw new Error('syntax error at BROKEN');
              }
              return { rows: [] };
            },
            release() {
              releasedCount += 1;
              events.push('RELEASE');
            },
          };
        },
      };

      await assert.rejects(
        () => runMigrations(mockPool, tmpDir),
        /syntax error at BROKEN/
      );
      assert.deepEqual(events, ['RELEASE', 'BEGIN', 'BROKEN SQL;', 'ROLLBACK', 'RELEASE']);
      assert.ok(!events.includes('COMMIT'), 'must never COMMIT after failure');
      assert.equal(releasedCount, 2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('executes reconcile_medicare_pro.sql idempotently on isolated PGlite integer schema and creates all 6 updated_at triggers', async () => {
    const pglite = new PGlite();
    await pglite.waitReady;
    try {
      // Seed minimal legacy integer-keyed tables mirroring medicare_pro
      await pglite.exec(`
        CREATE TABLE patients (
          id SERIAL PRIMARY KEY,
          name VARCHAR(150),
          "bloodGroup" TEXT,
          gender VARCHAR(30),
          phone VARCHAR(30),
          email TEXT,
          address TEXT,
          status TEXT NOT NULL DEFAULT 'Active',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        INSERT INTO patients (name, "bloodGroup") VALUES ('Legacy Patient', 'O+');
        CREATE TABLE doctors (id SERIAL PRIMARY KEY, name VARCHAR(150) NOT NULL);
        CREATE TABLE prescriptions (id SERIAL PRIMARY KEY, patient_id INTEGER REFERENCES patients(id), doctor_id INTEGER REFERENCES doctors(id), created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE lab_reports (id SERIAL PRIMARY KEY, patient_id INTEGER REFERENCES patients(id), test_name VARCHAR(150), created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE prescription_uploads (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), patient_id INTEGER REFERENCES patients(id), doctor_id INTEGER REFERENCES doctors(id), original_filename TEXT NOT NULL, stored_filename TEXT NOT NULL, file_path TEXT NOT NULL, file_size_bytes BIGINT NOT NULL, mime_type VARCHAR(100) NOT NULL, upload_source VARCHAR(20) NOT NULL, status VARCHAR(30) NOT NULL DEFAULT 'uploaded', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE "Doctor" (id TEXT PRIMARY KEY, name TEXT NOT NULL, department TEXT NOT NULL, specialization TEXT NOT NULL, "isAvailable" BOOLEAN NOT NULL DEFAULT true, "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE "Appointment" (id TEXT PRIMARY KEY, "patientId" INTEGER NOT NULL REFERENCES patients(id), "doctorId" TEXT NOT NULL REFERENCES "Doctor"(id), date TIMESTAMP NOT NULL, "timeSlot" TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'SCHEDULED', reason TEXT, "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP);
      `);

      const pgliteAdapter = {
        async connect() {
          return {
            async query(sql, params) {
              const trimmed = sql.trim();
              if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(trimmed)) {
                await pglite.exec(trimmed);
                return { rows: [] };
              }
              if (!params && /;\s*\S/.test(trimmed)) {
                await pglite.exec(sql);
                return { rows: [] };
              }
              return pglite.query(sql, params);
            },
            release() {},
          };
        },
      };

      const first = await runMigrations(pgliteAdapter);
      assert.deepEqual(first.filesApplied, ['reconcile_medicare_pro.sql', 'migration_reschedule_idempotency.sql']);
      assert.deepEqual(first.filesSkipped, []);

      // Re-run to verify ledger skips already-applied migration safely
      const second = await runMigrations(pgliteAdapter);
      assert.deepEqual(second.filesApplied, []);
      assert.deepEqual(second.filesSkipped, ['reconcile_medicare_pro.sql', 'migration_reschedule_idempotency.sql']);

      const trgRes = await pglite.query(`
        SELECT trigger_name, event_object_table
        FROM information_schema.triggers
        WHERE trigger_schema = 'public'
        ORDER BY trigger_name
      `);
      const triggerNames = trgRes.rows.map((r) => r.trigger_name);
      for (const expected of [
        'trg_ai_analyses_updated_at',
        'trg_dispensations_updated_at',
        'trg_hospitals_updated_at',
        'trg_invoices_updated_at',
        'trg_patients_updated_at',
        'trg_prescriptions_updated_at',
      ]) {
        assert.ok(triggerNames.includes(expected), `Missing trigger ${expected}`);
      }

      const pRow = await pglite.query('SELECT mrn, full_name, blood_type FROM patients WHERE id = 1');
      assert.equal(pRow.rows[0].mrn, 'MRN-000001');
      assert.equal(pRow.rows[0].full_name, 'Legacy Patient');
      assert.equal(pRow.rows[0].blood_type, 'O+');
    } finally {
      await pglite.close();
    }
  });

  it('enforces patient tenant isolation: creation, scoped listing, cross-hospital denial, missing context, and legacy NULL handling', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;
    process.env.STRICT_TENANT_ISOLATION = 'true';

    // Ensure PGlite is initialized and seed two hospitals + one legacy NULL-tenant patient
    const hA = '11111111-1111-4111-8111-111111111111';
    const hB = '22222222-2222-4222-8222-222222222222';
    await pool.query(
      `INSERT INTO hospitals (id, code, name) VALUES ($1, 'HOSP-A', 'Hospital A'), ($2, 'HOSP-B', 'Hospital B') ON CONFLICT DO NOTHING`,
      [hA, hB]
    );
    const legacyRes = await pool.query(
      `INSERT INTO patients (mrn, full_name, gender, hospital_id) VALUES ('MRN-999001', 'Legacy Null Tenant', 'female', NULL) ON CONFLICT (mrn) DO UPDATE SET full_name = EXCLUDED.full_name RETURNING id`
    );
    const legacyId = legacyRes.rows[0].id;

    const docA = mintDevToken({ subject: 'doc-hosp-a', roles: [ROLES.DOCTOR], hospitalId: hA });
    const docB = mintDevToken({ subject: 'doc-hosp-b', roles: [ROLES.DOCTOR], hospitalId: hB });
    const docNoTenant = mintDevToken({ subject: 'doc-no-tenant', roles: [ROLES.DOCTOR] });

    await withServer(
      (app) => app.use('/api/patients', patientsRoutes),
      async (baseUrl) => {
        // 1. Create patient under Hospital A (spoofed body.hospitalId is blocked by enforceTenantBoundary or ignored)
        const createRes = await fetch(`${baseUrl}/api/patients`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${docA}` },
          body: JSON.stringify({ fullName: 'Tenant A Patient', gender: 'male' }),
        });
        assert.equal(createRes.status, 201);
        const created = (await createRes.json()).data;
        assert.equal(created.hospitalId, hA);

        // 2. Listing as Hospital A includes Tenant A Patient, excludes legacy NULL under STRICT_TENANT_ISOLATION=true
        const listA = await fetch(`${baseUrl}/api/patients?limit=50`, {
          headers: { Authorization: `Bearer ${docA}` },
        });
        assert.equal(listA.status, 200);
        const idsA = (await listA.json()).data.map((p) => p.id);
        assert.ok(idsA.includes(created.id));
        assert.ok(!idsA.includes(legacyId));

        // 3. Listing as Hospital B does NOT include Tenant A Patient
        const listB = await fetch(`${baseUrl}/api/patients?limit=50`, {
          headers: { Authorization: `Bearer ${docB}` },
        });
        assert.equal(listB.status, 200);
        const idsB = (await listB.json()).data.map((p) => p.id);
        assert.ok(!idsB.includes(created.id));

        // 4. Cross-hospital read, update, delete denied with 403
        const getCross = await fetch(`${baseUrl}/api/patients/${created.id}`, {
          headers: { Authorization: `Bearer ${docB}` },
        });
        assert.equal(getCross.status, 403);

        const patchCross = await fetch(`${baseUrl}/api/patients/${created.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${docB}` },
          body: JSON.stringify({ phone: '9999999999' }),
        });
        assert.equal(patchCross.status, 403);

        const delCross = await fetch(`${baseUrl}/api/patients/${created.id}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${docB}` },
        });
        assert.equal(delCross.status, 403);

        // 5. Missing hospital context under STRICT_TENANT_ISOLATION=true returns 403
        const listNoTenant = await fetch(`${baseUrl}/api/patients`, {
          headers: { Authorization: `Bearer ${docNoTenant}` },
        });
        assert.equal(listNoTenant.status, 403);

        // 6. Legacy NULL hospital_id handling when STRICT_TENANT_ISOLATION=false
        process.env.STRICT_TENANT_ISOLATION = 'false';
        const getLegacyPermissive = await fetch(`${baseUrl}/api/patients/${legacyId}`, {
          headers: { Authorization: `Bearer ${docA}` },
        });
        assert.equal(getLegacyPermissive.status, 200);
      }
    );
  });

  it('resolves integer patientId from DB mapping, rejects NULL DB fallback, and rejects conflicting JWT claims', async () => {
    process.env.AUTH_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    delete process.env.KEYCLOAK_JWKS_URI;

    // Ensure users.patient_id column exists in test PGlite DB for authoritative mapping check
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS patient_id INTEGER`);
    await pool.query(
      `INSERT INTO users (keycloak_subject_id, email, full_name, role, patient_id)
       VALUES
         ('patient-sub-uuid-only', 'unlinked@example.local', 'Unlinked Patient', 'patient', NULL),
         ('patient-sub-int', 'mapped42@example.local', 'Mapped Patient', 'patient', 42)
       ON CONFLICT (keycloak_subject_id) DO UPDATE SET patient_id = EXCLUDED.patient_id`
    );

    const patTokenNullDbWithClaim = mintDevToken({ subject: 'patient-sub-uuid-only', roles: [ROLES.PATIENT], patientId: 99 });
    const patTokenMatching = mintDevToken({ subject: 'patient-sub-int', roles: [ROLES.PATIENT], patientId: 42 });
    const patTokenConflict = mintDevToken({ subject: 'patient-sub-int', roles: [ROLES.PATIENT], patientId: 99 });

    await withServer(
      (app) => {
        app.get('/api/whoami', authenticate, (req, res) => {
          res.json({ id: req.user.id, patientId: req.user.patientId });
        });
      },
      async (baseUrl) => {
        // NULL users.patient_id must NOT fall back to JWT patient_id
        const res1 = await fetch(`${baseUrl}/api/whoami`, {
          headers: { Authorization: `Bearer ${patTokenNullDbWithClaim}` },
        });
        assert.equal(res1.status, 200);
        const body1 = await res1.json();
        assert.equal(body1.patientId, null, 'must never trust JWT patient_id when users.patient_id is NULL');

        // Matching DB users.patient_id=42 succeeds
        const res2 = await fetch(`${baseUrl}/api/whoami`, {
          headers: { Authorization: `Bearer ${patTokenMatching}` },
        });
        assert.equal(res2.status, 200);
        const body2 = await res2.json();
        assert.equal(body2.patientId, 42);

        // Conflicting JWT patient_id vs DB users.patient_id=42 is rejected with 403
        const res3 = await fetch(`${baseUrl}/api/whoami`, {
          headers: { Authorization: `Bearer ${patTokenConflict}` },
        });
        assert.equal(res3.status, 403);
      }
    );

    // Also verify rbacRepo.findUserBySubject existence check is intact
    assert.equal(typeof rbacRepo.findUserBySubject, 'function');
  });
});
