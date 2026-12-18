"""Async HTTP client for MediCare Pro Express/PostgreSQL backend integration."""

from __future__ import annotations

import hashlib
import json
import uuid
from typing import Any

import httpx

from mvi.config import MVIConfig
from mvi.intent_engine import normalize_appointment_time
from mvi.security import get_phi_safe_logger


logger = get_phi_safe_logger(__name__)


class MediCareBackendError(RuntimeError):
    """Base error raised for MediCare Pro backend failures."""

    def __init__(self, message: str, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


class MediCareConnectionError(MediCareBackendError):
    """Raised when MediCare Pro is unreachable, times out, or returns 5xx."""


class MediCareAuthError(MediCareBackendError):
    """Raised on 401 Unauthorized or 403 Forbidden from MediCare Pro."""


class MediCareConflictError(MediCareBackendError):
    """Raised on 409 Conflict (duplicate booking or unavailable slot)."""


class MediCareNotFoundError(MediCareBackendError):
    """Raised on 404 Not Found (missing record or unimplemented route)."""


class MediCareValidationError(MediCareBackendError):
    """Raised on 400/422 validation errors or malformed backend responses."""


class MediCareClient:
    """Async HTTP client communicating with the MediCare Pro REST API."""

    def __init__(
        self,
        config: MVIConfig,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.config = config
        self._client = httpx.AsyncClient(
            base_url=config.medicare_base_url,
            timeout=httpx.Timeout(config.medicare_timeout_seconds),
            transport=transport,
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    async def __aenter__(self) -> "MediCareClient":
        return self

    async def __aexit__(self, *_args: Any) -> None:
        await self.aclose()

    def _auth_headers(
        self, token: str | None, extra: dict[str, str] | None = None
    ) -> dict[str, str]:
        headers = {"Accept": "application/json", "Content-Type": "application/json"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        if extra:
            headers.update(extra)
        return headers

    async def _request(
        self,
        method: str,
        path: str,
        *,
        token: str | None = None,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        clean_params = (
            {k: v for k, v in params.items() if v is not None} if params else None
        )
        try:
            response = await self._client.request(
                method=method,
                url=path,
                headers=self._auth_headers(token, extra_headers),
                params=clean_params,
                json=json_body,
            )
        except httpx.TimeoutException as exc:
            logger.warning("MediCare Pro request timed out: %s %s", method, path)
            raise MediCareConnectionError(
                "MediCare Pro backend request timed out."
            ) from exc
        except httpx.RequestError as exc:
            logger.warning("MediCare Pro connection error: %s %s", method, path)
            raise MediCareConnectionError(
                "MediCare Pro backend is currently unreachable."
            ) from exc

        try:
            payload = response.json()
        except (ValueError, json.JSONDecodeError) as exc:
            if response.status_code >= 500:
                raise MediCareConnectionError(
                    f"MediCare Pro returned server error {response.status_code}.",
                    status_code=response.status_code,
                ) from exc
            raise MediCareValidationError(
                f"Invalid JSON response from MediCare Pro (status {response.status_code}).",
                status_code=response.status_code,
            ) from exc

        if not isinstance(payload, dict):
            raise MediCareValidationError(
                "Unexpected response format from MediCare Pro.",
                status_code=response.status_code,
            )

        if response.is_success:
            return payload

        err_msg = self._extract_error_message(payload, response.status_code)
        if response.status_code in (401, 403):
            raise MediCareAuthError(err_msg, status_code=response.status_code)
        if response.status_code == 404:
            raise MediCareNotFoundError(err_msg, status_code=404)
        if response.status_code == 409:
            raise MediCareConflictError(err_msg, status_code=409)
        if response.status_code in (400, 422):
            raise MediCareValidationError(err_msg, status_code=response.status_code)
        if response.status_code >= 500:
            raise MediCareConnectionError(err_msg, status_code=response.status_code)

        raise MediCareBackendError(err_msg, status_code=response.status_code)

    @staticmethod
    def _extract_error_message(payload: dict[str, Any], status_code: int) -> str:
        """Extract a human-readable message from both flat and structured error envelopes."""
        error = payload.get("error")
        if isinstance(error, dict):
            message = error.get("message")
            code = error.get("code")
            if message and code:
                return f"{message} ({code})"
            if message:
                return str(message)
            if code:
                return f"Backend error ({status_code}): {code}"
        elif error:
            return str(error)
        if payload.get("message"):
            return str(payload["message"])
        return f"Backend error ({status_code})"

    # ------------------------------------------------------------------
    # Verified existing MediCare Pro endpoints
    # ------------------------------------------------------------------
    async def health_check(self) -> dict[str, Any]:
        return await self._request("GET", "/api/health")

    async def get_current_user(self, token: str) -> dict[str, Any]:
        return await self._request("GET", "/api/auth/me", token=token)

    async def get_patient(self, patient_id: str, token: str) -> dict[str, Any]:
        return await self._request("GET", f"/api/patients/{patient_id}", token=token)

    async def get_patient_lab_reports(
        self, patient_id: str, token: str
    ) -> dict[str, Any]:
        return await self._request(
            "GET", f"/api/patients/{patient_id}/lab-reports", token=token
        )

    async def get_patient_invoices(
        self, patient_id: str, token: str
    ) -> dict[str, Any]:
        return await self._request(
            "GET", f"/api/patients/{patient_id}/invoices", token=token
        )

    async def get_patient_timeline(
        self, patient_id: str, token: str
    ) -> dict[str, Any]:
        return await self._request(
            "GET", f"/api/patients/{patient_id}/timeline", token=token
        )

    async def list_prescriptions(
        self, token: str, patient_id: str | None = None
    ) -> dict[str, Any]:
        return await self._request(
            "GET",
            "/api/prescriptions",
            token=token,
            params={"patientId": patient_id},
        )

    async def search_records(
        self, token: str, query: str | None = None, doctor_name: str | None = None
    ) -> dict[str, Any]:
        return await self._request(
            "GET",
            "/api/search",
            token=token,
            params={"q": query, "doctorName": doctor_name},
        )

    # ------------------------------------------------------------------
    # Appointment & Doctor Directory endpoints (configurable paths)
    # ------------------------------------------------------------------
    async def find_doctors(
        self,
        *,
        token: str,
        specialty: str | None = None,
        doctor_name: str | None = None,
    ) -> dict[str, Any]:
        return await self._request(
            "GET",
            self.config.medicare_doctors_path,
            token=token,
            params={"specialty": specialty, "name": doctor_name},
        )

    async def search_specialties(self, *, token: str) -> dict[str, Any]:
        return await self._request(
            "GET",
            f"{self.config.medicare_doctors_path.rstrip('/')}/specialties",
            token=token,
        )

    async def check_availability(
        self,
        *,
        token: str,
        specialty: str | None = None,
        doctor_id: str | None = None,
        date: str | None = None,
    ) -> dict[str, Any]:
        return await self._request(
            "GET",
            self.config.medicare_availability_path,
            token=token,
            params={"specialty": specialty, "doctorId": doctor_id, "date": date},
        )

    @staticmethod
    def build_booking_idempotency_key(
        patient_id: str,
        doctor_id: str | None,
        specialty: str | None,
        date: str,
        time: str,
    ) -> str:
        canonical_time = normalize_appointment_time(time)
        raw = f"{patient_id}|{doctor_id or ''}|{specialty or ''}|{date}|{canonical_time}"
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]

    async def book_appointment(
        self,
        *,
        patient_id: str,
        date: str,
        time: str,
        token: str,
        doctor_id: str | None = None,
        doctor_name: str | None = None,
        specialty: str | None = None,
        reason: str | None = None,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        canonical_time = normalize_appointment_time(time)
        key = idempotency_key or self.build_booking_idempotency_key(
            patient_id=patient_id,
            doctor_id=doctor_id,
            specialty=specialty,
            date=date,
            time=canonical_time,
        )

        body = {
            "patientId": patient_id,
            "doctorId": doctor_id,
            "doctorName": doctor_name,
            "specialty": specialty,
            "date": date,
            "time": canonical_time,
            "reason": reason,
        }
        clean_body = {k: v for k, v in body.items() if v is not None}

        return await self._request(
            "POST",
            self.config.medicare_appointments_path,
            token=token,
            json_body=clean_body,
            extra_headers={"Idempotency-Key": key},
        )

    async def get_appointments(
        self,
        *,
        token: str,
        patient_id: str | None = None,
        appointment_id: str | None = None,
    ) -> dict[str, Any]:
        base = self.config.medicare_appointments_path.rstrip("/")
        if appointment_id:
            return await self._request("GET", f"{base}/{appointment_id}", token=token)
        return await self._request(
            "GET", base, token=token, params={"patientId": patient_id}
        )

    async def cancel_appointment(
        self,
        *,
        appointment_id: str,
        token: str,
        reason: str | None = None,
    ) -> dict[str, Any]:
        base = self.config.medicare_appointments_path.rstrip("/")
        clean_reason = reason.strip() if isinstance(reason, str) else ""
        if len(clean_reason) > 500:
            raise ValueError("Cancellation reason must be 500 characters or fewer.")
        return await self._request(
            "DELETE",
            f"{base}/{appointment_id}",
            token=token,
            params={"reason": clean_reason} if clean_reason else None,
            json_body={"reason": clean_reason} if clean_reason else None,
        )

    @staticmethod
    def build_reschedule_idempotency_key() -> str:
        return f"mvi-resched-{uuid.uuid4().hex}"

    async def reschedule_appointment(
        self,
        *,
        appointment_id: str,
        new_date: str,
        new_time: str,
        token: str,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        base = self.config.medicare_appointments_path.rstrip("/")
        canonical_time = normalize_appointment_time(new_time)
        key = idempotency_key or self.build_reschedule_idempotency_key()
        return await self._request(
            "PATCH",
            f"{base}/{appointment_id}/reschedule",
            token=token,
            json_body={"date": new_date, "time": canonical_time},
            extra_headers={"Idempotency-Key": key},
        )
