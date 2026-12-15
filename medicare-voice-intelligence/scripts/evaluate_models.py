"""Reproducible benchmark suite for MVI NLU, Entity Extraction, and Whisper STT."""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parents[1]
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

import numpy as np
from scipy.io import wavfile
from sklearn.metrics import accuracy_score, f1_score, precision_score, recall_score

from mvi.audio import preprocess_audio
from mvi.config import MVIConfig
from mvi.intent_engine import classify_intent, extract_entities
from mvi.stt import STTService


TEST_PATH = BASE_DIR / "data" / "test.jsonl"


def load_test_rows() -> list[dict]:
    rows = []
    with TEST_PATH.open("r", encoding="utf-8") as fh:
        for line in fh:
            if line.strip():
                rows.append(json.loads(line))
    return rows


def word_error_rate(reference: str, hypothesis: str) -> float:
    ref_words = reference.lower().strip().split()
    hyp_words = hypothesis.lower().strip().split()
    if not ref_words:
        return 0.0
    dp = [[0] * (len(hyp_words) + 1) for _ in range(len(ref_words) + 1)]
    for i in range(len(ref_words) + 1):
        dp[i][0] = i
    for j in range(len(hyp_words) + 1):
        dp[0][j] = j
    for i in range(1, len(ref_words) + 1):
        for j in range(1, len(hyp_words) + 1):
            cost = 0 if ref_words[i - 1] == hyp_words[j - 1] else 1
            dp[i][j] = min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
    return round(dp[-1][-1] / len(ref_words), 4)


def benchmark_nlu(rows: list[dict]) -> dict:
    y_true = [r["intent"] for r in rows]

    def eval_mode(use_ml: bool) -> dict:
        t0 = time.perf_counter()
        preds = [classify_intent(r["text"], use_ml=use_ml).intent for r in rows]
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return {
            "accuracy": round(accuracy_score(y_true, preds), 4),
            "macro_precision": round(precision_score(y_true, preds, average="macro", zero_division=0), 4),
            "macro_recall": round(recall_score(y_true, preds, average="macro", zero_division=0), 4),
            "macro_f1": round(f1_score(y_true, preds, average="macro", zero_division=0), 4),
            "weighted_f1": round(f1_score(y_true, preds, average="weighted", zero_division=0), 4),
            "ms_per_utterance": round(elapsed_ms / len(rows), 3),
        }

    # Entity & Date/Time accuracy on test rows with labeled entities
    ent_total = 0
    ent_exact = 0
    dt_total = 0
    dt_exact = 0
    for r in rows:
        expected = r.get("entities") or {}
        if expected:
            ent_total += 1
            got = extract_entities(r["text"])
            if all(str(got.get(k, "")).lower() == str(v).lower() for k, v in expected.items()):
                ent_exact += 1
        for k in ("date", "time"):
            if k in expected:
                dt_total += 1
                got = extract_entities(r["text"])
                if str(got.get(k, "")).lower() == str(expected[k]).lower():
                    dt_exact += 1

    return {
        "test_samples": len(rows),
        "baseline_rules_only": eval_mode(use_ml=False),
        "improved_hybrid_ml": eval_mode(use_ml=True),
        "entity_extraction_accuracy": round(ent_exact / ent_total, 4) if ent_total else 1.0,
        "entity_samples": ent_total,
        "datetime_extraction_accuracy": round(dt_exact / dt_total, 4) if dt_total else 1.0,
        "datetime_samples": dt_total,
    }


def benchmark_stt() -> dict:
    ref_english = (
        "I am developing a local voice intelligence system. "
        "My goal is to develop an assistant that can read and understand English. "
        "I should recognize speech and understand user request."
    )
    sr, raw = wavfile.read(BASE_DIR / "english_accuracy_test.wav")
    audio = raw.astype(np.float32)
    if raw.dtype == np.int16:
        audio = audio / 32768.0
    audio_proc = preprocess_audio(audio)

    configs = [
        ("baseline_small_en_gpu", MVIConfig(whisper_model_name="small.en", whisper_device="cuda", whisper_compute_type="float16", whisper_language="en", whisper_initial_prompt=None), audio),
        ("multilingual_small_no_prompt_gpu", MVIConfig(whisper_model_name="small", whisper_device="cuda", whisper_compute_type="float16", whisper_language=None, whisper_initial_prompt=None), audio),
        ("improved_small_prompt_preproc_gpu", MVIConfig(whisper_model_name="small", whisper_device="cuda", whisper_compute_type="float16", whisper_language=None), audio_proc),
        ("cpu_fallback_small_int8", MVIConfig(whisper_model_name="small", whisper_device="cpu", whisper_compute_type="int8", whisper_language=None), audio_proc),
    ]

    results = {}
    for label, cfg, samples in configs:
        t0 = time.perf_counter()
        stt = STTService(cfg)
        stt.load()
        load_s = round(time.perf_counter() - t0, 3)

        t1 = time.perf_counter()
        res = stt.transcribe(samples)
        infer_s = round(time.perf_counter() - t1, 3)

        results[label] = {
            "device": res.device_used,
            "compute_type": res.compute_type_used,
            "load_seconds": load_s,
            "transcribe_seconds": infer_s,
            "language": res.language,
            "language_probability": res.language_probability,
            "confidence": res.confidence,
            "wer_vs_ref": word_error_rate(ref_english, res.text),
            "segments_count": res.segments_count,
            "text": res.text,
        }
    return results


def main() -> None:
    rows = load_test_rows()
    report = {
        "nlu_benchmark": benchmark_nlu(rows),
        "stt_benchmark": benchmark_stt(),
    }
    out_path = BASE_DIR / "data" / "benchmark_results.json"
    out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
