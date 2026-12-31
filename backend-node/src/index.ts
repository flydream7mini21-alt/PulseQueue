import { createHash, createHmac, createPrivateKey, generateKeyPairSync, randomBytes, randomUUID, sign, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'

type TicketStatus = 'confirmed' | 'waitlisted' | 'cancelled' | 'transferred'
type EventRow = { id: number; title: string; venue: string; event_date: string; starts_at: string; ends_at: string; capacity: number; description: string }
type TicketRow = { id: string; holder: string; status: TicketStatus; queue_number: number; created_at: number }
type TicketBody = { holder?: string; reservation_type?: 'general' | 'priority'; party_size?: number }
type HandoffPayload = { id: string; nonce: string; exp: number }

const PROJECT_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const DATA_DIR = resolve(PROJECT_ROOT, 'backend-node/data')
const DB_PATH = resolve(DATA_DIR, 'pulsequeue.sqlite3')
const FRONTEND_DIST = resolve(PROJECT_ROOT, 'frontend/dist')
const HANDOFF_SECRET = process.env.PULSEQUEUE_SECRET || 'local-development-secret-change-before-deploy'
const PRIVATE_KEY_PATH = resolve(DATA_DIR, 'offline-pass-private.pem')
const PUBLIC_KEY_PATH = resolve(DATA_DIR, 'offline-pass-public.pem')
const PORT = Number(process.env.PORT || 8000)

await import('node:fs/promises').then(({ mkdir }) => mkdir(DATA_DIR, { recursive: true }))
if (!existsSync(PRIVATE_KEY_PATH) || !existsSync(PUBLIC_KEY_PATH)) {
  const keys = generateKeyPairSync('ed25519')
  writeFileSync(PRIVATE_KEY_PATH, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
  writeFileSync(PUBLIC_KEY_PATH, keys.publicKey.export({ type: 'spki', format: 'pem' }))
}
const db = new Database(DB_PATH)
db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')
db.exec(`
  CREATE TABLE IF NOT EXISTS event (
    id INTEGER PRIMARY KEY CHECK(id=1), title TEXT NOT NULL, venue TEXT NOT NULL,
    event_date TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL,
    capacity INTEGER NOT NULL CHECK(capacity>0), description TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tickets (
    id TEXT PRIMARY KEY, holder TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('confirmed','waitlisted','cancelled','transferred')),
    queue_number INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_tickets_status_queue ON tickets(status, queue_number);
  CREATE TABLE IF NOT EXISTS handoffs (
    nonce TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id),
    expires_at INTEGER NOT NULL, used_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS idempotency (
    key TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id), created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ticket_calls (
    ticket_id TEXT PRIMARY KEY REFERENCES tickets(id), called_at INTEGER NOT NULL, checked_in_at INTEGER, expires_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS ticket_details (ticket_id TEXT PRIMARY KEY REFERENCES tickets(id), reservation_type TEXT NOT NULL DEFAULT 'general', party_size INTEGER NOT NULL DEFAULT 1, recovery_code TEXT UNIQUE, deferred_count INTEGER NOT NULL DEFAULT 0, expires_at INTEGER);
  CREATE TABLE IF NOT EXISTS ticket_expirations (ticket_id TEXT PRIMARY KEY REFERENCES tickets(id), expired_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS ticket_shares (token TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id), created_at INTEGER NOT NULL, revoked_at INTEGER);
  CREATE TABLE IF NOT EXISTS ticket_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id TEXT NOT NULL REFERENCES tickets(id), event_type TEXT NOT NULL, created_at INTEGER NOT NULL, details TEXT NOT NULL DEFAULT '{}');
  CREATE TABLE IF NOT EXISTS idempotency_metrics (id INTEGER PRIMARY KEY CHECK(id=1), replay_count INTEGER NOT NULL DEFAULT 0);
`)

const callColumns = db.pragma('table_info(ticket_calls)') as Array<{ name: string }>
if (!callColumns.some(column => column.name === 'expires_at')) db.exec('ALTER TABLE ticket_calls ADD COLUMN expires_at INTEGER')
db.prepare('INSERT OR IGNORE INTO idempotency_metrics(id,replay_count) VALUES(1,0)').run()

const nextSunday = (): string => {
  const date = new Date()
  const days = (7 - date.getDay()) || 7
  date.setDate(date.getDate() + days)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}
const sampleEvent: EventRow = {
  id: 1, title: 'Sunday Market · まちの小さな音楽祭', venue: '青山コミュニティホール / 東京都港区',
  event_date: nextSunday(), starts_at: '14:00', ends_at: '18:30', capacity: 12,
  description: '街の音とコーヒーを楽しむ、日曜限定のマーケット。入場整理券をスマートフォンで受け取れます。',
}
db.prepare(`INSERT OR IGNORE INTO event VALUES (@id,@title,@venue,@event_date,@starts_at,@ends_at,@capacity,@description)`).run(sampleEvent)
if ((db.prepare('SELECT COUNT(*) AS count FROM tickets').get() as { count: number }).count === 0) {
  const names = ['美咲', '蓮', 'あおい', '悠斗', 'さくら', '陽菜', 'りく', '凛', 'そら', '結衣', '奏']
  const insert = db.prepare('INSERT INTO tickets(id,holder,status,queue_number,created_at,updated_at) VALUES(?,?,?,?,?,?)')
  const now = Date.now()
  names.forEach((name, index) => insert.run(randomUUID(), name, 'confirmed', index + 1, now - (index + 1) * 73_000, now - (index + 1) * 73_000))
}

function logTicketEvent(ticketId: string, eventType: string, details: Record<string, unknown> = {}) {
  db.prepare('INSERT INTO ticket_events(ticket_id,event_type,created_at,details) VALUES(?,?,?,?)').run(ticketId, eventType, Date.now(), JSON.stringify(details))
}

function ticketDetails(id: string) {
  return db.prepare("SELECT reservation_type,party_size,recovery_code,deferred_count,expires_at FROM ticket_details WHERE ticket_id=?").get(id) as { reservation_type: 'general' | 'priority'; party_size: number; recovery_code: string | null; deferred_count: number; expires_at: number | null } | undefined
}

function promoteNext(now: number) {
  const event = db.prepare('SELECT capacity FROM event WHERE id=1').get() as { capacity: number }
  const occupied = (db.prepare("SELECT COALESCE(SUM(COALESCE(d.party_size,1)),0) AS count FROM tickets t LEFT JOIN ticket_details d ON d.ticket_id=t.id WHERE t.status='confirmed' AND NOT EXISTS (SELECT 1 FROM ticket_expirations x WHERE x.ticket_id=t.id)").get() as { count: number }).count
  const seats = event.capacity - occupied
  const next = db.prepare("SELECT t.id FROM tickets t LEFT JOIN ticket_details d ON d.ticket_id=t.id WHERE t.status='waitlisted' AND COALESCE(d.party_size,1)<=? AND NOT EXISTS (SELECT 1 FROM ticket_expirations x WHERE x.ticket_id=t.id) ORDER BY CASE COALESCE(d.reservation_type,'general') WHEN 'priority' THEN 0 ELSE 1 END,t.queue_number LIMIT 1").get(seats) as { id: string } | undefined
  if (!next) return null
  const expiresAt = now + 5 * 60_000
  db.prepare("UPDATE tickets SET status='confirmed',updated_at=? WHERE id=?").run(now, next.id)
  db.prepare('INSERT OR REPLACE INTO ticket_calls(ticket_id,called_at,checked_in_at,expires_at) VALUES(?,?,NULL,?)').run(next.id, now, expiresAt)
  logTicketEvent(next.id, 'called', { expires_at: expiresAt, source: 'promotion' })
  return next.id
}

function expireDueCalls() {
  const now = Date.now()
  const expired = db.prepare('SELECT ticket_id FROM ticket_calls WHERE checked_in_at IS NULL AND expires_at IS NOT NULL AND expires_at<=? AND NOT EXISTS (SELECT 1 FROM ticket_expirations x WHERE x.ticket_id=ticket_calls.ticket_id)').all(now) as Array<{ ticket_id: string }>
  if (!expired.length) return 0
  const expire = db.transaction(() => {
    for (const row of expired) {
      db.prepare('INSERT OR IGNORE INTO ticket_expirations(ticket_id,expired_at) VALUES(?,?)').run(row.ticket_id, now)
      logTicketEvent(row.ticket_id, 'expired', { expired_at: now })
      promoteNext(now)
    }
  })
  expire()
  return expired.length
}

function getEventSnapshot() {
  const event = db.prepare('SELECT * FROM event WHERE id=1').get() as EventRow
  expireDueCalls()
  const confirmed = (db.prepare("SELECT COALESCE(SUM(COALESCE(d.party_size,1)),0) AS count FROM tickets t LEFT JOIN ticket_details d ON d.ticket_id=t.id WHERE t.status='confirmed' AND NOT EXISTS (SELECT 1 FROM ticket_expirations x WHERE x.ticket_id=t.id)").get() as { count: number }).count
  const waitlistCount = (db.prepare("SELECT COUNT(*) AS count FROM tickets WHERE status='waitlisted'").get() as { count: number }).count
  return { ...event, confirmed, waitlist_count: waitlistCount, remaining: Math.max(event.capacity - confirmed, 0) }
}

function ticketView(row: TicketRow) {
  const call = db.prepare('SELECT called_at,checked_in_at,expires_at FROM ticket_calls WHERE ticket_id=?').get(row.id) as { called_at: number; checked_in_at: number | null; expires_at: number | null } | undefined
  const detail = ticketDetails(row.id)
  const expired = Boolean(db.prepare('SELECT 1 FROM ticket_expirations WHERE ticket_id=?').get(row.id))
  const status = expired ? 'expired' : call ? (call.checked_in_at ? 'checked_in' : 'called') : row.status
  const position = status === 'waitlisted'
    ? (db.prepare("SELECT COUNT(*) AS count FROM tickets t LEFT JOIN ticket_details d ON d.ticket_id=t.id WHERE t.status='waitlisted' AND (CASE COALESCE(d.reservation_type,'general') WHEN 'priority' THEN 0 ELSE 1 END < CASE COALESCE(?,'general') WHEN 'priority' THEN 0 ELSE 1 END OR (COALESCE(d.reservation_type,'general')=COALESCE(?,'general') AND t.queue_number<=?))").get(detail?.reservation_type || 'general', detail?.reservation_type || 'general', row.queue_number) as { count: number }).count
    : null
  const claims = Buffer.from(JSON.stringify({
    version: 1, event_id: 1, ticket_id: row.id, status,
    queue_number: row.queue_number,
    expires_at: Math.floor(((status === 'called' && call?.expires_at) || detail?.expires_at || new Date(`${(db.prepare('SELECT event_date FROM event WHERE id=1').get() as { event_date: string }).event_date}T23:59:59+09:00`).getTime()) / 1000),
  })).toString('base64url')
  const signature = sign(null, Buffer.from(claims), createPrivateKey(readFileSync(PRIVATE_KEY_PATH))).toString('base64url')
  return { id: row.id, holder: row.holder, status, queue_number: row.queue_number, queue_position: position, estimated_wait_minutes: position ? position * 8 : null, created_at: row.created_at, called_at: call?.called_at ?? null, checked_in_at: call?.checked_in_at ?? null, expires_at: call?.expires_at ?? detail?.expires_at ?? null, party_size: detail?.party_size ?? 1, reservation_type: detail?.reservation_type ?? 'general', deferred_count: detail?.deferred_count ?? 0, recovery_code: detail?.recovery_code ?? null, signed_pass: `PQ1.${claims}.${signature}` }
}

function makeHandoff(ticketId: string) {
  const nonce = randomBytes(18).toString('base64url')
  const exp = Math.floor(Date.now() / 1000) + 300
  const payload = Buffer.from(JSON.stringify({ id: ticketId, nonce, exp } satisfies HandoffPayload)).toString('base64url')
  const signature = createHmac('sha256', HANDOFF_SECRET).update(payload).digest('base64url')
  return { token: `${payload}.${signature}`, nonce, expires_at: exp * 1000 }
}

function verifyHandoff(token: string): HandoffPayload | null {
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const expected = createHmac('sha256', HANDOFF_SECRET).update(parts[0]).digest()
  let actual: Buffer
  try { actual = Buffer.from(parts[1], 'base64url') } catch { return null }
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null
  try {
    const value = JSON.parse(Buffer.from(parts[0], 'base64url').toString()) as HandoffPayload
    return value.exp > Math.floor(Date.now() / 1000) && value.id && value.nonce ? value : null
  } catch { return null }
}

const app = new Hono()
app.get('/api/health', c => c.json({ ok: true, service: 'pulsequeue-api' }))
app.get('/api/pass-public-key', c => {
  const publicKey = readFileSync(PUBLIC_KEY_PATH, 'utf8').replace(/-----[^-]+-----/g, '').replace(/\s/g, '')
  return c.json({ algorithm: 'Ed25519', public_key: Buffer.from(publicKey, 'base64').toString('base64url') }, 200, { 'Cache-Control': 'public, max-age=31536000, immutable' })
})
app.get('/api/event', c => {
  const snapshot = getEventSnapshot()
  const etag = `"${createHash('sha1').update(JSON.stringify(snapshot)).digest('hex')}"`
  if (c.req.header('If-None-Match') === etag) return c.body(null, 304, { ETag: etag, 'Cache-Control': 'no-cache' })
  return c.json(snapshot, 200, { ETag: etag, 'Cache-Control': 'no-cache' })
})
app.get('/api/stream', c => streamSSE(c, async stream => {
  let previous = ''
  while (!stream.aborted) {
    const snapshot = getEventSnapshot()
    const data = JSON.stringify(snapshot)
    if (data !== previous) {
      await stream.writeSSE({ event: 'update', data })
      previous = data
    } else {
      await stream.write(': pulsequeue\n\n')
    }
    await stream.sleep(2_000)
  }
}))

app.post('/api/tickets', async c => {
  let input: TicketBody
  try { input = await c.req.json<TicketBody>() } catch { return c.json({ error: '入力内容を読み取れませんでした' }, 400) }
  const holder = typeof input.holder === 'string' ? input.holder.trim() : 'ゲスト'
  const partySize = Number.isInteger(input.party_size) ? Math.max(1, Math.min(4, input.party_size!)) : 1
  const reservationType = input.reservation_type === 'priority' ? 'priority' : 'general'
  if (holder.length > 40) return c.json({ error: 'お名前は40文字以内で入力してください' }, 400)
  const idempotencyKey = c.req.header('Idempotency-Key')?.slice(0, 120)
  const create = db.transaction(() => {
    if (idempotencyKey) {
      const old = db.prepare('SELECT t.* FROM idempotency i JOIN tickets t ON t.id=i.ticket_id WHERE i.key=?').get(idempotencyKey) as TicketRow | undefined
      if (old) { db.prepare('UPDATE idempotency_metrics SET replay_count=replay_count+1 WHERE id=1').run(); return old }
    }
    const event = db.prepare('SELECT capacity FROM event WHERE id=1').get() as { capacity: number }
    const confirmed = (db.prepare("SELECT COALESCE(SUM(COALESCE(d.party_size,1)),0) AS count FROM tickets t LEFT JOIN ticket_details d ON d.ticket_id=t.id WHERE t.status='confirmed' AND NOT EXISTS (SELECT 1 FROM ticket_expirations x WHERE x.ticket_id=t.id)").get() as { count: number }).count
    const waiting = (db.prepare("SELECT COUNT(*) AS count FROM tickets WHERE status='waitlisted'").get() as { count: number }).count
    const queue = (db.prepare('SELECT COALESCE(MAX(queue_number),0)+1 AS number FROM tickets').get() as { number: number }).number
    const id = randomUUID()
    const status: TicketStatus = confirmed + partySize <= event.capacity && waiting === 0 ? 'confirmed' : 'waitlisted'
    const now = Date.now()
    db.prepare('INSERT INTO tickets VALUES(?,?,?,?,?,?)').run(id, holder || 'ゲスト', status, queue, now, now)
    const recovery = randomBytes(5).toString('hex').toUpperCase()
    const eventDate = (db.prepare('SELECT event_date FROM event WHERE id=1').get() as { event_date: string }).event_date
    const eventExpiry = new Date(`${eventDate}T23:59:59+09:00`).getTime()
    db.prepare('INSERT INTO ticket_details(ticket_id,reservation_type,party_size,recovery_code,expires_at) VALUES(?,?,?,?,?)').run(id, reservationType, partySize, recovery, eventExpiry)
    logTicketEvent(id, status, { reservation_type: reservationType, party_size: partySize })
    if (idempotencyKey) db.prepare('INSERT INTO idempotency VALUES(?,?,?)').run(idempotencyKey, id, now)
    return db.prepare('SELECT * FROM tickets WHERE id=?').get(id) as TicketRow
  })
  const ticket = create()
  return c.json(ticketView(ticket), 201)
})

app.get('/api/tickets/:id', c => {
  expireDueCalls()
  const ticket = db.prepare('SELECT * FROM tickets WHERE id=?').get(c.req.param('id')) as TicketRow | undefined
  if (!ticket) return c.json({ error: '整理券が見つかりません' }, 404)
  return c.json(ticketView(ticket))
})

app.delete('/api/tickets/:id', c => {
  const cancel = db.transaction((id: string) => {
    const ticket = db.prepare('SELECT * FROM tickets WHERE id=?').get(id) as TicketRow | undefined
    if (!ticket) return { error: '整理券が見つかりません', status: 404 as const }
    if (ticket.status !== 'confirmed' && ticket.status !== 'waitlisted') return { error: 'この整理券はキャンセルできません', status: 409 as const }
    const now = Date.now()
    db.prepare("UPDATE tickets SET status='cancelled',updated_at=? WHERE id=?").run(now, id)
    logTicketEvent(id, 'cancelled')
    let promoted = false
    if (ticket.status === 'confirmed') {
      const nextId = promoteNext(now)
      promoted = Boolean(nextId)
    }
    return { promoted, status: 200 as const }
  })
  const result = cancel(c.req.param('id'))
  if ('error' in result) return c.json({ error: result.error }, result.status)
  return c.json({ ok: true, promoted: result.promoted })
})

app.post('/api/handoffs', async c => {
  let ticketId: string
  try { ticketId = (await c.req.json<{ ticket_id?: string }>()).ticket_id || '' } catch { return c.json({ error: '入力内容を読み取れませんでした' }, 400) }
  const ticket = db.prepare("SELECT * FROM tickets t WHERE t.id=? AND t.status IN ('confirmed','waitlisted') AND NOT EXISTS (SELECT 1 FROM ticket_calls c WHERE c.ticket_id=t.id)").get(ticketId) as TicketRow | undefined
  if (!ticket) return c.json({ error: '引き継げる整理券が見つかりません' }, 404)
  const handoff = makeHandoff(ticket.id)
  db.prepare('INSERT INTO handoffs VALUES(?,?,?,NULL)').run(handoff.nonce, ticket.id, handoff.expires_at)
  return c.json({ token: handoff.token, expires_at: handoff.expires_at, expires_in: 300 }, 201)
})

app.post('/api/handoffs/claim', async c => {
  let body: { token?: string; holder?: string }
  try { body = await c.req.json() } catch { return c.json({ error: '入力内容を読み取れませんでした' }, 400) }
  const payload = typeof body.token === 'string' ? verifyHandoff(body.token) : null
  if (!payload) return c.json({ error: '引き継ぎコードは期限切れか、正しくありません' }, 410)
  const holder = typeof body.holder === 'string' ? body.holder.trim().slice(0, 40) || 'ゲスト' : 'ゲスト'
  const claim = db.transaction(() => {
    const handoff = db.prepare('SELECT * FROM handoffs WHERE nonce=?').get(payload.nonce) as { ticket_id: string; expires_at: number; used_at: number | null } | undefined
    if (!handoff || handoff.used_at || handoff.expires_at <= Date.now()) return { error: '引き継ぎコードは期限切れか、すでに使用されています', status: 410 as const }
    const original = db.prepare("SELECT * FROM tickets t WHERE t.id=? AND t.status IN ('confirmed','waitlisted') AND NOT EXISTS (SELECT 1 FROM ticket_calls c WHERE c.ticket_id=t.id)").get(handoff.ticket_id) as TicketRow | undefined
    if (!original) return { error: 'この整理券は引き継げません', status: 409 as const }
    const now = Date.now()
    const id = randomUUID()
    db.prepare("UPDATE tickets SET status='transferred',updated_at=? WHERE id=?").run(now, original.id)
    db.prepare('INSERT INTO tickets VALUES(?,?,?,?,?,?)').run(id, holder, original.status, original.queue_number, now, now)
    const originalDetail = ticketDetails(original.id)
    const recovery = randomBytes(5).toString('hex').toUpperCase()
    const eventDate = (db.prepare('SELECT event_date FROM event WHERE id=1').get() as { event_date: string }).event_date
    const eventExpiry = new Date(`${eventDate}T23:59:59+09:00`).getTime()
    db.prepare('UPDATE ticket_details SET recovery_code=NULL WHERE ticket_id=?').run(original.id)
    db.prepare('INSERT INTO ticket_details(ticket_id,reservation_type,party_size,recovery_code,deferred_count,expires_at) VALUES(?,?,?,?,?,?)').run(id, originalDetail?.reservation_type || 'general', originalDetail?.party_size || 1, recovery, originalDetail?.deferred_count || 0, eventExpiry)
    logTicketEvent(original.id, 'transferred', { to_ticket_id: id })
    logTicketEvent(id, original.status, { source: 'handoff' })
    db.prepare('UPDATE handoffs SET used_at=? WHERE nonce=?').run(now, payload.nonce)
    return { ticket: db.prepare('SELECT * FROM tickets WHERE id=?').get(id) as TicketRow, status: 200 as const }
  })
  const result = claim()
  if ('error' in result) return c.json({ error: result.error }, result.status)
  return c.json(ticketView(result.ticket))
})


app.post('/api/tickets/:id/defer', c => {
  const defer = db.transaction((id: string) => {
    const current = db.prepare("SELECT * FROM tickets WHERE id=? AND status IN ('waitlisted','confirmed')").get(id) as TicketRow | undefined
    if (!current) return { error: 'This ticket cannot be deferred.', status: 409 as const }
    const call = db.prepare('SELECT ticket_id FROM ticket_calls WHERE ticket_id=? AND checked_in_at IS NULL').get(id)
    if (db.prepare('SELECT 1 FROM ticket_expirations WHERE ticket_id=?').get(id)) return { error: 'Expired tickets need to be recovered.', status: 409 as const }
    const now = Date.now()
    if (call) {
      const nextQueue = (db.prepare("SELECT COALESCE(MAX(queue_number),0)+1 AS number FROM tickets WHERE status='waitlisted'").get() as { number: number }).number
      db.prepare("UPDATE tickets SET status='waitlisted',queue_number=?,updated_at=? WHERE id=?").run(nextQueue, now, id)
      db.prepare('DELETE FROM ticket_calls WHERE ticket_id=?').run(id)
      db.prepare('UPDATE ticket_details SET deferred_count=deferred_count+1 WHERE ticket_id=?').run(id)
      logTicketEvent(id, 'deferred', { from: 'called', queue_number: nextQueue })
    } else if (current.status === 'waitlisted') {
      const next = db.prepare("SELECT * FROM tickets WHERE status='waitlisted' AND queue_number>? ORDER BY queue_number LIMIT 1").get(current.queue_number) as TicketRow | undefined
      if (!next) return { error: 'There is no ticket behind yours.', status: 409 as const }
      db.prepare('UPDATE tickets SET queue_number=?,updated_at=? WHERE id=?').run(next.queue_number, now, current.id)
      db.prepare('UPDATE tickets SET queue_number=?,updated_at=? WHERE id=?').run(current.queue_number, now, next.id)
      db.prepare('UPDATE ticket_details SET deferred_count=deferred_count+1 WHERE ticket_id=?').run(id)
      logTicketEvent(id, 'deferred', { from: 'waitlisted', to_queue_number: next.queue_number })
    } else return { error: 'This ticket is not currently called.', status: 409 as const }
    return { ticket: db.prepare('SELECT * FROM tickets WHERE id=?').get(id) as TicketRow }
  })
  const result = defer(c.req.param('id'))
  if ('error' in result) return c.json({ error: result.error }, result.status)
  return c.json(ticketView(result.ticket))
})

app.post('/api/tickets/recover', async c => {
  let code = ''
  try { code = String((await c.req.json<{ code?: string }>()).code || '').replace(/[^a-z0-9]/gi, '').toUpperCase() } catch { return c.json({ error: 'Recovery code is required.' }, 400) }
  const row = db.prepare("SELECT t.* FROM tickets t JOIN ticket_details d ON d.ticket_id=t.id WHERE d.recovery_code=? AND t.status IN ('confirmed','waitlisted')").get(code) as TicketRow | undefined
  if (!row) return c.json({ error: 'No ticket matches that recovery code.' }, 404)
  if (db.prepare('SELECT 1 FROM ticket_expirations WHERE ticket_id=?').get(row.id)) return c.json({ error: 'This ticket expired. Ask staff to reissue it.' }, 410)
  return c.json(ticketView(row))
})

app.post('/api/tickets/:id/share', c => {
  const id = c.req.param('id')
  const ticket = db.prepare('SELECT * FROM tickets WHERE id=?').get(id) as TicketRow | undefined
  if (!ticket || ticket.status === 'cancelled' || ticket.status === 'transferred' || db.prepare('SELECT 1 FROM ticket_expirations WHERE ticket_id=?').get(id)) return c.json({ error: 'Ticket cannot be shared.' }, 409)
  const token = randomBytes(18).toString('base64url')
  db.prepare('INSERT INTO ticket_shares(token,ticket_id,created_at) VALUES(?,?,?)').run(token, id, Date.now())
  return c.json({ token, url: `${new URL(c.req.url).origin}/share?ticket=${token}` }, 201)
})

app.get('/api/shares/:token', c => {
  const share = db.prepare('SELECT ticket_id FROM ticket_shares WHERE token=? AND revoked_at IS NULL').get(c.req.param('token')) as { ticket_id: string } | undefined
  if (!share) return c.json({ error: 'This shared ticket is unavailable.' }, 404)
  const ticket = db.prepare('SELECT * FROM tickets WHERE id=?').get(share.ticket_id) as TicketRow | undefined
  if (!ticket) return c.json({ error: 'This shared ticket is unavailable.' }, 404)
  const view = ticketView(ticket)
  const { id, holder, recovery_code, signed_pass, ...publicView } = view
  return c.json({ ticket: publicView, event: getEventSnapshot() }, 200, { 'Cache-Control': 'no-store' })
})


const staffKey = process.env.PULSEQUEUE_STAFF_KEY
function staffAuthorized(c: any) { return Boolean(staffKey && c.req.header('Authorization') === `Bearer ${staffKey}`) }
app.get('/api/staff/queue', c => {
  if (!staffAuthorized(c)) return c.json({ error: 'Staff authorization required.' }, 401)
  expireDueCalls()
  const rows = db.prepare("SELECT * FROM tickets WHERE status IN ('waitlisted','confirmed') ORDER BY CASE WHEN EXISTS (SELECT 1 FROM ticket_expirations x WHERE x.ticket_id=tickets.id) THEN 2 WHEN status='waitlisted' THEN 0 ELSE 1 END,queue_number").all() as TicketRow[]
  return c.json({ tickets: rows.map(ticketView) })
})
app.post('/api/staff/check-in/:id', c => {
  if (!staffAuthorized(c)) return c.json({ error: 'Staff authorization required.' }, 401)
  const result = db.transaction((id: string) => {
    const ticket = db.prepare("SELECT * FROM tickets WHERE id=? AND status='confirmed' AND NOT EXISTS (SELECT 1 FROM ticket_expirations x WHERE x.ticket_id=tickets.id)").get(id) as TicketRow | undefined
    if (!ticket) return null
    const call = db.prepare('SELECT ticket_id FROM ticket_calls WHERE ticket_id=?').get(id)
    if (!call) return null
    db.prepare('UPDATE ticket_calls SET checked_in_at=? WHERE ticket_id=?').run(Date.now(), id)
    logTicketEvent(id, 'checked_in')
    return db.prepare('SELECT * FROM tickets WHERE id=?').get(id) as TicketRow
  })(c.req.param('id'))
  if (!result) return c.json({ error: 'Ticket is not currently called.' }, 409)
  return c.json(ticketView(result))
})


app.post('/api/staff/call-next', c => {
  if (!staffAuthorized(c)) return c.json({ error: 'Staff authorization required.' }, 401)
  const call = db.transaction(() => {
    const event = db.prepare('SELECT capacity FROM event WHERE id=1').get() as { capacity: number }
    const current = (db.prepare("SELECT COALESCE(SUM(COALESCE(d.party_size,1)),0) AS count FROM tickets t LEFT JOIN ticket_details d ON d.ticket_id=t.id WHERE t.status='confirmed' AND NOT EXISTS (SELECT 1 FROM ticket_expirations x WHERE x.ticket_id=t.id)").get() as { count: number }).count
    if (current >= event.capacity) return null
    const id = promoteNext(Date.now())
    return id ? db.prepare('SELECT * FROM tickets WHERE id=?').get(id) as TicketRow : null
  })()
  return call ? c.json(ticketView(call)) : c.json({ error: 'No available capacity or waiting tickets.' }, 409)
})
app.post('/api/staff/reissue/:id', c => {
  if (!staffAuthorized(c)) return c.json({ error: 'Staff authorization required.' }, 401)
  const result = db.transaction((id: string) => {
    const ticket = db.prepare('SELECT * FROM tickets WHERE id=?').get(id) as TicketRow | undefined
    if (!ticket || !db.prepare('SELECT 1 FROM ticket_expirations WHERE ticket_id=?').get(id)) return null
    const now = Date.now()
    db.prepare('DELETE FROM ticket_expirations WHERE ticket_id=?').run(id)
    db.prepare('DELETE FROM ticket_calls WHERE ticket_id=?').run(id)
    const event = db.prepare('SELECT capacity FROM event WHERE id=1').get() as { capacity: number }
    const occupied = (db.prepare("SELECT COALESCE(SUM(COALESCE(d.party_size,1)),0) AS count FROM tickets t LEFT JOIN ticket_details d ON d.ticket_id=t.id WHERE t.status='confirmed' AND NOT EXISTS (SELECT 1 FROM ticket_expirations x WHERE x.ticket_id=t.id) AND t.id<>?").get(id) as { count: number }).count
    const detail = ticketDetails(id)
    const waiting = (db.prepare("SELECT COUNT(*) AS count FROM tickets WHERE status='waitlisted'").get() as { count: number }).count
    const status: TicketStatus = occupied + (detail?.party_size || 1) <= event.capacity && waiting === 0 ? 'confirmed' : 'waitlisted'
    db.prepare('UPDATE tickets SET status=?,updated_at=? WHERE id=?').run(status, now, id)
    if (detail) db.prepare('UPDATE ticket_details SET expires_at=? WHERE ticket_id=?').run(new Date(`${(db.prepare('SELECT event_date FROM event WHERE id=1').get() as { event_date: string }).event_date}T23:59:59+09:00`).getTime(), id)
    logTicketEvent(id, 'reissued', { status })
    return db.prepare('SELECT * FROM tickets WHERE id=?').get(id) as TicketRow
  })(c.req.param('id'))
  return result ? c.json(ticketView(result)) : c.json({ error: 'Expired ticket was not found.' }, 404)
})
app.post('/api/staff/expire', c => {
  if (!staffAuthorized(c)) return c.json({ error: 'Staff authorization required.' }, 401)
  return c.json({ expired: expireDueCalls() })
})
app.get('/api/staff/logs', c => {
  if (!staffAuthorized(c)) return c.json({ error: 'Staff authorization required.' }, 401)
  const rows = db.prepare('SELECT e.*,t.queue_number,t.holder FROM ticket_events e JOIN tickets t ON t.id=e.ticket_id ORDER BY e.id DESC LIMIT 100').all()
  return c.json({ events: rows })
})
app.get('/api/dev/summary', c => {
  const replayCount = (db.prepare('SELECT replay_count FROM idempotency_metrics WHERE id=1').get() as { replay_count: number }).replay_count
  const eventCount = (db.prepare('SELECT COUNT(*) AS count FROM ticket_events').get() as { count: number }).count
  return c.json({ idempotency_replays: replayCount, ticket_events: eventCount, capacity: getEventSnapshot().capacity })
})

app.post('/api/staff/reissue/:id', c => {
  if (!staffAuthorized(c)) return c.json({ error: 'Staff authorization required.' }, 401)
  const result = db.transaction((id: string) => {
    const ticket = db.prepare('SELECT * FROM tickets WHERE id=?').get(id) as TicketRow | undefined
    if (!ticket || !db.prepare('SELECT 1 FROM ticket_expirations WHERE ticket_id=?').get(id)) return null
    const now = Date.now()
    db.prepare('DELETE FROM ticket_expirations WHERE ticket_id=?').run(id)
    db.prepare('DELETE FROM ticket_calls WHERE ticket_id=?').run(id)
    const event = db.prepare('SELECT capacity,event_date FROM event WHERE id=1').get() as { capacity: number; event_date: string }
    const occupied = (db.prepare("SELECT COALESCE(SUM(COALESCE(d.party_size,1)),0) AS count FROM tickets t LEFT JOIN ticket_details d ON d.ticket_id=t.id WHERE t.status='confirmed' AND t.id<>? AND NOT EXISTS (SELECT 1 FROM ticket_expirations x WHERE x.ticket_id=t.id)").get(id) as { count: number }).count
    const detail = ticketDetails(id)
    const waiting = (db.prepare("SELECT COUNT(*) AS count FROM tickets WHERE status='waitlisted'").get() as { count: number }).count
    const status: TicketStatus = occupied + (detail?.party_size || 1) <= event.capacity && waiting === 0 ? 'confirmed' : 'waitlisted'
    db.prepare('UPDATE tickets SET status=?,updated_at=? WHERE id=?').run(status, now, id)
    db.prepare('UPDATE ticket_details SET expires_at=? WHERE ticket_id=?').run(new Date(`${event.event_date}T23:59:59+09:00`).getTime(), id)
    logTicketEvent(id, 'reissued', { status })
    return db.prepare('SELECT * FROM tickets WHERE id=?').get(id) as TicketRow
  })(c.req.param('id'))
  return result ? c.json(ticketView(result)) : c.json({ error: 'Expired ticket was not found.' }, 404)
})

app.get('/api/dev/summary', c => {
  const replayCount = (db.prepare('SELECT replay_count FROM idempotency_metrics WHERE id=1').get() as { replay_count: number }).replay_count
  const eventCount = (db.prepare('SELECT COUNT(*) AS count FROM ticket_events').get() as { count: number }).count
  return c.json({ idempotency_replays: replayCount, ticket_events: eventCount, capacity: getEventSnapshot().capacity })
})

app.get('*', c => {
  const pathname = decodeURIComponent(new URL(c.req.url).pathname)
  const requested = resolve(FRONTEND_DIST, `.${pathname}`)
  if (requested !== FRONTEND_DIST && requested.startsWith(FRONTEND_DIST + sep) && existsSync(requested) && statSync(requested).isFile()) {
    return new Response(readFileSync(requested), { headers: { 'Content-Type': contentType(requested), 'Cache-Control': 'public, max-age=31536000, immutable' } })
  }
  const index = resolve(FRONTEND_DIST, 'index.html')
  if (existsSync(index)) return new Response(readFileSync(index), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' } })
  return c.text('PulseQueue frontend is not built. Run npm run build.', 404)
})

function contentType(path: string): string {
  if (path.endsWith('.js')) return 'text/javascript; charset=utf-8'
  if (path.endsWith('.css')) return 'text/css; charset=utf-8'
  if (path.endsWith('.svg')) return 'image/svg+xml'
  if (path.endsWith('.webmanifest')) return 'application/manifest+json'
  if (path.endsWith('.png')) return 'image/png'
  if (path.endsWith('.woff2')) return 'font/woff2'
  return 'application/octet-stream'
}

serve({ fetch: app.fetch, port: PORT, hostname: '0.0.0.0' }, info => {
  console.log(`PulseQueue full app listening at http://localhost:${info.port}`)
})
