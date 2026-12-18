from __future__ import annotations

import asyncio
import pytest

from mvi.config import MVIConfig
from mvi.dialogue_manager import DialogueManager
from mvi.medicare_client import (
    MediCareClient,
    MediCareConflictError,
    MediCareConnectionError,
)
from mvi.security import AuthPrincipal


def test_cancel_appointment_sends_reason_in_query_and_body(monkeypatch):
    client = MediCareClient(MVIConfig())
    captured: dict = {}

    async def fake_request(method, path, *, token=None, params=None, json_body=None, extra_headers=None):
        captured["method"] = method
        captured["path"] = path
        captured["params"] = params
        captured["json_body"] = json_body
        return {"success": True}

    monkeypatch.setattr(client, "_request", fake_request)
    asyncio.run(client.cancel_appointment(appointment_id="apt-99", token="tok", reason="  Schedule conflict  "))

    assert captured["method"] == "DELETE"
    assert captured["params"] == {"reason": "Schedule conflict"}
    assert captured["json_body"] == {"reason": "Schedule conflict"}


def test_cancel_appointment_rejects_oversized_reason():
    client = MediCareClient(MVIConfig())
    with pytest.raises(ValueError, match="500"):
        asyncio.run(client.cancel_appointment(appointment_id="apt-99", token="tok", reason="a" * 501))


def test_reschedule_appointment_generates_unique_uuid_per_operation_and_preserves_explicit_key(monkeypatch):
    client = MediCareClient(MVIConfig())
    keys: list[str] = []

    async def fake_request(method, path, *, token=None, params=None, json_body=None, extra_headers=None):
        keys.append(extra_headers["Idempotency-Key"])
        return {"success": True}

    monkeypatch.setattr(client, "_request", fake_request)
    # Simulate X -> Y -> X legitimate round-trip reschedules
    asyncio.run(client.reschedule_appointment(appointment_id="apt-99", new_date="2026-12-28", new_time="15:00", token="tok"))
    asyncio.run(client.reschedule_appointment(appointment_id="apt-99", new_date="2026-12-29", new_time="16:00", token="tok"))
    asyncio.run(client.reschedule_appointment(appointment_id="apt-99", new_date="2026-12-28", new_time="15:00", token="tok"))

    assert len(keys) == 3
    assert all(k.startswith("mvi-resched-") and len(k) == len("mvi-resched-") + 32 for k in keys)
    assert len(set(keys)) == 3  # X -> Y -> X produces distinct operation keys

    # Explicit key is preserved across retries
    asyncio.run(
        client.reschedule_appointment(
            appointment_id="apt-99",
            new_date="2026-12-28",
            new_time="15:00",
            token="tok",
            idempotency_key="retry-op-1",
        )
    )
    assert keys[-1] == "retry-op-1"


def test_dialogue_manager_preserves_reschedule_key_across_connection_failure_and_restart():
    principal = AuthPrincipal(subject="user-1", roles=frozenset({"patient"}), patient_id="pat-1")
    seen_keys: list[str | None] = []
    should_fail_connection = True

    class FakeClient:
        async def reschedule_appointment(
            self,
            *,
            appointment_id: str,
            new_date: str,
            new_time: str,
            token: str,
            idempotency_key: str | None = None,
        ):
            seen_keys.append(idempotency_key)
            if should_fail_connection:
                raise MediCareConnectionError("backend timeout")
            return {"success": True, "id": appointment_id, "date": new_date, "time": new_time}

    dm1 = DialogueManager()
    client = FakeClient()

    async def drive(dm: DialogueManager, utterance: str):
        return await dm.process_turn_with_backend(
            utterance,
            principal=principal,
            bearer_token="tok",
            client=client,  # type: ignore[arg-type]
        )

    # Turn 1: provide reschedule details -> awaits confirmation
    t1 = asyncio.run(drive(dm1, "reschedule appointment apt-55 to 2026-12-30 at 3 pm"))
    assert t1.awaiting_confirmation is True
    # Turn 2: confirm -> triggers backend call which fails with MediCareConnectionError
    t2 = asyncio.run(drive(dm1, "yes"))
    assert t2.action_ready is False
    assert len(seen_keys) == 1
    first_key = seen_keys[0]
    assert first_key and first_key.startswith("mvi-resched-")

    # Simulate SessionStore persistence + process restart
    persisted = dm1.to_state_dict()
    assert persisted["pending_reschedule_op"]["idempotency_key"] == first_key
    dm2 = DialogueManager.from_state_dict(persisted)

    # Retry same logical reschedule after restart -> reuses exact same Idempotency-Key
    should_fail_connection = False
    t3 = asyncio.run(drive(dm2, "reschedule appointment apt-55 to 2026-12-30 at 15:00"))
    assert t3.awaiting_confirmation is True
    t4 = asyncio.run(drive(dm2, "yes"))
    assert t4.action_ready is True
    assert len(seen_keys) == 2
    assert seen_keys[1] == first_key
    # Cleared after definitive success
    assert dm2._pending_reschedule_op is None

    # Subsequent reschedule of same appointment to a different slot uses a brand-new key
    t5 = asyncio.run(drive(dm2, "reschedule appointment apt-55 to 2026-12-31 at 4 pm"))
    assert t5.awaiting_confirmation is True
    t6 = asyncio.run(drive(dm2, "yes"))
    assert t6.action_ready is True
    assert len(seen_keys) == 3
    assert seen_keys[2] != first_key


def test_dialogue_manager_clears_pending_reschedule_key_on_definitive_conflict():
    principal = AuthPrincipal(subject="user-1", roles=frozenset({"patient"}), patient_id="pat-1")
    seen_keys: list[str | None] = []

    class ConflictClient:
        async def reschedule_appointment(self, *, appointment_id, new_date, new_time, token, idempotency_key=None):
            seen_keys.append(idempotency_key)
            raise MediCareConflictError("Slot already taken")

    dm = DialogueManager()
    client = ConflictClient()
    asyncio.run(
        dm.process_turn_with_backend(
            "reschedule appointment apt-55 to 2026-12-30 at 3 pm",
            principal=principal,
            bearer_token="tok",
            client=client,  # type: ignore[arg-type]
        )
    )
    res = asyncio.run(
        dm.process_turn_with_backend(
            "yes",
            principal=principal,
            bearer_token="tok",
            client=client,  # type: ignore[arg-type]
        )
    )
    assert res.action_ready is False
    assert len(seen_keys) == 1
    assert dm._pending_reschedule_op is None
