"""Tests for VIKRANT Phase 2 security hardening: 127.0.0.1 default, bounded rate limits."""

from __future__ import annotations

import base64
import io
from types import SimpleNamespace
from unittest.mock import MagicMock

from fastapi.testclient import TestClient
import numpy as np
import pytest
from scipy.io import wavfile

from mvi.api import _SlidingWindowRateLimiter, create_app
from mvi.config import ConfigurationError, MVIConfig, load_config
from mvi.medicare_client import MediCareClient
from mvi.stt import TranscriptionResult
from tests.test_api_and_integration import _make_mock_backend
from tests.test_security import TEST_SECRET, mint_test_jwt


class _FakeClock:
    def __init__(self, initial: float = 100.0) -> None:
        self.now = initial

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> float:
        self.now += seconds
        return self.now


def test_api_defaults_to_localhost_and_validates_host_port() -> None:
    cfg = MVIConfig()
    assert cfg.api_host == "127.0.0.1"
    assert cfg.api_port == 8000

    with pytest.raises(ConfigurationError):
        load_config({"MVI_API_HOST": "   "})
    with pytest.raises(ConfigurationError):
        load_config({"MVI_API_PORT": "70000"})


def test_rate_limiter_prunes_stale_subject_buckets() -> None:
    clock = _FakeClock(10.0)
    limiter = _SlidingWindowRateLimiter(max_requests=2, window_seconds=60.0, clock=clock)

    assert limiter.allow("subj-1") is True
    assert limiter.allow("subj-2") is True
    assert limiter.tracked_subjects() == 2

    clock.advance(61.0)
    assert limiter.allow("subj-3") is True
    assert limiter.tracked_subjects() == 1


def test_converse_and_transcribe_rate_limits_enforced() -> None:
    clock = _FakeClock(500.0)
    cfg = MVIConfig(
        jwt_secret=TEST_SECRET,
        converse_rate_limit_per_minute=2,
        transcribe_rate_limit_per_minute=1,
    )
    mc = MediCareClient(cfg, transport=_make_mock_backend())
    tok = mint_test_jwt(sub="pat-101", roles=["patient"], patient_id="pat-101")

    fake_stt = MagicMock()
    fake_stt.transcribe.return_value = TranscriptionResult(
        text="hello",
        language="en",
        language_probability=0.99,
        confidence=0.95,
        duration=0.5,
        device_used="cpu",
        compute_type_used="int8",
        segments_count=1,
    )

    buf = io.BytesIO()
    wavfile.write(buf, 16000, np.zeros(1600, dtype=np.int16))
    wav_b64 = base64.b64encode(buf.getvalue()).decode("ascii")

    app = create_app(cfg, medicare_client=mc, stt_service=fake_stt, clock=clock)
    with TestClient(app) as api:
        headers = {"Authorization": f"Bearer {tok}"}

        assert api.post("/api/v1/voice/converse", json={"text": "hello"}, headers=headers).status_code == 200
        assert api.post("/api/v1/voice/converse", json={"text": "hello"}, headers=headers).status_code == 200
        assert api.post("/api/v1/voice/converse", json={"text": "hello"}, headers=headers).status_code == 429

        assert api.post("/api/v1/voice/transcribe", json={"audio_base64": wav_b64}, headers=headers).status_code == 200
        assert api.post("/api/v1/voice/transcribe", json={"audio_base64": wav_b64}, headers=headers).status_code == 429
