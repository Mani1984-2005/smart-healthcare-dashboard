"""FastAPI service exposing authenticated MVI endpoints backed by MediCare Pro."""

from __future__ import annotations

import base64
import io
import uuid
from contextlib import asynccontextmanager
from typing import Any

import anyio
import numpy as np
from fastapi import Depends, FastAPI, Header, HTTPException, status
from pydantic import BaseModel, Field
from scipy.io import wavfile

from mvi import __version__
from mvi.config import MVIConfig, load_config
from mvi.dialogue_manager import DialogueManager
from mvi.medicare_client import MediCareBackendError, MediCareClient
from mvi.security import (
    AuthenticationError,
    AuthorizationError,
    AuthPrincipal,
    JWKSVerifier,
    authenticate_bearer_header,
    authorize_patient_access,
    authorize_tenant_access,
    get_phi_safe_logger,
)
from mvi.stt import STTService


logger = get_phi_safe_logger(__name__)

MAX_AUDIO_BASE64_BYTES = 10 * 1024 * 1024  # 10 MB DoS guard


class HealthResponse(BaseModel):
    status: str
    service: str
    version: str


class ReadinessResponse(BaseModel):
    status: str
    medicare_backend: str
    detail: str | None = None


class VoiceConverseRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)
    session_id: str | None = Field(default=None, max_length=100)
    patient_id: str | None = Field(default=None, max_length=64)
    tenant_id: str | None = Field(default=None, max_length=64)
    low_confidence: bool = False


class VoiceConverseResponse(BaseModel):
    session_id: str
    intent: str
    response: str
    entities: dict[str, Any]
    missing_slots: list[str]
    awaiting_confirmation: bool
    action_ready: bool
    should_exit: bool


class AudioTranscribeRequest(BaseModel):
    audio_base64: str = Field(..., min_length=16, max_length=MAX_AUDIO_BASE64_BYTES)


class AudioTranscribeResponse(BaseModel):
    text: str
    language: str
    language_probability: float
    confidence: float
    duration: float
    device_used: str


class SessionDeleteResponse(BaseModel):
    deleted: bool
    session_id: str


def _extract_bearer_token(authorization: str | None) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or malformed Bearer token.",
        )
    return authorization.split(" ", 1)[1].strip()


def create_app(
    config: MVIConfig | None = None,
    *,
    medicare_client: MediCareClient | None = None,
    stt_service: STTService | None = None,
) -> FastAPI:
    """Create and configure the MVI FastAPI application."""
    active_config = config if config is not None else load_config()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.config = active_config
        app.state.sessions = {}  # (subject, session_id) -> DialogueManager
        app.state.stt_service = stt_service
        app.state.jwks_verifier = (
            JWKSVerifier(
                active_config.keycloak_jwks_uri,
                issuer=active_config.jwt_issuer,
                audience=active_config.jwt_audience,
            )
            if active_config.keycloak_jwks_uri
            else None
        )
        owns_client = medicare_client is None
        app.state.medicare_client = (
            medicare_client if medicare_client is not None else MediCareClient(active_config)
        )
        logger.info("MVI FastAPI service initialized (auth_enabled=%s)", active_config.auth_enabled)
        try:
            yield
        finally:
            if owns_client and app.state.medicare_client is not None:
                await app.state.medicare_client.aclose()

    app = FastAPI(
        title="MediCare Voice Intelligence API",
        version=__version__,
        lifespan=lifespan,
    )

    def require_principal(
        authorization: str | None = Header(default=None),
    ) -> AuthPrincipal:
        if not active_config.auth_enabled:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Authentication must be enabled for protected voice endpoints.",
            )
        try:
            return authenticate_bearer_header(
                authorization,
                active_config,
                jwks_verifier=getattr(app.state, "jwks_verifier", None),
            )
        except AuthenticationError as exc:
            logger.warning("Authentication rejected: %s", exc)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=str(exc),
            ) from exc

    @app.get("/health", response_model=HealthResponse)
    async def health() -> HealthResponse:
        return HealthResponse(
            status="ok",
            service="medicare-voice-intelligence",
            version=__version__,
        )

    @app.get("/ready", response_model=ReadinessResponse)
    async def ready() -> ReadinessResponse:
        client: MediCareClient = app.state.medicare_client
        try:
            backend_health = await client.health_check()
            return ReadinessResponse(
                status="ready",
                medicare_backend=str(backend_health.get("status", "ok")),
                detail=f"db={backend_health.get('database', 'unknown')}",
            )
        except MediCareBackendError as exc:
            logger.warning("Readiness check failed against MediCare Pro: %s", exc)
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="MediCare Pro backend is not reachable.",
            ) from exc

    @app.post("/api/v1/voice/converse", response_model=VoiceConverseResponse)
    async def converse(
        payload: VoiceConverseRequest,
        principal: AuthPrincipal = Depends(require_principal),
        authorization: str | None = Header(default=None),
    ) -> VoiceConverseResponse:
        try:
            authorize_patient_access(principal, payload.patient_id)
            authorize_tenant_access(principal, payload.tenant_id)
        except AuthorizationError as exc:
            logger.warning(
                "Authorization denied for subject=%s role=%s",
                principal.subject,
                sorted(principal.roles),
            )
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=str(exc),
            ) from exc

        token = _extract_bearer_token(authorization)
        session_id = payload.session_id or str(uuid.uuid4())
        session_key = (principal.subject, session_id)
        sessions: dict[tuple[str, str], DialogueManager] = app.state.sessions
        manager = sessions.get(session_key)
        if manager is None:
            manager = DialogueManager()
            sessions[session_key] = manager

        client: MediCareClient = app.state.medicare_client
        turn = await manager.process_turn_with_backend(
            payload.text,
            principal=principal,
            bearer_token=token,
            client=client,
            requested_patient_id=payload.patient_id,
            low_confidence=payload.low_confidence,
        )

        # PHI-safe audit log: intent & status only, never transcript or patient details
        logger.info(
            "Voice turn processed subject=%s session=%s intent=%s action_ready=%s",
            principal.subject,
            session_id,
            turn.intent,
            turn.action_ready,
        )

        if turn.should_exit:
            sessions.pop(session_key, None)

        return VoiceConverseResponse(
            session_id=session_id,
            intent=turn.intent,
            response=turn.response,
            entities=turn.entities,
            missing_slots=turn.missing_slots,
            awaiting_confirmation=turn.awaiting_confirmation,
            action_ready=turn.action_ready,
            should_exit=turn.should_exit,
        )

    @app.post("/api/v1/voice/transcribe", response_model=AudioTranscribeResponse)
    async def transcribe(
        payload: AudioTranscribeRequest,
        principal: AuthPrincipal = Depends(require_principal),
    ) -> AudioTranscribeResponse:
        stt: STTService | None = app.state.stt_service
        if stt is None:
            stt = STTService(active_config)
            app.state.stt_service = stt

        try:
            raw_bytes = base64.b64decode(payload.audio_base64, validate=True)
            sample_rate, data = wavfile.read(io.BytesIO(raw_bytes))
            audio = np.asarray(data, dtype=np.float32)
            if data.dtype == np.int16:
                audio = audio / 32768.0
            if audio.ndim > 1:
                audio = audio.mean(axis=1)
            if sample_rate <= 0 or audio.size == 0:
                raise ValueError("Empty or invalid WAV audio.")
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid WAV payload: {exc}",
            ) from exc

        result = await anyio.to_thread.run_sync(stt.transcribe, audio)
        logger.info(
            "Audio transcribed subject=%s lang=%s dur=%.2fs",
            principal.subject,
            result.language,
            result.duration,
        )
        return AudioTranscribeResponse(
            text=result.text,
            language=result.language,
            language_probability=result.language_probability,
            confidence=result.confidence,
            duration=result.duration,
            device_used=result.device_used,
        )

    @app.delete("/api/v1/voice/sessions/{session_id}", response_model=SessionDeleteResponse)
    async def delete_session(
        session_id: str,
        principal: AuthPrincipal = Depends(require_principal),
    ) -> SessionDeleteResponse:
        sessions: dict[tuple[str, str], DialogueManager] = app.state.sessions
        existed = sessions.pop((principal.subject, session_id), None) is not None
        return SessionDeleteResponse(deleted=existed, session_id=session_id)

    return app
