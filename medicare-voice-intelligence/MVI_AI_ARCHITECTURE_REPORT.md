# MediCare Pro Voice Intelligence — AI Architecture Report

**Date:** December 9, 2026  
**Hardware Target:** NVIDIA GeForce RTX 4060 Laptop GPU (8 GB VRAM), 24 GB RAM, Python 3.11.9 (Windows)

## 1. End-to-End Local AI Pipeline
1. **Audio Capture & Preprocessing (`mvi/audio.py`):**
   - Ranks input devices by Windows Host API (`WASAPI > WDM-KS > DirectSound > MME`) and native `16000 Hz` sample rate.
   - Streaming `sd.InputStream` energy-based VAD with 0.4s pre-roll buffer, 1.2s trailing silence cutoff, 10s listen timeout, 30s max cap, and RMS silence rejection.
   - `preprocess_audio()` removes DC offset and normalizes clipping peaks (`> 0.99`) without amplifying background noise.
2. **Multilingual Speech-to-Text (`mvi/stt.py`):**
   - `faster-whisper==1.2.1` + `ctranslate2==4.9.2` + Silero VAD (`onnxruntime==1.32.0`).
   - Cached local weights: `Systran/faster-whisper-small` (multilingual: English/Indian English, Hindi, Kannada), `Systran/faster-whisper-small.en` (high-accuracy English), `Systran/faster-whisper-tiny.en`.
   - Primary GPU (`cuda`, `float16`) with automatic fallback to `cpu` (`int8`) on initialization or inference error.
   - Outputs `TranscriptionResult` with `language`, `language_probability`, `confidence`, `low_confidence` flag, and segment-level `SegmentTimestamp(start, end, text, confidence)`. Uses `condition_on_previous_text=False` to prevent repetition loops.
3. **Hybrid NLU & Entity Extraction (`mvi/intent_engine.py`):**
   - Deterministic safety/exit/multilingual rules (`en`, `en-IN`, `hi`, `hi-Latn`, `kn`, `kn-Latn`) + Unicode-safe normalization (`\u0900-\u097F` Devanagari, `\u0C80-\u0CFF` Kannada) + trained `scikit-learn` TF-IDF (`word` 1-2 + `char_wb` 3-5) + balanced `LogisticRegression` fallback (`mvi/models/intent_classifier.joblib`).
   - Confidence threshold (`0.45`): low-confidence inputs trigger a clarification prompt instead of guessing.
4. **Dialogue Manager (`mvi/dialogue_manager.py`) & Offline TTS (`mvi/tts.py`):**
   - Multi-turn slot filling, slot corrections, explicit two-step confirmation for consequential actions, and non-blocking `WindowsSAPITTSEngine` (`System.Speech`).

## 2. Startup & Model Instructions
Models are loaded strictly from local Hugging Face cache (`MVI_WHISPER_LOCAL_ONLY=true`) and `mvi/models/intent_classifier.joblib`.
- Recommended for English/Indian-English-only clinics: `MVI_WHISPER_MODEL=small.en`, `MVI_WHISPER_LANGUAGE=en` (`WER = 0.0345`).
- Recommended for Hindi/Kannada/English auto-detection: `MVI_WHISPER_MODEL=small`, `MVI_WHISPER_LANGUAGE=auto`.
