"""Unit tests for mvi.audio (device ranking, RMS validation, VAD recording)."""

from __future__ import annotations

import numpy as np
import pytest

from mvi.audio import (
    AudioCaptureError,
    AudioDeviceError,
    rank_microphone_candidates,
    record_utterance,
    select_microphone,
    validate_recording,
)
from mvi.config import MVIConfig


def test_rank_microphone_candidates_prefers_wasapi_16khz_over_mme() -> None:
    hostapis = [
        {"name": "MME"},
        {"name": "Windows DirectSound"},
        {"name": "Windows WASAPI"},
        {"name": "Windows WDM-KS"},
    ]
    devices = [
        {"name": "Microphone Array (Realtek)", "max_input_channels": 2, "hostapi": 0, "default_samplerate": 44100.0},
        {"name": "Headset (WH-1000XM4)", "max_input_channels": 1, "hostapi": 0, "default_samplerate": 44100.0},
        {"name": "Headset (WH-1000XM4)", "max_input_channels": 1, "hostapi": 1, "default_samplerate": 44100.0},
        {"name": "Headset (WH-1000XM4)", "max_input_channels": 1, "hostapi": 2, "default_samplerate": 16000.0},
        {"name": "Headset (WH-1000XM4)", "max_input_channels": 1, "hostapi": 3, "default_samplerate": 16000.0},
    ]

    ranked = rank_microphone_candidates(MVIConfig(), devices=devices, hostapis=hostapis)
    assert ranked[0].index == 3
    assert ranked[0].hostapi_name == "Windows WASAPI"
    assert ranked[0].default_samplerate == 16000.0
    assert ranked[1].index == 4
    assert ranked[1].hostapi_name == "Windows WDM-KS"
    assert ranked[-1].index == 0  # Fallback non-Sony mic comes last


def test_validate_recording_rejects_silent_and_non_finite_audio() -> None:
    silent = np.zeros(16000, dtype=np.float32)
    with pytest.raises(AudioCaptureError, match="Silent recording rejected"):
        validate_recording(silent, 16000, rms_threshold=0.002, device_id=14)

    nan_audio = np.array([0.1, np.nan, 0.2], dtype=np.float32)
    with pytest.raises(AudioCaptureError, match="NaN or Inf"):
        validate_recording(nan_audio, 16000, rms_threshold=0.002, device_id=14)

    voiced = np.full(16000, 0.05, dtype=np.float32)
    rec = validate_recording(voiced, 16000, rms_threshold=0.002, device_id=14)
    assert rec.rms == pytest.approx(0.05, rel=1e-3)
    assert rec.duration_seconds == pytest.approx(1.0)


def test_select_microphone_raises_when_no_devices_exist(monkeypatch) -> None:
    monkeypatch.setattr("sounddevice.query_devices", lambda: [])
    monkeypatch.setattr("sounddevice.query_hostapis", lambda: [])
    with pytest.raises(AudioDeviceError, match="No input microphone devices detected"):
        select_microphone(MVIConfig())


def test_record_utterance_vad_stops_after_trailing_silence(monkeypatch) -> None:
    chunks = (
        [np.zeros((1024, 1), dtype=np.float32) for _ in range(3)]  # pre-speech silence
        + [np.full((1024, 1), 0.05, dtype=np.float32) for _ in range(8)]  # ~0.5s speech
        + [np.zeros((1024, 1), dtype=np.float32) for _ in range(20)]  # trailing silence
    )

    class FakeInputStream:
        def __init__(self, **kwargs) -> None:
            self.callback = kwargs["callback"]
            self.blocksize = kwargs["blocksize"]

        def __enter__(self):
            for chunk in chunks:
                self.callback(chunk, self.blocksize, None, False)
            return self

        def __exit__(self, *_args) -> None:
            return None

    monkeypatch.setattr("sounddevice.InputStream", FakeInputStream)
    cfg = MVIConfig(
        sample_rate=16000,
        min_speech_seconds=0.3,
        silence_duration_seconds=0.5,
        listen_timeout_seconds=2.0,
        max_record_seconds=10.0,
    )
    rec = record_utterance(cfg, device_id=30)
    assert rec is not None
    assert rec.rms > 0.01
    assert 0.8 <= rec.duration_seconds <= 1.8


def test_record_utterance_returns_none_on_listen_timeout(monkeypatch) -> None:
    class SilentStream:
        def __init__(self, **kwargs) -> None:
            self.callback = kwargs["callback"]
            self.blocksize = kwargs["blocksize"]

        def __enter__(self):
            for _ in range(20):
                self.callback(np.zeros((self.blocksize, 1), dtype=np.float32), self.blocksize, None, False)
            return self

        def __exit__(self, *_args) -> None:
            return None

    monkeypatch.setattr("sounddevice.InputStream", SilentStream)
    cfg = MVIConfig(listen_timeout_seconds=0.4, max_record_seconds=2.0)
    assert record_utterance(cfg, device_id=30) is None
