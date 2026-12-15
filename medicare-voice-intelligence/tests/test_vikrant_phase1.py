"""Targeted tests for VIKRANT Phase 1: offline WAV synthesis, /speak, CORS, and session TTL."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import io
import logging
import sys

from fastapi.testclient import TestClient
import pytest
from scipy.io import wavfile

from mvi.api import SessionStore, create_app
from mvi.config import ConfigurationError, MVIConfig, load_config
from mvi.medicare_client import MediCareClient
from mvi.tts import NullTTSEngine, TTSError, synthesize_wav_bytes
from tests.test_api_and_integration import _make_mock_backend
from tests.test_security import TEST_SECRET, mint_test_jwt


class _FakeClock:
    def __init__(self, initial: float = 1000.0) -> None:
        self.now = initial

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> float:
        self.now += seconds
        return self.now


def test_synthesize_wav_bytes_null_engine_and_validation() -> None:
    wav_bytes = synthesize_wav_bytes("Hello from VIKRANT.", engine=NullTTSEngine())
    assert wav_bytes[:4] == b"RIFF"
    assert wav_bytes[8:12] == b"WAVE"
    sr, data = wavfile.read(io.BytesIO(wav_bytes))
    assert sr == 16000
    assert data.size > 0

    with pytest.raises(TTSError):
        synthesize_wav_bytes("   ", engine=NullTTSEngine())
    with pytest.raises(TTSError):
        synthesize_wav_bytes("hello", rate=99, engine=NullTTSEngine())


@pytest.mark.skipif(sys.platform != "win32", reason="Windows SAPI TTS requires Windows")
def test_windows_sapi_synthesize_wav_bytes_real() -> None:
    wav_bytes = synthesize_wav_bytes("MediCare assistant ready.")
    assert wav_bytes[:4] == b"RIFF"
    assert wav_bytes[8:12] == b"WAVE"
    sr, data = wavfile.read(io.BytesIO(wav_bytes))
    assert sr > 0
    assert data.size > 100


def test_speak_endpoint_valid_wav_and_auth_required() -> None:
    cfg = MVIConfig(jwt_secret=TEST_SECRET)
    mc = MediCareClient(cfg, transport=_make_mock_backend())
    tok = mint_test_jwt(sub="pat-101", roles=["patient"], patient_id="pat-101")

    app = create_app(
        cfg,
        medicare_client=mc,
        tts_synthesizer=lambda text, **_kw: synthesize_wav_bytes(text, engine=NullTTSEngine()),
    )
    with TestClient(app) as api:
        unauth = api.post("/api/v1/voice/speak", json={"text": "Hello"})
        assert unauth.status_code == 401

        res = api.post(
            "/api/v1/voice/speak",
            json={"text": "Your appointment is confirmed."},
            headers={"Authorization": f"Bearer {tok}"},
        )
        assert res.status_code == 200
        assert res.headers["content-type"].startswith("audio/wav")
        assert res.content[:4] == b"RIFF"
        assert res.content[8:12] == b"WAVE"


def test_speak_endpoint_rejects_empty_and_oversized_text() -> None:
    cfg = MVIConfig(jwt_secret=TEST_SECRET)
    mc = MediCareClient(cfg, transport=_make_mock_backend())
    tok = mint_test_jwt(sub="pat-101", roles=["patient"], patient_id="pat-101")

    app = create_app(
        cfg,
        medicare_client=mc,
        tts_synthesizer=lambda text, **_kw: synthesize_wav_bytes(text, engine=NullTTSEngine()),
    )
    with TestClient(app) as api:
        headers = {"Authorization": f"Bearer {tok}"}
        assert api.post("/api/v1/voice/speak", json={"text": ""}, headers=headers).status_code == 422
        assert api.post("/api/v1/voice/speak", json={"text": "   "}, headers=headers).status_code == 422
        assert api.post("/api/v1/voice/speak", json={"text": "a" * 1001}, headers=headers).status_code == 422


def test_speak_endpoint_handles_tts_failure_safely_and_phi_free(caplog) -> None:
    cfg = MVIConfig(jwt_secret=TEST_SECRET)
    mc = MediCareClient(cfg, transport=_make_mock_backend())
    tok = mint_test_jwt(sub="pat-101", roles=["patient"], patient_id="pat-101")

    def _boom(_text: str, **_kw) -> bytes:
        raise TTSError("internal COM path C:\\secret\\voice.dll failed")

    app = create_app(cfg, medicare_client=mc, tts_synthesizer=_boom)
    with caplog.at_level(logging.WARNING):
        with TestClient(app) as api:
            secret_phrase = "Secret patient diagnostic text 9876543210"
            res = api.post(
                "/api/v1/voice/speak",
                json={"text": secret_phrase},
                headers={"Authorization": f"Bearer {tok}"},
            )
            assert res.status_code == 503
            detail = res.json()["detail"]
            assert "C:\\secret" not in detail
            assert secret_phrase not in detail
            assert secret_phrase not in caplog.text


def test_speak_endpoint_rate_limit_enforced() -> None:
    clock = _FakeClock(500.0)
    cfg = MVIConfig(jwt_secret=TEST_SECRET, speak_rate_limit_per_minute=2)
    mc = MediCareClient(cfg, transport=_make_mock_backend())
    tok = mint_test_jwt(sub="pat-101", roles=["patient"], patient_id="pat-101")

    app = create_app(
        cfg,
        medicare_client=mc,
        tts_synthesizer=lambda text, **_kw: synthesize_wav_bytes(text, engine=NullTTSEngine()),
        clock=clock,
    )
    with TestClient(app) as api:
        headers = {"Authorization": f"Bearer {tok}"}
        assert api.post("/api/v1/voice/speak", json={"text": "One"}, headers=headers).status_code == 200
        assert api.post("/api/v1/voice/speak", json={"text": "Two"}, headers=headers).status_code == 200
        assert api.post("/api/v1/voice/speak", json={"text": "Three"}, headers=headers).status_code == 429
        clock.advance(61.0)
        assert api.post("/api/v1/voice/speak", json={"text": "Four"}, headers=headers).status_code == 200


def test_cors_allow_and_deny_and_wildcard_rejected() -> None:
    with pytest.raises(ConfigurationError):
        load_config({"MVI_CORS_ORIGINS": "*"})

    cfg = load_config(
        {
            "MVI_JWT_SECRET": TEST_SECRET,
            "MVI_CORS_ORIGINS": "http://localhost:3000,http://127.0.0.1:5173",
        }
    )
    mc = MediCareClient(cfg, transport=_make_mock_backend())
    with TestClient(create_app(cfg, medicare_client=mc)) as api:
        allowed = api.options(
            "/api/v1/voice/speak",
            headers={
                "Origin": "http://localhost:3000",
                "Access-Control-Request-Method": "POST",
            },
        )
        assert allowed.headers.get("access-control-allow-origin") == "http://localhost:3000"
        assert allowed.headers.get("access-control-allow-credentials") == "true"

        denied = api.options(
            "/api/v1/voice/speak",
            headers={
                "Origin": "https://untrusted.example.com",
                "Access-Control-Request-Method": "POST",
            },
        )
        assert "access-control-allow-origin" not in denied.headers


def test_session_idle_ttl_expiration_and_active_retention() -> None:
    clock = _FakeClock(100.0)
    cfg = MVIConfig(jwt_secret=TEST_SECRET, session_idle_ttl_seconds=60.0)
    mc = MediCareClient(cfg, transport=_make_mock_backend())
    tok = mint_test_jwt(sub="pat-101", roles=["patient"], patient_id="pat-101")

    app = create_app(cfg, medicare_client=mc, clock=clock)
    with TestClient(app) as api:
        headers = {"Authorization": f"Bearer {tok}"}

        # Start booking flow
        r1 = api.post(
            "/api/v1/voice/converse",
            json={"text": "book an appointment", "session_id": "sess-ttl"},
            headers=headers,
        )
        assert r1.status_code == 200
        assert r1.json()["intent"] == "book_appointment"

        # Advance 40s (< 60s TTL) and send next turn -> refreshes last_active
        clock.advance(40.0)
        r2 = api.post(
            "/api/v1/voice/converse",
            json={"text": "dermatology", "session_id": "sess-ttl"},
            headers=headers,
        )
        assert r2.status_code == 200
        assert r2.json()["entities"].get("specialty") == "dermatology"

        # Advance another 40s (total 80s since start, 40s since r2) -> still active!
        clock.advance(40.0)
        assert app.state.session_store.contains("pat-101", "sess-ttl") is True

        # Advance 65s with no activity -> expired and evicted
        clock.advance(65.0)
        assert app.state.session_store.contains("pat-101", "sess-ttl") is False
        assert app.state.session_store.active_count() == 0


def test_session_store_concurrent_access() -> None:
    clock = _FakeClock(0.0)
    store = SessionStore(ttl_seconds=300.0, clock=clock)

    def _worker(idx: int) -> str:
        sid = f"sess-{idx % 5}"
        mgr = store.get_or_create("pat-concurrent", sid)
        assert mgr is not None
        return sid

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(_worker, range(40)))

    assert len(results) == 40
    assert store.active_count() == 5
