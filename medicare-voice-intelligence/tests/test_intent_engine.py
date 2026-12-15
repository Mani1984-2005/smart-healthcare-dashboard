"""Unit tests for existing mvi.intent_engine behavior."""

import pytest

from mvi.intent_engine import normalize_appointment_time, recognize_intent


@pytest.mark.parametrize(
    ("text", "expected_intent"),
    [
        ("", "unknown"),
        ("   ", "unknown"),
        (None, "unknown"),
        ("hello", "greeting"),
        ("who are you", "identity"),
        ("what can you do", "capabilities"),
        ("what is the time", "time"),
        ("book an appointment", "book_appointment"),
        ("exit", "exit"),
        ("unrecognized medical request xyz", "unknown"),
    ],
)
def test_recognize_intent_existing_behavior(text, expected_intent: str) -> None:
    result = recognize_intent(text)
    assert isinstance(result, dict)
    assert result["intent"] == expected_intent
    assert isinstance(result["response"], str)
    assert result["response"].strip() != ""


@pytest.mark.parametrize(
    ("raw_time", "expected"),
    [
        ("3 pm", "03:00 PM"),
        ("15:00", "03:00 PM"),
        ("10:00 am", "10:00 AM"),
        ("morning", "09:00 AM"),
        ("afternoon", "02:00 PM"),
        ("evening", "04:00 PM"),
        ("4 p.m.", "04:00 PM"),
    ],
)
def test_normalize_appointment_time_to_canonical_format(raw_time: str, expected: str) -> None:
    assert normalize_appointment_time(raw_time) == expected
