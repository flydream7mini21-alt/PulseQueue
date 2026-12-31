from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

BACKEND_ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS_DIR = BACKEND_ROOT / "sql" / "migrations"

TICKET_COLUMN_MIGRATIONS: dict[str, str] = {
    "holder_label": "TEXT",
    "assignee_ref": "TEXT",
    "lane_code": "TEXT NOT NULL DEFAULT 'general'",
    "defer_count": "INTEGER NOT NULL DEFAULT 0",
    "called_expires_at": "TEXT",
    "version": "INTEGER NOT NULL DEFAULT 1",
}


def configure_connection(conn: sqlite3.Connection) -> None:
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")


def ensure_migrations_table(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS schema_migrations (
            filename TEXT PRIMARY KEY,
            applied_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )


def apply_sql_migrations(conn: sqlite3.Connection, migrations_dir: Path = MIGRATIONS_DIR) -> list[str]:
    configure_connection(conn)
    ensure_migrations_table(conn)

    applied = {
        row["filename"]
        for row in conn.execute("SELECT filename FROM schema_migrations").fetchall()
    }

    sql_files = sorted(migrations_dir.glob("*.sql"))
    newly_applied: list[str] = []

    for path in sql_files:
        if path.name in applied:
            continue
        sql = path.read_text(encoding="utf-8")
        with conn:
            conn.executescript(sql)
            conn.execute(
                "INSERT INTO schema_migrations (filename) VALUES (?)",
                (path.name,),
            )
        newly_applied.append(path.name)

    return newly_applied


def ensure_ticket_columns(conn: sqlite3.Connection) -> list[str]:
    existing_cols = {
        row["name"] for row in conn.execute("PRAGMA table_info(tickets)").fetchall()
    }
    added: list[str] = []

    with conn:
        for col, ddl in TICKET_COLUMN_MIGRATIONS.items():
            if col not in existing_cols:
                conn.execute(f"ALTER TABLE tickets ADD COLUMN {col} {ddl}")
                added.append(col)

    return added


def run_migrations(conn: sqlite3.Connection) -> dict[str, list[str]]:
    applied_files = apply_sql_migrations(conn)
    added_columns = ensure_ticket_columns(conn)
    return {
        "applied_migrations": applied_files,
        "added_ticket_columns": added_columns,
    }


def record_ticket_event(
    conn: sqlite3.Connection,
    *,
    ticket_id: str,
    event_type: str,
    actor_role: str,
    from_status: str | None = None,
    to_status: str | None = None,
    actor_ref: str | None = None,
    payload: dict[str, Any] | None = None,
) -> None:
    payload_json = json.dumps(payload or {}, ensure_ascii=False, separators=(",", ":"))
    conn.execute(
        """
        INSERT INTO ticket_events (
            ticket_id,
            event_type,
            from_status,
            to_status,
            actor_role,
            actor_ref,
            payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (
            ticket_id,
            event_type,
            from_status,
            to_status,
            actor_role,
            actor_ref,
            payload_json,
        ),
    )