# MediCare Pro Voice Intelligence — Multilingual STT Evaluation

**Date:** December 9, 2026  
**Hardware:** NVIDIA GeForce RTX 4060 Laptop GPU (8 GB VRAM), `faster-whisper==1.2.1`, `ctranslate2==4.9.2` (`cuda/float16`)  
**Raw Data:** [MVI_PER_CLASS_METRICS.json](file:///E:/MediCare-Voice-Intelligence/MVI_PER_CLASS_METRICS.json)

---

## 1. Multi-Recording English / Indian-English Evaluation (6 Real `.wav` Files)

| Recording | Duration | `small.en` Time | `small.en` Conf | `small` Time | `small` Lang (Prob) | `small` Conf | Key Observation |
|---|---:|---:|---:|---:|---|---:|---|
| `sony_mic_current_test.wav` | 5.0s | 0.770s | 0.5379 | 0.386s | `en` (0.912) | 0.6025 | Both clean; `small.en` slightly mishears speaker name (`AmericanTuck` vs `Ali Kanta`). |
| `sony_device14_test.wav` | 5.0s | **0.350s** | **0.4734** | 7.866s | **`ml` (0.733)** | **0.0179** | **`small` misdetected Malayalam and produced gibberish (`ՋՅ bought you...`)!** `small.en` succeeded cleanly. |
| `sony_mic_diagnostic.wav` | 10.0s | 0.326s | 0.5538 | 0.311s | `en` (0.867) | 0.5037 | Identical clean transcript on both. |
| `english_accuracy_test.wav` | 20.0s | **0.452s** | 0.3849 | 0.885s | `en` (0.620) | 0.5395 | `small.en` WER = **0.0345**; `small` repeated words (`WER = 0.4483`). |
| `english_accuracy_test_45s.wav` | 45.0s | 1.549s | 0.4716 | 1.587s | `en` (0.753) | 0.5227 | Both accurate on 45s Indian-English speech; `small.en` faster. |
| `voice_test.wav` | 60.0s | 1.480s | 0.5366 | 1.610s | `en` (0.848) | 0.6171 | Both accurate on 60s Indian-English speech; minor proper-noun variance. |

---

## 2. English Baseline Recommendation
**Keep `small.en` (`MVI_WHISPER_MODEL=small.en`, `MVI_WHISPER_LANGUAGE=en`) as the English/Indian-English default.**  
On short 5s–20s Indian-English Bluetooth recordings (`sony_device14_test.wav`, `english_accuracy_test.wav`), multilingual `small` suffered language misdetection (`ml` instead of `en`) and word repetition, whereas `small.en` was consistently fast (`0.33s–1.55s`) and accurate (`WER = 0.0345`).

---

## 3. Hindi & Kannada Speech Evaluation Status
- **NLU & Entity Extraction (Text):** Verified on Hindi (`hi`, `hi-Latn`) and Kannada (`kn`, `kn-Latn`) in `data/independent_eval.jsonl` and `tests/test_ai_intelligence.py` (`100%` pass).
- **Audio STT (`.wav`):** **BLOCKED / DATASET GAP.** No real native Hindi or Kannada `.wav` recordings exist in the repository, and Windows SAPI only has `en-US` voices (`David`, `Zira`). Real multi-speaker Hindi and Kannada audio recordings must be collected before claiming Hindi/Kannada Whisper WER.
