// Phase 2.1 — Uzbek Intelligence automated test suite.
// Covers: all 8 bridge/language modules, 60-case Uzbek eval dataset,
// Latin/Cyrillic transliteration with entity protection, Uzbek system prompts,
// STT/TTS guards (Groq disabled by default, language=uz, no silent English fallback),
// Uzbek Windows command intent routing, and memory continuity across switches.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { loadLanguageConfig, normalizeLanguageCode, toPublicLanguageConfig } from '../bridge/language/language-profile.mjs'
import { normalizeUzbekText } from '../bridge/language/uzbek-normalizer.mjs'
import { cyrillicToLatin, latinToCyrillic, convertUzbekScript } from '../bridge/language/uzbek-transliteration.mjs'
import { computeCER, computeWER, normalizeForSpeech } from '../bridge/language/text-normalizer.mjs'
import { detectLanguage } from '../bridge/language/language-detection.mjs'
import { detectLanguageSwitchRequest, detectMultilingualIntent, resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { buildUzbekSystemPrompt } from '../bridge/language/uzbek-prompt.mjs'
import { AudioCache, GROQ_TRANSCRIPTION_URL, SpeechService } from '../bridge/speech/speech-service.mjs'
import { AgentOrchestrator } from '../bridge/ai/orchestrator.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'

const dataset = JSON.parse(readFileSync(new URL('./fixtures/uzbek-eval-dataset.json', import.meta.url), 'utf8'))

test('language config defaults to uz-Latn and disables Groq STT fallback by default', () => {
  const cfg = loadLanguageConfig({})
  assert.equal(cfg.defaultLanguage, 'uz-Latn')
  assert.equal(cfg.outputLanguage, 'uz-Latn')
  assert.equal(cfg.allowLanguageSwitch, true)
  assert.equal(cfg.uiLanguage, 'uz-Latn')
  assert.equal(cfg.inputLanguage, 'auto')
  assert.equal(cfg.stt.forceLanguage, null)
  assert.equal(cfg.stt.task, 'transcribe')
  assert.equal(cfg.stt.groqEnabled, false)
  assert.equal(cfg.stt.persistAudio, false)
  assert.equal(cfg.stt.localModelCandidate, 'navai-uz/whisper-base-uzbek')
  assert.equal(cfg.tts.localModelCandidate, 'Gapiring Edge v2')

  assert.equal(normalizeLanguageCode('kirill'), 'uz-Cyrl')
  assert.equal(normalizeLanguageCode('uz'), 'uz-Latn')
  const pub = toPublicLanguageConfig(cfg)
  assert.equal(pub.speechLangTag, 'uz-UZ')
  assert.deepEqual(pub.supported, ['uz-Latn', 'uz-Cyrl', 'en', 'auto'])
})

test('Uzbek normalization fixes apostrophes and spelling variants while preserving identifiers and URLs', () => {
  const res = normalizeUzbekText('Hrom’ni och va https://example.com/a_b?x=1 yoki C:\\Users\\test\\report.pdf faylini `package.json` bilan koʻrsat.')
  assert.match(res.normalized, /Chrome'ni/)
  assert.match(res.normalized, /ko'rsat\./)
  assert.ok(res.normalized.includes('https://example.com/a_b?x=1'))
  assert.ok(res.normalized.includes('C:\\Users\\test\\report.pdf'))
  assert.ok(res.normalized.includes('`package.json`'))
  assert.ok(res.variantsApplied >= 1)
})

test('Latin <-> Cyrillic transliteration protects product names, paths, URLs, and code identifiers', () => {
  const cyr = latinToCyrillic("JARVIS, Chrome'ni och va `package.json` bilan PDF fayllarni ko'rsat.")
  assert.match(cyr, /JARVIS/)
  assert.match(cyr, /Chrome/)
  assert.match(cyr, /`package\.json`/)
  assert.match(cyr, /PDF/)
  assert.match(cyr, /кўрсат/)

  const lat = cyrillicToLatin('Компьютеримнинг хотирасини текшир ва PDF файлларни топ.')
  assert.match(lat, /PDF/)
  assert.match(lat, /xotirasini tekshir/i)
  assert.match(lat, /fayllarni top/i)

  assert.equal(convertUzbekScript('Salom', 'en'), 'Salom')
})

test('WER and CER metrics + speech text normalization handle Uzbek text cleanly', () => {
  assert.equal(computeWER("JARVIS, Chrome'ni och.", "jarvis chrome'ni och"), 0)
  assert.ok(computeWER("Ish stolimdagi PDF fayllarni top", "Ish stolimdagi fayllarni top") > 0)
  assert.equal(computeCER("O'zbekcha", "o’zbekcha"), 0)
  assert.equal(normalizeForSpeech('**Salom** https://example.com `ok`!'), 'Salom ok!')
})

test('60-case Uzbek evaluation dataset achieves high intent, language, and entity accuracy', () => {
  assert.ok(dataset.length >= 50, `Expected >=50 cases, got ${dataset.length}`)
  let intentHits = 0
  let langHits = 0
  let entityTotal = 0
  let entityHits = 0

  for (const row of dataset) {
    const det = detectLanguage(row.text)
    const intent = detectMultilingualIntent(row.text)
    if (intent === row.intent) intentHits++
    if (det.language === row.lang) langHits++
    const norm = normalizeUzbekText(row.text).normalized
    for (const ent of row.entities) {
      entityTotal++
      if (norm.includes(ent)) entityHits++
    }
  }

  const intentAcc = intentHits / dataset.length
  const langAcc = langHits / dataset.length
  const entityAcc = entityTotal ? entityHits / entityTotal : 1

  assert.ok(intentAcc >= 0.85, `Intent accuracy too low: ${(intentAcc * 100).toFixed(1)}%`)
  assert.ok(langAcc >= 0.85, `Language detection accuracy too low: ${(langAcc * 100).toFixed(1)}%`)
  assert.ok(entityAcc >= 0.98, `Entity preservation too low: ${(entityAcc * 100).toFixed(1)}%`)
})

test('language router resolves explicit switches and Uzbek Windows tool commands without English translation', () => {
  assert.equal(detectLanguageSwitchRequest('inglizcha gapir'), 'en')
  assert.equal(detectLanguageSwitchRequest('кириллчада ёзинг'), 'uz-Cyrl')
  assert.equal(detectLanguageSwitchRequest("o'zbekcha javob ber"), 'uz-Latn')

  const turn = resolveLanguageTurn({
    userText: "Excel dasturini ochib yangi jadval yarat.",
    preferredLanguage: 'uz-Latn',
  })
  assert.equal(turn.outputLanguage, 'uz-Latn')
  assert.equal(turn.intent, 'open_resource')

  const uzPrompt = buildUzbekSystemPrompt({ outputLanguage: 'uz-Latn', allowWrites: false })
  assert.match(uzPrompt, /O'zbek tili \(Lotin yozuvi/)
  assert.match(uzPrompt, /ALLOW_WRITES=false/)
  assert.match(uzPrompt, /avval ingliz tiliga tarjima qilmang/i)
})

test('SpeechService disables Groq STT by default, enforces transcriptions endpoint & language=uz, and never silently switches to English', async () => {
  const cfgDisabled = loadLanguageConfig({})
  const svcDisabled = new SpeechService({
    languageConfig: cfgDisabled,
    groqApiKey: 'gsk_fake',
    ttsRuntimeDir: 'C:\\__jarvis_nonexistent__\\tts-runtime',
    gapiringModelDir: 'C:\\__jarvis_nonexistent__\\gapiring',
    whisperPythonPath: 'C:\\__jarvis_nonexistent__\\python.exe',
    whisperModelDir: 'C:\\__jarvis_nonexistent__\\whisper',
  })
  const status = svcDisabled.getStatus()
  assert.equal(status.stt.groqFallback.enabled, false)
  assert.equal(status.stt.groqFallback.ready, false)
  assert.equal(status.stt.groqFallback.endpoint, GROQ_TRANSCRIPTION_URL)
  assert.match(status.stt.blocker, /GROQ_STT_ENABLED=false/)
  assert.match(status.tts.blocker, /Gapiring Edge v2/)

  await assert.rejects(
    () => svcDisabled.transcribeAudio({ buffer: Buffer.alloc(2048, 1), requestedLanguage: 'uz' }),
    (err) => err.code === 'uzbek_stt_unavailable',
  )

  // With explicit opt-in, verify POST hits /audio/transcriptions (NOT /translations) with language=uz.
  let seenUrl = ''
  let seenLang = ''
  const cfgEnabled = loadLanguageConfig({ GROQ_STT_ENABLED: 'true', GROQ_STT_MODEL: 'whisper-large-v3' })
  const svcEnabled = new SpeechService({
    languageConfig: cfgEnabled,
    groqApiKey: 'gsk_test_only',
    ttsRuntimeDir: 'C:\\__jarvis_nonexistent__\\tts-runtime',
    gapiringModelDir: 'C:\\__jarvis_nonexistent__\\gapiring',
    whisperPythonPath: 'C:\\__jarvis_nonexistent__\\python.exe',
    whisperModelDir: 'C:\\__jarvis_nonexistent__\\whisper',
    fetchImpl: async (url, init) => {
      seenUrl = url
      seenLang = init.body.get('language')
      return new Response(JSON.stringify({ text: "JARVIS, Chrome'ni och.", language: 'uz', duration: 1.8 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  const validWav = Buffer.alloc(44 + 3200)
  validWav.write('RIFF', 0, 'ascii')
  validWav.writeUInt32LE(36 + 3200, 4)
  validWav.write('WAVE', 8, 'ascii')
  validWav.write('fmt ', 12, 'ascii')
  validWav.writeUInt32LE(16, 16)
  validWav.writeUInt16LE(1, 20)
  validWav.writeUInt16LE(1, 22)
  validWav.writeUInt32LE(16000, 24)
  validWav.writeUInt32LE(32000, 28)
  validWav.writeUInt16LE(2, 32)
  validWav.writeUInt16LE(16, 34)
  validWav.write('data', 36, 'ascii')
  validWav.writeUInt32LE(3200, 40)
  for (let i = 0; i < 1600; i++) validWav.writeInt16LE(Math.round(0.25 * Math.sin((2 * Math.PI * 300 * i) / 16000) * 32767), 44 + i * 2)
  const out = await svcEnabled.transcribeAudio({ buffer: validWav, mimeType: 'audio/wav', requestedLanguage: 'uz' })
  assert.equal(seenUrl, GROQ_TRANSCRIPTION_URL)
  assert.equal(seenLang, 'uz')
  assert.equal(out.text, "JARVIS, Chrome'ni och.")
  assert.equal(out.provider, 'groq-whisper')

  // Audio LRU cache bounds work cleanly
  const cache = new AudioCache({ maxEntries: 2, maxBytes: 100 })
  assert.equal(cache.set('a', Buffer.alloc(40)), true)
  assert.equal(cache.set('b', Buffer.alloc(40)), true)
  assert.equal(cache.set('c', Buffer.alloc(40)), true)
  assert.equal(cache.get('a'), null)
  assert.ok(cache.get('c'))
})

test('AgentOrchestrator preserves Uzbek memory continuity and sends Uzbek system prompt across provider switches', async () => {
  const seenPrompts = []
  const seenMessages = []
  let callNum = 0
  const fakeRouter = {
    chat: async ({ systemPrompt, messages }) => {
      callNum++
      seenPrompts.push(systemPrompt)
      seenMessages.push(messages.map((m) => m.content))
      return {
        text: callNum === 1 ? "Tizim xotirasi tekshirildi." : "Oldingi savolingiz xotira haqida edi.",
        provider: callNum === 1 ? 'openrouter' : 'groq',
        model: callNum === 1 ? 'openrouter/free' : 'openai/gpt-oss-120b',
        toolCalls: [],
        usage: { promptTokens: 10, completionTokens: 8, totalTokens: 18 },
      }
    },
  }
  const memory = new MemoryStore()
  const orch = new AgentOrchestrator({
    router: fakeRouter,
    memory,
    toolRegistry: null,
    useUzbekPrompt: true,
    defaultLanguage: 'uz-Latn',
    fastLocalRouting: false,
    allowWrites: false,
  })

  const t1 = await orch.runTurn({ userText: "Kompyuterimning xotirasini tekshir." })
  assert.equal(t1.intent, 'system_inspect')
  assert.equal(t1.language.output, 'uz-Latn')
  assert.match(seenPrompts[0], /O'zbek tili \(Lotin yozuvi/)

  const t2 = await orch.runTurn({ userText: "Oldingi savolim nima edi?" })
  assert.equal(t2.provider, 'groq')
  assert.ok(seenMessages[1].some((c) => c.includes('xotirasini tekshir')))
  assert.match(seenPrompts[1], /O'zbek tili \(Lotin yozuvi/)
})
