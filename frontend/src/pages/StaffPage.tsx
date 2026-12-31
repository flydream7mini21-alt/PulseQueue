import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CalendarMembersPanel } from "../components/CalendarMembersPanel";

type SharedCalendarId = "cal-group" | "cal-company";

type AuditLogRow = {
  id: number;
  calendar_id: string;
  actor_ref: string;
  action: string;
  target_ref: string | null;
  payload_json: string;
  created_at: string;
};

type HolderRow = {
  id: string;
  event_id: number;
  holder_label: string;
  assignee_ref: string | null;
  lane_code: string;
  status: string;
  queue_number: number;
  version: number;
  checked_in_at: number | null;
};

type CalendarEventOption = {
  id: number;
  calendar_id: string;
  title: string;
  starts_at: string;
};

export type StaffPageProps = {
  initialEventId?: number;
  onBack?: () => void;
  onTicketUpdated?: (ticketId: string) => void;
};

const ADMIN_TOKEN_STORAGE_KEY = "pulsequeue_admin_token";

function parseCalendarId(raw: string | null): SharedCalendarId {
  return raw === "cal-company" ? "cal-company" : "cal-group";
}

function parseEventId(raw: string | null, fallback = 1): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function StaffPage({
  initialEventId,
  onBack,
  onTicketUpdated,
}: StaffPageProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const fallbackEventId =
    initialEventId && initialEventId > 0 ? initialEventId : 1;

  const [calendarId, setCalendarId] = useState<SharedCalendarId>(() =>
    parseCalendarId(searchParams.get("calendarId"))
  );
  const [eventId, setEventId] = useState<number>(() =>
    parseEventId(searchParams.get("eventId"), fallbackEventId)
  );
  const [adminToken, setAdminToken] = useState<string>(() => {
    try {
      return sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY) ?? "";
    } catch {
      return "";
    }
  });

  const [events, setEvents] = useState<CalendarEventOption[]>([]);
  const [holders, setHolders] = useState<HolderRow[]>([]);
  const [holderStatusFilter, setHolderStatusFilter] = useState<string>("");
  const [holdersLoading, setHoldersLoading] = useState(false);
  const [holdersError, setHoldersError] = useState<string | null>(null);

  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);

  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [busyTicketId, setBusyTicketId] = useState<string | null>(null);

  useEffect(() => {
    if (initialEventId && initialEventId > 0) {
      setEventId(initialEventId);
    }
  }, [initialEventId]);

  const syncQuery = useCallback(
    (nextCal: SharedCalendarId, nextEventId: number) => {
      const next = new URLSearchParams(searchParams);
      next.set("calendarId", nextCal);
      next.set("eventId", String(nextEventId));
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams]
  );

  const handleTokenChange = (nextToken: string) => {
    setAdminToken(nextToken);
    try {
      if (nextToken) {
        sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, nextToken);
      } else {
        sessionStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
      }
    } catch {
      // ignore storage restriction
    }
  };

  const loadEvents = useCallback(async () => {
    try {
      const res = await fetch("/api/calendar/events");
      const data = (await res.json().catch(() => null)) as
        | { events?: CalendarEventOption[] }
        | null;
      if (res.ok && data?.events) {
        setEvents(data.events);
      }
    } catch {
      // keep current eventId
    }
  }, []);

  const loadAuditLogs = useCallback(async () => {
    if (!adminToken.trim()) {
      setLogs([]);
      setLogError("管理者トークン（X-Admin-Token）を入力してください。");
      return;
    }
    setLogsLoading(true);
    setLogError(null);
    try {
      const res = await fetch(
        `/api/calendars/${encodeURIComponent(calendarId)}/audit-logs?limit=50`,
        { headers: { "X-Admin-Token": adminToken.trim() } }
      );
      const body = (await res.json().catch(() => null)) as
        | { logs?: AuditLogRow[]; detail?: string }
        | null;
      if (!res.ok || !body?.logs) {
        throw new Error(body?.detail ?? `監査ログ取得失敗 (${res.status})`);
      }
      setLogs(body.logs);
    } catch (e) {
      setLogError(e instanceof Error ? e.message : "監査ログ取得エラー");
      setLogs([]);
    } finally {
      setLogsLoading(false);
    }
  }, [adminToken, calendarId]);

  const loadHolders = useCallback(async () => {
    if (!adminToken.trim()) {
      setHolders([]);
      setHoldersError("管理者トークン（X-Admin-Token）を入力してください。");
      return;
    }
    setHoldersLoading(true);
    setHoldersError(null);
    try {
      const q = holderStatusFilter
        ? `?status=${encodeURIComponent(holderStatusFilter)}`
        : "";
      const res = await fetch(`/api/admin/events/${eventId}/holders${q}`, {
        headers: { "X-Admin-Token": adminToken.trim() },
      });
      const body = (await res.json().catch(() => null)) as
        | { holders?: HolderRow[]; detail?: string }
        | null;
      if (!res.ok || !body?.holders) {
        throw new Error(body?.detail ?? `所持者一覧取得失敗 (${res.status})`);
      }
      setHolders(body.holders);
    } catch (e) {
      setHoldersError(e instanceof Error ? e.message : "所持者一覧取得エラー");
      setHolders([]);
    } finally {
      setHoldersLoading(false);
    }
  }, [adminToken, eventId, holderStatusFilter]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  useEffect(() => {
    void loadAuditLogs();
  }, [loadAuditLogs]);

  useEffect(() => {
    void loadHolders();
  }, [loadHolders]);

  const handleTicketAction = async (
    ticketId: string,
    mode: "check-in" | "promote"
  ) => {
    if (!adminToken.trim()) return;
    setBusyTicketId(ticketId);
    setActionMessage(null);
    setHoldersError(null);
    const endpoint =
      mode === "check-in"
        ? `/api/admin/tickets/${encodeURIComponent(ticketId)}/check-in`
        : `/api/admin/tickets/${encodeURIComponent(ticketId)}/promote`;
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Admin-Token": adminToken.trim(),
        },
        body: JSON.stringify({
          reason: mode === "check-in" ? "スタッフ受付完了" : "繰り上げ対応",
        }),
      });
      const body = (await res.json().catch(() => null)) as
        | { detail?: string }
        | null;
      if (!res.ok) {
        throw new Error(body?.detail ?? `操作に失敗しました (${res.status})`);
      }
      setActionMessage(
        `${ticketId} の${mode === "check-in" ? "チェックイン" : "繰り上げ"}を反映しました。`
      );
      await loadHolders();
      onTicketUpdated?.(ticketId);
    } catch (e) {
      setHoldersError(e instanceof Error ? e.message : "操作エラー");
    } finally {
      setBusyTicketId(null);
    }
  };

  const scope = calendarId === "cal-group" ? "group" : "company";

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
      <section className="space-y-4 rounded-xl border border-[#34473e] bg-[#18211d] p-5 text-[#eef2ee]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-lg font-bold">スタッフ管理コンソール</h1>
            <p className="text-xs text-[#9fb0a7]">
              メンバー権限・QR招待・監査ログ・整理券受付を一元管理します。
            </p>
          </div>
          <div className="flex items-center gap-2">
            {onBack ? (
              <button
                type="button"
                onClick={onBack}
                className="rounded border border-[#455c51] bg-[#222f29] px-3 py-1.5 text-xs text-[#eef2ee] hover:bg-[#2b3b34]"
              >
                戻る
              </button>
            ) : (
              <Link
                to={`/events?scope=${scope}`}
                className="rounded border border-[#455c51] bg-[#222f29] px-3 py-1.5 text-xs text-[#eef2ee] hover:bg-[#2b3b34]"
              >
                共有カレンダーへ
              </Link>
            )}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-4">
          <label className="space-y-1 text-xs">
            <span className="text-[#b8c7be]">対象カレンダー</span>
            <select
              value={calendarId}
              onChange={(e) => {
                const next = parseCalendarId(e.target.value);
                setCalendarId(next);
                syncQuery(next, eventId);
              }}
              className="w-full rounded border border-[#455c51] bg-[#222f29] px-3 py-2 text-xs text-[#eef2ee]"
            >
              <option value="cal-group">グループ（cal-group）</option>
              <option value="cal-company">会社（cal-company）</option>
            </select>
          </label>

          <label className="space-y-1 text-xs">
            <span className="text-[#b8c7be]">対象イベント</span>
            <select
              value={eventId}
              onChange={(e) => {
                const nextId = parseEventId(e.target.value, fallbackEventId);
                setEventId(nextId);
                syncQuery(calendarId, nextId);
              }}
              className="w-full rounded border border-[#455c51] bg-[#222f29] px-3 py-2 text-xs text-[#eef2ee]"
            >
              {events.length > 0 ? (
                events.map((ev) => (
                  <option key={ev.id} value={ev.id}>
                    #{ev.id} {ev.title}
                  </option>
                ))
              ) : (
                <option value={eventId}>#{eventId}</option>
              )}
            </select>
          </label>

          <label className="space-y-1 text-xs sm:col-span-2">
            <span className="text-[#b8c7be]">X-Admin-Token</span>
            <input
              type="password"
              value={adminToken}
              onChange={(e) => handleTokenChange(e.target.value)}
              placeholder="管理者トークンを入力"
              autoComplete="off"
              className="w-full rounded border border-[#455c51] bg-[#222f29] px-3 py-2 text-xs text-[#eef2ee]"
            />
          </label>
        </div>

        {actionMessage && (
          <div className="rounded border border-emerald-700/60 bg-emerald-950/60 px-3 py-2 text-xs text-emerald-200">
            {actionMessage}
          </div>
        )}
      </section>

      <CalendarMembersPanel
        calendarId={calendarId}
        scope={scope}
        adminToken={adminToken}
        theme="dark"
      />

      <section className="space-y-3 rounded-xl border border-[#34473e] bg-[#18211d] p-5 text-[#eef2ee]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold">整理券所持者一覧（event #{eventId}）</h2>
          <div className="flex items-center gap-2">
            <select
              value={holderStatusFilter}
              onChange={(e) => setHolderStatusFilter(e.target.value)}
              className="rounded border border-[#455c51] bg-[#222f29] px-2.5 py-1.5 text-xs text-[#eef2ee]"
            >
              <option value="">すべて</option>
              <option value="confirmed">confirmed</option>
              <option value="waitlisted">waitlisted</option>
              <option value="checked_in">checked_in</option>
              <option value="cancelled">cancelled</option>
              <option value="transferred">transferred</option>
            </select>
            <button
              type="button"
              disabled={holdersLoading}
              onClick={() => void loadHolders()}
              className="rounded border border-[#455c51] bg-[#222f29] px-3 py-1.5 text-xs text-[#eef2ee] hover:bg-[#2b3b34]"
            >
              更新
            </button>
          </div>
        </div>

        {holdersError && (
          <div
            role="alert"
            className="rounded border border-red-800 bg-red-950/60 p-2.5 text-xs text-red-300"
          >
            {holdersError}
          </div>
        )}

        {holdersLoading ? (
          <p className="text-xs text-[#9fb0a7]">読み込み中...</p>
        ) : holders.length === 0 ? (
          <p className="text-xs text-[#9fb0a7]">該当する整理券はありません。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#2d3e36] text-[#9fb0a7]">
                  <th className="py-2 pr-3">番号</th>
                  <th className="py-2 pr-3">名義</th>
                  <th className="py-2 pr-3">レーン</th>
                  <th className="py-2 pr-3">状態</th>
                  <th className="py-2 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {holders.map((h) => (
                  <tr key={h.id} className="border-b border-[#25332c]">
                    <td className="py-2 pr-3 font-mono">#{h.queue_number}</td>
                    <td className="py-2 pr-3">{h.holder_label}</td>
                    <td className="py-2 pr-3">{h.lane_code}</td>
                    <td className="py-2 pr-3">{h.status}</td>
                    <td className="py-2 text-right">
                      <div className="inline-flex gap-1.5">
                        <button
                          type="button"
                          disabled={busyTicketId === h.id || h.status === "checked_in"}
                          onClick={() => void handleTicketAction(h.id, "check-in")}
                          className="rounded border border-emerald-700 bg-emerald-900/50 px-2.5 py-1 text-[11px] text-emerald-200 disabled:opacity-40"
                        >
                          受付
                        </button>
                        <button
                          type="button"
                          disabled={busyTicketId === h.id || h.status !== "waitlisted"}
                          onClick={() => void handleTicketAction(h.id, "promote")}
                          className="rounded border border-[#455c51] bg-[#222f29] px-2.5 py-1 text-[11px] text-[#eef2ee] disabled:opacity-40"
                        >
                          繰り上げ
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-2 rounded-xl border border-[#34473e] bg-[#18211d] p-5 text-[#eef2ee]">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold">監査ログ（直近50件）</h2>
          <button
            type="button"
            disabled={logsLoading}
            onClick={() => void loadAuditLogs()}
            className="rounded border border-[#455c51] bg-[#222f29] px-3 py-1.5 text-xs text-[#eef2ee] hover:bg-[#2b3b34]"
          >
            監査ログ更新
          </button>
        </div>

        {logError && <p className="text-xs text-red-400">{logError}</p>}

        {logsLoading ? (
          <p className="text-xs text-[#9fb0a7]">読み込み中...</p>
        ) : logs.length === 0 ? (
          <p className="text-xs text-[#9fb0a7]">監査ログはありません。</p>
        ) : (
          <div className="space-y-1.5">
            {logs.map((row) => (
              <div
                key={row.id}
                className="space-y-1 rounded border border-[#2d3e36] bg-[#222f29] px-3 py-2 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[#a7d7c5]">{row.action}</span>
                  <span>対象: {row.target_ref ?? "-"}</span>
                  <span className="text-[#9fb0a7]">{row.created_at}</span>
                </div>
                <div className="break-all font-mono text-[11px] text-[#8fa399]">
                  {row.payload_json}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}