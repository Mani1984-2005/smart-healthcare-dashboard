"""Final QA evaluation: confusion matrix, per-class metrics, independent eval, and multi-file STT."""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parents[1]
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from scipy.io import wavfile
from sklearn.metrics import accuracy_score, classification_report, confusion_matrix, f1_score

from mvi.config import MVIConfig
from mvi.intent_engine import classify_intent
from mvi.stt import STTService


def load_jsonl(path: Path) -> list[dict]:
    with path.open("r", encoding="utf-8") as fh:
        return [json.loads(line) for line in fh if line.strip()]


def eval_nlu_split(name: str, rows: list[dict]) -> tuple[dict, list[str], list[str]]:
    y_true = [r["intent"] for r in rows]
    y_pred = [classify_intent(r["text"], use_ml=True).intent for r in rows]
    report = classification_report(y_true, y_pred, output_dict=True, zero_division=0)
    summary = {
        "split": name,
        "samples": len(rows),
        "accuracy": round(accuracy_score(y_true, y_pred), 4),
        "macro_f1": round(f1_score(y_true, y_pred, average="macro", zero_division=0), 4),
        "weighted_f1": round(f1_score(y_true, y_pred, average="weighted", zero_division=0), 4),
        "per_class": {
            k: {
                "precision": round(v["precision"], 4),
                "recall": round(v["recall"], 4),
                "f1": round(v["f1-score"], 4),
                "support": int(v["support"]),
            }
            for k, v in report.items()
            if isinstance(v, dict) and k not in ("macro avg", "weighted avg")
        },
        "errors": [
            {"text": r["text"], "true": t, "pred": p}
            for r, t, p in zip(rows, y_true, y_pred)
            if t != p
        ],
    }
    return summary, y_true, y_pred


def plot_confusion_matrix(y_true: list[str], y_pred: list[str], out_path: Path) -> None:
    labels = sorted(set(y_true) | set(y_pred))
    cm = confusion_matrix(y_true, y_pred, labels=labels)

    fig, ax = plt.subplots(figsize=(11, 9))
    im = ax.imshow(cm, interpolation="nearest", cmap="Blues")
    ax.figure.colorbar(im, ax=ax)
    ax.set(
        xticks=np.arange(len(labels)),
        yticks=np.arange(len(labels)),
        xticklabels=labels,
        yticklabels=labels,
        title="MVI NLU Confusion Matrix (Independent Evaluation Set)",
        ylabel="True Intent",
        xlabel="Predicted Intent",
    )
    plt.setp(ax.get_xticklabels(), rotation=45, ha="right", rotation_mode="anchor")

    thresh = cm.max() / 2.0 if cm.size else 0.0
    for i in range(cm.shape[0]):
        for j in range(cm.shape[1]):
            ax.text(
                j,
                i,
                format(cm[i, j], "d"),
                ha="center",
                va="center",
                color="white" if cm[i, j] > thresh else "black",
                fontsize=9,
            )
    fig.tight_layout()
    fig.savefig(out_path, dpi=150)
    plt.close(fig)


def eval_all_voiced_wavs() -> list[dict]:
    wav_files = [
        "sony_mic_current_test.wav",
        "sony_device14_test.wav",
        "sony_mic_diagnostic.wav",
        "english_accuracy_test.wav",
        "english_accuracy_test_45s.wav",
        "voice_test.wav",
    ]
    stt_en = STTService(
        MVIConfig(
            whisper_model_name="small.en",
            whisper_device="cuda",
            whisper_compute_type="float16",
            whisper_language="en",
            whisper_initial_prompt=None,
        )
    )
    stt_en.load()

    stt_multi = STTService(
        MVIConfig(
            whisper_model_name="small",
            whisper_device="cuda",
            whisper_compute_type="float16",
            whisper_language=None,
            whisper_initial_prompt=None,
        )
    )
    stt_multi.load()

    results = []
    for name in wav_files:
        path = BASE_DIR / name
        if not path.is_file():
            continue
        sr, raw = wavfile.read(path)
        dur = round(len(raw) / sr, 2)
        t0 = time.perf_counter()
        r_en = stt_en.transcribe(path)
        t_en = round(time.perf_counter() - t0, 3)

        t1 = time.perf_counter()
        r_multi = stt_multi.transcribe(path)
        t_multi = round(time.perf_counter() - t1, 3)

        results.append(
            {
                "file": name,
                "duration_s": dur,
                "small_en": {
                    "time_s": t_en,
                    "lang": r_en.language,
                    "prob": r_en.language_probability,
                    "conf": r_en.confidence,
                    "text": r_en.text,
                },
                "small_multilingual": {
                    "time_s": t_multi,
                    "lang": r_multi.language,
                    "prob": r_multi.language_probability,
                    "conf": r_multi.confidence,
                    "text": r_multi.text,
                },
            }
        )
    return results


def main() -> None:
    test_rows = load_jsonl(BASE_DIR / "data" / "test.jsonl")
    indep_rows = load_jsonl(BASE_DIR / "data" / "independent_eval.jsonl")

    test_summary, _, _ = eval_nlu_split("data/test.jsonl", test_rows)
    indep_summary, y_true_ind, y_pred_ind = eval_nlu_split("data/independent_eval.jsonl", indep_rows)

    plot_confusion_matrix(y_true_ind, y_pred_ind, BASE_DIR / "MVI_NLU_CONFUSION_MATRIX.png")

    stt_multi_wav = eval_all_voiced_wavs()

    metrics_out = {
        "held_out_template_split": test_summary,
        "independent_manual_eval": indep_summary,
        "whisper_multi_wav_eval": stt_multi_wav,
    }
    (BASE_DIR / "MVI_PER_CLASS_METRICS.json").write_text(
        json.dumps(metrics_out, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    print("Independent Eval Accuracy:", indep_summary["accuracy"], "Macro F1:", indep_summary["macro_f1"])
    print("Independent Errors:", json.dumps(indep_summary["errors"], indent=2, ensure_ascii=False))
    print("WAV files evaluated:", len(stt_multi_wav))


if __name__ == "__main__":
    main()
