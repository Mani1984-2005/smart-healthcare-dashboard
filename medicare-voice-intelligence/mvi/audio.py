"""Audio device selection and VAD-based speech capture for MVI."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
import queue
import time

import numpy as np
import sounddevice as sd

from mvi.config import MVIConfig
from mvi.noise_suppression import is_valid_noise_profile


HOST_API_PRIORITY = {
    "windows wasapi": 0,
    "windows wdm-ks": 1,
    "windows directsound": 2,
    "mme": 3,
}


class AudioDeviceError(RuntimeError):
    """Raised when no compatible microphone device can be found or opened."""


class AudioCaptureError(RuntimeError):
    """Raised when audio capture fails during recording."""


@dataclass(frozen=True)
class AudioDeviceCandidate:
    """Ranked microphone device candidate."""

    index: int
    name: str
    hostapi_name: str
    default_samplerate: float
    max_input_channels: int
    priority_key: tuple[int, int, int]


@dataclass(frozen=True)
class AudioRecording:
    """Captured audio utterance with signal diagnostics."""

    samples: np.ndarray
    sample_rate: int
    duration_seconds: float
    rms: float
    device_id: int


def compute_rms(samples: np.ndarray) -> float:
    """Return root-mean-square energy for a 1D/ND audio array."""
    if samples.size == 0:
        return 0.0
    return float(np.sqrt(np.mean(np.square(samples.astype(np.float32)))))


def preprocess_audio(samples: np.ndarray) -> np.ndarray:
    """Remove DC offset and safely normalize peak amplitude without amplifying silence."""
    arr = np.asarray(samples, dtype=np.float32).reshape(-1)
    if arr.size == 0:
        return arr
    centered = arr - float(np.mean(arr))
    peak = float(np.max(np.abs(centered)))
    if peak > 0.99:
        centered = (centered / peak) * 0.95
    return centered.astype(np.float32)


def validate_recording(
    samples: np.ndarray, sample_rate: int, rms_threshold: float, device_id: int
) -> AudioRecording:
    """Validate audio buffer finiteness and non-silence via RMS."""
    flat = np.asarray(samples, dtype=np.float32).reshape(-1)
    if flat.size == 0:
        raise AudioCaptureError("Recorded audio buffer is empty.")
    if not np.isfinite(flat).all():
        raise AudioCaptureError("Recorded audio contains NaN or Inf samples.")

    rms = compute_rms(flat)
    duration = float(flat.size) / float(sample_rate)
    if rms < rms_threshold:
        raise AudioCaptureError(
            f"Silent recording rejected (RMS={rms:.6f} < threshold={rms_threshold:.6f})."
        )

    return AudioRecording(
        samples=preprocess_audio(flat),
        sample_rate=sample_rate,
        duration_seconds=duration,
        rms=rms,
        device_id=device_id,
    )


def _hostapi_rank(hostapi_name: str) -> int:
    return HOST_API_PRIORITY.get(hostapi_name.strip().lower(), 99)


def rank_microphone_candidates(
    config: MVIConfig,
    devices: list[dict] | None = None,
    hostapis: list[dict] | None = None,
) -> list[AudioDeviceCandidate]:
    """Rank input devices prioritizing Sony WH-1000XM4, Windows WASAPI, and native 16 kHz."""
    all_devices = list(sd.query_devices()) if devices is None else devices
    all_hostapis = list(sd.query_hostapis()) if hostapis is None else hostapis

    keyword = config.mic_keyword.lower()
    matched: list[AudioDeviceCandidate] = []
    fallback: list[AudioDeviceCandidate] = []

    for index, device in enumerate(all_devices):
        max_in = int(device.get("max_input_channels", 0))
        if max_in < config.channels:
            continue

        name = str(device.get("name", ""))
        hostapi_idx = int(device.get("hostapi", -1))
        hostapi_name = (
            str(all_hostapis[hostapi_idx].get("name", ""))
            if 0 <= hostapi_idx < len(all_hostapis)
            else "unknown"
        )
        default_sr = float(device.get("default_samplerate", 0.0))
        sr_mismatch = 0 if abs(default_sr - float(config.sample_rate)) < 1.0 else 1
        rank = (_hostapi_rank(hostapi_name), sr_mismatch, index)

        candidate = AudioDeviceCandidate(
            index=index,
            name=name,
            hostapi_name=hostapi_name,
            default_samplerate=default_sr,
            max_input_channels=max_in,
            priority_key=rank,
        )

        if keyword in name.lower():
            matched.append(candidate)
        elif config.allow_fallback_mic:
            fallback.append(candidate)

    matched.sort(key=lambda item: item.priority_key)
    fallback.sort(key=lambda item: item.priority_key)
    return matched + fallback


def select_microphone(config: MVIConfig) -> AudioDeviceCandidate:
    """Select and validate the best compatible microphone device."""
    if config.mic_device_id is not None:
        device = sd.query_devices(config.mic_device_id)
        hostapi_name = sd.query_hostapis(int(device["hostapi"]))["name"]
        sd.check_input_settings(
            device=config.mic_device_id,
            channels=config.channels,
            samplerate=config.sample_rate,
            dtype="float32",
        )
        return AudioDeviceCandidate(
            index=config.mic_device_id,
            name=str(device["name"]),
            hostapi_name=str(hostapi_name),
            default_samplerate=float(device["default_samplerate"]),
            max_input_channels=int(device["max_input_channels"]),
            priority_key=(0, 0, config.mic_device_id),
        )

    candidates = rank_microphone_candidates(config)
    if not candidates:
        raise AudioDeviceError(
            "No input microphone devices detected. Check your audio/Bluetooth connection."
        )

    errors: list[str] = []
    for candidate in candidates:
        try:
            sd.check_input_settings(
                device=candidate.index,
                channels=config.channels,
                samplerate=config.sample_rate,
                dtype="float32",
            )
            # Short callback-based InputStream probe (compatible with WDM-KS device 30)
            probe_q: queue.Queue[np.ndarray] = queue.Queue()

            def _probe_cb(indata, _frames, _time_info, _status) -> None:
                probe_q.put(np.asarray(indata, dtype=np.float32).copy())

            with sd.InputStream(
                samplerate=config.sample_rate,
                channels=config.channels,
                dtype="float32",
                device=candidate.index,
                blocksize=1024,
                callback=_probe_cb,
            ):
                time.sleep(0.25)

            probe_chunks: list[np.ndarray] = []
            while not probe_q.empty():
                probe_chunks.append(probe_q.get_nowait())
            if not probe_chunks:
                raise AudioCaptureError("Callback stream produced no audio frames during probe.")
            probe = np.concatenate(probe_chunks)
            if not np.isfinite(probe).all():
                raise AudioCaptureError("Non-finite samples during device probe.")
            return candidate
        except Exception as exc:
            errors.append(
                f"[{candidate.index}] {candidate.name} ({candidate.hostapi_name}): {exc}"
            )

    raise AudioDeviceError(
        "Microphone(s) detected, but none passed 16 kHz stream validation: "
        + "; ".join(errors[:4])
    )


def record_utterance(config: MVIConfig, device_id: int) -> AudioRecording | None:
    """
    Record a single user utterance using callback-based InputStream and Voice Activity Detection.

    Returns None when no speech is detected before listen_timeout_seconds.
    Raises AudioCaptureError if captured audio fails validation or stream errors occur.
    """
    blocksize = 1024
    block_seconds = float(blocksize) / float(config.sample_rate)
    pre_roll_chunks = max(1, int(round(0.4 / block_seconds)))
    min_speech_chunks = max(1, int(round(config.min_speech_seconds / block_seconds)))
    silence_chunks_limit = max(1, int(round(config.silence_duration_seconds / block_seconds)))
    timeout_chunks = max(1, int(round(config.listen_timeout_seconds / block_seconds)))
    max_chunks = max(1, int(round(config.max_record_seconds / block_seconds)))

    pre_roll: deque[np.ndarray] = deque(maxlen=pre_roll_chunks)
    captured_chunks: list[np.ndarray] = []
    audio_queue: queue.Queue[np.ndarray] = queue.Queue()

    speech_started = False
    speech_chunks = 0
    trailing_silence_chunks = 0
    noise_rms_samples: list[float] = []

    def _audio_callback(indata, _frames, _time_info, _status) -> None:
        audio_queue.put(np.asarray(indata, dtype=np.float32).reshape(-1).copy())

    try:
        with sd.InputStream(
            samplerate=config.sample_rate,
            channels=config.channels,
            dtype="float32",
            device=device_id,
            blocksize=blocksize,
            callback=_audio_callback,
        ):
            for idx in range(max_chunks):
                try:
                    chunk = audio_queue.get(timeout=max(1.0, block_seconds * 10.0))
                except queue.Empty as exc:
                    raise AudioCaptureError(
                        f"Audio callback timed out waiting for frames on device {device_id}."
                    ) from exc

                if not np.isfinite(chunk).all():
                    raise AudioCaptureError("Audio stream produced non-finite samples.")

                chunk_rms = compute_rms(chunk)
                # Adaptive VAD threshold: protect against high ambient noise floor on Bluetooth HFP
                noise_floor = (
                    float(np.median(noise_rms_samples)) if noise_rms_samples else 0.0
                )
                effective_vad_threshold = max(
                    config.vad_rms_threshold, noise_floor * 2.2
                )

                if not speech_started:
                    pre_roll.append(chunk)
                    if chunk_rms >= effective_vad_threshold:
                        speech_started = True
                        captured_chunks.extend(pre_roll)
                        speech_chunks = 1
                        trailing_silence_chunks = 0
                    else:
                        if chunk_rms < config.vad_rms_threshold * 1.5:
                            noise_rms_samples.append(chunk_rms)
                            if len(noise_rms_samples) > 15:
                                noise_rms_samples.pop(0)
                        if idx + 1 >= timeout_chunks:
                            return None
                else:
                    captured_chunks.append(chunk)
                    if chunk_rms >= effective_vad_threshold:
                        speech_chunks += 1
                        trailing_silence_chunks = 0
                    else:
                        trailing_silence_chunks += 1
                        if (
                            speech_chunks >= min_speech_chunks
                            and trailing_silence_chunks >= silence_chunks_limit
                        ):
                            break
    except AudioCaptureError:
        raise
    except Exception as exc:
        raise AudioCaptureError(
            f"Microphone recording failed on device {device_id}: {exc}"
        ) from exc

    if not speech_started or not captured_chunks:
        return None

    combined = np.concatenate(captured_chunks)
    return validate_recording(
        samples=combined,
        sample_rate=config.sample_rate,
        rms_threshold=config.rms_threshold,
        device_id=device_id,
    )


def calibrate_noise_profile(
    config: MVIConfig,
    device_id: int,
    duration_seconds: float = 1.5,
) -> np.ndarray | None:
    """
    Capture an explicit background-noise calibration sample while the user is silent.

    Uses callback-based InputStream (compatible with WDM-KS) and returns None if
    calibration fails or is unsuitable so the recording workflow can continue safely.
    """
    if duration_seconds <= 0 or config.sample_rate <= 0:
        return None

    blocksize = 1024
    block_seconds = float(blocksize) / float(config.sample_rate)
    target_chunks = max(1, int(round(duration_seconds / block_seconds)))
    captured: list[np.ndarray] = []
    audio_queue: queue.Queue[np.ndarray] = queue.Queue()

    def _cal_callback(indata, _frames, _time_info, _status) -> None:
        audio_queue.put(np.asarray(indata, dtype=np.float32).reshape(-1).copy())

    try:
        with sd.InputStream(
            samplerate=config.sample_rate,
            channels=config.channels,
            dtype="float32",
            device=device_id,
            blocksize=blocksize,
            callback=_cal_callback,
        ):
            for _ in range(target_chunks):
                chunk = audio_queue.get(timeout=max(1.0, block_seconds * 10.0))
                if not np.isfinite(chunk).all():
                    return None
                captured.append(chunk)
    except Exception:
        return None

    if not captured:
        return None

    profile = np.concatenate(captured).astype(np.float32, copy=False)
    valid, _ = is_valid_noise_profile(profile, config.sample_rate)
    return profile if valid else None
