"""FastAPI service, RBAC/auth, and multi-turn MediCare Pro integration tests."""

from __future__ import annotations

import base64
import io
from types import SimpleNamespace
from unittest.mock import MagicMock

import httpx
import numpy as np
from fastapi.testclient import TestClient
from scipy.io import wavfile

from mvi.api import create_app
from mvi.config import MVIConfig
from mvi.medicare_client import MediCareClient
from mvi.stt import TranscriptionResult
from tests.test_security import TEST_SECRET, mint_test_jwt


def _make_mock_backend(
    *,
    backend_up: bool = True,
    appointments_supported: bool = True,
) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        if not backend_up:
            raise httpx.ConnectError("Connection refused", request=request)
        if request.url.path == "/api/health":
            return httpx.Response(200, json={"success": True, "status": "ok", "database": "connected"})
        if not appointments_supported and request.url.path.startswith(("/api/appointments", "/api/doctors")):
            return httpx.Response(404, json={"success": False, "message": "Route not implemented"})
        if request.url.path == "/api/appointments/availability":
            return httpx.Response(
                200,
                json={
                    "success": True,
                    "data": [
                        {"id": "doc-12", "name": "Dr. Maya Lin", "specialty": "dermatology", "slots": ["10:00 AM", "02:00 PM"]},
                    ],
                },
            )
        if request.url.path == "/api/appointments" and request.method == "POST":
            return httpx.Response(201, json={"success": True, "data": {"id": "APT-9001", "status": "confirmed"}})
        if request.url.path == "/api/appointments" and request.method == "GET":
            return httpx.Response(
                200,
                json={"success": True, "data": [{"id": "APT-9001", "doctorName": "Dr. Maya Lin", "date": "tomorrow", "time": "10 am"}]},
            )
        if request.url.path == "/api/appointments/APT-9001" and request.method == "DELETE":
            return httpx.Response(200, json={"success": True, "cancelled": True})
        if request.url.path == "/api/appointments/APT-9001/reschedule" and request.method == "PATCH":
            return httpx.Response(200, json={"success": True, "data": {"id": "APT-9001", "date": "friday", "time": "3 pm"}})
        if request.url.path == "/api/patients/pat-101/lab-reports":
            return httpx.Response(200, json={"success": True, "data": [{"id": "lab-1"}, {"id": "lab-2"}]})
        return httpx.Response(404, json={"success": False, "message": "Not found"})

    return httpx.MockTransport(handler)


def test_health_and_readiness_endpoints() -> None:
    cfg = MVIConfig(jwt_secret=TEST_SECRET)
    client_up = MediCareClient(cfg, transport=_make_mock_backend(backend_up=True))
    with TestClient(create_app(cfg, medicare_client=client_up)) as api:
        assert api.get("/health").status_code == 200
        ready = api.get("/ready")
        assert ready.status_code == 200
        assert ready.json()["status"] == "ready"

    client_down = MediCareClient(cfg, transport=_make_mock_backend(backend_up=False))
    with TestClient(create_app(cfg, medicare_client=client_down)) as api:
        assert api.get("/ready").status_code == 503


def test_auth_and_patient_authorization_enforced() -> None:
    cfg = MVIConfig(jwt_secret=TEST_SECRET)
    mc = MediCareClient(cfg, transport=_make_mock_backend())
    patient_tok = mint_test_jwt(sub="pat-101", roles=["patient"], patient_id="pat-101")
    expired_tok = mint_test_jwt(sub="pat-101", exp_offset=-10)

    with TestClient(create_app(cfg, medicare_client=mc)) as api:
        assert api.post("/api/v1/voice/converse", json={"text": "hello"}).status_code == 401
        assert (
            api.post(
                "/api/v1/voice/converse",
                json={"text": "hello"},
                headers={"Authorization": f"Bearer {expired_tok}"},
            ).status_code
            == 401
        )
        # Cross-patient access in payload rejected with 403
        cross = api.post(
            "/api/v1/voice/converse",
            json={"text": "show my lab results", "patient_id": "pat-999"},
            headers={"Authorization": f"Bearer {patient_tok}"},
        )
        assert cross.status_code == 403

        # Cross-patient ID spoken in voice transcript rejected with forbidden
        spoken_cross = api.post(
            "/api/v1/voice/converse",
            json={"text": "show lab results for patient pat-999"},
            headers={"Authorization": f"Bearer {patient_tok}"},
        )
        assert spoken_cross.status_code == 200
        assert spoken_cross.json()["intent"] == "forbidden"


def test_full_multi_turn_appointment_booking_with_real_backend_contract() -> None:
    cfg = MVIConfig(jwt_secret=TEST_SECRET)
    mc = MediCareClient(cfg, transport=_make_mock_backend(appointments_supported=True))
    tok = mint_test_jwt(sub="pat-101", roles=["patient"], patient_id="pat-101")
    headers = {"Authorization": f"Bearer {tok}"}

    with TestClient(create_app(cfg, medicare_client=mc)) as api:
        r1 = api.post(
            "/api/v1/voice/converse",
            json={"text": "I want to book an appointment with a dermatologist", "session_id": "s1"},
            headers=headers,
        ).json()
        assert "date" in r1["response"].lower()

        r2 = api.post(
            "/api/v1/voice/converse",
            json={"text": "tomorrow", "session_id": "s1"},
            headers=headers,
        ).json()
        assert "Dr. Maya Lin" in r2["response"]

        r3 = api.post(
            "/api/v1/voice/converse",
            json={"text": "Dr. Maya Lin at 10 am", "session_id": "s1"},
            headers=headers,
        ).json()
        assert r3["awaiting_confirmation"] is True

        r4 = api.post(
            "/api/v1/voice/converse",
            json={"text": "yes, confirm", "session_id": "s1"},
            headers=headers,
        ).json()
        assert r4["action_ready"] is True
        assert "successfully booked" in r4["response"].lower()
        assert "APT-9001" in r4["response"]

        # Patient lab query
        labs = api.post(
            "/api/v1/voice/converse",
            json={"text": "show my lab results", "session_id": "s2"},
            headers=headers,
        ).json()
        assert labs["intent"] == "patient_queries"
        assert "2 lab report" in labs["response"]

        # Reschedule & cancel
        resched1 = api.post(
            "/api/v1/voice/converse",
            json={"text": "reschedule appointment APT-9001 to friday at 3 pm", "session_id": "s3"},
            headers=headers,
        ).json()
        assert resched1["awaiting_confirmation"] is True
        resched2 = api.post(
            "/api/v1/voice/converse",
            json={"text": "yes", "session_id": "s3"},
            headers=headers,
        ).json()
        assert "rescheduled" in resched2["response"].lower()

        cancel1 = api.post(
            "/api/v1/voice/converse",
            json={"text": "cancel appointment APT-9001", "session_id": "s4"},
            headers=headers,
        ).json()
        assert cancel1["awaiting_confirmation"] is True
        cancel2 = api.post(
            "/api/v1/voice/converse",
            json={"text": "yes", "session_id": "s4"},
            headers=headers,
        ).json()
        assert "cancelled" in cancel2["response"].lower()

        assert api.delete("/api/v1/voice/sessions/s2", headers=headers).json()["deleted"] is True


def test_backend_404_and_downtime_never_fabricate_confirmation() -> None:
    cfg = MVIConfig(jwt_secret=TEST_SECRET)
    mc = MediCareClient(cfg, transport=_make_mock_backend(appointments_supported=False))
    tok = mint_test_jwt(sub="pat-101", roles=["patient"], patient_id="pat-101")
    headers = {"Authorization": f"Bearer {tok}"}

    with TestClient(create_app(cfg, medicare_client=mc)) as api:
        r1 = api.post(
            "/api/v1/voice/converse",
            json={"text": "book an appointment with a dermatologist tomorrow at 10 am", "session_id": "s5"},
            headers=headers,
        ).json()
        assert r1["awaiting_confirmation"] is True

        r2 = api.post(
            "/api/v1/voice/converse",
            json={"text": "yes", "session_id": "s5"},
            headers=headers,
        ).json()
        assert "unavailable" in r2["response"].lower()
        assert "successfully booked" not in r2["response"].lower()


def test_transcribe_endpoint_accepts_wav_and_returns_metadata() -> None:
    cfg = MVIConfig(jwt_secret=TEST_SECRET)
    mc = MediCareClient(cfg, transport=_make_mock_backend())
    mock_stt = MagicMock()
    mock_stt.transcribe.return_value = TranscriptionResult(
        text="Check my lab results",
        language="en",
        language_probability=0.98,
        confidence=0.91,
        duration=1.2,
        device_used="cuda",
        compute_type_used="float16",
        segments_count=1,
    )
    tok = mint_test_jwt(sub="pat-101", roles=["patient"], patient_id="pat-101")

    buf = io.BytesIO()
    wavfile.write(buf, 16000, np.zeros(1600, dtype=np.int16))
    b64_wav = base64.b64encode(buf.getvalue()).decode("ascii")

    with TestClient(create_app(cfg, medicare_client=mc, stt_service=mock_stt)) as api:
        resp = api.post(
            "/api/v1/voice/transcribe",
            json={"audio_base64": b64_wav},
            headers={"Authorization": f"Bearer {tok}"},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["text"] == "Check my lab results"
        assert body["language"] == "en"
