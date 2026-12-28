import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { useStore } from '../../store'
import { uiStrings } from '../../lib/i18n'
import type { VoiceSessionSnapshot } from '../../lib/voice-session-controller'

const DUPLICATE_SUBMIT_MS = 1500

export type ControlBarProps = {
  voiceSession?: VoiceSessionSnapshot
  diagnosticsOpen?: boolean
  onSubmitText: (text: string) => void
  onToggleMic: () => void
  onPttStart?: () => void
  onPttEnd?: () => void
  onStopSpeaking: () => void
  onStopTask: () => void
  onToggleDiagnostics?: () => void
  onResetSession?: () => void
}

/**
 * Pure helper exported for unit testing: derives accurate real microphone UI
 * metadata strictly from `VoiceSessionSnapshot` (never from orb animation!).
 */
export function deriveMicControlState(snap?: VoiceSessionSnapshot) {
  const state = snap?.state ?? 'IDLE'
  const live = Boolean(snap?.sessionActive && snap?.mic.active && !snap?.manualStopLatch)
  const recording = state === 'RECORDING'
  const error = state === 'ERROR' || snap?.mic.permissionState === 'denied'
  const busy = state === 'REQUESTING_PERMISSION' || state === 'STOPPING'
  const deviceLabel = snap?.mic.label ? snap.mic.label.replace(/^Default\s*-\s*/i, '') : ''
  return { state, live, recording, error, busy, deviceLabel }
}

export function ControlBar({
  voiceSession,
  diagnosticsOpen = false,
  onSubmitText,
  onToggleMic,
  onPttStart,
  onPttEnd,
  onStopSpeaking,
  onStopTask,
  onToggleDiagnostics,
  onResetSession,
}: ControlBarProps) {
  const phase = useStore((s) => s.phase)
  const level = useStore((s) => s.level)
  const language = useStore((s) => s.language)
  const sessionTurnCount = useStore((s) => s.sessionTurnCount)
  const activeTool = useStore((s) => s.activeTool)

  const t = uiStrings(language)
  const [draft, setDraft] = useState('')
  const lastSubmitRef = useRef<{ text: string; at: number }>({ text: '', at: 0 })
  const holdingRef = useRef(false)

  const disabledInput = phase === 'offline' || phase === 'boot'
  const mic = deriveMicControlState(voiceSession)
  // In Hold-to-Talk mode, NEVER disable the button during REQUESTING_PERMISSION —
  // disabling mid-press drops pointer capture and aborts recording before it starts!
  const micDisabled = disabledInput || (onPttStart ? mic.state === 'STOPPING' : mic.busy)

  // Honest real signal level: strictly 0 when microphone track is NOT live!
  const realSignal = mic.live ? Math.min(1, Math.max(0, level)) : 0
  const isSpeaking = phase === 'speaking' || mic.state === 'SPEAKING'
  const hasActiveTask =
    phase === 'thinking' ||
    phase === 'tooling' ||
    mic.state === 'THINKING' ||
    mic.state === 'TRANSCRIBING' ||
    Boolean(activeTool)

  const micErrorMessage =
    mic.state === 'ERROR' && voiceSession?.lastError
      ? voiceSession.lastError
      : voiceSession?.mic.permissionState === 'denied'
        ? t.mic.permissionDenied
        : null

  const submitDraft = () => {
    const clean = draft.trim()
    if (!clean || disabledInput) return
    const now = Date.now()
    const key = clean.toLowerCase().replace(/\s+/g, ' ')
    // Prevent rapid accidental double-Enter from dispatching two tasks.
    if (key === lastSubmitRef.current.text && now - lastSubmitRef.current.at < DUPLICATE_SUBMIT_MS) {
      return
    }
    lastSubmitRef.current = { text: key, at: now }
    onSubmitText(clean)
    setDraft('')
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      submitDraft()
    }
  }

  const micAriaLabel = mic.live ? t.mic.off : (onPttStart ? t.mic.holdHint : t.mic.on)
  const micStateText = t.voiceStates[mic.state] ?? t.voiceStates.IDLE

  const handleMicPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (!onPttStart || micDisabled) return
    if (e.button !== 0 && e.pointerType === 'mouse') return
    e.preventDefault()
    holdingRef.current = true
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
    onPttStart()
  }

  const handleMicPointerUp = () => {
    if (!onPttEnd || !holdingRef.current) return
    holdingRef.current = false
    onPttEnd()
  }

  return (
    <div className="cbar-wrap" role="region" aria-label={t.commandAria}>
      {micErrorMessage && (
        <div className="cbar-feedback" role="alert">
          {micErrorMessage}
        </div>
      )}

      <div className="cbar">
        {/* 1. Permanent Diagnostics access */}
        <div className="cbar-group">
          {onToggleDiagnostics && (
            <button
              type="button"
              className={`cbar-btn ${diagnosticsOpen ? 'cbar-btn-active' : ''}`}
              onClick={onToggleDiagnostics}
              aria-pressed={diagnosticsOpen}
              aria-label={t.nav.diagnostics}
              title={t.nav.diagnostics}
            >
              <span aria-hidden="true">⚙</span>
              <span className="cbar-btn-label-hide-sm">{t.nav.diagnostics}</span>
            </button>
          )}
        </div>

        {/* 2. Command Input (Enter submit, Shift+Enter newline) */}
        <form
          className="cbar-input-box"
          onSubmit={(e) => {
            e.preventDefault()
            submitDraft()
          }}
        >
          <textarea
            className="cbar-textarea"
            rows={1}
            value={draft}
            disabled={disabledInput}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={disabledInput ? t.loading.connecting : t.placeholder}
            aria-label={t.commandAria}
            autoComplete="off"
            spellCheck={false}
          />
          <button
            type="submit"
            className="cbar-btn cbar-btn-send"
            disabled={disabledInput || !draft.trim()}
            aria-label={t.buttons.send}
            title={t.buttons.send}
          >
            {t.buttons.send}
          </button>
        </form>

        {/* 3. Circular Central Microphone ON/OFF + Real Signal */}
        <div className="cbar-mic-cluster">
          <button
            type="button"
            className={[
              'cbar-mic-btn',
              mic.live ? 'is-live' : '',
              mic.recording ? 'is-recording' : '',
              mic.error ? 'is-error' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            disabled={micDisabled}
            onPointerDown={onPttStart ? handleMicPointerDown : undefined}
            onPointerUp={onPttEnd ? handleMicPointerUp : undefined}
            onPointerCancel={onPttEnd ? handleMicPointerUp : undefined}
            onLostPointerCapture={onPttEnd ? handleMicPointerUp : undefined}
            onContextMenu={onPttStart ? (e) => e.preventDefault() : undefined}
            onClick={onPttStart ? undefined : onToggleMic}
            aria-pressed={mic.live}
            aria-label={micAriaLabel}
            title={micAriaLabel}
            data-mic-state={mic.state}
          >
            <span
              className="cbar-mic-ring"
              aria-hidden="true"
              style={{
                opacity: mic.live ? Math.min(0.9, 0.18 + realSignal * 0.72) : 0,
                transform: `scale(${1 + realSignal * 0.24})`,
              }}
            />
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="9" y="3" width="6" height="11" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0" />
              <line x1="12" y1="18" x2="12" y2="21" />
              <line x1="8" y1="21" x2="16" y2="21" />
              {!mic.live && <line x1="4" y1="4" x2="20" y2="20" strokeOpacity="0.65" />}
            </svg>
          </button>

          <div className="cbar-mic-meta" aria-live="polite">
            <span
              className={[
                'cbar-mic-state',
                mic.live ? 'is-live' : '',
                mic.recording ? 'is-recording' : '',
                mic.error ? 'is-error' : '',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              <span className="cbar-mic-dot" aria-hidden="true" />
              <span>{micStateText}</span>
            </span>
            <div className="cbar-meter" aria-hidden="true">
              <div
                className={`cbar-meter-fill ${mic.recording ? 'is-recording' : ''}`}
                style={{ transform: `scaleX(${realSignal})` }}
              />
            </div>
            {mic.deviceLabel && (
              <span className="cbar-mic-device" title={mic.deviceLabel}>
                {mic.deviceLabel}
              </span>
            )}
          </div>
        </div>

        {/* 4. Separate Stop Speaking vs Stop Task */}
        <div className="cbar-group">
          <button
            type="button"
            className="cbar-btn cbar-btn-stop-speak"
            disabled={!isSpeaking}
            onClick={onStopSpeaking}
            aria-label={t.buttons.stopSpeaking}
            title={t.buttons.stopSpeaking}
          >
            <span aria-hidden="true">■</span>
            <span className="cbar-btn-label-hide-sm">{t.buttons.stopSpeaking}</span>
          </button>
          <button
            type="button"
            className="cbar-btn cbar-btn-stop-task"
            disabled={!hasActiveTask}
            onClick={onStopTask}
            aria-label={t.buttons.stopTask}
            title={t.buttons.stopTask}
          >
            <span aria-hidden="true">✕</span>
            <span className="cbar-btn-label-hide-sm">{t.buttons.stopTask}</span>
          </button>
        </div>

        {/* 5. New Session / Reset */}
        <div className="cbar-group">
          {onResetSession && sessionTurnCount > 0 && (
            <button
              type="button"
              className="cbar-btn"
              onClick={onResetSession}
              aria-label={t.reset}
              title={t.reset}
            >
              {t.reset}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
