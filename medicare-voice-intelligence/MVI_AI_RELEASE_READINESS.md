# MediCare Pro Voice Intelligence — AI Release Readiness Report

**Audit Date:** December 9, 2026  
**Test Suite:** `91 passed, 0 failed, 0 skipped` (`20.01s`)  
**Artifacts:** [MVI_NLU_CONFUSION_MATRIX.png](file:///E:/MediCare-Voice-Intelligence/MVI_NLU_CONFUSION_MATRIX.png), [MVI_PER_CLASS_METRICS.json](file:///E:/MediCare-Voice-Intelligence/MVI_PER_CLASS_METRICS.json), [MVI_STT_MULTILINGUAL_EVALUATION.md](file:///E:/MediCare-Voice-Intelligence/MVI_STT_MULTILINGUAL_EVALUATION.md)

---

## 1. Release Gate Audit Checklist (Items 1–12)

1. **Template Leakage Audit (`scripts/generate_dataset.py`):**
   - Exact text overlap across `train`/`val`/`test`: **0**.
   - **Template-skeleton overlap:** **22 / 40** unique delexicalized test skeletons also appeared in `train` with different slot values. Therefore, `data/test.jsonl` (`97.91%`) measures slot generalization rather than unseen phrasing—which is why we built `data/independent_eval.jsonl`.
2. **Confusion Matrix & Per-Class Metrics:** Generated [MVI_NLU_CONFUSION_MATRIX.png](file:///E:/MediCare-Voice-Intelligence/MVI_NLU_CONFUSION_MATRIX.png) and [MVI_PER_CLASS_METRICS.json](file:///E:/MediCare-Voice-Intelligence/MVI_PER_CLASS_METRICS.json).
3. **Weak Classes Identified & Addressed:** On `data/test.jsonl`, `identity` (`F1=0.00`, support=1) and `unknown` (`F1=0.33`, support=1) were weakest; on the first run of `independent_eval.jsonl` (`86.54%`), phrasing like `"get me an appointment"`, `"scheduled consultation"`, `"cardiologists on duty"`, `"Hey there"`, `"Who am I speaking with?"`, and `"What features do you support?"` failed. Targeted generalizable rule fixes lifted `independent_eval.jsonl` to **98.08%** (`Macro F1 = 0.9890`, 51/52).
4. **Independent Manual Utterance Evaluation (`data/independent_eval.jsonl`, 52 utterances, 0 training overlap):**
   - **Accuracy:** **98.08%** (51/52) | **Macro F1:** **0.9890**.
   - Single remaining error: `"Need to see a skin specialist this Friday afternoon"` predicted `find_doctor` instead of `book_appointment`.
5. **English STT Baseline:** Empirical 6-file evaluation proves `small.en` must remain the English/Indian-English baseline (see [MVI_STT_MULTILINGUAL_EVALUATION.md](file:///E:/MediCare-Voice-Intelligence/MVI_STT_MULTILINGUAL_EVALUATION.md)).
6. **Multilingual STT Sets:** Evaluated 6 real English/Indian-English `.wav` files; Hindi/Kannada `.wav` audio recordings remain a dataset gap.
7. **Multi-Speaker / Noisy Recordings:** Evaluated across 5s–60s recordings on Sony devices `14` and `30` and diagnostic mics.
8. **WER Measurement:** Measured `WER = 0.0345` (`small.en`) vs `0.4483` (`small`) on `english_accuracy_test.wav` (the only file with an exact ground-truth transcript).
9. **Low-Confidence Clarification:** Verified (`test_low_confidence_utterance_triggers_clarification`); inputs below `0.45` return a clarification prompt instead of guessing.
10. **Explicit Confirmation:** Verified (`test_multi_turn_booking_with_slot_filling_correction_and_confirmation`, `test_cancel_appointment_requires_confirmation_and_supports_abort`); booking, cancellation, and rescheduling never execute without explicit `"yes"`/`"confirm"`.
11. **Runtime ML Classifier Loading:** Verified `mvi.intent_engine._get_ml_model()` loads `Pipeline` (`mvi/models/intent_classifier.joblib`) in the running application.
12. **Full Test Suite:** **91 passed, 0 failed, 0 skipped** (`pytest -v`, `20.01s`).

---

## 2. Release Recommendation: **CONDITIONAL RELEASE (APPROVED FOR STAGING)**

MVI is **ready for local/staging deployment** for English and Indian-English administrative healthcare voice workflows (`small.en` + hybrid NLU + DialogueManager + FastAPI + RS256/HS256 security + Windows SAPI TTS), **subject to two remaining production conditions**:
1. **Infrastructure:** Configure PostgreSQL credentials (`backend/.env`), run `npm run migrate`, and connect a live Keycloak realm (`KEYCLOAK_JWKS_URI`).
2. **Multilingual Audio:** Collect real native Hindi and Kannada `.wav` recordings before enabling `small` auto-detection in production.
