import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../../store'
import { uiStrings } from '../../lib/i18n'
import { humanizeActionLabel } from '../../lib/action-labels'
import { fetchSystemTelemetry, type SystemTelemetry } from '../../lib/telemetry'
import type { VoiceSessionSnapshot } from '../../lib/voice-session-controller'
import { TaskStateBadge } from '../shared/TaskStateBadge'
import { ActivityFeed } from './ActivityFeed'
import { deriveActiveTasks, deriveMicIntel, formatClock, formatUptime } from './intel-helpers'

export { deriveActiveTasks, deriveMicIntel, formatClock, formatUptime }

const TELEMETRY_POLL_MS = 2000
const STATUS_POLL_MS = 15000
const APPS_POLL_MS = 60000
const STALE_AFTER_MS = 8000

type WindowsStatusSummary = {
  windowsNative: boolean
  allowWrites: boolean
  chromeBridgeAvailable: boolean
  toolCount: number
  auditCount: number
}

type AppsRegistrySummary = {
  count: number
  standingT1Apps: boolean
}

type HealthLiveSummary = {
  reachable: boolean
  ttsEngine: string
  sttEngine: string
  elevenlabsConfigured: boolean
}

type SpeechLiveSummary = {
  sttProvider: string
  sttModel: string
  sttReady: boolean
  sttBlocker: string | null
  ttsProvider: string
  ttsModel: string
  ttsVoice: string | null
  ttsReady: boolean
  ttsBlocker: string | null
}

function MetricBar({ pct, tone }: { pct: number | null; tone: 'cyan' | 'ok' | 'warn' | 'danger' }) {
  const safe = pct === null || !Number.isFinite(pct) ? 0 : Math.min(100, Math.max(0, pct))
  return (
    <div className="sip-bar" aria-hidden="true">
      <div
        className={`sip-bar-fill tone-${tone}`}
        style={{ transform: `scaleX(${safe / 100})` }}
      />
    </div>
  )
}

function barTone(pct: number | null): 'cyan' | 'ok' | 'warn' | 'danger' {
  if (pct === null || !Number.isFinite(pct)) return 'cyan'
  if (pct >= 88) return 'danger'
  if (pct >= 72) return 'warn'
  return 'ok'
}

export function SystemIntelligencePanel({
  voiceSession,
  bridgeHttpUrl = 'http://127.0.0.1:8787',
}: {
  voiceSession?: VoiceSessionSnapshot
  bridgeHttpUrl?: string
}) {
  const language = useStore((s) => s.language)
  const turns = useStore((s) => s.turns)
  const notifications = useStore((s) => s.notifications)
  const activeTool = useStore((s) => s.activeTool)
  const level = useStore((s) => s.level)
  const providers = useStore((s) => s.providers)
  const storeHealth = useStore((s) => s.health)
  const storeSpeech = useStore((s) => s.speechStatus)
  const storeTelemetry = useStore((s) => s.telemetry)
  const setTelemetry = useStore((s) => s.setTelemetry)

  const t = uiStrings(language)

  const [tab, setTab] = useState<'system' | 'activity'>('system')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [browserOnline, setBrowserOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  )
  const [telemetryError, setTelemetryError] = useState(false)
  const [telemetryUpdatedAt, setTelemetryUpdatedAt] = useState<number | null>(null)
  const [healthLive, setHealthLive] = useState<HealthLiveSummary | null>(null)
  const [speechLive, setSpeechLive] = useState<SpeechLiveSummary | null>(null)
  const [winStatus, setWinStatus] = useState<WindowsStatusSummary | null>(null)
  const [appsInfo, setAppsInfo] = useState<AppsRegistrySummary | null>(null)
  const [statusUpdatedAt, setStatusUpdatedAt] = useState<number | null>(null)
  const [appsUpdatedAt, setAppsUpdatedAt] = useState<number | null>(null)
  const [nowTick, setNowTick] = useState<number>(() => Date.now())

  const visibleRef = useRef<boolean>(typeof document !== 'undefined' ? !document.hidden : true)
  const cleanBase = useMemo(() => bridgeHttpUrl.replace(/\/+$/, ''), [bridgeHttpUrl])

  const loadTelemetry = useCallback(
    async (signal?: AbortSignal) => {
      const snap: SystemTelemetry | null = await fetchSystemTelemetry(cleanBase, signal)
      if (signal?.aborted) return
      if (snap) {
        setTelemetry(snap)
        setTelemetryError(false)
        setTelemetryUpdatedAt(Date.now())
      } else {
        setTelemetryError(true)
      }
    },
    [cleanBase, setTelemetry],
  )

  const loadStatus = useCallback(
    async (signal?: AbortSignal) => {
      const [hRes, sRes, wRes] = await Promise.allSettled([
        fetch(`${cleanBase}/health`, { cache: 'no-store', signal }),
        fetch(`${cleanBase}/speech/status`, { cache: 'no-store', signal }),
        fetch(`${cleanBase}/windows/status`, { cache: 'no-store', signal }),
      ])
      if (signal?.aborted) return

      let anyOk = false
      if (hRes.status === 'fulfilled' && hRes.value.ok) {
        try {
          const h = (await hRes.value.json()) as {
            ok?: boolean
            engines?: { tts?: string; stt?: string; elevenlabsConfigured?: boolean }
          }
          setHealthLive({
            reachable: Boolean(h.ok),
            ttsEngine: h.engines?.tts ?? '—',
            sttEngine: h.engines?.stt ?? '—',
            elevenlabsConfigured: Boolean(h.engines?.elevenlabsConfigured),
          })
          anyOk = true
        } catch {
          setHealthLive(null)
        }
      } else {
        setHealthLive({
          reachable: false,
          ttsEngine: '—',
          sttEngine: '—',
          elevenlabsConfigured: false,
        })
      }

      if (sRes.status === 'fulfilled' && sRes.value.ok) {
        try {
          const s = (await sRes.value.json()) as {
            stt?: { provider?: string; model?: string; localReady?: boolean; blocker?: string | null }
            tts?: {
              provider?: string
              model?: string
              preferredVoice?: string | null
              voice?: string | null
              localReady?: boolean
              blocker?: string | null
            }
          }
          setSpeechLive({
            sttProvider: s.stt?.provider ?? '—',
            sttModel: s.stt?.model ?? '—',
            sttReady: Boolean(s.stt?.localReady),
            sttBlocker: s.stt?.blocker ?? null,
            ttsProvider: s.tts?.provider ?? '—',
            ttsModel: s.tts?.model ?? '—',
            ttsVoice: s.tts?.preferredVoice ?? s.tts?.voice ?? null,
            ttsReady: Boolean(s.tts?.localReady),
            ttsBlocker: s.tts?.blocker ?? null,
          })
          anyOk = true
        } catch {
          setSpeechLive(null)
        }
      }

      if (wRes.status === 'fulfilled' && wRes.value.ok) {
        try {
          const w = (await wRes.value.json()) as Partial<WindowsStatusSummary>
          setWinStatus({
            windowsNative: Boolean(w.windowsNative),
            allowWrites: Boolean(w.allowWrites),
            chromeBridgeAvailable: Boolean(w.chromeBridgeAvailable),
            toolCount: typeof w.toolCount === 'number' ? w.toolCount : 0,
            auditCount: typeof w.auditCount === 'number' ? w.auditCount : 0,
          })
          anyOk = true
        } catch {
          setWinStatus(null)
        }
      }

      if (anyOk) setStatusUpdatedAt(Date.now())
    },
    [cleanBase],
  )

  const loadApps = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await fetch(`${cleanBase}/apps`, { cache: 'no-store', signal })
        if (!res.ok || signal?.aborted) return
        const data = (await res.json()) as { count?: number; standingT1Apps?: boolean }
        setAppsInfo({
          count: typeof data.count === 'number' ? data.count : 0,
          standingT1Apps: Boolean(data.standingT1Apps),
        })
        setAppsUpdatedAt(Date.now())
      } catch {
        /* leave appsInfo honestly null/previous */
      }
    },
    [cleanBase],
  )

  // Browser online/offline listener
  useEffect(() => {
    const onOnline = () => setBrowserOnline(true)
    const onOffline = () => setBrowserOnline(false)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [])

  // Polling lifecycle — pauses when tab/window hidden and cleans up strictly on unmount.
  useEffect(() => {
    const ac = new AbortController()
    let telTimer: number | null = null
    let statusTimer: number | null = null
    let appsTimer: number | null = null

    const runInitial = () => {
      void loadTelemetry(ac.signal)
      void loadStatus(ac.signal)
      void loadApps(ac.signal)
    }

    const startTimers = () => {
      stopTimers()
      if (!visibleRef.current) return
      telTimer = window.setInterval(() => {
        if (visibleRef.current) {
          setNowTick(Date.now())
          void loadTelemetry(ac.signal)
        }
      }, TELEMETRY_POLL_MS)
      statusTimer = window.setInterval(() => {
        if (visibleRef.current) void loadStatus(ac.signal)
      }, STATUS_POLL_MS)
      appsTimer = window.setInterval(() => {
        if (visibleRef.current) void loadApps(ac.signal)
      }, APPS_POLL_MS)
    }

    const stopTimers = () => {
      if (telTimer !== null) {
        window.clearInterval(telTimer)
        telTimer = null
      }
      if (statusTimer !== null) {
        window.clearInterval(statusTimer)
        statusTimer = null
      }
      if (appsTimer !== null) {
        window.clearInterval(appsTimer)
        appsTimer = null
      }
    }

    const onVisibility = () => {
      visibleRef.current = !document.hidden
      if (visibleRef.current) {
        void loadTelemetry(ac.signal)
        void loadStatus(ac.signal)
        startTimers()
      } else {
        stopTimers()
      }
    }

    runInitial()
    startTimers()
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      ac.abort()
      stopTimers()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [loadApps, loadStatus, loadTelemetry])

  const mic = useMemo(() => deriveMicIntel(voiceSession, level), [voiceSession, level])
  const activeTasks = useMemo(() => deriveActiveTasks(turns), [turns])
  const unreadCount = useMemo(
    () => notifications.reduce((acc, n) => acc + (n.read ? 0 : 1), 0),
    [notifications],
  )

  const telStale =
    telemetryError ||
    (telemetryUpdatedAt !== null && nowTick - telemetryUpdatedAt > STALE_AFTER_MS)

  const cpuPct = storeTelemetry?.cpu.usagePct ?? null
  const cpuCores = storeTelemetry?.cpu.cores ?? null
  const ramPct = storeTelemetry?.ram.usedPct ?? null
  const diskPct = storeTelemetry?.disk.usedPct ?? null
  const bridgeReachable = healthLive?.reachable ?? storeHealth?.reachable ?? false

  const effectiveSttProvider = speechLive?.sttProvider ?? storeSpeech?.stt.provider ?? null
  const effectiveSttModel = speechLive?.sttModel ?? storeSpeech?.stt.model ?? null
  const effectiveSttReady = speechLive?.sttReady ?? storeSpeech?.stt.localReady ?? false
  const effectiveTtsProvider = speechLive?.ttsProvider ?? storeSpeech?.tts.provider ?? null
  const effectiveTtsVoice = speechLive?.ttsVoice ?? storeSpeech?.tts.preferredVoice ?? null
  const effectiveTtsReady = speechLive?.ttsReady ?? storeSpeech?.tts.localReady ?? false

  const activeAiProvider = providers?.activeProvider ?? providers?.selectedProvider ?? null
  const activeAiModel = providers?.activeModel ?? null

  return (
    <>
      <button
        type="button"
        className="sip-toggle"
        onClick={() => setDrawerOpen((o) => !o)}
        aria-expanded={drawerOpen}
        aria-label={drawerOpen ? t.intel.closePanel : t.intel.openPanel}
      >
        <span aria-hidden="true">◉</span>
        <span>{t.nav.system}</span>
        {unreadCount > 0 && <span className="sip-tab-badge">{unreadCount}</span>}
      </button>

      <aside
        className={`sip ${drawerOpen ? 'is-open' : ''}`}
        aria-label={t.nav.system}
        data-panel="system-intelligence"
      >
        <div className="sip-head">
          <div className="sip-tabs" role="tablist" aria-label={t.nav.system}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'system'}
              className={`sip-tab ${tab === 'system' ? 'is-active' : ''}`}
              onClick={() => setTab('system')}
            >
              {t.intel.tabs.system}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'activity'}
              className={`sip-tab ${tab === 'activity' ? 'is-active' : ''}`}
              onClick={() => setTab('activity')}
            >
              <span>{t.intel.tabs.activity}</span>
              {unreadCount > 0 && <span className="sip-tab-badge">{unreadCount}</span>}
            </button>
          </div>
          <button
            type="button"
            className="sip-close"
            onClick={() => setDrawerOpen(false)}
            aria-label={t.intel.closePanel}
          >
            ✕
          </button>
        </div>

        {tab === 'activity' ? (
          <ActivityFeed />
        ) : (
          <div className="sip-body">
            {/* 1. Hardware Telemetry (GET /system/telemetry) */}
            <section className="sip-card" data-section="telemetry">
              <div className="sip-sec-head">
                <span className="sip-sec-title">{t.intel.sections.hardware}</span>
                <span className={`sip-updated ${telStale ? 'is-stale' : ''}`}>
                  {telStale ? t.intel.labels.stale : formatClock(telemetryUpdatedAt)}
                </span>
              </div>

              {!storeTelemetry ? (
                <div className="sip-empty">
                  {telemetryError ? t.telemetry.unavailable : t.loading.telemetry}
                </div>
              ) : (
                <div className="sip-metrics">
                  <div className="sip-metric">
                    <div className="sip-metric-row">
                      <span>{t.telemetry.cpu}</span>
                      <span className="sip-mono">
                        {cpuPct !== null ? `${cpuPct.toFixed(1)}%` : t.telemetry.unavailable}
                        {cpuCores !== null ? ` · ${cpuCores}c` : ''}
                      </span>
                    </div>
                    <MetricBar pct={cpuPct} tone={barTone(cpuPct)} />
                  </div>

                  <div className="sip-metric">
                    <div className="sip-metric-row">
                      <span>{t.telemetry.ram}</span>
                      <span className="sip-mono">
                        {storeTelemetry.ram.usedGB !== null && storeTelemetry.ram.totalGB !== null
                          ? `${storeTelemetry.ram.usedGB.toFixed(1)} / ${storeTelemetry.ram.totalGB.toFixed(1)} GB`
                          : t.telemetry.unavailable}
                      </span>
                    </div>
                    <MetricBar pct={ramPct} tone={barTone(ramPct)} />
                    <div className="sip-sub-row">
                      <span>{t.telemetry.ramAvailable}</span>
                      <span className="sip-mono">
                        {storeTelemetry.ram.availableGB !== null
                          ? `${storeTelemetry.ram.availableGB.toFixed(1)} GB`
                          : '—'}
                      </span>
                    </div>
                  </div>

                  <div className="sip-metric">
                    <div className="sip-metric-row">
                      <span>{t.telemetry.diskC}</span>
                      <span className="sip-mono">
                        {storeTelemetry.disk.usedGB !== null && storeTelemetry.disk.totalGB !== null
                          ? `${storeTelemetry.disk.usedGB.toFixed(1)} / ${storeTelemetry.disk.totalGB.toFixed(1)} GB`
                          : t.telemetry.unavailable}
                      </span>
                    </div>
                    <MetricBar pct={diskPct} tone={barTone(diskPct)} />
                    <div className="sip-sub-row">
                      <span>{t.telemetry.diskFree}</span>
                      <span className="sip-mono">
                        {storeTelemetry.disk.freeGB !== null
                          ? `${storeTelemetry.disk.freeGB.toFixed(1)} GB (${diskPct !== null ? `${diskPct.toFixed(0)}%` : '—'})`
                          : '—'}
                      </span>
                    </div>
                  </div>

                  <div className="sip-kv">
                    <span>{t.telemetry.uptime}</span>
                    <span className="sip-mono">{formatUptime(storeTelemetry.uptimeSec)}</span>
                  </div>
                </div>
              )}
            </section>

            {/* 2. Network & Bridge Health */}
            <section className="sip-card" data-section="network">
              <div className="sip-sec-head">
                <span className="sip-sec-title">{t.intel.sections.network}</span>
                <span className="sip-updated">{formatClock(statusUpdatedAt)}</span>
              </div>
              <div className="sip-kv-list">
                <div className="sip-kv">
                  <span>{t.telemetry.network}</span>
                  <span className={`sip-pill ${browserOnline ? 'is-ok' : 'is-danger'}`}>
                    {browserOnline ? t.telemetry.online : t.telemetry.offline}
                  </span>
                </div>
                <div className="sip-kv">
                  <span style={{ textTransform: 'capitalize' }}>{t.diag.bridge}</span>
                  <span className={`sip-pill ${bridgeReachable ? 'is-ok' : 'is-danger'}`}>
                    {bridgeReachable ? t.intel.labels.bridgeOnline : t.intel.labels.bridgeOffline}
                  </span>
                </div>
                <div className="sip-kv">
                  <span>{t.intel.labels.aiProvider}</span>
                  <span className="sip-mono sip-ellipsis">
                    {activeAiProvider ? activeAiProvider.toUpperCase() : t.telemetry.unavailable}
                    {providers?.costPolicy?.freeOnly ? ` · ${t.freeBadge}` : ''}
                  </span>
                </div>
                {activeAiModel && (
                  <div className="sip-kv">
                    <span>{t.intel.labels.aiModel}</span>
                    <span className="sip-mono sip-ellipsis" title={activeAiModel}>
                      {activeAiModel}
                    </span>
                  </div>
                )}
              </div>
            </section>

            {/* 3. Voice, Mic Signal, STT & TTS */}
            <section className="sip-card" data-section="voice">
              <div className="sip-sec-head">
                <span className="sip-sec-title">{t.intel.sections.voice}</span>
                <span className={`sip-pill ${mic.live ? 'is-ok' : 'is-idle'}`}>
                  {t.voiceStates[mic.state] ?? mic.state}
                </span>
              </div>
              <div className="sip-kv-list">
                <div className="sip-kv">
                  <span>{t.intel.labels.micDevice}</span>
                  <span className="sip-mono sip-ellipsis" title={mic.deviceLabel ?? ''}>
                    {mic.deviceLabel ?? t.telemetry.unavailable}
                  </span>
                </div>
                <div className="sip-metric">
                  <div className="sip-metric-row">
                    <span>{t.intel.labels.micSignal}</span>
                    <span className="sip-mono">{Math.round(mic.signal * 100)}%</span>
                  </div>
                  <MetricBar pct={mic.signal * 100} tone={mic.live ? 'cyan' : 'cyan'} />
                </div>
                <div className="sip-kv">
                  <span>{t.intel.labels.sttModel}</span>
                  <span
                    className={`sip-mono sip-ellipsis ${effectiveSttReady ? 'txt-ok' : 'txt-warn'}`}
                    title={effectiveSttModel ?? ''}
                  >
                    {effectiveSttModel ?? effectiveSttProvider ?? t.telemetry.unavailable}
                  </span>
                </div>
                <div className="sip-kv">
                  <span>{t.intel.labels.ttsProvider}</span>
                  <span
                    className={`sip-mono sip-ellipsis ${effectiveTtsReady ? 'txt-ok' : 'txt-warn'}`}
                  >
                    {effectiveTtsProvider ?? t.telemetry.unavailable}
                    {effectiveTtsVoice ? ` · ${effectiveTtsVoice}` : ''}
                  </span>
                </div>
              </div>
            </section>

            {/* 4. Windows Apps & Security Policy */}
            <section className="sip-card" data-section="apps">
              <div className="sip-sec-head">
                <span className="sip-sec-title">{t.intel.sections.apps}</span>
                <span className="sip-updated">{formatClock(appsUpdatedAt ?? statusUpdatedAt)}</span>
              </div>
              <div className="sip-kv-list">
                <div className="sip-kv">
                  <span>{t.intel.labels.registeredApps}</span>
                  <span className="sip-mono">
                    {appsInfo ? appsInfo.count : t.telemetry.unavailable}
                  </span>
                </div>
                <div className="sip-kv">
                  <span>{t.intel.labels.standingT1}</span>
                  <span className={`sip-pill ${appsInfo?.standingT1Apps ? 'is-ok' : 'is-idle'}`}>
                    {appsInfo
                      ? appsInfo.standingT1Apps
                        ? t.intel.labels.ready
                        : t.intel.labels.notReady
                      : t.telemetry.unavailable}
                  </span>
                </div>
                <div className="sip-kv">
                  <span>{t.intel.labels.windowsTools}</span>
                  <span className="sip-mono">
                    {winStatus ? winStatus.toolCount : t.telemetry.unavailable}
                  </span>
                </div>
                <div className="sip-kv">
                  <span>{t.intel.labels.policy}</span>
                  <span className="sip-mono">
                    {winStatus?.allowWrites
                      ? t.intel.labels.writesEnabled
                      : t.intel.labels.readOnly}
                  </span>
                </div>
              </div>
            </section>

            {/* 5. Active Tasks */}
            <section className="sip-card" data-section="tasks">
              <div className="sip-sec-head">
                <span className="sip-sec-title">{t.intel.sections.tasks}</span>
                <span className="sip-mono">{activeTasks.length}</span>
              </div>
              {activeTasks.length === 0 && !activeTool ? (
                <div className="sip-empty">{t.empty.tasks}</div>
              ) : (
                <div className="sip-tasks">
                  {activeTool && (
                    <div className="sip-task-row">
                      <span className="sip-mono sip-ellipsis">{humanizeActionLabel(activeTool, language)}</span>
                      <TaskStateBadge state="running" />
                    </div>
                  )}
                  {activeTasks.map((item) => (
                    <div key={item.id} className="sip-task-row">
                      <span className="sip-ellipsis" title={item.content ?? item.text}>
                        {item.content ?? item.text}
                      </span>
                      <TaskStateBadge state={item.status ?? 'requested'} verified={item.verified} />
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </aside>
    </>
  )
}
