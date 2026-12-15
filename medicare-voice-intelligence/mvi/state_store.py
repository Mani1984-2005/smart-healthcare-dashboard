"""Durable SQLite WAL state backend for MVI sessions and sliding-window rate limits."""

from __future__ import annotations

import os
from pathlib import Path
import sqlite3
import threading


class StaleSessionError(RuntimeError):
    """Raised when an optimistic-concurrency session save detects a concurrent update."""


class RateLimitUnavailableError(RuntimeError):
    """Raised when the durable rate-limit backend is unavailable (fail closed)."""


class SessionStoreUnavailableError(RuntimeError):
    """Raised when the durable session store is unavailable (fail closed)."""


class SQLiteStateDB:
    """Thread-safe, multi-worker-safe SQLite WAL connection manager."""

    def __init__(self, db_path: Path | str, *, timeout: float = 5.0) -> None:
        self.db_path = Path(db_path)
        self._timeout = timeout
        self._lock = threading.Lock()
        self._op_count = 0
        self._conn: sqlite3.Connection | None = None
        self._initialize()

    def _initialize(self) -> None:
        parent = self.db_path.parent
        parent.mkdir(parents=True, exist_ok=True)
        if os.name != "nt":
            try:
                os.chmod(parent, 0o700)
            except OSError:
                pass

        conn = sqlite3.connect(
            str(self.db_path),
            timeout=self._timeout,
            isolation_level=None,  # Explicit BEGIN IMMEDIATE / COMMIT / ROLLBACK
            check_same_thread=False,
        )
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.execute(f"PRAGMA busy_timeout={int(self._timeout * 1000)};")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS mvi_sessions (
                subject TEXT NOT NULL,
                session_id TEXT NOT NULL,
                schema_version INTEGER NOT NULL,
                version INTEGER NOT NULL,
                created_at REAL NOT NULL,
                last_active REAL NOT NULL,
                state_json TEXT NOT NULL,
                PRIMARY KEY (subject, session_id)
            );
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_mvi_sessions_last_active ON mvi_sessions (last_active);"
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS mvi_rate_limits (
                bucket TEXT NOT NULL,
                subject TEXT NOT NULL,
                ts REAL NOT NULL
            );
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_mvi_rate_limits_lookup ON mvi_rate_limits (bucket, subject, ts);"
        )
        self._conn = conn
        self._apply_restrictive_file_permissions()

    def _apply_restrictive_file_permissions(self) -> None:
        if os.name == "nt":
            return
        for candidate in (
            self.db_path,
            Path(f"{self.db_path}-wal"),
            Path(f"{self.db_path}-shm"),
        ):
            if candidate.exists():
                try:
                    os.chmod(candidate, 0o600)
                except OSError:
                    pass

    @property
    def lock(self) -> threading.Lock:
        return self._lock

    def connection(self) -> sqlite3.Connection:
        if self._conn is None:
            self._initialize()
        assert self._conn is not None
        return self._conn

    def maybe_passive_checkpoint_locked(self) -> None:
        self._op_count += 1
        if self._op_count % 50 == 0 and self._conn is not None:
            try:
                self._conn.execute("PRAGMA wal_checkpoint(PASSIVE);")
            except sqlite3.Error:
                pass

    def close(self) -> None:
        with self._lock:
            if self._conn is not None:
                try:
                    # Passive checkpoint only during individual worker shutdown
                    self._conn.execute("PRAGMA wal_checkpoint(PASSIVE);")
                except sqlite3.Error:
                    pass
                try:
                    self._conn.close()
                finally:
                    self._conn = None
