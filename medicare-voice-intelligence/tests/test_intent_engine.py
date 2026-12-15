"""Unit tests for existing mvi.intent_engine behavior."""

import pytest

from mvi.intent_engine import recognize_intent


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
