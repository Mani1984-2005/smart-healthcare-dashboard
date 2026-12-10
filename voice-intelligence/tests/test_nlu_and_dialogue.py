"""Unit tests for Task 3 medical NLU and multi-turn DialogueManager."""

from datetime import date, timedelta

import pytest

from mvi.dialogue_manager import DialogueManager
from mvi.intent_engine import classify_intent, extract_entities


@pytest.mark.parametrize(
    ("utterance", "expected_intent"),
    [
        ("good morning", "greeting"),
        ("Good afternoon", "greeting"),
        ("good evening", "greeting"),
        ("what's the time", "time"),
        ("don't stop listening", "unknown"),
        ("I need a bus stop clinic", "unknown"),
        ("stop my medication", "unknown"),
        ("exit", "exit"),
        ("quit session", "exit"),
        ("Hi, I want to book an appointment with a cardiologist", "book_appointment"),
        ("find a dermatologist doctor", "find_doctor"),
        ("search for Dr. Anita Rao", "find_doctor"),
        ("check my upcoming appointments", "check_appointment"),
        ("cancel my appointment APT-104", "cancel_appointment"),
        ("reschedule my visit with Dr. Smith to Friday at 3 pm", "reschedule_appointment"),
        ("show my prescriptions and refills", "patient_queries"),
        ("check my lab results", "patient_queries"),
        ("what medicine should I take for fever?", "medical_advice_restricted"),
        ("diagnose my chest pain", "medical_advice_restricted"),
    ],
)
def test_medical_intent_classification_and_bug_fixes(
    utterance: str, expected_intent: str
) -> None:
    res = classify_intent(utterance)
    assert res.intent == expected_intent


def test_entity_extraction_slots() -> None:
    entities = extract_entities(
        "Reschedule appointment APT-205 with Dr. Patel in cardiology to tomorrow at 10:30 am"
    )
    assert entities["appointment_id"] == "APT-205"
    assert entities["doctor_name"] == "Dr. Patel"
    assert entities["specialty"] == "cardiology"
    assert entities["date"] == (date.today() + timedelta(days=1)).isoformat()
    assert entities["time"] == "10:30 am"


def test_multi_turn_booking_with_slot_filling_correction_and_confirmation() -> None:
    dm = DialogueManager()

    t1 = dm.process_turn("I want to book an appointment")
    assert t1.intent == "book_appointment"
    assert "specialty_or_doctor" in t1.missing_slots
    assert not t1.awaiting_confirmation

    t2 = dm.process_turn("cardiology")
    assert t2.intent == "book_appointment"
    assert t2.entities["specialty"] == "cardiology"
    assert "date" in t2.missing_slots

    t3 = dm.process_turn("tomorrow at 10 am")
    assert t3.intent == "book_appointment"
    assert t3.awaiting_confirmation is True
    assert "confirm" in t3.response.lower()

    # User corrects date/time instead of confirming
    t4 = dm.process_turn("actually make it Friday at 3 pm")
    assert t4.awaiting_confirmation is True
    re_iso = t4.entities["date"]
    assert len(re_iso) == 10 and re_iso[4] == "-"
    assert t4.entities["time"] == "3 pm"

    # Explicit confirmation
    t5 = dm.process_turn("yes, confirm")
    assert t5.action_ready is True
    assert t5.awaiting_confirmation is False
    assert "not connected yet" in t5.response.lower()


def test_cancel_appointment_requires_confirmation_and_supports_abort() -> None:
    dm = DialogueManager()

    t1 = dm.process_turn("cancel my appointment APT-99")
    assert t1.intent == "cancel_appointment"
    assert t1.awaiting_confirmation is True

    t2 = dm.process_turn("no")
    assert t2.awaiting_confirmation is False
    assert t2.action_ready is False
    assert "no changes were made" in t2.response.lower()


def test_dialogue_safety_refuses_diagnosis_and_never_exits_on_ordinary_stop() -> None:
    dm = DialogueManager()

    t1 = dm.process_turn("don't stop listening, what medicine should I take?")
    assert t1.should_exit is False
    assert t1.intent == "medical_advice_restricted"
    assert "cannot provide medical diagnoses" in t1.response.lower()

    t2 = dm.process_turn("goodbye")
    assert t2.should_exit is True
    assert t2.intent == "exit"
