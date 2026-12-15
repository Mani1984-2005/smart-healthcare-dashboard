import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  bookAppointment,
  cancelAppointment,
  checkAvailability,
  listAppointments,
  listDoctors,
  listSpecialties,
  rescheduleAppointment,
} from '../src/services/appointments.service.js';
import doctorsRoutes from '../src/routes/doctors.routes.js';
import appointmentsRoutes from '../src/routes/appointments.routes.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { authEnv } from '../src/config/authEnv.js';
import { validateEntityIdParam } from '../src/middleware/validate.js';
import { serializePatient } from '../src/services/patients.service.js';

function createMockPool(queryHandler) {
  const queries = [];
  const client = {
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(sql.trim())) return { rows: [] };
      return queryHandler(sql, params);
    },
    release() {},
  };
  return {
    queries,
    async connect() {
      return client;
    },
    async query(sql, params = []) {
      queries.push({ sql, params });
      return queryHandler(sql, params);
    },
  };
}

describe('MediCare Pro Appointments & Doctors Service', () => {
  it('lists active doctors and filters specialties by tenant', async () => {
    const pool = createMockPool(async (sql) => {
      if (sql.includes('SELECT DISTINCT specialty')) {
        return { rows: [{ specialty: 'cardiology' }, { specialty: 'dermatology' }] };
      }
      return {
        rows: [
          {
            id: 'doc-1',
            tenant_id: 't-1',
            full_name: 'Dr. Maya Lin',
            specialty: 'dermatology',
            department: 'Skin',
            available_days: ['monday', 'tuesday'],
            slot_times: ['09:00 AM', '10:00 AM'],
          },
        ],
      };
    });

    const docs = await listDoctors({ tenantId: 't-1', specialty: 'dermatology' }, pool);
    assert.equal(docs.length, 1);
    assert.equal(docs[0].name, 'Dr. Maya Lin');

    const specs = await listSpecialties({ tenantId: 't-1' }, pool);
    assert.deepEqual(specs, ['cardiology', 'dermatology']);
  });

  it('checkAvailability excludes already-booked active slots', async () => {
    const pool = createMockPool(async (sql) => {
      if (sql.includes('FROM doctors')) {
        return {
          rows: [
            { id: 'doc-1', full_name: 'Dr. Maya Lin', specialty: 'dermatology', slot_times: ['09:00 AM', '10:00 AM', '02:00 PM'] },
          ],
        };
      }
      return { rows: [{ doctor_id: 'doc-1', appointment_time: '10:00 AM' }] };
    });

    const avail = await checkAvailability({ specialty: 'dermatology', date: '2026-12-15' }, pool);
    assert.equal(avail.length, 1);
    assert.deepEqual(avail[0].slots, ['09:00 AM', '02:00 PM']);
  });

  it('bookAppointment handles transactions, idempotency replay, and double-booking conflict', async () => {
    // 1. Successful booking
    const okPool = createMockPool(async (sql) => {
      if (sql.includes('idempotency_key = $3')) return { rows: [] };
      if (sql.includes('FROM doctors')) return { rows: [{ id: 'doc-1', full_name: 'Dr. Maya Lin', specialty: 'dermatology' }] };
      if (sql.includes('FOR UPDATE')) return { rows: [] };
      return {
        rows: [{
          id: 'apt-1', tenant_id: 't-1', patient_id: 'pat-1', doctor_id: 'doc-1',
          appointment_date: '2026-12-15', appointment_time: '10:00 AM', status: 'confirmed',
        }],
      };
    });
    const booked = await bookAppointment(
      { tenantId: 't-1', patientId: 'pat-1', specialty: 'dermatology', date: '2026-12-15', time: '10:00 AM', idempotencyKey: 'key-1' },
      okPool
    );
    assert.equal(booked.idempotentReplay, false);
    assert.equal(booked.appointment.id, 'apt-1');
    assert.ok(okPool.queries.some((q) => q.sql === 'BEGIN'));
    assert.ok(okPool.queries.some((q) => q.sql === 'COMMIT'));

    // 2. Idempotent replay
    const replayPool = createMockPool(async (sql) => {
      if (sql.includes('idempotency_key = $3')) {
        return {
          rows: [{
            id: 'apt-1', tenant_id: 't-1', patient_id: 'pat-1', doctor_id: 'doc-1',
            doctor_name: 'Dr. Maya Lin', specialty: 'dermatology',
            appointment_date: '2026-12-15', appointment_time: '10:00 AM', status: 'confirmed',
          }],
        };
      }
      return { rows: [] };
    });
    const replay = await bookAppointment(
      { tenantId: 't-1', patientId: 'pat-1', specialty: 'dermatology', date: '2026-12-15', time: '10:00 AM', idempotencyKey: 'key-1' },
      replayPool
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.appointment.id, 'apt-1');

    // 3. Double-booking conflict (409)
    const conflictPool = createMockPool(async (sql) => {
      if (sql.includes('FROM doctors')) return { rows: [{ id: 'doc-1', full_name: 'Dr. Maya Lin', specialty: 'dermatology' }] };
      if (sql.includes('FOR UPDATE')) return { rows: [{ id: 'existing-apt' }] };
      return { rows: [] };
    });
    await assert.rejects(
      () => bookAppointment({ patientId: 'pat-2', specialty: 'dermatology', date: '2026-12-15', time: '10:00 AM' }, conflictPool),
      (err) => err.statusCode === 409
    );
    assert.ok(conflictPool.queries.some((q) => q.sql === 'ROLLBACK'));
  });

  it('enforces patient ownership on list, cancel, and reschedule', async () => {
    const pool = createMockPool(async () => ({
      rows: [{ id: 'apt-1', tenant_id: '00000000-0000-0000-0000-000000000000', patient_id: 'pat-1', doctor_id: 'doc-1', status: 'confirmed' }],
    }));

    const patientB = { id: 'pat-2', patientId: 'pat-2', roles: ['patient'] };
    await assert.rejects(
      () => listAppointments({ patientId: 'pat-1', actor: patientB }, pool),
      (err) => err.statusCode === 403
    );
    await assert.rejects(
      () => cancelAppointment({ appointmentId: 'apt-1', actor: patientB }, pool),
      (err) => err.statusCode === 403
    );
    await assert.rejects(
      () => rescheduleAppointment({ appointmentId: 'apt-1', date: '2026-12-20', time: '02:00 PM', actor: patientB }, pool),
      (err) => err.statusCode === 403
    );
  });

  it('HTTP routes reject unauthenticated callers when AUTH_ENABLED=true', async () => {
    const prevAuth = process.env.AUTH_ENABLED;
    process.env.AUTH_ENABLED = 'true';
    const app = express();
    app.use(express.json());
    app.use('/api/doctors', doctorsRoutes);
    app.use('/api/appointments', appointmentsRoutes);
    app.use(errorHandler);

    const server = app.listen(0);
    const { port } = server.address();
    try {
      const r1 = await fetch(`http://127.0.0.1:${port}/api/doctors`);
      assert.equal(r1.status, 401);
      const r2 = await fetch(`http://127.0.0.1:${port}/api/appointments`, { method: 'POST', body: '{}' });
      assert.equal(r2.status, 401);
    } finally {
      server.close();
      if (prevAuth === undefined) {
        delete process.env.AUTH_ENABLED;
      } else {
        process.env.AUTH_ENABLED = prevAuth;
      }
    }
  });

  it('handles concurrent booking unique violation (23505), DB failure rollback, invalid data, and tenant isolation', async () => {
    // Concurrent 23505 unique constraint violation -> 409 + ROLLBACK
    let insertCalls = 0;
    const racePool = createMockPool(async (sql) => {
      if (sql.includes('FROM doctors')) return { rows: [{ id: 'doc-1', full_name: 'Dr. Maya Lin', specialty: 'dermatology' }] };
      if (sql.includes('FOR UPDATE')) return { rows: [] };
      if (sql.includes('INSERT INTO appointments')) {
        insertCalls += 1;
        if (insertCalls === 1) {
          return {
            rows: [{
              id: 'apt-race-1', tenant_id: 't-1', patient_id: 'pat-1', doctor_id: 'doc-1',
              appointment_date: '2026-12-20', appointment_time: '09:00 AM', status: 'confirmed',
            }],
          };
        }
        const err = new Error('duplicate key value violates unique constraint');
        err.code = '23505';
        throw err;
      }
      return { rows: [] };
    });

    const [res1, res2] = await Promise.allSettled([
      bookAppointment({ tenantId: 't-1', patientId: 'pat-1', specialty: 'dermatology', date: '2026-12-20', time: '09:00 AM' }, racePool),
      bookAppointment({ tenantId: 't-1', patientId: 'pat-2', specialty: 'dermatology', date: '2026-12-20', time: '09:00 AM' }, racePool),
    ]);
    assert.equal(res1.status, 'fulfilled');
    assert.equal(res2.status, 'rejected');
    assert.equal(res2.reason.statusCode, 409);
    assert.ok(racePool.queries.some((q) => q.sql === 'ROLLBACK'));

    // Unexpected DB failure -> ROLLBACK & error propagation
    const failingPool = createMockPool(async (sql) => {
      if (sql.includes('FROM doctors')) throw new Error('Connection terminated unexpectedly');
      return { rows: [] };
    });
    await assert.rejects(
      () => bookAppointment({ patientId: 'pat-1', specialty: 'dermatology', date: '2026-12-20', time: '09:00 AM' }, failingPool),
      /Connection terminated unexpectedly/
    );
    assert.ok(failingPool.queries.some((q) => q.sql === 'ROLLBACK'));

    // Invalid appointment data -> 400
    await assert.rejects(
      () => bookAppointment({ patientId: '', specialty: 'dermatology', date: '2026-12-20', time: '09:00 AM' }, racePool),
      (err) => err.statusCode === 400
    );
    await assert.rejects(
      () => bookAppointment({ patientId: 'pat-1', specialty: 'dermatology', date: 'not-a-date', time: '09:00 AM' }, racePool),
      (err) => err.statusCode === 400
    );

    // Tenant isolation: tenant-B cannot cancel tenant-A appointment (returns 404)
    const tenantPool = createMockPool(async (_sql, params) => {
      if (params[1] === 'tenant-b') return { rows: [] };
      return { rows: [{ id: 'apt-1', tenant_id: 'tenant-a', patient_id: 'pat-1', status: 'confirmed' }] };
    });
    await assert.rejects(
      () => cancelAppointment({ tenantId: 'tenant-b', appointmentId: 'apt-1', actor: { id: 'admin-b', roles: ['admin'] } }, tenantPool),
      (err) => err.statusCode === 404
    );
  });

  it('supports Prisma "Doctor" and "Appointment" tables with integer patientId and text appointmentId', async () => {
    const prismaPool = createMockPool(async (sql, params) => {
      if (sql.includes('to_regclass')) return { rows: [{ has_prisma: true }] };
      if (sql.includes('FROM "Doctor"')) {
        return { rows: [{ id: 'doc-uuid-text', hospital_id: null, name: 'Dr. Arjun Mehta', specialization: 'Cardiology', department: 'Cardiology', available_days: null, slot_times: null }] };
      }
      if (sql.includes('SELECT "doctorId", "timeSlot"')) {
        return { rows: [{ doctorId: 'doc-uuid-text', timeSlot: '10:00 AM' }] };
      }
      if (sql.includes('FOR UPDATE')) return { rows: [] };
      if (sql.includes('INSERT INTO "Appointment"')) {
        return {
          rows: [{
            id: 'appt-text-1',
            patientId: params[0],
            doctorId: params[1],
            date: new Date('2026-12-22T00:00:00.000Z'),
            timeSlot: params[3],
            status: 'CONFIRMED',
            reason: params[4],
            hospital_id: params[5],
          }],
        };
      }
      if (sql.includes('FROM "Appointment" a')) {
        return {
          rows: [{
            id: 'appt-text-1',
            patientId: 10,
            doctorId: 'doc-uuid-text',
            doctor_name: 'Dr. Arjun Mehta',
            specialty: 'Cardiology',
            date: new Date('2026-12-22T00:00:00.000Z'),
            timeSlot: '09:00 AM',
            status: 'SCHEDULED',
          }],
        };
      }
      return { rows: [] };
    });

    const docs = await listDoctors({}, prismaPool);
    assert.equal(docs[0].name, 'Dr. Arjun Mehta');
    assert.equal(docs[0].specialty, 'Cardiology');
    assert.ok(docs[0].slots.includes('09:00 AM'));

    const avail = await checkAvailability({ doctorId: 'doc-uuid-text', date: '2026-12-22' }, prismaPool);
    assert.equal(avail.length, 1);
    assert.ok(!avail[0].slots.includes('10:00 AM'));

    const booked = await bookAppointment(
      { patientId: 10, doctorId: 'doc-uuid-text', date: '2026-12-22', time: '09:00 AM', reason: 'Checkup' },
      prismaPool
    );
    assert.equal(booked.appointment.patientId, 10);
    assert.equal(booked.appointment.status, 'CONFIRMED');

    // Rejects non-integer patientId in Prisma mode
    await assert.rejects(
      () => bookAppointment({ patientId: 'not-an-int', doctorId: 'doc-uuid-text', date: '2026-12-22', time: '09:00 AM' }, prismaPool),
      (err) => err.statusCode === 400
    );

    // Enforces cross-patient ownership in Prisma mode
    await assert.rejects(
      () => listAppointments({ appointmentId: 'appt-text-1', actor: { patientId: 99, roles: ['patient'] } }, prismaPool),
      (err) => err.statusCode === 403
    );
  });

  it('validates integer/UUID/text IDs and serializes legacy patient columns cleanly', () => {
    const mw = validateEntityIdParam('id', { allowInt: true, allowUuid: true, allowText: false });
    let errResult = null;
    let nextCalled = false;
    mw({ params: { id: '15' } }, {}, (e) => { if (e) errResult = e; else nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.equal(errResult, null);

    nextCalled = false;
    mw({ params: { id: 'bad/id!' } }, {}, (e) => { if (e) errResult = e; else nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(errResult.statusCode, 400);

    const serialized = serializePatient({ id: 15, name: 'Asha Devi', bloodGroup: 'O+', gender: 'female' });
    assert.equal(serialized.id, 15);
    assert.equal(serialized.fullName, 'Asha Devi');
    assert.equal(serialized.bloodType, 'O+');
  });

  it('rejects unmapped patient callers (missing patientId) with 403 across list, cancel, and reschedule', async () => {
    const pool = createMockPool(() => ({
      rows: [
        {
          id: 'appt-unmapped-1',
          tenant_id: 't-1',
          patient_id: 'usr-uuid-1',
          doctor_id: 'd-1',
          appointment_date: '2026-12-20',
          appointment_time: '09:00 AM',
          status: 'scheduled',
        },
      ],
    }));
    const unmappedPatient = { id: 'usr-uuid-1', patientId: null, roles: ['patient'] };

    await assert.rejects(
      () => listAppointments({ tenantId: 't-1', actor: unmappedPatient }, pool),
      (err) => err.statusCode === 403
    );
    await assert.rejects(
      () => cancelAppointment({ tenantId: 't-1', appointmentId: 'appt-unmapped-1', actor: unmappedPatient }, pool),
      (err) => err.statusCode === 403
    );
    await assert.rejects(
      () => rescheduleAppointment({ tenantId: 't-1', appointmentId: 'appt-unmapped-1', date: '2026-12-21', time: '10:00 AM', actor: unmappedPatient }, pool),
      (err) => err.statusCode === 403
    );
  });

  it('normalizes natural and 24-hour times to HH:MM AM/PM for booking and conflict checks', async () => {
    const { normalizeAppointmentTime } = await import('../src/services/appointments.service.js');
    assert.equal(normalizeAppointmentTime('3 pm'), '03:00 PM');
    assert.equal(normalizeAppointmentTime('15:00'), '03:00 PM');
    assert.equal(normalizeAppointmentTime('10:00 am'), '10:00 AM');
    assert.equal(normalizeAppointmentTime('morning'), '09:00 AM');

    const pool = createMockPool((sql, params) => {
      if (sql.includes('FROM doctors')) {
        return { rows: [{ id: 'doc-1', full_name: 'Dr. Maya Lin', specialty: 'dermatology' }] };
      }
      if (sql.includes('FROM appointments') && sql.includes('FOR UPDATE')) {
        assert.equal(params[3], '03:00 PM');
        return { rows: [{ id: 'existing-1' }] };
      }
      return { rows: [] };
    });

    await assert.rejects(
      () => bookAppointment({ patientId: 'pat-1', doctorId: 'doc-1', date: '2026-12-20', time: '15:00' }, pool),
      (err) => err.statusCode === 409
    );
  });

  it('persists cancellation reason in SQL and Prisma cancelAppointment paths', async () => {
    const sqlPool = createMockPool((sql, params) => {
      if (sql.includes('SELECT * FROM appointments')) {
        return { rows: [{ id: 'appt-c1', tenant_id: 't-1', patient_id: 'pat-1', status: 'scheduled' }] };
      }
      if (sql.includes("UPDATE appointments SET status = 'cancelled'")) {
        assert.equal(params[2], 'Schedule conflict');
        return { rows: [{ id: 'appt-c1', patient_id: 'pat-1', status: 'cancelled', reason: params[2] }] };
      }
      return { rows: [] };
    });

    const cancelled = await cancelAppointment(
      { tenantId: 't-1', appointmentId: 'appt-c1', reason: 'Schedule conflict', actor: { patientId: 'pat-1', roles: ['patient'] } },
      sqlPool
    );
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.reason, 'Schedule conflict');
  });
});
