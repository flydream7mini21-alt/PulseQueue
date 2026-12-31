import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EventsPage } from "./pages/EventsPage";
import { StaffPage } from "./pages/StaffPage";
import { LeaderPage } from "./pages/LeaderConsolePage";

export type TicketAuditEvent = {
  id: number;
  event_type: string;
  from_status: string | null;
  to_status: string | null;
  actor_role: "owner" | "admin" | "staff" | "system";
  created_at: string;
};

export type TicketDetail = {
  id: string;
  event_id: number;
  holder: string;
  holder_label: string;
  lane_code: "general" | "priority";
  status: "confirmed" | "waitlisted" | "cancelled" | "transferred" | "checked_in";
  queue_number: number;
  queue_position: number | null;
  version: number;
  created_at: number;
  events?: TicketAuditEvent[];
};

const EVENT_LABELS: Record<string, string> = {
  seed_issued: "初期発行",
  ticket_issued: "整理券発行",
  ticket_cancelled: "キャンセル",
  ticket_promoted: "自動繰り上げ",
  handoff_created: "引き継ぎコード発行",
  handoff_transferred_out: "引き継ぎ元完了",
  handoff_claimed: "引き継ぎ受取",
  admin_check_in: "管理者チェックイン",
  admin_promote: "管理者繰り上げ",
};

export function TicketAuditTimeline({ events }: { events: TicketAuditEvent[] }) {
  if (events.length === 0) {
    return <p className="text-xs text-[#838b84]">監査ログはまだありません。</p>;
  }

  return (
    <ol className="space-y-2 border-l-2 border-[#dfe3d8] pl-4">
      {events.map((ev) => (
        <li key={ev.id} className="text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">
              {EVENT_LABELS[ev.event_type] ?? ev.event_type}
            </span>
            <span className="rounded bg-[#eef2e8] px-1.5 py-0.5 text-xs text-[#315d4c]">
              {ev.actor_role}
            </span>
            {(ev.from_status || ev.to_status) && (
              <span className="text-xs text-[#838b84]">
                {ev.from_status ?? "-"} → {ev.to_status ?? "-"}
              </span>
            )}
          </div>
          <div className="text-xs text-[#9aa199]">{ev.created_at}</div>
        </li>
      ))}
    </ol>
  );
}



const STORAGE_TICKET_KEY = "pulsequeue_ticket_id";

type RoutePath = "/" | "/events" | "/queue" | "/handoff" | "/staff" | "/leader";

function normalizeRoute(pathname: string): RoutePath {
  if (pathname.startsWith("/events")) return "/events";
  if (pathname.startsWith("/queue")) return "/queue";
  if (pathname.startsWith("/handoff")) return "/handoff";
  if (pathname.startsWith("/staff")) return "/staff";
  if (pathname.startsWith("/leader")) return "/leader";
  return "/";
}

function getEventIdFromSearch(search: string): number {
  const params = new URLSearchParams(search);
  const raw = params.get("eventId");
  const parsed = raw ? Number.parseInt(raw, 10) : 1;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function createIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `pq-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function requestCreateTicket(params: {
  holder: string;
  eventId: number;
  laneCode?: "general" | "priority";
  idempotencyKey: string;
}): Promise<TicketDetail> {
  const res = await fetch("/api/tickets", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": params.idempotencyKey,
    },
    body: JSON.stringify({
      holder: params.holder.trim() || "ゲスト",
      event_id: params.eventId,
      lane_code: params.laneCode ?? "general",
    }),
  });

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { detail?: string } | null;
    throw new Error(body?.detail ?? `発行に失敗しました (${res.status})`);
  }

  return (await res.json()) as TicketDetail;
}

export function App() {
  const [route, setRoute] = useState<RoutePath>(() => normalizeRoute(window.location.pathname));
  const [eventId, setEventId] = useState<number>(() => getEventIdFromSearch(window.location.search));

  const [holderInput, setHolderInput] = useState("ゲスト");
  const [laneCode, setLaneCode] = useState<"general" | "priority">("general");
  const [ticketId, setTicketId] = useState<string>(() => localStorage.getItem(STORAGE_TICKET_KEY) ?? "");
  const [ticket, setTicket] = useState<TicketDetail | null>(null);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [queueBusy, setQueueBusy] = useState(false);
  const pendingIdempotencyKeyRef = useRef<string | null>(null);

  const [handoffToken, setHandoffToken] = useState("");
  const [claimHolder, setClaimHolder] = useState("引き継ぎユーザー");
  const [handoffMsg, setHandoffMsg] = useState<string | null>(null);

  const navigate = useCallback((next: string) => {
    window.history.pushState({}, "", next);
    setRoute(normalizeRoute(window.location.pathname));
    setEventId(getEventIdFromSearch(window.location.search));
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setRoute(normalizeRoute(window.location.pathname));
      setEventId(getEventIdFromSearch(window.location.search));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const fetchTicketDetail = useCallback(async (targetId: string) => {
    if (!targetId) {
      setTicket(null);
      return;
    }
    setQueueError(null);
    try {
      const res = await fetch(`/api/tickets/${encodeURIComponent(targetId)}`);
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { detail?: string } | null;
        throw new Error(body?.detail ?? `整理券の取得に失敗しました (${res.status})`);
      }
      setTicket((await res.json()) as TicketDetail);
    } catch (err) {
      setQueueError(err instanceof Error ? err.message : "取得エラー");
    }
  }, []);

  useEffect(() => {
    if (ticketId) {
      localStorage.setItem(STORAGE_TICKET_KEY, ticketId);
      void fetchTicketDetail(ticketId);
    }
  }, [ticketId, fetchTicketDetail]);

  const handleIssueTicket = useCallback(async () => {
    setQueueBusy(true);
    setQueueError(null);
    const idempotencyKey = pendingIdempotencyKeyRef.current ?? createIdempotencyKey();
    pendingIdempotencyKeyRef.current = idempotencyKey;

    try {
      const created = await requestCreateTicket({
        holder: holderInput,
        eventId,
        laneCode,
        idempotencyKey,
      });
      pendingIdempotencyKeyRef.current = null;
      setTicketId(created.id);
      await fetchTicketDetail(created.id);
    } catch (err) {
      setQueueError(err instanceof Error ? err.message : "発行エラー");
    } finally {
      setQueueBusy(false);
    }
  }, [eventId, fetchTicketDetail, holderInput, laneCode]);

  const handleCancelTicket = useCallback(async () => {
    if (!ticketId) return;
    setQueueBusy(true);
    setQueueError(null);
    try {
      const res = await fetch(`/api/tickets/${encodeURIComponent(ticketId)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { detail?: string } | null;
        throw new Error(body?.detail ?? `キャンセルに失敗しました (${res.status})`);
      }
      await fetchTicketDetail(ticketId);
    } catch (err) {
      setQueueError(err instanceof Error ? err.message : "キャンセルエラー");
    } finally {
      setQueueBusy(false);
    }
  }, [fetchTicketDetail, ticketId]);

  const handleCreateHandoff = useCallback(async () => {
    if (!ticketId) return;
    setHandoffMsg(null);
    const res = await fetch("/api/handoffs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ticket_id: ticketId }),
    });
    const data = (await res.json().catch(() => null)) as { token?: string; detail?: string } | null;
    if (!res.ok || !data?.token) {
      setHandoffMsg(data?.detail ?? `引き継ぎコード発行失敗 (${res.status})`);
      return;
    }
    setHandoffToken(data.token);
    setHandoffMsg("引き継ぎコードを発行しました（有効期限5分）。");
    await fetchTicketDetail(ticketId);
  }, [fetchTicketDetail, ticketId]);

  const handleClaimHandoff = useCallback(async () => {
    setHandoffMsg(null);
    const res = await fetch("/api/handoffs/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: handoffToken.trim(),
        holder: claimHolder.trim() || "ゲスト",
      }),
    });
    const data = (await res.json().catch(() => null)) as (TicketDetail & { detail?: string }) | null;
    if (!res.ok || !data?.id) {
      setHandoffMsg(data?.detail ?? `引き継ぎ失敗 (${res.status})`);
      return;
    }
    const nextEventId = data.event_id || eventId;
    setTicketId(data.id);
    setTicket(data);
    setHandoffMsg(`引き継ぎ完了: 整理券 #${data.queue_number}`);
    navigate(`/queue?eventId=${nextEventId}`);
  }, [claimHolder, eventId, handoffToken, navigate]);

 const navItems = useMemo(
  () => [
    { path: "/" as const, label: "ホーム" },
    { path: "/events" as const, label: "カレンダー" },
    { path: "/queue" as const, label: "整理券" },
    { path: "/handoff" as const, label: "引き継ぎ" },
    { path: "/leader" as const, label: "リーダー" },
  ],
  []
);

  /* === 管理者専用シェル（/staff） === */
  if (route === "/staff") {
    return (
      <div className="staff-shell">
        <header className="staff-topbar">
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span className="staff-badge">STAFF ONLY</span>
            <span style={{ fontWeight: 700, fontSize: 15 }}>PulseQueue 管理者コンソール</span>
          </div>
          <button
            type="button"
            onClick={() => navigate(`/queue?eventId=${eventId}`)}
            className="btn-secondary"
          >
            一般向け画面へ戻る
          </button>
        </header>

        <main style={{ maxWidth: 1080, margin: "0 auto", padding: "28px 20px" }}>
          <StaffPage
            initialEventId={eventId}
            onBack={() => navigate(`/queue?eventId=${eventId}`)}
            onTicketUpdated={(updatedId) => {
              if (updatedId === ticketId) {
                void fetchTicketDetail(ticketId);
              }
            }}
          />
        </main>
      </div>
    );
  }

  /* === 一般向けシェル（/ ・ /events ・ /queue ・ /handoff） === */
  return (
    <div className="app-shell">
      <header className="topbar">
        <button
          type="button"
          onClick={() => navigate("/")}
          className="brand"
          style={{ background: "transparent", border: 0, padding: 0 }}
        >
          <span className="brand-symbol" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span>
            Pulse<span className="brand-queue">Queue</span>
          </span>
          <span className="brand-beta">BETA</span>
        </button>

        <nav className="desktop-nav" aria-label="メインナビゲーション">
          {navItems.map((item) => {
            const active = route === item.path;
            const href = item.path === "/queue" ? `/queue?eventId=${eventId}` : item.path;
            return (
              <a
                key={item.path}
                href={href}
                className={active ? "nav-current" : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  navigate(href);
                }}
              >
                {item.label}
              </a>
            );
          })}
        </nav>

        <div className="top-actions">
          <button
            type="button"
            onClick={() => navigate(`/staff?eventId=${eventId}`)}
            className="btn-secondary"
            style={{ padding: "7px 12px", fontSize: 12 }}
          >
            管理者専用
          </button>
        </div>
      </header>

      <main style={{ maxWidth: 1080, margin: "0 auto", padding: "28px 20px 64px" }}>
        {route === "/" && (
          <section className="pq-card" style={{ padding: "36px 32px" }}>
            <div className="eyebrow" style={{ marginBottom: 12 }}>
              <span className="kicker-line" />
              <span>PULSEQUEUE · EVENT & QUEUE</span>
            </div>
            <h1 style={{ fontSize: 28, fontWeight: 700, margin: "0 0 12px", letterSpacing: "-0.8px" }}>
              PulseQueue
            </h1>
            <p style={{ color: "#68736a", lineHeight: 1.8, margin: "0 0 24px" }}>
              個人・グループ・会社のカレンダー予定から整理券を発行し、引き継ぎや監査ログまでスマートフォン・PCで管理できます。
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
              <button type="button" onClick={() => navigate("/events")} className="btn-primary">
                カレンダーから選ぶ
              </button>
              <button
                type="button"
                onClick={() => navigate(`/queue?eventId=${eventId}`)}
                className="btn-secondary"
              >
                整理券画面へ
              </button>
              <button type="button" onClick={() => navigate("/handoff")} className="btn-secondary">
                引き継ぎ画面へ
              </button>
            </div>
          </section>
        )}
        
        {route === "/events" && (
  <section className="pq-card" style={{ padding: 24 }}>
    <EventsPage
      onSelectEvent={(id) => navigate(`/queue?eventId=${id}`)}
      onOpenLeader={(calendarId) => navigate(`/leader?calendarId=${calendarId}`)}
    />
  </section>
)}

        {route === "/leader" && (
         <section className="pq-card" style={{ padding: 24 }}>
          <LeaderPage />
         </section>
        )}

        {route === "/queue" && (
          <section className="pq-card" style={{ padding: 28, display: "grid", gap: 20 }}>
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 12 }}>
              <div>
                <h1 style={{ fontSize: 22, fontWeight: 700, margin: "0 0 4px" }}>整理券・監査ログ</h1>
                <p style={{ fontSize: 13, color: "#68736a", margin: 0 }}>対象イベントID: #{eventId}</p>
              </div>
              <button type="button" onClick={() => navigate("/events")} className="btn-secondary">
                カレンダーへ戻る
              </button>
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
              <input
                type="text"
                value={holderInput}
                onChange={(e) => setHolderInput(e.target.value)}
                placeholder="表示名（例: ゲスト）"
                className="text-input"
                style={{ width: 220, height: 40 }}
              />
              <select
                value={laneCode}
                onChange={(e) => setLaneCode(e.target.value as "general" | "priority")}
                className="text-input"
                style={{ width: 140, height: 40 }}
              >
                <option value="general">general</option>
                <option value="priority">priority</option>
              </select>
              <button
                type="button"
                disabled={queueBusy}
                onClick={() => void handleIssueTicket()}
                className="btn-primary"
              >
                整理券を発行
              </button>
              {ticketId && (
                <>
                  <button
                    type="button"
                    disabled={queueBusy}
                    onClick={() => void fetchTicketDetail(ticketId)}
                    className="btn-secondary"
                  >
                    再取得
                  </button>
                  <button
                    type="button"
                    disabled={queueBusy}
                    onClick={() => void handleCancelTicket()}
                    className="btn-secondary"
                  >
                    キャンセル
                  </button>
                  <button
                    type="button"
                    disabled={queueBusy}
                    onClick={() => void handleCreateHandoff()}
                    className="btn-secondary"
                  >
                    引き継ぎコード発行
                  </button>
                </>
              )}
            </div>

            {queueError && (
              <div
                role="alert"
                style={{
                  padding: 12,
                  borderRadius: 8,
                  background: "#fff2ee",
                  color: "#a65d4e",
                  border: "1px solid #f0d7cf",
                }}
              >
                {queueError}
              </div>
            )}

            {ticket && (
              <div
                style={{
                  padding: 18,
                  borderRadius: 10,
                  border: "1px solid #e7e8e1",
                  background: "#fcfbf8",
                  display: "grid",
                  gap: 14,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 12, color: "#838b84" }}>ID: {ticket.id}</div>
                    <h2 style={{ fontSize: 18, fontWeight: 700, margin: "4px 0 0" }}>
                      番号 #{ticket.queue_number} · {ticket.holder_label}
                    </h2>
                  </div>
                  <span
                    style={{
                      padding: "5px 12px",
                      borderRadius: 999,
                      background: "#315d4c",
                      color: "#fff",
                      fontSize: 12,
                      fontWeight: 600,
                    }}
                  >
                    {ticket.status}
                  </span>
                </div>

                <div>
                  <h3 style={{ fontSize: 13, fontWeight: 700, margin: "0 0 8px" }}>監査ログタイムライン</h3>
                  <TicketAuditTimeline events={ticket.events ?? []} />
                </div>
              </div>
            )}
          </section>
        )}

        {route === "/handoff" && (
          <section className="pq-card" style={{ padding: 28, display: "grid", gap: 16 }}>
            <h1 style={{ fontSize: 22, fontWeight: 700, margin: 0 }}>整理券の引き継ぎ</h1>
            {handoffToken && (
              <div
                style={{
                  padding: 12,
                  borderRadius: 8,
                  background: "#f3f4ee",
                  fontSize: 12,
                  wordBreak: "break-all",
                }}
              >
                発行済みトークン: {handoffToken}
              </div>
            )}
            <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))" }}>
              <input
                type="text"
                value={handoffToken}
                onChange={(e) => setHandoffToken(e.target.value)}
                placeholder="引き継ぎトークン"
                className="text-input"
              />
              <input
                type="text"
                value={claimHolder}
                onChange={(e) => setClaimHolder(e.target.value)}
                placeholder="受取人名"
                className="text-input"
              />
            </div>
            <div>
              <button type="button" onClick={() => void handleClaimHandoff()} className="btn-primary">
                引き継ぎを確定
              </button>
            </div>
            {handoffMsg && <p style={{ fontSize: 13, color: "#315d4c", margin: 0 }}>{handoffMsg}</p>}
          </section>
        )}
      </main>
    </div>
  );
}

export default App;