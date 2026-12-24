import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadLanguageConfig } from '../bridge/language/language-profile.mjs'
import {
  GIGAAM_MODEL_ID,
  LocalGigaamStt,
  PINNED_GIGAAM_SHA,
  checkGigaamAvailability,
} from '../bridge/speech/gigaam-stt.mjs'
import { SpeechService } from '../bridge/speech/speech-service.mjs'

function makeDummyWav(seconds = 1, sr = 16000) {
  const numSamples = seconds * sr
  const dataBytes = numSamples * 2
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

test('Phase 2.2.13: GigaAM feature flags default to FALSE and production stays Whisper Base', () => {
  const cfg = loadLanguageConfig({})
  assert.equal(cfg.stt.provider, 'whisper')
  assert.equal(cfg.stt.gigaamEnabled, false)
  assert.equal(cfg.stt.gigaamShadowMode, false)

  const avail = checkGigaamAvailability()
  assert.equal(avail.model, GIGAAM_MODEL_ID)
  assert.equal(avail.commitSha, PINNED_GIGAAM_SHA)
  assert.equal(avail.language, 'auto')
  assert.equal(avail.ready, true, 'Installed isolated GigaAM model & venv-gigaam must be ready')

  const svc = new SpeechService({ languageConfig: cfg })
  const status = svc.getStatus()
  assert.equal(status.stt.provider, 'local-whisper')
  assert.equal(status.stt.model, 'navai-uz/whisper-base-uzbek')
  assert.equal(status.stt.gigaam.enabled, false)
  assert.equal(status.stt.gigaam.shadowMode, false)
  assert.equal(status.stt.gigaam.activeAsProduction, false)
  assert.equal(status.stt.gigaam.commitSha, PINNED_GIGAAM_SHA)
  svc.stop()
})

test('Phase 2.2.13: shadow mode keeps Whisper Base as sole response and logs metadata only (no audio bytes)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-shadow-'))
  const logPath = join(dir, 'shadow.jsonl')
  try {
    const cfg = loadLanguageConfig({
      JARVIS_GIGAAM_ENABLED: 'false',
      JARVIS_GIGAAM_SHADOW_MODE: 'true',
    })
    let shadowCalls = 0
    const mockGigaam = new LocalGigaamStt({ shadowLogPath: logPath })
    mockGigaam.getAvailability = () => ({
      ready: true,
      pythonReady: true,
      workerReady: true,
      modelReady: true,
      model: GIGAAM_MODEL_ID,
      commitSha: PINNED_GIGAAM_SHA,
    })
    mockGigaam.transcribeWav = async (_buf, opts) => {
      shadowCalls++
      assert.equal(opts.language, 'auto')
      return {
        text: 'Telegramni och.',
        rawText: 'telegramni och',
        e2eText: 'Telegramni och.',
        scriptDetectedLanguage: 'uz-Latn',
        durationSec: 1.0,
        latencyMs: 620,
        rtf: 0.62,
        memory: { rssMB: 4800, peakRssMB: 4850 },
      }
    }

    const svc = new SpeechService({ languageConfig: cfg, gigaamSttImpl: mockGigaam })
    svc.localStt.transcribeWav = async () => ({
      text: 'telegramni och',
      language: 'uz',
      durationSec: 1.0,
      latencyMs: 910,
      provider: 'local-whisper',
      model: 'navai-uz/whisper-base-uzbek',
      avgLogProb: -0.35,
    })

    const out = await svc.transcribeAudio({
      buffer: makeDummyWav(1),
      mimeType: 'audio/wav',
      requestedLanguage: 'auto',
      sourceType: 'unit_test',
    })
    // Single response comes strictly from Whisper Base!
    assert.equal(out.provider, 'local-whisper')
    assert.equal(out.text, 'telegramni och')

    await svc._shadowInFlight
    assert.equal(shadowCalls, 1)

    const lines = readFileSync(logPath, 'utf8').trim().split('\n')
    assert.equal(lines.length, 1)
    const entry = JSON.parse(lines[0])
    assert.equal(entry.primaryProvider, 'local-whisper')
    assert.equal(entry.shadowProvider, 'local-gigaam')
    assert.equal(entry.shadowCommitSha, PINNED_GIGAAM_SHA)
    assert.equal(entry.shadowText, 'Telegramni och.')
    assert.equal(entry.wavBase64, undefined, 'Raw audio MUST NEVER be persisted in shadow JSONL')
    assert.equal(entry.audio, undefined)
    svc.stop()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Phase 2.2.13: AbortSignal cancels cleanly and manualStopLatch stays preserved in VoiceSessionController', async () => {
  const g = new LocalGigaamStt()
  const ac = new AbortController()
  ac.abort()
  g.ensureStarted = async () => ({ event: 'ready' })
  await assert.rejects(
    () => g.transcribeWav(makeDummyWav(1), { signal: ac.signal }),
    (err) => err.code === 'cancelled',
  )
  g.stop()

  // Verify VoiceSessionController manualStopLatch invariant was untouched
  const vsc = readFileSync(join(process.cwd(), 'src', 'lib', 'voice-session-controller.ts'), 'utf8')
  assert.match(vsc, /manualStopLatch/)
  assert.match(vsc, /stopSession/)
})

test('Phase 2.2.14: SpeechService.stop() aborts in-flight shadow work & shadow failure NEVER breaks Whisper', async () => {
  const cfg = loadLanguageConfig({
    JARVIS_GIGAAM_ENABLED: 'false',
    JARVIS_GIGAAM_SHADOW_MODE: 'true',
  })
  let aborted = false
  const failingShadow = new LocalGigaamStt()
  failingShadow.getAvailability = () => ({ ready: true })
  failingShadow.recordShadowComparison = () => null
  failingShadow.transcribeWav = async (_buf, { signal }) => {
    signal?.addEventListener('abort', () => { aborted = true }, { once: true })
    await new Promise((r) => setTimeout(r, 80))
    throw new Error('Simulated GigaAM crash')
  }
  const svc = new SpeechService({ languageConfig: cfg, gigaamSttImpl: failingShadow })
  svc.localStt.transcribeWav = async () => ({
    text: 'salom jarvis',
    language: 'uz',
    durationSec: 1.0,
    latencyMs: 500,
    provider: 'local-whisper',
    model: 'navai-uz/whisper-base-uzbek',
    avgLogProb: -0.2,
  })
  const res = await svc.transcribeAudio({ buffer: makeDummyWav(1), mimeType: 'audio/wav', requestedLanguage: 'auto' })
  assert.equal(res.provider, 'local-whisper')
  assert.equal(res.text, 'salom jarvis')
  svc.stop()
  assert.equal(aborted, true, 'stop() MUST abort active GigaAM shadow request')
  await svc._shadowInFlight
  const m = svc.getStatus().stt.gigaam.shadowMetrics
  assert.equal(m.cancelled, 1)
  assert.equal(m.lastCancellationReason, 'session_shutdown')
})
