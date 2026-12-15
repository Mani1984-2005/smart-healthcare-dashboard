"""Regression tests for AI intelligence upgrades (preprocessing, timestamps, multilingual NLU)."""

from __future__ import annotations

from datetime import date, timedelta
from types import SimpleNamespace

import numpy as np
import pytest

from mvi.audio import preprocess_audio
from mvi.config import MVIConfig
from mvi.intent_engine import classify_intent, extract_entities
from mvi.stt import STTService


def test_preprocess_audio_removes_dc_offset_and_normalizes_peaks() -> None:
    biased = np.full(1600, 0.5, dtype=np.float32) + np.sin(np.linspace(0, 10, 1600, dtype=np.float32)) * 0.2
    cleaned = preprocess_audio(biased)
    assert abs(float(np.mean(cleaned))) < 1e-5

    hot = np.array([1.5, -1.5, 0.2], dtype=np.float32)
    normed = preprocess_audio(hot)
    assert float(np.max(np.abs(normed))) <= 0.96


def test_stt_populates_segment_timestamps_and_low_confidence_flag(monkeypatch) -> None:
    class FakeModel:
        def transcribe(self, _audio, **_kwargs):
            seg = SimpleNamespace(start=0.1, end=1.4, text="Book cardiology tomorrow", avg_logprob=-1.8, no_speech_prob=0.1)
            info = SimpleNamespace(language="en", language_probability=0.95, duration=1.5)
            return [seg], info

    monkeypatch.setattr("mvi.stt.WhisperModel", lambda *a, **kw: FakeModel())
    cfg = MVIConfig(whisper_device="cpu", whisper_compute_type="int8", whisper_confidence_threshold=0.5)
    stt = STTService(cfg)
    res = stt.transcribe(np.ones(16000, dtype=np.float32))

    assert len(res.segments) == 1
    assert res.segments[0].start == 0.1
    assert res.segments[0].end == 1.4
    assert res.low_confidence is True  # exp(-1.8) * 0.9 < 0.5


@pytest.mark.parametrize(
    ("utterance", "expected_intent"),
    [
        ("Can you fix an appointment with cardiologist please", "book_appointment"),
        ("Kindly prepone my visit to Friday 3 pm", "reschedule_appointment"),
        ("Check my visit history", "patient_queries"),
        ("which tablet should I take for stomach pain?", "medical_advice_restricted"),
        ("कल सुबह डॉक्टर से मिलने का अपॉइंटमेंट बुक करें", "book_appointment"),
        ("ನನಗೆ ಅಪಾಯಿಂಟ್ಮೆಂಟ್ ಬುಕ್ ಮಾಡಬೇಕು", "book_appointment"),
        ("Can you get me an appointment with Dr. Rao tomorrow at 11 am?", "book_appointment"),
        ("Which cardiologists are on duty?", "find_doctor"),
        ("When is my scheduled consultation?", "check_appointment"),
        ("Hey there", "greeting"),
        ("Who am I speaking with?", "identity"),
        ("What features do you support?", "capabilities"),
    ],
)
def test_multilingual_and_indian_english_intents(utterance: str, expected_intent: str) -> None:
    res = classify_intent(utterance, use_ml=True)
    assert res.intent == expected_intent


def test_multilingual_entity_extraction() -> None:
    expected_tomorrow = (date.today() + timedelta(days=1)).isoformat()
    hi = extract_entities("कल सुबह डॉक्टर से मिलने का अपॉइंटमेंट बुक करें")
    assert hi["date"] == expected_tomorrow
    assert hi["time"] == "morning"

    kn = extract_entities("ನಾಳೆ ಬೆಳಿಗ್ಗೆ ಹೃದಯ ತಜ್ಞರು")
    assert kn["date"] == expected_tomorrow
    assert kn["time"] == "morning"
    assert kn["specialty"] == "cardiology"


def test_low_confidence_utterance_triggers_clarification() -> None:
    res = classify_intent("xyzzy blarg florb", use_ml=True, confidence_threshold=0.45)
    assert res.intent == "unknown"
    assert "clarify" in res.response.lower()
