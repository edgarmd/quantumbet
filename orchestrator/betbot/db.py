from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timezone

from betbot.config import settings

_local = threading.local()

SCHEMA = """
CREATE TABLE IF NOT EXISTS processed_messages (
    message_id INTEGER NOT NULL,
    channel_id TEXT NOT NULL,
    media_group_id TEXT,
    processed_at TEXT NOT NULL,
    linked_bet_id TEXT,
    PRIMARY KEY (channel_id, message_id)
);

CREATE TABLE IF NOT EXISTS bets (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    status TEXT NOT NULL,
    bet_type TEXT NOT NULL,
    overall_confidence REAL,
    bookmaker TEXT,
    stake_amount REAL,
    pnl REAL,
    data_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS actions_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bet_id TEXT,
    ts TEXT NOT NULL,
    stage TEXT NOT NULL,
    detail_json TEXT
);

CREATE TABLE IF NOT EXISTS bankroll_ledger (
    bookmaker TEXT PRIMARY KEY,
    date TEXT NOT NULL,
    day_start_balance REAL NOT NULL,
    week_start_balance REAL NOT NULL,
    current_balance REAL NOT NULL,
    consecutive_losses INTEGER NOT NULL DEFAULT 0,
    paused INTEGER NOT NULL DEFAULT 0,
    paused_reason TEXT
);
"""


def _utcnow() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_conn() -> sqlite3.Connection:
    if not hasattr(_local, "conn"):
        conn = sqlite3.connect(settings.db_path, check_same_thread=False)
        conn.execute("PRAGMA journal_mode=WAL")
        conn.executescript(SCHEMA)
        conn.commit()
        _local.conn = conn
    return _local.conn


@contextmanager
def tx():
    conn = get_conn()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def already_processed(channel_id: str, message_id: int) -> bool:
    conn = get_conn()
    row = conn.execute(
        "SELECT 1 FROM processed_messages WHERE channel_id=? AND message_id=?",
        (channel_id, message_id),
    ).fetchone()
    return row is not None


def mark_processed(channel_id: str, message_id: int, media_group_id: str | None, linked_bet_id: str | None) -> None:
    with tx() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO processed_messages (message_id, channel_id, media_group_id, processed_at, linked_bet_id) "
            "VALUES (?, ?, ?, ?, ?)",
            (message_id, channel_id, media_group_id, _utcnow(), linked_bet_id),
        )


def save_bet(bet) -> None:
    with tx() as conn:
        conn.execute(
            "INSERT INTO bets (id, created_at, status, bet_type, overall_confidence, bookmaker, stake_amount, pnl, data_json) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?) "
            "ON CONFLICT(id) DO UPDATE SET status=excluded.status, overall_confidence=excluded.overall_confidence, "
            "bookmaker=excluded.bookmaker, stake_amount=excluded.stake_amount, data_json=excluded.data_json",
            (
                bet.id, bet.created_at, bet.status.value, bet.bet_type.value,
                bet.overall_confidence, bet.bookmaker, bet.stake_amount, bet.model_dump_json(),
            ),
        )


def record_pnl(bet_id: str, pnl: float) -> None:
    with tx() as conn:
        conn.execute("UPDATE bets SET pnl=? WHERE id=?", (pnl, bet_id))


def log_action(bet_id: str | None, stage: str, detail: dict) -> None:
    with tx() as conn:
        conn.execute(
            "INSERT INTO actions_log (bet_id, ts, stage, detail_json) VALUES (?, ?, ?, ?)",
            (bet_id, _utcnow(), stage, json.dumps(detail, default=str, ensure_ascii=False)),
        )


def get_bankroll_row(bookmaker: str) -> sqlite3.Row | None:
    conn = get_conn()
    conn.row_factory = sqlite3.Row
    return conn.execute("SELECT * FROM bankroll_ledger WHERE bookmaker=?", (bookmaker,)).fetchone()


def init_bankroll(bookmaker: str, starting_balance: float) -> None:
    today = datetime.now(timezone.utc).date().isoformat()
    with tx() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO bankroll_ledger "
            "(bookmaker, date, day_start_balance, week_start_balance, current_balance, consecutive_losses, paused) "
            "VALUES (?, ?, ?, ?, ?, 0, 0)",
            (bookmaker, today, starting_balance, starting_balance, starting_balance),
        )


def update_bankroll(bookmaker: str, **fields) -> None:
    if not fields:
        return
    cols = ", ".join(f"{k}=?" for k in fields)
    with tx() as conn:
        conn.execute(f"UPDATE bankroll_ledger SET {cols} WHERE bookmaker=?", (*fields.values(), bookmaker))
