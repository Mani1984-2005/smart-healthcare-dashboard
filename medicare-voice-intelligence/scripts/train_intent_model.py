"""Train and tune a local TF-IDF + LogisticRegression multilingual medical intent classifier."""

from __future__ import annotations

import json
import time
from pathlib import Path

import joblib
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, f1_score
from sklearn.pipeline import FeatureUnion, Pipeline


BASE_DIR = Path(__file__).resolve().parents[1]
DATA_DIR = BASE_DIR / "data"
MODEL_DIR = BASE_DIR / "mvi" / "models"


def load_jsonl(path: Path) -> list[dict]:
    rows: list[dict] = []
    with path.open("r", encoding="utf-8") as fh:
        for line in fh:
            if line.strip():
                rows.append(json.loads(line))
    return rows


def build_pipeline(c_value: float) -> Pipeline:
    features = FeatureUnion(
        [
            ("word", TfidfVectorizer(ngram_range=(1, 2), sublinear_tf=True, lowercase=True)),
            ("char", TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), sublinear_tf=True, lowercase=True)),
        ]
    )
    clf = LogisticRegression(
        C=c_value,
        max_iter=2000,
        class_weight="balanced",
        random_state=42,
    )
    return Pipeline([("features", features), ("clf", clf)])


def main() -> None:
    train_rows = load_jsonl(DATA_DIR / "train.jsonl")
    val_rows = load_jsonl(DATA_DIR / "val.jsonl")

    x_train = [r["text"] for r in train_rows]
    y_train = [r["intent"] for r in train_rows]
    x_val = [r["text"] for r in val_rows]
    y_val = [r["intent"] for r in val_rows]

    # Verify zero train/val leakage
    overlap = set(t.lower() for t in x_train) & set(t.lower() for t in x_val)
    assert not overlap, f"Data leakage detected between train and val: {overlap}"

    best_c = 1.0
    best_val_f1 = -1.0
    best_model = None
    tuning_results = []

    t0 = time.time()
    for c_val in [0.5, 1.0, 2.0, 5.0, 10.0]:
        pipe = build_pipeline(c_val)
        pipe.fit(x_train, y_train)
        preds = pipe.predict(x_val)
        acc = accuracy_score(y_val, preds)
        macro_f1 = f1_score(y_val, preds, average="macro", zero_division=0)
        tuning_results.append({"C": c_val, "val_accuracy": round(acc, 4), "val_macro_f1": round(macro_f1, 4)})
        if macro_f1 > best_val_f1:
            best_val_f1 = macro_f1
            best_c = c_val
            best_model = pipe

    train_seconds = round(time.time() - t0, 3)
    assert best_model is not None

    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    model_path = MODEL_DIR / "intent_classifier.joblib"
    joblib.dump(best_model, model_path)

    meta = {
        "model_type": "FeatureUnion(word_1_2_tfidf, char_wb_3_5_tfidf) + LogisticRegression(class_weight=balanced)",
        "best_C": best_c,
        "val_macro_f1": round(best_val_f1, 4),
        "tuning_results": tuning_results,
        "train_samples": len(train_rows),
        "val_samples": len(val_rows),
        "classes": list(best_model.classes_),
        "train_duration_seconds": train_seconds,
        "artifact_size_bytes": model_path.stat().st_size,
    }
    (MODEL_DIR / "model_metadata.json").write_text(
        json.dumps(meta, indent=2), encoding="utf-8"
    )
    print("Training complete:", json.dumps(meta, indent=2))


if __name__ == "__main__":
    main()
