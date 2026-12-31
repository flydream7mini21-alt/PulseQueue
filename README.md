# PulseQueue

スマートフォンでイベント整理券・キャンセル待ちを扱うアプリです。フロントエンドとバックエンドを独立したTypeScriptワークスペースに分け、開発時は連携して、本番時はHonoが画面とAPIを同じポートから配信します。

## 構成

| フォルダ | 技術 | 担当 |
| --- | --- | --- |
| `frontend/` | React、Vite、TypeScript、Tailwind CSS、daisyUI、vite-plugin-pwa | スマホ対応画面、PWA、オフライン控え |
| `backend-node/` | Node.js、Hono、TypeScript、SQLite（better-sqlite3） | REST API、SSE、整理券状態、署名付き引き継ぎQR |

現行アプリの画面入口は `frontend/index.html`、画面コードは `frontend/src/` です。以前のジョブ管理画面とそのVite設定は `legacy-job-prototype/` にまとめて保存しています。旧Python APIは `backend/app/`、起動スクリプトは `server.py` に残しています。現在の統合アプリは `frontend/` と `backend-node/` です。

## 起動

Node.js 22.12+ が必要です。PowerShellでプロジェクトフォルダを開き、初回だけ依存関係を準備します。

```powershell
npm install
```

### 開発モード

フロントとAPIを1コマンドで起動します。

```powershell
npm run dev
```

- 画面: <http://localhost:5173>
- API: <http://localhost:8000>
- 終了: `Ctrl+C`

個別に起動する場合は `npm run dev:web` と `npm run dev:api` をそれぞれのターミナルで実行します。

### 本番ビルドと統合起動

```powershell
npm run build
npm start
```python server.py

Honoが `frontend/dist` を配信します。通常は <http://localhost:8000> を開きます。ポートは `PORT` 環境変数で変更できます。

## 機能

- 3段階の整理券申請。定員に達した場合はキャンセル待ちに登録
- SSEで枠と待機人数を更新し、切断時は指数バックオフ付きポーリングへ切替。ETagで未変更レスポンスを軽量化
- SSEの接続状態、再接続中の試行回数、オフライン状態を表示
- 待機順と「約8分 × 待機位置」の体感待ち時間を目安表示。実際のキャンセル状況で変動
- キャンセル時に待機列の先頭を自動で繰り上げ
- HMAC署名、5分期限、1回限りのQR端末引き継ぎ
- Ed25519署名付き整理券QR。公開鍵を端末に保存し、署名とイベント期限をオフライン確認
- 整理券控えをQR付きSVGまたはPNGで保存
- 券面の縮小／通常サイズ、高コントラスト／標準表示を切替。設定は控え出力にも反映
- PWAの画面キャッシュと、最後に取得したイベント・整理券の端末保存
- LINE共有、OS共有メニュー（Discordなど）、ICSカレンダー登録

一度取得した整理券とイベント情報は端末にキャッシュし、電波がないときも控えを画面に表示します。整理券の新規取得、キャンセル、引き継ぎの確定には通信が必要です。ブラウザ通知はアプリのページが動作している間に届きます。

オフラインQR確認は署名とイベント終了時刻を検証します。オフライン中は、直前に行われたキャンセルや引き継ぎ状態を取得できません。公開鍵は初回オンライン利用時に端末へ保存されます。

## API

| Method | Path | 内容 |
| --- | --- | --- |
| GET | `/api/health` | ヘルスチェック |
| GET | `/api/pass-public-key` | オフライン署名確認用Ed25519公開鍵 |
| GET | `/api/event` | イベント、残り枠、待機人数 |
| GET | `/api/stream` | SSE枠状況更新 |
| POST | `/api/tickets` | 整理券取得。`Idempotency-Key` 対応 |
| GET | `/api/tickets/{id}` | 整理券の状態・待機位置 |
| DELETE | `/api/tickets/{id}` | キャンセル・待機列繰り上げ |
| POST | `/api/handoffs` | 署名付き引き継ぎトークン作成 |
| POST | `/api/handoffs/claim` | トークンを1回限りで使用 |

## 設定と運用

- 初回起動時にイベントとデモ参加者を `backend-node/data/pulsequeue.sqlite3` に作ります。
- デモイベントの定員や会場は `backend-node/src/index.ts` の `sampleEvent` で変更できます。
- 本番では `PULSEQUEUE_SECRET` に十分長い秘密値を設定してください。HTTPS、アクセス制御、通知配信も本番要件に合わせて追加します。
- SQLiteは単一Nodeプロセス向けの構成です。複数インスタンスで運用する場合は共有DBとイベント配信の仕組みが別途必要です。

## Updated queue experience

The home screen uses one state-driven ticket card for availability, a personal ticket, waiting position, and call status. On phones the personal ticket moves above event details and a bottom action stays available. The three-step guide is available from the header. The event sharing actions remain separate from ticket handoff.

The staff console is served at `/staff`. Set `PULSEQUEUE_STAFF_KEY` in the server environment before using it; the staff API rejects requests when this value is unset. The browser keeps the entered key in `sessionStorage` for the current tab session.

```powershell
$env:PULSEQUEUE_STAFF_KEY = "replace-with-a-long-random-value"
npm start
```

Staff API routes:

- `GET /api/staff/queue` lists waiting and called tickets.
- `POST /api/staff/check-in/{id}` records entry for a called ticket.
- `POST /api/tickets/{id}/defer` moves a waiting ticket back by one place.

When a confirmed ticket is cancelled, the first waiting ticket is promoted and marked as called. Called tickets cannot be handed off or cancelled; staff can mark them checked in from `/staff`.

## Page URLs

- `/events` - event details and ticket entry point
- `/queue` - live availability, personal ticket, QR, and wait position
- `/how` - three-step usage guide
- `/share` - LINE, Discord/native share, and calendar export
- `/staff` - staff check-in console

The root URL opens the event page. Desktop uses the header links; mobile uses the four-item bottom navigation.
