"""Multi-turn medical dialogue manager with slot-filling and confirmation safety."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
import re
from typing import Any

from mvi.intent_engine import (
    IntentResult,
    classify_intent,
    extract_entities,
    is_affirmative,
    is_medical_safety_restricted,
    is_negative,
    normalize_text,
)
from mvi.medicare_client import (
    MediCareAuthError,
    MediCareBackendError,
    MediCareClient,
    MediCareConflictError,
    MediCareConnectionError,
    MediCareNotFoundError,
    normalize_appointment_time,
)
from mvi.security import AuthPrincipal, AuthorizationError, authorize_patient_access


CONSEQUENTIAL_INTENTS = {
    "book_appointment",
    "cancel_appointment",
    "reschedule_appointment",
}

MEDICAL_INTENTS = {
    "book_appointment",
    "find_doctor",
    "check_appointment",
    "cancel_appointment",
    "reschedule_appointment",
    "patient_queries",
}


class DialogueState(str, Enum):
    """Explicit conversation state machine states."""

    IDLE = "IDLE"
    WAITING_FOR_SPECIALTY = "WAITING_FOR_SPECIALTY"
    WAITING_FOR_DATE = "WAITING_FOR_DATE"
    WAITING_FOR_DOCTOR = "WAITING_FOR_DOCTOR"
    WAITING_FOR_TIME_SLOT = "WAITING_FOR_TIME_SLOT"
    WAITING_FOR_CONFIRMATION = "WAITING_FOR_CONFIRMATION"
    COMPLETED = "COMPLETED"
    CANCELLED = "CANCELLED"


@dataclass
class ConversationState:
    """Tracks active medical workflow slots and confirmation status."""

    state: DialogueState = DialogueState.IDLE
    active_intent: str | None = None
    slots: dict[str, Any] = field(default_factory=dict)
    awaiting_confirmation: bool = False
    history: list[dict[str, str]] = field(default_factory=list)

    def reset_workflow(self, final_state: DialogueState = DialogueState.IDLE) -> None:
        self.state = final_state
        self.active_intent = None
        self.slots.clear()
        self.awaiting_confirmation = False


@dataclass(frozen=True)
class DialogueTurnResult:
    """Outcome of processing a single user utterance in DialogueManager."""

    intent: str
    response: str
    entities: dict[str, Any]
    missing_slots: list[str]
    awaiting_confirmation: bool
    should_exit: bool
    action_ready: bool
    state: DialogueState = DialogueState.IDLE


class DialogueManager:
    """Stateful multi-turn dialogue manager for MediCare Voice Intelligence."""

    STATE_SCHEMA_VERSION = 1

    def __init__(self) -> None:
        self.state = ConversationState()
        self._candidate_doctors: list[dict[str, Any]] = []
        self._pending_reschedule_op: dict[str, str] | None = None

    def to_state_dict(self) -> dict[str, Any]:
        """Serialize operational dialogue state without raw transcript history."""
        return {
            "schema_version": self.STATE_SCHEMA_VERSION,
            "state": self.state.state.value,
            "active_intent": self.state.active_intent,
            "slots": dict(self.state.slots),
            "awaiting_confirmation": bool(self.state.awaiting_confirmation),
            "candidate_doctors": [dict(d) for d in self._candidate_doctors],
            "pending_reschedule_op": (
                dict(self._pending_reschedule_op)
                if self._pending_reschedule_op is not None
                else None
            ),
        }

    @classmethod
    def from_state_dict(cls, payload: dict[str, Any]) -> "DialogueManager":
        """Restore DialogueManager from a validated state dict; raises ValueError if invalid."""
        if not isinstance(payload, dict):
            raise ValueError("Dialogue state payload must be a mapping.")
        if payload.get("schema_version") != cls.STATE_SCHEMA_VERSION:
            raise ValueError(f"Unsupported state schema_version: {payload.get('schema_version')!r}")
        raw_state = payload.get("state")
        if not isinstance(raw_state, str):
            raise ValueError("Dialogue state missing valid 'state' string.")
        dialogue_state = DialogueState(raw_state)
        active_intent = payload.get("active_intent")
        if active_intent is not None and not isinstance(active_intent, str):
            raise ValueError("Dialogue state 'active_intent' must be string or None.")
        slots = payload.get("slots")
        if not isinstance(slots, dict):
            raise ValueError("Dialogue state 'slots' must be a mapping.")
        awaiting = payload.get("awaiting_confirmation")
        if not isinstance(awaiting, bool):
            raise ValueError("Dialogue state 'awaiting_confirmation' must be a boolean.")
        candidates = payload.get("candidate_doctors", [])
        if not isinstance(candidates, list) or not all(isinstance(d, dict) for d in candidates):
            raise ValueError("Dialogue state 'candidate_doctors' must be a list of mappings.")
        pending_op = payload.get("pending_reschedule_op")
        if pending_op is not None:
            required_keys = ("appointment_id", "date", "time", "idempotency_key")
            if not isinstance(pending_op, dict) or not all(
                isinstance(pending_op.get(k), str) and pending_op.get(k) for k in required_keys
            ):
                raise ValueError("Dialogue state 'pending_reschedule_op' must be a valid mapping or None.")

        manager = cls()
        manager.state = ConversationState(
            state=dialogue_state,
            active_intent=active_intent,
            slots=dict(slots),
            awaiting_confirmation=awaiting,
            history=[],
        )
        manager._candidate_doctors = [dict(d) for d in candidates]
        manager._pending_reschedule_op = dict(pending_op) if pending_op is not None else None
        return manager

    def process_turn(
        self, text: str, *, low_confidence: bool = False
    ) -> DialogueTurnResult:
        """Process a user utterance, maintaining explicit state across turns."""
        if not isinstance(text, str) or not text.strip():
            return DialogueTurnResult(
                intent="unknown",
                response="I did not hear anything. Please try again.",
                entities=dict(self.state.slots),
                missing_slots=[],
                awaiting_confirmation=self.state.awaiting_confirmation,
                should_exit=False,
                action_ready=False,
                state=self.state.state,
            )

        if low_confidence:
            return DialogueTurnResult(
                intent="clarification_needed",
                response="I didn't catch that clearly. Could you please repeat?",
                entities=dict(self.state.slots),
                missing_slots=[],
                awaiting_confirmation=self.state.awaiting_confirmation,
                should_exit=False,
                action_ready=False,
                state=self.state.state,
            )

        self.state.history.append({"role": "user", "text": text})
        nlu = classify_intent(text)

        # Always honor explicit exit
        if nlu.intent == "exit":
            self.state.reset_workflow(DialogueState.CANCELLED)
            return self._reply(nlu.intent, nlu.response, nlu.entities, should_exit=True)

        # Always enforce medical safety guardrail (never diagnose or prescribe)
        if nlu.intent == "medical_advice_restricted" or is_medical_safety_restricted(text):
            return self._reply(
                "medical_advice_restricted",
                (
                    "I cannot provide medical diagnoses or prescribe medication. "
                    "I can help you find a doctor or book an appointment with a licensed clinician."
                ),
                nlu.entities,
            )

        # Handle pending confirmation on consequential actions
        if self.state.awaiting_confirmation and self.state.active_intent:
            return self._handle_confirmation_turn(text, nlu)

        # Handle active slot-filling workflow
        if self.state.active_intent is not None:
            return self._handle_active_workflow_turn(text, nlu)

        # Start new workflow or respond to single-turn non-medical intent
        if nlu.intent in MEDICAL_INTENTS:
            self.state.active_intent = nlu.intent
            date_err = nlu.entities.get("date_error")
            clean_entities = {k: v for k, v in nlu.entities.items() if k != "date_error"}
            self.state.slots.update(clean_entities)
            if date_err:
                self.state.state = DialogueState.WAITING_FOR_DATE
                return self._reply(
                    nlu.intent,
                    date_err,
                    dict(self.state.slots),
                    missing_slots=self._missing_slots(nlu.intent, self.state.slots),
                )
            return self._advance_workflow()

        self.state.state = DialogueState.IDLE
        return self._reply(nlu.intent, nlu.response, nlu.entities)

    def _handle_confirmation_turn(
        self, text: str, nlu: IntentResult
    ) -> DialogueTurnResult:
        assert self.state.active_intent is not None

        if is_affirmative(text):
            intent = self.state.active_intent
            slots = dict(self.state.slots)
            response = self._format_pending_backend_action(intent, slots)
            self.state.reset_workflow(DialogueState.COMPLETED)
            return self._reply(intent, response, slots, action_ready=True)

        if is_negative(text):
            cancelled_intent = self.state.active_intent
            self.state.reset_workflow(DialogueState.CANCELLED)
            return self._reply(
                cancelled_intent,
                "Okay, I have cancelled that request. No changes were made. How else can I help?",
                {},
            )

        # User may be correcting a slot instead of confirming (e.g., "actually make it Friday")
        new_entities = extract_entities(text)
        if "date_error" in new_entities:
            return self._reply(
                self.state.active_intent,
                new_entities["date_error"],
                dict(self.state.slots),
                awaiting_confirmation=True,
            )
        if new_entities:
            self.state.slots.update(new_entities)
            self.state.awaiting_confirmation = False
            return self._advance_workflow()

        # User might be switching intent entirely
        if nlu.intent in MEDICAL_INTENTS and nlu.intent != self.state.active_intent:
            self.state.reset_workflow()
            self.state.active_intent = nlu.intent
            self.state.slots.update(nlu.entities)
            return self._advance_workflow()

        return self._reply(
            self.state.active_intent,
            self._build_confirmation_prompt(self.state.active_intent, self.state.slots),
            dict(self.state.slots),
            awaiting_confirmation=True,
        )

    def _handle_active_workflow_turn(
        self, text: str, nlu: IntentResult
    ) -> DialogueTurnResult:
        assert self.state.active_intent is not None

        # Allow cancelling the current conversation flow cleanly
        if is_negative(text) or normalize_text(text) in {"cancel", "stop this", "start over"}:
            prev_intent = self.state.active_intent
            self.state.reset_workflow(DialogueState.CANCELLED)
            return self._reply(
                prev_intent,
                "Okay, I cleared the current request. What would you like to do instead?",
                {},
            )

        # Allow switching only when user explicitly invokes another action verb
        has_explicit_switch = any(
            verb in normalize_text(text).split()
            for verb in ("book", "schedule", "find", "search", "check", "cancel", "reschedule", "show")
        )
        if (
            has_explicit_switch
            and nlu.intent in MEDICAL_INTENTS
            and nlu.intent != self.state.active_intent
        ):
            self.state.reset_workflow(DialogueState.IDLE)
            self.state.active_intent = nlu.intent
            clean_ent = {k: v for k, v in nlu.entities.items() if k != "date_error"}
            self.state.slots.update(clean_ent)
            return self._advance_workflow()

        # Extract and merge slot updates / corrections
        entities = nlu.entities or extract_entities(text)
        if "date_error" in entities:
            self.state.state = DialogueState.WAITING_FOR_DATE
            return self._reply(
                self.state.active_intent,
                entities["date_error"],
                dict(self.state.slots),
                missing_slots=self._missing_slots(self.state.active_intent, self.state.slots),
            )
        if entities:
            self.state.slots.update(entities)
            return self._advance_workflow()

        # Unrelated speech during an active workflow must NOT corrupt state or slots
        missing = self._missing_slots(self.state.active_intent, self.state.slots)
        prompt = self._build_clarification_prompt(
            self.state.active_intent, missing[0] if missing else "date"
        )
        return self._reply(
            self.state.active_intent,
            f"That doesn't look like a valid response for your {self.state.active_intent.replace('_', ' ')}. {prompt}",
            dict(self.state.slots),
            missing_slots=missing,
        )

    def _missing_slots(self, intent: str, slots: dict[str, Any]) -> list[str]:
        if intent == "book_appointment":
            missing: list[str] = []
            if "specialty" not in slots and "doctor_name" not in slots:
                missing.append("specialty_or_doctor")
            if "date" not in slots:
                missing.append("date")
            if "time" not in slots:
                missing.append("time")
            return missing

        if intent == "find_doctor":
            if "specialty" not in slots and "doctor_name" not in slots:
                return ["specialty_or_doctor"]
            return []

        if intent == "check_appointment":
            return []

        if intent == "cancel_appointment":
            if "appointment_id" not in slots and "date" not in slots and "doctor_name" not in slots:
                return ["appointment_id_or_date"]
            return []

        if intent == "reschedule_appointment":
            missing = []
            if "appointment_id" not in slots and "doctor_name" not in slots:
                missing.append("appointment_reference")
            if "date" not in slots:
                missing.append("new_date")
            if "time" not in slots:
                missing.append("new_time")
            return missing

        if intent == "patient_queries":
            if "query_topic" not in slots:
                return ["query_topic"]
            return []

        return []

    def _advance_workflow(self) -> DialogueTurnResult:
        assert self.state.active_intent is not None
        intent = self.state.active_intent
        slots = dict(self.state.slots)
        missing = self._missing_slots(intent, slots)

        if missing:
            slot_to_state = {
                "specialty_or_doctor": DialogueState.WAITING_FOR_SPECIALTY,
                "date": DialogueState.WAITING_FOR_DATE,
                "new_date": DialogueState.WAITING_FOR_DATE,
                "time": DialogueState.WAITING_FOR_TIME_SLOT,
                "new_time": DialogueState.WAITING_FOR_TIME_SLOT,
                "appointment_reference": DialogueState.WAITING_FOR_DOCTOR,
            }
            self.state.state = slot_to_state.get(missing[0], DialogueState.WAITING_FOR_SPECIALTY)
            prompt = self._build_clarification_prompt(intent, missing[0])
            return self._reply(intent, prompt, slots, missing_slots=missing)

        if intent in CONSEQUENTIAL_INTENTS:
            self.state.state = DialogueState.WAITING_FOR_CONFIRMATION
            self.state.awaiting_confirmation = True
            return self._reply(
                intent,
                self._build_confirmation_prompt(intent, slots),
                slots,
                awaiting_confirmation=True,
            )

        # Read-only medical intents (find_doctor, check_appointment, patient_queries)
        response = self._format_pending_backend_action(intent, slots)
        self.state.reset_workflow(DialogueState.COMPLETED)
        return self._reply(intent, response, slots, action_ready=True)

    def _build_clarification_prompt(self, intent: str, missing_slot: str) -> str:
        prompts = {
            "specialty_or_doctor": (
                "Which doctor or medical specialty would you like "
                "(for example, cardiology, dermatology, or general medicine)?"
            ),
            "date": "What date would you prefer for the appointment?",
            "time": "What time of day works best for you?",
            "appointment_id_or_date": (
                "Please share the appointment ID, date, or doctor name for the appointment you want to cancel."
            ),
            "appointment_reference": (
                "Which appointment would you like to reschedule? Please share the appointment ID or doctor name."
            ),
            "new_date": "What new date would you like to move the appointment to?",
            "new_time": "What new time would you prefer?",
            "query_topic": (
                "Which approved patient information would you like to check: "
                "prescriptions, lab results, medical records, visit history, or billing?"
            ),
        }
        return prompts.get(missing_slot, f"Could you clarify the {missing_slot} for {intent}?")

    def _build_confirmation_prompt(self, intent: str, slots: dict[str, Any]) -> str:
        details = ", ".join(f"{k}={v}" for k, v in sorted(slots.items())) or "no details"
        if intent == "book_appointment":
            return (
                f"Please confirm you want me to submit an appointment request with ({details}). "
                "Say yes to confirm or no to cancel."
            )
        if intent == "cancel_appointment":
            return (
                f"Please confirm you want to cancel the appointment ({details}). "
                "Say yes to confirm or no to keep it."
            )
        if intent == "reschedule_appointment":
            return (
                f"Please confirm you want to reschedule the appointment to ({details}). "
                "Say yes to confirm or no to cancel."
            )
        return "Please confirm this action (yes/no)."

    def _format_pending_backend_action(self, intent: str, slots: dict[str, Any]) -> str:
        """Honest non-hallucinating response until Task 5 MediCare Pro API is connected."""
        details = ", ".join(f"{k}={v}" for k, v in sorted(slots.items()))
        if intent == "book_appointment":
            return (
                f"Appointment request confirmed ({details}). "
                "MediCare Pro backend integration is not connected yet, "
                "so live slot availability and final booking confirmation are pending."
            )
        if intent == "find_doctor":
            return (
                f"Doctor search request ready ({details or 'all specialties'}). "
                "MediCare Pro directory integration is not connected yet, "
                "so I cannot list live doctors or availability yet."
            )
        if intent == "check_appointment":
            return (
                "Appointment status lookup is ready. "
                "MediCare Pro backend integration is not connected yet, "
                "so live appointment records cannot be retrieved yet."
            )
        if intent == "cancel_appointment":
            return (
                f"Cancellation request confirmed ({details}). "
                "MediCare Pro backend integration is not connected yet, "
                "so no appointment has been cancelled yet."
            )
        if intent == "reschedule_appointment":
            return (
                f"Reschedule request confirmed ({details}). "
                "MediCare Pro backend integration is not connected yet, "
                "so the appointment has not been modified yet."
            )
        if intent == "patient_queries":
            topic = slots.get("query_topic", "patient_info")
            return (
                f"Approved patient query ready (topic={topic}). "
                "MediCare Pro authenticated patient API is not connected yet, "
                "so live patient records cannot be retrieved yet."
            )
        return "Request processed."

    def _reply(
        self,
        intent: str,
        response: str,
        entities: dict[str, Any],
        missing_slots: list[str] | None = None,
        awaiting_confirmation: bool = False,
        should_exit: bool = False,
        action_ready: bool = False,
    ) -> DialogueTurnResult:
        self.state.history.append({"role": "assistant", "text": response})
        return DialogueTurnResult(
            intent=intent,
            response=response,
            entities=entities,
            missing_slots=missing_slots or [],
            awaiting_confirmation=awaiting_confirmation,
            should_exit=should_exit,
            action_ready=action_ready,
            state=self.state.state,
        )

    async def process_turn_with_backend(
        self,
        text: str,
        *,
        principal: AuthPrincipal,
        bearer_token: str,
        client: MediCareClient,
        requested_patient_id: str | None = None,
    ) -> DialogueTurnResult:
        """Process a user turn and execute authorized MediCare Pro backend operations."""
        # Never trust a patient ID spoken in voice transcript for patient callers
        spoken_pid_match = re.search(r"\bpatient\s*(?:id|#)?\s*([a-z0-9-]{2,36})\b", text, re.I)
        spoken_pid = spoken_pid_match.group(1) if spoken_pid_match else None
        effective_requested_pid = requested_patient_id or spoken_pid

        try:
            authorized_patient_id = authorize_patient_access(
                principal, effective_requested_pid
            )
        except AuthorizationError as err:
            return self._reply("forbidden", str(err), {})

        turn = self.process_turn(text)

        # If booking just gathered specialty + date and still needs doctor/time,
        # query real availability/doctors from MediCare Pro instead of inventing them.
        if (
            turn.intent == "book_appointment"
            and not turn.action_ready
            and not turn.awaiting_confirmation
            and ("specialty" in turn.entities or "doctor_name" in turn.entities)
            and "date" in turn.entities
            and "doctor_name" not in turn.entities
        ):
            try:
                avail = await client.check_availability(
                    token=bearer_token,
                    specialty=turn.entities.get("specialty"),
                    date=turn.entities.get("date"),
                )
                doctors = avail.get("data") or avail.get("doctors") or []
                self._candidate_doctors = [d for d in doctors if isinstance(d, dict)]
                if doctors:
                    names = ", ".join(
                        f"{d.get('name', 'Doctor')} ({d.get('slots', ['available'])[0] if isinstance(d.get('slots'), list) and d.get('slots') else d.get('nextSlot', 'available')})"
                        for d in doctors[:4]
                    )
                    return self._reply(
                        "book_appointment",
                        f"Here are the available doctors for {turn.entities['date']}: {names}. Which doctor and time would you like?",
                        turn.entities,
                        missing_slots=turn.missing_slots,
                    )
                return self._reply(
                    "book_appointment",
                    f"No doctors are currently available for {turn.entities.get('specialty', 'that specialty')} on {turn.entities['date']}. Please choose another date.",
                    turn.entities,
                    missing_slots=["date"],
                )
            except MediCareBackendError as err:
                return self._reply(
                    "book_appointment",
                    self._format_backend_error(err),
                    turn.entities,
                    missing_slots=turn.missing_slots,
                )

        if (
            turn.intent == "book_appointment"
            and turn.awaiting_confirmation
            and not turn.action_ready
            and "doctor_id" not in turn.entities
        ):
            _, clarification = await self._resolve_booking_doctor_id(
                turn.entities,
                bearer_token=bearer_token,
                client=client,
            )
            if clarification is not None:
                return clarification

        if not turn.action_ready:
            return turn

        # Execute verified backend action
        try:
            return await self._execute_backend_action(
                intent=turn.intent,
                entities=turn.entities,
                authorized_patient_id=authorized_patient_id,
                bearer_token=bearer_token,
                client=client,
            )
        except MediCareBackendError as err:
            if turn.intent == "reschedule_appointment" and not isinstance(err, MediCareConnectionError):
                self._pending_reschedule_op = None
            return self._reply(turn.intent, self._format_backend_error(err), turn.entities)

    async def _resolve_booking_doctor_id(
        self,
        entities: dict[str, Any],
        *,
        bearer_token: str,
        client: MediCareClient,
    ) -> tuple[str | None, DialogueTurnResult | None]:
        existing_id = entities.get("doctor_id") or self.state.slots.get("doctor_id")
        if existing_id:
            return str(existing_id), None

        candidates = list(self._candidate_doctors)
        if not candidates:
            try:
                res = await client.find_doctors(
                    token=bearer_token,
                    specialty=entities.get("specialty"),
                    doctor_name=entities.get("doctor_name"),
                )
                candidates = [
                    d for d in (res.get("data") or res.get("doctors") or []) if isinstance(d, dict)
                ]
                self._candidate_doctors = candidates
            except MediCareNotFoundError:
                return None, None
            except MediCareBackendError:
                return None, None

        if not candidates:
            return None, None

        requested_name = str(entities.get("doctor_name") or "").strip().lower().removeprefix("dr.").strip()
        if requested_name:
            matches = [
                d
                for d in candidates
                if requested_name in str(d.get("name") or "").lower()
            ]
        else:
            matches = candidates

        if len(matches) > 1:
            self.state.awaiting_confirmation = False
            self.state.state = DialogueState.WAITING_FOR_SPECIALTY
            self.state.slots.pop("doctor_name", None)
            self.state.slots.pop("doctor_id", None)
            names = ", ".join(str(d.get("name", "Doctor")) for d in matches[:5])
            return None, self._reply(
                "book_appointment",
                f"Multiple doctors match your request: {names}. Which doctor would you like to book with?",
                dict(self.state.slots),
                missing_slots=["specialty_or_doctor"],
            )

        if len(matches) == 1 and matches[0].get("id"):
            doc_id = str(matches[0]["id"])
            self.state.slots["doctor_id"] = doc_id
            entities["doctor_id"] = doc_id
            if matches[0].get("name") and "doctor_name" not in self.state.slots:
                self.state.slots["doctor_name"] = str(matches[0]["name"])
                entities["doctor_name"] = str(matches[0]["name"])
            return doc_id, None

        return None, None

    async def _execute_backend_action(
        self,
        *,
        intent: str,
        entities: dict[str, Any],
        authorized_patient_id: str,
        bearer_token: str,
        client: MediCareClient,
    ) -> DialogueTurnResult:
        if intent == "book_appointment":
            doctor_id, clarification = await self._resolve_booking_doctor_id(
                entities,
                bearer_token=bearer_token,
                client=client,
            )
            if clarification is not None:
                return clarification
            res = await client.book_appointment(
                patient_id=authorized_patient_id,
                doctor_id=doctor_id,
                doctor_name=entities.get("doctor_name"),
                specialty=entities.get("specialty"),
                date=str(entities["date"]),
                time=str(entities["time"]),
                token=bearer_token,
            )
            appt = res.get("data") or res
            appt_id = appt.get("id") or appt.get("appointmentId")
            if not appt_id and not res.get("success"):
                return self._reply(
                    intent,
                    "The backend did not confirm the appointment booking. Please try again.",
                    entities,
                )
            msg = (
                f"Your appointment has been successfully booked"
                f"{f' (Reference: {appt_id})' if appt_id else ''}."
            )
            return self._reply(intent, msg, entities, action_ready=True)

        if intent == "find_doctor":
            res = await client.find_doctors(
                token=bearer_token,
                specialty=entities.get("specialty"),
                doctor_name=entities.get("doctor_name"),
            )
            doctors = res.get("data") or res.get("doctors") or []
            if not doctors:
                return self._reply(
                    intent,
                    "No matching doctors were found in MediCare Pro.",
                    entities,
                    action_ready=True,
                )
            summary = "; ".join(
                f"{d.get('name', 'Doctor')} ({d.get('specialty', 'General')})"
                for d in doctors[:5]
            )
            return self._reply(
                intent,
                f"Available matching doctors: {summary}.",
                entities,
                action_ready=True,
            )

        if intent == "check_appointment":
            res = await client.get_appointments(
                token=bearer_token,
                patient_id=authorized_patient_id,
                appointment_id=entities.get("appointment_id"),
            )
            items = res.get("data")
            if isinstance(items, list):
                count = len(items)
                if count == 0:
                    return self._reply(
                        intent, "You have no appointments on record.", entities, action_ready=True
                    )
                first = items[0]
                return self._reply(
                    intent,
                    f"You have {count} appointment(s). Next: {first.get('doctorName', 'Doctor')} on {first.get('date', 'scheduled date')} at {first.get('time', 'scheduled time')}.",
                    entities,
                    action_ready=True,
                )
            if isinstance(items, dict):
                return self._reply(
                    intent,
                    f"Appointment {items.get('id', '')} status: {items.get('status', 'scheduled')} on {items.get('date', '')} at {items.get('time', '')}.",
                    entities,
                    action_ready=True,
                )
            return self._reply(intent, "Appointment details retrieved.", entities, action_ready=True)

        if intent == "cancel_appointment":
            appt_id = str(entities.get("appointment_id") or "")
            if not appt_id:
                return self._reply(
                    intent,
                    "An appointment ID is required to cancel via MediCare Pro.",
                    entities,
                )
            await client.cancel_appointment(
                appointment_id=appt_id,
                token=bearer_token,
                reason=entities.get("reason"),
            )
            return self._reply(
                intent,
                f"Appointment {appt_id} has been successfully cancelled.",
                entities,
                action_ready=True,
            )

        if intent == "reschedule_appointment":
            appt_id = str(entities.get("appointment_id") or "")
            if not appt_id:
                return self._reply(
                    intent,
                    "An appointment ID is required to reschedule via MediCare Pro.",
                    entities,
                )
            new_date = str(entities["date"])
            canonical_time = normalize_appointment_time(str(entities["time"]))
            pending = self._pending_reschedule_op
            if (
                isinstance(pending, dict)
                and pending.get("appointment_id") == appt_id
                and pending.get("date") == new_date
                and pending.get("time") == canonical_time
                and pending.get("idempotency_key")
            ):
                op_key = str(pending["idempotency_key"])
            else:
                op_key = MediCareClient.build_reschedule_idempotency_key()
                self._pending_reschedule_op = {
                    "appointment_id": appt_id,
                    "date": new_date,
                    "time": canonical_time,
                    "idempotency_key": op_key,
                }
            await client.reschedule_appointment(
                appointment_id=appt_id,
                new_date=new_date,
                new_time=canonical_time,
                token=bearer_token,
                idempotency_key=op_key,
            )
            self._pending_reschedule_op = None
            return self._reply(
                intent,
                f"Appointment {appt_id} has been rescheduled to {entities['date']} at {entities['time']}.",
                entities,
                action_ready=True,
            )

        if intent == "patient_queries":
            topic = entities.get("query_topic", "profile")
            if topic == "lab_results":
                res = await client.get_patient_lab_reports(authorized_patient_id, bearer_token)
                rows = res.get("data") or []
                return self._reply(
                    intent,
                    f"Found {len(rows)} lab report(s) on your patient record.",
                    entities,
                    action_ready=True,
                )
            if topic == "billing":
                res = await client.get_patient_invoices(authorized_patient_id, bearer_token)
                rows = res.get("data") or []
                return self._reply(
                    intent,
                    f"Found {len(rows)} billing invoice(s) on your patient record.",
                    entities,
                    action_ready=True,
                )
            if topic == "prescriptions":
                res = await client.list_prescriptions(bearer_token, patient_id=authorized_patient_id)
                rows = res.get("data") or []
                return self._reply(
                    intent,
                    f"Found {len(rows)} prescription record(s).",
                    entities,
                    action_ready=True,
                )
            if topic in ("visit_history", "medical_records"):
                res = await client.get_patient_timeline(authorized_patient_id, bearer_token)
                events = res.get("data") or []
                return self._reply(
                    intent,
                    f"Retrieved {len(events)} timeline event(s) for your patient record.",
                    entities,
                    action_ready=True,
                )
            await client.get_patient(authorized_patient_id, bearer_token)
            return self._reply(
                intent,
                "Your verified patient profile was retrieved from MediCare Pro.",
                entities,
                action_ready=True,
            )

        return self._reply(intent, "Request processed.", entities, action_ready=True)

    @staticmethod
    def _format_backend_error(err: MediCareBackendError) -> str:
        if isinstance(err, MediCareAuthError):
            return "Your session is unauthorized or expired. Please sign in again."
        if isinstance(err, MediCareConflictError):
            return f"Could not complete request due to a scheduling conflict: {err}"
        if isinstance(err, MediCareNotFoundError):
            return f"The requested MediCare Pro resource or endpoint is unavailable: {err}"
        if isinstance(err, MediCareConnectionError):
            return "MediCare Pro backend is currently unreachable. Please try again shortly."
        return f"MediCare Pro could not process the request: {err}"
