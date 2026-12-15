# MediCare Voice Intelligence — Noise Suppression Integration Report

## 1. Overview
This report documents the safe integration of optional, offline, CPU-based background-noise suppression (`SciPy` STFT spectral subtraction) into the MediCare Voice Intelligence (MVI) pipeline in `E:\MediCare-Voice-Intelligence`.

The feature remains **disabled by default** (`MVI_NOISE_SUPPRESSION=false` / `MVIConfig.noise_suppression_enabled = False`) and requires an explicit, validated background-noise calibration sample before speech recording.

---

## 2. Files Created and Modified
- **Created:** `NOISE_SUPPRESSION_INTEGRATION_REPORT.md`
- **Modified:**
  - `mvi/noise_suppression.py`: Added `EnhancementResult`, `is_valid_noise_profile()`, and `enhance_audio()` as the safe processing boundary between `record_utterance()` and `stt.transcribe()`.
  - `mvi/audio.py`: Added `calibrate_noise_profile(config, device_id, duration_seconds=1.5)` using callback-based `sounddevice.InputStream` (preserving WDM-KS compatibility) and strict profile validation.
  - `mvi/main.py`: Integrated explicit startup noise calibration into `run_voice_session()` (instructing the user to remain silent) and optional post-validation audio enhancement in `listen()` before `stt.transcribe()`.
  - `.env.example`: Documented `MVI_NOISE_SUPPRESSION=false`.
  - `tests/test_noise_suppression.py`: Added 10 new unit and integration tests covering default/env config, successful calibration, invalid/insufficient calibration, disabled/error/clipping fallbacks, `listen()` pre-STT enhancement, and `run_voice_session()` calibration order.

---

## 3. Calibration and Processing Flow
1. **Configuration (`mvi/config.py`):** `noise_suppression_enabled` defaults to `False` and is enabled only when `MVI_NOISE_SUPPRESSION=true` (or `1`/`yes`/`on`).
2. **Explicit Noise Calibration (`mvi/audio.py`):**
   - When `noise_suppression_enabled=True`, `run_voice_session()` prompts the user to remain silent for 1.5s and calls `calibrate_noise_profile()`.
   - Does **not** reuse `pre_roll` or `noise_rms_samples` from adaptive VAD.
   - `is_valid_noise_profile()` rejects `None`, invalid sample rates, buffers shorter than `max(512, 0.25 * sample_rate)`, non-finite values, near-silent profiles (`rms < 1e-6`), and overly loud/speech-like profiles (`rms > 0.15` or `peak > 0.90`).
   - If calibration fails or is unsuitable, `calibrate_noise_profile()` returns `None` and the session continues normally using original audio.
3. **Processing Boundary (`mvi/noise_suppression.py` -> `enhance_audio()`):**
   - Runs **after** `record_utterance()` / `validate_recording()` and **before** `stt.transcribe()`.
   - Never runs inside the real-time audio callback.
   - Falls back to a copy of the original `float32` audio on disabled flag, missing/invalid profile, non-finite input, insufficient audio (`< 512` samples), processing exceptions, shape/dtype mismatch, output clipping (`peak > 0.99`), or excessive attenuation (`rms < 10%` of original).
   - Logs in `mvi/main.py` whether noise suppression was applied or skipped (and reason) without logging raw audio.

---

## 4. Configuration Instructions
To keep noise suppression disabled (default):
```env
MVI_NOISE_SUPPRESSION=false
```
To enable optional offline CPU noise suppression:
```env
MVI_NOISE_SUPPRESSION=true
```
No cloud APIs, paid services, or additional GPU dependencies are required (uses installed `numpy` and `scipy`).

---

## 5. Verification & Test Results

### Targeted Noise Suppression Suite
- **Command:** `E:\MediCare-Voice-Intelligence\.venv\Scripts\python.exe -m pytest tests/test_noise_suppression.py -v`
- **Result:** **19 passed, 0 failed, 0 skipped** (mocked `InputStream`, synthetic audio, and mocked STT/dialogue).

### Real-World Recording Comparison (`cuda float16`, Whisper `small`)
Compared original vs `enhance_audio()` output (using each file's quietest 0.5s window as a noise reference) on 4 existing local 16 kHz `.wav` recordings:
- `english_accuracy_test.wav` (20.00s): `enh_applied=True` — Whisper transcript and confidence (`0.55`) **unchanged**.
- `voice_english_test.wav` (10.00s): `enh_applied=True` — Whisper transcript (`''`) and confidence (`0.00`) **unchanged**.
- `voice_test.wav` (60.00s): `enh_applied=True` — Whisper transcript and confidence (`0.63`) **unchanged**.
- `sony_mic_current_test.wav` (5.00s): `enh_applied=True` — Whisper transcript and confidence (`0.61`) **unchanged**.

**Assessment:** On these existing low-noise recordings, Whisper recognition **remained unchanged** (neither improved nor degraded). Live physical microphone calibration was not executed in this session.

---

## 6. Limitations
- Live noisy-room microphone calibration and noisy-speech WER improvement remain unverified experimentally (synthetic SNR improvement is verified in `tests/test_noise_suppression.py`, and clean-recording non-degradation is verified on 4 local `.wav` files).
- Calibration runs once at voice session startup; if ambient noise changes drastically mid-session, the session would need to be restarted to recalibrate.
