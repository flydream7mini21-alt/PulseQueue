import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import QRCode from 'qrcode'
import {
  ArrowDownToLine, ArrowRight, ArrowUpRight, Bell, CalendarDays, Check, CheckCircle2,
  ChevronDown, Clock3, Copy, ExternalLink, Heart, Info, MapPin, Menu, MoreHorizontal,
  Music2, Radio, Share2, ShieldCheck, Sparkles, Ticket, Users, Wifi, X,
} from 'lucide-react'

const API = '/api'
const ticketKey = 'pulsequeue.ticketId'
const demoText = 'PulseQueue · Sunday Market まちの小さな音楽祭'

async function request(path, options = {}) {
  const response = await fetch(`${API}${path}`, options)
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.detail || '通信に失敗しました。少し待ってからもう一度お試しください。')
  return body
}

function formatDate(value) {
  if (!value) return '開催日を読み込み中'
  const date = new Date(`${value}T12:00:00`)
  return new Intl.DateTimeFormat('ja-JP', { month: 'long', day: 'numeric', weekday: 'short' }).format(date)
}

function TicketArtwork({ ticket, event, compact = false }) {
  if (!ticket) return null
  const confirmed = ticket.status === 'confirmed'
  const stateLabel = confirmed ? '入場整理券' : ticket.status === 'waitlisted' ? 'キャンセル待ち' : ticket.status === 'transferred' ? '引き継ぎ済み' : 'キャンセル済み'
  return <div className={`ticket-art ${compact ? 'ticket-art-compact' : ''}`}>
    <div className="ticket-art-top"><span className="ticket-art-mark"><Music2 size={15} /></span><span>PULSEQUEUE <i>PASS</i></span><span className="ticket-art-date">{formatDate(event?.event_date)}</span></div>
    <div className="ticket-art-title">{event?.title || demoText}</div>
    <div className="ticket-art-sub">{event?.venue || '会場を読み込み中'}</div>
    <div className="ticket-art-perf"><div><span>YOUR SPOT</span><strong>{ticket.status === 'waitlisted' ? `WAIT ${String(ticket.queue_position || 1).padStart(2, '0')}` : `NO. ${String(ticket.queue_number).padStart(2, '0')}`}</strong></div><div className="ticket-art-state"><span className={`tiny-dot ${confirmed ? 'green' : 'gold'}`} />{stateLabel}</div></div>
    {!compact && <div className="ticket-art-bottom"><span>受付でこの画面を見せてください</span><span>{ticket.id.slice(0, 8).toUpperCase()}</span></div>}
  </div>
}

function Modal({ title, description, onClose, children, wide = false }) {
  useEffect(() => {
    const onKey = event => event.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    document.body.classList.add('modal-open')
    return () => { document.removeEventListener('keydown', onKey); document.body.classList.remove('modal-open') }
  }, [onClose])
  return <div className="modal-scrim" onMouseDown={event => event.target === event.currentTarget && onClose()}>
    <section className={`modal-card ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <button className="icon-button modal-close" onClick={onClose} aria-label="閉じる"><X size={19} /></button>
      <div className="modal-overline"><span className="tiny-dot green" />PULSEQUEUE</div>
      <h2 id="modal-title">{title}</h2>{description && <p className="modal-description">{description}</p>}{children}
    </section>
  </div>
}

function HandoffQr({ token }) {
  const [source, setSource] = useState('')
  useEffect(() => {
    let active = true
    QRCode.toDataURL(`${window.location.origin}/?claim=${token}`, { width: 240, margin: 1, color: { dark: '#233a34', light: '#ffffff' } })
      .then(value => { if (active) setSource(value) })
    return () => { active = false }
  }, [token])
  return source ? <img src={source} alt="端末引き継ぎ用ワンタイムQRコード" /> : <span className="qr-loading">QRを作成しています…</span>
}

function App() {
  const [event, setEvent] = useState(null)
  const [ticket, setTicket] = useState(null)
  const ticketRef = useRef(null)
  const reservationKey = useRef(null)
  const [reserveStep, setReserveStep] = useState(1)
  const [online, setOnline] = useState(false)
  const [modal, setModal] = useState(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [handoffData, setHandoffData] = useState(null)
  const [claimToken, setClaimToken] = useState('')
  const [copied, setCopied] = useState(false)

  const refreshEvent = useCallback(async () => {
    try { setEvent(await request('/event')); setOnline(true) }
    catch { setOnline(false) }
  }, [])

  const refreshTicket = useCallback(async () => {
    const id = localStorage.getItem(ticketKey)
    if (!id) return
    try {
      const updated = await request(`/tickets/${encodeURIComponent(id)}`)
      const wasWaiting = ticketRef.current?.status === 'waitlisted'
      ticketRef.current = updated; setTicket(updated)
      if (wasWaiting && updated.status === 'confirmed') {
        const text = 'キャンセル待ちの順番が来ました。入場できます！'
        setMessage(text)
        if ('Notification' in window && Notification.permission === 'granted') new Notification('PulseQueue', { body: text })
      }
    } catch { localStorage.removeItem(ticketKey); ticketRef.current = null; setTicket(null) }
  }, [])

  useEffect(() => {
    refreshEvent(); refreshTicket()
    const stream = new EventSource(`${API}/stream`)
    stream.addEventListener('update', e => { setEvent(JSON.parse(e.data)); setOnline(true); refreshTicket() })
    stream.onopen = () => setOnline(true)
    stream.onerror = () => setOnline(false)
    const check = () => { if (document.visibilityState === 'visible') { refreshEvent(); refreshTicket() } }
    document.addEventListener('visibilitychange', check)
    const params = new URLSearchParams(window.location.search)
    if (params.get('claim')) { setClaimToken(params.get('claim')); setModal('claim') }
    const ticketPath = window.location.pathname.match(/^\/ticket\/([^/]+)$/)
    if (ticketPath) request(`/tickets/${encodeURIComponent(ticketPath[1])}`).then(value => { ticketRef.current = value; setTicket(value); localStorage.setItem(ticketKey, value.id) }).catch(() => setMessage('整理券を確認できませんでした。'))
    return () => { stream.close(); document.removeEventListener('visibilitychange', check) }
  }, [refreshEvent, refreshTicket])

  const progress = useMemo(() => event ? Math.min(100, Math.round(event.confirmed / event.capacity * 100)) : 0, [event])
  const activeTicket = ticket && ['confirmed', 'waitlisted'].includes(ticket.status)
  const closeModal = useCallback(() => { setModal(null); setMessage(''); setHandoffData(null) }, [])
  function startReserve() { setReserveStep(1); setName(''); setMessage(''); reservationKey.current = crypto.randomUUID(); setModal('reserve') }

  async function createTicket() {
    setBusy(true); setMessage('')
    try {
      reservationKey.current ||= crypto.randomUUID()
      const result = await request('/tickets', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': reservationKey.current }, body: JSON.stringify({ holder: name.trim() || 'ゲスト' }) })
      reservationKey.current = null
      localStorage.setItem(ticketKey, result.id); ticketRef.current = result; setTicket(result); await refreshEvent(); setModal(null); setMessage('整理券を受け取りました。マイチケットからいつでも確認できます。')
    } catch (error) { setMessage(error.message) } finally { setBusy(false) }
  }

  async function cancelTicket() {
    if (!ticket) return
    setBusy(true)
    try {
      const result = await request(`/tickets/${encodeURIComponent(ticket.id)}`, { method: 'DELETE' })
      await refreshEvent(); await refreshTicket(); setModal(null)
      setMessage(result.promoted ? 'キャンセルしました。次の方に整理券が繰り上がりました。' : '整理券をキャンセルしました。')
    } catch (error) { setMessage(error.message) } finally { setBusy(false) }
  }

  async function createHandoff() {
    if (!ticket) return
    setBusy(true)
    try {
      const data = await request('/handoffs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket_id: ticket.id }) })
      setHandoffData(data); setModal('handoff')
    } catch (error) { setMessage(error.message) } finally { setBusy(false) }
  }

  async function enableNotifications() {
    if (!('Notification' in window)) { setMessage('このブラウザでは通知を利用できません。ページを開いている間は画面にお知らせします。'); return }
    const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission
    setMessage(permission === 'granted' ? '順番が来たときのブラウザ通知をオンにしました。' : '通知はオフのままです。ページを開いている間は画面にお知らせします。')
    if (permission === 'granted') new Notification('PulseQueue', { body: '順番が来たら、この端末にお知らせします。' })
  }

  async function claimTicket() {
    setBusy(true); setMessage('')
    try {
      const result = await request('/handoffs/claim', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: claimToken, holder: name.trim() || 'ゲスト' }) })
      localStorage.setItem(ticketKey, result.id); ticketRef.current = result; setTicket(result); await refreshEvent(); window.history.replaceState({}, '', '/'); setModal(null); setMessage('整理券をこの端末に引き継ぎました。')
    } catch (error) { setMessage(error.message) } finally { setBusy(false) }
  }

  async function shareTicket() {
    const url = window.location.origin + '/'
    const text = `${event?.title || demoText} · ${formatDate(event?.event_date)} ${event?.starts_at || ''} 開催\n${url}`
    if (navigator.share) {
      try { await navigator.share({ title: event?.title || demoText, text, url }) } catch (error) { if (error.name !== 'AbortError') setMessage('共有を開けませんでした。') }
    } else {
      await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2200)
    }
  }

  function shareLine() {
    const text = `${event?.title || demoText} · ${formatDate(event?.event_date)} ${event?.starts_at || ''}\n${window.location.origin}`
    window.open(`https://line.me/R/msg/text/?${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer')
  }

  function saveCalendar() {
    const dateOnly = (event?.event_date || '2027-01-01').replaceAll('-', '')
    const stamp = `${dateOnly}T${(event?.starts_at || '14:00').replace(':', '')}00`
    const end = `${dateOnly}T${(event?.ends_at || '18:30').replace(':', '')}00`
    const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PulseQueue//Event//JA', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT', `UID:pulsequeue-${event?.id || 1}@pulsequeue.local`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}`, `DTSTART;TZID=Asia/Tokyo:${stamp}`, `DTEND;TZID=Asia/Tokyo:${end}`, `SUMMARY:${(event?.title || demoText).replaceAll(',', '\\,')}`, `LOCATION:${(event?.venue || '').replaceAll(',', '\\,')}`, `DESCRIPTION:${(event?.description || '').replaceAll(',', '\\,')}\n${window.location.origin}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
    const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' })); link.download = 'pulsequeue-event.ics'; link.click(); URL.revokeObjectURL(link.href)
  }

  async function offlineCopy(format) {
    if (!ticket) return
    try {
      const value = `${window.location.origin}/ticket/${encodeURIComponent(ticket.id)}`
      const qr = await QRCode.toString(value, { type: 'svg', margin: 1, width: 190, color: { dark: '#202926', light: '#ffffff' }, errorCorrectionLevel: 'M' })
      const qrInner = qr.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
      const qrSize = Number(qr.match(/viewBox="0 0 (\d+)/)?.[1] || 1)
      const title = (event?.title || demoText).replace(/[<&>]/g, '')
      const state = ticket.status === 'confirmed' ? 'ENTRY PASS' : `WAITLIST · #${ticket.queue_number}`
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="840" height="500" viewBox="0 0 840 500"><rect width="840" height="500" rx="34" fill="#f6f3ec"/><path d="M0 30Q0 0 30 0H810Q840 0 840 30V105H0Z" fill="#243b35"/><text x="52" y="65" fill="#c8e2a6" font-family="Arial,sans-serif" font-size="17" font-weight="700" letter-spacing="4">PULSEQUEUE · YOUR PASS</text><text x="52" y="178" fill="#26332e" font-family="Arial,sans-serif" font-size="32" font-weight="700">${title}</text><text x="52" y="220" fill="#64716c" font-family="Arial,sans-serif" font-size="19">${formatDate(event?.event_date)} · ${event?.starts_at || ''} · ${event?.venue || ''}</text><text x="52" y="330" fill="#87918a" font-family="Arial,sans-serif" font-size="14" letter-spacing="2">${state}</text><text x="52" y="387" fill="#26332e" font-family="Arial,sans-serif" font-size="27" font-weight="700">${ticket.id.slice(0, 8).toUpperCase()}</text><rect x="600" y="140" width="190" height="190" rx="12" fill="white"/><g transform="translate(600 140) scale(${190 / qrSize})">${qrInner}</g><text x="52" y="452" fill="#87918a" font-family="Arial,sans-serif" font-size="13">電波がなくても、この控えを受付で提示できます。</text></svg>`
      const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      if (format === 'svg') {
        const a = document.createElement('a'); a.href = url; a.download = `pulsequeue-${ticket.id.slice(0, 8)}.svg`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); return
      }
      const image = new Image(); image.onload = () => { const canvas = document.createElement('canvas'); canvas.width = 1680; canvas.height = 1000; const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0, canvas.width, canvas.height); canvas.toBlob(png => { const a = document.createElement('a'); a.href = URL.createObjectURL(png); a.download = `pulsequeue-${ticket.id.slice(0, 8)}.png`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000) }, 'image/png'); URL.revokeObjectURL(url) }; image.src = url
    } catch { setMessage('控えを作成できませんでした。') }
  }

  return <div className="app-shell">
    <header className="topbar"><a href="/" className="brand" aria-label="PulseQueue ホーム"><span className="brand-symbol"><span /><span /><span /></span><span>pulse<span className="brand-queue">queue</span></span><span className="brand-beta">EVENTS</span></a><nav className="desktop-nav"><a className="nav-current" href="#event">イベント</a><a href="#how">使い方</a><a href="#share">共有する</a></nav><div className="top-actions"><span className={`connection ${online ? 'is-online' : ''}`}><span className="tiny-dot" />{online ? 'LIVE' : '接続中'}</span><button className="avatar-button" onClick={() => activeTicket ? document.getElementById('my-ticket')?.scrollIntoView({ behavior: 'smooth' }) : startReserve()} aria-label="マイチケットへ"><Ticket size={17} /></button><button className="mobile-menu icon-button" aria-label="メニュー"><Menu size={19} /></button></div></header>

    <main>
      <section className="hero" id="event"><div className="hero-copy"><div className="hero-kicker"><span className="kicker-line" />YOUR DAY, YOUR WAY</div><h1>待ち時間も、<br /><span>たのしみの一部。</span></h1><p>順番が来たらお知らせ。列を離れて、<br className="desktop-break" />今日のイベントをもっと自由に。</p><a className="hero-link" href="#event-details">イベントを見てみる <ArrowDownToLine size={16} className="down-arrow" /></a><div className="hero-social"><div className="avatar-stack"><i>m</i><i>h</i><i>r</i><i>+</i></div><span>まちのみんなが参加中</span><span className="social-spark"><Sparkles size={14} /></span></div></div><div className="hero-visual"><div className="hero-circle circle-back" /><div className="hero-circle circle-front" /><div className="hero-sun" /><div className="hero-orbit orbit-one" /><div className="hero-orbit orbit-two" /><div className="hero-person"><div className="person-hair" /><div className="person-head" /><div className="person-body" /><div className="person-leg leg-left" /><div className="person-leg leg-right" /><div className="person-bag" /></div><div className="floating-note note-one"><span className="note-icon note-green"><Music2 size={16} /></span><span><b>Live music</b><small>はじまるよ</small></span><span className="note-wave">〰</span></div><div className="floating-note note-two"><span className="note-icon note-peach"><Heart size={15} /></span><span><b>いい午後に</b><small>なりそう。</small></span></div><div className="visual-stamp">TAKE<br />IT<br />EASY<span>✳</span></div><div className="ground-leaf leaf-a" /><div className="ground-leaf leaf-b" /></div></section>

      <section className="event-overview" id="event-details"><div className="section-heading"><div><div className="eyebrow"><span className="tiny-dot green" />UP NEXT · THIS SUNDAY</div><h2>今日、行きたい場所。</h2></div><button className="text-button" onClick={() => setModal('share')}>イベントを共有 <ArrowUpRight size={16} /></button></div>
        <div className="event-grid"><article className="event-card"><div className="event-cover"><div className="cover-scribble">good<br />day<span>♪</span></div><div className="cover-sky"><div className="cover-cloud cloud-a" /><div className="cover-cloud cloud-b" /><div className="cover-sun" /><div className="cover-hill hill-a" /><div className="cover-hill hill-b" /><div className="cover-tent tent-a" /><div className="cover-tent tent-b" /><div className="cover-people"><i /><i /><i /></div><div className="cover-flower flower-a">✿</div><div className="cover-flower flower-b">✿</div></div><span className="cover-tag"><Music2 size={14} />MARKET & MUSIC</span></div><div className="event-card-body"><div className="event-title-row"><div><div className="event-mini-label">SUNDAY MARKET</div><h3>{event?.title || 'Sunday Market · まちの小さな音楽祭'}</h3></div><button className="round-share" onClick={() => setModal('share')} aria-label="共有"><Share2 size={17} /></button></div><p className="event-description">{event?.description || '街の音とコーヒーを楽しむ、日曜限定のマーケット。'}</p><div className="event-meta"><span><CalendarDays size={16} />{formatDate(event?.event_date)}</span><span><Clock3 size={16} />{event?.starts_at || '14:00'} — {event?.ends_at || '18:30'}</span><span><MapPin size={16} />{event?.venue || '青山コミュニティホール'}</span></div><div className="event-card-actions"><button className="button-dark" onClick={() => activeTicket ? document.getElementById('my-ticket')?.scrollIntoView({ behavior: 'smooth' }) : startReserve()}>{activeTicket ? '整理券を確認する' : '整理券を受け取る'}<ArrowRight size={16} /></button><button className="calendar-button" onClick={saveCalendar}><CalendarDays size={16} />カレンダーに追加</button></div></div></article>

        <aside className="right-column"><div className="queue-card"><div className="queue-top"><div><div className="queue-overline"><Radio size={14} />LIVE QUEUE</div><h3>いまの待ち状況</h3></div><span className={`live-chip ${online ? '' : 'live-offline'}`}><i />{online ? 'リアルタイム' : '再接続中'}</span></div><div className="queue-progress-head"><span>入場枠</span><b><strong>{event?.remaining ?? '—'}</strong> / {event?.capacity ?? '—'} <small>枠 残り</small></b></div><div className="progress-track"><span style={{ width: `${progress}%` }} /></div><div className="progress-labels"><span>いま {event?.confirmed ?? '—'} 人が参加予定</span><span>{progress}%</span></div><div className="queue-stats"><div><div className="stat-icon stat-entry"><CheckCircle2 size={16} /></div><div><strong>{event?.confirmed ?? '—'}<small>人</small></strong><span>参加予定</span></div></div><div><div className="stat-icon stat-wait"><Users size={16} /></div><div><strong>{event?.waitlist_count ?? '—'}<small>人</small></strong><span>キャンセル待ち</span></div></div></div><div className="queue-foot"><span className="pulse-live"><i /><i /><i /></span>状況は自動で更新されます</div></div>

        <div className="ticket-card" id="my-ticket"><div className="ticket-card-header"><div><div className="eyebrow">YOUR LITTLE PASS</div><h3>あなたの整理券</h3></div><span className="ticket-heading-icon"><Ticket size={17} /></span></div>{activeTicket ? <><TicketArtwork ticket={ticket} event={event} compact /><div className="my-ticket-status"><span className={`status-label ${ticket.status}`}><span className="tiny-dot" />{ticket.status === 'confirmed' ? '入場できます' : `キャンセル待ち · ${ticket.queue_position || 1}番目`}</span><button className="subtle-button" onClick={() => setModal('manage')}>管理 <ChevronDown size={14} /></button></div><div className="ticket-quick-actions"><button onClick={() => offlineCopy('png')}><ArrowDownToLine size={15} />控えを保存</button><button onClick={createHandoff} disabled={busy}><Share2 size={15} />端末に引き継ぐ</button></div></> : <div className="no-ticket"><div className="no-ticket-icon"><Ticket size={20} /></div><b>まだ整理券がありません</b><span>ワンタップで参加枠を確保。満席でも<br />キャンセル待ちに自動で登録されます。</span><button onClick={startReserve}>整理券を受け取る <ArrowRight size={15} /></button></div>}</div>
        </aside></div></section>

      <section className="how-section" id="how"><div className="how-heading"><div className="eyebrow">EASY DOES IT</div><h2>参加まで、かんたん3ステップ。</h2><p>列に並ぶかわりに、好きな時間を過ごそう。</p></div><div className="steps"><article><span className="step-number">01</span><div className="step-icon step-one"><Ticket size={20} /></div><h3>整理券を受け取る</h3><p>名前を入力してボタンを押すだけ。空きがあればすぐ確定。</p></article><span className="step-connector">························· <ArrowRight size={16} /></span><article><span className="step-number">02</span><div className="step-icon step-two"><Coffee size={20} /></div><h3>好きな場所で待つ</h3><p>列を離れても大丈夫。状況は画面でいつでも確認できます。</p></article><span className="step-connector">························· <ArrowRight size={16} /></span><article><span className="step-number">03</span><div className="step-icon step-three"><Bell size={20} /></div><h3>順番が来たら入場</h3><p>整理券の画面を受付で見せて、イベントを楽しもう。</p></article></div></section>

      <section className="share-banner" id="share"><div className="share-doodle"><div className="doodle-circle"><Share2 size={24} /></div><span>✳</span><span>↗</span><i /></div><div className="share-copy"><div className="eyebrow">GOOD THINGS ARE BETTER TOGETHER</div><h2>誰かと一緒なら、<br className="mobile-only" />もっとたのしい。</h2><p>友だちにイベントをシェアして、一緒に出かけよう。</p></div><div className="share-actions"><button className="line-button" onClick={shareLine}><span className="line-glyph">L</span>LINEで共有 <ArrowUpRight size={15} /></button><button className="discord-button" onClick={shareTicket}><Share2 size={15} />Discordなどで共有 <ArrowUpRight size={15} /></button></div></section>

      <footer className="footer"><a href="/" className="brand footer-brand"><span className="brand-symbol"><span /><span /><span /></span><span>pulse<span className="brand-queue">queue</span></span></a><span>並ぶ時間を、いい時間に。 © PulseQueue 2026</span><a href="#event">ページの上へ ↑</a></footer>
    </main>

    {message && <div className="toast" role="status"><Check size={16} />{message}<button onClick={() => setMessage('')} aria-label="閉じる"><X size={15} /></button></div>}

    {modal === 'reserve' && <Modal title={reserveStep === 1 ? '整理券を受け取る' : 'この内容で参加する'} description={reserveStep === 1 ? 'お名前を入れて、今日のおでかけを予約しよう。' : '内容を確認して、整理券を発行します。'} onClose={closeModal}><div className="reserve-stepper"><span className="step-active">01 <i />参加者</span><b /><span className={reserveStep === 2 ? 'step-active' : ''}>02 <i />確認</span><b /><span>03 <i />完了</span></div><div className="reserve-event-mini"><span className="reserve-icon"><Music2 size={18} /></span><span><b>{event?.title || 'Sunday Market · まちの小さな音楽祭'}</b><small>{formatDate(event?.event_date)} · {event?.starts_at || '14:00'} スタート</small></span></div>{reserveStep === 1 ? <><label className="form-label" htmlFor="holder-name">お名前 <span>任意</span></label><input id="holder-name" className="text-input" autoFocus maxLength={40} placeholder="例：あおい" value={name} onChange={e => setName(e.target.value)} /><div className="reserve-hint"><Info size={15} />{event?.remaining > 0 ? `いまなら ${event.remaining} 枠あります。` : '現在満席です。キャンセル待ちに登録します。'}</div><button className="modal-primary" onClick={() => setReserveStep(2)}>内容を確認する<ArrowRight size={16} /></button></> : <><div className="review-ticket"><div><span>お名前</span><b>{name.trim() || 'ゲスト'}</b></div><div><span>参加方法</span><b>{event?.remaining > 0 ? '入場整理券' : 'キャンセル待ち'}</b></div><div><span>イベント日時</span><b>{formatDate(event?.event_date)} · {event?.starts_at || '14:00'}</b></div></div>{message && <p className="form-error">{message}</p>}<div className="confirm-buttons"><button className="modal-secondary" onClick={() => setReserveStep(1)}>戻る</button><button className="modal-primary review-submit" disabled={busy} onClick={createTicket}>{busy ? '登録しています…' : '整理券を受け取る'}<ArrowRight size={16} /></button></div></>}<p className="privacy-note"><ShieldCheck size={14} />この端末に整理券を保存します。アカウント登録は不要です。</p></Modal>}

    {modal === 'manage' && <Modal title="整理券を管理" description="必要な操作を選んでください。" onClose={closeModal}><div className="manage-list"><button onClick={() => offlineCopy('svg')}><span className="manage-icon"><ArrowDownToLine size={17} /></span><span><b>SVG控えを保存</b><small>印刷にも使えるベクター形式</small></span><ArrowRight size={15} /></button><button onClick={() => offlineCopy('png')}><span className="manage-icon"><ArrowDownToLine size={17} /></span><span><b>PNG控えを保存</b><small>スマートフォンの写真に保存</small></span><ArrowRight size={15} /></button>{ticket?.status === 'waitlisted' && <button onClick={enableNotifications}><span className="manage-icon"><Bell size={17} /></span><span><b>順番をブラウザ通知</b><small>通知を許可すると順番が来た時にお知らせ</small></span><ArrowRight size={15} /></button>}<button onClick={createHandoff}><span className="manage-icon"><Share2 size={17} /></span><span><b>別の端末に引き継ぐ</b><small>5分間だけ使えるワンタイムQR</small></span><ArrowRight size={15} /></button><button className="manage-cancel" onClick={() => setModal('cancel')}><span className="manage-icon"><X size={17} /></span><span><b>整理券をキャンセル</b><small>次の方に順番が繰り上がります</small></span><ArrowRight size={15} /></button></div></Modal>}

    {modal === 'cancel' && <Modal title="キャンセルしますか？" description="キャンセルすると、この整理券は使えなくなります。次の方がいる場合は、自動で順番が繰り上がります。" onClose={() => setModal('manage')}><div className="confirm-buttons"><button className="modal-secondary" onClick={() => setModal('manage')}>戻る</button><button className="modal-danger" onClick={cancelTicket} disabled={busy}>{busy ? '処理中…' : 'キャンセルする'}</button></div></Modal>}

    {modal === 'handoff' && handoffData && <Modal title="別の端末に引き継ぐ" description="新しい端末でQRを読み取ってください。このQRは1回だけ使え、5分で期限切れになります。" onClose={closeModal}><div className="handoff-qr"><HandoffQr token={handoffData.token} /></div><div className="expiry-note"><Clock3 size={15} />あと5分間有効 · 使用すると無効になります</div><button className="modal-secondary full-button" onClick={() => { const url = `${window.location.origin}/?claim=${handoffData.token}`; navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1800) }}><Copy size={15} />{copied ? 'リンクをコピーしました' : '引き継ぎリンクをコピー'}</button></Modal>}

    {modal === 'claim' && <Modal title="整理券を引き継ぐ" description="この端末で整理券を受け取ります。お名前は引き継ぎ後に表示されます。" onClose={closeModal}><label className="form-label" htmlFor="claim-name">お名前 <span>任意</span></label><input id="claim-name" className="text-input" autoFocus maxLength={40} placeholder="例：あおい" value={name} onChange={e => setName(e.target.value)} />{message && <p className="form-error">{message}</p>}<button className="modal-primary" disabled={busy} onClick={claimTicket}>{busy ? '引き継いでいます…' : 'この端末で受け取る'}<ArrowRight size={16} /></button><p className="privacy-note"><ShieldCheck size={14} />引き継ぎが完了すると、元の端末の整理券は無効になります。</p></Modal>}

    {modal === 'share' && <Modal title="イベントをシェア" description="一緒に行きたい人に、イベントの予定を送ろう。" onClose={closeModal}><div className="share-modal-actions"><button onClick={shareLine}><span className="share-action-icon share-line">L</span><span><b>LINEで送る</b><small>トークにイベントリンクを共有</small></span><ExternalLink size={16} /></button><button onClick={shareTicket}><span className="share-action-icon share-native"><Share2 size={17} /></span><span><b>Discordなどで共有</b><small>共有メニューからアプリを選択</small></span><ArrowRight size={16} /></button><button onClick={saveCalendar}><span className="share-action-icon share-cal"><CalendarDays size={17} /></span><span><b>カレンダーに追加</b><small>ICS形式で予定を保存</small></span><ArrowDownToLine size={16} /></button></div></Modal>}
  </div>
}

function Coffee({ size = 20 }) { return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 9h13v7a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V9Zm13 2h2a2 2 0 0 1 0 4h-2M7 3v3m4-3v3m4-3v3" /></svg> }

export default App
