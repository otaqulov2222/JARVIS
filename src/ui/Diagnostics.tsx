import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { LANG_CHOICES, uiStrings, type LangCode } from '../lib/i18n'
import { micRms, runLocalMicTest } from '../lib/audio'
import { voiceSession as defaultVoiceSession, type VoiceSessionSnapshot } from '../lib/voice-session-controller'
import { BenchmarkPanel } from './BenchmarkPanel'

type VoicePipelineDiag = {
  stage?: string
  rawMime?: string
  rawBytes?: number
  rawDurationMs?: number
  wavBytes?: number
  wavDurationSec?: number
  sampleRateHz?: number
  channels?: number
  httpStatus?: number
  sttProvider?: string
  sttModel?: string
  sttLatencyMs?: number
  transcript?: string
  qualityStatus?: string
  qualityReason?: string
  avgLogProb?: number | null
  speechDurationSec?: number
  rms?: number
  wakeMatched?: boolean | null
  lastError?: string
}

type VoiceDiag = {
  engine?: string
  running: boolean
  sessions: number
  heard: string
  heardAt: number
  lastError: string
  wakes: number
  mode: string
  dropped: string
  accepted: number
  restarts: number
  idleMs: number
  lang?: string
  lastLatencyMs?: number
  pipeline?: VoicePipelineDiag
}

type TtsDiag = {
  engine: string
  spoken: number
  started: number
  failures: number
  lastError: string
  nativeBroken: boolean
  rescued: number
  voice: string
  lastText: string
  uzbekVoiceAvailable?: boolean
  voiceNote?: string
  lastLatencyMs?: number
  activePlaybackId?: number
  cancelledPlaybacks?: number
  duplicateSuppressed?: number
}

const ago = (t: number) => (t ? `${((Date.now() - t) / 1000).toFixed(1)}s` : '—')

function Row({ k, v, bad }: { k: string; v: string; bad?: boolean }) {
  return (
    <div className="diag-row">
      <span className="diag-k">{k}</span>
      <span className={bad ? 'diag-v diag-bad' : 'diag-v'}>{v}</span>
    </div>
  )
}

const PROVIDER_CHOICES = [
  { id: 'auto', label: 'AUTO' },
  { id: 'openrouter', label: 'OPENROUTER' },
  { id: 'groq', label: 'GROQ' },
  { id: 'gemini', label: 'GEMINI' },
  { id: 'ollama-cloud', label: 'OLLAMA CLOUD' },
  { id: 'ollama-local', label: 'OLLAMA LOCAL' },
]

export function Diagnostics({
  open = false,
  onClose,
  voiceSession,
  onSelectProvider,
  onProbeProviders,
  onSelectLanguage,
}: {
  open?: boolean
  onClose?: () => void
  voiceSession?: VoiceSessionSnapshot
  onSelectProvider?: (id: string) => void
  onProbeProviders?: () => void
  onSelectLanguage?: (lang: LangCode) => void
} = {}) {
  const [, tick] = useState(0)
  const [testingMic, setTestingMic] = useState(false)
  const [micTestResult, setMicTestResult] = useState<string>('')
  const [benchOpen, setBenchOpen] = useState(false)
  const phase = useStore((s) => s.phase)
  const connectionState = useStore((s) => s.connectionState)
  const brainReady = useStore((s) => s.brainReady)
  const health = useStore((s) => s.health)
  const providers = useStore((s) => s.providers)
  const language = useStore((s) => s.language)
  const detectedLanguage = useStore((s) => s.detectedLanguage)
  const speechStatus = useStore((s) => s.speechStatus)
  const sessionId = useStore((s) => s.sessionId)
  const sessionTurnCount = useStore((s) => s.sessionTurnCount)
  const tr = uiStrings(language).diag

  useEffect(() => {
    if (!open) return
    void defaultVoiceSession.refreshDevices()
    const id = setInterval(() => tick((n) => n + 1), 250)
    return () => clearInterval(id)
  }, [open])

  if (!open) return null

  const w = window as unknown as Record<string, unknown>
  const v = (w.__voice ?? {}) as Partial<VoiceDiag>
  const p = v.pipeline ?? {}
  const t = (w.__tts ?? {}) as Partial<TtsDiag>
  const vs = voiceSession ?? defaultVoiceSession.getSnapshot()
  const liveRms = vs.mic.active ? micRms() : 0

  const earsOk = Boolean(vs.sessionActive && vs.mic.active)
  const mouthOk = (t.started ?? 0) > 0 || (t.rescued ?? 0) > 0

  const handleLocalMicTest = async () => {
    setTestingMic(true)
    setMicTestResult('Mahalliy mikrofon testi bajarilmoqda (1.8s)…')
    try {
      const res = await runLocalMicTest(1800, vs.selectedDeviceId || undefined)
      setMicTestResult(
        `${res.note} peak=${res.peak}, rms=${res.rms}, ${res.sampleRate}Hz/${res.channelCount}ch (${res.label || 'default'})`,
      )
    } catch (err) {
      setMicTestResult(`Xatolik: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setTestingMic(false)
    }
  }

  return (
    <div className="diag" aria-live="polite">
      <div className="diag-head">
        <span>{tr.head}</span>
        {onClose && (
          <button type="button" className="diag-pbtn" onClick={onClose}>
            ✕
          </button>
        )}
      </div>

      <div className="diag-verdict">
        <span className={earsOk ? 'diag-ok' : 'diag-bad'}>
          {earsOk ? '● mikrofon faol' : '● mikrofon o‘chiq'}
        </span>
        <span className={mouthOk ? 'diag-ok' : 'diag-bad'}>
          {mouthOk ? tr.mouthOk : tr.mouthBad}
        </span>
      </div>

      <div className="diag-sec">MIKROFON QURILMASI VA SESSIYA</div>
      <Row k="sessiya holati" v={vs.state} bad={vs.state === 'ERROR'} />
      <Row k="manual OFF latch" v={vs.manualStopLatch ? 'YOPILGAN (OFF)' : 'OCHIQ (ON)'} />
      <Row k="faol treklar" v={String(vs.activeTrackCount)} />
      <Row k="qurilma" v={vs.mic.label || 'tanlanmagan'} />
      <Row k="ruxsat" v={vs.mic.permissionState || 'unknown'} bad={vs.mic.permissionState === 'denied'} />
      <Row k="track readyState" v={vs.mic.readyState} bad={vs.sessionActive && vs.mic.readyState !== 'live'} />
      <Row k="sampleRate / ch" v={vs.mic.sampleRate ? `${vs.mic.sampleRate}Hz / ${vs.mic.channelCount || 1}ch` : '—'} />
      <Row
        k="AEC / NS / AGC"
        v={`${vs.mic.echoCancellation ?? '—'} / ${vs.mic.noiseSuppression ?? '—'} / ${vs.mic.autoGainControl ?? '—'}`}
      />
      <Row
        k="ch cap / latency"
        v={`${vs.mic.channelCountCap ? `${vs.mic.channelCountCap.min}-${vs.mic.channelCountCap.max}ch` : '—'} / ${vs.mic.latencyMs != null ? `${vs.mic.latencyMs}ms` : '—'}`}
      />
      <Row
        k="massiv / beamforming"
        v={vs.mic.isHardwareArray ? 'HA (ko‘p kanalli)' : 'YO‘Q (HARDWARE LIMITED)'}
        bad={!vs.mic.isHardwareArray}
      />
      <Row k="ega ovoz profili" v="RO‘YXATDAN O‘TMAGAN (model kutilmoqda)" />
      <Row k="jonli RMS" v={`${liveRms.toFixed(4)}`} />
      <select
        className="diag-select"
        aria-label="Mikrofon qurilmasini tanlash"
        value={vs.selectedDeviceId}
        onChange={(e) => void defaultVoiceSession.setSelectedDeviceId(e.target.value)}
      >
        <option value="">Tizim default mikrofoni</option>
        {vs.devices.map((d) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label}
          </option>
        ))}
      </select>
      <button type="button" className="diag-probe-btn" disabled={testingMic} onClick={() => void handleLocalMicTest()}>
        {testingMic ? 'TEKSHIRILMOQDA…' : 'MIKROFONNI SINASH (LOCAL)'}
      </button>
      <button type="button" className="diag-probe-btn" onClick={() => setBenchOpen(true)}>
        OVOZ BENCHMARK (15 BUYRUQ)
      </button>
      {benchOpen && <BenchmarkPanel onClose={() => setBenchOpen(false)} />}
      {micTestResult && <div className="diag-note">{micTestResult}</div>}

      <div className="diag-sec">{tr.langSec}</div>
      <div className="diag-provider-grid">
        {LANG_CHOICES.map((opt) => (
          <button
            key={opt.id}
            type="button"
            className={`diag-pbtn ${language === opt.id ? 'active' : ''}`}
            onClick={() => onSelectLanguage?.(opt.id)}
          >
            {opt.label}
          </button>
        ))}
      </div>
      <Row k={tr.activeLang} v={language} />
      <Row k={tr.detectedLang} v={detectedLanguage ?? '—'} />
      <Row
        k={tr.sttModel}
        v={speechStatus ? `${speechStatus.stt.provider} · ${speechStatus.stt.model}` : health?.sttEngine ?? 'browser'}
      />
      <Row
        k={tr.ttsModel}
        v={speechStatus ? `${speechStatus.tts.provider} · ${speechStatus.tts.model}` : health?.ttsEngine ?? 'browser'}
      />
      <Row
        k={tr.uzVoice}
        v={speechStatus?.tts.localReady || t.uzbekVoiceAvailable ? tr.installed : (t.voiceNote || tr.missing)}
        bad={!(speechStatus?.tts.localReady || t.uzbekVoiceAvailable)}
      />
      <Row
        k={tr.latency}
        v={`${v.lastLatencyMs ?? speechStatus?.metrics.lastSttLatencyMs ?? 0}ms / ${t.lastLatencyMs ?? speechStatus?.metrics.lastTtsLatencyMs ?? 0}ms`}
      />

      <div className="diag-sec">{tr.brainSec}</div>
      <Row k={tr.bridge} v={connectionState} bad={connectionState === 'lost' || connectionState === 'error'} />
      <Row k={tr.healthProbe} v={health?.reachable ? tr.reachable : tr.unreachable} bad={!health?.reachable} />
      <Row k={tr.policy} v={health?.allowWrites ? tr.writesOn : tr.readOnly} />
      <Row k={tr.session} v={`${sessionId ? sessionId.slice(0, 8) : 'yangi'} · ${sessionTurnCount} ${tr.turns}`} />
      <Row k="brain" v={brainReady === false ? 'offline' : health?.model ?? '—'} bad={brainReady === false} />

      {providers && (
        <>
          <div className="diag-sec">
            {tr.providersSec} ({providers.costPolicy.freeOnly ? tr.freeOnly : tr.paidAllowed})
          </div>
          <div className="diag-provider-grid">
            {PROVIDER_CHOICES.map((choice) => (
              <button
                key={choice.id}
                type="button"
                className={`diag-pbtn ${providers.selectedProvider === choice.id ? 'active' : ''}`}
                onClick={() => onSelectProvider?.(choice.id)}
              >
                {choice.label}
              </button>
            ))}
          </div>
          {onProbeProviders && (
            <button type="button" className="diag-probe-btn" onClick={onProbeProviders}>
              {tr.probeBtn}
            </button>
          )}
          <Row
            k={tr.active}
            v={`${providers.activeProvider ?? '—'} · ${providers.activeModel ?? '—'}`}
            bad={!providers.ready}
          />
          <Row
            k={tr.totals}
            v={`${providers.usage.totals.requests} req · ${providers.usage.totals.failovers} failover · ${providers.usage.totals.totalTokens} tok`}
          />
        </>
      )}

      <div className="diag-sec">{tr.listenSec}</div>
      <Row k={tr.recogniser} v={v.running ? tr.running : tr.stopped} bad={!v.running} />
      <Row k={tr.stage} v={p.stage ?? 'idle'} />
      <Row
        k={tr.rawAudio}
        v={p.rawBytes ? `${p.rawMime || '—'} · ${p.rawBytes} B · ${p.rawDurationMs ?? 0}ms` : '—'}
      />
      <Row
        k={tr.wavAudio}
        v={p.wavBytes ? `${p.wavBytes} B · ${p.sampleRateHz ?? 16000}Hz/${p.channels ?? 1}ch · ${p.wavDurationSec ?? 0}s` : '—'}
      />
      <Row
        k={tr.httpStatus}
        v={p.httpStatus ? `${p.httpStatus} · ${p.sttProvider ?? '—'}` : '—'}
        bad={Boolean(p.httpStatus && p.httpStatus >= 400)}
      />
      <Row k="sifat / logProb" v={`${p.qualityStatus || '—'} / ${p.avgLogProb ?? '—'}`} bad={p.qualityStatus === 'no_speech' || p.qualityStatus === 'uncertain'} />
      <Row k={tr.mode} v={`${v.mode ?? '—'} (${phase})`} />
      <Row k={tr.lastHeard} v={v.heard ? `"${v.heard}" ${ago(v.heardAt ?? 0)}` : tr.nothingYet} bad={!v.heard} />
      <Row k={tr.lastDrop} v={v.dropped || '—'} bad={Boolean(v.dropped)} />
      <Row k={tr.error} v={vs.lastError || p.lastError || v.lastError || '—'} bad={Boolean(vs.lastError || p.lastError || v.lastError)} />

      <div className="diag-sec">{tr.speakSec}</div>
      <Row k={tr.engine} v={String(t.engine ?? 'gapiring-edge-v2')} />
      <Row k={tr.voice} v={String(t.voice || '—')} />
      <Row k="active/cancel/dup" v={`${t.activePlaybackId ?? 0} / ${t.cancelledPlaybacks ?? 0} / ${t.duplicateSuppressed ?? 0}`} />
      <Row k={tr.started} v={String(t.started ?? 0)} bad={(t.started ?? 0) === 0} />
      <Row k={tr.failures} v={String(t.failures ?? 0)} bad={(t.failures ?? 0) > 0} />
      <Row k={tr.error} v={t.lastError || '—'} bad={Boolean(t.lastError)} />
    </div>
  )
}
