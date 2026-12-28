import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore, type Turn } from '../../store'
import { uiStrings } from '../../lib/i18n'
import { humanizeActionLabel } from '../../lib/action-labels'
import { TaskStateBadge } from '../shared/TaskStateBadge'
import { SafeMarkdown, highlightQuery } from '../shared/SafeMarkdown'

function formatTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '—'
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

const highlightMatch = highlightQuery

/**
 * Pure helper exported for tests: deduplicate canonically by `messageId`/`id`
 * and collapse duplicate identical assistant outputs for the same `taskId`
 * while preserving every distinct user request in chronological order.
 */
export function deduplicateTurns(turns: Turn[]): Turn[] {
  const seenIds = new Set<string>()
  const seenAssistantTaskBody = new Set<string>()
  const out: Turn[] = []
  for (const t of turns) {
    const mid = t.messageId ?? t.id
    if (seenIds.has(mid) || seenIds.has(t.id)) continue
    const body = t.content ?? t.text ?? ''
    if (t.role === 'jarvis' && t.taskId && body.length > 0) {
      const key = `${t.taskId}::${body}`
      if (seenAssistantTaskBody.has(key)) continue
      seenAssistantTaskBody.add(key)
    }
    seenIds.add(t.id)
    seenIds.add(mid)
    out.push(t)
  }
  return out
}

export function ConversationPanel() {
  const turns = useStore((s) => s.turns)
  const language = useStore((s) => s.language)
  const t = uiStrings(language)

  const [query, setQuery] = useState('')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [hasUnseenBelow, setHasUnseenBelow] = useState(false)
  const listRef = useRef<HTMLDivElement | null>(null)
  const stickToBottomRef = useRef(true)

  const canonicalTurns = useMemo(() => deduplicateTurns(turns), [turns])

  const filteredTurns = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return canonicalTurns
    return canonicalTurns.filter((item) => {
      const hay = [
        item.text,
        item.content,
        item.rawTranscript,
        item.normalizedTranscript,
        item.error,
        ...(item.tools ?? []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
  }, [canonicalTurns, query])

  const matchCount = useMemo(() => {
    const q = query.trim()
    if (!q) return 0
    return filteredTurns.length
  }, [filteredTurns.length, query])

  const handleScroll = () => {
    const el = listRef.current
    if (!el) return
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    const nearBottom = distanceFromBottom <= 64
    stickToBottomRef.current = nearBottom
    if (nearBottom && hasUnseenBelow) setHasUnseenBelow(false)
  }

  const lastTurnLen = canonicalTurns.length > 0
    ? (canonicalTurns[canonicalTurns.length - 1].content ?? canonicalTurns[canonicalTurns.length - 1].text ?? '').length
    : 0

  useEffect(() => {
    const el = listRef.current
    if (!el || query.trim()) return
    if (stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight
      setHasUnseenBelow((prev) => (prev ? false : prev))
    } else if (canonicalTurns.length > 0) {
      setHasUnseenBelow((prev) => (prev ? prev : true))
    }
  }, [canonicalTurns.length, lastTurnLen, query])

  const jumpToBottom = () => {
    const el = listRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    stickToBottomRef.current = true
    setHasUnseenBelow(false)
  }

  return (
    <>
      <button
        type="button"
        className="cpanel-toggle"
        onClick={() => setDrawerOpen((o) => !o)}
        aria-expanded={drawerOpen}
        aria-label={drawerOpen ? t.conversation.closePanel : t.conversation.openPanel}
      >
        <span aria-hidden="true">💬</span>
        <span>{t.conversation.title}</span>
        {canonicalTurns.length > 0 && <span className="cpanel-count">({canonicalTurns.length})</span>}
      </button>

      <aside
        className={`cpanel ${drawerOpen ? 'is-open' : ''}`}
        aria-label={t.conversation.title}
        data-panel="conversation"
      >
        <div className="cpanel-head">
          <div className="cpanel-title">
            <span>{t.conversation.title}</span>
            <span className="cpanel-count">{canonicalTurns.length}</span>
          </div>
          <button
            type="button"
            className="cpanel-close"
            onClick={() => setDrawerOpen(false)}
            aria-label={t.conversation.closePanel}
          >
            ✕
          </button>
        </div>

        <div className="cpanel-search">
          <input
            type="search"
            className="cpanel-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.conversation.searchPlaceholder}
            aria-label={t.conversation.searchPlaceholder}
          />
          {query && (
            <button
              type="button"
              className="cpanel-search-clear"
              onClick={() => setQuery('')}
              aria-label={t.conversation.clearSearch}
            >
              {t.buttons.clear}
            </button>
          )}
        </div>

        {query.trim() && (
          <div className="cpanel-match-meta" aria-live="polite">
            {matchCount} {t.conversation.matches}
          </div>
        )}

        <div
          ref={listRef}
          className="cpanel-list"
          onScroll={handleScroll}
          role="log"
          aria-live="polite"
        >
          {canonicalTurns.length === 0 ? (
            <div className="cpanel-empty">{t.empty.conversation}</div>
          ) : filteredTurns.length === 0 ? (
            <div className="cpanel-empty">{t.empty.searchNoMatch}</div>
          ) : (
            filteredTurns.map((item) => {
              const isUser = item.role === 'user'
              const body = item.content ?? item.text ?? ''
              const raw = item.rawTranscript ?? body
              const norm = item.normalizedTranscript ?? ''
              const showNorm =
                isUser &&
                norm.trim().length > 0 &&
                norm.trim().toLowerCase() !== raw.trim().toLowerCase()
              const hasTools = Array.isArray(item.tools) && item.tools.length > 0
              const showVerification = Boolean(item.status || hasTools || item.verified !== undefined)

              return (
                <article
                  key={item.messageId ?? item.id}
                  className={`cmsg ${isUser ? 'cmsg-user' : 'cmsg-jarvis'}`}
                  data-role={item.role}
                  data-message-id={item.messageId ?? item.id}
                  data-task-id={item.taskId ?? undefined}
                >
                  <div className="cmsg-head">
                    <span className="cmsg-role">
                      {isUser ? t.conversation.userSaidLabel : t.conversation.assistantReplyLabel}
                    </span>
                    <span className="cmsg-time">{formatTime(item.timestamp)}</span>
                  </div>

                  {isUser ? (
                    <>
                      <div className="cmsg-section">
                        <div className="cmsg-text">{highlightMatch(raw, query)}</div>
                      </div>
                      {showNorm && (
                        <div className="cmsg-section">
                          <span className="cmsg-sec-label">{t.conversation.understoodLabel}</span>
                          <div className="cmsg-norm">{highlightMatch(norm, query)}</div>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="cmsg-section">
                      <div className="cmsg-text">
                        <SafeMarkdown text={body} query={query} />
                      </div>
                    </div>
                  )}

                  {hasTools && (
                    <div className="cmsg-section">
                      <span className="cmsg-sec-label">{t.conversation.actionLabel}</span>
                      <div className="cmsg-tools">
                        {item.tools!.map((tool, idx) => (
                          <span key={`${tool}-${idx}`} className="cmsg-tool-chip">
                            {highlightMatch(humanizeActionLabel(tool, language), query)}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {item.error && (
                    <div className="cmsg-error" role="alert">
                      {highlightMatch(item.error, query)}
                    </div>
                  )}

                  {showVerification && !isUser && item.status && (
                    <div className="cmsg-verify-row">
                      <span className="cmsg-sec-label">{t.conversation.verificationLabel}</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <TaskStateBadge
                          state={item.status}
                          verified={Boolean(item.verified)}
                          language={language}
                        />
                        {item.source && <span className="cmsg-verify-note">{item.source}</span>}
                      </div>
                    </div>
                  )}
                </article>
              )
            })
          )}
        </div>

        {hasUnseenBelow && (
          <button type="button" className="cpanel-jump" onClick={jumpToBottom}>
            ↓ {t.conversation.newMessages} · {t.conversation.scrollToBottom}
          </button>
        )}
      </aside>
    </>
  )
}
