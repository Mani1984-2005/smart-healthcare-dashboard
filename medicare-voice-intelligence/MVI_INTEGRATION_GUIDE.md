# MediCare Pro Voice Intelligence — Integration & Startup Guide

**Date:** December 9, 2026  
**MVI Service:** `E:\MediCare-Voice-Intelligence\mvi\api.py` (FastAPI)  
**MediCare Pro Backend:** `E:\MediCare-Pro\smart-healthcare-dashboard\backend\src\server.js` (Node.js / Express + PostgreSQL)

---

## 1. Discovered MediCare Pro Backend Contracts

Auditing `E:\MediCare-Pro\smart-healthcare-dashboard\backend` revealed the following **actual** mounted Express routes (`backend/src/server.js`) and gaps:

### Verified Existing Endpoints (Including Sprint Additions in `server.js`)
| Operation | Method & Path | Used By MVI |
|---|---|---|
| Backend Health | `GET /api/health` | `MediCareClient.health_check()` (`/ready`) |
| Authenticated Identity | `GET /api/auth/me` | `MediCareClient.get_current_user()` |
| Doctors & Specialties | `GET /api/doctors`, `GET /api/doctors/specialties` | `MediCareClient.find_doctors()`, `search_specialties()` |
| Appointment Availability | `GET /api/appointments/availability` | `MediCareClient.check_availability()` |
| Appointment CRUD | `GET/POST /api/appointments`, `GET/DELETE /api/appointments/:id`, `PATCH /api/appointments/:id/reschedule` | `MediCareClient` booking/check/cancel/reschedule |
| Patient Profile | `GET /api/patients/:id` | `MediCareClient.get_patient()` |
| Patient Lab Reports | `GET /api/patients/:patientId/lab-reports` | `MediCareClient.get_patient_lab_reports()` |
| Patient Invoices | `GET /api/patients/:patientId/invoices` | `MediCareClient.get_patient_invoices()` |
| Patient Timeline | `GET /api/patients/:patientId/timeline` | `MediCareClient.get_patient_timeline()` |
| Prescriptions | `GET /api/prescriptions` | `MediCareClient.list_prescriptions()` |
| Clinical Search | `GET /api/search` | `MediCareClient.search_records()` |

### Migration Note
- Run `npm run migrate` inside `E:\MediCare-Pro\smart-healthcare-dashboard\backend` with valid PostgreSQL credentials in `backend/.env` to apply `src/db/schema_appointments.sql`.

---

## 2. MVI FastAPI Service Endpoints

| Method & Path | Auth | Request / Purpose |
|---|---|---|
| `GET /health` | Public | Returns `{ "status": "ok", "service": "medicare-voice-intelligence", "version": "0.1.0" }` |
| `GET /ready` | Public | Probes MediCare Pro `GET /api/health`; returns `200` if reachable or `503` if down |
| `POST /api/v1/voice/converse` | Bearer JWT | Body: `{ "text", "session_id"?, "patient_id"? }` → runs `DialogueManager.process_turn_with_backend()` |
| `POST /api/v1/voice/transcribe` | Bearer JWT | Body: `{ "audio_base64" }` (WAV ≤ 10 MB) → returns `text`, `language`, `language_probability`, `confidence` |
| `DELETE /api/v1/voice/sessions/{session_id}` | Bearer JWT | Clears dialogue state owned by the authenticated `subject` |

---

## 3. Startup Instructions

### Environment Setup
Copy `.env.example` to `.env` and set `MVI_JWT_SECRET` (matching MediCare Pro's `DEV_JWT_SECRET` in local dev) and `MVI_MEDICARE_BASE_URL` (default `http://127.0.0.1:5000`).

### PostgreSQL & Database Migration Instructions
1. Create `E:\MediCare-Pro\smart-healthcare-dashboard\backend\.env` with valid PostgreSQL credentials:
   ```ini
   PGHOST=127.0.0.1
   PGPORT=5432
   PGUSER=<postgres_user>
   PGPASSWORD=<postgres_password>
   PGDATABASE=medicare_pro
   AUTH_ENABLED=true
   ```
2. Apply all schemas including `src/db/schema_appointments.sql` (non-destructive, idempotent):
   ```powershell
   cd E:\MediCare-Pro\smart-healthcare-dashboard\backend
   npm run migrate
   ```

### Keycloak Configuration Instructions
Set in both `backend/.env` and MVI `.env`:
- MediCare Pro: `AUTH_ENABLED=true`, `KEYCLOAK_JWKS_URI=https://<host>/realms/<realm>/protocol/openid-connect/certs`, `KEYCLOAK_ISSUER=https://<host>/realms/<realm>`, `KEYCLOAK_AUDIENCE=medicare-pro-api`
- MVI: `MVI_AUTH_ENABLED=true`, `MVI_KEYCLOAK_JWKS_URI=<same>`, `MVI_JWT_ISSUER=<same>`, `MVI_JWT_AUDIENCE=medicare-pro-api`

### Run MVI FastAPI Server
```powershell
cd E:\MediCare-Voice-Intelligence
$env:MVI_JWT_SECRET = "<your-local-dev-jwt-secret>"
$env:MVI_MEDICARE_BASE_URL = "http://127.0.0.1:5000"
.\.venv\Scripts\python.exe -m uvicorn mvi.api:create_app --factory --host 127.0.0.1 --port 8000
```

### Run Local Voice CLI (Mic -> Whisper -> NLU/Dialogue -> Offline Windows SAPI TTS)
```powershell
cd E:\MediCare-Voice-Intelligence
.\.venv\Scripts\python.exe -m mvi.main
```

### Run Full Automated Test Suite
```powershell
cd E:\MediCare-Voice-Intelligence
.\.venv\Scripts\python.exe -m pytest -v
```
