import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { hasRepetitionLoop, validateTranscriptQuality } from '../bridge/speech/transcript-validator.mjs'
import { SpeechService } from '../bridge/speech/speech-service.mjs'
import { loadLanguageConfig } from '../bridge/language/language-profile.mjs'
import { GapiringEdgeTts, checkGapiringAvailability } from '../bridge/speech/gapiring-tts.mjs'

function makeSilenceWav(durationSec = 2, sampleRate = 16000) {
  const dataBytes = Math.round(durationSec * sampleRate * 2)
  const buf = Buffer.alloc(44 + dataBytes)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataBytes, 40)
  return buf
}

test('Voice Quality Gate: rejects silence, too_short, clipping, hallucinations, repetition loops, and low avgLogProb', () => {
  assert.equal(validateTranscriptQuality({ text: 'random text', audioQuality: { verdict: 'no_speech', rms: 0.001 } }).accepted, false)
  assert.equal(validateTranscriptQuality({ text: 'random text', audioQuality: { verdict: 'too_short' } }).accepted, false)
  assert.equal(validateTranscriptQuality({ text: 'random text', audioQuality: { verdict: 'clipped', clipRatio: 0.12 } }).accepted, false)
  assert.equal(validateTranscriptQuality({ text: '' }).status, 'no_speech')
  assert.equal(validateTranscriptQuality({ text: 'a' }).accepted, false)
  assert.equal(validateTranscriptQuality({ text: 'salom dunyo', avgLogProb: -1.45 }).status, 'uncertain')
  assert.equal(validateTranscriptQuality({ text: 'oʻy oʻy' }).accepted, false)
  assert.equal(validateTranscriptQuality({ text: 'Thank you for watching please subscribe' }).accepted, false)
  assert.equal(validateTranscriptQuality({ text: 'редактор субтитров' }).accepted, false)
  assert.equal(hasRepetitionLoop('salom salom salom salom'), true)
  assert.equal(validateTranscriptQuality({ text: 'salom salom salom salom' }).accepted, false)

  const ok = validateTranscriptQuality({
    text: 'Assalomu alaykum, JARVIS. Kompyuterimning xotirasini tekshir.',
    audioQuality: { verdict: 'ok', rms: 0.09, clipRatio: 0.0 },
    avgLogProb: -0.35,
  })
  assert.equal(ok.accepted, true)
  assert.equal(ok.status, 'ok')
})

test('VAD & TTS static safety invariants: hard 18s wall-clock cap + singleton playback manager + Uzbek stop button', () => {
  const vadSrc = readFileSync(join(process.cwd(), 'src', 'lib', 'vad.ts'), 'utf8')
  assert.match(vadSrc, /MAX_COMMAND_MS\s*=\s*18000/)
  assert.match(vadSrc, /hardCapTimer\s*=\s*setTimeout/)
  assert.match(vadSrc, /fallbackTimer\s*=\s*setInterval/)
  assert.match(vadSrc, /onDurationLimit/)

  const ttsSrc = readFileSync(join(process.cwd(), 'src', 'lib', 'tts.ts'), 'utf8')
  assert.match(ttsSrc, /activeSpeakerCancel/)
  assert.match(ttsSrc, /claimMessageId/)
  assert.match(ttsSrc, /stopAllSpeaking/)
  assert.match(ttsSrc, /gapiring-edge-v2 \(m1\)/)
  assert.match(ttsSrc, /Inglizcha brauzer ovoziga o'tilmadi/)

  const appSrc = readFileSync(join(process.cwd(), 'src', 'App.tsx'), 'utf8')
  assert.match(appSrc, /onStopSpeaking=\{(?:silence|handleStopAll|handleStopSpeaking)\}/)
  assert.match(appSrc, /onStopTask=\{handleStopTask\}/)
  assert.match(appSrc, /messageId:\s*turnId/)
})

test('Live local Whisper worker: silence produces ZERO hallucination; real WAV reports measured quality & avgLogProb', async (t) => {
  const cfg = loadLanguageConfig({ JARVIS_DEFAULT_LANGUAGE: 'uz-Latn', GROQ_STT_ENABLED: 'false' })
  const svc = new SpeechService({ languageConfig: cfg })
  const samplePath = join(homedir(), '.jarvis', 'voice-verify', 'uzbek-m1.wav')
  if (!svc.getStatus().stt.localReady || !existsSync(samplePath)) {
    t.skip('Local Whisper model or verification WAV missing')
    return
  }
  try {
    // 1. Pure silence MUST be rejected with ZERO hallucination
    const silRes = await svc.transcribeAudio({ buffer: makeSilenceWav(2.0), mimeType: 'audio/wav', requestedLanguage: 'uz' })
    assert.equal(silRes.text, '')
    assert.equal(silRes.accepted, false)
    assert.equal(silRes.qualityStatus, 'no_speech')
    assert.equal(silRes.avgLogProb, null)
    assert.equal(silRes.audioQuality.verdict, 'no_speech')

    // 2. Real Uzbek audio returns measured waveform metrics + real avgLogProb (NOT fabricated)
    const wav = readFileSync(samplePath)
    const res = await svc.transcribeAudio({ buffer: wav, mimeType: 'audio/wav', requestedLanguage: 'uz' })
    console.log('[LIVE WHISPER QUALITY]', JSON.stringify({
      text: res.text,
      accepted: res.accepted,
      qualityStatus: res.qualityStatus,
      avgLogProb: res.avgLogProb,
      audioQuality: res.audioQuality,
      latencyMs: res.latencyMs,
    }))
    assert.equal(res.provider, 'local-whisper')
    assert.equal(res.audioQuality.origSampleRate, 24000)
    assert.equal(res.audioQuality.sampleRateHz, 16000)
    assert.equal(res.audioQuality.verdict, 'ok')
    assert.equal(typeof res.avgLogProb, 'number')
    assert.ok(res.avgLogProb <= 0 && res.avgLogProb > -10)
    assert.ok(res.text.trim().length > 0)
  } finally {
    svc.stop()
  }
})

test('Live Gapiring worker: concurrent synthesis requests serialize cleanly with single active worker and cancel safely', async (t) => {
  if (!checkGapiringAvailability().ready) {
    t.skip('Gapiring Edge v2 not ready')
    return
  }
  const tts = new GapiringEdgeTts({ timeoutMs: 30_000 })
  try {
    const [r1, r2] = await Promise.all([
      tts.synthesizeWav('Birinchi xabar.', { voice: 'm1' }),
      tts.synthesizeWav('Ikkinchi xabar.', { voice: 'm1' }),
    ])
    assert.equal(r1.voice, 'm1')
    assert.equal(r2.voice, 'm1')
    assert.ok(r1.buffer.length > 10_000 && r2.buffer.length > 10_000)
    assert.equal(tts.spawnCount, 1, 'Serialized queue should reuse a single worker without spawning duplicates')
  } finally {
    await tts.shutdown()
  }
})
