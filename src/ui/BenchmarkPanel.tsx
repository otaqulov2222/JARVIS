import { useEffect, useRef, useState } from 'react'
import { BRIDGE_HTTP_URL } from '../config'
import { convertBlobToPcmWav } from '../lib/wav-encoder'
import { voiceSession } from '../lib/voice-session-controller'

type BenchCmd = {
  id: string
  reference: string
  category: string
  maxTakes: number
  difficult: boolean
}

type BenchRec = {
  id: string
  commandId: string
  take: number
  file: string
  reference: string
  durationSec: number
  sampleRateHz: number
  channels: number
  bytes: number
}

type ModelSummary = {
  loadMs?: number
  peakRamMB?: number | null
  avgLatencyMs?: number
  maxLatencyMs?: number
  avgWER?: number
  avgCER?: number
  exactPhraseRate?: string
  intentAccuracy?: string
  entityAccuracy?: string
  error?: string
}

type BenchComparison = {
  generatedAt: string
  recordingCount: number
  models: Record<string, ModelSummary>
}

export function BenchmarkPanel({ onClose }: { onClose: () => void }) {
  const [commands, setCommands] = useState<BenchCmd[]>([])
  const [recordings, setRecordings] = useState<BenchRec[]>([])
  const [recordingDir, setRecordingDir] = useState('')
  const [activeCmdId, setActiveCmdId] = useState<string | null>(null)
  const [statusMsg, setStatusMsg] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const [running, setRunning] = useState(false)
  const [comparison, setComparison] = useState<BenchComparison | null>(null)
  const recRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const capTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const refresh = async () => {
    try {
      const res = await fetch(`${BRIDGE_HTTP_URL}/benchmark/list`)
      const data = await res.json()
      setCommands(data.commands ?? [])
      setRecordings(data.recordings ?? [])
      setRecordingDir(data.recordingDir ?? '')
    } catch (e) {
      setErrorMsg(`Ro‘yxatni olib bo‘lmadi: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  useEffect(() => {
    void refresh()
    return () => {
      stopRec()
    }
  }, [])

  const stopRec = () => {
    if (capTimerRef.current) {
      clearTimeout(capTimerRef.current)
      capTimerRef.current = null
    }
    try {
      if (recRef.current && recRef.current.state !== 'inactive') recRef.current.stop()
    } catch {
      /* noop */
    }
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks()) {
        try { t.stop() } catch { /* noop */ }
      }
      streamRef.current = null
    }
    recRef.current = null
    setActiveCmdId(null)
  }

  const startRec = async (cmd: BenchCmd) => {
    setErrorMsg('')
    // Never let live voice loop hijack benchmark audio or send it to AI orchestrator!
    if (voiceSession.isActive()) await voiceSession.stopSession()
    try {
      const devId = voiceSession.getSelectedDeviceId()
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(devId ? { deviceId: { exact: devId } } : {}),
        },
      })
      streamRef.current = stream
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : ''
      const mr = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
      const parts: Blob[] = []
      mr.ondataavailable = (e) => {
        if (e.data && e.data.size) parts.push(e.data)
      }
      mr.onstop = async () => {
        if (capTimerRef.current) clearTimeout(capTimerRef.current)
        for (const t of stream.getTracks()) {
          try { t.stop() } catch { /* noop */ }
        }
        streamRef.current = null
        recRef.current = null
        setActiveCmdId(null)
        try {
          setStatusMsg('16 kHz mono WAV ga aylantirilmoqda va lokal saqlanmoqda…')
          const rawBlob = new Blob(parts, { type: mr.mimeType || 'audio/webm' })
          const { wavBlob } = await convertBlobToPcmWav(rawBlob)
          const res = await fetch(`${BRIDGE_HTTP_URL}/benchmark/record?commandId=${encodeURIComponent(cmd.id)}`, {
            method: 'POST',
            headers: {
              'content-type': 'audio/wav',
              'x-jarvis-reference': encodeURIComponent(cmd.reference),
            },
            body: wavBlob,
          })
          const json = await res.json()
          if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
          setStatusMsg(`Saqlandi: ${json.file} (${json.durationSec}s, ${json.sampleRateHz}Hz/${json.channels}ch)`)
          await refresh()
        } catch (err) {
          setErrorMsg(`Saqlash xatosi: ${err instanceof Error ? err.message : String(err)}`)
          setStatusMsg('')
        }
      }
      recRef.current = mr
      mr.start()
      setActiveCmdId(cmd.id)
      setStatusMsg(`Yozilmoqda: "${cmd.reference}" (to‘xtatish uchun bosing, max 18s)`)
      capTimerRef.current = setTimeout(() => {
        stopRec()
      }, 18_000)
    } catch (err) {
      setErrorMsg(`Mikrofon xatosi: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const updateRefText = async (recId: string, nextText: string) => {
    await fetch(`${BRIDGE_HTTP_URL}/benchmark/reference`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: recId, reference: nextText }),
    })
    await refresh()
  }

  const deleteRec = async (recId: string) => {
    await fetch(`${BRIDGE_HTTP_URL}/benchmark/recording/${encodeURIComponent(recId)}`, { method: 'DELETE' })
    await refresh()
  }

  const runComparison = async () => {
    setErrorMsg('')
    setRunning(true)
    setStatusMsg('BASE → SMALL → MEDIUM ketma-ket solishtirilmoqda (faqat lokal CPU, 1–3 daqiqa)…')
    try {
      const res = await fetch(`${BRIDGE_HTTP_URL}/benchmark/run`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      setComparison(data)
      setStatusMsg('Benchmark yakunlandi! Production model o‘zgartirilmadi.')
    } catch (err) {
      setErrorMsg(`Benchmark xatosi: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setRunning(false)
    }
  }

  return (
    <div
      style={{
        position: 'fixed',
        inset: '24px',
        zIndex: 50,
        background: 'rgba(1, 10, 18, 0.96)',
        border: '1px solid rgba(0, 229, 255, 0.45)',
        borderRadius: '4px',
        padding: '16px',
        color: '#e6f8ff',
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: '12px',
        overflowY: 'auto',
        pointerEvents: 'auto',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
        <strong>REAL INSON O‘ZBEKCHA OVOZ BENCHMARK (15 BUYRUQ · FAQAT LOKAL)</strong>
        <button type="button" className="cmd-btn" onClick={onClose}>
          YOPISH ✕
        </button>
      </div>
      <div style={{ fontSize: '10px', color: '#8cc7d6', marginBottom: '10px' }}>
        Papka: {recordingDir} · AI orchestratorga yuborilmaydi · Cloudga yuklanmaydi · Production model o‘zgarmaydi
      </div>
      {statusMsg && <div style={{ color: '#5ef2b6', marginBottom: '8px' }}>{statusMsg}</div>}
      {errorMsg && <div style={{ color: '#ff7070', marginBottom: '8px' }}>{errorMsg}</div>}

      <div style={{ marginBottom: '14px' }}>
        <button
          type="button"
          className="cmd-btn"
          disabled={running || recordings.length === 0}
          onClick={() => void runComparison()}
        >
          {running ? 'SOLISHTIRILMOQDA…' : `BASE / SMALL / MEDIUM SOLISHTIRISH (${recordings.length} yozuv)`}
        </button>
      </div>

      {comparison && (
        <div style={{ marginBottom: '14px', padding: '10px', border: '1px solid rgba(0,229,255,0.3)' }}>
          <div style={{ marginBottom: '6px', color: '#5ef2b6' }}>NATIJA ({comparison.recordingCount} ta real yozuv)</div>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid rgba(255,255,255,0.2)' }}>
                <th>Model</th><th>Load</th><th>Peak RAM</th><th>Avg ms</th><th>WER</th><th>CER</th><th>Exact</th><th>Intent</th><th>Entity</th>
              </tr>
            </thead>
            <tbody>
              {['base', 'small', 'medium'].map((k) => {
                const m = comparison.models[k]
                if (!m || m.error) return <tr key={k}><td>{k.toUpperCase()}</td><td colSpan={8}>{m?.error ?? '—'}</td></tr>
                return (
                  <tr key={k}>
                    <td>{k.toUpperCase()}</td>
                    <td>{m.loadMs}ms</td>
                    <td>{m.peakRamMB ?? '—'} MB</td>
                    <td>{m.avgLatencyMs}ms</td>
                    <td>{m.avgWER}</td>
                    <td>{m.avgCER}</td>
                    <td>{m.exactPhraseRate}</td>
                    <td>{m.intentAccuracy}</td>
                    <td>{m.entityAccuracy}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {commands.map((cmd, idx) => {
        const takes = recordings.filter((r) => r.commandId === cmd.id)
        const isRec = activeCmdId === cmd.id
        return (
          <div key={cmd.id} style={{ padding: '8px', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <div>
                <span style={{ color: '#6fd8eb' }}>#{idx + 1} [{cmd.category}]</span>{' '}
                <strong>“{cmd.reference}”</strong>{' '}
                <span style={{ color: '#8cc7d6', fontSize: '10px' }}>
                  ({takes.length}/{cmd.maxTakes} yozuv{cmd.difficult ? ' · qiyin' : ''})
                </span>
              </div>
              <button
                type="button"
                className="cmd-btn"
                onClick={() => (isRec ? stopRec() : void startRec(cmd))}
              >
                {isRec ? '■ TO‘XTATISH' : '● YOZISH'}
              </button>
            </div>
            {takes.map((r) => (
              <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '6px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '10px', color: '#9ad3e0' }}>Take {r.take} ({r.durationSec}s)</span>
                <audio controls src={`${BRIDGE_HTTP_URL}/benchmark/audio/${encodeURIComponent(r.file)}`} style={{ height: '26px' }} />
                <input
                  type="text"
                  defaultValue={r.reference}
                  onBlur={(e) => {
                    if (e.target.value !== r.reference) void updateRefText(r.id, e.target.value)
                  }}
                  style={{ flex: 1, minWidth: '180px', background: '#031926', color: '#eaf9ff', border: '1px solid #1e5b6e', padding: '2px 6px', fontSize: '11px' }}
                />
                <button type="button" className="cmd-btn" onClick={() => void deleteRec(r.id)}>
                  ✕
                </button>
              </div>
            ))}
          </div>
        )
      })}
    </div>
  )
}
