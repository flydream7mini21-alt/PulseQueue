import { useState, type KeyboardEvent } from "react";

export type MemberRole = "member" | "staff" | "admin";

export type PendingMember = {
  id: string;
  email: string;
  displayName: string;
  role: MemberRole;
};

type MemberChipInputProps = {
  value: PendingMember[];
  onChange: (next: PendingMember[]) => void;
  placeholder?: string;
  disabled?: boolean;
};

export function MemberChipInput({
  value,
  onChange,
  placeholder = "名前またはメールアドレスを入力して Enter",
  disabled = false,
}: MemberChipInputProps) {
  const [draft, setDraft] = useState("");
  const [role, setRole] = useState<MemberRole>("member");
  const [hint, setHint] = useState<string | null>(null);

  const addChip = () => {
    const raw = draft.trim();
    if (!raw) return;

    const isEmail = raw.includes("@");
    const email = isEmail ? raw.toLowerCase() : "";
    const displayName = isEmail ? raw.split("@")[0] || raw : raw;
    const memberKey = email || displayName.toLowerCase();

    if (value.some((m) => (m.email || m.displayName.toLowerCase()) === memberKey)) {
      setHint("すでに枠に追加されています。");
      setDraft("");
      return;
    }

    onChange([
      ...value,
      {
        id: `${memberKey}-${role}-${Date.now()}`,
        email,
        displayName,
        role,
      },
    ]);
    setDraft("");
    setHint(null);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      addChip();
      return;
    }
    if (e.key === "Backspace" && !draft && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };

  const updateChipRole = (targetId: string, nextRole: MemberRole) => {
    onChange(value.map((m) => (m.id === targetId ? { ...m, role: nextRole } : m)));
  };

  const removeChip = (targetId: string) => {
    onChange(value.filter((m) => m.id !== targetId));
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#d5d9ce] bg-[#fffefa] p-2.5 focus-within:border-[#315d4c]">
        {value.map((chip) => (
          <span
            key={chip.id}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#b9c8b4] bg-[#eef3e8] py-1 pl-3 pr-1.5 text-xs font-medium text-[#27312d]"
          >
            <span className="font-semibold">{chip.displayName}</span>
            {chip.email && <span className="text-[#5e6b62]">({chip.email})</span>}
            <select
              aria-label={`${chip.displayName} の役割`}
              value={chip.role}
              disabled={disabled}
              onChange={(e) => updateChipRole(chip.id, e.target.value as MemberRole)}
              className="rounded-full border border-[#cdd8c6] bg-white px-1.5 py-0.5 text-[11px] text-[#315d4c]"
            >
              <option value="member">member</option>
              <option value="staff">staff</option>
              <option value="admin">admin</option>
            </select>
            <button
              type="button"
              disabled={disabled}
              aria-label={`${chip.displayName} を枠から外す`}
              onClick={() => removeChip(chip.id)}
              className="grid h-5 w-5 place-items-center rounded-full text-sm leading-none text-[#526253] hover:bg-[#dfe6d8] hover:text-[#a65d4e]"
            >
              ×
            </button>
          </span>
        ))}

        <input
          type="text"
          value={draft}
          disabled={disabled}
          onChange={(e) => {
            setDraft(e.target.value);
            if (hint) setHint(null);
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          className="min-w-[200px] flex-1 border-0 bg-transparent px-1.5 py-1 text-sm text-[#27312d] outline-none placeholder:text-[#9ba39a]"
        />

        <select
          aria-label="追加する役割"
          value={role}
          disabled={disabled}
          onChange={(e) => setRole(e.target.value as MemberRole)}
          className="rounded-lg border border-[#d5d9ce] bg-[#f7f8f4] px-2.5 py-1.5 text-xs font-medium text-[#27312d]"
        >
          <option value="member">member</option>
          <option value="staff">staff</option>
          <option value="admin">admin</option>
        </select>

        <button
          type="button"
          disabled={disabled || !draft.trim()}
          onClick={addChip}
          className="btn-secondary !px-3 !py-1.5 !text-xs"
        >
          枠に追加
        </button>
      </div>

      {hint && <p className="text-xs text-[#a65d4e]">{hint}</p>}
    </div>
  );
}