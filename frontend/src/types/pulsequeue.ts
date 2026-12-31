export type RoutePath = '/events' | '/queue' | '/how' | '/share'

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'offline'

export type TicketStatus =
  | 'confirmed'
  | 'waitlisted'
  | 'called'
  | 'checked_in'
  | 'expired'
  | 'cancelled'
  | 'transferred'

export type EventData = {
  id: number
  title: string
  venue: string
  event_date: string
  starts_at: string
  ends_at: string
  description: string
  capacity: number
  confirmed: number
  waitlist_count: number
  remaining: number
}

export type TicketData = {
  id: string
  holder: string
  status: TicketStatus
  party_size?: number
  reservation_type?: 'general' | 'priority'
  recovery_code?: string | null
  deferred_count?: number
  expires_at?: number | null
  called_at?: number | null
  checked_in_at?: number | null
  queue_number: number
  queue_position: number | null
  estimated_wait_minutes: number | null
  created_at: number
  signed_pass: string
}