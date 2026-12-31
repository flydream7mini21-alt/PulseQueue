from __future__ import annotations

import secrets
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

router = APIRouter(prefix="/api/calendar", tags=["calendar"])

SCOPE_DEFAULT_VISIBILITY: dict[str, str] = {
    "personal": "private",
    "group": "members",
    "company": "company",
}


class CalendarEventCreateRequest(BaseModel):
    scope: Literal["personal", "group", "company"] = "company"
    title: str = Field(min_length=1, max_length=120)
    venue: str = Field(default="オンライン / 未定", min_length=1, max_length=160)
    event_date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    starts_at: str = Field(pattern=r"^\d{2}:\d{2}$")
    ends_at: str = Field(pattern=r"^\d{2}:\d{2}$")
    capacity: int = Field(default=20, ge=1, le=5000)
    description: str = Field(default="", max_length=1000)
    visibility: Literal["private", "members", "company"] | None = None


def _connect():
    from app import main as main_module

    return main_module.db_connect()


@router.get("/events")
def list_calendar_events(scope: Literal["personal", "group", "company"] = Query(default="personal")):
    with _connect() as db:
        rows = db.execute(
            """
            SELECT
                ce.id AS calendar_event_id,
                ce.starts_at,
                ce.ends_at,
                ce.visibility,
                c.id AS calendar_id,
                c.scope,
                c.name AS calendar_name,
                e.id AS event_id,
                e.title,
                e.venue,
                e.event_date,
                e.capacity,
                COALESCE(SUM(CASE WHEN t.status IN ('confirmed', 'checked_in') THEN 1 ELSE 0 END), 0) AS confirmed,
                COALESCE(SUM(CASE WHEN t.status = 'waitlisted' THEN 1 ELSE 0 END), 0) AS waitlist_count
            FROM calendar_events ce
            JOIN calendars c ON c.id = ce.calendar_id
            JOIN event e ON e.id = ce.event_id
            LEFT JOIN tickets t ON t.event_id = e.id
            WHERE c.scope = ?
            GROUP BY ce.id, e.id
            ORDER BY ce.starts_at ASC
            """,
            (scope,),
        ).fetchall()

    items = []
    for r in rows:
        item = dict(r)
        item["remaining"] = max(item["capacity"] - item["confirmed"], 0)
        items.append(item)
    return {"scope": scope, "items": items}


@router.post("/events", status_code=201)
def create_calendar_event(payload: CalendarEventCreateRequest):
    if payload.ends_at <= payload.starts_at:
        raise HTTPException(400, "終了時刻は開始時刻より後にしてください")

    visibility = payload.visibility or SCOPE_DEFAULT_VISIBILITY[payload.scope]
    starts_at = f"{payload.event_date}T{payload.starts_at}:00"
    ends_at = f"{payload.event_date}T{payload.ends_at}:00"
    cev_id = f"cev-{payload.scope}-{secrets.token_hex(6)}"

    with _connect() as db:
        db.execute("BEGIN IMMEDIATE")
        cal = db.execute(
            "SELECT id, name FROM calendars WHERE scope = ? ORDER BY id ASC LIMIT 1",
            (payload.scope,),
        ).fetchone()
        if not cal:
            db.rollback()
            raise HTTPException(404, "対象スコープのカレンダーが見つかりません")

        cur = db.execute(
            """
            INSERT INTO event (title, venue, event_date, starts_at, ends_at, capacity, description)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                payload.title.strip(),
                payload.venue.strip(),
                payload.event_date,
                starts_at,
                ends_at,
                payload.capacity,
                payload.description.strip(),
            ),
        )
        event_id = int(cur.lastrowid)

        db.execute(
            """
            INSERT INTO calendar_events (id, calendar_id, event_id, starts_at, ends_at, visibility)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (cev_id, cal["id"], event_id, starts_at, ends_at, visibility),
        )
        db.commit()

    return {
        "calendar_event_id": cev_id,
        "calendar_id": cal["id"],
        "calendar_name": cal["name"],
        "scope": payload.scope,
        "visibility": visibility,
        "event_id": event_id,
        "title": payload.title.strip(),
        "venue": payload.venue.strip(),
        "event_date": payload.event_date,
        "starts_at": starts_at,
        "ends_at": ends_at,
        "capacity": payload.capacity,
        "confirmed": 0,
        "waitlist_count": 0,
        "remaining": payload.capacity,
    }