/**
 * Pure, framework-free helpers for Stage 4 SystemIntelligencePanel & ActivityFeed.
 * Kept in a `.ts` module (zero JSX/Vite imports) so Node's native test runner
 * executes real unit assertions directly.
 */

import type {
  NotificationItem,
  NotificationSeverity,
  TaskLifecycleState,
  Turn,
} from '../../store'
import type { VoiceSessionSnapshot } from '../../lib/voice-session-controller'

export type ActivityEventItem = {
  id: string
  timestamp: number
  source: string
  severity: NotificationSeverity
  title: string
  message: string
  status?: TaskLifecycleState
  verified?: boolean
  /** True for canonical notifications originating outside trusted user commands. */
  untrusted: boolean
  read: boolean
  notificationId?: string
}

export type ActivitySeverityFilter = 'all' | NotificationSeverity

/** Formats seconds into a concise uptime string (`1d 2h 3m`, `1h 2m`, or `1m 35s`). */
export function formatUptime(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec < 0) return '—'
  const total = Math.floor(sec)
  const d = Math.floor(total / 86400)
  const h = Math.floor((total % 86400) / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (d > 0) return `${d}d ${h}h ${m}m`
  if (h > 0) return `${h}h ${m}m`
  return `${m}m ${s}s`
}

export function formatClock(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return '—'
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

/** Returns strictly honest active tasks from canonical turns. */
export function deriveActiveTasks(turns: Turn[]): Turn[] {
  return turns.filter(
    (item) =>
      item.status === 'requested' || item.status === 'accepted' || item.status === 'running',
  )
}

/** Derives microphone status & signal strictly from VoiceSessionSnapshot (never orb animation). */
export function deriveMicIntel(snap?: VoiceSessionSnapshot, rawLevel = 0) {
  const state = snap?.state ?? 'IDLE'
  const live = Boolean(snap?.sessionActive && snap?.mic.active && !snap?.manualStopLatch)
  const signal = live ? Math.min(1, Math.max(0, rawLevel)) : 0
  const deviceLabel = snap?.mic.label ? snap.mic.label.replace(/^Default\s*-\s*/i, '') : null
  return { state, live, signal, deviceLabel }
}

function severityForTaskStatus(status?: TaskLifecycleState): NotificationSeverity {
  if (status === 'failed' || status === 'timed_out') return 'error'
  if (status === 'cancelled') return 'warning'
  if (status === 'verified') return 'success'
  return 'info'
}

/**
 * Merges Stage 1 canonical `notifications` with task lifecycle events derived
 * from canonical `turns`.
 *
 * Guarantees:
 *   - No duplicate event store.
 *   - Stable deterministic IDs; deduplicates automatically.
 *   - Explicitly distinguishes `completed` from `verified` (never inflates).
 *   - Preserves `untrusted: true` on all external/system notifications.
 */
export function buildActivityEvents(
  turns: Turn[],
  notifications: NotificationItem[],
  taskStateLabels?: Record<TaskLifecycleState, string>,
): ActivityEventItem[] {
  const fallbackLabels: Record<TaskLifecycleState, string> = taskStateLabels ?? {
    requested: 'requested',
    accepted: 'accepted',
    running: 'running',
    completed: 'completed',
    verified: 'verified',
    failed: 'failed',
    cancelled: 'cancelled',
    timed_out: 'timed_out',
  }

  const seen = new Set<string>()
  const out: ActivityEventItem[] = []

  for (const n of notifications) {
    if (!n.id || seen.has(n.id)) continue
    seen.add(n.id)
    out.push({
      id: n.id,
      timestamp: n.timestamp ?? 0,
      source: n.source || 'notification',
      severity: n.severity,
      title: n.title,
      message: n.message,
      untrusted: true,
      read: Boolean(n.read),
      notificationId: n.id,
    })
  }

  for (const turn of turns) {
    if (!turn.status) continue
    const isAssistant = turn.role === 'jarvis'
    const isTerminal =
      turn.status === 'completed' ||
      turn.status === 'verified' ||
      turn.status === 'failed' ||
      turn.status === 'cancelled' ||
      turn.status === 'timed_out'
    if (
      !isAssistant &&
      turn.status !== 'requested' &&
      turn.status !== 'accepted' &&
      turn.status !== 'running' &&
      !isTerminal
    ) {
      continue
    }

    const baseId = `turn-ev:${turn.id}:${turn.status}`
    if (seen.has(baseId)) continue
    seen.add(baseId)

    const effectiveVerified = Boolean(turn.verified)
    const effectiveStatus: TaskLifecycleState =
      turn.status === 'verified' && !effectiveVerified ? 'completed' : turn.status
    const snippet = (turn.content ?? turn.text ?? turn.rawTranscript ?? '').trim()
    const toolSuffix = turn.tools && turn.tools.length > 0 ? ` [${turn.tools.join(', ')}]` : ''
    const message = turn.error
      ? turn.error
      : `${snippet.length > 120 ? `${snippet.slice(0, 120)}…` : snippet}${toolSuffix}`

    out.push({
      id: baseId,
      timestamp: turn.timestamp ?? 0,
      source: turn.source || (isAssistant ? 'task' : 'user'),
      severity: severityForTaskStatus(effectiveStatus),
      title: fallbackLabels[effectiveStatus] ?? effectiveStatus,
      message: message || '—',
      status: effectiveStatus,
      verified: effectiveVerified,
      untrusted: false,
      read: true,
    })
  }

  out.sort((a, b) => b.timestamp - a.timestamp)
  return out
}

/** Filters activity events by severity and source. */
export function filterActivityEvents(
  events: ActivityEventItem[],
  severity: ActivitySeverityFilter,
  source: string,
): ActivityEventItem[] {
  return events.filter((ev) => {
    if (severity !== 'all' && ev.severity !== severity) return false
    if (source !== 'all' && ev.source !== source) return false
    return true
  })
}
