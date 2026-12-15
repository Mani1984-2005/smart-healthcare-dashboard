# MediCare Pro Voice Intelligence — Model Training Report

**Date:** December 9, 2026  
**Training Script:** `scripts/train_intent_model.py`  
**Dataset Script:** `scripts/generate_dataset.py`  
**Artifact:** `mvi/models/intent_classifier.joblib` (457,156 bytes), `mvi/models/model_metadata.json`

## 1. Fine-Tuning Justification
- **Whisper STT:** Fine-tuning Whisper on synthetic TTS audio is **not** justified without real multi-speaker Indian English/Hindi/Kannada clinical recordings; instead, we optimized inference (`condition_on_previous_text=False`, Silero VAD, DC-offset preprocessing, `small.en` vs `small` selection).
- **Intent Classifier:** Training a lightweight local TF-IDF + LogisticRegression classifier **is** justified to handle paraphrased, informal, Indian English, Hindi, and Kannada utterances in `< 1 ms` on CPU with `< 0.5 MB` disk footprint.

## 2. Synthetic Dataset (`data/train.jsonl`, `data/val.jsonl`, `data/test.jsonl`)
- **Total Unique Utterances:** `1,268` (strictly deduplicated by lowercase text; **0% overlap** between splits).
- **Stratified Split:** `train = 889` (70%), `val = 188` (15%), `test = 191` (15%).
- **Coverage:** 13 classes (`book_appointment`, `find_doctor`, `check_appointment`, `cancel_appointment`, `reschedule_appointment`, `patient_queries`, `greeting`, `identity`, `capabilities`, `time`, `exit`, `medical_advice_restricted`, `unknown`), across English, Indian English (`en-IN`), Hindi (`hi`, `hi-Latn`), and Kannada (`kn`, `kn-Latn`), with zero real patient data.

## 3. Training Configuration & Results
- **Pipeline:** `FeatureUnion([word TfidfVectorizer(1,2), char_wb TfidfVectorizer(3,5)])` + `LogisticRegression(max_iter=2000, class_weight="balanced", random_state=42)`.
- **Hyperparameter Tuning (`C` in `[0.5, 1.0, 2.0, 5.0, 10.0]` on `val.jsonl`):** `best_C = 0.5`, `val_accuracy = 0.9734`, `val_macro_f1 = 0.7451`, `train_duration = 1.285s`.
- **Known Limitations:** `book_appointment` dominates sample count (934/1268), so Devanagari/Kannada utterances with few samples rely on the multilingual rule layer + ML fallback rather than ML probability alone.
