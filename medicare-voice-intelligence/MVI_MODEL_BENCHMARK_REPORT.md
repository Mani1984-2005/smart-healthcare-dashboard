# MediCare Pro Voice Intelligence — Model Benchmark Report

**Date:** December 9, 2026  
**Evaluation Script:** `scripts/evaluate_models.py`  
**Raw Results:** `data/benchmark_results.json`

## 1. Held-Out NLU & Entity Benchmark (`data/test.jsonl`, 191 unseen samples)

| Metric | Initial Pre-Fix Hybrid (`task-383`) | Final Upgraded NLU (`task-410`) |
|---|---:|---:|
| **Intent Accuracy** | 91.10% | **97.91%** |
| **Macro Precision** | 73.79% | **86.15%** |
| **Macro Recall** | 80.05% | **92.14%** |
| **Macro F1** | 74.24% | **87.10%** |
| **Weighted F1** | 91.86% | **98.33%** |
| **Entity Extraction Accuracy (180 samples)** | 98.33% | **98.89%** |
| **Date/Time Extraction Accuracy (278 slots)** | 98.92% | **99.64%** |
| **Latency (Rules / Hybrid ML)** | 0.186 ms / 0.792 ms | **0.187 ms / 0.667 ms** |

## 2. Whisper STT Benchmark (`english_accuracy_test.wav`, 20.0s, RTX 4060 Laptop GPU)

| Configuration | Device / Type | Load (s) | Infer (s) | Lang (Prob) | Confidence | WER |
|---|---|---:|---:|---|---:|---:|
| **`small.en` (English-only)** | `cuda / float16` | 1.348 | 0.837 | `en` (1.000) | 0.3849 | **0.0345** |
| **`small` (no prompt, `condition_on_prev=False`)** | `cuda / float16` | 0.689 | **0.656** | `en` (0.620) | 0.5395 | 0.4483 |
| **`small` (medical prompt + preproc)** | `cuda / float16` | 0.860 | 0.760 | `en` (0.621) | **0.5505** | 0.5517 |
| **`small` CPU fallback** | `cpu / int8` | 1.296 | 5.473 | `en` (0.563) | 0.5492 | 0.3793 |

**Key Engineering Finding:** On this hardware and audio sample, `small.en` achieves **3.45% WER** (96.55% word accuracy), vastly outperforming multilingual `small` on English speech; adding `condition_on_previous_text=False` cut `small` GPU inference time from `2.168s` to `0.656s–0.760s`. Use `small.en` for English-only deployments and `small` when Hindi/Kannada auto-detection is required.
