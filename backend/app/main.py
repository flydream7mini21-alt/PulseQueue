from __future__ import annotations

import asyncio
import hashlib
import json
import secrets
import sqlite3
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, Header, HTTPException, Response
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

ROOT = Path(__file__).resolve().parents[2]
DB_PATH = ROOT / "pulsequeue.sqlite3"
app = FastAPI(title="PulseQueue API", version="1.0.0", description="Event ticket and waitlist API")


def db_connect():
    connection = sqlite3.connect(DB_PATH, timeout=10, isolation_level=None)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys=ON")
    return connection


def init_db():
    with db_connect() as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript("""
        CREATE TABLE IF NOT EXISTS event (
          id INTEGER PRIMARY KEY CHECK(id=1), title TEXT NOT NULL, venue TEXT NOT NULL,
          event_date TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL,
          capacity INTEGER NOT NULL, description TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS tickets (
          id TEXT PRIMARY KEY, event_id INTEGER NOT NULL DEFAULT 1 REFERENCES event(id),
          holder TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('confirmed','waitlisted','cancelled','transferred')),
          queue_number INTEGER NOT NULL, created_at REAL NOT NULL, updated_at REAL NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tickets_status_queue ON tickets(status, queue_number);
        CREATE TABLE IF NOT EXISTS handoffs (
          token TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id),
          expires_at REAL NOT NULL, used_at REAL
        );
        CREATE TABLE IF NOT EXISTS idempotency (
          key TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id), created_at REAL NOT NULL
        );
        """)
        if not db.execute("SELECT 1 FROM event WHERE id=1").fetchone():
            today = date.today()
            days_until_sunday = (6 - today.weekday()) % 7 or 7
            event_day = today + timedelta(days=days_until_sunday)
            db.execute("INSERT INTO event VALUES(1,?,?,?,?,?,?,?)", (
                "Sunday Market · まちの小さな音楽祭", "青山コミュニティホール / 東京都港区", event_day.isoformat(),
                "14:00", "18:30", 12,
                "街の音とコーヒーを楽しむ、日曜限定のマーケット。入場整理券をスマートフォンで受け取れます。"))
            now = time.time()
            demo = [
                ("美咲", "confirmed", 1), ("蓮", "confirmed", 2), ("あおい", "confirmed", 3),
                ("悠斗", "confirmed", 4), ("さくら", "confirmed", 5), ("陽菜", "confirmed", 6),
                ("りく", "confirmed", 7), ("凛", "confirmed", 8), ("そら", "confirmed", 9),
                ("結衣", "confirmed", 10), ("奏", "confirmed", 11),
            ]
            for holder, status, number in demo:
                db.execute("INSERT INTO tickets VALUES(?,?,?, ?,?,?,?)", (
                    secrets.token_urlsafe(12), 1, holder, status, number, now - number * 73, now - number * 73))


def snapshot():
    with db_connect() as db:
        event = dict(db.execute("SELECT * FROM event WHERE id=1").fetchone())
        confirmed = db.execute("SELECT COUNT(*) FROM tickets WHERE status='confirmed'").fetchone()[0]
        waiting = db.execute("SELECT COUNT(*) FROM tickets WHERE status='waitlisted'").fetchone()[0]
        recent = [dict(r) for r in db.execute(
            "SELECT status, COUNT(*) AS count FROM tickets WHERE status IN ('confirmed','waitlisted') GROUP BY status")]
    counts = {item["status"]: item["count"] for item in recent}
    event.update({"confirmed": confirmed, "waitlist_count": waiting,
                  "remaining": max(event["capacity"] - confirmed, 0)})
    return event


class TicketRequest(BaseModel):
    holder: str = Field(default="ゲスト", min_length=1, max_length=40)


class HandoffRequest(BaseModel):
    ticket_id: str = Field(min_length=1, max_length=80)


class ClaimRequest(BaseModel):
    token: str = Field(min_length=16, max_length=100)
    holder: str = Field(default="ゲスト", min_length=1, max_length=40)


def ticket_view(row, queue_position=None):
    return {"id": row["id"], "holder": row["holder"], "status": row["status"],
            "queue_number": row["queue_number"], "queue_position": queue_position,
            "created_at": int(row["created_at"] * 1000)}


@app.on_event("startup")
def startup():
    init_db()


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/event")
def get_event():
    return snapshot()


@app.get("/api/stream")
async def stream_event():
    async def events():
        previous = None
        while True:
            state = snapshot()
            payload = json.dumps(state, ensure_ascii=False, separators=(",", ":"))
            digest = hashlib.sha1(payload.encode()).hexdigest()
            if digest != previous:
                yield f"event: update\ndata: {payload}\n\n"
                previous = digest
            else:
                yield ": pulse\n\n"
            await asyncio.sleep(2)
    return StreamingResponse(events(), media_type="text/event-stream", headers={
        "Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"})


@app.post("/api/tickets", status_code=201)
def create_ticket(payload: TicketRequest, idempotency_key: str | None = Header(default=None, alias="Idempotency-Key")):
    now = time.time()
    with db_connect() as db:
        db.execute("BEGIN IMMEDIATE")
        if idempotency_key:
            prior = db.execute("SELECT t.* FROM idempotency i JOIN tickets t ON t.id=i.ticket_id WHERE i.key=?", (idempotency_key,)).fetchone()
            if prior:
                position = db.execute("SELECT COUNT(*) FROM tickets WHERE status='waitlisted' AND queue_number<=?", (prior["queue_number"],)).fetchone()[0] if prior["status"] == "waitlisted" else None
                db.commit()
                return ticket_view(prior, position)
        event = db.execute("SELECT capacity FROM event WHERE id=1").fetchone()
        confirmed = db.execute("SELECT COUNT(*) FROM tickets WHERE status='confirmed'").fetchone()[0]
        has_existing_waiters = db.execute("SELECT COUNT(*) FROM tickets WHERE status='waitlisted'").fetchone()[0] > 0
        status = "confirmed" if confirmed < event["capacity"] and not has_existing_waiters else "waitlisted"
        number = db.execute("SELECT COALESCE(MAX(queue_number),0)+1 FROM tickets").fetchone()[0]
        ticket_id = secrets.token_urlsafe(15)
        db.execute("INSERT INTO tickets VALUES(?,1,?,?,?,?,?)", (ticket_id, payload.holder.strip() or "ゲスト", status, number, now, now))
        if idempotency_key:
            db.execute("INSERT OR REPLACE INTO idempotency VALUES(?,?,?)", (idempotency_key[:120], ticket_id, now))
        row = db.execute("SELECT * FROM tickets WHERE id=?", (ticket_id,)).fetchone()
        position = db.execute("SELECT COUNT(*) FROM tickets WHERE status='waitlisted' AND queue_number<=?", (number,)).fetchone()[0] if status == "waitlisted" else None
        db.commit()
        return ticket_view(row, position)


@app.get("/api/tickets/{ticket_id}")
def get_ticket(ticket_id: str):
    with db_connect() as db:
        row = db.execute("SELECT * FROM tickets WHERE id=?", (ticket_id,)).fetchone()
        position = db.execute("SELECT COUNT(*) FROM tickets WHERE status='waitlisted' AND queue_number<=?", (row["queue_number"],)).fetchone()[0] if row and row["status"] == "waitlisted" else None
    if not row:
        raise HTTPException(404, "整理券が見つかりません")
    return ticket_view(row, position)


@app.delete("/api/tickets/{ticket_id}")
def cancel_ticket(ticket_id: str):
    now = time.time()
    with db_connect() as db:
        db.execute("BEGIN IMMEDIATE")
        ticket = db.execute("SELECT * FROM tickets WHERE id=?", (ticket_id,)).fetchone()
        if not ticket:
            db.rollback()
            raise HTTPException(404, "整理券が見つかりません")
        if ticket["status"] not in ("confirmed", "waitlisted"):
            db.rollback()
            raise HTTPException(409, "この整理券はキャンセルできません")
        was_confirmed = ticket["status"] == "confirmed"
        db.execute("UPDATE tickets SET status='cancelled',updated_at=? WHERE id=?", (now, ticket_id))
        promoted = None
        if was_confirmed:
            promoted = db.execute("SELECT * FROM tickets WHERE status='waitlisted' ORDER BY queue_number LIMIT 1").fetchone()
            if promoted:
                db.execute("UPDATE tickets SET status='confirmed',updated_at=? WHERE id=?", (now, promoted["id"]))
        db.commit()
    return {"ok": True, "promoted": bool(promoted)}


@app.post("/api/handoffs", status_code=201)
def create_handoff(payload: HandoffRequest):
    now = time.time()
    with db_connect() as db:
        ticket = db.execute("SELECT * FROM tickets WHERE id=? AND status IN ('confirmed','waitlisted')", (payload.ticket_id,)).fetchone()
        if not ticket:
            raise HTTPException(404, "引き継げる整理券が見つかりません")
        token = secrets.token_urlsafe(24)
        expires = now + 300
        db.execute("INSERT INTO handoffs VALUES(?,?,?,NULL)", (token, payload.ticket_id, expires))
    return {"token": token, "expires_at": int(expires * 1000), "expires_in": 300}


@app.post("/api/handoffs/claim")
def claim_handoff(payload: ClaimRequest):
    now = time.time()
    with db_connect() as db:
        db.execute("BEGIN IMMEDIATE")
        handoff = db.execute("SELECT * FROM handoffs WHERE token=?", (payload.token,)).fetchone()
        if not handoff or handoff["used_at"] or handoff["expires_at"] < now:
            db.rollback()
            raise HTTPException(410, "引き継ぎコードは期限切れか、すでに使用されています")
        original = db.execute("SELECT * FROM tickets WHERE id=? AND status IN ('confirmed','waitlisted')", (handoff["ticket_id"],)).fetchone()
        if not original:
            db.rollback()
            raise HTTPException(409, "この整理券は引き継げません")
        ticket_id = secrets.token_urlsafe(15)
        db.execute("UPDATE tickets SET status='transferred',updated_at=? WHERE id=?", (now, original["id"]))
        db.execute("INSERT INTO tickets VALUES(?,1,?,?,?,?,?)", (
            ticket_id, payload.holder.strip() or "ゲスト", original["status"], original["queue_number"], now, now))
        db.execute("UPDATE handoffs SET used_at=? WHERE token=?", (now, payload.token))
        row = db.execute("SELECT * FROM tickets WHERE id=?", (ticket_id,)).fetchone()
        position = db.execute("SELECT COUNT(*) FROM tickets WHERE status='waitlisted' AND queue_number<=?", (original["queue_number"],)).fetchone()[0] if original["status"] == "waitlisted" else None
        db.commit()
    return ticket_view(row, position)


DIST = ROOT / "dist"
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")


@app.get("/{path:path}", include_in_schema=False)
def frontend(path: str):
    index = DIST / "index.html"
    if index.exists():
        return FileResponse(index)
    return Response("PulseQueue frontend is not built. Run npm run dev.", status_code=404)
