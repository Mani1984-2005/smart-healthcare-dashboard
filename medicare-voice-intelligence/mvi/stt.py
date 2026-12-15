"""Multilingual Faster-Whisper speech-to-text service with GPU/CPU fallback."""

from __future__ import annotations

import math
import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Union

import numpy as np
from faster_whisper import WhisperModel

from mvi.config import MVIConfig


_DLL_HANDLES: list[object] = []


class STTError(RuntimeError):
    """Raised when speech-to-text initialization or transcription fails."""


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
    """Manages Faster-Whisper model loading, GPU->CPU fallback, and transcription."""

    def __init__(self, config: MVIConfig) -> None:
        self.config = config
        self.model: WhisperModel | None = None
        self.device_used: str = config.whisper_device
        self.compute_type_used: str = config.whisper_compute_type

    def load(self) -> None:
        """Load Whisper model on primary device, falling back to CPU on CUDA errors."""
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
            if self.config.whisper_device == "cpu":
                raise STTError(
                    f"Failed to load Whisper model '{self.config.whisper_model_name}' on CPU: {primary_err}"
                ) from primary_err

            print(
                f"MVI Warning: GPU Whisper initialization failed ({primary_err}). "
                f"Falling back to {self.config.whisper_fallback_device} "
                f"({self.config.whisper_fallback_compute_type})..."
            )
            self._load_fallback(primary_err)

    def _instantiate_model(self, device: str, compute_type: str) -> WhisperModel:
        return WhisperModel(
            self.config.whisper_model_name,
            device=device,
            compute_type=compute_type,
            local_files_only=self.config.whisper_local_files_only,
        )

    def _load_fallback(self, cause: Exception) -> None:
        try:
            self.model = self._instantiate_model(
                device=self.config.whisper_fallback_device,
                compute_type=self.config.whisper_fallback_compute_type,
            )
            self.device_used = self.config.whisper_fallback_device
            self.compute_type_used = self.config.whisper_fallback_compute_type
        except Exception as fallback_err:
            raise STTError(
                f"Failed to load Whisper model on both primary ({cause}) "
                f"and fallback ({fallback_err}) devices."
            ) from fallback_err

    def transcribe(
        self, audio: Union[np.ndarray, str, Path]
    ) -> TranscriptionResult:
        """Transcribe audio array or file path with automatic language detection and CPU fallback."""
        if self.model is None:
            self.load()

        assert self.model is not None
        target: Union[np.ndarray, str] = (
            str(audio) if isinstance(audio, Path) else audio
        )

        try:
            return self._run_transcribe(self.model, target)
        except Exception as err:
            if self.device_used != "cpu":
                print(
                    f"MVI Warning: GPU inference failed ({err}). "
                    f"Switching to {self.config.whisper_fallback_device}..."
                )
                self._load_fallback(err)
                assert self.model is not None
                return self._run_transcribe(self.model, target)
            raise STTError(f"Transcription failed: {err}") from err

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
