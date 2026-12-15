"""Tests for Phase 2 date normalization, dialogue state machine, low-confidence & language fallback."""

from __future__ import annotations

from datetime import date
from types import SimpleNamespace

import numpy as np
import pytest

from mvi.config import MVIConfig
from mvi.dialogue_manager import DialogueManager, DialogueState
from mvi.intent_engine import extract_entities, normalize_appointment_date
from mvi.stt import STTService


REF_DEC_10 = date(2026, 12, 10)


@pytest.mark.parametrize(
    ("raw", "expected_iso"),
    [
        ("today", "2026-12-10"),
        ("tomorrow", "2026-12-11"),
        ("11th December 2026", "2026-12-11"),
        ("11 December 2026", "2026-12-11"),
        ("11th December", "2026-12-11"),
        ("December 11", "2026-12-11"),
        ("next Monday", "2026-12-14"),
    ],
)
def test_date_normalization_to_iso(raw: str, expected_iso: str) -> None:
    iso, err = normalize_appointment_date(raw, reference_date=REF_DEC_10)
    assert err is None
    assert iso == expected_iso


def test_date_validation_rejects_past_and_invalid_dates() -> None:
    iso_past, err_past = normalize_appointment_date("5th December 2026", reference_date=REF_DEC_10)
    assert iso_past is None
    assert "in the past" in (err_past or "")

    iso_bad, err_bad = normalize_appointment_date("31st February 2026", reference_date=REF_DEC_10)
    assert iso_bad is None
    assert "not a valid calendar date" in (err_bad or "")


def test_extract_entities_11th_december_2026() -> None:
    ent = extract_entities("11th December 2026", reference_date=REF_DEC_10)
    assert ent["date"] == "2026-12-11"

    ent_pm = extract_entities("Actually make it December 12, 2026 at 4 p.m.", reference_date=REF_DEC_10)
    assert ent_pm["date"] == "2026-12-12"
    assert ent_pm["time"] == "4 pm"


def test_complete_simulated_appointment_conversation_state_machine(monkeypatch) -> None:
    class FixedDate(date):
        @classmethod
        def today(cls) -> date:
            return REF_DEC_10

    monkeypatch.setattr("mvi.intent_engine.date", FixedDate)
    dm = DialogueManager()
    assert dm.state.state == DialogueState.IDLE

    t1 = dm.process_turn("I want to book an appointment")
    assert t1.state == DialogueState.WAITING_FOR_SPECIALTY
    assert "specialty_or_doctor" in t1.missing_slots

    t2 = dm.process_turn("dermatology")
    assert t2.state == DialogueState.WAITING_FOR_DATE
    assert t2.entities["specialty"] == "dermatology"

    # Unrelated speech during WAITING_FOR_DATE must NOT corrupt specialty or state
    t_unrel = dm.process_turn("I really like classical music and pizza")
    assert t_unrel.state == DialogueState.WAITING_FOR_DATE
    assert t_unrel.entities["specialty"] == "dermatology"

    # Low-confidence STT must ask to repeat without corrupting state
    t_low = dm.process_turn("mumble blur", low_confidence=True)
    assert t_low.state == DialogueState.WAITING_FOR_DATE
    assert t_low.intent == "clarification_needed"
    assert "repeat" in t_low.response.lower()

    # Providing "11th December 2026" advances to WAITING_FOR_TIME_SLOT (never asks date again)
    t3 = dm.process_turn("11th December 2026")
    assert t3.state == DialogueState.WAITING_FOR_TIME_SLOT
    assert t3.entities["date"] == "2026-12-11"
    assert "date" not in t3.missing_slots

    t4 = dm.process_turn("3 pm")
    assert t4.state == DialogueState.WAITING_FOR_CONFIRMATION
    assert t4.awaiting_confirmation is True
    assert "2026-12-11" in t4.response

    t5 = dm.process_turn("yes, confirm")
    assert t5.state == DialogueState.COMPLETED
    assert t5.action_ready is True
    assert "confirmed" in t5.response.lower()


def test_stt_language_fallback_from_indonesian_to_english(monkeypatch) -> None:
    calls: list[str | None] = []

    class FakeModel:
        def transcribe(self, _audio, **kwargs):
            calls.append(kwargs.get("language"))
            if kwargs.get("language") is None:
                seg = SimpleNamespace(start=0.0, end=1.0, text="noise", avg_logprob=-0.5, no_speech_prob=0.1)
                info = SimpleNamespace(language="id", language_probability=0.55, duration=1.0)
                return [seg], info
            seg = SimpleNamespace(start=0.0, end=1.0, text="Book dermatology", avg_logprob=-0.2, no_speech_prob=0.05)
            info = SimpleNamespace(language="en", language_probability=0.95, duration=1.0)
            return [seg], info

    monkeypatch.setattr("mvi.stt.WhisperModel", lambda *a, **kw: FakeModel())
    cfg = MVIConfig(whisper_device="cpu", whisper_compute_type="int8", whisper_language=None)
    stt = STTService(cfg)
    res = stt.transcribe(np.ones(16000, dtype=np.float32))

    assert calls == [None, "en"]
    assert res.language == "en"
    assert res.text == "Book dermatology"
