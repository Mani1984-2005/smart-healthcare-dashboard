
"""Centralized configuration for MediCare Voice Intelligence (MVI)."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping


BASE_DIR = Path(__file__).resolve().parents[1]

VALID_WHISPER_DEVICES = {"cuda", "cpu", "auto"}
VALID_COMPUTE_TYPES = {"float16", "int8", "int8_float16", "float32"}


class ConfigurationError(ValueError):
    """Raised when MVI configuration values are invalid."""


DEFAULT_CORS_ORIGINS: tuple[str, ...] = (
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
)


def _parse_cors_origins(
    env: Mapping[str, str], key: str, default: tuple[str, ...]
) -> tuple[str, ...]:
    raw = env.get(key)
    if raw is None or not raw.strip():
        return default
    origins = tuple(item.strip().rstrip("/") for item in raw.split(",") if item.strip())
    if not origins:
        return default
    return origins


def _parse_int(env: Mapping[str, str], key: str, default: int) -> int:
    raw = env.get(key)
    if raw is None or raw.strip() == "":
        return default
    try:
        return int(raw.strip())
    except ValueError as exc:
        raise ConfigurationError(
            f"Invalid integer for {key}: {raw!r}. Expected a whole number."
        ) from exc


def _parse_optional_int(env: Mapping[str, str], key: str) -> int | None:
    raw = env.get(key)
    if raw is None or raw.strip() == "":
        return None
    try:
        return int(raw.strip())
    except ValueError as exc:
        raise ConfigurationError(
            f"Invalid integer for {key}: {raw!r}. Expected a device index integer."
        ) from exc


def _parse_float(env: Mapping[str, str], key: str, default: float) -> float:
    raw = env.get(key)
    if raw is None or raw.strip() == "":
        return default
    try:
        return float(raw.strip())
    except ValueError as exc:
        raise ConfigurationError(
            f"Invalid number for {key}: {raw!r}. Expected a numeric value."
        ) from exc


def _parse_bool(env: Mapping[str, str], key: str, default: bool) -> bool:
    raw = env.get(key)
    if raw is None or raw.strip() == "":
        return default
    normalized = raw.strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise ConfigurationError(
        f"Invalid boolean for {key}: {raw!r}. Use true/false, 1/0, yes/no, or on/off."
    )


def _parse_optional_str(
    env: Mapping[str, str],
    key: str,
    default: str | None = None,
    *,
    lowercase: bool = True,
) -> str | None:
    raw = env.get(key)
    if raw is None:
        return default
    stripped = raw.strip()
    lowered = stripped.lower()
    if lowered in {"", "auto", "none"}:
        return None
    return lowered if lowercase else stripped


@dataclass(frozen=True)
class MVIConfig:
    """Validated runtime configuration for MediCare Voice Intelligence."""

    base_dir: Path = BASE_DIR
    venv_dir: Path = BASE_DIR / ".venv"

    # Audio capture settings
    sample_rate: int = 16000
    channels: int = 1
    rms_threshold: float = 0.002
    vad_rms_threshold: float = 0.015
    min_speech_seconds: float = 0.3
    silence_duration_seconds: float = 1.0
    listen_timeout_seconds: float = 10.0
    max_record_seconds: float = 15.0
    record_seconds: int = 8
    mic_keyword: str = "wh-1000xm4"
    mic_device_id: int | None = None
    allow_fallback_mic: bool = True

    # Whisper STT settings
    whisper_model_name: str = "small"
    whisper_device: str = "cuda"
    whisper_compute_type: str = "float16"
    whisper_fallback_device: str = "cpu"
    whisper_fallback_compute_type: str = "int8"
    whisper_language: str | None = None
    whisper_beam_size: int = 5
    whisper_vad_filter: bool = True
    whisper_local_files_only: bool = True
    whisper_initial_prompt: str | None = (
        "MediCare Pro hospital appointment, cardiology, dermatology, pediatrics, "
        "orthopedics, neurology, ophthalmology, dentistry, ENT, Dr., lab results, "
        "prescriptions, reschedule, cancel."
    )
    whisper_confidence_threshold: float = 0.45
    whisper_allowed_languages: tuple[str, ...] = ("en", "hi", "kn")
    whisper_fallback_language: str = "en"
    allow_past_dates: bool = False
    nlu_confidence_threshold: float = 0.45

    # Offline TTS settings (Task 4)
    tts_enabled: bool = True
    tts_rate: int = 0
    tts_volume: int = 100
    tts_voice: str | None = None

    # MediCare Pro Backend & Security settings (Tasks 5 & 6)
    medicare_base_url: str = "http://127.0.0.1:5000"
    medicare_timeout_seconds: float = 10.0
    medicare_appointments_path: str = "/api/appointments"
    medicare_doctors_path: str = "/api/doctors"
    medicare_availability_path: str = "/api/appointments/availability"
    auth_enabled: bool = True
    environment: str = "development"
    jwt_secret: str = ""
    jwt_issuer: str | None = None
    jwt_audience: str | None = "medicare-pro-api"
    keycloak_jwks_uri: str | None = None
    log_level: str = "INFO"

    # Optional local audio enhancement (disabled by default)
    noise_suppression_enabled: bool = False

    # Shared VIKRANT API host, CORS, session TTL, and rate-limit settings
    api_host: str = "127.0.0.1"
    api_port: int = 8000
    cors_origins: tuple[str, ...] = DEFAULT_CORS_ORIGINS
    session_idle_ttl_seconds: float = 1800.0
    speak_rate_limit_per_minute: int = 30
    converse_rate_limit_per_minute: int = 60
    transcribe_rate_limit_per_minute: int = 30
    state_db_path: Path | None = None
    stt_preload_on_startup: bool = False
    stt_max_concurrent: int = 4
    stt_timeout_seconds: float = 30.0

    @property
    def is_production(self) -> bool:
        """Return True when running in production (MVI_ENV > NODE_ENV, case-insensitive)."""
        return self.environment.strip().lower() == "production"

    def __post_init__(self) -> None:
        self.validate()

    def validate(self) -> None:
        """Validate all configuration fields and raise ConfigurationError on failure."""
        if self.sample_rate <= 0:
            raise ConfigurationError(
                f"sample_rate must be positive, got {self.sample_rate}."
            )
        if self.record_seconds <= 0:
            raise ConfigurationError(
                f"record_seconds must be positive, got {self.record_seconds}."
            )
        if self.max_record_seconds <= 0:
            raise ConfigurationError(
                f"max_record_seconds must be positive, got {self.max_record_seconds}."
            )
        if self.listen_timeout_seconds <= 0:
            raise ConfigurationError(
                f"listen_timeout_seconds must be positive, got {self.listen_timeout_seconds}."
            )
        if self.silence_duration_seconds <= 0:
            raise ConfigurationError(
                f"silence_duration_seconds must be positive, got {self.silence_duration_seconds}."
            )
        if self.min_speech_seconds <= 0:
            raise ConfigurationError(
                f"min_speech_seconds must be positive, got {self.min_speech_seconds}."
            )
        if self.channels < 1:
            raise ConfigurationError(
                f"channels must be at least 1, got {self.channels}."
            )
        if self.rms_threshold < 0:
            raise ConfigurationError(
                f"rms_threshold must be non-negative, got {self.rms_threshold}."
            )
        if self.vad_rms_threshold < 0:
            raise ConfigurationError(
                f"vad_rms_threshold must be non-negative, got {self.vad_rms_threshold}."
            )
        if not self.mic_keyword or not self.mic_keyword.strip():
            raise ConfigurationError("mic_keyword must be a non-empty string.")
        if self.mic_device_id is not None and self.mic_device_id < 0:
            raise ConfigurationError(
                f"mic_device_id must be >= 0 when set, got {self.mic_device_id}."
            )
        if not self.whisper_model_name or not self.whisper_model_name.strip():
            raise ConfigurationError("whisper_model_name must be a non-empty string.")
        if self.whisper_device not in VALID_WHISPER_DEVICES:
            raise ConfigurationError(
                f"Unsupported whisper_device {self.whisper_device!r}. "
                f"Choose one of: {sorted(VALID_WHISPER_DEVICES)}."
            )
        if self.whisper_compute_type not in VALID_COMPUTE_TYPES:
            raise ConfigurationError(
                f"Unsupported whisper_compute_type {self.whisper_compute_type!r}. "
                f"Choose one of: {sorted(VALID_COMPUTE_TYPES)}."
            )
        if self.whisper_fallback_device not in VALID_WHISPER_DEVICES:
            raise ConfigurationError(
                f"Unsupported whisper_fallback_device {self.whisper_fallback_device!r}."
            )
        if self.whisper_fallback_compute_type not in VALID_COMPUTE_TYPES:
            raise ConfigurationError(
                f"Unsupported whisper_fallback_compute_type {self.whisper_fallback_compute_type!r}."
            )
        if self.whisper_language is not None and not self.whisper_language.strip():
            raise ConfigurationError(
                "whisper_language must be None (auto) or a non-empty language code."
            )
        if self.whisper_beam_size < 1:
            raise ConfigurationError(
                f"whisper_beam_size must be >= 1, got {self.whisper_beam_size}."
            )
        if self.stt_max_concurrent < 1:
            raise ConfigurationError(
                f"stt_max_concurrent must be >= 1, got {self.stt_max_concurrent}."
            )
        if self.stt_timeout_seconds <= 0:
            raise ConfigurationError(
                f"stt_timeout_seconds must be > 0, got {self.stt_timeout_seconds}."
            )
        if not (-10 <= self.tts_rate <= 10):
            raise ConfigurationError(
                f"tts_rate must be between -10 and 10, got {self.tts_rate}."
            )
        if not (0 <= self.tts_volume <= 100):
            raise ConfigurationError(
                f"tts_volume must be between 0 and 100, got {self.tts_volume}."
            )
        if (
            not self.medicare_base_url
            or not self.medicare_base_url.startswith(("http://", "https://"))
        ):
            raise ConfigurationError(
                f"medicare_base_url must start with http:// or https://, got {self.medicare_base_url!r}."
            )
        if self.medicare_timeout_seconds <= 0:
            raise ConfigurationError(
                f"medicare_timeout_seconds must be positive, got {self.medicare_timeout_seconds}."
            )
        if any(origin == "*" for origin in self.cors_origins):
            raise ConfigurationError(
                "cors_origins must not contain wildcard '*' when credentials are enabled."
            )
        for origin in self.cors_origins:
            if not origin.startswith(("http://", "https://")):
                raise ConfigurationError(
                    f"Each cors_origins entry must start with http:// or https://, got {origin!r}."
                )
        if self.session_idle_ttl_seconds <= 0:
            raise ConfigurationError(
                f"session_idle_ttl_seconds must be positive, got {self.session_idle_ttl_seconds}."
            )
        if not self.api_host or not self.api_host.strip():
            raise ConfigurationError("api_host must be a non-empty string.")
        if not (1 <= self.api_port <= 65535):
            raise ConfigurationError(
                f"api_port must be between 1 and 65535, got {self.api_port}."
            )
        if self.speak_rate_limit_per_minute < 1:
            raise ConfigurationError(
                f"speak_rate_limit_per_minute must be >= 1, got {self.speak_rate_limit_per_minute}."
            )
        if self.converse_rate_limit_per_minute < 1:
            raise ConfigurationError(
                f"converse_rate_limit_per_minute must be >= 1, got {self.converse_rate_limit_per_minute}."
            )
        if self.transcribe_rate_limit_per_minute < 1:
            raise ConfigurationError(
                f"transcribe_rate_limit_per_minute must be >= 1, got {self.transcribe_rate_limit_per_minute}."
            )

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> "MVIConfig":
        """Build and validate MVIConfig from environment variables."""
        source = os.environ if env is None else env
        venv_raw = source.get("MVI_VENV_DIR")
        venv_dir = (
            Path(venv_raw)
            if venv_raw and venv_raw.strip()
            else BASE_DIR / ".venv"
        )
        tts_voice_raw = source.get("MVI_TTS_VOICE")
        tts_voice = (
            tts_voice_raw.strip()
            if tts_voice_raw and tts_voice_raw.strip()
            else None
        )
        # Parse MVI_ENV and NODE_ENV independently; reject conflicting production settings.
        mvi_env_raw = source.get("MVI_ENV")
        node_env_raw = source.get("NODE_ENV")
        mvi_env = mvi_env_raw.strip().lower() if mvi_env_raw and mvi_env_raw.strip() else ""
        node_env = node_env_raw.strip().lower() if node_env_raw and node_env_raw.strip() else ""
        if mvi_env and node_env and (mvi_env == "production") != (node_env == "production"):
            raise ConfigurationError(
                f"Conflicting environment settings: MVI_ENV={mvi_env!r} and NODE_ENV={node_env!r}."
            )
        environment = mvi_env or node_env or "development"

        state_db_raw = source.get("MVI_STATE_DB_PATH")
        if state_db_raw is not None and state_db_raw.strip().lower() in {"none", ":memory:", "memory"}:
            state_db_path: Path | None = None
        elif state_db_raw and state_db_raw.strip():
            candidate = Path(state_db_raw.strip())
            state_db_path = candidate if candidate.is_absolute() else (BASE_DIR / candidate)
        else:
            state_db_path = BASE_DIR / ".mvi_state.sqlite3"

        return cls(
            base_dir=BASE_DIR,
            venv_dir=venv_dir,
            sample_rate=_parse_int(source, "MVI_SAMPLE_RATE", 16000),
            channels=_parse_int(source, "MVI_CHANNELS", 1),
            rms_threshold=_parse_float(source, "MVI_RMS_THRESHOLD", 0.002),
            vad_rms_threshold=_parse_float(source, "MVI_VAD_RMS_THRESHOLD", 0.008),
            min_speech_seconds=_parse_float(source, "MVI_MIN_SPEECH_SECONDS", 0.3),
            silence_duration_seconds=_parse_float(
                source, "MVI_SILENCE_DURATION_SECONDS", 1.2
            ),
            listen_timeout_seconds=_parse_float(
                source, "MVI_LISTEN_TIMEOUT_SECONDS", 10.0
            ),
            max_record_seconds=_parse_float(source, "MVI_MAX_RECORD_SECONDS", 30.0),
            record_seconds=_parse_int(source, "MVI_RECORD_SECONDS", 8),
            mic_keyword=source.get("MVI_MIC_KEYWORD", "wh-1000xm4").strip(),
            mic_device_id=_parse_optional_int(source, "MVI_MIC_DEVICE_ID"),
            allow_fallback_mic=_parse_bool(
                source, "MVI_ALLOW_FALLBACK_MIC", True
            ),
            whisper_model_name=source.get("MVI_WHISPER_MODEL", "small").strip(),
            whisper_device=source.get("MVI_WHISPER_DEVICE", "cuda").strip().lower(),
            whisper_compute_type=source.get(
                "MVI_WHISPER_COMPUTE_TYPE", "float16"
            ).strip().lower(),
            whisper_fallback_device=source.get(
                "MVI_WHISPER_FALLBACK_DEVICE", "cpu"
            ).strip().lower(),
            whisper_fallback_compute_type=source.get(
                "MVI_WHISPER_FALLBACK_COMPUTE_TYPE", "int8"
            ).strip().lower(),
            whisper_language=_parse_optional_str(
                source, "MVI_WHISPER_LANGUAGE", None
            ),
            whisper_beam_size=_parse_int(source, "MVI_WHISPER_BEAM_SIZE", 5),
            whisper_vad_filter=_parse_bool(
                source, "MVI_WHISPER_VAD_FILTER", True
            ),
            whisper_local_files_only=_parse_bool(
                source, "MVI_WHISPER_LOCAL_ONLY", True
            ),
            stt_preload_on_startup=_parse_bool(
                source, "MVI_STT_PRELOAD", False
            ),
            stt_max_concurrent=_parse_int(
                source, "MVI_STT_MAX_CONCURRENT", 4
            ),
            stt_timeout_seconds=_parse_float(
                source, "MVI_STT_TIMEOUT_SECONDS", 30.0
            ),
            tts_enabled=_parse_bool(source, "MVI_TTS_ENABLED", True),
            tts_rate=_parse_int(source, "MVI_TTS_RATE", 0),
            tts_volume=_parse_int(source, "MVI_TTS_VOLUME", 100),
            tts_voice=tts_voice,
            medicare_base_url=source.get(
                "MVI_MEDICARE_BASE_URL", "http://127.0.0.1:5000"
            ).strip().rstrip("/"),
            medicare_timeout_seconds=_parse_float(
                source, "MVI_MEDICARE_TIMEOUT_SECONDS", 10.0
            ),
            medicare_appointments_path=source.get(
                "MVI_MEDICARE_APPOINTMENTS_PATH", "/api/appointments"
            ).strip(),
            medicare_doctors_path=source.get(
                "MVI_MEDICARE_DOCTORS_PATH", "/api/doctors"
            ).strip(),
            medicare_availability_path=source.get(
                "MVI_MEDICARE_AVAILABILITY_PATH",
                "/api/appointments/availability",
            ).strip(),
            auth_enabled=_parse_bool(source, "MVI_AUTH_ENABLED", True),
            environment=environment,
            jwt_secret=source.get("MVI_JWT_SECRET", "").strip(),
            jwt_issuer=_parse_optional_str(
                source, "MVI_JWT_ISSUER", None, lowercase=False
            ),
            jwt_audience=_parse_optional_str(
                source,
                "MVI_JWT_AUDIENCE",
                "medicare-pro-api",
                lowercase=False,
            ),
            keycloak_jwks_uri=_parse_optional_str(
                source, "MVI_KEYCLOAK_JWKS_URI", None, lowercase=False
            ),
            log_level=source.get("MVI_LOG_LEVEL", "INFO").strip().upper(),
            noise_suppression_enabled=_parse_bool(
                source, "MVI_NOISE_SUPPRESSION", False
            ),
            api_host=source.get("MVI_API_HOST", "127.0.0.1").strip(),
            api_port=_parse_int(source, "MVI_API_PORT", 8000),
            cors_origins=_parse_cors_origins(
                source, "MVI_CORS_ORIGINS", DEFAULT_CORS_ORIGINS
            ),
            session_idle_ttl_seconds=_parse_float(
                source, "MVI_SESSION_IDLE_TTL_SECONDS", 1800.0
            ),
            speak_rate_limit_per_minute=_parse_int(
                source, "MVI_SPEAK_RATE_LIMIT_PER_MINUTE", 30
            ),
            converse_rate_limit_per_minute=_parse_int(
                source, "MVI_CONVERSE_RATE_LIMIT_PER_MINUTE", 60
            ),
            transcribe_rate_limit_per_minute=_parse_int(
                source, "MVI_TRANSCRIBE_RATE_LIMIT_PER_MINUTE", 30
            ),
            state_db_path=state_db_path,
        )


def load_config(env: Mapping[str, str] | None = None) -> MVIConfig:
    """Load and validate MVI configuration."""
    return MVIConfig.from_env(env=env)
