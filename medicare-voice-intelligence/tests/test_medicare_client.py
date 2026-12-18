"""Unit tests for MediCareClient using httpx.MockTransport."""

from __future__ import annotations

import httpx
import pytest

from mvi.config import MVIConfig
from mvi.medicare_client import (
    MediCareAuthError,
    MediCareClient,
    MediCareConflictError,
    MediCareConnectionError,
    MediCareNotFoundError,
    MediCareValidationError,
)


@pytest.mark.anyio
async def test_medicare_client_patient_and_appointment_endpoints() -> None:
    captured_requests: list[tuple[str, str, dict]] = []
    seen_post_keys: dict[str, int] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured_requests.append((request.method, request.url.path, dict(request.headers)))
        if request.url.path == "/api/health":
            return httpx.Response(200, json={"success": True, "status": "ok", "database": "connected"})
        if request.url.path == "/api/patients/pat-1/lab-reports":
            return httpx.Response(200, json={"success": True, "data": [{"id": "lab-1"}]})
        if request.url.path == "/api/doctors":
            return httpx.Response(
                200,
                json={"success": True, "data": [{"id": "doc-1", "name": "Dr. Maya Lin", "specialty": "dermatology"}]},
            )
        if request.url.path == "/api/appointments" and request.method == "POST":
            if request.headers.get("Idempotency-Key") == "conflict-key":
                return httpx.Response(409, json={"success": False, "message": "Selected doctor slot is already booked."})
            if seen_post_keys.get("count", 0) > 0:
                return httpx.Response(200, json={"success": True, "idempotentReplay": True, "data": {"id": "APT-501", "status": "booked"}})
            seen_post_keys["count"] = seen_post_keys.get("count", 0) + 1
            return httpx.Response(201, json={"success": True, "idempotentReplay": False, "data": {"id": "APT-501", "status": "booked"}})
        if request.url.path == "/api/appointments/APT-501" and request.method == "DELETE":
            return httpx.Response(200, json={"success": True, "cancelled": True})
        if request.url.path == "/api/appointments/APT-501/reschedule" and request.method == "PATCH":
            return httpx.Response(200, json={"success": True, "data": {"id": "APT-501", "date": "friday"}})
        return httpx.Response(404, json={"success": False, "message": "Not found"})

    transport = httpx.MockTransport(handler)
    async with MediCareClient(MVIConfig(), transport=transport) as client:
        health = await client.health_check()
        assert health["status"] == "ok"

        labs = await client.get_patient_lab_reports("pat-1", "tok-123")
        assert len(labs["data"]) == 1

        docs = await client.find_doctors(token="tok-123", specialty="dermatology")
        assert docs["data"][0]["name"] == "Dr. Maya Lin"

        booked = await client.book_appointment(
            patient_id="pat-1",
            doctor_name="Dr. Maya Lin",
            specialty="dermatology",
            date="tomorrow",
            time="10 am",
            token="tok-123",
        )
        assert booked["data"]["id"] == "APT-501"

        # Identical legitimate retry returns 200 idempotentReplay with the existing booking
        replayed = await client.book_appointment(
            patient_id="pat-1",
            doctor_name="Dr. Maya Lin",
            specialty="dermatology",
            date="tomorrow",
            time="10 am",
            token="tok-123",
        )
        assert replayed["idempotentReplay"] is True
        assert replayed["data"]["id"] == "APT-501"

        # Genuine slot conflict from backend raises MediCareConflictError (409)
        with pytest.raises(MediCareConflictError, match="already booked"):
            await client.book_appointment(
                patient_id="pat-1",
                doctor_name="Dr. Maya Lin",
                specialty="dermatology",
                date="tomorrow",
                time="10 am",
                token="tok-123",
                idempotency_key="conflict-key",
            )

        resched = await client.reschedule_appointment(
            appointment_id="APT-501", new_date="friday", new_time="3 pm", token="tok-123"
        )
        assert resched["success"] is True

        cancelled = await client.cancel_appointment(appointment_id="APT-501", token="tok-123")
        assert cancelled["cancelled"] is True

    post_headers = [h for m, p, h in captured_requests if m == "POST" and p == "/api/appointments"][0]
    assert "idempotency-key" in post_headers


@pytest.mark.anyio
async def test_medicare_client_error_mapping() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/unauth":
            return httpx.Response(401, json={"message": "Expired"})
        if request.url.path == "/missing":
            return httpx.Response(404, json={"message": "No route"})
        if request.url.path == "/bad":
            return httpx.Response(200, content=b"not-json")
        if request.url.path == "/down":
            return httpx.Response(503, json={"message": "Service unavailable"})
        raise httpx.TimeoutException("Timed out")

    async with MediCareClient(MVIConfig(), transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(MediCareAuthError):
            await client._request("GET", "/unauth")
        with pytest.raises(MediCareNotFoundError):
            await client._request("GET", "/missing")
        with pytest.raises(MediCareValidationError):
            await client._request("GET", "/bad")
        with pytest.raises(MediCareConnectionError):
            await client._request("GET", "/down")
        with pytest.raises(MediCareConnectionError, match="timed out"):
            await client._request("GET", "/timeout")


@pytest.mark.anyio
async def test_medicare_client_structured_error_envelope_and_patient_filter() -> None:
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        if request.url.path == "/api/prescriptions":
            return httpx.Response(200, json={"success": True, "data": []})
        if request.url.path == "/api/patients/pat-1":
            return httpx.Response(
                403,
                json={
                    "success": False,
                    "error": {
                        "code": "FORBIDDEN",
                        "message": "Forbidden: cross-patient access denied.",
                    },
                },
            )
        return httpx.Response(404, json={"success": False, "message": "Not found"})

    async with MediCareClient(MVIConfig(), transport=httpx.MockTransport(handler)) as client:
        await client.list_prescriptions(token="tok-123", patient_id="pat-1")
        assert dict(captured[0].url.params) == {"patientId": "pat-1"}

        with pytest.raises(MediCareAuthError) as exc_info:
            await client.get_patient("pat-1", token="tok-123")
        assert "cross-patient access denied" in str(exc_info.value)
        assert "FORBIDDEN" in str(exc_info.value)
