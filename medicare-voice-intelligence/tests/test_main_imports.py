"""Tests for import safety and explicit entry point behavior in mvi.main."""

from __future__ import annotations

import importlib
import sys
from unittest.mock import MagicMock

import mvi.main as mvi_main
from mvi.config import MVIConfig
from mvi.stt import TranscriptionResult


def test_importing_mvi_main_has_no_hardware_or_model_side_effects(monkeypatch) -> None:
    query_mock = MagicMock(side_effect=AssertionError("query_devices called on import"))
    rec_mock = MagicMock(side_effect=AssertionError("sd.rec called on import"))
    whisper_mock = MagicMock(side_effect=AssertionError("WhisperModel called on import"))

    monkeypatch.setattr("sounddevice.query_devices", query_mock)
    monkeypatch.setattr("sounddevice.rec", rec_mock)
    monkeypatch.setattr("faster_whisper.WhisperModel", whisper_mock)

    reloaded = importlib.reload(mvi_main)
    assert reloaded is mvi_main
    query_mock.assert_not_called()
    rec_mock.assert_not_called()
    whisper_mock.assert_not_called()


def test_main_reports_configuration_error_cleanly(monkeypatch, capsys) -> None:
    monkeypatch.setenv("MVI_SAMPLE_RATE", "invalid")
    exit_code = mvi_main.main()
    captured = capsys.readouterr()

    assert exit_code == 1
    assert "MVI Configuration Error:" in captured.out
    assert "MVI_SAMPLE_RATE" in captured.out


def test_main_reports_startup_error_when_microphone_missing(monkeypatch, capsys) -> None:
    monkeypatch.setattr(
        mvi_main,
        "find_microphone",
        MagicMock(side_effect=RuntimeError("Sony WH-1000XM4 microphone not detected.")),
    )
    exit_code = mvi_main.main(MVIConfig())
    captured = capsys.readouterr()

    assert exit_code == 1
    assert "MVI Startup Error:" in captured.out
    assert "Sony WH-1000XM4 microphone not detected." in captured.out


def test_main_startup_and_clean_exit_with_mocked_runtime(monkeypatch, capsys) -> None:
    monkeypatch.setattr(mvi_main, "find_microphone", lambda _cfg: 14)
    monkeypatch.setattr(
        mvi_main.sd,
        "query_devices",
        lambda idx: {"name": f"Mock Device {idx}", "max_input_channels": 1},
    )
    monkeypatch.setattr(mvi_main, "load_whisper_model", lambda _cfg: MagicMock())
    monkeypatch.setattr(
        mvi_main,
        "listen",
        lambda _cfg, _mic, _mdl: TranscriptionResult(
            text="exit",
            language="en",
            language_probability=0.99,
            confidence=0.95,
            duration=0.8,
            device_used="cuda",
            compute_type_used="float16",
            segments_count=1,
        ),
    )

    exit_code = mvi_main.main(MVIConfig())
    captured = capsys.readouterr()

    assert exit_code == 0
    assert "MVI VOICE SESSION STARTED" in captured.out
    assert "Detected intent: exit" in captured.out
    assert "Voice session ended. Goodbye!" in captured.out
