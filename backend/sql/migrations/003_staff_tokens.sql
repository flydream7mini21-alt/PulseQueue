CREATE TABLE IF NOT EXISTS staff_tokens (
  token_hash TEXT PRIMARY KEY,
  actor_ref TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'staff')),
  expires_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_staff_tokens_role_active
  ON staff_tokens(role, revoked_at);