# MediCare Voice Intelligence — Noise Suppression Validation Report

**Date:** December 11, 2026  
**Project:** `E:\MediCare-Voice-Intelligence`  
**Default Setting:** `MVI_NOISE_SUPPRESSION=false` (`MVIConfig.noise_suppression_enabled = False`)

---

## 1. Environment & Hardware Details
- **OS:** Windows (`Windows-10-10.0.26200-SP0`)
- **Python:** `3.11.9` (`E:\MediCare-Voice-Intelligence\.venv\Scripts\python.exe`)
- **CPU:** Intel64 Family 6 Model 183 Stepping 1, GenuineIntel
- **GPU:** `NVIDIA GeForce RTX 4060 Laptop GPU` (CUDA available: `True`)
- **Libraries:** `numpy==2.4.6`, `scipy==1.17.1`, `faster-whisper==1.2.1`
- **Whisper Configuration (identical across all runs):** `model="small"`, `device="cuda"`, `compute_type="float16"`, `local_files_only=True`

---

## 2. Implementation Inspection Summary
Reviewed `mvi/noise_suppression.py`, `mvi/audio.py`, `mvi/main.py`, `mvi/config.py`, `tests/test_noise_suppression.py`, and `NOISE_SUPPRESSION_INTEGRATION_REPORT.md`:
- **Correctness & Safety:** `enhance_audio()` enforces `float32` 1D shape preservation, `sample_rate > 0`, minimum sample length (`>= 512`), finiteness, valid calibration profile (`>= 0.25s`, `1e-6 <= rms <= 0.15`, `peak <= 0.90`), anti-clipping (`peak <= 0.99`), and anti-over-attenuation (`rms >= 10%` of original), falling back to a copy of the original recording on any failure or exception.
- **Latency:** STFT spectral subtraction runs purely on CPU via NumPy/SciPy in `11–34 ms` for 5–10s 16 kHz utterances.
- **No defects requiring code changes** were found in the existing implementation.

---

## 3. Real-World Recording Baseline (No Ground-Truth Noise Profile)
Measured baseline metrics on 6 existing 16 kHz `.wav` recordings in `E:\MediCare-Voice-Intelligence` (read-only, recordings unmodified):

| Recording | Duration | RMS | Peak | Head 0.5s RMS | Tail 0.5s RMS | Whisper `small` Time | Lang / Conf |
|---|---:|---:|---:|---:|---:|---:|---|
| `sony_mic_current_test.wav` | 5.00s | 0.04108 | 0.46597 | 0.06156 | 0.02760 | 863.1 ms | `en` / 0.609 |
| `sony_device14_test.wav` | 5.00s | 0.02596 | 0.27838 | 0.00417 | 0.02269 | 594.4 ms | `en` / 0.338 |
| `sony_mic_diagnostic.wav` | 10.00s | 0.02506 | 0.34970 | 0.02136 | 0.05453 | 332.2 ms | `en` / 0.480 |
| `english_accuracy_test.wav` | 20.00s | 0.05740 | 0.75113 | 0.02188 | 0.03116 | 636.6 ms | `en` / 0.551 |
| `english_accuracy_test_45s.wav` | 45.00s | 0.04379 | 0.41873 | 0.00109 | 0.06836 | 1328.5 ms | `en` / 0.560 |
| `voice_test.wav` | 60.00s | 0.02709 | 0.32333 | 0.00003 | 0.00001 | 1409.3 ms | `en` / 0.627 |

**Finding:** None of the 6 existing recordings includes an independently verified separate background-noise calibration recording (`head`/`tail` 0.5s segments either contain speech onset or near-zero digital silence). Per validation rules, quietest windows were **not** treated as ground-truth noise for WER claims.

---

## 4. Controlled Synthetic Noisy-Speech Evaluation (20 dB, 10 dB, 5 dB SNR)
To evaluate noise suppression under known noise conditions, clean real speech (`sony_mic_current_test.wav` and `sony_mic_diagnostic.wav`) was mixed with low-pass-filtered stationary Gaussian noise (simulating fan/ambient room noise, with a separate 1.5s calibration noise segment from the same distribution) at **20 dB**, **10 dB**, and **5 dB** SNR. WER is computed against each recording's clean baseline Whisper `small` transcript.

> **Note:** These are controlled synthetic noise-mixing experiments, not live noisy-room microphone recordings.

### A. `sony_mic_current_test.wav` (5.00s, Clean RMS = 0.04108, Clean Conf = 0.609)
Baseline transcript: `'Hello everyone, I am Ali Kanta. Today I am testing my voice assistant.'`

| Target SNR | Path | Measured SNR | RMS | Peak | Enhance Latency | STT Latency | Conf | WER vs Clean | Transcript |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---|
| 20 dB | Noisy | 20.02 dB | 0.04129 | 0.4730 | — | 324.1 ms | 0.556 | 0.077 | `'Hello everyone, I am Ali Kanta. Today I am testing my voice system.'` |
| 20 dB | Enhanced | **22.27 dB** | 0.04112 | 0.4711 | 21.25 ms | 305.7 ms | 0.551 | 0.077 | `'Hello everyone, I am Ali Kanta. Today I am testing my voice system.'` |
| 10 dB | Noisy | 10.03 dB | 0.04299 | 0.4610 | — | 349.0 ms | 0.455 | 0.692 | `'Hello everyone, I am American Doctor, today I am testing my, why is this, why is this done?'` |
| 10 dB | Enhanced | **13.22 dB** | 0.04150 | 0.4576 | 11.02 ms | 385.7 ms | 0.447 | 0.692 | `'Hello everyone, I am Dr. Kuntan, today I am testing my, why is this, why is this done?'` |
| 5 dB | Noisy | 5.00 dB | 0.04717 | 0.4734 | — | 353.5 ms | 0.365 | 0.769 | `'Hello everybody, I am Dr. Kondak, today I am testing my, why is this, why is this done?'` |
| 5 dB | Enhanced | **8.50 dB** | 0.04293 | 0.4646 | 11.70 ms | 381.0 ms | 0.377 | 0.846 | `'Hello everyone, I am Dr. Kudai, I am testing my, why is it, why is it the same?'` |

### B. `sony_mic_diagnostic.wav` (10.00s, Clean RMS = 0.02506, Clean Conf = 0.480)
Baseline transcript: `'This is my microphone testing, thank you, welcome you all.'`

| Target SNR | Path | Measured SNR | RMS | Peak | Enhance Latency | STT Latency | Conf | WER vs Clean | Transcript |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---|
| 20 dB | Noisy | 20.00 dB | 0.02518 | 0.3460 | — | 267.5 ms | 0.429 | 0.500 | `'This is my microphone testing.'` |
| 20 dB | Enhanced | **23.19 dB** | 0.02509 | 0.3458 | 31.73 ms | 320.0 ms | 0.389 | **0.000** | `'This is my microphone testing, thank you, welcome you all.'` |
| 10 dB | Noisy | 10.00 dB | 0.02624 | 0.3516 | — | 271.9 ms | 0.474 | 0.500 | `'This is my microphone testing.'` |
| 10 dB | Enhanced | **13.78 dB** | 0.02539 | 0.3491 | 33.48 ms | 273.5 ms | 0.464 | **0.000** | `'This is my microphone testing, thank you, welcome you all.'` |
| 5 dB | Noisy | 5.01 dB | 0.02879 | 0.3531 | — | 265.5 ms | 0.386 | 0.000 | `'This is my microphone testing, thank you, welcome you all.'` |
| 5 dB | Enhanced | **9.08 dB** | 0.02630 | 0.3460 | 24.75 ms | 266.8 ms | 0.343 | 0.000 | `'This is my microphone testing, thank you, welcome you all.'` |

### Audio-Quality & Latency Observations
- **SNR Gain:** Consistent **+2.25 dB to +4.07 dB** SNR improvement across all 6 noisy conditions.
- **No Clipping or Over-Attenuation:** Enhanced peak levels remained between `0.3458` and `0.4711` (well below `0.99`), and RMS closely matched clean speech (`0.04112` vs `0.04108`; `0.02509` vs `0.02506`).
- **Processing Latency:** `11.02–33.48 ms` on CPU (`NumPy`/`SciPy` STFT), negligible compared to `265–386 ms` Whisper GPU inference.
- **STT Accuracy Impact:** On `sony_mic_diagnostic.wav` at 20 dB and 10 dB, suppression recovered the dropped second half of the utterance (`WER 0.500 -> 0.000`). On `sony_mic_current_test.wav`, WER was unchanged at 20 dB (`0.077`) and 10 dB (`0.692`) and slightly worse at 5 dB (`0.846` vs `0.769`, both heavily degraded).

---

## 5. Safety, Fallback & Regression Test Results
All safety and fallback behaviors are verified in `tests/test_noise_suppression.py`:
- Invalid/insufficient calibration (too short, silent zeros, NaN, too loud `0.5`, stream error) -> returns `None`, preserves original recording.
- Clipping (`peak > 0.99`), processing exceptions, wrong output length/shape, and disabled flag -> `enhance_audio()` falls back cleanly to original audio without interrupting the voice session.
- `MVIConfig().noise_suppression_enabled` is `False` by default (`MVI_NOISE_SUPPRESSION=false`).

### Exact Pytest Results
- `E:\MediCare-Voice-Intelligence\.venv\Scripts\python.exe -m pytest tests/test_noise_suppression.py -v` → **19 passed, 0 failed, 0 skipped** (`5.37s`)
- `E:\MediCare-Voice-Intelligence\.venv\Scripts\python.exe -m pytest -q` → **124 passed, 0 failed, 0 skipped** (`15.96s`)

---

## 6. Known Limitations
1. **No live noisy-room microphone test yet:** Real-world calibration + noisy-room Whisper WER remains unmeasured.
2. **Stationary noise assumption:** Spectral subtraction assumes ambient noise during speech matches the startup calibration profile; non-stationary noise (sudden clatter, overlapping speakers) is not removed.
3. **Low-SNR (<= 5 dB) spectral artifacts:** Can introduce mild residual artifacts without guaranteeing WER reduction when speech is heavily masked by noise.

---

## 7. Final Recommendation
**KEEP OPTIONAL** (`MVI_NOISE_SUPPRESSION=false` by default).

The feature is fast (`11–34 ms` CPU), safe (strict validation and automatic fallback to original audio), consistently improves SNR (`+2.25` to `+4.07 dB`) without clipping, and recovered dropped phrases in 20 dB and 10 dB synthetic tests on `sony_mic_diagnostic.wav`. However, because Whisper WER improvements are condition-dependent and live noisy-room microphone validation has not yet been performed, it should remain an opt-in feature rather than enabled by default.
