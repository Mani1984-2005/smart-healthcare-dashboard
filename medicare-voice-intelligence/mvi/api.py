"""FastAPI service exposing authenticated MVI endpoints backed by MediCare Pro."""

from __future__ import annotations

import asyncio
import base64
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from dataclasses import dataclass, replace
import io
import json
from pathlib import Path
import sqlite3
import threading
import time
from typing import Any, Callable
import uuid

import anyio
import numpy as np
from fastapi import Depends, FastAPI, Header, HTTPException, Response, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, field_validator
from scipy.io import wavfile

from mvi import __version__
from mvi.config import MVIConfig, load_config
from mvi.dialogue_manager import DialogueManager
from mvi.intent_engine import classify_intent, extract_entities
from mvi.medicare_client import MediCareAuthError, MediCareBackendError, MediCareClient
from mvi.state_store import (
    RateLimitUnavailableError,
    SQLiteStateDB,
    SessionStoreUnavailableError,
    StaleSessionError,
)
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
from mvi.stt import InvalidAudioError, STTError, STTService
from mvi.tts import TTSError, synthesize_wav_bytes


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

    @field_validator("session_id")
    @classmethod
    def _validate_session_id(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if not value.strip():
            raise ValueError("session_id must not be blank or whitespace-only.")
        if any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
            raise ValueError("session_id must not contain control characters.")
        return value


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


class SpeakRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1000)
    rate: int | None = Field(default=None, ge=-10, le=10)
    volume: int | None = Field(default=None, ge=0, le=100)
    voice: str | None = Field(default=None, max_length=120)

    @field_validator("text")
    @classmethod
    def _reject_blank_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Speech text must not be empty or whitespace.")
        return cleaned


@dataclass
class _SessionEntry:
    manager: DialogueManager
    created_at: float
    last_active: float
    version: int = 1


class SessionStore:
    """Thread-safe conversation session store with idle-TTL eviction and optional SQLite durability."""

    def __init__(
        self,
        ttl_seconds: float,
        clock: Callable[[], float] | None = None,
        db_path: Path | str | None = None,
        state_db: SQLiteStateDB | None = None,
    ) -> None:
        self._ttl_seconds = ttl_seconds
        self._lock = threading.Lock()
        self._entries: dict[tuple[str, str], _SessionEntry] = {}
        self._owns_db = state_db is None and db_path is not None
        self._db: SQLiteStateDB | None = (
            state_db if state_db is not None else (SQLiteStateDB(db_path) if db_path is not None else None)
        )
        self._clock = (
            clock
            if clock is not None
            else (time.time if self._db is not None else time.monotonic)
        )

    def close(self) -> None:
        if self._owns_db and self._db is not None:
            self._db.close()

    def _evict_expired_memory_locked(self, now: float) -> int:
        expired_keys = [
            key
            for key, entry in self._entries.items()
            if (now - entry.last_active) >= self._ttl_seconds
        ]
        for key in expired_keys:
            entry = self._entries.pop(key)
            entry.manager.state.reset_workflow()
        return len(expired_keys)

    def _evict_expired_db_locked(self, conn: sqlite3.Connection, now: float) -> int:
        """Evict expired SQLite sessions. Caller must hold self._db.lock inside a transaction."""
        cutoff = now - self._ttl_seconds
        cur = conn.execute("DELETE FROM mvi_sessions WHERE last_active <= ?", (cutoff,))
        return cur.rowcount or 0

    def cleanup_expired(self) -> int:
        now = self._clock()
        if self._db is not None:
            try:
                with self._db.lock:
                    conn = self._db.connection()
                    conn.execute("BEGIN IMMEDIATE")
                    try:
                        evicted = self._evict_expired_db_locked(conn, now)
                        conn.execute("COMMIT")
                        return evicted
                    except Exception:
                        try:
                            conn.execute("ROLLBACK")
                        except sqlite3.Error:
                            pass
                        raise
            except sqlite3.Error as exc:
                logger.warning("Session store SQLite failure during cleanup: %s", type(exc).__name__)
                raise SessionStoreUnavailableError(
                    "Session storage is temporarily unavailable."
                ) from exc
        with self._lock:
            return self._evict_expired_memory_locked(now)

    def load_session(self, subject: str, session_id: str) -> tuple[DialogueManager, int]:
        """Load an unexpired session and its optimistic-concurrency version, or create a fresh one."""
        now = self._clock()
        if self._db is not None:
            try:
                with self._db.lock:
                    conn = self._db.connection()
                    conn.execute("BEGIN IMMEDIATE")
                    try:
                        row = conn.execute(
                            "SELECT schema_version, version, last_active, state_json FROM mvi_sessions WHERE subject = ? AND session_id = ?",
                            (subject, session_id),
                        ).fetchone()
                        if row is not None:
                            _schema_ver, version, last_active, state_json = row
                            if (now - float(last_active)) >= self._ttl_seconds:
                                conn.execute(
                                    "DELETE FROM mvi_sessions WHERE subject = ? AND session_id = ?",
                                    (subject, session_id),
                                )
                                row = None
                            else:
                                try:
                                    payload = json.loads(state_json)
                                    manager = DialogueManager.from_state_dict(payload)
                                    conn.execute(
                                        "UPDATE mvi_sessions SET last_active = ? WHERE subject = ? AND session_id = ?",
                                        (now, subject, session_id),
                                    )
                                    conn.execute("COMMIT")
                                    self._db.maybe_passive_checkpoint_locked()
                                    return manager, int(version)
                                except (ValueError, TypeError, KeyError, json.JSONDecodeError):
                                    conn.execute(
                                        "DELETE FROM mvi_sessions WHERE subject = ? AND session_id = ?",
                                        (subject, session_id),
                                    )
                                    row = None

                        fresh = DialogueManager()
                        state_json = json.dumps(fresh.to_state_dict(), separators=(",", ":"))
                        conn.execute(
                            """
                            INSERT INTO mvi_sessions (subject, session_id, schema_version, version, created_at, last_active, state_json)
                            VALUES (?, ?, ?, 1, ?, ?, ?)
                            """,
                            (subject, session_id, DialogueManager.STATE_SCHEMA_VERSION, now, now, state_json),
                        )
                        conn.execute("COMMIT")
                        self._db.maybe_passive_checkpoint_locked()
                        return fresh, 1
                    except Exception:
                        try:
                            conn.execute("ROLLBACK")
                        except sqlite3.Error:
                            pass
                        raise
            except sqlite3.Error as exc:
                logger.warning("Session store SQLite failure during load: %s", type(exc).__name__)
                raise SessionStoreUnavailableError(
                    "Session storage is temporarily unavailable."
                ) from exc

        key = (subject, session_id)
        with self._lock:
            self._evict_expired_memory_locked(now)
            entry = self._entries.get(key)
            if entry is None:
                entry = _SessionEntry(
                    manager=DialogueManager(),
                    created_at=now,
                    last_active=now,
                    version=1,
                )
                self._entries[key] = entry
            else:
                entry.last_active = now
            return entry.manager, entry.version

    def get_or_create(self, subject: str, session_id: str) -> DialogueManager:
        manager, _ = self.load_session(subject, session_id)
        return manager

    def save(
        self,
        subject: str,
        session_id: str,
        manager: DialogueManager,
        *,
        expected_version: int,
    ) -> int:
        """Persist updated dialogue state using optimistic concurrency control."""
        now = self._clock()
        if self._db is not None:
            state_json = json.dumps(manager.to_state_dict(), separators=(",", ":"))
            try:
                with self._db.lock:
                    conn = self._db.connection()
                    conn.execute("BEGIN IMMEDIATE")
                    try:
                        cur = conn.execute(
                            """
                            UPDATE mvi_sessions
                            SET schema_version = ?, version = version + 1, last_active = ?, state_json = ?
                            WHERE subject = ? AND session_id = ? AND version = ?
                            """,
                            (
                                DialogueManager.STATE_SCHEMA_VERSION,
                                now,
                                state_json,
                                subject,
                                session_id,
                                expected_version,
                            ),
                        )
                        if (cur.rowcount or 0) == 0:
                            conn.execute("ROLLBACK")
                            raise StaleSessionError(
                                "Session state was modified concurrently; stale write rejected."
                            )
                        conn.execute("COMMIT")
                        self._db.maybe_passive_checkpoint_locked()
                        return expected_version + 1
                    except StaleSessionError:
                        raise
                    except Exception:
                        try:
                            conn.execute("ROLLBACK")
                        except sqlite3.Error:
                            pass
                        raise
            except StaleSessionError:
                raise
            except sqlite3.Error as exc:
                logger.warning("Session store SQLite failure during save: %s", type(exc).__name__)
                raise SessionStoreUnavailableError(
                    "Session storage is temporarily unavailable."
                ) from exc

        key = (subject, session_id)
        with self._lock:
            entry = self._entries.get(key)
            if entry is None or entry.version != expected_version:
                raise StaleSessionError(
                    "Session state was modified concurrently; stale write rejected."
                )
            entry.manager = manager
            entry.last_active = now
            entry.version += 1
            return entry.version

    def delete(self, subject: str, session_id: str) -> bool:
        now = self._clock()
        if self._db is not None:
            try:
                with self._db.lock:
                    conn = self._db.connection()
                    conn.execute("BEGIN IMMEDIATE")
                    try:
                        self._evict_expired_db_locked(conn, now)
                        cur = conn.execute(
                            "DELETE FROM mvi_sessions WHERE subject = ? AND session_id = ?",
                            (subject, session_id),
                        )
                        conn.execute("COMMIT")
                        return (cur.rowcount or 0) > 0
                    except Exception:
                        try:
                            conn.execute("ROLLBACK")
                        except sqlite3.Error:
                            pass
                        raise
            except sqlite3.Error as exc:
                logger.warning("Session store SQLite failure during delete: %s", type(exc).__name__)
                raise SessionStoreUnavailableError(
                    "Session storage is temporarily unavailable."
                ) from exc
        key = (subject, session_id)
        with self._lock:
            self._evict_expired_memory_locked(now)
            entry = self._entries.pop(key, None)
            if entry is None:
                return False
            entry.manager.state.reset_workflow()
            return True

    def active_count(self) -> int:
        now = self._clock()
        if self._db is not None:
            try:
                with self._db.lock:
                    conn = self._db.connection()
                    conn.execute("BEGIN IMMEDIATE")
                    try:
                        self._evict_expired_db_locked(conn, now)
                        row = conn.execute("SELECT COUNT(*) FROM mvi_sessions").fetchone()
                        conn.execute("COMMIT")
                        return int(row[0]) if row else 0
                    except Exception:
                        try:
                            conn.execute("ROLLBACK")
                        except sqlite3.Error:
                            pass
                        raise
            except sqlite3.Error as exc:
                logger.warning("Session store SQLite failure during active_count: %s", type(exc).__name__)
                raise SessionStoreUnavailableError(
                    "Session storage is temporarily unavailable."
                ) from exc
        with self._lock:
            self._evict_expired_memory_locked(now)
            return len(self._entries)

    def contains(self, subject: str, session_id: str) -> bool:
        now = self._clock()
        if self._db is not None:
            try:
                with self._db.lock:
                    conn = self._db.connection()
                    conn.execute("BEGIN IMMEDIATE")
                    try:
                        self._evict_expired_db_locked(conn, now)
                        row = conn.execute(
                            "SELECT 1 FROM mvi_sessions WHERE subject = ? AND session_id = ? LIMIT 1",
                            (subject, session_id),
                        ).fetchone()
                        conn.execute("COMMIT")
                        return row is not None
                    except Exception:
                        try:
                            conn.execute("ROLLBACK")
                        except sqlite3.Error:
                            pass
                        raise
            except sqlite3.Error as exc:
                logger.warning("Session store SQLite failure during contains: %s", type(exc).__name__)
                raise SessionStoreUnavailableError(
                    "Session storage is temporarily unavailable."
                ) from exc
        with self._lock:
            self._evict_expired_memory_locked(now)
            return (subject, session_id) in self._entries


class _SlidingWindowRateLimiter:
    """Thread-safe per-subject sliding-window rate limiter with optional SQLite durability."""

    def __init__(
        self,
        max_requests: int,
        window_seconds: float = 60.0,
        clock: Callable[[], float] | None = None,
        db_path: Path | str | None = None,
        state_db: SQLiteStateDB | None = None,
        bucket_name: str = "default",
    ) -> None:
        self._max_requests = max_requests
        self._window_seconds = window_seconds
        self._lock = threading.Lock()
        self._hits: dict[str, deque[float]] = {}
        self._bucket = bucket_name
        self._owns_db = state_db is None and db_path is not None
        self._db: SQLiteStateDB | None = (
            state_db if state_db is not None else (SQLiteStateDB(db_path) if db_path is not None else None)
        )
        self._clock = (
            clock
            if clock is not None
            else (time.time if self._db is not None else time.monotonic)
        )

    def close(self) -> None:
        if self._owns_db and self._db is not None:
            self._db.close()

    def _prune_stale_locked(self, cutoff: float) -> None:
        stale_keys: list[str] = []
        for subject, bucket in self._hits.items():
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if not bucket:
                stale_keys.append(subject)
        for subject in stale_keys:
            self._hits.pop(subject, None)

    def allow(self, key: str) -> bool:
        now = self._clock()
        cutoff = now - self._window_seconds
        if self._db is not None:
            try:
                with self._db.lock:
                    conn = self._db.connection()
                    conn.execute("BEGIN IMMEDIATE")
                    try:
                        # Clean up only expired entries; never delete active-window records
                        conn.execute(
                            "DELETE FROM mvi_rate_limits WHERE bucket = ? AND ts <= ?",
                            (self._bucket, cutoff),
                        )
                        row = conn.execute(
                            "SELECT COUNT(*) FROM mvi_rate_limits WHERE bucket = ? AND subject = ? AND ts > ?",
                            (self._bucket, key, cutoff),
                        ).fetchone()
                        count = int(row[0]) if row else 0
                        if count >= self._max_requests:
                            conn.execute("COMMIT")
                            return False
                        conn.execute(
                            "INSERT INTO mvi_rate_limits (bucket, subject, ts) VALUES (?, ?, ?)",
                            (self._bucket, key, now),
                        )
                        conn.execute("COMMIT")
                        self._db.maybe_passive_checkpoint_locked()
                        return True
                    except Exception:
                        conn.execute("ROLLBACK")
                        raise
            except sqlite3.Error as exc:
                logger.error("Rate-limit SQLite backend error (%s); failing closed.", type(exc).__name__)
                raise RateLimitUnavailableError("Rate limiting backend is unavailable.") from exc

        with self._lock:
            self._prune_stale_locked(cutoff)
            bucket = self._hits.setdefault(key, deque())
            if len(bucket) >= self._max_requests:
                return False
            bucket.append(now)
            return True

    def tracked_subjects(self) -> int:
        cutoff = self._clock() - self._window_seconds
        if self._db is not None:
            try:
                with self._db.lock:
                    conn = self._db.connection()
                    conn.execute("BEGIN IMMEDIATE")
                    try:
                        conn.execute(
                            "DELETE FROM mvi_rate_limits WHERE bucket = ? AND ts <= ?",
                            (self._bucket, cutoff),
                        )
                        row = conn.execute(
                            "SELECT COUNT(DISTINCT subject) FROM mvi_rate_limits WHERE bucket = ? AND ts > ?",
                            (self._bucket, cutoff),
                        ).fetchone()
                        conn.execute("COMMIT")
                        return int(row[0]) if row else 0
                    except Exception:
                        conn.execute("ROLLBACK")
                        raise
            except sqlite3.Error as exc:
                logger.error("Rate-limit SQLite backend error (%s); failing closed.", type(exc).__name__)
                raise RateLimitUnavailableError("Rate limiting backend is unavailable.") from exc

        with self._lock:
            self._prune_stale_locked(cutoff)
            return len(self._hits)


def _extract_bearer_token(authorization: str | None) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or malformed Bearer token.",
        )
    return authorization.split(" ", 1)[1].strip()


async def _resolve_canonical_principal(
    principal: AuthPrincipal,
    bearer_token: str,
    client: MediCareClient,
) -> AuthPrincipal:
    """Resolve and verify canonical patient identity (and token validity) via Express /api/auth/me."""
    try:
        me_payload = await client.get_current_user(bearer_token)
    except MediCareAuthError as exc:
        code = (
            status.HTTP_403_FORBIDDEN
            if exc.status_code == 403
            else status.HTTP_401_UNAUTHORIZED
        )
        raise HTTPException(status_code=code, detail=str(exc)) from exc
    except MediCareBackendError as exc:
        logger.warning(
            "Identity verification failed against MediCare Pro: %s",
            type(exc).__name__,
        )
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Unable to verify caller identity with MediCare Pro.",
        ) from exc

    data_obj = me_payload.get("data")
    user_obj = (
        data_obj.get("user")
        if isinstance(data_obj, dict)
        else me_payload.get("user")
    )
    if not isinstance(user_obj, dict):
        user_obj = {}

    raw_pid = (
        user_obj.get("patientId")
        if user_obj.get("patientId") is not None
        else user_obj.get("patient_id")
    )
    canonical_pid = (
        str(raw_pid).strip()
        if raw_pid is not None and str(raw_pid).strip()
        else None
    )

    if (
        canonical_pid is not None
        and principal.patient_id is not None
        and principal.patient_id != canonical_pid
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Forbidden: token patient identity conflicts with verified user mapping.",
        )

    if principal.is_patient and canonical_pid is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Forbidden: verified patient identity is required.",
        )

    if canonical_pid is not None and principal.patient_id != canonical_pid:
        return replace(principal, patient_id=canonical_pid)
    return principal


def create_app(
    config: MVIConfig | None = None,
    *,
    medicare_client: MediCareClient | None = None,
    stt_service: STTService | None = None,
    tts_synthesizer: Callable[..., bytes] | None = None,
    clock: Callable[[], float] = time.time,
) -> FastAPI:
    """Create and configure the MVI FastAPI application."""
    active_config = config if config is not None else load_config()
    state_db = (
        SQLiteStateDB(active_config.state_db_path)
        if active_config.state_db_path is not None
        else None
    )
    session_store = SessionStore(
        ttl_seconds=active_config.session_idle_ttl_seconds,
        clock=clock,
        state_db=state_db,
    )
    speak_limiter = _SlidingWindowRateLimiter(
        max_requests=active_config.speak_rate_limit_per_minute,
        window_seconds=60.0,
        clock=clock,
        state_db=state_db,
        bucket_name="speak",
    )
    converse_limiter = _SlidingWindowRateLimiter(
        max_requests=active_config.converse_rate_limit_per_minute,
        window_seconds=60.0,
        clock=clock,
        state_db=state_db,
        bucket_name="converse",
    )
    transcribe_limiter = _SlidingWindowRateLimiter(
        max_requests=active_config.transcribe_rate_limit_per_minute,
        window_seconds=60.0,
        clock=clock,
        state_db=state_db,
        bucket_name="transcribe",
    )
    active_synthesizer = (
        tts_synthesizer if tts_synthesizer is not None else synthesize_wav_bytes
    )

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.config = active_config
        app.state.session_store = session_store
        app.state.sessions = session_store
        app.state.stt_service = stt_service
        app.state.stt_init_lock = threading.Lock()
        app.state.stt_semaphore = asyncio.Semaphore(active_config.stt_max_concurrent)
        app.state.stt_executor = ThreadPoolExecutor(
            max_workers=active_config.stt_max_concurrent,
            thread_name_prefix="mvi-stt",
        )
        app.state.shutting_down = False
        if active_config.stt_preload_on_startup and app.state.stt_service is None:
            preloaded = STTService(active_config)
            await asyncio.to_thread(preloaded.load)
            app.state.stt_service = preloaded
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
        # Lightweight read-only NLU/dialogue warmup (no GPU/STT models, no PHI)
        _warmup_text = "book an appointment tomorrow at 3 pm"
        classify_intent(_warmup_text)
        extract_entities(_warmup_text)
        DialogueManager().process_turn(_warmup_text)
        logger.info("MVI FastAPI service initialized (auth_enabled=%s)", active_config.auth_enabled)
        try:
            yield
        finally:
            app.state.shutting_down = True
            if getattr(app.state, "stt_executor", None) is not None:
                app.state.stt_executor.shutdown(wait=True, cancel_futures=True)
            if owns_client and app.state.medicare_client is not None:
                await app.state.medicare_client.aclose()
            if state_db is not None:
                state_db.close()

    app = FastAPI(
        title="MediCare Voice Intelligence API",
        version=__version__,
        lifespan=lifespan,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(active_config.cors_origins),
        allow_credentials=True,
        allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )

    async def require_principal(
        authorization: str | None = Header(default=None),
    ) -> AuthPrincipal:
        if not active_config.auth_enabled:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Authentication must be enabled for protected voice endpoints.",
            )
        try:
            principal = authenticate_bearer_header(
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

        token = _extract_bearer_token(authorization)
        client: MediCareClient = app.state.medicare_client
        return await _resolve_canonical_principal(principal, token, client)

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
        token = _extract_bearer_token(authorization)
        client: MediCareClient = app.state.medicare_client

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

        try:
            allowed = converse_limiter.allow(principal.subject)
        except RateLimitUnavailableError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Rate limiting service is temporarily unavailable.",
            ) from exc
        if not allowed:
            logger.warning("Converse rate limit exceeded for subject=%s", principal.subject)
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many conversation requests. Please retry shortly.",
            )

        session_id = payload.session_id or str(uuid.uuid4())
        try:
            manager, expected_version = session_store.load_session(principal.subject, session_id)
        except SessionStoreUnavailableError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Session storage is temporarily unavailable.",
            ) from exc

        turn = await manager.process_turn_with_backend(
            payload.text,
            principal=principal,
            bearer_token=token,
            client=client,
            requested_patient_id=payload.patient_id,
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
            try:
                session_store.delete(principal.subject, session_id)
            except SessionStoreUnavailableError as exc:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="Session storage is temporarily unavailable.",
                ) from exc
        else:
            try:
                session_store.save(
                    principal.subject,
                    session_id,
                    manager,
                    expected_version=expected_version,
                )
            except StaleSessionError as exc:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Session state was updated concurrently. Please retry your request.",
                ) from exc
            except SessionStoreUnavailableError as exc:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="Session storage is temporarily unavailable.",
                ) from exc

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
        try:
            allowed = transcribe_limiter.allow(principal.subject)
        except RateLimitUnavailableError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Rate limiting service is temporarily unavailable.",
            ) from exc
        if not allowed:
            logger.warning("Transcribe rate limit exceeded for subject=%s", principal.subject)
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many transcription requests. Please retry shortly.",
            )

        if getattr(app.state, "shutting_down", False):
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Service is shutting down.",
            )

        with app.state.stt_init_lock:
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

        stt_semaphore: asyncio.Semaphore = app.state.stt_semaphore
        try:
            await asyncio.wait_for(stt_semaphore.acquire(), timeout=0.05)
        except TimeoutError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Transcription capacity is saturated. Please retry shortly.",
                headers={"Retry-After": "1"},
            ) from exc

        loop = asyncio.get_running_loop()
        fut = loop.run_in_executor(app.state.stt_executor, stt.transcribe, audio)
        fut.add_done_callback(lambda _f: loop.call_soon_threadsafe(stt_semaphore.release))
        try:
            result = await asyncio.wait_for(
                asyncio.shield(fut),
                timeout=active_config.stt_timeout_seconds,
            )
        except TimeoutError as exc:
            raise HTTPException(
                status_code=status.HTTP_504_GATEWAY_TIMEOUT,
                detail="Audio transcription timed out.",
            ) from exc
        except InvalidAudioError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(exc),
            ) from exc
        except STTError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Speech-to-text service is temporarily unavailable.",
            ) from exc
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

    @app.post("/api/v1/voice/speak")
    async def speak(
        payload: SpeakRequest,
        principal: AuthPrincipal = Depends(require_principal),
    ) -> Response:
        if not active_config.tts_enabled:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Offline speech synthesis is disabled.",
            )
        try:
            allowed = speak_limiter.allow(principal.subject)
        except RateLimitUnavailableError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Rate limiting service is temporarily unavailable.",
            ) from exc
        if not allowed:
            logger.warning("Speak rate limit exceeded for subject=%s", principal.subject)
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many speech synthesis requests. Please retry shortly.",
            )

        rate = payload.rate if payload.rate is not None else active_config.tts_rate
        volume = payload.volume if payload.volume is not None else active_config.tts_volume
        voice = payload.voice if payload.voice is not None else active_config.tts_voice

        try:
            wav_bytes = await anyio.to_thread.run_sync(
                lambda: active_synthesizer(
                    payload.text,
                    rate=rate,
                    volume=volume,
                    voice=voice,
                )
            )
        except TTSError as exc:
            logger.warning(
                "Offline speech synthesis failed subject=%s type=%s",
                principal.subject,
                type(exc).__name__,
            )
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Offline speech synthesis is currently unavailable.",
            ) from exc
        except Exception as exc:
            logger.error(
                "Unexpected speech synthesis error subject=%s type=%s",
                principal.subject,
                type(exc).__name__,
            )
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Offline speech synthesis is currently unavailable.",
            ) from exc

        logger.info(
            "Speech synthesized subject=%s bytes=%d",
            principal.subject,
            len(wav_bytes),
        )
        return Response(
            content=wav_bytes,
            media_type="audio/wav",
            headers={"Cache-Control": "no-store"},
        )

    @app.delete("/api/v1/voice/sessions/{session_id}", response_model=SessionDeleteResponse)
    async def delete_session(
        session_id: str,
        principal: AuthPrincipal = Depends(require_principal),
    ) -> SessionDeleteResponse:
        try:
            existed = session_store.delete(principal.subject, session_id)
        except SessionStoreUnavailableError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Session storage is temporarily unavailable.",
            ) from exc
        return SessionDeleteResponse(deleted=existed, session_id=session_id)

    return app


def run_api(config: MVIConfig | None = None) -> None:
    """Launch the VIKRANT FastAPI service bound explicitly to config.api_host (127.0.0.1 default)."""
    import uvicorn

    active_config = config if config is not None else load_config()
    uvicorn.run(
        create_app(active_config),
        host=active_config.api_host,
        port=active_config.api_port,
    )


if __name__ == "__main__":
    run_api()
