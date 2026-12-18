# MediCare Pro — Phase 1.3E Stage 5.3E: Privacy & Clinical Safety Audit

**Project:** MediCare Pro (`E:\MediCare-Pro\smart-healthcare-dashboard`)  
**Component:** MediCare Voice Intelligence (`medicare-voice-intelligence/mvi/`)  
**Baseline Commit:** `08c54794c84c8ba9194d38fd78e0c164dfc423fe` (`feat/medicare-voice-intelligence-integration`)  
**Verdict:** **CONDITIONAL PASS**

---

## 1. Privacy & Data Lifecycle

- **Audio & TTS temporary files:**
  - `/api/v1/voice/transcribe` decodes WAV bytes in memory (`io.BytesIO` → `np.ndarray`) and does not write caller audio to disk (`mvi/api.py:930-936`).
  - TTS (`mvi/tts.py:161`) writes inside `tempfile.TemporaryDirectory(prefix="mvi_tts_")` (automatically deleted on context exit), and `/api/v1/voice/speak` sets `Cache-Control: no-store` (`mvi/api.py:1059`).
- **Transcript & session persistence:**
  - `DialogueManager.to_state_dict()` (`mvi/dialogue_manager.py:101-115`) explicitly serializes operational workflow state (`state`, `active_intent`, `slots`, `awaiting_confirmation`, `candidate_doctors`, `pending_reschedule_op`) **without** `history` (raw transcripts are not persisted to `.mvi_state.sqlite3`).
- **Log redaction:**
  - `PHISanitizingFilter` (`mvi/security.py:429-443`) redacts Bearer tokens, JWTs, emails, phone numbers, MRNs, and `SENSITIVE_KEYS` (`patient_name`, `full_name`, `dob`, `mrn`, `diagnosis`, `prescriptions`, `transcript`, `text`, `response`, etc.).
  - `mvi/api.py:852-858` and `978-983` log only `subject`, `session_id`, `intent`, `action_ready`, `language`, and `duration`.

## 2. Clinical Safety Guardrails

- **Diagnosis / prescribing refusal:** `is_medical_safety_restricted` (`mvi/intent_engine.py:419-422`, `mvi/dialogue_manager.py:197-205`) blocks medical diagnosis and prescribing requests with a clear refusal directing the user to a licensed clinician.
- **Explicit confirmation for mutations:** `CONSEQUENTIAL_INTENTS` (`book_appointment`, `cancel_appointment`, `reschedule_appointment`, `mvi/dialogue_manager.py:31-35`) transition to `WAITING_FOR_CONFIRMATION` and require affirmative user confirmation before calling Express backend mutations.

## 3. Findings & Gaps

| Severity | Finding | Evidence |
|---|---|---|
| **Medium** | `mvi_sessions.state_json` in `.mvi_state.sqlite3` stores unencrypted appointment slots (`doctor_name`, `date`, `time`), and `_apply_restrictive_file_permissions` is a no-op on Windows (`os.name == "nt"`). | `mvi/state_store.py:84-86` |
| **Low** | `mvi/stt.py:19` uses `logging.getLogger(__name__)` instead of `get_phi_safe_logger(__name__)` (currently logs only exception types and device names). | `mvi/stt.py:19` |

## 4. Required Remediation Before General Production
1. Apply restrictive NTFS ACLs on `.mvi_state.sqlite3` (and `-wal`/`-shm`) on Windows hosts, matching `E:\MediCare-Secrets` hardening.
2. Switch `mvi/stt.py` logger to `get_phi_safe_logger(__name__)`.
