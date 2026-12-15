"""Unit and integration tests for mvi.tts and the full voice pipeline."""

from __future__ import annotations

from unittest.mock import MagicMock

import mvi.main as mvi_main
from mvi.config import MVIConfig
from mvi.dialogue_manager import DialogueManager
from mvi.stt import TranscriptionResult
from mvi.tts import BaseTTSEngine, NullTTSEngine, TTSError, TTSService


class RecordingMockEngine(BaseTTSEngine):
    """Test double that records spoken phrases and stop calls."""

    def __init__(self, fail_once: bool = False) -> None:
        self.spoken: list[str] = []
        self.stopped = False
        self._fail_once = fail_once

    def speak_sync(self, text: str) -> None:
        if self._fail_once:
            self._fail_once = False
            raise TTSError("Simulated audio output device error")
        self.spoken.append(text)

    def stop(self) -> None:
        self.stopped = True


def test_tts_service_speaks_non_blocking_and_shuts_down() -> None:
    engine = RecordingMockEngine()
    service = TTSService(MVIConfig(tts_enabled=True), engine=engine)
    service.start()
    service.speak("Hello from MediCare Voice Intelligence.", wait=True)
    service.shutdown()

    assert engine.spoken == ["Hello from MediCare Voice Intelligence."]
    assert engine.stopped is True


def test_tts_service_recovers_from_playback_error_without_crashing(capsys) -> None:
    engine = RecordingMockEngine(fail_once=True)
    service = TTSService(MVIConfig(tts_enabled=True), engine=engine)
    service.start()
    service.speak("First attempt fails.", wait=True)
    service.speak("Second attempt succeeds.", wait=True)
    service.shutdown()

    captured = capsys.readouterr()
    assert "MVI TTS Warning: Simulated audio output device error" in captured.out
    assert service.last_error == "Simulated audio output device error"
    assert engine.spoken == ["Second attempt succeeds."]


def test_null_tts_engine_when_disabled() -> None:
    service = TTSService(MVIConfig(tts_enabled=False))
    assert isinstance(service.engine, NullTTSEngine)
    service.speak("Should not speak", wait=True)
    service.shutdown()


def test_full_pipeline_integration_multi_turn_with_tts(monkeypatch) -> None:
    turns = iter(
        [
            TranscriptionResult("Good morning, book an appointment", "en", 0.99, 0.94, 2.0, "cuda", "float16", 1),
            TranscriptionResult("cardiology", "en", 0.99, 0.95, 1.0, "cuda", "float16", 1),
            TranscriptionResult("tomorrow at 10 am", "en", 0.99, 0.93, 1.5, "cuda", "float16", 1),
            TranscriptionResult("yes", "en", 0.99, 0.97, 0.8, "cuda", "float16", 1),
            TranscriptionResult("exit", "en", 0.99, 0.98, 0.7, "cuda", "float16", 1),
        ]
    )

    monkeypatch.setattr(mvi_main, "listen", lambda _cfg, _mic, _stt: next(turns))
    engine = RecordingMockEngine()
    cfg = MVIConfig(tts_enabled=True)
    tts = TTSService(cfg, engine=engine)
    dialogue = DialogueManager()

    mvi_main.run_voice_session(cfg, mic_device_id=14, stt=MagicMock(), tts=tts, dialogue=dialogue)

    assert len(engine.spoken) == 5
    assert "what date" in engine.spoken[1].lower()
    assert "confirm" in engine.spoken[2].lower()
    assert "not connected yet" in engine.spoken[3].lower()
    assert "shutting down" in engine.spoken[4].lower()
    assert engine.stopped is True
