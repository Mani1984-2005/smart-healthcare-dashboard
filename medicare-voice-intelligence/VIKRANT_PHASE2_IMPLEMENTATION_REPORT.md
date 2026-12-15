# VIKRANT Phase 2 — React Push-to-Talk Integration Report

**Date:** December 11, 2026  
**Projects:**
- **Voice Engine:** `E:\MediCare-Voice-Intelligence`
- **MediCare Pro:** `E:\MediCare-Pro\smart-healthcare-dashboard`

---

## 1. Files Changed & Created

### `E:\MediCare-Voice-Intelligence`
- **Modified:**
  - `mvi/config.py`: Added `api_host` (`127.0.0.1` default), `api_port` (`8000` default), `converse_rate_limit_per_minute` (`60`), and `transcribe_rate_limit_per_minute` (`30`) with strict validation.
  - `mvi/api.py`: Added stale-bucket pruning in `_SlidingWindowRateLimiter`, rate limiting on `/api/v1/voice/converse` and `/api/v1/voice/transcribe`, and explicit `run_api()` / `__main__` binding to `config.api_host` (`127.0.0.1`).
  - `.env.example`: Documented `MVI_API_HOST`, `MVI_API_PORT`, `MVI_CONVERSE_RATE_LIMIT_PER_MINUTE`, and `MVI_TRANSCRIBE_RATE_LIMIT_PER_MINUTE`.
- **Created:**
  - `tests/test_vikrant_phase2_hardening.py`: 3 tests verifying `127.0.0.1` default, bounded rate-limit bucket pruning, and `/converse` + `/transcribe` rate limits.
  - `VIKRANT_PHASE2_IMPLEMENTATION_REPORT.md`

### `E:\MediCare-Pro\smart-healthcare-dashboard`
- **Created:**
  - `src/api/vikrantVoice.js`: Push-to-talk audio downsampler/PCM16-WAV encoder and authenticated fetch client for `/api/v1/voice/transcribe`, `/converse`, `/speak`, and `DELETE /sessions/{session_id}`.
  - `src/components/voice/VikrantVoiceWidget.jsx`: Accessible Push-to-Talk floating drawer/widget matching MediCare Pro's teal/navy palette and `darkMode`.
  - `tests/vikrantVoice.test.js`: 4 tests covering WAV encoding, auth/session continuity, 401/403/503 error handling, and component/App hygiene.
- **Modified:**
  - `src/App.jsx`: Mounted `<VikrantVoiceWidget darkMode={darkMode} currentUser={user} />`.

---

## 2. Architecture & API Flow
1. **Push-to-Talk Activation:** User clicks **Start Speaking** in `VikrantVoiceWidget`; browser requests microphone permission (`navigator.mediaDevices.getUserMedia({ audio: true })`) only upon user action.
2. **Bounded Capture:** `AudioContext` + `ScriptProcessorNode` records mono audio until the user clicks **Stop & Send**; all `MediaStreamTrack`s are stopped immediately (no continuous background recording).
3. **WAV Encoding:** `encodePcm16WavBase64()` downsamples to 16 kHz mono 16-bit PCM WAV in browser memory.
4. **Local FastAPI Pipeline (`http://127.0.0.1:8000`):**
   - `POST /api/v1/voice/transcribe` → Faster-Whisper STT
   - `POST /api/v1/voice/converse` → `DialogueManager` (preserves `session_id` across turns)
   - `POST /api/v1/voice/speak` → Offline Windows SAPI WAV synthesis (`audio/wav` played via `Audio`)
5. **Clear Conversation:** `DELETE /api/v1/voice/sessions/{sessionId}` and UI state reset.

---

## 3. Authentication & Security Implementation
- **No Exposed Secrets:** `vikrantVoice.js` forwards `getAccessToken()` from `src/api/client.js` (in-memory only; never `localStorage`/`sessionStorage`).
- **Localhost Binding & CORS:** VIKRANT FastAPI binds explicitly to `127.0.0.1:8000` by default and enforces explicit `MVI_CORS_ORIGINS` (no wildcards).
- **Rate Limiting:** Bounded per-subject sliding-window rate limiters protect `/speak`, `/converse`, and `/transcribe` with stale-bucket pruning.
- **No Fabricated Bookings:** Appointments and patient data remain governed by MediCare Pro backend authorization.

---

## 4. Test & Build Results (Final Validation)

| Suite / Command | Result | Notes |
|---|---|---|
| `python -m pytest -q` (`E:\MediCare-Voice-Intelligence`) | **136 passed, 0 failed, 0 skipped** (`16.35s`) | Up from 133 (+3 Phase 2 hardening tests, 0 regressions) |
| `node --test tests/vikrantVoice.test.js` (`MediCare Pro`) | **4 passed, 0 failed** (`198ms`) | WAV encoding, token propagation, 401/403/503, hygiene |
| `npm run lint` (`MediCare Pro`) | **0 errors** (1 pre-existing warning) | `SmartFilterBar.jsx:31` pre-existing warning |
| `npm run build` (`MediCare Pro`) | **PASSED** (`✓ 4383 modules transformed`, `2.91s`) | Resolved after installing missing `@deck.gl/*`, `leaflet`, `react-leaflet` deps from `package.json` (`npm install --no-audit --no-fund --no-save` with `NODE_OPTIONS="--use-system-ca"`) without modifying `package.json` or `Geo3DVisualization.jsx` |
| `npm test` (`MediCare Pro`, Express `:5000` + Vite `:3000` running) | **110 passed, 1 failed** (25 suites) | 3/4 `tests/apiClient.test.js` connectivity tests passed; 1 failed (`apiClient.test.js:263`: `GET /api/patients` returned `500` instead of `503` because PostgreSQL credentials `backend/.env` are not configured) |

### Security Verification
- **No Exposed Secrets:** `src/api/vikrantVoice.js` reads only the in-memory token via `getAccessToken()` (`src/api/client.js`); no JWT secret or service credential exists in React source.
- **Authenticated Session & Backend Authorization:** `VikrantVoiceWidget` forwards the active MediCare Pro Bearer token; `mvi/api.py` enforces `require_principal`, `authorize_patient_access`, `authorize_tenant_access`, and per-subject rate limiters.
- **No PHI Logged:** Zero `console.log`/`localStorage`/`sessionStorage` in `vikrantVoice.js` or `VikrantVoiceWidget.jsx`; `mvi/api.py` logs metadata only through `PHISanitizingFilter`.

---

## 5. Live Browser Verification Instructions & Remaining Limitations

### Remaining Limitations
- Live interactive browser click-through (microphone permission prompt, live speech recording, and audio playback) has **not** been executed in this session.
- `GET /api/patients` returns `500` until PostgreSQL credentials are configured in `backend/.env`.

### Live Browser Verification Steps
1. **Start VIKRANT Voice Service (`127.0.0.1:8000`):**
   ```powershell
   cd E:\MediCare-Voice-Intelligence
   .\.venv\Scripts\python.exe -m mvi.api
   ```
2. **Start MediCare Pro (`localhost:3000` + Express `:5000`):**
   ```powershell
   cd E:\MediCare-Pro\smart-healthcare-dashboard
   npm run dev
   ```
3. **Open Browser:** Navigate to `http://localhost:3000` and sign in to MediCare Pro.
4. **Test Microphone Permission & Recording:** Click the bottom-right **VIKRANT** button → click **Start Speaking** → allow microphone permission when prompted → speak *"Book an appointment"* → click **Stop & Send**.
5. **Verify Transcription, Follow-up & WAV Playback:** Confirm the transcript appears, VIKRANT responds with a follow-up question, and the browser plays the `audio/wav` response.
6. **Verify Error Paths:**
   - Stop `mvi.api` and press **Start Speaking** → confirm the widget reports VIKRANT unavailable (`127.0.0.1:8000`) cleanly.
   - Sign out / use an expired token → confirm `401` session-expired error is displayed cleanly.

---

## 6. Phase 2.1 — Authenticated Voice Integration Trace & Blocker Report

### End-to-End Authentication Flow & Root Cause
```text
MediCare Pro UI (src/App.jsx + src/context/AuthContext.jsx)
  └─ User clicks "Continue as Doctor" (loginAsGuest) or Firebase signInWithPopup
     └─ Sets React `user` + localStorage("medicare_auth_user") ONLY
     └─ NEVER calls setAccessToken() in src/api/client.js (0 callers in src/)
        │
        ▼
src/api/vikrantVoice.js -> getAccessToken() === null
  └─ Sends POST http://127.0.0.1:8000/api/v1/voice/transcribe WITHOUT Authorization header
        │
        ▼
VIKRANT FastAPI (mvi/api.py -> require_principal -> mvi/security.py)
  └─ auth_enabled=True -> rejects missing Authorization header -> HTTP 401 Unauthorized
```

**Why no automatic token wiring was added in Phase 2.1:**
1. **No configured OIDC/Keycloak realm:** Neither `E:\MediCare-Pro\smart-healthcare-dashboard\backend\.env` nor `E:\MediCare-Voice-Intelligence\.env` exists, so `KEYCLOAK_JWKS_URI` and `KEYCLOAK_ISSUER` are unset.
2. **Firebase tokens are incompatible:** Firebase ID tokens use Google/Firebase issuers and keys and lack MediCare Pro/VIKRANT `realm_access.roles`, `patient_id`, and `tenant_id` claims.
3. **Dev-token mismatch & safety:** MediCare Pro's `POST /api/auth/dev-token` (`backend/src/controllers/rbac.controller.js`) is an unauthenticated dev-only endpoint that signs HS256 tokens with an ephemeral per-process secret (when `DEV_JWT_SECRET` is unset) and omits `aud="medicare-pro-api"` (`mvi/config.py` defaults `jwt_audience="medicare-pro-api"`). Wiring React login directly to `/api/auth/dev-token` would bypass real authentication.

### Required Identity-Provider & Environment Configuration
To enable legitimate end-to-end browser voice authentication without weakening security:
1. **Provision Keycloak OIDC (RS256/JWKS)** with client `medicare-pro-api` (`aud`), realm roles (`doctor`, `patient`, `admin`, etc.), and `patient_id` / `tenant_id` mappers.
2. **Configure `E:\MediCare-Pro\smart-healthcare-dashboard\backend\.env`:** `AUTH_ENABLED=true`, `KEYCLOAK_JWKS_URI`, `KEYCLOAK_ISSUER`, `KEYCLOAK_AUDIENCE=medicare-pro-api`, and PostgreSQL `DATABASE_URL` / `PG*` credentials.
3. **Configure `E:\MediCare-Voice-Intelligence\.env`:** `MVI_AUTH_ENABLED=true`, matching `MVI_KEYCLOAK_JWKS_URI`, `MVI_JWT_ISSUER`, and `MVI_JWT_AUDIENCE=medicare-pro-api`.
4. **Connect React OIDC PKCE Login:** On successful Keycloak OIDC login in React, pass the short-lived access token to `setAccessToken(token)` in `src/api/client.js` (in-memory only, refreshed before expiry).

### Separate Environment Issues Observed (Preserved Unmodified)
1. **Windows `scripts/dev.mjs` Vite Spawn Failure:** Running `npm run dev` in MediCare Pro fails with `spawn E:\MediCare-Pro\smart-healthcare-dashboard\node_modules\.bin\vite ENOENT` on Windows (workaround: start `node backend/src/server.js` and `node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 3000` separately).
2. **PostgreSQL Authentication Failure:** `backend/.env` is not configured, causing `password authentication failed for user "postgres"` on backend startup and `500` on DB-backed routes such as `GET /api/patients`.

### Phase 2.1 Security & Regression Verification
- `pytest tests/test_security.py tests/test_api_and_integration.py -v`: **12 passed, 0 failed, 0 skipped** (`5.46s`) — verified `401` on missing/expired/tampered/wrong-issuer/wrong-audience tokens, `403` on cross-patient/cross-tenant requests, and `200` for authorized principals.
- `pytest -q` (`E:\MediCare-Voice-Intelligence`): **136 passed, 0 failed, 0 skipped** (`23.54s`).
- `node --test tests/vikrantVoice.test.js`: **4 passed, 0 failed**; `npm run lint`: **0 errors**; `npm run build`: **PASSED** (`4383` modules).

### Next Live Browser Verification Procedure (Once Keycloak + PostgreSQL Are Configured)
1. Start VIKRANT (`.\.venv\Scripts\python.exe -m mvi.api`), Express (`node backend/src/server.js`), and Vite (`node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 3000`).
2. Sign in at `http://127.0.0.1:3000` via Keycloak OIDC so `setAccessToken(token)` populates `inMemoryAccessToken`.
3. Open **VIKRANT** → **Start Speaking** → allow mic → say *"Hello VIKRANT"* → **Stop & Send** → verify `200` on `/transcribe`, `/converse`, and `/speak` (`audio/wav` playback).

---

## 7. Keycloak OIDC PKCE & Demo Isolation Implementation

### Files Changed & Created (`E:\MediCare-Pro\smart-healthcare-dashboard`)
- **Created:**
  - `src/auth/oidcClient.js`: Zero-dependency Web Crypto OIDC Authorization Code Flow with PKCE (`S256`), `state`/`nonce` validation, in-memory refresh handling, and `setAccessToken()` integration (never persists access/refresh tokens to `localStorage`/`sessionStorage`, no client secret).
  - `tests/oidcAuth.test.js`: 5 unit tests covering PKCE callback, `S256` challenge, invalid `state`/`nonce` rejection, failed refresh token clearing, and demo-mode production gating.
- **Modified:**
  - `src/context/AuthContext.jsx`: Added `/auth/callback` OIDC PKCE handling, `loginWithOidc()`, `isBackendAuthenticated`, and gated `loginAsGuest` / Firebase behind `isLocalDemoEnabled()` (`VITE_ENABLE_LOCAL_DEMO=true` and non-production).
  - `src/App.jsx`: Added primary **Sign in with Keycloak (OIDC PKCE)** button, configuration/error alerts, and gated local demo buttons behind `demoEnabled`.
  - `src/components/voice/VikrantVoiceWidget.jsx`: Displays an explicit authentication-required notice when `getAccessToken()` is `null`.
  - `.env.example`: Documented `VITE_KEYCLOAK_URL`, `VITE_KEYCLOAK_REALM`, `VITE_KEYCLOAK_CLIENT_ID`, `VITE_KEYCLOAK_REDIRECT_URI`, and `VITE_ENABLE_LOCAL_DEMO=false`.

### Required Keycloak Realm & Client Setup (Remaining Infrastructure)
1. Create a **public** OIDC client (e.g. `medicare-pro-web`, `Standard Flow Enabled`, `PKCE Code Challenge Method: S256`, no client secret) with valid redirect URI `http://127.0.0.1:3000/auth/callback` (and `http://localhost:3000/auth/callback`) and Web Origins matching Vite.
2. Add an Audience mapper for `medicare-pro-api`, realm/client role mappers, and user attribute mappers for `tenant_id` (`hospital_id`) and `patient_id`.
3. Configure `VITE_KEYCLOAK_URL`, `VITE_KEYCLOAK_REALM`, `VITE_KEYCLOAK_CLIENT_ID` in MediCare Pro `.env`, and matching `KEYCLOAK_JWKS_URI` / `KEYCLOAK_ISSUER` / `KEYCLOAK_AUDIENCE=medicare-pro-api` in both Express `backend/.env` and VIKRANT `.env`.

### Verification Results
- `node --test tests/oidcAuth.test.js tests/vikrantVoice.test.js`: **9 passed, 0 failed** (`214ms`)
- `npm run lint`: **0 errors**, 1 pre-existing warning (`SmartFilterBar.jsx:31`)
- `npm run build`: **PASSED** (`✓ 4384 modules transformed`, `2.13s`)
- `python -m pytest -q` (`E:\MediCare-Voice-Intelligence`): **136 passed, 0 failed, 0 skipped** (`16.34s`)

---

## 8. Phase 2.2 — OIDC Security & Integration Audit

### Audit Findings & Fixes Applied
1. **ID Token Claims Validation (`src/auth/oidcClient.js`):** Previously checked only `nonce` when `id_token` was present. **Fixed** to require `id_token` on OIDC callback and validate `nonce`, `iss === cfg.authority`, `aud` includes `cfg.clientId`, and `exp > now`.
2. **Exact `redirect_uri` Verification (`src/auth/oidcClient.js`):** **Fixed** `handleOidcCallback()` to verify `parsed.origin` and `parsed.pathname` match the expected `redirectUri` stored in the PKCE transaction before exchanging the code.
3. **Concurrent Refresh Race (`src/auth/oidcClient.js`):** Previously `refreshOidcSession()` could issue parallel refresh requests under refresh-token rotation. **Fixed** with `inflightRefreshPromise` deduplication and snapshot handling.
4. **Keycloak SSO Logout (`src/auth/oidcClient.js`, `src/context/AuthContext.jsx`):** Added `buildLogoutUrl()` (`id_token_hint` + `post_logout_redirect_uri`) and wired `AuthContext.logout()` to clear in-memory tokens and redirect to Keycloak's `end_session_endpoint`.

### Verified Protocol & Lifecycle Controls
- **PKCE `S256` & Replay Protection:** `code_verifier`, `state`, and `nonce` use `crypto.getRandomValues` + `SHA-256`; `consumePendingPkceTx()` consumes and deletes the transaction before calling `/token`, blocking callback replay.
- **In-Memory Only Tokens:** Access, refresh, and ID tokens live strictly in module memory (`client.js` / `oidcClient.js`); page reload cannot leave an unauthenticated session holding a valid token.
- **Backend Parity:** Express (`keycloakAdapter.service.js`) and VIKRANT (`mvi/security.py`) independently validate RS256 JWKS, `iss`, `aud="medicare-pro-api"`, `exp`, `nbf`, `sub`, `roles`, and `patient_id`. *(Keycloak mapper note: map `tenant_id` alongside `hospital_id` so both Express and VIKRANT enforce identical tenant claims.)*

### Phase 2.2 Executed Test Results
- `node --test tests/oidcAuth.test.js tests/vikrantVoice.test.js`: **9 passed, 0 failed** (`254ms`) — covers invalid state/nonce/iss/aud/exp, redirect URI mismatch, callback replay, concurrent refresh deduplication, failed refresh clearing, and `localStorage`/secret hygiene.
- `npm run lint`: **0 errors** (1 pre-existing warning).
- `npm run build`: **PASSED** (`✓ 4384 modules transformed`, `3.08s`).
- `python -m pytest -q` (`E:\MediCare-Voice-Intelligence`): **136 passed, 0 failed, 0 skipped** (`19.94s`).

### Readiness Assessment
**READY FOR REAL KEYCLOAK TESTING** — Protocol, token lifecycle, demo isolation, and backend verification are complete; only provisioning a live Keycloak realm (`medicare-pro-api` audience, roles, `tenant_id`/`patient_id` mappers) and PostgreSQL `.env` remains.
