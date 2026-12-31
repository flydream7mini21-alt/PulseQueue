import { ArrowRight, CalendarDays, Check, Copy, Share2 } from 'lucide-react'
import type { EventData, RoutePath } from '../types/pulsequeue'

type SharePageProps = {
  event: EventData | null
  copied: boolean
  formatDate: (value?: string) => string
  onNavigate: (to: RoutePath) => void
  onShareNative: () => void
  onShareLine: () => void
  onSaveCalendar: () => void
  onOpenShareModal: () => void
}

export function SharePage({
  event,
  copied,
  formatDate,
  onNavigate,
  onShareNative,
  onShareLine,
  onSaveCalendar,
  onOpenShareModal,
}: SharePageProps) {
  return (
    <section className="event-overview" id="share">
      <div className="section-heading">
        <div>
          <div className="eyebrow">
            <span className="tiny-dot green" />
            SHARE & CALENDAR
          </div>
          <h2>同行者への共有・予定保存</h2>
        </div>
        <button className="text-button" onClick={() => onNavigate('/events')}>
          イベントへ戻る <ArrowRight size={16} />
        </button>
      </div>

      <div className="share-banner" style={{ marginLeft: 0, marginRight: 0 }}>
        <div className="share-doodle">
          <div className="doodle-circle">
            <Share2 size={20} />
          </div>
          <span>♪</span>
          <span>✦</span>
          <i />
        </div>
        <div className="share-copy">
          <div className="eyebrow">INVITE FRIENDS</div>
          <h2>{event?.title || 'Sunday Market · まちの小さな音楽祭'}</h2>
          <p>
            {formatDate(event?.event_date)} {event?.starts_at || '14:00'} — {event?.ends_at || '18:30'} ／{' '}
            {event?.venue || '青山コミュニティホール'}
          </p>
        </div>
        <div className="share-actions">
          <button className="line-button" onClick={onShareLine}>
            <span className="line-glyph">L</span>
            LINEで送る
          </button>
          <button className="discord-button" onClick={onShareNative}>
            {copied ? <Check size={15} /> : <Copy size={15} />}
            {copied ? 'コピーしました' : 'リンクを共有・コピー'}
          </button>
          <button className="discord-button" onClick={onSaveCalendar}>
            <CalendarDays size={15} />
            ICSカレンダー保存
          </button>
          <button className="button-dark btn" onClick={onOpenShareModal}>
            共有メニューを開く <ArrowRight size={15} />
          </button>
        </div>
      </div>
    </section>
  )
}