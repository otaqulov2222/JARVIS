import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { toSpokenUzbek } from '../bridge/language/uzbek-tts-lexicon.mjs'
import { shouldAutoGroundQuery } from '../bridge/web-knowledge.mjs'
import { AgentOrchestrator } from '../bridge/ai/orchestrator.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { SpeechService } from '../bridge/speech/speech-service.mjs'
import { GapiringEdgeTts } from '../bridge/speech/gapiring-tts.mjs'

const ROOT = process.cwd()

test('Colloquial Uzbek pronouns route to capability_query and NEVER hit web search', async () => {
  const cases = [
    'sani kim yaratdi',
    'Sani kim yasadi?',
    'sani kim tuzdi',
    'sani kim qurdi',
    'san kimsan',
    'sani egang kim',
    'sani dasturching kim',
    'mani ismim kim',
    'man kimman',
    'kim sani yaratgan',
    'seni kim yaratdi',
  ]
  for (const q of cases) {
    const turn = resolveLanguageTurn({ userText: q, preferredLanguage: 'uz-Latn', defaultLanguage: 'uz-Latn', allowLanguageSwitch: true })
    assert.equal(turn.intent, 'capability_query', `Expected capability_query for "${q}", got "${turn.intent}"`)
    assert.equal(shouldAutoGroundQuery(q, turn.intent), false, `Must NOT auto-ground "${q}"`)
  }

  const orch = new AgentOrchestrator({
    memory: new MemoryStore(),
    router: {
      async generate() {
        throw new Error('LLM/web search must not be called for owner question!')
      },
    },
    toolRegistry: {
      listSchemas() { return [] },
      async execute() { throw new Error('Tool must not be called for owner question!') },
    },
    useUzbekPrompt: true,
  })
  const res = await orch.runTurn({ userText: 'sani kim yaratdi' })
  assert.equal(res.text, 'Men JARVISman. Egam va dasturchim — Firdavs.')
  assert.equal(res.spokenText, 'Men Jarvisman. Egam va dasturchim, Firdavs.')
  assert.deepEqual(res.tools, [])

  // Real Whisper-Uzbek acoustic variants of "Salom Jarvis" must route to greeting,
  // while football phrases like "Milan derbisi" MUST NOT be hijacked!
  for (const greet of ['salom javis', 'salom derbisi', 'salom jarbis', 'Salom Jarvis']) {
    const gt = resolveLanguageTurn({ userText: greet, preferredLanguage: 'uz-Latn', defaultLanguage: 'uz-Latn', allowLanguageSwitch: true })
    assert.equal(gt.intent, 'greeting', `Expected greeting for "${greet}", got "${gt.intent}"`)
  }
  const footballTrap = resolveLanguageTurn({ userText: 'Milan derbisi qachon', preferredLanguage: 'uz-Latn', defaultLanguage: 'uz-Latn', allowLanguageSwitch: true })
  assert.notEqual(footballTrap.intent, 'greeting')
  assert.notEqual(footballTrap.intent, 'wake_word')
})

test('Uzbek TTS lexicon smooths dashes, JARVIS suffixes, and tech words without breaking numbers', () => {
  const owner = toSpokenUzbek('Men JARVISman. Egam va dasturchim — Firdavs.')
  assert.equal(owner, 'Men Jarvisman. Egam va dasturchim, Firdavs.')
  assert.equal(owner.includes('—'), false)

  const tech = toSpokenUzbek('Gmail, Google Chrome, Wi-Fi, Cursor, PowerShell, ChatGPT, AI va IT yangiliklari: 28-dekabr.')
  assert.ok(tech.includes('Jimeyl'), tech)
  assert.ok(tech.includes('Gugl Xrom'), tech)
  assert.ok(tech.includes('Vay-fay'), tech)
  assert.ok(tech.includes('Kursor'), tech)
  assert.ok(tech.includes('Pauer Shell'), tech)
  assert.ok(tech.includes('Chat Ji-Pi-Ti'), tech)
  assert.ok(tech.includes('Ey-Ay'), tech)
  assert.ok(tech.includes('Ay-Ti'), tech)
  assert.ok(tech.includes('yigirma sakkizinchi dekabr'), tech)

  // Must keep blocking pure JSON and internal tool tokens.
  assert.equal(toSpokenUzbek('{"tool":"browser_close"}'), '')
  assert.equal(toSpokenUzbek('PLAYBACK_VERIFIED browser_media_control'), '')
})

test('SpeechService prepareStreamSpeech serves cached WAV instantaneously and rejects unsafe text', async () => {
  const svc = new SpeechService({
    languageConfig: {
      defaultLanguage: 'uz-Latn',
      outputLanguage: 'uz-Latn',
      stt: { gigaamEnabled: false, gigaamShadowMode: false, provider: 'whisper' },
      tts: { preferredVoice: 'm1', preferredSpeed: 1.0 },
    },
  })
  const wav = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ')
  svc.ttsCache.set('m1:assistant_formal:neutral::Eshitaman, boshliq.', wav, 'audio/wav')

  const hit = await svc.prepareStreamSpeech({ text: 'Eshitaman, boshliq.' })
  assert.equal(hit.cached, true)
  assert.equal(hit.latencyMs, 0)
  assert.equal(hit.contentType, 'audio/wav')
  assert.equal(svc.metrics.ttsCacheHits, 1)

  await assert.rejects(
    () => svc.prepareStreamSpeech({ text: '{"raw":true}' }),
    (err) => err?.code === 'empty_spoken_text',
  )
})

test('GapiringEdgeTts uses multi-thread WASM default and exposes prewarm()', () => {
  const tts = new GapiringEdgeTts()
  assert.ok(tts.threads >= 2 && tts.threads <= 4, `Unexpected threads: ${tts.threads}`)
  assert.equal(typeof tts.prewarm, 'function')
})

test('Push-to-Talk, near-field DSP mic isolation, and streaming TTS wiring are intact', async () => {
  const audioSrc = readFileSync(join(ROOT, 'src', 'lib', 'audio.ts'), 'utf8')
  assert.match(audioSrc, /autoGainControl:\s*true/)
  assert.match(audioSrc, /export const NEAR_FIELD_DSP/)
  assert.match(audioSrc, /export async function getFilteredMic/)

  const cbarSrc = readFileSync(join(ROOT, 'src', 'ui', 'layout', 'ControlBar.tsx'), 'utf8')
  assert.match(cbarSrc, /onPointerDown=/)
  assert.match(cbarSrc, /onPointerUp=/)
  assert.match(cbarSrc, /onPointerCancel=/)
  assert.match(cbarSrc, /onLostPointerCapture=/)
  assert.match(cbarSrc, /micDisabled/)

  const appSrc = readFileSync(join(ROOT, 'src', 'App.tsx'), 'utf8')
  assert.match(appSrc, /onPttStart=\{handlePttStart\}/)
  assert.match(appSrc, /onPttEnd=\{handlePttEnd\}/)
  assert.match(appSrc, /addEventListener\('keyup',\s*onKeyUp\)/)
  assert.match(appSrc, /addEventListener\('blur',\s*onBlur\)/)
  // Critical regression guard: NEVER drop explicit PTT transcripts when phase is dormant
  // and voiceSession.isActive() is already false (because mic turns OFF on release!).
  assert.match(appSrc, /onUtterance\(text,\s*true\)/)
  assert.match(appSrc, /if \(!fromPtt && phase === 'dormant' && !voiceSession\.isActive\(\)\) return/)
  assert.match(appSrc, /store\.getState\(\)\.setPhase\('listening'\)/)

  const voiceSrc = readFileSync(join(ROOT, 'src', 'lib', 'voice.ts'), 'utf8')
  assert.match(voiceSrc, /export async function startPttCapture/)
  assert.match(voiceSrc, /getFilteredMic\(/)

  const ttsSrc = readFileSync(join(ROOT, 'src', 'lib', 'tts.ts'), 'utf8')
  assert.match(ttsSrc, /\/tts\/stream/)
  assert.match(ttsSrc, /createDynamicsCompressor/)
  assert.match(ttsSrc, /activeStreamSources/)

  // Verify dynamic SNR-based dominant-voice isolation on real PCM arrays.
  const { isolateDominantVoice } = await import('../src/lib/wav-encoder.ts')
  const sr = 16000

  // 1) Quiet real mic speech (peak 0.02, floor 0.001) MUST be boosted, NEVER muted!
  const quiet = new Float32Array(sr) // 1.0s
  for (let i = 0; i < sr; i++) {
    quiet[i] = i >= 3200 && i < 11200
      ? 0.02 * Math.sin((2 * Math.PI * 300 * i) / sr)
      : 0.001 * Math.sin((2 * Math.PI * 200 * i) / sr)
  }
  const quietOut = isolateDominantVoice(quiet, sr)
  let qPeak = 0
  for (let i = 3500; i < 11000; i++) qPeak = Math.max(qPeak, Math.abs(quietOut[i]))
  assert.ok(qPeak > 0.08, `Quiet real speech must be boosted cleanly, got peak=${qPeak}`)

  // 2) Dominant close voice (0.25) stays strong while distant quiet chatter (0.015) is attenuated!
  const mixed = new Float32Array(sr * 2)
  for (let i = 0; i < sr * 2; i++) {
    if (i >= 1600 && i < 9600) mixed[i] = 0.015 * Math.sin((2 * Math.PI * 280 * i) / sr) // distant early
    else if (i >= 14400 && i < 25600) mixed[i] = 0.25 * Math.sin((2 * Math.PI * 320 * i) / sr) // close speaker
    else mixed[i] = 0.002 * Math.sin((2 * Math.PI * 180 * i) / sr)
  }
  const mixedOut = isolateDominantVoice(mixed, sr)
  let bgPeak = 0
  let fgPeak = 0
  for (let i = 2400; i < 8800; i++) bgPeak = Math.max(bgPeak, Math.abs(mixedOut[i]))
  for (let i = 15200; i < 24800; i++) fgPeak = Math.max(fgPeak, Math.abs(mixedOut[i]))
  assert.ok(fgPeak > bgPeak * 20, `Dominant voice must vastly exceed attenuated background (fg=${fgPeak}, bg=${bgPeak})`)

  // 2b) Opening low-energy consonant ("S" / "J") 60ms before loud vowel MUST NOT be clipped!
  const cons = new Float32Array(sr)
  for (let i = 0; i < sr; i++) {
    if (i >= 3200 && i < 4160) cons[i] = 0.025 * Math.sin((2 * Math.PI * 2800 * i) / sr) // 60ms unvoiced "S"
    else if (i >= 4160 && i < 9600) cons[i] = 0.25 * Math.sin((2 * Math.PI * 320 * i) / sr) // loud vowel
    else cons[i] = 0.001 * Math.sin((2 * Math.PI * 180 * i) / sr)
  }
  const consOut = isolateDominantVoice(cons, sr)
  let consPeak = 0
  for (let i = 3300; i < 4100; i++) consPeak = Math.max(consPeak, Math.abs(consOut[i]))
  assert.ok(consPeak >= 0.02, `Opening consonant must be preserved by 120ms lookahead, got ${consPeak}`)

  // 3) Pure dead silence MUST NOT be boosted!
  const silent = new Float32Array(sr)
  for (let i = 0; i < sr; i++) silent[i] = 0.0005 * Math.sin((2 * Math.PI * 200 * i) / sr)
  const silentOut = isolateDominantVoice(silent, sr)
  let sPeak = 0
  for (let i = 0; i < sr; i++) sPeak = Math.max(sPeak, Math.abs(silentOut[i]))
  assert.ok(sPeak < 0.002, `Dead silence must stay silent, got ${sPeak}`)
})

test('Groq whisper-large-v3 priority runs only when GROQ_STT_ENABLED=true, blocks silence, and sends Uzbek prompt', async () => {
  const { measurePcmWavQuick, DEFAULT_UZBEK_STT_PROMPT } = await import('../bridge/speech/speech-service.mjs')
  const makeWav = (amp) => {
    const sr = 16000
    const samples = sr
    const buf = Buffer.alloc(44 + samples * 2)
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + samples * 2, 4); buf.write('WAVE', 8)
    buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22)
    buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34)
    buf.write('data', 36); buf.writeUInt32LE(samples * 2, 40)
    for (let i = 0; i < samples; i++) buf.writeInt16LE(Math.round(amp * Math.sin((2 * Math.PI * 300 * i) / sr) * 32767), 44 + i * 2)
    return buf
  }

  assert.equal(measurePcmWavQuick(makeWav(0.0005))?.verdict, 'no_speech')
  assert.equal(measurePcmWavQuick(makeWav(0.25))?.verdict, 'ok')

  let calls = 0
  let sentPrompt = ''
  let sentTemp = ''
  const svc = new SpeechService({
    languageConfig: {
      defaultLanguage: 'uz-Latn',
      outputLanguage: 'uz-Latn',
      stt: { gigaamEnabled: false, gigaamShadowMode: false, provider: 'whisper', groqEnabled: true, groqModel: 'whisper-large-v3' },
      tts: { preferredVoice: 'm1', preferredSpeed: 1.0 },
    },
    groqApiKey: 'test-key-mock',
    fetchImpl: async (_url, opts) => {
      calls++
      sentPrompt = String(opts.body.get('prompt') ?? '')
      sentTemp = String(opts.body.get('temperature') ?? '')
      return {
        ok: true,
        async json() { return { text: 'Salom Jarvis', language: 'uz', duration: 1.0 } },
      }
    },
  })
  assert.equal(svc.getStatus().stt.provider, 'groq-whisper')
  assert.equal(svc.getStatus().stt.model, 'whisper-large-v3')

  // Silence must NOT hit Groq!
  const silentRes = await svc.transcribeAudio({ buffer: makeWav(0.0005), mimeType: 'audio/wav' })
  assert.equal(calls, 0)
  assert.equal(silentRes.accepted, false)
  assert.equal(silentRes.qualityStatus, 'no_speech')

  // Real speech hits Groq with Uzbek prompt hint + temperature=0!
  const liveRes = await svc.transcribeAudio({ buffer: makeWav(0.25), mimeType: 'audio/wav' })
  assert.equal(calls, 1)
  assert.equal(liveRes.text, 'Salom Jarvis')
  assert.equal(liveRes.provider, 'groq-whisper')
  assert.equal(liveRes.accepted, true)
  assert.equal(sentPrompt, DEFAULT_UZBEK_STT_PROMPT)
  assert.equal(sentTemp, '0')
})

test('Telegram voice send: full command NEVER hijacked by stale pendingTg, and safe fuzzy recovery fixes saidrasulov -> saydirasulov', async () => {
  const { extractBareRecipientReply } = await import('../bridge/language/slot-extractor.mjs')
  const { matchKnownRecipientFuzzy } = await import('../bridge/ai/orchestrator.mjs')

  // Full new command MUST NOT be treated as a bare contact name!
  assert.equal(extractBareRecipientReply('saidrasulov kontaktiga alo deb yoz'), null)
  assert.equal(extractBareRecipientReply('saida sovuq kontaktiga allo deb yoz'), null)
  assert.deepEqual(extractBareRecipientReply('saydirasulov kontaktiga'), { contact: 'saydirasulov', isSelfChat: false })

  // Safe fuzzy match rules: long unique close typo matches; short names NEVER match!
  assert.equal(matchKnownRecipientFuzzy('saidrasulov', ['saydirasulov'])?.name, 'saydirasulov')
  assert.equal(matchKnownRecipientFuzzy('Ali', ['Vali']), null)
  assert.equal(matchKnownRecipientFuzzy('saidrasulov', ['saidrasulov1', 'saidrasulov2']), null)

  const calls = []
  const mem = new MemoryStore()
  mem.setLastVerifiedTelegramRecipient({ contact: 'saydirasulov', isSelfChat: false, verified: true })
  mem.setPendingTelegramClarification({ reason: 'missing_recipient', message: 'allo', contact: null, isSelfChat: false })

  const orch = new AgentOrchestrator({
    memory: mem,
    router: { async generate() { throw new Error('LLM must not run!') } },
    toolRegistry: {
      getSchemas() { return [] },
      listSchemas() { return [] },
      async execute(name, args) {
        calls.push({ name, args })
        if (args.contact === 'saydirasulov') {
          return { ok: true, verified: true, data: { windowStatus: 'WINDOW_READY', deliveryStatus: 'DELIVERED_VERIFIED' } }
        }
        return { ok: false, verified: false, data: { code: 'contact_not_found', windowStatus: 'FAILED' }, error: `Telegram qidiruvida "${args.contact}" kontakti aniq topilmadi.` }
      },
    },
    useUzbekPrompt: true,
  })

  const turn = await orch.runTurn({ userText: 'saidrasulov kontaktiga alo deb yoz' })
  assert.equal(turn.verified, true)
  // Pre-resolved directly against memory on the VERY FIRST tool call (2× faster, zero wasted search!).
  assert.equal(calls.length, 1)
  assert.equal(calls[0].args.contact, 'saydirasulov')
  assert.equal(calls[0].args.message, 'alo') // NOT stale "allo"!
  assert.ok(turn.text.includes('saydirasulov'))

  // Turkish dotless `ı` + fused spoken `deviyoz` from real Groq whisper-large-v3 output
  const trTurn = resolveLanguageTurn({
    userText: 'Telegramdan saydırasuluk kontaktiga alo deviyoz.',
    preferredLanguage: 'uz-Latn',
    defaultLanguage: 'uz-Latn',
  })
  assert.equal(trTurn.extractedParameters.contact, 'saydirasuluk')
  assert.equal(trTurn.extractedParameters.message, 'alo')
  assert.equal(matchKnownRecipientFuzzy(trTurn.extractedParameters.contact, ['saydirasulov'])?.name, 'saydirasulov')

  // Anti-hallucination guard: LLM claiming Telegram send with ZERO executed tools MUST become FAILED!
  const fakeOrch = new AgentOrchestrator({
    memory: new MemoryStore(),
    router: {
      async chat() {
        return {
          text: 'Eshitaman, boshliq. Telegramda "Saydi Rasulullah" kontaktiga "Alo" xabari yuborilmoqda.',
          provider: 'mock',
          model: 'mock',
          usage: {},
          toolCalls: [],
        }
      },
    },
    toolRegistry: {
      getSchemas() { return [] },
      listSchemas() { return [] },
      async execute() { throw new Error('Should not run') },
    },
    useUzbekPrompt: true,
    fastLocalRouting: false,
  })
  const hallu = await fakeOrch.runTurn({ userText: 'Saydi Rasulullah qandak digi alo dib yas' })
  assert.equal(hallu.taskState, 'FAILED')
  assert.equal(hallu.verified, false)
  assert.match(hallu.text, /yuborilmadi/i)

  // Verify anti-aliased resampling & live Chrome uz-UZ SpeechRecognition wiring exist
  const wavSrc = readFileSync(join(ROOT, 'src', 'lib', 'wav-encoder.ts'), 'utf8')
  assert.match(wavSrc, /resampleAntiAliased/)
  assert.match(wavSrc, /OfflineAudioContext/)
  const voiceSrc = readFileSync(join(ROOT, 'src', 'lib', 'voice.ts'), 'utf8')
  assert.match(voiceSrc, /browser-speech-uz/)
  assert.match(voiceSrc, /sr\.lang = speechTagForLanguage\(uiLang\)/)
})

test('GigaAM-Multilingual-v2 primary STT: beats Groq when active, strips quotes, falls back cleanly to Whisper, and disables dual SpeechRecognition', async () => {
  const { LocalGigaamStt, GIGAAM_MODEL_ID } = await import('../bridge/speech/gigaam-stt.mjs')
  const makeWav = () => {
    const sr = 16000
    const samples = sr
    const buf = Buffer.alloc(44 + samples * 2)
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + samples * 2, 4); buf.write('WAVE', 8)
    buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22)
    buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34)
    buf.write('data', 36); buf.writeUInt32LE(samples * 2, 40)
    for (let i = 0; i < samples; i++) buf.writeInt16LE(Math.round(0.25 * Math.sin((2 * Math.PI * 300 * i) / sr) * 32767), 44 + i * 2)
    return buf
  }

  // 1) Startup timeout must accommodate measured ~43s cold load on CPU.
  const gigaamSrc = readFileSync(join(ROOT, 'bridge', 'speech', 'gigaam-stt.mjs'), 'utf8')
  assert.match(gigaamSrc, /ensureStarted\(\{\s*timeoutMs\s*=\s*90_000\s*\}/)

  // 2) Short crisp words inside long holds must pass gigaam_worker.py energy gate.
  const workerSrc = readFileSync(join(ROOT, 'bridge', 'speech', 'gigaam_worker.py'), 'utf8')
  assert.match(workerSrc, /\(rms < MIN_SPEECH_RMS and active_frames < 8\)/)

  // 3) Single-pipeline PTT skips conflicting SpeechRecognition when Bridge STT is available.
  const voiceSrc = readFileSync(join(ROOT, 'src', 'lib', 'voice.ts'), 'utf8')
  assert.match(voiceSrc, /const useBridgeStt = Boolean\(caps\(\)\.stt\)/)
  assert.match(voiceSrc, /!useBridgeStt && typeof window !== 'undefined'/)

  // 4) GigaAM beats groqEnabled=true when activeAsProduction, strips stray quotes,
  //    and falls back automatically to local Whisper if GigaAM throws.
  const mockG = new LocalGigaamStt()
  mockG.getAvailability = () => ({ ready: true, pythonReady: true, workerReady: true, modelReady: true, model: GIGAAM_MODEL_ID })
  mockG.getHealth = () => ({ ready: true, pythonReady: true, workerReady: true, modelReady: true, model: GIGAAM_MODEL_ID, workerWarm: true })
  let shouldFail = false
  let seenGigaamLang = null
  mockG.transcribeWav = async (_buf, opts) => {
    seenGigaamLang = opts?.language ?? null
    if (shouldFail) throw new Error('Simulated GigaAM timeout')
    return {
      text: '«Telegram dasturini och.»',
      provider: 'local-gigaam',
      model: GIGAAM_MODEL_ID,
      latencyMs: 451,
      durationSec: 1.0,
    }
  }
  const svc = new SpeechService({
    languageConfig: {
      defaultLanguage: 'uz-Latn',
      outputLanguage: 'uz-Latn',
      stt: { provider: 'gigaam', gigaamEnabled: true, gigaamShadowMode: false, groqEnabled: true, groqModel: 'whisper-large-v3' },
      tts: { preferredVoice: 'm1', preferredSpeed: 1.0 },
    },
    groqApiKey: 'test-key-mock',
    gigaamSttImpl: mockG,
    fetchImpl: async () => { throw new Error('Groq must NOT be called when GigaAM is active!') },
  })
  svc.localStt.transcribeWav = async () => ({
    text: 'Telegram dasturini och',
    provider: 'local-whisper',
    model: 'navai-uz/whisper-small-uzbek',
    latencyMs: 900,
    durationSec: 1.0,
    avgLogProb: -0.25,
  })
  assert.equal(svc.getStatus().stt.provider, 'local-gigaam')
  assert.equal(svc.getStatus().stt.model, GIGAAM_MODEL_ID)

  const okRes = await svc.transcribeAudio({ buffer: makeWav(), mimeType: 'audio/wav' })
  assert.equal(okRes.provider, 'local-gigaam')
  assert.equal(okRes.text, 'Telegram dasturini och.')
  assert.equal(okRes.accepted, true)
  assert.equal(seenGigaamLang, 'uz', 'GigaAM production route must condition with language=uz for Uzbek defaultLanguage')

  shouldFail = true
  const fbRes = await svc.transcribeAudio({ buffer: makeWav(), mimeType: 'audio/wav' })
  assert.equal(fbRes.provider, 'local-whisper')
  assert.equal(fbRes.fallbackFrom, 'local-gigaam')
  assert.equal(fbRes.text, 'Telegram dasturini och')
  assert.equal(fbRes.accepted, true)
  svc.stop()

  // 5) Aborted signal must NOT silently fall back to Whisper.
  const ac = new AbortController()
  ac.abort()
  await assert.rejects(
    () => svc.transcribeAudio({ buffer: makeWav(), mimeType: 'audio/wav', signal: ac.signal }),
    (err) => err?.code === 'cancelled',
  )

  // 6) bridge/server.mjs auto-enables GigaAM while leaving loadLanguageConfig({}) defaults intact.
  const serverSrc = readFileSync(join(ROOT, 'bridge', 'server.mjs'), 'utf8')
  assert.match(serverSrc, /const autoEnableGigaam =/)
  assert.match(serverSrc, /speechService\.gigaamStt\.ensureStarted\(\{\s*timeoutMs:\s*90_000\s*\}\)/)
})

test('MTProto contact fuzzy recovery works on FRESH empty memory and handles Cyrillic GigaAM names', async () => {
  const { matchKnownRecipientFuzzy } = await import('../bridge/ai/orchestrator.mjs')
  const { listTelegramContactsMtproto, clearTelegramContactsCache } = await import('../bridge/telegram/telegram-mtproto.mjs')

  // Cyrillic + Latin phonetic variants all match `saydirasulov` uniquely
  for (const spoken of ['Saidrasulov', 'Саъди Расулов', 'Сайдирасулов', 'Саидрасулов', 'saydirasuluk']) {
    assert.equal(matchKnownRecipientFuzzy(spoken, ['saydirasulov', 'Ulugbek'])?.name, 'saydirasulov', `Failed for "${spoken}"`)
  }
  // Exact transliterated match & strictly unique best distance win; ties MUST return null!
  assert.equal(matchKnownRecipientFuzzy('Сайдирасулов', ['saydirasulov', 'saidrasulov'])?.name, 'saydirasulov')
  assert.equal(matchKnownRecipientFuzzy('Саъди Расулов', ['saydirasulov', 'saydirasulov2'])?.name, 'saydirasulov')
  assert.equal(matchKnownRecipientFuzzy('Kosmika sherik', ['Kozim aka SHERIK', 'Ulugbek'])?.name, 'Kozim aka SHERIK')
  assert.equal(matchKnownRecipientFuzzy('saidrasulov', ['saidrasulov1', 'saidrasulov2']), null)

  // Slot extractor handles GigaAM Cyrillic garbled ending cleanly
  const cyrTurn = resolveLanguageTurn({
    userText: 'Саъди Расулов контактен дибос.',
    preferredLanguage: 'uz-Latn',
    defaultLanguage: 'uz-Latn',
  })
  assert.equal(cyrTurn.extractedParameters.contact, 'Саъди Расулов')
  assert.equal(cyrTurn.extractedParameters.message, undefined)

  // MTProto contacts wrapper caches safely
  clearTelegramContactsCache()
  let runnerCalls = 0
  const list1 = await listTelegramContactsMtproto({
    configuredCheck: () => true,
    runner: async ({ args }) => {
      runnerCalls++
      assert.deepEqual(args, ['--contacts', '--max', '150'])
      return { ok: true, contacts: [{ name: 'saydirasulov', username: null }, { name: 'Ulugbek', username: null }] }
    },
  })
  const list2 = await listTelegramContactsMtproto({
    configuredCheck: () => true,
    runner: async () => { throw new Error('Should hit cache!') },
  })
  assert.equal(runnerCalls, 1)
  assert.equal(list1.length, 2)
  assert.equal(list2.length, 2)
  clearTelegramContactsCache()

  // Fresh EMPTY memory + "Saidrasulov kontaktiga allo deb yoz." resolves via MTProto contact list!
  const calls = []
  const freshOrch = new AgentOrchestrator({
    memory: new MemoryStore(),
    router: { async generate() { throw new Error('LLM must not run!') } },
    telegramContactsLoader: async () => [{ name: 'saydirasulov', username: null }, { name: 'Ulugbek', username: null }],
    toolRegistry: {
      getSchemas() { return [] },
      listSchemas() { return [] },
      async execute(name, args) {
        calls.push({ name, args })
        if (args.contact === 'saydirasulov') {
          return { ok: true, verified: true, data: { windowStatus: 'WINDOW_READY', deliveryStatus: 'DELIVERED_VERIFIED' } }
        }
        return { ok: false, verified: false, data: { code: 'contact_not_found', windowStatus: 'FAILED' }, error: `Telegram qidiruvida "${args.contact}" kontakti aniq topilmadi.` }
      },
    },
    useUzbekPrompt: true,
  })
  const res = await freshOrch.runTurn({ userText: 'Saidrasulov kontaktiga allo deb yoz.' })
  assert.equal(res.verified, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].args.contact, 'saydirasulov')
  assert.equal(calls[0].args.message, 'allo')
  assert.ok(res.text.includes('saydirasulov'))

  // Safe single foreground/tray restore retry on focus_lost / tray_restore_failed / foreground_activation_denied!
  const fgCalls = []
  const fgOrch = new AgentOrchestrator({
    memory: new MemoryStore(),
    router: { async generate() { throw new Error('LLM must not run!') } },
    telegramContactsLoader: async () => [{ name: 'Kozim aka SHERIK', username: null }],
    toolRegistry: {
      getSchemas() { return [] },
      listSchemas() { return [] },
      async execute(name, args) {
        fgCalls.push({ name, args })
        if (name === 'telegram_send_message' && fgCalls.filter((c) => c.name === 'telegram_send_message').length === 1) {
          return { ok: false, verified: false, data: { code: 'focus_lost', windowStatus: 'FAILED' }, error: 'Telegram oynasi foreground holatiga o‘tmadi — xabar yuborilmadi.' }
        }
        if (name === 'open_approved_app') {
          return { ok: true, verified: true, data: { windowStatus: 'WINDOW_READY' } }
        }
        return { ok: true, verified: true, data: { windowStatus: 'WINDOW_READY', deliveryStatus: 'DELIVERED_VERIFIED' } }
      },
    },
    useUzbekPrompt: true,
  })
  const fgRes = await fgOrch.runTurn({ userText: 'Kozimaga sherik kontaktiga salom deb yoz.' })
  assert.equal(fgRes.verified, true)
  assert.equal(fgCalls.filter((c) => c.name === 'open_approved_app').length, 1)
  assert.equal(fgCalls.filter((c) => c.name === 'telegram_send_message').length, 2)
  assert.equal(fgCalls[0].args.contact, 'Kozim aka SHERIK')
  assert.ok(fgRes.text.includes('Kozim aka SHERIK'))
})
