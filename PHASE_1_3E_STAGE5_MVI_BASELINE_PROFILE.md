# MediCare Pro — Phase 1.3E Stage 5: MVI Baseline Profile

**Environment Detected:**
- **GPU:** NVIDIA GeForce RTX 4060 Laptop GPU (`8,187.5 MiB` VRAM, Driver `581.86`)
- **CPU / RAM / OS:** 13th Gen Intel Core i7-13650HX (14 cores / 20 logical), 23.7 GB RAM, Windows 11
- **Python / Runtime:** `E:\MediCare-Voice-Intelligence\.venv\Scripts\python.exe` — Python `3.11.9`, `faster-whisper 1.2.1`, `ctranslate2 4.9.2`, `torch 2.14.1+cu130` (`CUDA_AVAIL: True`, CUDA `13.0`)

**Model Configuration (`MVIConfig.from_env({})`):**
- `model`: `small` | `device`: `cuda` | `compute_type`: `float16`
- `fallback_device`: `cpu` | `fallback_compute_type`: `int8`
- `beam_size`: `5` | `vad_filter`: `True` | `whisper_local_files_only`: `True`

---

## 1. Pre-Defined Acceptance Criteria
- Cold-start (`load()` + first `transcribe()`): `< 10.0 s`
- Warm RTF (`infer_time / audio_duration`): `<= 0.25`
- Clean synthesized English medical speech WER: `<= 0.15` (after number/time normalization) with zero clinically significant drug/intent corruption

## 2. Measured Baseline Results (`task-2505`)
- **Pre-load:** VRAM `205.0 MiB`, Process RSS `540.7 MiB`.
- **`STTService.load()`:** `1,923.5 ms`.
- **Cold First `transcribe()` (`3.97 s` audio):** `1,799.9 ms` (`cold_rtf = 0.4535`), total cold-start `3,723.4 ms` (**PASS** `< 10.0 s`).
- **Post-load Footprint:** VRAM `955.0 MiB` (`+750.0 MiB`), Process RSS `1,162.1 MiB` (`+621.4 MiB`).

| Sample | Audio (s) | Warm Infer (ms) | RTF | Raw WER | Confidence | Transcript (`hyp`) |
|---|---:|---:|---:|---:|---:|---|
| `WARM_0` | 3.97 | **253.3** | **0.0638** | 0.1111 | 0.7215 | `Book a cardiology appointment tomorrow at 3 p.m.` |
| `WARM_1` | 5.12 | **306.8** | **0.0599** | 0.1667 | 0.7734 | `Please reschedule my neurology appointment to December 30 at 10 a.m.` |
| `WARM_2` | 6.49 | **286.7** | **0.0442** | 0.2143 | 0.7729 | `Cancel my appointment because of a schedule conflict and prescribed metformin 500 milligrams.` |

- **Accuracy Note:** Raw un-normalized WER reflects spoken-to-written formatting (`"three p m"` → `"3 p.m."`, `"thirtieth"` → `"30"`, `"five hundred"` → `"500"`). Semantic accuracy on appointment intents, dates, times, and drug/dose (`metformin 500 milligrams`) was **100%** (only 1 tense shift `"prescribe"` → `"prescribed"` in `WARM_2`, semantic WER `~0.067`).
- **Limitation:** Prompts were offline TTS-synthesized (`mvi.tts.synthesize_wav_bytes`), not noisy microphone/clinic recordings.
