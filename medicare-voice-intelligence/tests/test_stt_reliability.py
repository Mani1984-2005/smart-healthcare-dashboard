from __future__ import annotations

import base64
import concurrent.futures
import io
import threading
import time
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi.testclient import TestClient
from scipy.io import wavfile

from mvi.api import create_app
from mvi.config import MVIConfig
from mvi.medicare_client import MediCareClient
from mvi.stt import InvalidAudioError, STTError, STTService
from tests.test_api_and_integration import _make_mock_backend
from tests.test_security import TEST_SECRET, mint_test_jwt


def _make_wav_b64(duration_s: float = 0.2, sr: int = 16000) -> str:
    samples = np.zeros(int(duration_s * sr), dtype=np.int16)
    buf = io.BytesIO()
    wavfile.write(buf, sr, samples)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def test_invalid_audio_never_triggers_gpu_to_cpu_fallback(monkeypatch, tmp_path) -> None:
    calls: list[str] = []

    class FakeCudaModel:
        def transcribe(self, audio, **_kwargs):
            if isinstance(audio, np.ndarray) and float(audio[0]) == -99.0:
                raise ValueError("corrupted audio stream")
            seg = SimpleNamespace(text="Book cardiology", avg_logprob=-0.1, no_speech_prob=0.01)
            info = SimpleNamespace(language="en", language_probability=0.99, duration=1.0)
            return [seg], info

    def fake_whisper(_name, device, compute_type, local_files_only):
        calls.append(device)
        return FakeCudaModel()

    monkeypatch.setattr("mvi.stt.WhisperModel", fake_whisper)
    monkeypatch.setattr("mvi.stt.configure_cuda_dlls", lambda _p: [])

    service = STTService(MVIConfig(whisper_device="cuda", whisper_compute_type="float16"))
    service.load()
    assert service.device_used == "cuda"

    # 1. Missing file -> InvalidAudioError, stays on cuda
    with pytest.raises(InvalidAudioError):
        service.transcribe(tmp_path / "missing.wav")
    assert service.device_used == "cuda"

    # 2. Unsupported extension -> InvalidAudioError, stays on cuda
    bad_ext = tmp_path / "notes.txt"
    bad_ext.write_text("not audio", encoding="utf-8")
    with pytest.raises(InvalidAudioError):
        service.transcribe(bad_ext)
    assert service.device_used == "cuda"

    # 3. Empty file -> InvalidAudioError, stays on cuda
    empty_wav = tmp_path / "empty.wav"
    empty_wav.write_bytes(b"")
    with pytest.raises(InvalidAudioError):
        service.transcribe(empty_wav)
    assert service.device_used == "cuda"

    # 4. Empty array & NaN array -> InvalidAudioError, stays on cuda
    with pytest.raises(InvalidAudioError):
        service.transcribe(np.array([], dtype=np.float32))
    with pytest.raises(InvalidAudioError):
        service.transcribe(np.array([np.nan, 0.0], dtype=np.float32))
    assert service.device_used == "cuda"

    # 5. Corrupted stream (ValueError inside decode) -> InvalidAudioError, stays on cuda
    corrupt = np.ones(1600, dtype=np.float32)
    corrupt[0] = -99.0
    with pytest.raises(InvalidAudioError):
        service.transcribe(corrupt)
    assert service.device_used == "cuda"
    assert calls == ["cuda"]


def test_concurrent_gpu_runtime_failure_falls_back_once_safely(monkeypatch) -> None:
    cpu_loads = 0
    load_lock = threading.Lock()

    class FailingCudaModel:
        def transcribe(self, _audio, **_kwargs):
            raise RuntimeError("CUDA out of memory")

    class WorkingCpuModel:
        def transcribe(self, _audio, **_kwargs):
            seg = SimpleNamespace(text="Metformin 500 mg", avg_logprob=-0.1, no_speech_prob=0.01)
            info = SimpleNamespace(language="en", language_probability=0.98, duration=1.0)
            return [seg], info

    def fake_whisper(_name, device, compute_type, local_files_only):
        nonlocal cpu_loads
        if device == "cuda":
            return FailingCudaModel()
        with load_lock:
            cpu_loads += 1
        time.sleep(0.05)
        return WorkingCpuModel()

    monkeypatch.setattr("mvi.stt.WhisperModel", fake_whisper)
    monkeypatch.setattr("mvi.stt.configure_cuda_dlls", lambda _p: [])

    service = STTService(MVIConfig(whisper_device="cuda", whisper_compute_type="float16"))
    service.load()

    audio = np.ones(1600, dtype=np.float32)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
        results = list(ex.map(lambda _: service.transcribe(audio), range(4)))

    assert cpu_loads == 1
    assert service.device_used == "cpu"
    assert all(r.text == "Metformin 500 mg" and r.device_used == "cpu" for r in results)


def test_api_lifespan_preload_saturation_timeout_and_multilingual(monkeypatch) -> None:
    load_calls = 0
    gate = threading.Event()

    class SlowMockSTT:
        def __init__(self, config):
            self.config = config
            self.device_used = "cuda"
            self.mode = "fast"

        def load(self):
            nonlocal load_calls
            load_calls += 1

        def transcribe(self, _audio):
            if self.mode == "slow":
                gate.wait(timeout=2.0)
            return SimpleNamespace(
                text="Metformin 500 mg prescribed",
                language="hi",
                language_probability=0.95,
                confidence=0.88,
                duration=1.2,
                device_used="cuda",
            )

    monkeypatch.setattr("mvi.api.STTService", SlowMockSTT)

    cfg = MVIConfig(
        auth_enabled=True,
        jwt_secret=TEST_SECRET,
        environment="development",
        stt_preload_on_startup=True,
        stt_max_concurrent=1,
        stt_timeout_seconds=0.15,
    )
    token = mint_test_jwt(sub="pat-101", roles=["patient"], patient_id="pat-101")
    headers = {"Authorization": f"Bearer {token}"}
    client_mock = MediCareClient(cfg, transport=_make_mock_backend(backend_up=True))
    app = create_app(config=cfg, medicare_client=client_mock)
    wav_b64 = _make_wav_b64()

    with TestClient(app) as client:
        # Preload ran during lifespan
        assert load_calls == 1

        # 1. Normal request succeeds & preserves multilingual/clinical contract
        r_ok = client.post("/api/v1/voice/transcribe", json={"audio_base64": wav_b64}, headers=headers)
        assert r_ok.status_code == 200
        body = r_ok.json()
        assert body["text"] == "Metformin 500 mg prescribed"
        assert body["language"] == "hi"
        assert body["device_used"] == "cuda"

        # 2. Slow inference triggers 504 timeout and holds permit until worker completes
        app.state.stt_service.mode = "slow"
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as ex:
            f1 = ex.submit(client.post, "/api/v1/voice/transcribe", json={"audio_base64": wav_b64}, headers=headers)
            time.sleep(0.06)
            f2 = ex.submit(client.post, "/api/v1/voice/transcribe", json={"audio_base64": wav_b64}, headers=headers)
            res2 = f2.result()
            assert res2.status_code == 503  # saturated while worker holds semaphore
            assert res2.headers.get("retry-after") == "1"
            res1 = f1.result()
            assert res1.status_code == 504
            gate.set()
