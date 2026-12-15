"""Stage 2 regression tests for durable SQLite SessionStore & atomic rate limiting."""

from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path

from fastapi.testclient import TestClient
import httpx
import pytest

from mvi.api import SessionStore, VoiceConverseRequest, _SlidingWindowRateLimiter, create_app
from mvi.config import MVIConfig
from mvi.dialogue_manager import DialogueManager, DialogueState
from mvi.medicare_client import MediCareClient
from mvi.state_store import (
    RateLimitUnavailableError,
    SessionStoreUnavailableError,
    StaleSessionError,
)
from pydantic import ValidationError
from tests.test_security import TEST_SECRET, mint_test_jwt


class _Clock:
    def __init__(self, start: float = 1000.0) -> None:
        self.now = start

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def test_sqlite_session_store_persists_across_workers_and_excludes_transcripts(tmp_path: Path) -> None:
    db_file = tmp_path / "mvi_state.sqlite3"
    clock = _Clock(1000.0)

    # Worker 1 starts a booking and saves WAITING_FOR_CONFIRMATION
    worker1 = SessionStore(ttl_seconds=300.0, clock=clock, db_path=db_file)
    try:
        mgr1, v1 = worker1.load_session("pat-101", "sess-1")
        assert v1 == 1
        mgr1.process_turn("I want to book an appointment")
        mgr1.process_turn("dermatology")
        mgr1.process_turn("tomorrow")
        t4 = mgr1.process_turn("3 pm")
        assert t4.awaiting_confirmation is True
        mgr1._candidate_doctors = [{"id": "doc-12", "name": "Dr. Maya Lin"}]

        v2 = worker1.save("pat-101", "sess-1", mgr1, expected_version=v1)
        assert v2 == 2
    finally:
        worker1.close()

    # Verify SQLite row stores timestamps and excludes raw transcript history
    conn = sqlite3.connect(str(db_file))
    row = conn.execute(
        "SELECT schema_version, version, created_at, last_active, state_json FROM mvi_sessions WHERE subject = ? AND session_id = ?",
        ("pat-101", "sess-1"),
    ).fetchone()
    conn.close()
    assert row is not None
    assert row[0] == 1
    assert row[1] == 2
    assert row[2] == 1000.0
    assert row[3] == 1000.0
    parsed = json.loads(row[4])
    assert "history" not in parsed
    assert parsed["awaiting_confirmation"] is True

    # Worker 2 (separate instance) restores session & completes confirmation; Subject B cannot see it
    worker2 = SessionStore(ttl_seconds=300.0, clock=clock, db_path=db_file)
    try:
        assert worker2.contains("pat-999", "sess-1") is False
        assert worker2.delete("pat-999", "sess-1") is False

        mgr2, loaded_v = worker2.load_session("pat-101", "sess-1")
        assert loaded_v == 2
        assert mgr2.state.state == DialogueState.WAITING_FOR_CONFIRMATION
        assert mgr2._candidate_doctors == [{"id": "doc-12", "name": "Dr. Maya Lin"}]
        t5 = mgr2.process_turn("yes, confirm")
        assert t5.action_ready is True
        assert t5.state == DialogueState.COMPLETED
    finally:
        worker2.close()


def test_sqlite_session_store_optimistic_concurrency_and_api_409(tmp_path: Path) -> None:
    db_file = tmp_path / "mvi_occ.sqlite3"
    clock = _Clock(2000.0)
    store_a = SessionStore(ttl_seconds=300.0, clock=clock, db_path=db_file)
    store_b = SessionStore(ttl_seconds=300.0, clock=clock, db_path=db_file)
    try:
        mgr_a, va = store_a.load_session("pat-101", "sess-occ")
        mgr_b, vb = store_b.load_session("pat-101", "sess-occ")
        assert va == 1 and vb == 1

        mgr_a.process_turn("I want to book an appointment")
        v_new = store_a.save("pat-101", "sess-occ", mgr_a, expected_version=va)
        assert v_new == 2

        # Stale worker B write with expected_version=1 must raise StaleSessionError without overwriting
        mgr_b.process_turn("cancel my appointment")
        with pytest.raises(StaleSessionError):
            store_b.save("pat-101", "sess-occ", mgr_b, expected_version=vb)

        latest, latest_v = store_a.load_session("pat-101", "sess-occ")
        assert latest_v == 2
        assert latest.state.active_intent == "book_appointment"
    finally:
        store_a.close()
        store_b.close()

    # Verify /api/v1/voice/converse returns HTTP 409 on StaleSessionError without resetting dialogue
    cfg = MVIConfig(jwt_secret=TEST_SECRET, state_db_path=tmp_path / "mvi_api_occ.sqlite3")
    tok = mint_test_jwt(sub="pat-101", roles=["patient"], patient_id="pat-101")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/auth/me":
            return httpx.Response(200, json={"success": True, "data": {"user": {"id": "usr-101", "patientId": "pat-101"}}})
        return httpx.Response(404)

    app = create_app(cfg, medicare_client=MediCareClient(cfg, transport=httpx.MockTransport(handler)))
    with TestClient(app) as api:
        h = {"Authorization": f"Bearer {tok}"}
        r1 = api.post("/api/v1/voice/converse", json={"text": "I want to book an appointment", "session_id": "occ-http"}, headers=h)
        assert r1.status_code == 200

        orig_save = app.state.session_store.save

        def fail_stale(*_args, **_kwargs):
            raise StaleSessionError("stale")

        app.state.session_store.save = fail_stale
        r_conflict = api.post("/api/v1/voice/converse", json={"text": "dermatology", "session_id": "occ-http"}, headers=h)
        assert r_conflict.status_code == 409
        app.state.session_store.save = orig_save
        assert app.state.session_store.contains("pat-101", "occ-http") is True


def test_sqlite_session_store_handles_expiry_and_corrupted_state(tmp_path: Path) -> None:
    db_file = tmp_path / "mvi_corrupt.sqlite3"
    clock = _Clock(3000.0)
    store = SessionStore(ttl_seconds=60.0, clock=clock, db_path=db_file)
    try:
        mgr, v1 = store.load_session("pat-101", "sess-exp")
        mgr.process_turn("I want to book an appointment")
        store.save("pat-101", "sess-exp", mgr, expected_version=v1)

        # Advance past TTL -> expired session is evicted and starts fresh
        clock.advance(65.0)
        assert store.contains("pat-101", "sess-exp") is False
        fresh, vf = store.load_session("pat-101", "sess-exp")
        assert vf == 1
        assert fresh.state.state == DialogueState.IDLE

        # Corrupt state_json & incompatible schema_version -> safely evicted and reset
        conn = sqlite3.connect(str(db_file))
        conn.execute(
            "UPDATE mvi_sessions SET state_json = ? WHERE subject = ? AND session_id = ?",
            ("{not-valid-json", "pat-101", "sess-exp"),
        )
        conn.commit()
        conn.close()

        recovered, vr = store.load_session("pat-101", "sess-exp")
        assert vr == 1
        assert recovered.state.state == DialogueState.IDLE
    finally:
        store.close()


def test_sqlite_rate_limiter_cross_worker_cleanup_and_fail_closed(tmp_path: Path) -> None:
    db_file = tmp_path / "mvi_rl.sqlite3"
    clock = _Clock(5000.0)
    lim_w1 = _SlidingWindowRateLimiter(max_requests=2, window_seconds=60.0, clock=clock, db_path=db_file, bucket_name="converse")
    lim_w2 = _SlidingWindowRateLimiter(max_requests=2, window_seconds=60.0, clock=clock, db_path=db_file, bucket_name="converse")
    try:
        assert lim_w1.allow("pat-101") is True
        clock.advance(10.0)
        assert lim_w2.allow("pat-101") is True
        # Combined limit across workers reached
        assert lim_w1.allow("pat-101") is False

        # Advance so first hit expires (5000.0 <= 5061.0 - 60.0), but second hit (5010.0) stays active!
        clock.advance(51.0)
        assert lim_w2.allow("pat-101") is True
        # Active window still has 2 hits (5010.0 and 5061.0), so 3rd immediate hit is blocked
        assert lim_w1.allow("pat-101") is False
    finally:
        lim_w1.close()
        lim_w2.close()

    # Simulated SQLite failure must fail closed (never silently disable rate limiting)
    lim_broken = _SlidingWindowRateLimiter(max_requests=2, window_seconds=60.0, clock=clock, db_path=tmp_path / "mvi_fail.sqlite3", bucket_name="speak")

    class BrokenConn:
        def execute(self, *_args, **_kwargs):
            raise sqlite3.OperationalError("database is locked")

        def close(self) -> None:
            pass

    lim_broken._db._conn = BrokenConn()  # type: ignore[assignment]
    with pytest.raises(RateLimitUnavailableError):
        lim_broken.allow("pat-101")


def test_sqlite_session_store_delete_succeeds_atomically(tmp_path: Path) -> None:
    db_file = tmp_path / "mvi_delete.sqlite3"
    clock = _Clock(6000.0)
    store = SessionStore(ttl_seconds=120.0, clock=clock, db_path=db_file)
    try:
        mgr1, v1 = store.load_session("pat-101", "sess-del")
        mgr1.process_turn("I want to book an appointment")
        store.save("pat-101", "sess-del", mgr1, expected_version=v1)
        assert store.contains("pat-101", "sess-del") is True

        # Cross-subject delete must fail; owner delete must succeed without deadlock
        assert store.delete("pat-999", "sess-del") is False
        assert store.delete("pat-101", "sess-del") is True
        assert store.delete("pat-101", "sess-del") is False
        assert store.contains("pat-101", "sess-del") is False
        assert store.active_count() == 0
    finally:
        store.close()


def test_sqlite_default_wall_clock_survives_monotonic_reset(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_file = tmp_path / "mvi_wall_clock.sqlite3"
    wall_now = [1_700_000_000.0]
    mono_now = [90_000.0]
    monkeypatch.setattr(time, "time", lambda: wall_now[0])
    monkeypatch.setattr(time, "monotonic", lambda: mono_now[0])

    store1 = SessionStore(ttl_seconds=60.0, db_path=db_file)
    lim1 = _SlidingWindowRateLimiter(max_requests=1, window_seconds=60.0, db_path=db_file, bucket_name="converse")
    try:
        mgr1, v1 = store1.load_session("pat-101", "sess-wall")
        mgr1.process_turn("I want to book an appointment")
        store1.save("pat-101", "sess-wall", mgr1, expected_version=v1)
        assert lim1.allow("pat-101") is True
        assert lim1.allow("pat-101") is False
    finally:
        store1.close()
        lim1.close()

    # Simulate process restart where monotonic clock resets near 0 while wall clock advances by 10s
    mono_now[0] = 5.0
    wall_now[0] += 10.0

    store2 = SessionStore(ttl_seconds=60.0, db_path=db_file)
    lim2 = _SlidingWindowRateLimiter(max_requests=1, window_seconds=60.0, db_path=db_file, bucket_name="converse")
    try:
        # Session is still valid (10s < 60s TTL) and rate limit is still enforced
        mgr2, v2 = store2.load_session("pat-101", "sess-wall")
        assert v2 == 2
        assert mgr2.state.active_intent == "book_appointment"
        assert lim2.allow("pat-101") is False

        # Advance wall clock past TTL/window -> session expires and rate limit resets
        wall_now[0] += 60.0
        assert store2.contains("pat-101", "sess-wall") is False
        assert lim2.allow("pat-101") is True
    finally:
        store2.close()
        lim2.close()


def test_voice_converse_request_session_id_validation() -> None:
    req_none = VoiceConverseRequest(text="Hello")
    assert req_none.session_id is None

    req_valid = VoiceConverseRequest(text="Hello", session_id="sess_123-abc")
    assert req_valid.session_id == "sess_123-abc"

    for bad_id in ("", "   ", "\t\n", "sess\n1", "sess\x001", "sess\x7f1"):
        with pytest.raises(ValidationError):
            VoiceConverseRequest(text="Hello", session_id=bad_id)


def test_session_store_sqlite_error_returns_503_and_stale_remains_409(tmp_path: Path) -> None:
    db_file = tmp_path / "mvi_err.sqlite3"
    clock = _Clock(7000.0)
    store = SessionStore(ttl_seconds=120.0, clock=clock, db_path=db_file)

    class BrokenConn:
        def execute(self, *_args, **_kwargs):
            raise sqlite3.OperationalError("database is locked")

        def close(self) -> None:
            pass

    orig_conn = store._db._conn
    try:
        # Stale write must still raise StaleSessionError (never converted to SessionStoreUnavailableError)
        mgr, v1 = store.load_session("pat-101", "sess-err")
        store.save("pat-101", "sess-err", mgr, expected_version=v1)
        with pytest.raises(StaleSessionError):
            store.save("pat-101", "sess-err", mgr, expected_version=v1)

        # SQLite failure across store operations must raise SessionStoreUnavailableError
        store._db._conn = BrokenConn()  # type: ignore[assignment]
        with pytest.raises(SessionStoreUnavailableError):
            store.load_session("pat-101", "sess-err")
        with pytest.raises(SessionStoreUnavailableError):
            store.save("pat-101", "sess-err", mgr, expected_version=2)
        with pytest.raises(SessionStoreUnavailableError):
            store.delete("pat-101", "sess-err")
        with pytest.raises(SessionStoreUnavailableError):
            store.cleanup_expired()
        with pytest.raises(SessionStoreUnavailableError):
            store.active_count()
        with pytest.raises(SessionStoreUnavailableError):
            store.contains("pat-101", "sess-err")
    finally:
        store._db._conn = orig_conn
        store.close()

    # API layer: SessionStoreUnavailableError -> HTTP 503 on converse & delete_session
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/auth/me":
            return httpx.Response(200, json={"user": {"id": 101, "role": "patient", "patientId": 101}})
        return httpx.Response(200, json={"ok": True})

    cfg = MVIConfig(
        auth_enabled=True,
        jwt_secret=TEST_SECRET,
        jwt_audience="medicare-pro-api",
        medicare_base_url="http://medicare.local",
        state_db_path=tmp_path / "mvi_api_err.sqlite3",
    )
    client = MediCareClient(cfg, transport=httpx.MockTransport(handler))
    app = create_app(cfg, medicare_client=client, clock=clock)
    token = mint_test_jwt(sub="kc-pat-101", roles=["patient"], patient_id=101)
    headers = {"Authorization": f"Bearer {token}"}

    with TestClient(app) as tc:
        orig_api_conn = app.state.session_store._db._conn
        try:
            app.state.session_store._db._conn = BrokenConn()  # type: ignore[assignment]
            r_conv = tc.post(
                "/api/v1/voice/converse",
                json={"text": "Book appointment", "session_id": "s1"},
                headers=headers,
            )
            assert r_conv.status_code == 503

            r_del = tc.delete("/api/v1/voice/sessions/s1", headers=headers)
            assert r_del.status_code == 503

            # Invalid session_id rejected at API boundary with 422
            r_bad = tc.post(
                "/api/v1/voice/converse",
                json={"text": "Hello", "session_id": "   "},
                headers=headers,
            )
            assert r_bad.status_code == 422
        finally:
            app.state.session_store._db._conn = orig_api_conn
