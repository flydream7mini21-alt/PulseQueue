from __future__ import annotations

import json
import os
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator, Literal

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# --- ここに既存の API エンドポイント / router をすべて配置 ---

FRONTEND_DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"

if FRONTEND_DIST.exists():
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not Found")

        dist_root = FRONTEND_DIST.resolve()
        candidate = (dist_root / full_path).resolve()
        if full_path and candidate.is_file() and candidate.is_relative_to(dist_root):
            return FileResponse(candidate)
        return FileResponse(dist_root / "index.html")
    
BASE_DIR = Path(__file__).resolve().parent.parent
DB_PATH = Path(os.getenv("PULSEQUEUE_DB_PATH", BASE_DIR / "pulsequeue.sqlite3"))
ADMIN_TOKEN = os.getenv("PULSEQUEUE_ADMIN_TOKEN", "dev-admin-token")

CalendarScope = Literal["personal", "group", "company"]
CalendarMemberRole = Literal["member", "staff", "admin"]
LaneCode = Literal["general", "priority"]
HolderStatusFilter = Literal[
    "confirmed", "waitlisted", "checked_in", "cancelled", "transferred"
]

app = FastAPI(title="PulseQueue API", version="0.4.0")

allowed_origins_env = os.getenv(
    "PULSEQUEUE_ALLOWED_ORIGINS",
    "http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:8000,http://localhost:8000",
)
allowed_origins = [o.strip() for o in allowed_origins_env.split(",") if o.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins or ["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@contextmanager
def db_connect() -> Iterator[sqlite3.Connection]:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), timeout=30.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 30000;")
    try:
        yield conn
    finally:
        conn.close()


def require_admin_actor(
    x_admin_token: str | None = Header(default=None, alias="X-Admin-Token"),
) -> dict[str, str]:
    if not x_admin_token or not secrets.compare_digest(x_admin_token, ADMIN_TOKEN):
        raise HTTPException(status_code=401, detail="管理者トークンが無効です")
    return {"role": "admin", "actor_ref": "admin-token"}


# === Pydantic Models ===


class CalendarEventCreateRequest(BaseModel):
    calendar_id: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1, max_length=120)
    starts_at: str = Field(min_length=1, max_length=64)
    location: str = Field(default="未定", max_length=120)
    capacity: int = Field(default=30, ge=1, le=5000)
    description: str = Field(default="", max_length=500)


class CalendarMemberInput(BaseModel):
    email: str | None = Field(default=None, max_length=160)
    display_name: str = Field(min_length=1, max_length=80)
    role: CalendarMemberRole = "member"


class CalendarMembersBulkRequest(BaseModel):
    members: list[CalendarMemberInput] = Field(min_length=1, max_length=50)


class CalendarMemberRoleUpdateRequest(BaseModel):
    role: CalendarMemberRole


class CalendarInviteCreateRequest(BaseModel):
    default_role: CalendarMemberRole = "member"
    max_uses: int = Field(default=5, ge=1, le=200)
    ttl_seconds: int = Field(default=900, ge=60, le=86400)


class CalendarInviteClaimRequest(BaseModel):
    token: str = Field(min_length=8, max_length=128)
    display_name: str = Field(default="招待メンバー", min_length=1, max_length=80)
    email: str | None = Field(default=None, max_length=160)


class TicketCreateRequest(BaseModel):
    holder: str = Field(default="ゲスト", min_length=1, max_length=80)
    event_id: int = Field(default=1, ge=1)
    lane_code: LaneCode = "general"


class AdminActionRequest(BaseModel):
    reason: str = Field(default="受付確認完了", max_length=200)


# === Helpers & Audit ===


def _normalize_member_ref(email: str | None, display_name: str) -> str:
    base = (email or display_name).strip().lower()
    return base[:120] if base else f"member-{secrets.token_hex(4)}"


def _record_calendar_audit(
    db: sqlite3.Connection,
    *,
    calendar_id: str,
    actor_ref: str,
    action: str,
    target_ref: str | None = None,
    payload: dict | None = None,
) -> None:
    db.execute(
        """
        INSERT INTO calendar_audit_logs (
            calendar_id, actor_ref, action, target_ref, payload_json
        )
        VALUES (?, ?, ?, ?, ?)
        """,
        (
            calendar_id,
            actor_ref,
            action,
            target_ref,
            json.dumps(payload or {}, ensure_ascii=False, separators=(",", ":")),
        ),
    )


def _require_shared_calendar(db: sqlite3.Connection, calendar_id: str) -> sqlite3.Row:
    cal = db.execute(
        "SELECT id, scope, name, owner_ref FROM calendars WHERE id = ?",
        (calendar_id,),
    ).fetchone()
    if not cal:
        raise HTTPException(status_code=404, detail="カレンダーが見つかりません")
    if cal["scope"] == "personal":
        raise HTTPException(
            status_code=400, detail="個人カレンダーはメンバー管理の対象外です"
        )
    return cal


# === Schema & Seed ===


def ensure_core_tables(db: sqlite3.Connection) -> None:
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS calendars (
            id TEXT PRIMARY KEY,
            scope TEXT NOT NULL CHECK (scope IN ('personal', 'group', 'company')),
            name TEXT NOT NULL,
            owner_ref TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS event (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            calendar_id TEXT NOT NULL DEFAULT 'cal-personal' REFERENCES calendars(id),
            title TEXT NOT NULL,
            starts_at TEXT NOT NULL,
            location TEXT NOT NULL DEFAULT '未定',
            capacity INTEGER NOT NULL DEFAULT 30,
            description TEXT NOT NULL DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS tickets (
            id TEXT PRIMARY KEY,
            event_id INTEGER NOT NULL REFERENCES event(id) ON DELETE CASCADE,
            holder TEXT NOT NULL,
            holder_label TEXT NOT NULL,
            assignee_ref TEXT,
            lane_code TEXT NOT NULL DEFAULT 'general',
            status TEXT NOT NULL DEFAULT 'confirmed',
            queue_number INTEGER NOT NULL,
            version INTEGER NOT NULL DEFAULT 1,
            created_at REAL NOT NULL,
            updated_at REAL NOT NULL,
            checked_in_at REAL
        );

        CREATE TABLE IF NOT EXISTS ticket_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
            event_type TEXT NOT NULL,
            from_status TEXT,
            to_status TEXT,
            actor_role TEXT NOT NULL DEFAULT 'system',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS idempotency_keys (
            idem_key TEXT PRIMARY KEY,
            ticket_id TEXT NOT NULL,
            created_at REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS handoffs (
            token TEXT PRIMARY KEY,
            ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
            expires_at REAL NOT NULL,
            claimed_at REAL
        );
        """
    )


def ensure_calendar_membership_tables(db: sqlite3.Connection) -> None:
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS calendar_members (
            calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
            member_ref TEXT NOT NULL,
            display_name TEXT NOT NULL,
            email TEXT,
            role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'staff', 'member')),
            joined_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (calendar_id, member_ref)
        );

        CREATE TABLE IF NOT EXISTS calendar_invites (
            token TEXT PRIMARY KEY,
            calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
            default_role TEXT NOT NULL DEFAULT 'member' CHECK (default_role IN ('admin', 'staff', 'member')),
            expires_at REAL NOT NULL,
            max_uses INTEGER NOT NULL DEFAULT 1,
            used_count INTEGER NOT NULL DEFAULT 0,
            created_by TEXT NOT NULL,
            created_at REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS calendar_audit_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
            actor_ref TEXT NOT NULL,
            action TEXT NOT NULL,
            target_ref TEXT,
            payload_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_calendar_audit_cal_id
            ON calendar_audit_logs(calendar_id, id DESC);
        """
    )


def seed_calendars(db: sqlite3.Connection) -> None:
    defaults = [
        ("cal-personal", "personal", "個人カレンダー", "owner-personal"),
        ("cal-group", "group", "グループカレンダー", "owner-group"),
        ("cal-company", "company", "会社カレンダー", "owner-company"),
    ]
    for cal_id, scope, name, owner_ref in defaults:
        db.execute(
            """
            INSERT OR IGNORE INTO calendars (id, scope, name, owner_ref)
            VALUES (?, ?, ?, ?)
            """,
            (cal_id, scope, name, owner_ref),
        )

    event_count = db.execute("SELECT COUNT(*) FROM event").fetchone()[0]
    if event_count == 0:
        db.executemany(
            """
            INSERT INTO event (calendar_id, title, starts_at, location, capacity, description)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    "cal-personal",
                    "個人スケジュール受付",
                    "2026-12-31T15:00:00+09:00",
                    "オンライン",
                    20,
                    "個人用の予定枠",
                ),
                (
                    "cal-group",
                    "プロジェクト定例・整理券枠",
                    "2026-12-31T16:00:00+09:00",
                    "立川ルームA",
                    40,
                    "グループメンバー向けの共有イベント",
                ),
                (
                    "cal-company",
                    "全社ブリーフィング",
                    "2027-01-06T10:00:00+09:00",
                    "メインホール",
                    120,
                    "会社全体の案内・受付管理",
                ),
            ],
        )


def seed_calendar_owners(db: sqlite3.Connection) -> None:
    rows = db.execute(
        "SELECT id, owner_ref FROM calendars WHERE scope IN ('group', 'company')"
    ).fetchall()
    for r in rows:
        db.execute(
            """
            INSERT OR IGNORE INTO calendar_members (
                calendar_id, member_ref, display_name, email, role
            )
            VALUES (?, ?, ?, NULL, 'owner')
            """,
            (r["id"], r["owner_ref"], r["owner_ref"]),
        )


def run_migrations(db: sqlite3.Connection) -> None:
    db.execute("BEGIN IMMEDIATE")
    try:
        ensure_core_tables(db)
        ensure_calendar_membership_tables(db)
        seed_calendars(db)
        seed_calendar_owners(db)
        db.commit()
    except Exception:
        db.rollback()
        raise


@app.on_event("startup")
def on_startup() -> None:
    with db_connect() as db:
        run_migrations(db)


# === Calendar & Events ===


@app.get("/api/calendar/events")
def list_calendar_events(scope: CalendarScope | None = None):
    with db_connect() as db:
        if scope:
            rows = db.execute(
                """
                SELECT e.id, e.calendar_id, c.scope, c.name AS calendar_name,
                       e.title, e.starts_at, e.location, e.capacity, e.description
                FROM event e
                JOIN calendars c ON c.id = e.calendar_id
                WHERE c.scope = ?
                ORDER BY e.starts_at ASC, e.id ASC
                """,
                (scope,),
            ).fetchall()
        else:
            rows = db.execute(
                """
                SELECT e.id, e.calendar_id, c.scope, c.name AS calendar_name,
                       e.title, e.starts_at, e.location, e.capacity, e.description
                FROM event e
                JOIN calendars c ON c.id = e.calendar_id
                ORDER BY e.starts_at ASC, e.id ASC
                """
            ).fetchall()
    return {"events": [dict(r) for r in rows]}


@app.post("/api/calendar/events", status_code=201)
def create_calendar_event(payload: CalendarEventCreateRequest):
    with db_connect() as db:
        db.execute("BEGIN IMMEDIATE")
        try:
            cal = db.execute(
                "SELECT id, scope FROM calendars WHERE id = ?",
                (payload.calendar_id,),
            ).fetchone()
            if not cal:
                raise HTTPException(status_code=404, detail="カレンダーが見つかりません")

            cur = db.execute(
                """
                INSERT INTO event (calendar_id, title, starts_at, location, capacity, description)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    payload.calendar_id,
                    payload.title.strip(),
                    payload.starts_at.strip(),
                    payload.location.strip() or "未定",
                    payload.capacity,
                    payload.description.strip(),
                ),
            )
            event_id = cur.lastrowid
            db.commit()
        except Exception:
            db.rollback()
            raise
    return {"id": event_id, "calendar_id": payload.calendar_id, "scope": cal["scope"]}


# === Calendar Membership, Roles & QR Invites ===


@app.get("/api/calendars/{calendar_id}/members")
def list_calendar_members(
    calendar_id: str,
    actor: dict[str, str] = Depends(require_admin_actor),
):
    with db_connect() as db:
        cal = _require_shared_calendar(db, calendar_id)
        rows = [
            dict(r)
            for r in db.execute(
                """
                SELECT calendar_id, member_ref, display_name, email, role, joined_at
                FROM calendar_members
                WHERE calendar_id = ?
                ORDER BY
                    CASE role
                        WHEN 'owner' THEN 0
                        WHEN 'admin' THEN 1
                        WHEN 'staff' THEN 2
                        ELSE 3
                    END,
                    joined_at ASC
                """,
                (calendar_id,),
            ).fetchall()
        ]
    return {
        "calendar_id": cal["id"],
        "scope": cal["scope"],
        "actor_role": actor["role"],
        "count": len(rows),
        "members": rows,
    }


@app.post("/api/calendars/{calendar_id}/members", status_code=201)
def add_calendar_members(
    calendar_id: str,
    payload: CalendarMembersBulkRequest,
    actor: dict[str, str] = Depends(require_admin_actor),
):
    with db_connect() as db:
        db.execute("BEGIN IMMEDIATE")
        try:
            cal = _require_shared_calendar(db, calendar_id)
            saved: list[dict] = []
            for item in payload.members:
                email = (
                    item.email.strip().lower()
                    if item.email and item.email.strip()
                    else None
                )
                display_name = item.display_name.strip()
                member_ref = _normalize_member_ref(email, display_name)

                existing = db.execute(
                    "SELECT role FROM calendar_members WHERE calendar_id = ? AND member_ref = ?",
                    (calendar_id, member_ref),
                ).fetchone()
                effective_role = (
                    "owner" if existing and existing["role"] == "owner" else item.role
                )

                db.execute(
                    """
                    INSERT INTO calendar_members (
                        calendar_id, member_ref, display_name, email, role
                    )
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(calendar_id, member_ref) DO UPDATE SET
                        display_name = excluded.display_name,
                        email = COALESCE(excluded.email, calendar_members.email),
                        role = excluded.role
                    """,
                    (calendar_id, member_ref, display_name, email, effective_role),
                )
                _record_calendar_audit(
                    db,
                    calendar_id=cal["id"],
                    actor_ref=actor["actor_ref"],
                    action="member_upserted",
                    target_ref=member_ref,
                    payload={"role": effective_role, "email": email},
                )
                saved.append(
                    {
                        "member_ref": member_ref,
                        "display_name": display_name,
                        "email": email,
                        "role": effective_role,
                    }
                )
            db.commit()
        except Exception:
            db.rollback()
            raise
    return {"ok": True, "calendar_id": calendar_id, "members": saved}


@app.patch("/api/calendars/{calendar_id}/members/{member_ref}")
def update_calendar_member_role(
    calendar_id: str,
    member_ref: str,
    payload: CalendarMemberRoleUpdateRequest,
    actor: dict[str, str] = Depends(require_admin_actor),
):
    with db_connect() as db:
        db.execute("BEGIN IMMEDIATE")
        try:
            cal = _require_shared_calendar(db, calendar_id)
            row = db.execute(
                "SELECT role FROM calendar_members WHERE calendar_id = ? AND member_ref = ?",
                (calendar_id, member_ref),
            ).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="メンバーが見つかりません")
            if row["role"] == "owner":
                raise HTTPException(status_code=409, detail="owner の役割は変更できません")

            db.execute(
                "UPDATE calendar_members SET role = ? WHERE calendar_id = ? AND member_ref = ?",
                (payload.role, calendar_id, member_ref),
            )
            _record_calendar_audit(
                db,
                calendar_id=cal["id"],
                actor_ref=actor["actor_ref"],
                action="member_role_updated",
                target_ref=member_ref,
                payload={"from_role": row["role"], "to_role": payload.role},
            )
            db.commit()
        except Exception:
            db.rollback()
            raise
    return {"ok": True, "member_ref": member_ref, "role": payload.role}


@app.delete("/api/calendars/{calendar_id}/members/{member_ref}")
def remove_calendar_member(
    calendar_id: str,
    member_ref: str,
    actor: dict[str, str] = Depends(require_admin_actor),
):
    with db_connect() as db:
        db.execute("BEGIN IMMEDIATE")
        try:
            cal = _require_shared_calendar(db, calendar_id)
            row = db.execute(
                "SELECT role FROM calendar_members WHERE calendar_id = ? AND member_ref = ?",
                (calendar_id, member_ref),
            ).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="メンバーが見つかりません")
            if row["role"] == "owner":
                owner_count = db.execute(
                    "SELECT COUNT(*) FROM calendar_members WHERE calendar_id = ? AND role = 'owner'",
                    (calendar_id,),
                ).fetchone()[0]
                if owner_count <= 1:
                    raise HTTPException(
                        status_code=409, detail="最後の owner は退会させられません"
                    )

            db.execute(
                "DELETE FROM calendar_members WHERE calendar_id = ? AND member_ref = ?",
                (calendar_id, member_ref),
            )
            _record_calendar_audit(
                db,
                calendar_id=cal["id"],
                actor_ref=actor["actor_ref"],
                action="member_removed",
                target_ref=member_ref,
                payload={"previous_role": row["role"]},
            )
            db.commit()
        except Exception:
            db.rollback()
            raise
    return {"ok": True, "member_ref": member_ref}


@app.post("/api/calendars/{calendar_id}/invites", status_code=201)
def create_calendar_invite(
    calendar_id: str,
    payload: CalendarInviteCreateRequest,
    actor: dict[str, str] = Depends(require_admin_actor),
):
    now = time.time()
    expires_at = now + payload.ttl_seconds
    token = secrets.token_urlsafe(18)

    with db_connect() as db:
        db.execute("BEGIN IMMEDIATE")
        try:
            cal = _require_shared_calendar(db, calendar_id)
            db.execute(
                """
                INSERT INTO calendar_invites (
                    token, calendar_id, default_role, expires_at, max_uses, used_count, created_by, created_at
                )
                VALUES (?, ?, ?, ?, ?, 0, ?, ?)
                """,
                (
                    token,
                    cal["id"],
                    payload.default_role,
                    expires_at,
                    payload.max_uses,
                    actor["actor_ref"],
                    now,
                ),
            )
            _record_calendar_audit(
                db,
                calendar_id=cal["id"],
                actor_ref=actor["actor_ref"],
                action="invite_created",
                payload={
                    "default_role": payload.default_role,
                    "max_uses": payload.max_uses,
                    "expires_at": int(expires_at * 1000),
                },
            )
            db.commit()
        except Exception:
            db.rollback()
            raise

    invite_url = f"/events?scope={cal['scope']}&inviteToken={token}"
    return {
        "token": token,
        "invite_url": invite_url,
        "default_role": payload.default_role,
        "expires_at": int(expires_at * 1000),
        "max_uses": payload.max_uses,
    }


@app.post("/api/calendars/invites/claim")
def claim_calendar_invite(payload: CalendarInviteClaimRequest):
    now = time.time()
    with db_connect() as db:
        db.execute("BEGIN IMMEDIATE")
        try:
            inv = db.execute(
                "SELECT * FROM calendar_invites WHERE token = ?",
                (payload.token.strip(),),
            ).fetchone()
            if not inv or inv["expires_at"] < now or inv["used_count"] >= inv["max_uses"]:
                raise HTTPException(
                    status_code=410, detail="招待コードは期限切れか、利用上限に達しています"
                )

            email = (
                payload.email.strip().lower()
                if payload.email and payload.email.strip()
                else None
            )
            display_name = payload.display_name.strip() or "招待メンバー"
            member_ref = _normalize_member_ref(email, display_name)

            existing = db.execute(
                "SELECT role FROM calendar_members WHERE calendar_id = ? AND member_ref = ?",
                (inv["calendar_id"], member_ref),
            ).fetchone()
            role = existing["role"] if existing else inv["default_role"]

            db.execute(
                """
                INSERT INTO calendar_members (
                    calendar_id, member_ref, display_name, email, role
                )
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(calendar_id, member_ref) DO UPDATE SET
                    display_name = excluded.display_name,
                    email = COALESCE(excluded.email, calendar_members.email)
                """,
                (inv["calendar_id"], member_ref, display_name, email, role),
            )
            db.execute(
                "UPDATE calendar_invites SET used_count = used_count + 1 WHERE token = ?",
                (inv["token"],),
            )
            _record_calendar_audit(
                db,
                calendar_id=inv["calendar_id"],
                actor_ref="invite_claim",
                action="invite_claimed",
                target_ref=member_ref,
                payload={"role": role},
            )
            db.commit()
        except Exception:
            db.rollback()
            raise

    return {
        "ok": True,
        "calendar_id": inv["calendar_id"],
        "member_ref": member_ref,
        "role": role,
    }


@app.get("/api/calendars/{calendar_id}/audit-logs")
def list_calendar_audit_logs(
    calendar_id: str,
    limit: int = 50,
    actor: dict[str, str] = Depends(require_admin_actor),
):
    safe_limit = max(1, min(limit, 200))
    with db_connect() as db:
        cal = _require_shared_calendar(db, calendar_id)
        rows = [
            dict(r)
            for r in db.execute(
                """
                SELECT id, calendar_id, actor_ref, action, target_ref, payload_json, created_at
                FROM calendar_audit_logs
                WHERE calendar_id = ?
                ORDER BY id DESC
                LIMIT ?
                """,
                (calendar_id, safe_limit),
            ).fetchall()
        ]
    return {
        "calendar_id": cal["id"],
        "actor_role": actor["role"],
        "count": len(rows),
        "logs": rows,
    }


# === Admin Holders (StaffPage 用) ===


@app.get("/api/admin/events/{event_id}/holders")
def list_event_holders(
    event_id: int,
    status: HolderStatusFilter | None = None,
    actor: dict[str, str] = Depends(require_admin_actor),
):
    with db_connect() as db:
        ev = db.execute("SELECT id, title FROM event WHERE id = ?", (event_id,)).fetchone()
        if not ev:
            raise HTTPException(status_code=404, detail="イベントが見つかりません")

        if status:
            rows = db.execute(
                """
                SELECT id, event_id, holder_label, assignee_ref, lane_code, status,
                       queue_number, version, created_at, updated_at, checked_in_at
                FROM tickets
                WHERE event_id = ? AND status = ?
                ORDER BY queue_number ASC
                """,
                (event_id, status),
            ).fetchall()
        else:
            rows = db.execute(
                """
                SELECT id, event_id, holder_label, assignee_ref, lane_code, status,
                       queue_number, version, created_at, updated_at, checked_in_at
                FROM tickets
                WHERE event_id = ?
                ORDER BY queue_number ASC
                """,
                (event_id,),
            ).fetchall()

    return {
        "event_id": ev["id"],
        "event_title": ev["title"],
        "actor_role": actor["role"],
        "count": len(rows),
        "holders": [dict(r) for r in rows],
    }