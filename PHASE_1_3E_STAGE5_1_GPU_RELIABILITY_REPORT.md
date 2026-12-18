# MediCare Pro — Phase 1.3E Stage 5.1 GPU Reliability & Hardware Comparison

**Hardware:** NVIDIA GeForce RTX 4060 Laptop GPU (`8,187.5 MiB` VRAM), Intel Core i7-13650HX, 23.7 GB RAM, Windows 11.  
**Model:** `small`, `cuda`, `float16`, `beam_size=5`, `vad_filter=True` (unchanged from Stage 5).

---

## Before (Stage 5) vs After (Stage 5.1) Comparison

| Metric | Stage 5 Baseline | Stage 5.1 Validated | Notes |
|---|---:|---:|---|
| `STTService.load()` | 1,923.5 ms | **1,427.6 ms** | Cached weights on RTX 4060 |
| Cold `transcribe()` (3.97 s audio) | 1,799.9 ms (`0.4535` RTF) | **759.3 ms** (`0.1913` RTF) | Warm CUDA context |
| Warm `transcribe()` (`WARM_0..2`) | 253.3 – 306.8 ms (`0.0442–0.0638` RTF) | **245.3 – 283.2 ms** (`0.0437–0.0618` RTF) | Identical semantic/medical accuracy |
| VRAM / RSS Footprint | 955.0 MiB / 1,162.1 MiB | **940.0 MiB** / **695.6 MiB** | Well under 4,096 MiB limit |
| Concurrency (`N=5` simultaneous) | 1,146.2 ms (`4.36 req/s`, `0` fails) | **1,107.9 ms** (`4.51 req/s`, `0` fails) | Thread-safe concurrent CTranslate2 |
| Invalid Audio (`nonexistent.wav`) | **Downgraded `cuda` → `cpu`** | **Raised `InvalidAudioError`, stayed on `cuda`** | Subsequent CUDA `transcribe()` succeeded |
