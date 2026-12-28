import { useEffect } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useStore, accentFor } from '../store'
import { uiStrings } from '../lib/i18n'
import { humanizeActionLabel } from '../lib/action-labels'
import { ErrorBoundary } from './shared/ErrorBoundary'
import { Suggestions } from './Suggestions'
import { BladeSweep, Blades } from './Blades'
import { Effects } from './Effects'
import { Pointer } from './Pointer'
import { GestureGuide } from './GestureGuide'
import { ControlBar } from './layout/ControlBar'
import { ConversationPanel } from './layout/ConversationPanel'
import { SystemIntelligencePanel } from './layout/SystemIntelligencePanel'
import { BRIDGE_HTTP_URL } from '../config'
import type { VoiceSessionSnapshot } from '../lib/voice-session-controller'

function Corner({ at }: { at: 'tl' | 'tr' | 'bl' | 'br' }) {
  return <div className={`corner corner-${at}`} />
}

/* --------------------------------------------------------------------- hud */

export function Hud({
  onSubmitText,
  onResetSession,
  onApproval,
  onPushToTalk,
  onPttStart,
  onPttEnd,
  onStopSpeaking,
  onStopTask,
  onToggleDiagnostics,
  diagnosticsOpen,
  voiceSession,
}: {
  onSubmitText?: (text: string) => void
  onResetSession?: () => void
  onApproval?: (id: string, approved: boolean) => void
  onPushToTalk?: () => void
  onPttStart?: () => void
  onPttEnd?: () => void
  onStopSpeaking?: () => void
  onStopTask?: () => void
  onToggleDiagnostics?: () => void
  diagnosticsOpen?: boolean
  voiceSession?: VoiceSessionSnapshot
} = {}) {
  const phase = useStore((s) => s.phase)
  const caption = useStore((s) => s.caption)
  const activeTool = useStore((s) => s.activeTool)
  const connected = useStore((s) => s.connected)
  const error = useStore((s) => s.error)
  const connectionState = useStore((s) => s.connectionState)
  const brainReady = useStore((s) => s.brainReady)
  const pendingApprovals = useStore((s) => s.pendingApprovals)
  const language = useStore((s) => s.language)
  const t = uiStrings(language)
  const level = useStore((s) => s.level)
  const voice = useStore((s) => s.voice)
  const bootNote = useStore((s) => s.bootNote)
  const gestures = useStore((s) => s.gestures)
  const looking = useStore((s) => s.looking)
  const ui = useStore((s) => s.ui)

  const connLabel =
    connectionState === 'auth_required' || brainReady === false
      ? t.conn.auth_required
      : connectionState === 'lost'
        ? t.conn.lost
        : connectionState === 'error'
          ? t.conn.error
          : connectionState === 'connecting'
            ? t.conn.connecting
            : null

  // accentFor folds JARVIS's overrides in over the phase colour, so one
  // variable on the root carries a theme change into every .hud-* rule without
  // a single component knowing a theme exists.
  const colour = accentFor(phase, ui)

  useEffect(() => {
    // The ground has to be set on the document, not painted here: the HUD sits
    // above the 3D scene, so a background drawn inside it would cover the
    // reactor rather than sit behind it. --bg is what html, body, #root and the
    // boot screen all pin themselves to.
    const root = document.documentElement
    if (ui.background) root.style.setProperty('--bg', ui.background)
    else root.style.removeProperty('--bg')
  }, [ui.background])

  return (
    <div className="hud" style={{ ['--accent' as string]: colour }}>
      {/* First in the tree on purpose. Everything after it is positioned with
          `z-index: auto`, so paint order is document order and the sweep stays
          behind the transcript and the panels without a z-index war. */}
      <BladeSweep />

      <Corner at="tl" />
      <Corner at="tr" />
      <Corner at="bl" />
      <Corner at="br" />

      <header className="hud-top">
        {ui.chrome.brand && (
          <div className="brand">
            <span className="brand-mark">JARVIS</span>
            <span className="brand-sub">{t.brandSub}</span>
          </div>
        )}

        <div className="status">
          {connLabel && phase !== 'offline' && (
            <span className={`conn-pill conn-${connectionState}`}>{connLabel}</span>
          )}
          <span className="dot" />
          <span className="status-text">
            {phase === 'boot' && bootNote
              ? bootNote
              : voiceSession?.state === 'LISTENING'
                ? 'JARVIS sizni tinglamoqda'
                : voiceSession?.state === 'RECORDING'
                  ? 'BUYRUQ YOZILMOQDA'
                  : voiceSession?.state === 'TRANSCRIBING' || voiceSession?.state === 'THINKING'
                    ? 'BUYRUQ TAHLIL QILINMOQDA'
                    : voiceSession?.state === 'SPEAKING'
                      ? 'JAVOB BERMOQDA'
                      : voiceSession?.state === 'REQUESTING_PERMISSION'
                        ? 'RUXSAT SO‘RALMOQDA…'
                        : voiceSession?.state === 'ERROR'
                          ? 'XATOLIK'
                          : t.status[phase]}
          </span>
        </div>
      </header>

      {/* Left rail: which integrations are live */}
      {ui.chrome.systems && (
        <aside className="rail rail-left">
          <div className="rail-title">{t.systems}</div>
          {connected.length === 0 && <div className="rail-item dim">{t.noneLinked}</div>}
          {connected.map((c) => (
            <div key={c} className="rail-item">
              <span className="tick" />
              {c}
            </div>
          ))}
          <div className="rail-item">
            <span className="tick" />
            {t.webLabel}
          </div>
        </aside>
      )}

      {/* Right rail: live telemetry, mostly for flavour */}
      <aside className="rail rail-right">
        <div className="rail-title">{t.signal}</div>
        <div className="meter">
          <div className="meter-fill" style={{ transform: `scaleY(${level})` }} />
        </div>
        <div className="rail-item mono">{(level * 100).toFixed(0).padStart(3, '0')}%</div>
      </aside>

      <AnimatePresence>
        {activeTool && ui.chrome.toolBadge && (
          <motion.div
            className="tool-badge"
            // Anchored to the TOP of the frame, not the middle. The old home was
            // viewport-centre plus a fixed drop, which on a tall or square
            // window landed the headline straight on top of the bottom
            // transcript — two elements pinned to different edges of the screen
            // were always going to meet somewhere. Up here it sits in its own
            // band with the rest of the status chrome and can never collide with
            // the log. Framer owns `transform` on an animated element, so the
            // centring (x: -50%) lives in these props, not the stylesheet.
            initial={{ opacity: 0, x: '-50%', y: -8, filter: 'blur(6px)' }}
            animate={{ opacity: 1, x: '-50%', y: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, x: '-50%', y: -8, filter: 'blur(6px)' }}
            transition={{ type: 'spring', stiffness: 300, damping: 26 }}
          >
            <span className="tool-kicker">
              <span className="spinner" />
              {t.toolKicker}
            </span>
            <span className="tool-name">{humanizeActionLabel(activeTool, language)}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Stage 3 Left Conversation Panel — zero overlap with central orb */}
      {ui.chrome.transcript && phase !== 'offline' && phase !== 'boot' && (
        <ErrorBoundary label="conversation">
          <ConversationPanel />
        </ErrorBoundary>
      )}

      {/* Stage 4 Right System Intelligence Panel + Activity Feed — zero overlap with central orb */}
      {phase !== 'offline' && phase !== 'boot' && (
        <ErrorBoundary label="system-intelligence">
          <SystemIntelligencePanel
            voiceSession={voiceSession}
            bridgeHttpUrl={BRIDGE_HTTP_URL}
          />
        </ErrorBoundary>
      )}

      <AnimatePresence>
        {caption && (
          <motion.div
            className="caption"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            {caption}
          </motion.div>
        )}
      </AnimatePresence>

      {/* The one surface. Panels used to sit alongside this as a second place
          for things to appear, which meant two places to look and a decision
          the model had to make on grounds it could not know. Everything renders
          here now; Panels.tsx is unmounted rather than deleted so the design
          system it documents stays findable. */}
      <Blades />

      {ui.chrome.suggestions && !error && <Suggestions />}

      {error && <div className="error">{error}</div>}

      {pendingApprovals.length > 0 && onApproval && (
        <div className="approval-card" role="alertdialog" aria-label={t.approvalAria}>
          <div className="approval-head">
            <span className="approval-risk">{(t.riskMap[pendingApprovals[0].risk] ?? pendingApprovals[0].risk.toUpperCase())} {t.riskLabel}</span>
            <span>{t.approvalRequired}</span>
          </div>
          <div className="approval-tool">{pendingApprovals[0].tool}</div>
          <div className="approval-reason">{pendingApprovals[0].reason}</div>
          {pendingApprovals[0].argsPreview && pendingApprovals[0].argsPreview !== '{}' && (
            <div className="approval-args">{pendingApprovals[0].argsPreview}</div>
          )}
          <div className="approval-actions">
            <button
              type="button"
              className="cmd-btn approval-allow"
              onClick={() => onApproval(pendingApprovals[0].id, true)}
            >
              {t.approve}
            </button>
            <button
              type="button"
              className="cmd-btn approval-deny"
              onClick={() => onApproval(pendingApprovals[0].id, false)}
            >
              {t.deny}
            </button>
          </div>
        </div>
      )}

      {phase !== 'offline' && phase !== 'boot' && onSubmitText && onPushToTalk && onStopSpeaking && (
        <ControlBar
          voiceSession={voiceSession}
          diagnosticsOpen={diagnosticsOpen}
          onSubmitText={onSubmitText}
          onToggleMic={onPushToTalk}
          onPttStart={onPttStart}
          onPttEnd={onPttEnd}
          onStopSpeaking={onStopSpeaking}
          onStopTask={onStopTask ?? onStopSpeaking}
          onToggleDiagnostics={onToggleDiagnostics}
          onResetSession={onResetSession}
        />
      )}

      <footer className="hud-bottom" style={{ display: 'none' }}>
        <span className="hint">
          {t.hintSay} <b>{t.hintWakePhrase}</b> · <kbd>Space</kbd> {t.hintTalk} · <kbd>G</kbd> {t.hintHands} · <kbd>D</kbd> {language}
          {voice && (
            <>
              {' · '}
              <kbd>V</kbd> {t.hintVoice}: {voice.replace(/\(.*?\)/g, '').trim()}
            </>
          )}
        </span>
      </footer>

      {/* Last, so a flash or a tear reads as being on the glass rather than
          underneath the chrome. It is pointer-events: none and unmounts the
          instant it finishes. */}
      <Effects />

      {/* Above even the effects: the reticle shows where a press will land, and
          a press that lands under a flourish is a press you cannot aim. */}
      <Pointer />
      {(gestures || looking) && (
        <div className="hands-live">
          {looking ? `${t.handsLooking} — ${looking.toUpperCase()}` : t.handsCameraOn}
        </div>
      )}
      <GestureGuide live={gestures} />
    </div>
  )
}
