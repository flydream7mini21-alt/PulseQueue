import { useCallback, useEffect, useState } from "react";
import { CalendarMembersPanel } from "../components/CalendarMembersPanel";

type Scope = "personal" | "group" | "company";
type SharedCalendarId = "cal-group" | "cal-company";

type CalendarEventItem = {
  id: number;
  calendar_id: string;
  scope: Scope;
  calendar_name: string;
  title: string;
  starts_at: string;
  location: string;
  capacity: number;
  description: string;
};

export type EventsPageProps = {
  onSelectEvent?: (eventId: number) => void;
  onOpenLeader?: (calendarId: SharedCalendarId) => void;
};

const SCOPE_TO_CALENDAR_ID: Record<Exclude<Scope, "personal">, SharedCalendarId> = {
  group: "cal-group",
  company: "cal-company",
};

const ADMIN_TOKEN_STORAGE_KEY = "pulsequeue_admin_token";

function parseScope(raw: string | null): Scope {
  if (raw === "group" || raw === "company" || raw === "personal") {
    return raw;
  }
  return "personal";
}

function readSearchParams(): URLSearchParams {
  if (typeof window === "undefined") return new URLSearchParams();
  return new URLSearchParams(window.location.search);
}

function writeSearchParams(next: URLSearchParams): void {
  if (typeof window === "undefined") return;
  const qs = next.toString();
  const url = `${window.location.pathname}${qs ? `?${qs}` : ""}`;
  window.history.replaceState({}, "", url);
}

export function EventsPage({ onSelectEvent, onOpenLeader }: EventsPageProps) {
  const [searchParams, setSearchParams] = useState<URLSearchParams>(() =>
    readSearchParams()
  );
  const initialScope = parseScope(searchParams.get("scope"));
  const inviteTokenFromUrl = searchParams.get("inviteToken") ?? "";

  const [scope, setScope] = useState<Scope>(initialScope);
  const [events, setEvents] = useState<CalendarEventItem[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [eventsError, setEventsError] = useState<string | null>(null);

  const [inviteToken, setInviteToken] = useState(inviteTokenFromUrl);
  const [claimName, setClaimName] = useState("");
  const [claimEmail, setClaimEmail] = useState("");
  const [claimStatus, setClaimStatus] = useState<string | null>(null);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claiming, setClaiming] = useState(false);

  const [refreshKey, setRefreshKey] = useState(0);
  const [adminToken, setAdminToken] = useState<string>(() => {
    try {
      return sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY) ?? "dev-admin-token";
    } catch {
      return "dev-admin-token";
    }
  });

  useEffect(() => {
    const syncFromLocation = () => {
      const next = readSearchParams();
      const nextScope = parseScope(next.get("scope"));
      console.log("popstate sync", {
        search: window.location.search,
        nextScope,
        onOpenLeaderType: typeof onOpenLeader,
      });
      setSearchParams(next);
      setScope(nextScope);
      setInviteToken(next.get("inviteToken") ?? "");
    };
    window.addEventListener("popstate", syncFromLocation);
    return () => window.removeEventListener("popstate", syncFromLocation);
  }, [onOpenLeader]);

  const loadEvents = useCallback(async (targetScope: Scope) => {
    setEventsLoading(true);
    setEventsError(null);
    try {
      const res = await fetch(
        `/api/calendar/events?scope=${encodeURIComponent(targetScope)}`
      );
      const body = (await res.json().catch(() => null)) as
        | { events?: CalendarEventItem[]; detail?: string }
        | null;
      if (!res.ok || !body?.events) {
        throw new Error(body?.detail ?? `イベント取得に失敗しました (${res.status})`);
      }
      setEvents(body.events);
    } catch (e) {
      setEventsError(e instanceof Error ? e.message : "取得エラー");
      setEvents([]);
    } finally {
      setEventsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadEvents(scope);
  }, [loadEvents, scope]);

  const handleScopeChange = (next: Scope) => {
    setScope(next);
    const nextParams = new URLSearchParams(readSearchParams());
    nextParams.set("scope", next);
    if (next === "personal") {
      nextParams.delete("inviteToken");
    }
    writeSearchParams(nextParams);
    setSearchParams(nextParams);

    // グループ / 会社を選んだらリーダー専用画面へ移動
    if (next !== "personal" && onOpenLeader) {
      onOpenLeader(SCOPE_TO_CALENDAR_ID[next]);
    }
  };

  const handleAdminTokenChange = (nextToken: string) => {
    setAdminToken(nextToken);
    try {
      sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, nextToken);
    } catch {
      // ignore storage restriction
    }
  };

  const handleClaimInvite = async () => {
    if (!inviteToken.trim() || !claimName.trim()) return;
    setClaiming(true);
    setClaimError(null);
    setClaimStatus(null);
    try {
      const res = await fetch("/api/calendars/invites/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: inviteToken.trim(),
          display_name: claimName.trim(),
          email: claimEmail.trim() || null,
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { role?: string; calendar_id?: string; detail?: string }
        | null;
      if (!res.ok) {
        throw new Error(data?.detail ?? `参加に失敗しました (${res.status})`);
      }
      setClaimStatus(
        `${data?.calendar_id ?? "カレンダー"} に（ロール: ${data?.role ?? "member"}）で参加しました。`
      );
      setClaimName("");
      setClaimEmail("");
      setRefreshKey((prev) => prev + 1);
    } catch (e) {
      setClaimError(e instanceof Error ? e.message : "参加エラー");
    } finally {
      setClaiming(false);
    }
  };

  const activeCalendarId =
    scope === "personal" ? null : SCOPE_TO_CALENDAR_ID[scope];

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2">
          {(["personal", "group", "company"] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => handleScopeChange(s)}
              className={scope === s ? "btn-primary" : "btn-secondary"}
            >
              {s === "personal" ? "個人" : s === "group" ? "グループ" : "会社"}
            </button>
          ))}
        </div>

        {activeCalendarId && (
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs text-[#526253]">
              <span>管理トークン:</span>
              <input
                type="password"
                value={adminToken}
                onChange={(e) => handleAdminTokenChange(e.target.value)}
                placeholder="X-Admin-Token"
                className="rounded border border-[#cbd5c8] bg-white px-2.5 py-1.5 text-xs text-[#27312d]"
              />
            </label>
            {onOpenLeader && (
              <button
                type="button"
                onClick={() => onOpenLeader(activeCalendarId)}
                className="btn-secondary !px-3 !py-1.5 !text-xs"
              >
                リーダー画面へ
              </button>
            )}
          </div>
        )}
      </div>

      {inviteToken && (
        <section className="space-y-3 rounded-xl border border-[#c8d5c1] bg-[#f4f7f1] p-4">
          <h2 className="text-sm font-bold text-[#27312d]">
            招待コードでカレンダーに参加
          </h2>
          <div className="grid gap-2 sm:grid-cols-3">
            <input
              type="text"
              value={inviteToken}
              onChange={(e) => setInviteToken(e.target.value)}
              placeholder="招待トークン"
              className="rounded border border-[#cbd5c8] bg-white px-3 py-2 text-xs"
            />
            <input
              type="text"
              value={claimName}
              onChange={(e) => setClaimName(e.target.value)}
              placeholder="表示名（必須）"
              className="rounded border border-[#cbd5c8] bg-white px-3 py-2 text-xs"
            />
            <input
              type="email"
              value={claimEmail}
              onChange={(e) => setClaimEmail(e.target.value)}
              placeholder="メールアドレス（任意）"
              className="rounded border border-[#cbd5c8] bg-white px-3 py-2 text-xs"
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={claiming || !claimName.trim()}
              onClick={() => void handleClaimInvite()}
              className="btn-primary !px-4 !py-2 !text-xs"
            >
              参加を確定
            </button>
            {claimStatus && (
              <span className="text-xs text-emerald-800">{claimStatus}</span>
            )}
            {claimError && (
              <span className="text-xs text-red-700">{claimError}</span>
            )}
          </div>
        </section>
      )}

      <section className="space-y-3 rounded-xl border border-[#e7e8e1] bg-[#fcfbf8] p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-[#27312d]">イベント一覧</h2>
          <button
            type="button"
            disabled={eventsLoading}
            onClick={() => void loadEvents(scope)}
            className="btn-secondary !px-3 !py-1.5 !text-xs"
          >
            再読み込み
          </button>
        </div>

        {eventsError && (
          <div
            role="alert"
            className="rounded border border-red-300 bg-red-50 p-2.5 text-xs text-red-700"
          >
            {eventsError}
          </div>
        )}

        {eventsLoading ? (
          <p className="text-xs text-[#68736a]">読み込み中...</p>
        ) : events.length === 0 ? (
          <p className="text-xs text-[#68736a]">対象のイベントはありません。</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {events.map((ev) => (
              <article
                key={ev.id}
                className="space-y-2 rounded-lg border border-[#e2e5dc] bg-white p-4"
              >
                <div className="text-xs font-medium text-[#526253]">
                  {ev.calendar_name} / 定員 {ev.capacity}名
                </div>
                <h3 className="text-sm font-bold text-[#27312d]">{ev.title}</h3>
                <p className="text-xs text-[#68736a]">
                  {ev.starts_at} ・ {ev.location}
                </p>
                {ev.description && (
                  <p className="text-xs text-[#3b4740]">{ev.description}</p>
                )}
                {onSelectEvent && (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => onSelectEvent(ev.id)}
                      className="btn-primary !px-3 !py-1.5 !text-xs"
                    >
                      整理券へ進む
                    </button>
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      {activeCalendarId && (
        <CalendarMembersPanel
          key={`${activeCalendarId}-${refreshKey}`}
          calendarId={activeCalendarId}
          scope={scope as Exclude<Scope, "personal">}
          adminToken={adminToken}
          theme="light"
        />
      )}
    </main>
  );
}