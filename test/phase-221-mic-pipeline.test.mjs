import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import {
  MAX_STT_BYTES,
  MAX_STT_DURATION_SEC,
  detectContainerKind,
  validateWavBuffer,
} from '../bridge/speech/wav-validator.mjs'
import { SpeechService } from '../bridge/speech/speech-service.mjs'
import { loadLanguageConfig } from '../bridge/language/language-profile.mjs'

function makeTestWav({
  sampleRate = 16000,
  channels = 1,
  bitsPerSample = 16,
  audioFormat = 1,
  durationSec = 1,
  omitFmt = false,
  omitData = false,
  declareDataSize = null,
} = {}) {
  const bytesPerSample = bitsPerSample / 8
  const blockAlign = channels * bytesPerSample
  const byteRate = sampleRate * blockAlign
  const dataBytes = Math.round(durationSec * byteRate)
  const parts = []

  if (!omitFmt) {
    const fmt = Buffer.alloc(24)
    fmt.write('fmt ', 0, 'ascii')
    fmt.writeUInt32LE(16, 4)
    fmt.writeUInt16LE(audioFormat, 8)
    fmt.writeUInt16LE(channels, 10)
    fmt.writeUInt32LE(sampleRate, 12)
    fmt.writeUInt32LE(byteRate, 16)
    fmt.writeUInt16LE(blockAlign, 20)
    fmt.writeUInt16LE(bitsPerSample, 22)
    parts.push(fmt)
  }

  if (!omitData) {
    const dataHdr = Buffer.alloc(8)
    dataHdr.write('data', 0, 'ascii')
    dataHdr.writeUInt32LE(declareDataSize ?? dataBytes, 4)
    parts.push(dataHdr)
    parts.push(Buffer.alloc(dataBytes))
  }

  const body = Buffer.concat(parts)
  const riff = Buffer.alloc(12)
  riff.write('RIFF', 0, 'ascii')
  riff.writeUInt32LE(4 + body.length, 4)
  riff.write('WAVE', 8, 'ascii')
  return Buffer.concat([riff, body])
}

function makeFakeWebm(len = 2048) {
  const b = Buffer.alloc(len, 0xaa)
  b[0] = 0x1a
  b[1] = 0x45
  b[2] = 0xdf
  b[3] = 0xa3
  return b
}

function makeOfflineService(overrides = {}) {
  const cfg = loadLanguageConfig({
    JARVIS_DEFAULT_LANGUAGE: 'uz-Latn',
    JARVIS_OUTPUT_LANGUAGE: 'uz-Latn',
    GROQ_STT_ENABLED: 'false',
  })
  return new SpeechService({
    languageConfig: cfg,
    groqApiKey: 'mock-should-never-be-called',
    fetchImpl: async () => {
      throw new Error('SECURITY VIOLATION: Cloud STT fetch must NEVER be called!')
    },
    ...overrides,
  })
}

const SAMPLE_M1_WAV = join(homedir(), '.jarvis', 'voice-verify', 'uzbek-m1.wav')

test('Phase 2.2.1: validateWavBuffer accepts valid 16 kHz mono PCM WAV', () => {
  const wav = makeTestWav({ sampleRate: 16000, channels: 1, bitsPerSample: 16, durationSec: 1.5 })
  const info = validateWavBuffer(wav)
  assert.equal(info.audioFormat, 1)
  assert.equal(info.channels, 1)
  assert.equal(info.sampleRate, 16000)
  assert.equal(info.bitsPerSample, 16)
  assert.equal(info.durationSec, 1.5)
})

test('Phase 2.2.1: validateWavBuffer accepts 24 kHz WAV and IEEE float (format 3)', () => {
  const wav = makeTestWav({ sampleRate: 24000, channels: 1, bitsPerSample: 32, audioFormat: 3, durationSec: 0.5 })
  const info = validateWavBuffer(wav)
  assert.equal(info.audioFormat, 3)
  assert.equal(info.sampleRate, 24000)
})

test('Phase 2.2.1: validateWavBuffer rejects empty, short, corrupt, oversized, and unsupported WAVs', () => {
  assert.throws(() => validateWavBuffer(Buffer.alloc(0)), (e) => e.code === 'empty_audio')
  assert.throws(() => validateWavBuffer(Buffer.alloc(20)), (e) => e.code === 'corrupt_audio')
  assert.throws(() => validateWavBuffer(Buffer.from('NOT_A_WAV_FILE_AT_ALL_1234567890_1234567890_1234')), (e) => e.code === 'corrupt_audio')
  assert.throws(() => validateWavBuffer(makeTestWav({ omitFmt: true })), (e) => e.code === 'corrupt_audio')
  assert.throws(() => validateWavBuffer(makeTestWav({ omitData: true, durationSec: 0 })), (e) => e.code === 'corrupt_audio')
  assert.throws(() => validateWavBuffer(makeTestWav({ durationSec: 0 })), (e) => e.code === 'empty_audio')
  assert.throws(() => validateWavBuffer(makeTestWav({ durationSec: 1, declareDataSize: 9999999 })), (e) => e.code === 'corrupt_audio')
  assert.throws(() => validateWavBuffer(makeTestWav({ durationSec: 0.5, audioFormat: 6 })), (e) => e.code === 'unsupported_format')
  assert.throws(() => validateWavBuffer(makeTestWav({ durationSec: 0.5, channels: 4 })), (e) => e.code === 'unsupported_format')
  assert.throws(() => validateWavBuffer(makeTestWav({ durationSec: 0.5, sampleRate: 4000 })), (e) => e.code === 'unsupported_format')
  assert.throws(() => validateWavBuffer(makeTestWav({ durationSec: MAX_STT_DURATION_SEC + 1, sampleRate: 8000 })), (e) => e.code === 'oversized_audio')
  assert.throws(() => validateWavBuffer(Buffer.alloc(MAX_STT_BYTES + 1)), (e) => e.code === 'oversized_audio')
})

test('Phase 2.2.1: detectContainerKind identifies wav, webm, ogg, mp4, unknown', () => {
  assert.equal(detectContainerKind(makeTestWav({ durationSec: 0.2 }), 'audio/wav'), 'wav')
  assert.equal(detectContainerKind(makeFakeWebm(64), 'audio/webm;codecs=opus'), 'webm')
  const ogg = Buffer.alloc(32)
  ogg.write('OggS', 0, 'ascii')
  assert.equal(detectContainerKind(ogg, 'audio/ogg'), 'ogg')
  const mp4 = Buffer.alloc(32)
  mp4.write('ftyp', 4, 'ascii')
  assert.equal(detectContainerKind(mp4, 'audio/mp4'), 'mp4')
  assert.equal(detectContainerKind(Buffer.from('hello world 123456'), 'application/octet-stream'), 'unknown')
})

test('Phase 2.2.1: SpeechService refuses raw WebM/Opus when local Whisper is ready (no silent cloud fallback)', async () => {
  const svc = makeOfflineService()
  if (!svc.getStatus().stt.localReady) return
  let fetchCalled = false
  svc.fetch = async () => {
    fetchCalled = true
    throw new Error('Must not call cloud STT')
  }
  await assert.rejects(
    () => svc.transcribeAudio({ buffer: makeFakeWebm(), mimeType: 'audio/webm;codecs=opus' }),
    (err) => err.code === 'unsupported_format' && /WAV/i.test(err.message),
  )
  assert.equal(fetchCalled, false)
})

test('Phase 2.2.1: SpeechService rejects empty, oversized, unsupported MIME, and corrupt audio', async () => {
  const svc = makeOfflineService()
  await assert.rejects(
    () => svc.transcribeAudio({ buffer: Buffer.alloc(0), mimeType: 'audio/wav' }),
    (e) => e.code === 'empty_audio',
  )
  await assert.rejects(
    () => svc.transcribeAudio({ buffer: Buffer.alloc(MAX_STT_BYTES + 10), mimeType: 'audio/wav' }),
    (e) => e.code === 'oversized_audio',
  )
  await assert.rejects(
    () => svc.transcribeAudio({ buffer: Buffer.alloc(1024), mimeType: 'video/x-msvideo' }),
    (e) => e.code === 'unsupported_format',
  )
  await assert.rejects(
    () => svc.transcribeAudio({ buffer: Buffer.from('corrupt-random-bytes-0123456789'), mimeType: 'application/octet-stream' }),
    (e) => e.code === 'unsupported_format',
  )
  await assert.rejects(
    () => svc.transcribeAudio({ buffer: Buffer.from('corrupt-random-bytes-0123456789-padding-more'), mimeType: 'audio/wav' }),
    (e) => e.code === 'corrupt_audio',
  )
})

test('Phase 2.2.1: SpeechService respects AbortSignal cancellation before STT starts', async () => {
  const svc = makeOfflineService()
  const ac = new AbortController()
  ac.abort()
  await assert.rejects(
    () => svc.transcribeAudio({ buffer: makeTestWav({ durationSec: 0.5 }), mimeType: 'audio/wav', signal: ac.signal }),
    (e) => e.code === 'cancelled',
  )
})

test('Phase 2.2.1: Live local Whisper transcribes valid WAV completely offline (no cloud upload)', async (t) => {
  const svc = makeOfflineService()
  if (!svc.getStatus().stt.localReady || !existsSync(SAMPLE_M1_WAV)) {
    t.skip('Local Whisper model or verification WAV not present')
    return
  }
  const wav = readFileSync(SAMPLE_M1_WAV)
  try {
    const res = await svc.transcribeAudio({ buffer: wav, mimeType: 'audio/wav', requestedLanguage: 'uz' })
    assert.equal(res.provider, 'local-whisper')
    assert.equal(res.language, 'uz')
    assert.ok(typeof res.text === 'string' && res.text.trim().length > 0, `Expected non-empty Uzbek transcript, got: ${JSON.stringify(res)}`)
  } finally {
    svc.stop()
  }
})
