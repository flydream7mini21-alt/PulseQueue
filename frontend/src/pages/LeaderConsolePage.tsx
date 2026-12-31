import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

type SharedCalendarId = "cal-group" | "cal-company";
type MemberRole = "owner" | "admin" | "staff" | "member";
type EditableRole = Exclude<MemberRole, "owner">;

type CalendarMember = {
  calendar_id: string;
  member_ref: string;
  display_name: string;
  email: string | null;
  role: MemberRole;
  joined_at: string;
};

type DraftChip = {
  id: string;
  email: string | null;
  display_name: string;
  role: EditableRole;
};

type InviteResult = {
  token: string;
  invite_url: string;
  default_role: EditableRole;
  expires_at: number;
  max_uses: number;
};

const ADMIN_TOKEN_STORAGE_KEY = "pulsequeue_admin_token";

const ROLE_LABEL: Record<MemberRole, string> = {
  owner: "オーナー",
  admin: "リーダー (admin)",
  staff: "スタッフ (staff)",
  member: "メンバー (member)",
};

function parseCalendarId(raw: string | null): SharedCalendarId {
  return raw === "cal-company" ? "cal-company" : "cal-group";
}

function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function nameFromEmail(email: string): string {
  const local = email.split("@")[0] ?? email;
  return local.replace(/[._-]+/g, " ").trim() || email;
}

/** 依存ライブラリなしで SVG QR 風マトリクスを生成（オフライン対応・簡略表示用） */
function buildQrMatrix(text: string, size = 21): boolean[][] {
  const matrix = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false)
  );

  const placeFinder = (r0: number, c0: number) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = r0 + r;
        const cc = c0 + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const onBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const onCenter = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        const isSep = r === -1 || r === 7 || c === -1 || c === 7;
        matrix[rr][cc] = !isSep && (onBorder || onCenter);
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const inFinder =
        (r < 8 && c < 8) || (r < 8 && c >= size - 8) || (r >= size - 8 && c < 8);
      if (inFinder) continue;
      const bit = ((hash >>> ((r * 7 + c * 13) % 24)) ^ (r * 31 + c * 17)) & 1;
      matrix[r][c] = bit === 1;
    }
  }
  return matrix;
}

function QrSvgBox({ value }: { value: string }) {
  const matrix = useMemo(() => buildQrMatrix(value), [value]);
  const size = matrix.length;
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      width={132}
      height={132}
      role="img"
      aria-label="招待QRコード"
      className="rounded-lg border border-[#34473e] bg-white p-2"
    >
      {matrix.map((row, r) =>
        row.map((cell, c) =>
          cell ? <rect key={`${r}-${c}`} x={c} y={r} width={1} height={1} fill="#18211d" /> : null
        )
      )}
    </svg>
  );
}

export function LeaderPage() {
  const [searchParams, setSearchParams] = useSearchParams();

  const [calendarId, setCalendarId] = useState<SharedCalendarId>(() =>
    parseCalendarId(searchParams.get("calendarId"))
  );
  const [adminToken, setAdminToken] = useState<string>(() => {
    try {
      return sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY) ?? "dev-admin-token";
    } catch {
      return "dev-admin-token";
    }
  });

  // Outlook風チップ入力
  const [chipInput, setChipInput] = useState("");
  const [chipName, setChipName] = useState("");
  const [chipRole, setChipRole] = useState<EditableRole>("member");
  const [draftChips, setDraftChips] = useState<DraftChip[]>([]);

  // メンバー一覧
  const [members, setMembers] = useState<CalendarMember[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [savingMembers, setSavingMembers] = useState(false);
  const [busyRef, setBusyRef] = useState<string | null>(null);
  const [filterRole, setFilterRole] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState("");

  // QR招待
  const [inviteRole, setInviteRole] = useState<EditableRole>("admin");
  const [inviteMaxUses, setInviteMaxUses] = useState(5);
  const [inviteTtl, setInviteTtl] = useState(900);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [inviteResult, setInviteResult] = useState<InviteResult | null>(null);
  const [copied, setCopied] = useState(false);

  // 通知
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const syncCalendarQuery = (nextCal: SharedCalendarId) => {
    setCalendarId(nextCal);
    const next = new URLSearchParams(searchParams);
    next.set("calendarId", nextCal);
    setSearchParams(next, { replace: true });
  };

  const handleTokenChange = (next: string) => {
    setAdminToken(next);
    try {
      sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  };

  const loadMembers = useCallback(async () => {
    if (!adminToken.trim()) {
      setMembers([]);
      setError("X-Admin-Token を入力してください。");
      return;
    }
    setLoadingMembers(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/calendars/${encodeURIComponent(calendarId)}/members`,
        { headers: { "X-Admin-Token": adminToken.trim() } }
      );
      const data = (await res.json().catch(() => null)) as
        | { members?: CalendarMember[]; detail?: string }
        | null;
      if (!res.ok || !data?.members) {
        throw new Error(data?.detail ?? `メンバー取得失敗 (${res.status})`);
      }
      setMembers(data.members);
    } catch (e) {
      setError(e instanceof Error ? e.message : "取得エラー");
      setMembers([]);
    } finally {
      setLoadingMembers(false);
    }
  }, [adminToken, calendarId]);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

  const commitChipFromInput = (raw: string, explicitRole?: EditableRole) => {
    const tokens = raw
      .split(/[\s,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (tokens.length === 0) return;

    const roleToUse = explicitRole ?? chipRole;
    const nextChips: DraftChip[] = [];

    for (const token of tokens) {
      const isEmail = looksLikeEmail(token);
      const email = isEmail ? token.toLowerCase() : null;
      const displayName =
        chipName.trim() || (isEmail ? nameFromEmail(token) : token);

      nextChips.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        email,
        display_name: displayName,
        role: roleToUse,
      });
    }

    setDraftChips((prev) => [...prev, ...nextChips]);
    setChipInput("");
    setChipName("");
  };

  const handleBulkAddMembers = async () => {
    if (draftChips.length === 0 || !adminToken.trim()) return;
    setSavingMembers(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(
        `/api/calendars/${encodeURIComponent(calendarId)}/members`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Admin-Token": adminToken.trim(),
          },
          body: JSON.stringify({
            members: draftChips.map((c) => ({
              email: c.email,
              display_name: c.display_name,
              role: c.role,
            })),
          }),
        }
      );
      const data = (await res.json().catch(() => null)) as
        | { detail?: string }
        | null;
      if (!res.ok) {
        throw new Error(data?.detail ?? `メンバー追加失敗 (${res.status})`);
      }
      setMessage(`${draftChips.length}名のメンバーを反映しました。`);
      setDraftChips([]);
      await loadMembers();
    } catch (e) {
      setError(e instanceof Error ? e.message : "追加エラー");
    } finally {
      setSavingMembers(false);
    }
  };

  const handleRoleChange = async (memberRef: string, nextRole: EditableRole) => {
    if (!adminToken.trim()) return;
    setBusyRef(memberRef);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(
        `/api/calendars/${encodeURIComponent(calendarId)}/members/${encodeURIComponent(memberRef)}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "X-Admin-Token": adminToken.trim(),
          },
          body: JSON.stringify({ role: nextRole }),
        }
      );
      const data = (await res.json().catch(() => null)) as
        | { detail?: string }
        | null;
      if (!res.ok) {
        throw new Error(data?.detail ?? `役割変更失敗 (${res.status})`);
      }
      setMessage(`${memberRef} の権限を ${ROLE_LABEL[nextRole]} に変更しました。`);
      await loadMembers();
    } catch (e) {
      setError(e instanceof Error ? e.message : "変更エラー");
    } finally {
      setBusyRef(null);
    }
  };

  const handleRemoveMember = async (memberRef: string) => {
    if (!adminToken.trim()) return;
    setBusyRef(memberRef);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(
        `/api/calendars/${encodeURIComponent(calendarId)}/members/${encodeURIComponent(memberRef)}`,
        {
          method: "DELETE",
          headers: { "X-Admin-Token": adminToken.trim() },
        }
      );
      const data = (await res.json().catch(() => null)) as
        | { detail?: string }
        | null;
      if (!res.ok) {
        throw new Error(data?.detail ?? `退会処理失敗 (${res.status})`);
      }
      setMessage(`${memberRef} を退会させました。`);
      await loadMembers();
    } catch (e) {
      setError(e instanceof Error ? e.message : "退会エラー");
    } finally {
      setBusyRef(null);
    }
  };

  const handleCreateInvite = async (presetRole?: EditableRole) => {
    if (!adminToken.trim()) return;
    const roleToCreate = presetRole ?? inviteRole;
    setCreatingInvite(true);
    setError(null);
    setCopied(false);
    try {
      const res = await fetch(
        `/api/calendars/${encodeURIComponent(calendarId)}/invites`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Admin-Token": adminToken.trim(),
          },
          body: JSON.stringify({
            default_role: roleToCreate,
            max_uses: inviteMaxUses,
            ttl_seconds: inviteTtl,
          }),
        }
      );
      const data = (await res.json().catch(() => null)) as
        | (InviteResult & { detail?: string })
        | null;
      if (!res.ok || !data?.token) {
        throw new Error(data?.detail ?? `招待発行失敗 (${res.status})`);
      }
      setInviteResult(data);
      setMessage(`招待QR（${ROLE_LABEL[roleToCreate]}）を発行しました。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "発行エラー");
    } finally {
      setCreatingInvite(false);
    }
  };

  const fullInviteUrl = useMemo(() => {
    if (!inviteResult) return "";
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    return `${origin}${inviteResult.invite_url}`;
  }, [inviteResult]);

  const handleCopyInvite = async () => {
    if (!fullInviteUrl) return;
    try {
      await navigator.clipboard.writeText(fullInviteUrl);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const filteredMembers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return members.filter((m) => {
      if (filterRole && m.role !== filterRole) return false;
      if (!q) return true;
      return (
        m.display_name.toLowerCase().includes(q) ||
        (m.email ?? "").toLowerCase().includes(q) ||
        m.member_ref.toLowerCase().includes(q)
      );
    });
  }, [members, filterRole, searchQuery]);

  const scope = calendarId === "cal-group" ? "group" : "company";

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-4 text-[#eef2ee] sm:p-6">
      {/* ヘッダー＆接続設定 */}
      <section className="space-y-4 rounded-xl border border-[#34473e] bg-[#18211d] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="inline-block rounded bg-[#2a3c33] px-2 py-0.5 text-[11px] text-[#a7d7c5]">
              LEADER CONSOLE
            </span>
            <h1 className="mt-1 text-lg font-bold">リーダー管理画面</h1>
            <p className="text-xs text-[#9fb0a7]">
              Outlook風メール追加・個別カード管理・リーダー権限付与・ワンクリックQR招待
            </p>
          </div>
          <div className="flex gap-2">
            <Link
              to={`/events?scope=${scope}`}
              className="rounded border border-[#455c51] bg-[#222f29] px-3 py-1.5 text-xs hover:bg-[#2b3b34]"
            >
              共有カレンダー
            </Link>
            <Link
              to={`/staff?calendarId=${calendarId}&eventId=1`}
              className="rounded border border-[#455c51] bg-[#222f29] px-3 py-1.5 text-xs hover:bg-[#2b3b34]"
            >
              受付コンソール
            </Link>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1 text-xs">
            <span className="text-[#b8c7be]">対象カレンダー</span>
            <select
              value={calendarId}
              onChange={(e) => syncCalendarQuery(parseCalendarId(e.target.value))}
              className="w-full rounded border border-[#455c51] bg-[#222f29] px-3 py-2 text-xs"
            >
              <option value="cal-group">グループ（cal-group）</option>
              <option value="cal-company">会社（cal-company）</option>
            </select>
          </label>
          <label className="space-y-1 text-xs sm:col-span-2">
            <span className="text-[#b8c7be]">X-Admin-Token</span>
            <input
              type="password"
              value={adminToken}
              onChange={(e) => handleTokenChange(e.target.value)}
              placeholder="管理者トークン"
              className="w-full rounded border border-[#455c51] bg-[#222f29] px-3 py-2 text-xs"
            />
          </label>
        </div>

        {message && (
          <div className="rounded border border-emerald-700/60 bg-emerald-950/60 px-3 py-2 text-xs text-emerald-200">
            {message}
          </div>
        )}
        {error && (
          <div role="alert" className="rounded border border-red-800 bg-red-950/60 px-3 py-2 text-xs text-red-300">
            {error}
          </div>
        )}
      </section>

      {/* 1. Outlook風メールチップ追加 + 2. QR招待簡略化 */}
      <div className="grid gap-6 lg:grid-cols-3">
        <section className="space-y-3 rounded-xl border border-[#34473e] bg-[#18211d] p-5 lg:col-span-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold">Outlook風メンバー追加（チップ一括）</h2>
            <span className="text-[11px] text-[#9fb0a7]">Enter / , / スペースで追加</span>
          </div>

          <div className="rounded-lg border border-[#455c51] bg-[#222f29] p-2.5">
            <div className="flex flex-wrap gap-1.5">
              {draftChips.map((chip) => (
                <span
                  key={chip.id}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#567365] bg-[#2d3f37] px-2.5 py-1 text-xs"
                >
                  <span className="font-medium">{chip.display_name}</span>
                  {chip.email && <span className="text-[#a7d7c5]">&lt;{chip.email}&gt;</span>}
                  <span className="rounded bg-[#18211d] px-1.5 py-0.5 text-[10px]">
                    {chip.role}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftChips((prev) => prev.filter((x) => x.id !== chip.id))
                    }
                    className="text-[#9fb0a7] hover:text-white"
                    aria-label="チップを削除"
                  >
                    ×
                  </button>
                </span>
              ))}

              <input
                type="text"
                value={chipInput}
                onChange={(e) => setChipInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === "," || e.key === " ") {
                    e.preventDefault();
                    commitChipFromInput(chipInput);
                  }
                }}
                placeholder="メールアドレスまたは名前を入力..."
                className="min-w-[200px] flex-1 bg-transparent px-1.5 py-1 text-xs outline-none"
              />
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-4">
            <input
              type="text"
              value={chipName}
              onChange={(e) => setChipName(e.target.value)}
              placeholder="表示名（任意・自動補完可）"
              className="rounded border border-[#455c51] bg-[#222f29] px-3 py-2 text-xs sm:col-span-2"
            />
            <select
              value={chipRole}
              onChange={(e) => setChipRole(e.target.value as EditableRole)}
              className="rounded border border-[#455c51] bg-[#222f29] px-3 py-2 text-xs"
            >
              <option value="member">member</option>
              <option value="staff">staff</option>
              <option value="admin">admin（リーダー）</option>
            </select>
            <button
              type="button"
              onClick={() => commitChipFromInput(chipInput)}
              className="rounded border border-[#455c51] bg-[#2b3b34] px-3 py-2 text-xs hover:bg-[#354940]"
            >
              チップ化
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={savingMembers || draftChips.length === 0}
              onClick={() => void handleBulkAddMembers()}
              className="rounded bg-[#3b7a5e] px-4 py-2 text-xs font-bold text-white hover:bg-[#468e6e] disabled:opacity-40"
            >
              {savingMembers ? "反映中..." : `一括追加・リーダー付与（${draftChips.length}件）`}
            </button>
            <button
              type="button"
              disabled={!chipInput.trim()}
              onClick={() => commitChipFromInput(chipInput, "admin")}
              className="rounded border border-amber-500/60 bg-amber-950/50 px-3 py-2 text-xs text-amber-200 hover:bg-amber-900/50 disabled:opacity-40"
            >
              入力分をリーダー(admin)でチップ化
            </button>
          </div>
        </section>

        {/* QR招待の簡略化 */}
        <section className="space-y-3 rounded-xl border border-[#34473e] bg-[#18211d] p-5">
          <h2 className="text-sm font-bold">QR招待（ワンクリック）</h2>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={creatingInvite}
              onClick={() => void handleCreateInvite("admin")}
              className="flex-1 rounded bg-[#3b7a5e] px-3 py-2 text-xs font-bold text-white hover:bg-[#468e6e] disabled:opacity-40"
            >
              リーダー招待QR
            </button>
            <button
              type="button"
              disabled={creatingInvite}
              onClick={() => void handleCreateInvite("member")}
              className="flex-1 rounded border border-[#455c51] bg-[#222f29] px-3 py-2 text-xs hover:bg-[#2b3b34] disabled:opacity-40"
            >
              メンバー招待QR
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2 text-xs">
            <select
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as EditableRole)}
              className="rounded border border-[#455c51] bg-[#222f29] px-2 py-1.5"
            >
              <option value="admin">admin</option>
              <option value="staff">staff</option>
              <option value="member">member</option>
            </select>
            <input
              type="number"
              min={1}
              max={200}
              value={inviteMaxUses}
              onChange={(e) => setInviteMaxUses(Number(e.target.value) || 1)}
              className="rounded border border-[#455c51] bg-[#222f29] px-2 py-1.5"
              title="利用上限"
            />
            <input
              type="number"
              min={60}
              max={86400}
              value={inviteTtl}
              onChange={(e) => setInviteTtl(Number(e.target.value) || 900)}
              className="rounded border border-[#455c51] bg-[#222f29] px-2 py-1.5"
              title="有効秒数"
            />
          </div>

          {inviteResult && (
            <div className="flex flex-col items-center gap-2 rounded-lg border border-[#2d3e36] bg-[#222f29] p-3">
              <QrSvgBox value={fullInviteUrl} />
              <div className="w-full break-all font-mono text-[10px] text-[#a7d7c5]">
                {fullInviteUrl}
              </div>
              <button
                type="button"
                onClick={() => void handleCopyInvite()}
                className="w-full rounded border border-[#455c51] bg-[#18211d] px-2.5 py-1.5 text-xs hover:bg-[#2b3b34]"
              >
                {copied ? "コピーしました" : "招待URLをコピー"}
              </button>
            </div>
          )}
        </section>
      </div>

      {/* 一人ひとりの枠でメンバー一覧 */}
      <section className="space-y-4 rounded-xl border border-[#34473e] bg-[#18211d] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold">
            メンバー一覧（{filteredMembers.length} / {members.length}名）
          </h2>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="名前・メールで検索"
              className="rounded border border-[#455c51] bg-[#222f29] px-3 py-1.5 text-xs"
            />
            <select
              value={filterRole}
              onChange={(e) => setFilterRole(e.target.value)}
              className="rounded border border-[#455c51] bg-[#222f29] px-2.5 py-1.5 text-xs"
            >
              <option value="">全権限</option>
              <option value="owner">owner</option>
              <option value="admin">admin（リーダー）</option>
              <option value="staff">staff</option>
              <option value="member">member</option>
            </select>
            <button
              type="button"
              disabled={loadingMembers}
              onClick={() => void loadMembers()}
              className="rounded border border-[#455c51] bg-[#222f29] px-3 py-1.5 text-xs hover:bg-[#2b3b34]"
            >
              更新
            </button>
          </div>
        </div>

        {loadingMembers ? (
          <p className="text-xs text-[#9fb0a7]">読み込み中...</p>
        ) : filteredMembers.length === 0 ? (
          <p className="text-xs text-[#9fb0a7]">該当するメンバーはいません。</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {filteredMembers.map((m) => {
              const isOwner = m.role === "owner";
              const isLeader = m.role === "admin";
              const busy = busyRef === m.member_ref;

              return (
                <article
                  key={m.member_ref}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-[#2f4239] bg-[#222f29] p-4"
                >
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-bold">{m.display_name}</h3>
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                          isOwner
                            ? "bg-purple-950 text-purple-200 border border-purple-700/60"
                            : isLeader
                              ? "bg-amber-950 text-amber-200 border border-amber-600/60"
                              : "bg-[#18211d] text-[#b8c7be] border border-[#34473e]"
                        }`}
                      >
                        {ROLE_LABEL[m.role]}
                      </span>
                    </div>
                    <p className="break-all text-xs text-[#a7d7c5]">
                      {m.email ?? "メール未登録"}
                    </p>
                    <p className="break-all font-mono text-[10px] text-[#8fa399]">
                      ref: {m.member_ref}
                    </p>
                  </div>

                  {!isOwner && (
                    <div className="space-y-2 border-t border-[#32453c] pt-3">
                      <div className="flex items-center gap-2">
                        <select
                          value={m.role}
                          disabled={busy}
                          onChange={(e) =>
                            void handleRoleChange(
                              m.member_ref,
                              e.target.value as EditableRole
                            )
                          }
                          className="flex-1 rounded border border-[#455c51] bg-[#18211d] px-2 py-1.5 text-xs"
                        >
                          <option value="admin">admin（リーダー）</option>
                          <option value="staff">staff</option>
                          <option value="member">member</option>
                        </select>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRemoveMember(m.member_ref)}
                          className="rounded border border-red-800 bg-red-950/60 px-2.5 py-1.5 text-xs text-red-200 hover:bg-red-900/60 disabled:opacity-40"
                        >
                          退会
                        </button>
                      </div>

                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void handleRoleChange(
                            m.member_ref,
                            isLeader ? "member" : "admin"
                          )
                        }
                        className="w-full rounded border border-[#455c51] bg-[#18211d] px-2.5 py-1.5 text-[11px] hover:bg-[#2b3b34] disabled:opacity-40"
                      >
                        {isLeader ? "リーダー権限を解除（memberへ）" : "リーダー権限を付与（adminへ）"}
                      </button>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </main>
  );
}