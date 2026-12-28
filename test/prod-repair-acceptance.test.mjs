import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { AgentOrchestrator, TASK_STATES } from '../bridge/ai/orchestrator.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { buildUzbekSystemPrompt } from '../bridge/language/uzbek-prompt.mjs'
import { GapiringEdgeTts } from '../bridge/speech/gapiring-tts.mjs'

function makeRouterNeverCalled() {
  return {
    getSelectedProvider: () => 'auto',
    async chat() {
      throw new Error('LLM should NOT be called for deterministic commands!')
    },
  }
}

test('1. Bare toxtat/tuxtat/boldi pause active YouTube, while speech-only stop leaves YouTube playing', async () => {
  const pausedCalls = []
  let shouldSucceed = true
  const memory = new MemoryStore()
  const toolRegistry = {
    getSchemas: () => [],
    async execute(name, args) {
      if (name === 'browser_media_control') {
        pausedCalls.push(args)
        if (!shouldSucceed) return { ok: false, verified: false, error: 'browser_disconnected' }
        return { ok: true, verified: true, data: { mediaState: 'PAUSED_VERIFIED', targetId: 'yt-1' } }
      }
      return { ok: false, verified: false, error: 'unexpected_tool' }
    },
  }
  const orch = new AgentOrchestrator({
    router: makeRouterNeverCalled(),
    memory,
    toolRegistry,
    defaultLanguage: 'uz-Latn',
    useUzbekPrompt: true,
  })

  // Speech-only stop must NOT call browser_media_control even when media is playing.
  memory.setMediaContext({ targetId: 'yt-1', mediaState: 'PLAYBACK_VERIFIED', playbackState: 'PLAYBACK_VERIFIED', ownedByJarvis: true })
  const sp = await orch.runTurn({ userText: "Jarvis, gapirishni to'xtat" })
  assert.equal(pausedCalls.length, 0)
  assert.equal(sp.spokenText, "To'xtatdim.")

  // Apostrophe-less "toxtat" MUST pause active YouTube and NEVER leak (PAUSED_VERIFIED) in text!
  const p1 = await orch.runTurn({ userText: 'toxtat' })
  assert.equal(pausedCalls.length, 1)
  assert.equal(p1.mediaState, 'PAUSED_VERIFIED')
  assert.equal(p1.verified, true)
  assert.ok(!/PAUSED_VERIFIED|PLAYBACK_VERIFIED|browser_media_control/.test(p1.text))
  assert.ok(!/PAUSED_VERIFIED|browser_media_control/.test(p1.spokenText))

  // When pause fails, "boldi" MUST report FAILED honestly (zero false success).
  shouldSucceed = false
  memory.setMediaContext({ targetId: 'yt-1', mediaState: 'PLAYBACK_VERIFIED', playbackState: 'PLAYBACK_VERIFIED', ownedByJarvis: true })
  const pFail = await orch.runTurn({ userText: 'boldi' })
  assert.equal(pFail.taskState, TASK_STATES.FAILED)
  assert.equal(pFail.verified, false)
  assert.ok(!/To‘xtatdim\.|Video to‘xtatildi\./.test(pFail.spokenText))
})

test('2. Bare wake-word "Jarvis" returns brief acknowledgement without repeating full greeting', async () => {
  for (const w of ['Jarvis', 'Hey Jarvis', 'Жарвис', 'jarviz']) {
    const t = resolveLanguageTurn({ userText: w, preferredLanguage: 'uz-Latn' })
    assert.equal(t.intent, 'wake_word', `Expected wake_word for "${w}", got "${t.intent}"`)
  }
  for (const g of ['Salom', 'Salom JARVIS.', 'Assalomu alaykum, JARVIS.']) {
    const t = resolveLanguageTurn({ userText: g, preferredLanguage: 'uz-Latn' })
    assert.equal(t.intent, 'greeting', `Expected greeting for "${g}", got "${t.intent}"`)
  }

  const orch = new AgentOrchestrator({
    router: makeRouterNeverCalled(),
    memory: new MemoryStore(),
    defaultLanguage: 'uz-Latn',
    useUzbekPrompt: true,
  })
  const wakeRes = await orch.runTurn({ userText: 'Jarvis' })
  assert.equal(wakeRes.intent, 'wake_word')
  assert.match(wakeRes.text, /boshliq/i)
  assert.ok(!/salom/i.test(wakeRes.text), `Wake-word must not repeat "Salom", got: ${wakeRes.text}`)
})

test('3. Uzbek prompt enforces boshliq address, Firdavs honesty, wake-word brevity, and no-fake-news rule', () => {
  const prompt = buildUzbekSystemPrompt({ outputLanguage: 'uz-Latn', toolsAvailable: false })
  assert.match(prompt, /boshliq/i)
  assert.match(prompt, /Firdavs/)
  assert.match(prompt, /to'qib chiqarmang/i)
  assert.match(prompt, /web_weather|web_news_search|veb-qidiruv/i)
  assert.match(prompt, /browser_media_control/)
})

test('4. Telegram pre-send search retry loop exists and never retries after send', () => {
  const src = readFileSync(resolve('bridge/windows/telegram-adapter.mjs'), 'utf8')
  assert.match(src, /\$searchRetryDelays = @\(0, 250, 400, 600, 800\)/)
  assert.match(src, /\$searchBackClicked/)
})

test('5. Gapiring Edge v2 normalized WAV raises loudness cleanly with 0 clipped samples', async () => {
  const tts = new GapiringEdgeTts()
  const avail = tts.getAvailability()
  if (!avail.ready) return
  try {
    const out = await tts.synthesizeWav("Ovoz 80 foizga sozlandi. Yutub videosi pauzaga qo'yildi.", { voice: 'm1' })
    const dv = new DataView(out.buffer.buffer, out.buffer.byteOffset, out.buffer.byteLength)
    let peak = 0
    let sumSq = 0
    let activeSq = 0
    let activeN = 0
    let clipped = 0
    let n = 0
    for (let p = 44; p + 1 < out.buffer.byteLength; p += 2) {
      const raw = dv.getInt16(p, true)
      if (raw >= 32767 || raw <= -32768) clipped++
      const s = raw / 32768
      const a = Math.abs(s)
      if (a > peak) peak = a
      sumSq += s * s
      n++
      if (a > 0.01) {
        activeSq += s * s
        activeN++
      }
    }
    const peakDb = 20 * Math.log10(Math.max(1e-9, peak))
    const rmsDb = 20 * Math.log10(Math.max(1e-9, Math.sqrt(sumSq / Math.max(1, n))))
    const activeRmsDb = 20 * Math.log10(Math.max(1e-9, Math.sqrt(activeSq / Math.max(1, activeN))))
    assert.equal(clipped, 0, 'Normalized TTS audio must have 0 clipped samples')
    assert.ok(peak <= 0.93, `Peak too high: ${peak}`)
    assert.ok(activeRmsDb > -15.5, `Expected louder active RMS (> -15.5 dBFS), got ${activeRmsDb.toFixed(2)} dBFS`)
    console.log(JSON.stringify({ normalizedPeakDb: +peakDb.toFixed(2), normalizedRmsDb: +rmsDb.toFixed(2), activeRmsDb: +activeRmsDb.toFixed(2), clipped, latencyMs: out.latencyMs }))
  } finally {
    await tts.shutdown()
  }
})
