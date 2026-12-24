import { useMemo, useState } from 'react'
import { useStore } from '../../store'
import { uiStrings } from '../../lib/i18n'
import { TaskStateBadge } from '../shared/TaskStateBadge'
import {
  buildActivityEvents,
  filterActivityEvents,
  formatClock,
  type ActivityEventItem,
  type ActivitySeverityFilter,
} from './intel-helpers'

export { buildActivityEvents, filterActivityEvents, type ActivityEventItem, type ActivitySeverityFilter }

const formatEventTime = formatClock

export function ActivityFeed() {
  const turns = useStore((s) => s.turns)
  const notifications = useStore((s) => s.notifications)
  const markNotificationRead = useStore((s) => s.markNotificationRead)
  const markAllNotificationsRead = useStore((s) => s.markAllNotificationsRead)
  const clearNotifications = useStore((s) => s.clearNotifications)
  const language = useStore((s) => s.language)
  const t = uiStrings(language)

  const [severityFilter, setSeverityFilter] = useState<ActivitySeverityFilter>('all')
  const [sourceFilter, setSourceFilter] = useState<string>('all')

  const allEvents = useMemo(
    () => buildActivityEvents(turns, notifications, t.taskStates),
    [turns, notifications, t.taskStates],
  )

  const availableSources = useMemo(() => {
    const set = new Set<string>()
    for (const ev of allEvents) set.add(ev.source)
    return Array.from(set).sort()
  }, [allEvents])

  const filtered = useMemo(
    () => filterActivityEvents(allEvents, severityFilter, sourceFilter),
    [allEvents, severityFilter, sourceFilter],
  )

  const unreadCount = useMemo(
    () => notifications.reduce((acc, n) => acc + (n.read ? 0 : 1), 0),
    [notifications],
  )

  return (
    <div className="afeed" data-section="activity-feed">
      <div className="afeed-toolbar">
        <div className="afeed-filters">
          <select
            className="afeed-select"
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value as ActivitySeverityFilter)}
            aria-label={t.intel.activity.filterSeverity}
          >
            <option value="all">{t.intel.activity.allSeverities}</option>
            <option value="info">{t.intel.activity.info}</option>
            <option value="success">{t.intel.activity.success}</option>
            <option value="warning">{t.intel.activity.warning}</option>
            <option value="error">{t.intel.activity.error}</option>
          </select>

          <select
            className="afeed-select"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            aria-label={t.intel.activity.filterSource}
          >
            <option value="all">{t.intel.activity.allSources}</option>
            {availableSources.map((src) => (
              <option key={src} value={src}>
                {src}
              </option>
            ))}
          </select>
        </div>

        <div className="afeed-actions">
          <button
            type="button"
            className="afeed-action-btn"
            disabled={unreadCount === 0}
            onClick={markAllNotificationsRead}
            title={t.notifications.markAllRead}
          >
            ✓ {unreadCount > 0 ? unreadCount : ''}
          </button>
          <button
            type="button"
            className="afeed-action-btn"
            disabled={notifications.length === 0}
            onClick={clearNotifications}
            title={t.notifications.clearAll}
          >
            {t.notifications.clearAll}
          </button>
        </div>
      </div>

      <div className="afeed-list" role="log" aria-live="polite" aria-label={t.nav.activity}>
        {filtered.length === 0 && (
          <div className="sip-empty">
            {allEvents.length === 0 ? t.empty.notifications : t.intel.activity.noMatch}
          </div>
        )}

        {filtered.map((ev) => (
          <article
            key={ev.id}
            className={`afeed-item sev-${ev.severity} ${ev.untrusted ? 'is-untrusted' : ''} ${ev.read ? '' : 'is-unread'}`}
            data-event-id={ev.id}
            data-severity={ev.severity}
            data-untrusted={ev.untrusted ? 'true' : 'false'}
          >
            <div className="afeed-head">
              <span className="afeed-title">{ev.title}</span>
              <span className="afeed-time">{formatEventTime(ev.timestamp)}</span>
            </div>

            {ev.untrusted && (
              <div className="afeed-untrusted-tag" title={t.notifications.untrustedTag}>
                ⚠ {t.notifications.untrustedTag}
              </div>
            )}

            {/* Always render notification & external text as plain React text nodes (never HTML). */}
            <div className="afeed-msg">{ev.message}</div>

            <div className="afeed-meta">
              <span className="afeed-source">{ev.source}</span>
              {ev.status && <TaskStateBadge state={ev.status} verified={ev.verified} />}
              {ev.notificationId && !ev.read && (
                <button
                  type="button"
                  className="afeed-read-btn"
                  onClick={() => markNotificationRead(ev.notificationId!)}
                >
                  {t.intel.activity.markRead}
                </button>
              )}
            </div>
          </article>
        ))}
      </div>
    </div>
  )
}
