"""Optional offline spectral noise suppression for MVI."""

from __future__ import annotations

from dataclasses import dataclass
import numpy as np
from scipy import signal


@dataclass(frozen=True)
class EnhancementResult:
    """Result of optional offline audio enhancement before STT."""

    samples: np.ndarray
    applied: bool
    reason: str


def is_valid_noise_profile(
    noise_profile: np.ndarray | None,
    sample_rate: int,
    *,
    max_rms: float = 0.15,
    max_peak: float = 0.90,
) -> tuple[bool, str]:
    """Validate an explicitly calibrated background-noise profile."""
    if noise_profile is None:
        return False, "missing_noise_profile"
    if sample_rate <= 0:
        return False, "invalid_sample_rate"

    try:
        noise = np.asarray(noise_profile, dtype=np.float32).reshape(-1)
    except Exception:
        return False, "invalid_noise_profile"

    min_samples = max(512, int(sample_rate * 0.25))
    if noise.size < min_samples:
        return False, "insufficient_noise_profile"
    if not np.isfinite(noise).all():
        return False, "non_finite_noise_profile"

    rms = float(np.sqrt(np.mean(noise ** 2)))
    if rms < 1e-6:
        return False, "silent_noise_profile"
    if rms > max_rms or float(np.max(np.abs(noise))) > max_peak:
        return False, "noise_profile_too_loud"

    return True, "valid"


def enhance_audio(
    samples: np.ndarray,
    sample_rate: int,
    *,
    enabled: bool,
    noise_profile: np.ndarray | None,
    strength: float = 1.0,
    spectral_floor: float = 0.20,
) -> EnhancementResult:
    """
    Safely apply optional noise suppression between recording validation and STT.

    Always returns a finite 1D float32 array matching the original length, falling
    back to the original recording on any invalid input, clipping, or failure.
    """
    original = np.asarray(samples, dtype=np.float32).reshape(-1)

    if not enabled:
        return EnhancementResult(samples=original, applied=False, reason="disabled")

    if sample_rate <= 0:
        return EnhancementResult(samples=original, applied=False, reason="invalid_sample_rate")

    if original.size < 512:
        return EnhancementResult(samples=original, applied=False, reason="insufficient_audio")

    if not np.isfinite(original).all():
        return EnhancementResult(samples=original, applied=False, reason="non_finite_input")

    valid_profile, profile_reason = is_valid_noise_profile(noise_profile, sample_rate)
    if not valid_profile or noise_profile is None:
        return EnhancementResult(samples=original, applied=False, reason=profile_reason)

    try:
        enhanced = suppress_background_noise(
            original,
            noise_profile,
            sample_rate,
            strength=strength,
            spectral_floor=spectral_floor,
        )
        enhanced = np.asarray(enhanced, dtype=np.float32).reshape(-1)
    except Exception:
        return EnhancementResult(samples=original.copy(), applied=False, reason="processing_error")

    if enhanced.shape != original.shape or enhanced.dtype != np.float32:
        return EnhancementResult(samples=original.copy(), applied=False, reason="invalid_output_shape")

    if not np.isfinite(enhanced).all():
        return EnhancementResult(samples=original.copy(), applied=False, reason="non_finite_output")

    if float(np.max(np.abs(enhanced))) > 0.99:
        return EnhancementResult(samples=original.copy(), applied=False, reason="output_clipping")

    orig_rms = float(np.sqrt(np.mean(original ** 2)))
    enh_rms = float(np.sqrt(np.mean(enhanced ** 2)))
    if orig_rms > 0.0 and enh_rms < 0.10 * orig_rms:
        return EnhancementResult(samples=original.copy(), applied=False, reason="excessive_attenuation")

    if np.array_equal(enhanced, original):
        return EnhancementResult(samples=original.copy(), applied=False, reason="skipped_by_suppressor")

    return EnhancementResult(samples=enhanced, applied=True, reason="applied")


def suppress_background_noise(
    samples: np.ndarray,
    noise_profile: np.ndarray,
    sample_rate: int,
    *,
    strength: float = 1.0,
    spectral_floor: float = 0.20,
) -> np.ndarray:
    """
    Apply conservative spectral subtraction using a noise-only reference.

    Returns the original audio unchanged when the inputs are unsuitable
    or processing fails. The caller is responsible for supplying a
    background-only noise profile recorded at the same sample rate.
    """
    original = np.asarray(samples, dtype=np.float32).reshape(-1)

    try:
        noise = np.asarray(noise_profile, dtype=np.float32).reshape(-1)

        if original.size < 512 or noise.size < int(sample_rate * 0.25):
            return original.copy()

        if sample_rate <= 0:
            return original.copy()

        if not np.isfinite(original).all() or not np.isfinite(noise).all():
            return original.copy()

        if not 0.0 <= strength <= 2.0:
            return original.copy()

        if not 0.05 <= spectral_floor <= 1.0:
            return original.copy()

        if float(np.sqrt(np.mean(noise ** 2))) < 1e-6:
            return original.copy()

        nperseg = 512
        noverlap = 384

        _, _, noise_stft = signal.stft(
            noise,
            fs=sample_rate,
            window="hann",
            nperseg=nperseg,
            noverlap=noverlap,
            boundary="zeros",
        )

        _, _, audio_stft = signal.stft(
            original,
            fs=sample_rate,
            window="hann",
            nperseg=nperseg,
            noverlap=noverlap,
            boundary="zeros",
        )

        noise_power = np.mean(np.abs(noise_stft) ** 2, axis=1, keepdims=True)
        audio_power = np.abs(audio_stft) ** 2

        estimated_clean_power = np.maximum(
            audio_power - strength * noise_power,
            (spectral_floor ** 2) * audio_power,
        )

        mask = np.sqrt(
            estimated_clean_power / (audio_power + 1e-12)
        )

        enhanced_stft = audio_stft * mask

        _, enhanced = signal.istft(
            enhanced_stft,
            fs=sample_rate,
            window="hann",
            nperseg=nperseg,
            noverlap=noverlap,
            input_onesided=True,
            boundary=True,
        )

        enhanced = np.asarray(enhanced, dtype=np.float32).reshape(-1)

        if not np.isfinite(enhanced).all():
            return original.copy()

        if enhanced.size < original.size:
            enhanced = np.pad(
                enhanced,
                (0, original.size - enhanced.size),
            )
        else:
            enhanced = enhanced[:original.size]

        if float(np.sqrt(np.mean(enhanced ** 2))) < (
            0.10 * float(np.sqrt(np.mean(original ** 2)))
        ):
            return original.copy()

        return enhanced.astype(np.float32, copy=False)

    except Exception:
        return original.copy()
