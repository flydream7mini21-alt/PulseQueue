import { ArrowRight, Bell, QrCode, Ticket } from 'lucide-react'
import type { RoutePath } from '../types/pulsequeue'

type HowPageProps = {
  onNavigate: (to: RoutePath) => void
  onStartReserve: () => void
  onEnableNotifications: () => void
}

export function HowPage({ onNavigate, onStartReserve, onEnableNotifications }: HowPageProps) {
  return (
    <section className="how-section" id="how">
      <div className="how-heading">
        <div className="eyebrow">HOW IT WORKS</div>
        <h2>3ステップで、列から自由になる。</h2>
        <p>整理券の受け取りから入場・端末引き継ぎまで、ブラウザだけで完結します。</p>
      </div>

      <div className="steps">
        <article>
          <span className="step-number">01</span>
          <div className="step-icon step-one">
            <Ticket size={20} />
          </div>
          <h3>整理券を受け取る</h3>
          <p>イベント画面から人数や種別を選んで番号を発行します。</p>
        </article>
        <div className="step-connector">···▶</div>
        <article>
          <span className="step-number">02</span>
          <div className="step-icon step-two">
            <Bell size={20} />
          </div>
          <h3>順番まで自由に過ごす</h3>
          <p>リアルタイムの進行状況を確認しながら、通知オンで呼び出しを待てます。</p>
        </article>
        <div className="step-connector">···▶</div>
        <article>
          <span className="step-number">03</span>
          <div className="step-icon step-three">
            <QrCode size={20} />
          </div>
          <h3>QRで提示・引き継ぎ</h3>
          <p>受付での提示やオフライン控えの保存、別端末へのワンタイム引き継ぎに対応します。</p>
        </article>
      </div>

      <div className="event-card-actions" style={{ justifyContent: 'center', marginTop: 32 }}>
        <button className="button-dark btn" onClick={onStartReserve}>
          整理券を受け取る <ArrowRight size={16} />
        </button>
        <button className="calendar-button" onClick={onEnableNotifications}>
          <Bell size={16} />
          通知を有効にする
        </button>
        <button className="text-button" onClick={() => onNavigate('/queue')}>
          整理券画面へ
        </button>
      </div>
    </section>
  )
}