import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadLanguageConfig } from '../bridge/language/language-profile.mjs'
import { detectLanguage } from '../bridge/language/language-detection.mjs'
import { GIGAAM_MODEL_ID, LocalGigaamStt, PINNED_GIGAAM_SHA } from '../bridge/speech/gigaam-stt.mjs'
import { SpeechService } from '../bridge/speech/speech-service.mjs'

function makeDummyWav(seconds = 1, sr = 16000) {
  const dataBytes = seconds * sr * 2
  const buf = Buffer.alloc(44 + dataBytes)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sr, 24)
  buf.writeUInt32LE(sr * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataBytes, 40)
  return buf
}

test('Phase 2.2.15: rapid back-to-back Whisper completions NEVER preemptively cancel shadow GigaAM jobs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-p2215-'))
  const logPath = join(dir, 'shadow.jsonl')
  try {
    const cfg = loadLanguageConfig({
      JARVIS_GIGAAM_ENABLED: 'false',
      JARVIS_GIGAAM_SHADOW_MODE: 'true',
    })
    const g = new LocalGigaamStt({ shadowLogPath: logPath })
    g.getAvailability = () => ({ ready: true, model: GIGAAM_MODEL_ID, commitSha: PINNED_GIGAAM_SHA })
    let idx = 0
    const order = []
    g.transcribeWav = async (_buf, { signal }) => {
      const my = ++idx
      order.push(`start:${my}`)
      await new Promise((resolve) => setTimeout(resolve, my === 1 ? 60 : 20))
      if (signal?.aborted) {
        const e = new Error('STT cancelled.')
        e.code = 'cancelled'
        throw e
      }
      order.push(`end:${my}`)
      return {
        text: `shadow-${my}`,
        rawText: `shadow-${my}`,
        e2eText: `shadow-${my}`,
        scriptDetectedLanguage: 'uz-Latn',
        durationSec: 1.0,
        latencyMs: my === 1 ? 60 : 20,
        rtf: 0.06,
        memory: { rssMB: 4800, peakRssMB: 4810 },
      }
    }

    const svc = new SpeechService({ languageConfig: cfg, gigaamSttImpl: g })
    let w = 0
    svc.localStt.transcribeWav = async () => ({
      text: `whisper-${++w}`,
      language: 'uz',
      durationSec: 1.0,
      latencyMs: 5,
      provider: 'local-whisper',
      model: 'navai-uz/whisper-base-uzbek',
      avgLogProb: -0.2,
    })

    const p1 = svc.transcribeAudio({ buffer: makeDummyWav(1), mimeType: 'audio/wav', requestedLanguage: 'auto' })
    const p2 = svc.transcribeAudio({ buffer: makeDummyWav(1), mimeType: 'audio/wav', requestedLanguage: 'auto' })
    const p3 = svc.transcribeAudio({ buffer: makeDummyWav(1), mimeType: 'audio/wav', requestedLanguage: 'auto' })
    const [r1, r2, r3] = await Promise.all([p1, p2, p3])
    assert.deepEqual([r1.text, r2.text, r3.text], ['whisper-1', 'whisper-2', 'whisper-3'])

    // Wait for sequential shadow queue to finish naturally
    await new Promise((resolve) => setTimeout(resolve, 220))
    const m = svc.getStatus().stt.gigaam.shadowMetrics
    assert.equal(m.runs, 3)
    assert.equal(m.successes, 3)
    assert.equal(m.cancelled, 0)
    assert.equal(m.errors, 0)
    assert.deepEqual(order, ['start:1', 'end:1', 'start:2', 'end:2', 'start:3', 'end:3'])

    const rows = readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.equal(rows.length, 3)
    const ids = new Set(rows.map((r) => r.correlationId))
    assert.equal(ids.size, 3, 'Every shadow job MUST have a unique correlationId')
    assert.ok(rows.every((r) => r.terminalStatus === 'success' && r.cancellationReason === null))
    assert.ok(rows.every((r) => r.wavBase64 === undefined))
    svc.stop()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Phase 2.2.15: explicit cancelShadow() and timeout record structured terminalStatus & reason', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-p2215-c-'))
  const logPath = join(dir, 'shadow.jsonl')
  try {
    const cfg = loadLanguageConfig({
      JARVIS_GIGAAM_ENABLED: 'false',
      JARVIS_GIGAAM_SHADOW_MODE: 'true',
    })
    const g = new LocalGigaamStt({ shadowLogPath: logPath })
    g.getAvailability = () => ({ ready: true, model: GIGAAM_MODEL_ID, commitSha: PINNED_GIGAAM_SHA })
    let n = 0
    g.transcribeWav = async (_buf, { signal }) => {
      const my = ++n
      if (my === 1) {
        const e = new Error('GigaAM worker timed out after 50ms.')
        e.code = 'timeout'
        throw e
      }
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          const e = new Error('STT cancelled.')
          e.code = 'cancelled'
          e.reason = String(signal.reason)
          reject(e)
        }, { once: true })
      })
    }

    const svc = new SpeechService({ languageConfig: cfg, gigaamSttImpl: g })
    svc.localStt.transcribeWav = async () => ({
      text: 'ok', language: 'uz', durationSec: 1.0, latencyMs: 5,
      provider: 'local-whisper', model: 'navai-uz/whisper-base-uzbek', avgLogProb: -0.2,
    })

    await svc.transcribeAudio({ buffer: makeDummyWav(1), mimeType: 'audio/wav' })
    await new Promise((r) => setTimeout(r, 30))
    await svc.transcribeAudio({ buffer: makeDummyWav(1), mimeType: 'audio/wav' })
    await svc.transcribeAudio({ buffer: makeDummyWav(1), mimeType: 'audio/wav' })
    svc.cancelShadow('explicit_stop')
    await new Promise((r) => setTimeout(r, 30))

    const rows = readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.equal(rows.length, 3)
    assert.equal(rows[0].terminalStatus, 'timeout')
    assert.equal(rows[0].cancellationReason, 'worker_timeout')
    assert.ok(rows.slice(1).every((r) => r.terminalStatus === 'cancelled' && r.cancellationReason === 'explicit_stop'))
    svc.stop()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Phase 2.2.15: logger failure surfaces logWriteFailures & lastLogError instead of failing silently', () => {
  // Invalid file path (parent path is a regular file on Windows or null byte)
  const g = new LocalGigaamStt({ shadowLogPath: 'Z:\0invalid\shadow.jsonl' })
  const res = g.recordShadowComparison({ primaryText: 'test', shadowText: 'test' })
  assert.equal(res, null)
  assert.equal(g.logWriteFailures, 1)
  assert.ok(g.lastLogError)
})

test('Phase 2.2.15: Russian + Latin tech/app names classify as ru (not uz-ru / uz-Latn), keeping UZ mixed intact', () => {
  const ru1 = detectLanguage('Привет, Джарвис. Проверь оперативную память компьютера и открой Telegram.')
  assert.equal(ru1.language, 'ru')
  assert.equal(ru1.mixed, true)

  const ru2 = detectLanguage('Привет, Джарвис. Открой Chrome.')
  assert.equal(ru2.language, 'ru')

  const ru3 = detectLanguage('Открой Telegram.')
  assert.equal(ru3.language, 'ru')

  // Uzbek + English & Uzbek + Russian MUST remain intact
  const uzen = detectLanguage("Telegramni och va Chrome'ni ko'rsat")
  assert.equal(uzen.language, 'uz-en')
  assert.equal(uzen.mixed, true)

  const uzru = detectLanguage('Salom, памятьни текшир')
  assert.equal(uzru.language, 'uz-ru')
  assert.equal(uzru.mixed, true)

  // English unchanged
  const en = detectLanguage('Hello, Jarvis, please check my computer memory and open Chrome browser.')
  assert.equal(en.language, 'en')
})
