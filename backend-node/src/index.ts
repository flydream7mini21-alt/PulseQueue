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
type TicketBody = { holder?: string }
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
`)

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

function getEventSnapshot() {
  const event = db.prepare('SELECT * FROM event WHERE id=1').get() as EventRow
  const confirmed = (db.prepare("SELECT COUNT(*) AS count FROM tickets WHERE status='confirmed'").get() as { count: number }).count
  const waitlistCount = (db.prepare("SELECT COUNT(*) AS count FROM tickets WHERE status='waitlisted'").get() as { count: number }).count
  return { ...event, confirmed, waitlist_count: waitlistCount, remaining: Math.max(event.capacity - confirmed, 0) }
}

function ticketView(row: TicketRow) {
  const position = row.status === 'waitlisted'
    ? (db.prepare("SELECT COUNT(*) AS count FROM tickets WHERE status='waitlisted' AND queue_number<=?").get(row.queue_number) as { count: number }).count
    : null
  const claims = Buffer.from(JSON.stringify({
    version: 1, event_id: 1, ticket_id: row.id, status: row.status,
    queue_number: row.queue_number,
    expires_at: Math.floor(new Date(`${(db.prepare('SELECT event_date FROM event WHERE id=1').get() as { event_date: string }).event_date}T23:59:59+09:00`).getTime() / 1000),
  })).toString('base64url')
  const signature = sign(null, Buffer.from(claims), createPrivateKey(readFileSync(PRIVATE_KEY_PATH))).toString('base64url')
  return { id: row.id, holder: row.holder, status: row.status, queue_number: row.queue_number, queue_position: position, estimated_wait_minutes: position ? position * 8 : null, created_at: row.created_at, signed_pass: `PQ1.${claims}.${signature}` }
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
  if (holder.length > 40) return c.json({ error: 'お名前は40文字以内で入力してください' }, 400)
  const idempotencyKey = c.req.header('Idempotency-Key')?.slice(0, 120)
  const create = db.transaction(() => {
    if (idempotencyKey) {
      const old = db.prepare('SELECT t.* FROM idempotency i JOIN tickets t ON t.id=i.ticket_id WHERE i.key=?').get(idempotencyKey) as TicketRow | undefined
      if (old) return old
    }
    const event = db.prepare('SELECT capacity FROM event WHERE id=1').get() as { capacity: number }
    const confirmed = (db.prepare("SELECT COUNT(*) AS count FROM tickets WHERE status='confirmed'").get() as { count: number }).count
    const waiting = (db.prepare("SELECT COUNT(*) AS count FROM tickets WHERE status='waitlisted'").get() as { count: number }).count
    const queue = (db.prepare('SELECT COALESCE(MAX(queue_number),0)+1 AS number FROM tickets').get() as { number: number }).number
    const id = randomUUID()
    const status: TicketStatus = confirmed < event.capacity && waiting === 0 ? 'confirmed' : 'waitlisted'
    const now = Date.now()
    db.prepare('INSERT INTO tickets VALUES(?,?,?,?,?,?)').run(id, holder || 'ゲスト', status, queue, now, now)
    if (idempotencyKey) db.prepare('INSERT INTO idempotency VALUES(?,?,?)').run(idempotencyKey, id, now)
    return db.prepare('SELECT * FROM tickets WHERE id=?').get(id) as TicketRow
  })
  const ticket = create()
  return c.json(ticketView(ticket), 201)
})

app.get('/api/tickets/:id', c => {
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
    let promoted = false
    if (ticket.status === 'confirmed') {
      const next = db.prepare("SELECT id FROM tickets WHERE status='waitlisted' ORDER BY queue_number LIMIT 1").get() as { id: string } | undefined
      if (next) { db.prepare("UPDATE tickets SET status='confirmed',updated_at=? WHERE id=?").run(now, next.id); promoted = true }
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
  const ticket = db.prepare("SELECT * FROM tickets WHERE id=? AND status IN ('confirmed','waitlisted')").get(ticketId) as TicketRow | undefined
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
    const original = db.prepare("SELECT * FROM tickets WHERE id=? AND status IN ('confirmed','waitlisted')").get(handoff.ticket_id) as TicketRow | undefined
    if (!original) return { error: 'この整理券は引き継げません', status: 409 as const }
    const now = Date.now()
    const id = randomUUID()
    db.prepare("UPDATE tickets SET status='transferred',updated_at=? WHERE id=?").run(now, original.id)
    db.prepare('INSERT INTO tickets VALUES(?,?,?,?,?,?)').run(id, holder, original.status, original.queue_number, now, now)
    db.prepare('UPDATE handoffs SET used_at=? WHERE nonce=?').run(now, payload.nonce)
    return { ticket: db.prepare('SELECT * FROM tickets WHERE id=?').get(id) as TicketRow, status: 200 as const }
  })
  const result = claim()
  if ('error' in result) return c.json({ error: result.error }, result.status)
  return c.json(ticketView(result.ticket))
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
