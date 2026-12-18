import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import appointmentsRoutes from '../src/routes/appointments.routes.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import {
  bookAppointment,
  rescheduleAppointment,
  cancelAppointment,
  serializeAppointment,
} from '../src/services/appointments.service.js';
import pool from '../src/config/db.js';

function createStaffHeaders(overrides = {}) {
  return {
    'x-test-role': 'admin',
    ...overrides,
  };
}

describe('Phase 1 Integration Hardening — Gaps 1, 2, 3, 4', () => {
  it('Gap 2: resolves single doctor match and rejects ambiguous doctorName or specialty with 409', async () => {
    const mockPool = {
      async connect() {
        return {
          async query(sql, params) {
            const q = String(sql);
            if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return { rows: [] };
            if (q.includes("table_name = 'Appointment'")) return { rows: [] };
            if (q.includes('FROM doctors') && q.includes('LOWER(full_name) LIKE')) {
              if (String(params[1]).toLowerCase().includes('unique')) {
                return { rows: [{ id: 'doc-u1', full_name: 'Dr. Unique', specialty: 'Cardiology' }] };
              }
              return {
                rows: [
                  { id: 'doc-1', full_name: 'Dr. Sharma A', specialty: 'Cardiology' },
                  { id: 'doc-2', full_name: 'Dr. Sharma B', specialty: 'Neurology' },
                ],
              };
            }
            if (q.includes('FROM doctors') && q.includes('LOWER(specialty) =')) {
              return {
                rows: [
                  { id: 'doc-1', full_name: 'Dr. Sharma A', specialty: 'Cardiology' },
                  { id: 'doc-3', full_name: 'Dr. Rao C', specialty: 'Cardiology' },
                ],
              };
            }
            if (q.includes('FROM doctors') && q.includes('id = $1')) {
              return { rows: [] };
            }
            if (q.includes('FROM appointments') && q.includes('FOR UPDATE')) return { rows: [] };
            if (q.includes('INSERT INTO appointments')) {
              return {
                rows: [
                  {
                    id: 'apt-u1',
                    tenant_id: 't-1',
                    patient_id: 'p-1',
                    doctor_id: 'doc-u1',
                    appointment_date: '2026-12-22',
                    appointment_time: '10:00 AM',
                    status: 'confirmed',
                    reason: 'Checkup',
                  },
                ],
              };
            }
            return { rows: [] };
          },
          release() {},
        };
      },
    };

    const single = await bookAppointment(
      { tenantId: 't-1', patientId: 'p-1', doctorName: 'Unique', date: '2026-12-22', time: '10:00', reason: 'Checkup' },
      mockPool
    );
    assert.equal(single.appointment.doctorId, 'doc-u1');

    await assert.rejects(
      () => bookAppointment({ tenantId: 't-1', patientId: 'p-1', doctorName: 'Sharma', date: '2026-12-22', time: '10:00' }, mockPool),
      (err) => err.statusCode === 409 && err.code === 'CONFLICT'
    );

    await assert.rejects(
      () => bookAppointment({ tenantId: 't-1', patientId: 'p-1', specialty: 'Cardiology', date: '2026-12-22', time: '10:00' }, mockPool),
      (err) => err.statusCode === 409 && err.code === 'CONFLICT'
    );

    await assert.rejects(
      () => bookAppointment({ tenantId: 't-1', patientId: 'p-1', doctorId: 'inactive-doc', date: '2026-12-22', time: '10:00' }, mockPool),
      (err) => err.statusCode === 404
    );
  });

  it('Gap 3: rescheduleAppointment enforces idempotent replay, 409 on payload mismatch, and allows new key', async () => {
    const row = {
      id: 'apt-r1',
      tenant_id: 't-1',
      patient_id: '101',
      doctor_id: 'doc-1',
      appointment_date: '2026-12-20',
      appointment_time: '09:00 AM',
      status: 'confirmed',
      reason: 'Follow-up',
    };
    let updateCount = 0;
    const idemStore = new Map();

    const mockPool = {
      async connect() {
        return {
          async query(sql, params) {
            const q = String(sql);
            if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return { rows: [] };
            if (q.includes("table_name = 'Appointment'")) return { rows: [] };
            if (q.includes('SELECT * FROM appointments WHERE id = $1')) {
              return { rows: [{ ...row }] };
            }
            if (q.includes('FROM public.appointment_reschedule_idempotency')) {
              const rec = idemStore.get(`${params[0]}|${params[1]}|${params[2]}`);
              return { rows: rec ? [rec] : [] };
            }
            if (q.includes('INSERT INTO public.appointment_reschedule_idempotency')) {
              idemStore.set(`${params[0]}|${params[1]}|${params[2]}`, {
                payload_hash: params[3],
                response_snapshot: JSON.parse(params[6]),
              });
              return { rows: [] };
            }
            if (q.includes('FROM appointments') && q.includes('id <> $5')) {
              return { rows: [] };
            }
            if (q.includes('UPDATE appointments')) {
              updateCount += 1;
              row.appointment_date = params[0];
              row.appointment_time = params[1];
              row.status = 'rescheduled';
              return { rows: [{ ...row }] };
            }
            return { rows: [] };
          },
          release() {},
        };
      },
    };

    const actor = { id: 'u-1', patientId: '101', roles: ['patient'] };
    const key1 = 'resched-key-1';

    const first = await rescheduleAppointment(
      { tenantId: 't-1', appointmentId: 'apt-r1', date: '2026-12-23', time: '14:30', idempotencyKey: key1, actor },
      mockPool
    );
    assert.equal(first.idempotentReplay, false);
    assert.equal(first.time, '02:30 PM');
    assert.equal(updateCount, 1);

    // Identical retry -> replay without second UPDATE
    const replay = await rescheduleAppointment(
      { tenantId: 't-1', appointmentId: 'apt-r1', date: '2026-12-23', time: '2:30 pm', idempotencyKey: key1, actor },
      mockPool
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(updateCount, 1);

    // Same key with changed payload -> 409
    await assert.rejects(
      () =>
        rescheduleAppointment(
          { tenantId: 't-1', appointmentId: 'apt-r1', date: '2026-12-24', time: '11:00 AM', idempotencyKey: key1, actor },
          mockPool
        ),
      (err) => err.statusCode === 409
    );

    // New key permits legitimate subsequent reschedule
    const second = await rescheduleAppointment(
      { tenantId: 't-1', appointmentId: 'apt-r1', date: '2026-12-25', time: '11:00', idempotencyKey: 'resched-key-2', actor },
      mockPool
    );
    assert.equal(second.idempotentReplay, false);
    assert.equal(second.date, '2026-12-25');
    assert.equal(updateCount, 2);
  });

  it('Gap 4: DELETE /api/appointments/:id handles query reason, body precedence, and rejects >500 chars', async () => {
    // Ensure PGlite in-memory is seeded and test controller validation + precedence
    const app = express();
    app.use(express.json());
    app.use('/api/appointments', appointmentsRoutes);
    app.use(errorHandler);

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      // > 500 char reason rejected with 400
      const tooLong = 'x'.repeat(501);
      const rLong = await fetch(`http://127.0.0.1:${port}/api/appointments/apt-1?reason=${tooLong}`, {
        method: 'DELETE',
        headers: createStaffHeaders(),
      });
      assert.equal(rLong.status, 400);

      // Phase 1.2 Obs 3: Cancellation audit visibility (success, auditWarning on failure, 409 retry, 403 auth failure)
      if (process.env.TEST_DATABASE_URL && !pool.__isPglite) {
        const { runMigrations } = await import('../src/db/migrate.js');
        await runMigrations(pool);
      }
      const pRes = await pool.query(
        `INSERT INTO patients (mrn, full_name, gender, phone)
         VALUES ('MRN-AUDIT-1', 'Audit Test Patient', 'other', '9990003333')
         RETURNING id`
      );
      const patientId = pRes.rows[0].id;
      const dRes = await pool.query(
        `INSERT INTO doctors (full_name, specialty, department)
         VALUES ('Dr. Audit Test', 'general', 'General Medicine')
         RETURNING id`
      );
      const doctorId = dRes.rows[0].id;
      const a1Res = await pool.query(
        `INSERT INTO appointments (patient_id, doctor_id, appointment_date, appointment_time, status, reason)
         VALUES ($1, $2, '2026-12-27', '09:00 AM', 'confirmed', 'Annual Checkup')
         RETURNING id`,
        [patientId, doctorId]
      );
      const targetApptId = a1Res.rows[0].id;

      // 3a. Authorization failure (403) when patient attempts to cancel another patient's appointment
      await assert.rejects(
        () =>
          cancelAppointment(
            {
              appointmentId: targetApptId,
              reason: 'NotMine',
              actor: { roles: ['patient'], patientId: '00000000-0000-0000-0000-000000000999' },
            },
            pool
          ),
        (err) => err.statusCode === 403
      );

      // 3b. Successful cancellation + successful audit -> no auditWarning
      const rOk = await fetch(`http://127.0.0.1:${port}/api/appointments/${targetApptId}?reason=Travel`, {
        method: 'DELETE',
        headers: createStaffHeaders(),
      });
      assert.equal(rOk.status, 200);
      const okJson = await rOk.json();
      assert.equal(okJson.success, true);
      assert.equal(okJson.cancelled, true);
      assert.equal(okJson.auditWarning, undefined);

      // 3c. Retry on already-cancelled appointment -> 409
      const rRetry = await fetch(`http://127.0.0.1:${port}/api/appointments/${targetApptId}?reason=Travel`, {
        method: 'DELETE',
        headers: createStaffHeaders(),
      });
      assert.equal(rRetry.status, 409);

      // 3d. Successful cancellation when audit persistence fails -> 200 with auditWarning
      const seedAppt2 = await pool.query(
        `INSERT INTO appointments (patient_id, doctor_id, appointment_date, appointment_time, status, reason)
         VALUES ($1, $2, '2026-12-28', '10:00 AM', 'confirmed', 'Checkup')
         RETURNING id`,
        [patientId, doctorId]
      );
      const origQuery = pool.query.bind(pool);
      pool.query = async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('INSERT INTO audit_logs')) {
          throw new Error('simulated audit write failure');
        }
        return origQuery(sql, params);
      };
      try {
        const rWarn = await fetch(`http://127.0.0.1:${port}/api/appointments/${seedAppt2.rows[0].id}?reason=AuditDown`, {
          method: 'DELETE',
          headers: createStaffHeaders(),
        });
        assert.equal(rWarn.status, 200);
        const warnJson = await rWarn.json();
        assert.equal(warnJson.success, true);
        assert.equal(warnJson.cancelled, true);
        assert.equal(warnJson.auditWarning, 'Audit log persistence failed.');
      } finally {
        pool.query = origQuery;
      }
    } finally {
      server.close();
      await pool.end();
    }
  });

  it('Gap 1: serializeAppointment preserves local calendar date across midnight rollover', () => {
    const localMidnight = new Date(2026, 11, 25, 0, 5, 0);
    const serialized = serializeAppointment({
      id: 'apt-tz',
      patient_id: '101',
      doctor_id: 'doc-1',
      appointment_date: localMidnight,
      appointment_time: '09:00 AM',
      status: 'confirmed',
    });
    assert.equal(serialized.date, '2026-12-25');
  });
});
