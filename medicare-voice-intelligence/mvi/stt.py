"""Multilingual Faster-Whisper speech-to-text service with GPU/CPU fallback."""

from __future__ import annotations

import logging
import math
import os
import sys
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Union

import numpy as np
from faster_whisper import WhisperModel

from mvi.config import MVIConfig

logger = logging.getLogger(__name__)

_DLL_HANDLES: list[object] = []
_SUPPORTED_AUDIO_SUFFIXES = {".wav", ".mp3", ".m4a", ".ogg", ".flac", ".webm", ".aac"}
_GPU_ERROR_MARKERS = (
    "cuda",
    "cublas",
    "cudnn",
    "ctranslate2",
    "out of memory",
    "no kernel image",
    "driver version",
    "cannot load symbol",
    "dll",
    "gpu",
    "nvrtc",
)


class STTError(RuntimeError):
    """Raised when speech-to-text initialization or transcription fails."""


class InvalidAudioError(STTError):
    """Raised when caller-supplied audio input is missing, empty, or malformed."""


def _is_recoverable_gpu_error(exc: Exception) -> bool:
    """Return True only for genuine CUDA/CTranslate2 device/runtime failures."""
    if isinstance(
        exc,
        (
            InvalidAudioError,
            FileNotFoundError,
            IsADirectoryError,
            PermissionError,
            ValueError,
            TypeError,
        ),
    ):
        return False
    msg = str(exc).lower()
    return any(marker in msg for marker in _GPU_ERROR_MARKERS)


@dataclass(frozen=True)
class SegmentTimestamp:
    """Timestamped Whisper transcription segment."""

    start: float
    end: float
    text: str
    confidence: float


@dataclass(frozen=True)
class TranscriptionResult:
    """Structured output from Whisper transcription."""

    text: str
    language: str
    language_probability: float
    confidence: float
    duration: float
    device_used: str
    compute_type_used: str
    segments_count: int
    segments: tuple[SegmentTimestamp, ...] = ()
    low_confidence: bool = False


def configure_cuda_dlls(venv_dir: Path) -> list[Path]:
    """Register CUDA 12 and CTranslate2 DLL directories on Windows when present."""
    candidate_roots = [Path(sys.prefix) / "Lib" / "site-packages"]
    venv_site = venv_dir / "Lib" / "site-packages"
    if venv_site not in candidate_roots:
        candidate_roots.append(venv_site)

    rel_dirs = [
        Path("nvidia") / "cublas" / "bin",
        Path("nvidia") / "cuda_runtime" / "bin",
        Path("nvidia") / "cuda_nvrtc" / "bin",
        Path("nvidia") / "cudnn" / "bin",
        Path("ctranslate2"),
        Path("torch") / "lib",
    ]

    configured: list[Path] = []
    current_path = os.environ.get("PATH", "")
    path_parts = current_path.split(os.pathsep) if current_path else []

    for site_packages in candidate_roots:
        for rel in rel_dirs:
            directory = site_packages / rel
            if directory.is_dir() and directory not in configured:
                if hasattr(os, "add_dll_directory"):
                    _DLL_HANDLES.append(os.add_dll_directory(str(directory)))
                dir_str = str(directory)
                if dir_str not in path_parts:
                    path_parts.insert(0, dir_str)
                configured.append(directory)

    os.environ["PATH"] = os.pathsep.join(path_parts)
    return configured


def find_cached_whisper_models(cache_dir: Path | None = None) -> list[str]:
    """Inspect local Hugging Face cache for existing Systran faster-whisper models."""
    hub_dir = cache_dir or (Path.home() / ".cache" / "huggingface" / "hub")
    if not hub_dir.is_dir():
        return []
    prefix = "models--Systran--faster-whisper-"
    models: list[str] = []
    for entry in sorted(hub_dir.iterdir()):
        if entry.is_dir() and entry.name.startswith(prefix):
            models.append(entry.name[len(prefix) :])
    return models


def _compute_confidence(avg_logprobs: list[float], no_speech_probs: list[float]) -> float:
    """Estimate normalized [0.0, 1.0] transcription confidence from Whisper segment stats."""
    if not avg_logprobs:
        return 0.0
    mean_logprob = sum(avg_logprobs) / len(avg_logprobs)
    prob = math.exp(max(-10.0, min(0.0, mean_logprob)))
    if no_speech_probs:
        mean_no_speech = sum(no_speech_probs) / len(no_speech_probs)
        prob *= max(0.0, min(1.0, 1.0 - mean_no_speech))
    return round(max(0.0, min(1.0, prob)), 4)


class STTService:
    """Manages Faster-Whisper model loading, thread-safe GPU->CPU fallback, and transcription."""

    def __init__(self, config: MVIConfig) -> None:
        self.config = config
        self.model: WhisperModel | None = None
        self.device_used: str = config.whisper_device
        self.compute_type_used: str = config.whisper_compute_type
        self._lifecycle_lock = threading.RLock()

    def load(self) -> None:
        """Load Whisper model on primary device, falling back to CPU on CUDA errors."""
        with self._lifecycle_lock:
            if self.model is not None:
                return
            if self.config.whisper_device != "cpu":
                configure_cuda_dlls(self.config.venv_dir)

            try:
                self.model = self._instantiate_model(
                    device=self.config.whisper_device,
                    compute_type=self.config.whisper_compute_type,
                )
                self.device_used = self.config.whisper_device
                self.compute_type_used = self.config.whisper_compute_type
            except Exception as primary_err:
                if self.config.whisper_device == "cpu" or not _is_recoverable_gpu_error(primary_err):
                    raise STTError(
                        f"Failed to load Whisper model '{self.config.whisper_model_name}': {type(primary_err).__name__}"
                    ) from primary_err

                logger.warning(
                    "GPU Whisper initialization failed (%s); falling back to %s (%s)",
                    type(primary_err).__name__,
                    self.config.whisper_fallback_device,
                    self.config.whisper_fallback_compute_type,
                )
                self._load_fallback(primary_err)

    def _instantiate_model(self, device: str, compute_type: str) -> WhisperModel:
        return WhisperModel(
            self.config.whisper_model_name,
            device=device,
            compute_type=compute_type,
            local_files_only=self.config.whisper_local_files_only,
        )

    def _load_fallback(self, cause: Exception, *, failed_model: WhisperModel | None = None) -> None:
        with self._lifecycle_lock:
            if (
                failed_model is not None
                and self.model is not None
                and self.model is not failed_model
                and self.device_used == self.config.whisper_fallback_device
            ):
                return
            try:
                self.model = self._instantiate_model(
                    device=self.config.whisper_fallback_device,
                    compute_type=self.config.whisper_fallback_compute_type,
                )
                self.device_used = self.config.whisper_fallback_device
                self.compute_type_used = self.config.whisper_fallback_compute_type
            except Exception as fallback_err:
                raise STTError(
                    f"Failed to load Whisper model on both primary ({type(cause).__name__}) "
                    f"and fallback ({type(fallback_err).__name__}) devices."
                ) from fallback_err

    @staticmethod
    def _validate_audio_input(audio: Union[np.ndarray, str, Path]) -> Union[np.ndarray, str]:
        if isinstance(audio, (str, Path)):
            path = Path(audio)
            if not path.is_file():
                raise InvalidAudioError(f"Audio file not found: {path.name}")
            suffix = path.suffix.lower()
            if suffix and suffix not in _SUPPORTED_AUDIO_SUFFIXES:
                raise InvalidAudioError(f"Unsupported audio file extension: {suffix}")
            if path.stat().st_size == 0:
                raise InvalidAudioError("Audio file is empty.")
            return str(path)
        if isinstance(audio, np.ndarray):
            if audio.size == 0:
                raise InvalidAudioError("Audio array is empty.")
            if audio.ndim not in (1, 2):
                raise InvalidAudioError(f"Audio array must be 1D or 2D, got {audio.ndim}D.")
            if not np.isfinite(audio).all():
                raise InvalidAudioError("Audio array contains NaN or Inf values.")
            return audio
        raise InvalidAudioError(f"Unsupported audio input type: {type(audio).__name__}")

    def transcribe(
        self, audio: Union[np.ndarray, str, Path]
    ) -> TranscriptionResult:
        """Transcribe audio array or file path with thread-safe GPU->CPU fallback."""
        target = self._validate_audio_input(audio)

        with self._lifecycle_lock:
            if self.model is None:
                self.load()
            model = self.model
            device_snapshot = self.device_used

        assert model is not None
        try:
            return self._run_transcribe(model, target)
        except InvalidAudioError:
            raise
        except Exception as err:
            if device_snapshot != "cpu" and _is_recoverable_gpu_error(err):
                logger.warning(
                    "GPU inference failed (%s); switching STTService to %s",
                    type(err).__name__,
                    self.config.whisper_fallback_device,
                )
                self._load_fallback(err, failed_model=model)
                with self._lifecycle_lock:
                    fallback_model = self.model
                assert fallback_model is not None
                return self._run_transcribe(fallback_model, target)
            if isinstance(err, (FileNotFoundError, ValueError, EOFError)):
                raise InvalidAudioError(f"Invalid or unreadable audio input: {type(err).__name__}") from err
            raise STTError(f"Transcription failed: {type(err).__name__}") from err

    def _run_transcribe(
        self,
        model: WhisperModel,
        target: Union[np.ndarray, str],
        *,
        language_override: str | None = None,
    ) -> TranscriptionResult:
        chosen_lang = (
            language_override
            if language_override is not None
            else self.config.whisper_language
        )
        kwargs: dict = {
            "language": chosen_lang,
            "beam_size": self.config.whisper_beam_size,
            "vad_filter": self.config.whisper_vad_filter,
            "condition_on_previous_text": False,
            "no_speech_threshold": 0.6,
            "log_prob_threshold": -1.0,
            "compression_ratio_threshold": 2.4,
        }
        if getattr(self.config, "whisper_initial_prompt", None):
            kwargs["initial_prompt"] = self.config.whisper_initial_prompt

        segments_iter, info = model.transcribe(target, **kwargs)
        segments = list(segments_iter)
        detected_lang = str(getattr(info, "language", "unknown"))
        lang_prob = round(float(getattr(info, "language_probability", 0.0)), 4)

        # Confidence-based language fallback: if auto-detect picks an unsupported
        # language (e.g. Indonesian 'id' on noisy Bluetooth audio) with non-high
        # certainty, re-decode with configured fallback language (e.g. 'en').
        allowed = tuple(getattr(self.config, "whisper_allowed_languages", ("en", "hi", "kn")))
        fallback_lang = getattr(self.config, "whisper_fallback_language", "en")
        if (
            chosen_lang is None
            and allowed
            and detected_lang not in allowed
            and fallback_lang
            and lang_prob < 0.85
        ):
            return self._run_transcribe(model, target, language_override=fallback_lang)

        text = " ".join(seg.text.strip() for seg in segments if seg.text).strip()
        avg_logprobs = [float(getattr(seg, "avg_logprob", 0.0)) for seg in segments]
        no_speech_probs = [
            float(getattr(seg, "no_speech_prob", 0.0)) for seg in segments
        ]
        overall_conf = _compute_confidence(avg_logprobs, no_speech_probs)
        timestamped = tuple(
            SegmentTimestamp(
                start=round(float(getattr(seg, "start", 0.0)), 2),
                end=round(float(getattr(seg, "end", 0.0)), 2),
                text=str(getattr(seg, "text", "")).strip(),
                confidence=_compute_confidence(
                    [float(getattr(seg, "avg_logprob", 0.0))],
                    [float(getattr(seg, "no_speech_prob", 0.0))],
                ),
            )
            for seg in segments
            if getattr(seg, "text", "").strip()
        )
        threshold = getattr(self.config, "whisper_confidence_threshold", 0.45)

        return TranscriptionResult(
            text=text,
            language=detected_lang,
            language_probability=lang_prob,
            confidence=overall_conf,
            duration=round(float(getattr(info, "duration", 0.0)), 3),
            device_used=self.device_used,
            compute_type_used=self.compute_type_used,
            segments_count=len(segments),
            segments=timestamped,
            low_confidence=(overall_conf < threshold) or (not text),
        )
