"""Local cross-process FastAPI <-> Node.js Express HTTP integration test."""

from __future__ import annotations

import os
import subprocess
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from mvi.api import create_app
from mvi.config import MVIConfig
from tests.test_security import TEST_SECRET, mint_test_jwt


BACKEND_DIR = Path(r"E:\MediCare-Pro\smart-healthcare-dashboard\backend")


@pytest.mark.skipif(not BACKEND_DIR.is_dir(), reason="MediCare Pro backend directory not present")
def test_mvi_fastapi_to_real_express_http_bridge() -> None:
    """
    Category B (Local Service Integration):
    Spawns real Node.js Express with MediCare Pro's auth, RBAC, doctors/appointments
    routes, and simulated in-memory PostgreSQL pool, verifying real TCP HTTP
    communication and multi-turn appointment workflows from MVI FastAPI.
    """
    express_script = r"""
import express from 'express';
import { errorHandler } from './src/middleware/errorHandler.js';
import { verifyAccessToken } from './src/services/keycloakAdapter.service.js';
import { requireRole } from './src/middleware/authorize.js';
import { ROLES } from './src/config/roles.js';
import * as svc from './src/services/appointments.service.js';


async function authenticateJwtOnly(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) return res.status(401).json({ message: 'Unauthorized' });
    const claims = await verifyAccessToken(token);
    req.user = { id: claims.subject, patientId: claims.patientId ?? null, tenantId: claims.tenantId };
    req.roles = claims.roles;
    next();
  } catch (err) {
    res.status(err.statusCode || 401).json({ message: err.message });
  }
}

// Simulated in-memory PostgreSQL pool matching appointments.service.js SQL calls
const doctors = [
  { id: '11111111-1111-1111-1111-111111111111', tenant_id: svc.DEFAULT_TENANT_ID, full_name: 'Dr. Maya Lin', specialty: 'dermatology', department: 'Dermatology', available_days: ['monday','tuesday','wednesday','thursday','friday'], slot_times: ['09:00 AM','10:00 AM','02:00 PM'], is_active: true },
  { id: '22222222-2222-2222-2222-222222222222', tenant_id: svc.DEFAULT_TENANT_ID, full_name: 'Dr. Arjun Rao', specialty: 'cardiology', department: 'Cardiology', available_days: ['monday','wednesday','friday'], slot_times: ['11:00 AM','03:00 PM'], is_active: true },
];
const appointments = [];

const simPool = {
  async connect() {
    return {
      async query(sql, params = []) { return simPool.query(sql, params); },
      release() {},
    };
  },
  async query(sql, params = []) {
    if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(sql.trim())) return { rows: [] };
    if (sql.includes('SELECT DISTINCT specialty')) {
      return { rows: [...new Set(doctors.map(d => d.specialty))].map(s => ({ specialty: s })) };
    }
    if (sql.includes('FROM doctors') && sql.includes('WHERE')) {
      let res = [...doctors];
      const specParam = params.find(p => typeof p === 'string' && ['dermatology','cardiology'].includes(p.toLowerCase()));
      if (specParam) res = res.filter(d => d.specialty.toLowerCase() === specParam.toLowerCase());
      return { rows: res };
    }
    if (sql.includes('FROM appointments') && sql.includes('idempotency_key = $3')) {
      const found = appointments.filter(a => a.patient_id === params[1] && a.idempotency_key === params[2]);
      return { rows: found };
    }
    if (sql.includes('FROM appointments') && sql.includes('FOR UPDATE') && sql.includes('appointment_date = $3')) {
      const found = appointments.filter(a => a.doctor_id === params[1] && a.appointment_date === params[2] && a.appointment_time.toLowerCase() === String(params[3]).toLowerCase() && ['scheduled','confirmed','rescheduled'].includes(a.status));
      return { rows: found };
    }
    if (sql.includes('FROM appointments') && sql.includes('FOR UPDATE') && sql.includes('WHERE id = $1')) {
      return { rows: appointments.filter(a => a.id === params[0]) };
    }
    if (sql.includes('INSERT INTO appointments')) {
      const doc = doctors.find(d => d.id === params[2]);
      const row = {
        id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa' + (appointments.length + 1),
        tenant_id: params[0], patient_id: params[1], doctor_id: params[2],
        doctor_name: doc?.full_name, specialty: doc?.specialty,
        appointment_date: params[3], appointment_time: params[4], status: 'confirmed',
        reason: params[5], idempotency_key: params[6],
      };
      appointments.push(row);
      return { rows: [row] };
    }
    if (sql.includes("SET status = 'cancelled'")) {
      const a = appointments.find(x => x.id === params[0]);
      if (a) a.status = 'cancelled';
      return { rows: a ? [a] : [] };
    }
    if (sql.includes("status = 'rescheduled'")) {
      const a = appointments.find(x => x.id === params[2]);
      if (a) { a.appointment_date = params[0]; a.appointment_time = params[1]; a.status = 'rescheduled'; }
      return { rows: a ? [a] : [] };
    }
    if (sql.includes('FROM appointments a') && sql.includes('JOIN doctors d')) {
      const pid = params[1];
      return { rows: pid ? appointments.filter(a => a.patient_id === pid) : appointments };
    }
    return { rows: [] };
  }
};

const app = express();
app.use(express.json());
app.get('/api/health', (_req, res) => {
  res.json({ success: true, service: 'medicare-pro-backend', status: 'ok', database: 'simulated-in-memory' });
});
const roleGuard = [authenticateJwtOnly, requireRole(ROLES.PATIENT, ROLES.DOCTOR, ROLES.ADMIN)];
app.get('/api/auth/me', authenticateJwtOnly, (req, res) => {
  res.json({ success: true, data: { user: req.user, roles: req.roles } });
});
app.get('/api/doctors', ...roleGuard, async (req, res, next) => {
  try { res.json({ success: true, data: await svc.listDoctors({ specialty: req.query.specialty }, simPool) }); } catch (e) { next(e); }
});
app.get('/api/appointments/availability', ...roleGuard, async (req, res, next) => {
  try { res.json({ success: true, data: await svc.checkAvailability({ specialty: req.query.specialty, date: req.query.date }, simPool) }); } catch (e) { next(e); }
});
app.get('/api/appointments', ...roleGuard, async (req, res, next) => {
  try {
    const actor = { id: req.user.id, patientId: req.user.patientId ?? null, roles: req.roles };
    res.json({ success: true, data: await svc.listAppointments({ patientId: req.query.patientId, actor }, simPool) });
  } catch (e) { next(e); }
});
app.post('/api/appointments', ...roleGuard, async (req, res, next) => {
  try {
    const r = await svc.bookAppointment({ ...req.body, patientId: req.user.patientId ?? null, idempotencyKey: req.headers['idempotency-key'] }, simPool);
    res.status(r.idempotentReplay ? 200 : 201).json({ success: true, idempotentReplay: r.idempotentReplay, data: r.appointment });
  } catch (e) { next(e); }
});
app.patch('/api/appointments/:id/reschedule', ...roleGuard, async (req, res, next) => {
  try {
    const actor = { id: req.user.id, patientId: req.user.patientId ?? null, roles: req.roles };
    res.json({ success: true, data: await svc.rescheduleAppointment({ appointmentId: req.params.id, date: req.body.date, time: req.body.time, actor }, simPool) });
  } catch (e) { next(e); }
});
app.delete('/api/appointments/:id', ...roleGuard, async (req, res, next) => {
  try {
    const actor = { id: req.user.id, patientId: req.user.patientId ?? null, roles: req.roles };
    res.json({ success: true, cancelled: true, data: await svc.cancelAppointment({ appointmentId: req.params.id, actor }, simPool) });
  } catch (e) { next(e); }
});
app.use(errorHandler);

const server = app.listen(0, '127.0.0.1', () => {
  console.log('PORT:' + server.address().port);
});
"""
    env = os.environ.copy()
    env["DEV_JWT_SECRET"] = TEST_SECRET
    env["AUTH_ENABLED"] = "true"
    env["NODE_ENV"] = "test"
    env["DB_MODE"] = "pglite"

    proc = subprocess.Popen(
        ["node", "--input-type=module", "-e", express_script],
        cwd=str(BACKEND_DIR),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        port_line = ""
        deadline = time.time() + 10.0
        assert proc.stdout is not None
        while time.time() < deadline:
            line = proc.stdout.readline().strip()
            if line.startswith("PORT:"):
                port_line = line
                break
        assert port_line.startswith("PORT:"), f"Express failed to bind: {proc.stderr.read() if proc.stderr else ''}"
        port = int(port_line.split(":", 1)[1])

        cfg = MVIConfig(
            medicare_base_url=f"http://127.0.0.1:{port}",
            jwt_secret=TEST_SECRET,
            jwt_audience=None,
        )
        tok = mint_test_jwt(sub="pat-101", roles=["patient"], aud=None, patient_id="pat-101")
        headers = {"Authorization": f"Bearer {tok}"}

        with TestClient(create_app(cfg)) as api:
            ready = api.get("/ready")
            assert ready.status_code == 200
            assert ready.json()["status"] == "ready"

            # Unauthenticated request rejected by MVI FastAPI
            assert api.post("/api/v1/voice/converse", json={"text": "check my appointment"}).status_code == 401

            # Patient JWT without patient_id is rejected with 403 (no sub fallback)
            unmapped_tok = mint_test_jwt(sub="kc-uuid-only", roles=["patient"], aud=None, patient_id=None)
            assert (
                api.post(
                    "/api/v1/voice/converse",
                    json={"text": "check my appointment"},
                    headers={"Authorization": f"Bearer {unmapped_tok}"},
                ).status_code
                == 403
            )

            # 1. Doctor search across FastAPI -> Express
            doc_res = api.post("/api/v1/voice/converse", json={"text": "Find a cardiologist", "session_id": "e2e-1"}, headers=headers).json()
            assert "Dr. Arjun Rao" in doc_res["response"]

            # 2. Multi-turn dermatology booking across FastAPI -> Express
            b1 = api.post("/api/v1/voice/converse", json={"text": "I want to book an appointment with a dermatologist", "session_id": "e2e-2"}, headers=headers).json()
            assert "date" in b1["response"].lower()

            b2 = api.post("/api/v1/voice/converse", json={"text": "tomorrow", "session_id": "e2e-2"}, headers=headers).json()
            assert "Dr. Maya Lin" in b2["response"]

            b3 = api.post("/api/v1/voice/converse", json={"text": "Dr. Maya Lin at 10:00 AM", "session_id": "e2e-2"}, headers=headers).json()
            assert b3["awaiting_confirmation"] is True

            b4 = api.post("/api/v1/voice/converse", json={"text": "yes, confirm", "session_id": "e2e-2"}, headers=headers).json()
            assert b4["action_ready"] is True
            assert "successfully booked" in b4["response"].lower()

            # 3. Check appointment across FastAPI -> Express
            chk = api.post("/api/v1/voice/converse", json={"text": "check my appointment", "session_id": "e2e-3"}, headers=headers).json()
            assert "Dr. Maya Lin" in chk["response"]
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
