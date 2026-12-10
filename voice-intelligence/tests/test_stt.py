"""Unit tests for mvi.stt (multilingual detection, confidence, GPU->CPU fallback)."""

from __future__ import annotations

from types import SimpleNamespace

import numpy as np

from mvi.config import MVIConfig
from mvi.stt import STTService, configure_cuda_dlls, find_cached_whisper_models


def test_configure_cuda_dlls_discovers_cublas_and_cuda_runtime() -> None:
    configured = configure_cuda_dlls(MVIConfig().venv_dir)
    names = {p.parent.name + "/" + p.name for p in configured}
    assert "cublas/bin" in names
    assert "cuda_runtime/bin" in names


def test_find_cached_whisper_models_reads_hf_layout(tmp_path) -> None:
    (tmp_path / "models--Systran--faster-whisper-small").mkdir()
    (tmp_path / "models--Systran--faster-whisper-small.en").mkdir()
    (tmp_path / "models--Other--unrelated").mkdir()

    found = find_cached_whisper_models(tmp_path)
    assert found == ["small", "small.en"]


def test_stt_falls_back_to_cpu_when_cuda_init_fails(monkeypatch) -> None:
    calls: list[tuple[str, str]] = []

    class FakeModel:
        def transcribe(self, _audio, **_kwargs):
            seg = SimpleNamespace(text="Bonjour docteur", avg_logprob=-0.2, no_speech_prob=0.05)
            info = SimpleNamespace(language="fr", language_probability=0.97, duration=1.5)
            return [seg], info

    def fake_whisper(model_name, device, compute_type, local_files_only):
        calls.append((device, compute_type))
        if device == "cuda":
            raise RuntimeError("CUDA driver version is insufficient")
        return FakeModel()

    monkeypatch.setattr("mvi.stt.WhisperModel", fake_whisper)
    monkeypatch.setattr("mvi.stt.configure_cuda_dlls", lambda _p: [])

    service = STTService(MVIConfig(whisper_device="cuda", whisper_compute_type="float16"))
    result = service.transcribe(np.ones(16000, dtype=np.float32))

    assert calls == [("cuda", "float16"), ("cpu", "int8")]
    assert result.text == "Bonjour docteur"
    assert result.language == "fr"
    assert result.language_probability == 0.97
    assert 0.7 <= result.confidence <= 1.0
    assert result.device_used == "cpu"
    assert result.compute_type_used == "int8"


def test_stt_falls_back_to_cpu_when_cuda_inference_fails(monkeypatch) -> None:
    class FailingCudaModel:
        def transcribe(self, _audio, **_kwargs):
            raise RuntimeError("Library cublas64_12.dll is not found")

    class WorkingCpuModel:
        def transcribe(self, _audio, **_kwargs):
            seg = SimpleNamespace(text="Book an appointment", avg_logprob=-0.1, no_speech_prob=0.01)
            info = SimpleNamespace(language="en", language_probability=0.99, duration=2.0)
            return [seg], info

    def fake_whisper(model_name, device, compute_type, local_files_only):
        return FailingCudaModel() if device == "cuda" else WorkingCpuModel()

    monkeypatch.setattr("mvi.stt.WhisperModel", fake_whisper)
    monkeypatch.setattr("mvi.stt.configure_cuda_dlls", lambda _p: [])

    service = STTService(MVIConfig(whisper_device="cuda", whisper_compute_type="float16"))
    service.load()
    assert service.device_used == "cuda"

    result = service.transcribe(np.ones(16000, dtype=np.float32))
    assert result.device_used == "cpu"
    assert result.text == "Book an appointment"
    assert result.language == "en"
