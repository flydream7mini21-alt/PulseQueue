import { ArrowRight, Plus, QrCode, Radio, RefreshCw, Share2, Ticket, Trash2 } from 'lucide-react'
import type { ConnectionState, EventData, RoutePath, TicketData } from '../types/pulsequeue'

type QueuePageProps = {
  event: EventData | null
  tickets: TicketData[]
  ticket: TicketData | null
  activeTicket: boolean
  progress: number
  connectionState: ConnectionState
  busy: boolean
  onNavigate: (to: RoutePath) => void
  onSelectTicket: (ticketId: string) => void
  onStartReserve: () => void
  onOpenRecover: () => void
  onOpenVerify: () => void
  onCreateHandoff: () => void
  onShareReadOnly: () => void
  onDeferTicket: () => void
  onOpenCancelConfirm: () => void
}

export function QueuePage({
  event,
  tickets,
  ticket,
  activeTicket,
  progress,
  connectionState,
  busy,
  onNavigate,
  onSelectTicket,
  onStartReserve,
  onOpenRecover,
  onOpenVerify,
  onCreateHandoff,
  onShareReadOnly,
  onDeferTicket,
  onOpenCancelConfirm,
}: QueuePageProps) {
  const chipLabel =
    connectionState === 'live'
      ? 'LIVE'
      : connectionState === 'offline'
        ? 'OFFLINE'
        : connectionState === 'connecting'
          ? 'STARTING'
          : 'RECONNECTING'

  return (
    <section className="event-overview" id="my-ticket">
      <div className="section-heading">
        <div>
          <div className="eyebrow">
            <span className="tiny-dot green" />
            MY TICKETS & LIVE QUEUE
          </div>
          <h2>整理券一覧・追加</h2>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <button className="button-dark btn" onClick={onStartReserve} disabled={busy}>
            <Plus size={16} />
            新規追加
          </button>
          <button className="text-button" onClick={() => onNavigate('/events')}>
            イベントへ戻る <ArrowRight size={16} />
          </button>
        </div>
      </div>

      <div className="event-grid">
        {/* 左側：所持している整理券の一覧 */}
        <section className="state-card" aria-label="所持整理券一覧">
          <div className="state-card-head">
            <div>
              <div className="queue-overline">
                <Ticket size={14} />
                TICKET LIST ({tickets.length})
              </div>
              <h3>この端末の整理券一覧</h3>
            </div>
            <button className="text-button" onClick={onOpenRecover} disabled={busy}>
              コード復元
            </button>
          </div>

          {tickets.length === 0 ? (
            <div className="no-ticket">
              <div className="no-ticket-icon">
                <Ticket size={18} />
              </div>
              <b>まだ整理券がありません</b>
              <span>右上の「新規追加」から何枚でも発行できます。</span>
              <button onClick={onStartReserve} disabled={busy}>
                最初の整理券を受け取る
              </button>
            </div>
          ) : (
            <div className="manage-list" style={{ marginTop: 14 }}>
              {tickets.map(item => {
                const isSelected = ticket?.id === item.id
                const spotLabel =
                  item.status === 'waitlisted'
                    ? `WAIT ${String(item.queue_position || 1).padStart(2, '0')}`
                    : `NO. ${String(item.queue_number).padStart(2, '0')}`
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectTicket(item.id)}
                    style={
                      isSelected
                        ? { borderColor: '#345844', background: '#f2f6ef' }
                        : undefined
                    }
                  >
                    <span className="manage-icon">
                      <Ticket size={15} />
                    </span>
                    <span>
                      <b>
                        {spotLabel} · {item.holder || 'Guest'}
                      </b>
                      <small>
                        {item.status} / {item.party_size || 1}名 / {item.id.slice(0, 8).toUpperCase()}
                      </small>
                    </span>
                    <span>{isSelected ? '選択中' : '表示'}</span>
                  </button>
                )
              })}
            </div>
          )}
        </section>

        {/* 右側：選択中チケットの詳細操作 / 空き状況 */}
        <aside className={`right-column ${activeTicket ? 'has-ticket' : ''}`}>
          <section className={`state-card ${ticket?.status === 'called' ? 'state-called' : ''}`} aria-live="polite">
            <div className="state-card-head">
              <div>
                <div className="queue-overline">
                  <Radio size={14} />
                  LIVE QUEUE
                </div>
                <h3>
                  {activeTicket
                    ? ticket?.status === 'called'
                      ? 'Your turn'
                      : ticket?.status === 'waitlisted'
                        ? 'Your place in line'
                        : 'Selected ticket'
                    : 'Live availability'}
                </h3>
              </div>
              <span
                className={`live-chip ${
                  connectionState === 'live'
                    ? ''
                    : connectionState === 'offline'
                      ? 'live-offline'
                      : 'live-reconnecting'
                }`}
              >
                <i />
                {chipLabel}
              </span>
            </div>

            {!activeTicket ? (
              <>
                <div className="state-capacity">
                  <strong>{event?.remaining ?? '--'}</strong>
                  <span> / {event?.capacity ?? '--'} spots left</span>
                </div>
                <div className="progress-track">
                  <span style={{ width: `${progress}%` }} />
                </div>
                <div className="queue-stats">
                  <div>
                    <span className="stat-icon stat-entry">
                      <Ticket size={15} />
                    </span>
                    <div>
                      <strong>{event?.confirmed ?? 0}</strong>
                      <span>確定済み</span>
                    </div>
                  </div>
                  <div>
                    <span className="stat-icon stat-wait">
                      <RefreshCw size={15} />
                    </span>
                    <div>
                      <strong>{event?.waitlist_count ?? 0}</strong>
                      <span>キャンセル待ち</span>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <div className="ticket-card">
                <div className="ticket-art">
                  <div className="ticket-art-top">
                    <span>PULSEQUEUE</span>
                    <span className="ticket-art-date">{event?.event_date || ''}</span>
                  </div>
                  <div className="ticket-art-title">{ticket?.holder || 'Guest'}</div>
                  <div className="ticket-art-sub">{event?.title || 'Sunday Market'}</div>
                  <div className="ticket-art-perf">
                    <div>
                      <span>YOUR SPOT</span>
                      <strong>
                        {ticket?.status === 'waitlisted'
                          ? `WAIT ${String(ticket.queue_position || 1).padStart(2, '0')}`
                          : `NO. ${String(ticket?.queue_number || 0).padStart(2, '0')}`}
                      </strong>
                    </div>
                    <div className="ticket-art-state">
                      <span className={`tiny-dot ${ticket?.status === 'waitlisted' ? 'gold' : 'green'}`} />
                      {ticket?.status}
                    </div>
                  </div>
                </div>

                <div className="ticket-quick-actions">
                  <button onClick={onCreateHandoff} disabled={busy}>
                    <QrCode size={15} />
                    端末引き継ぎ
                  </button>
                  <button onClick={onShareReadOnly} disabled={busy}>
                    <Share2 size={15} />
                    閲覧リンク共有
                  </button>
                  <button onClick={onOpenVerify} disabled={busy}>
                    署名を確認
                  </button>
                  {ticket && ['waitlisted', 'called'].includes(ticket.status) && (
                    <button onClick={onDeferTicket} disabled={busy}>
                      順番を1つ後ろへ
                    </button>
                  )}
                  <button className="manage-cancel" onClick={onOpenCancelConfirm} disabled={busy}>
                    <Trash2 size={15} />
                    キャンセル
                  </button>
                </div>
              </div>
            )}
          </section>
        </aside>
      </div>
    </section>
  )
}