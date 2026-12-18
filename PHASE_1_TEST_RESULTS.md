# PHASE 1 — Test Results

**Date:** 2026-12-18

| Suite | Command | Passed | Failed | Skipped | Notes |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **MVI Python Suite** | `E:\MediCare-Voice-Intelligence\.venv\Scripts\python.exe -m pytest -q` (in `medicare-voice-intelligence/`) | **161** | **0** | **0** | Includes 3 new tests in `tests/test_phase1_hardening.py`. |
| **Express Backend Suite** | `npm --prefix backend test` | **241** | **0** | **5** | `46` suites (`246` total). Skips: `2` `TEST_DATABASE_URL` (`appointments.test.js:648`, `prescriptionUploads.live.test.js:176`), `3` `PaddleOCR` (`prescriptionUploads.live.test.js:130,144,159`). |
| **Disposable PG 18.4 Appointments + Phase 1 Hardening** | `TEST_DATABASE_URL=... node --import ./backend/tests/helpers/testEnv.js --test backend/tests/appointments.test.js backend/tests/phase1IntegrationHardening.test.js` | **18** | **0** | **0** | `14` `appointments.test.js` + `4` `phase1IntegrationHardening.test.js` (`0` skips). |
| **Frontend Suite** | `npm test` | **116** | **0** | **0** | `26` suites. |
| **Frontend Production Build** | `npm run build` | **PASS** | — | — | Vite built in `3.03s` (`52` PWA precache entries). |
