import { useCallback, useEffect, useState } from "react";
import { MemberChipInput, type MemberRole, type PendingMember } from "./MemberChipInput";

type CalendarMemberRow = {
  calendar_id: string;
  member_ref: string;
  display_name: string;
  email: string | null;
  role: "owner" | MemberRole;
  joined_at: string;
};

type InviteResponse = {
  token: string;
  invite_url: string;
  default_role: MemberRole;
  expires_at: number;
  max_uses: number;
};

export type CalendarMembersPanelProps = {
  calendarId: string;
  scope: "personal" | "group" | "company";
  adminToken?: string;
  theme?: "light" | "dark";
};

export function CalendarMembersPanel({
  calendarId,
  scope,
  adminToken = "dev-admin-token",
  theme = "light",
}: CalendarMembersPanelProps) {
  const isDark = theme === "dark";

  const [members, setMembers] = useState<CalendarMemberRow[]>([]);
  const [pendingChips, setPendingChips] = useState<PendingMember[]>([]);
  const [inviteRole, setInviteRole] = useState<MemberRole>("member");
  const [inviteMaxUses, setInviteMaxUses] = useState<number>(5);
  const [inviteData, setInviteData] = useState<InviteResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const authHeaders = useCallback(
    (): HeadersInit => ({
      "Content-Type": "application/json",
      "X-Admin-Token": adminToken,
    }),
    [adminToken]
  );

  const loadMembers = useCallback(async () => {
    if (scope === "personal") return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/calendars/${encodeURIComponent(calendarId)}/members`, {
        headers: { "X-Admin-Token": adminToken },
      });
      const body = (await res.json().catch(() => null)) as
        | { members?: CalendarMemberRow[]; detail?: string }
        | null;
      if (!res.ok || !body?.members) {
        throw new Error(body?.detail ?? `メンバー取得に失敗しました (${res.status})`);
      }
      setMembers(body.members);
    } catch (err) {
      setError(err instanceof Error ? err.message : "取得エラー");
      setMembers([]);
    } finally {
      setBusy(false);
    }
  }, [adminToken, calendarId, scope]);

  useEffect(() => {
    void loadMembers();
    setInviteData(null);
  }, [loadMembers]);

  const handleAddMembers = async () => {
    if (pendingChips.length === 0) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(`/api/calendars/${encodeURIComponent(calendarId)}/members`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          members: pendingChips.map((m) => ({
            email: m.email || null,
            display_name: m.displayName,
            role: m.role,
          })),
        }),
      });
      const body = (await res.json().catch(() => null)) as { detail?: string } | null;
      if (!res.ok) {
        throw new Error(body?.detail ?? `メンバー追加に失敗しました (${res.status})`);
      }
      setPendingChips([]);
      setMessage("選択したメンバーをカレンダーに追加しました。");
      await loadMembers();
    } catch (err) {
      setError(err instanceof Error ? err.message : "追加エラー");
    } finally {
      setBusy(false);
    }
  };

  const handleRoleChange = async (memberRef: string, nextRole: MemberRole) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(
        `/api/calendars/${encodeURIComponent(calendarId)}/members/${encodeURIComponent(memberRef)}`,
        {
          method: "PATCH",
          headers: authHeaders(),
          body: JSON.stringify({ role: nextRole }),
        }
      );
      const body = (await res.json().catch(() => null)) as { detail?: string } | null;
      if (!res.ok) {
        throw new Error(body?.detail ?? `役割変更に失敗しました (${res.status})`);
      }
      setMessage(`${memberRef} の役割を ${nextRole} に更新しました。`);
      await loadMembers();
    } catch (err) {
      setError(err instanceof Error ? err.message : "役割更新エラー");
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveMember = async (memberRef: string) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(
        `/api/calendars/${encodeURIComponent(calendarId)}/members/${encodeURIComponent(memberRef)}`,
        {
          method: "DELETE",
          headers: { "X-Admin-Token": adminToken },
        }
      );
      const body = (await res.json().catch(() => null)) as { detail?: string } | null;
      if (!res.ok) {
        throw new Error(body?.detail ?? `退会処理に失敗しました (${res.status})`);
      }
      setMessage(`${memberRef} をカレンダーから退会させました。`);
      await loadMembers();
    } catch (err) {
      setError(err instanceof Error ? err.message : "退会エラー");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateInvite = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(`/api/calendars/${encodeURIComponent(calendarId)}/invites`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          default_role: inviteRole,
          max_uses: inviteMaxUses,
          ttl_seconds: 900,
        }),
      });
      const body = (await res.json().catch(() => null)) as (InviteResponse & { detail?: string }) | null;
      if (!res.ok || !body?.token) {
        throw new Error(body?.detail ?? `招待QRの発行に失敗しました (${res.status})`);
      }
      setInviteData(body);
      setMessage("招待QR / 引き継ぎコードを発行しました（有効期限15分）。");
    } catch (err) {
      setError(err instanceof Error ? err.message : "招待発行エラー");
    } finally {
      setBusy(false);
    }
  };

  const copyInviteUrl = async () => {
    if (!inviteData?.invite_url) return;
    await navigator.clipboard?.writeText(inviteData.invite_url);
    setMessage("招待URLをクリップボードにコピーしました。");
  };

  if (scope === "personal") {
    return null;
  }

  const qrSrc = inviteData
    ? `https://api.qrserver.com/v1/create-qr-code/?size=168x168&data=${encodeURIComponent(inviteData.invite_url)}`
    : null;

  return (
    <section
      className={
        isDark
          ? "space-y-4 rounded-xl border border-[#34473e] bg-[#18211d] p-5 text-[#eef2ee]"
          : "space-y-4 rounded-xl border border-[#e7e8e1] bg-[#fcfbf8] p-5 text-[#27312d]"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold">
            メンバー・権限・QR招待管理（{scope === "group" ? "グループ" : "会社"} / {calendarId}）
          </h2>
          <p className={`text-xs ${isDark ? "text-[#a8b8b0]" : "text-[#68736a]"}`}>
            チップ枠で複数追加・役割付与・退会・QR引き継ぎリンクの発行を行えます。
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void loadMembers()}
          className="btn-secondary !px-3 !py-1.5 !text-xs"
        >
          再読み込み
        </button>
      </div>

      {/* チップ式メンバー追加 */}
      <div className="space-y-2.5">
        <div className="text-xs font-semibold">追加予定メンバー（枠単位）</div>
        <MemberChipInput value={pendingChips} onChange={setPendingChips} disabled={busy} />
        <div className="flex justify-end">
          <button
            type="button"
            disabled={busy || pendingChips.length === 0}
            onClick={() => void handleAddMembers()}
            className="btn-primary !px-4 !py-2 !text-xs"
          >
            {pendingChips.length}名をカレンダーに追加
          </button>
        </div>
      </div>

      {/* QR招待・引き継ぎ発行 */}
      <div
        className={
          isDark
            ? "grid gap-4 rounded-xl border border-[#32443b] bg-[#222f29] p-4 md:grid-cols-[1fr_auto]"
            : "grid gap-4 rounded-xl border border-[#e7e8e1] bg-white p-4 md:grid-cols-[1fr_auto]"
        }
      >
        <div className="space-y-3">
          <div className="text-xs font-bold">QRコード / 引き継ぎコードで追加</div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-xs">
              付与ロール:{" "}
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as MemberRole)}
                className="rounded border border-[#cbd5c8] bg-white px-2 py-1 text-xs text-[#27312d]"
              >
                <option value="member">member</option>
                <option value="staff">staff</option>
                <option value="admin">admin</option>
              </select>
            </label>
            <label className="text-xs">
              上限人数:{" "}
              <input
                type="number"
                min={1}
                max={200}
                value={inviteMaxUses}
                onChange={(e) => setInviteMaxUses(Math.max(1, Number(e.target.value) || 1))}
                className="w-20 rounded border border-[#cbd5c8] bg-white px-2 py-1 text-xs text-[#27312d]"
              />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCreateInvite()}
              className="btn-primary !px-3.5 !py-1.5 !text-xs"
            >
              招待QRを発行
            </button>
          </div>

          {inviteData && (
            <div className="space-y-1.5 text-xs">
              <div className="break-all rounded bg-black/10 p-2 font-mono">
                {inviteData.invite_url}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span>コード: {inviteData.token}</span>
                <button
                  type="button"
                  onClick={() => void copyInviteUrl()}
                  className="btn-secondary !px-2.5 !py-1 !text-[11px]"
                >
                  URLコピー
                </button>
              </div>
            </div>
          )}
        </div>

        {qrSrc && (
          <div className="flex flex-col items-center justify-center rounded-lg border border-[#d5d9ce] bg-white p-2.5">
            <img src={qrSrc} alt="カレンダー招待QRコード" className="h-36 w-36" />
            <span className="mt-1 text-[10px] text-[#526253]">スマホで読み取り参加</span>
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-2.5 text-xs text-red-700">
          {error}
        </div>
      )}
      {message && (
        <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-2.5 text-xs text-emerald-800">
          {message}
        </div>
      )}

      {/* 現在のメンバー枠一覧 */}
      <div className="space-y-2">
        <div className="text-xs font-semibold">登録メンバー（{members.length}名）</div>
        <div className="grid gap-2.5 sm:grid-cols-2">
          {members.map((m) => (
            <div
              key={m.member_ref}
              className={
                isDark
                  ? "flex items-center justify-between gap-2 rounded-lg border border-[#34473e] bg-[#222f29] px-3.5 py-2.5"
                  : "flex items-center justify-between gap-2 rounded-lg border border-[#e2e5dc] bg-white px-3.5 py-2.5"
              }
            >
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold">{m.display_name}</div>
                <div className={`truncate text-[11px] ${isDark ? "text-[#9fb0a7]" : "text-[#68736a]"}`}>
                  {m.email || m.member_ref}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {m.role === "owner" ? (
                  <span className="rounded-full bg-[#315d4c] px-2.5 py-1 text-[11px] font-semibold text-white">
                    owner
                  </span>
                ) : (
                  <select
                    aria-label={`${m.display_name} の役割変更`}
                    value={m.role}
                    disabled={busy}
                    onChange={(e) => void handleRoleChange(m.member_ref, e.target.value as MemberRole)}
                    className="rounded border border-[#cbd5c8] bg-white px-2 py-1 text-xs text-[#27312d]"
                  >
                    <option value="member">member</option>
                    <option value="staff">staff</option>
                    <option value="admin">admin</option>
                  </select>
                )}

                {m.role !== "owner" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRemoveMember(m.member_ref)}
                    className="modal-danger !h-7 !px-2.5 !text-[11px]"
                  >
                    退会
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}