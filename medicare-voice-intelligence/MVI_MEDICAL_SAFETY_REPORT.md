# MediCare Pro Voice Intelligence — Medical Safety Report

**Date:** December 9, 2026

## 1. Administrative Scope & Hard Guardrails
MVI is strictly an **administrative healthcare assistant** (doctor search, appointment booking/checking/rescheduling/cancellation, and authorized patient record navigation).
- **Diagnosis & Prescribing Refusal:** `is_medical_safety_restricted()` in `mvi/intent_engine.py` and `DialogueManager.process_turn()` intercept requests asking for diagnoses, disease confirmation, or medication/tablet recommendations (e.g., `"which tablet should I take for stomach pain?"`, `"diagnose my chest pain"`) and escalate to licensed clinicians without offering clinical advice.
- **No Fabricated Clinical/Scheduling Data:** `DialogueManager` never invents doctors, time slots, or confirmation IDs; booking confirmations are emitted only after verified backend persistence.
- **Explicit Confirmation:** `book_appointment`, `cancel_appointment`, and `reschedule_appointment` require explicit affirmative confirmation before execution.
- **Confidence Thresholding:** Low-confidence NLU predictions (`< 0.45`) trigger a clarification prompt (`test_low_confidence_utterance_triggers_clarification`) instead of guessing, and Whisper `low_confidence` flags transcriptions below `0.45`.
- **Authorization & PHI Protection:** `mvi/security.py` enforces JWT signature/exp/iss/aud validation, patient-level isolation (ignoring spoken cross-patient IDs), tenant isolation, and `PHISanitizingFilter` log redaction.
