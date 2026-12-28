import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { toSpokenUzbek, normalizeTtsApostrophes } from '../bridge/language/uzbek-tts-lexicon.mjs'
import { BrowserController, MEDIA_STATES } from '../bridge/windows/browser-controller.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ScopedPermissionStore } from '../bridge/windows/telegram-adapter.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { AgentOrchestrator, TASK_STATES } from '../bridge/ai/orchestrator.mjs'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'

function makeEnv({ pauseOk = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-uz-acc-'))
  const permStore = new ScopedPermissionStore({ filePath: join(dir, 'perm.json'), env: {} })
  permStore.setCapability('APP_CONTROL', true)
  const approval = new ApprovalEngine({ permissionStore: permStore })

  let paused = false
  let muted = false
  let playerVol = 80
  let closed = false

  const controller = new BrowserController({
    fetchJsonFn: async (url) => {
      if (url.endsWith('/json/version')) return { Browser: 'Edg/159', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/b' }
      if (url.endsWith('/json/list')) {
        return closed ? [] : [{ id: 'yt-1', type: 'page', title: 'YT', url: 'https://www.youtube.com/watch?v=ACC1', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/yt-1' }]
      }
      return null
    },
    closeTargetFn: async () => { closed = true; return { ok: true, status: 200 } },
    setSessionVolumeFn: async () => ({ ok: true, updated: 1, pid: 5555, volume: 1, muted }),
    createClientFn: () => ({
      connect: async () => {},
      close: () => {},
      send: async () => ({}),
      evaluate: async (expr) => {
        if (expr.includes('pauseVideo')) {
          if (pauseOk) paused = true
          return { hasVideo: true, wasPaused: false, paused, playerStateApi: paused ? 2 : 1, currentTime: 10, title: 'Song', href: 'https://www.youtube.com/watch?v=ACC1' }
        }
        if (expr.includes('mp.mute()') && expr.includes('alreadyMuted')) {
          muted = true
          return { hasPlayerApi: true, alreadyMuted: false, playerMuted: true, videoMuted: true, muted: true, beforeVolume: playerVol, actualVolume: playerVol, volume: playerVol / 100, paused, href: 'https://www.youtube.com/watch?v=ACC1' }
        }
        if (expr.includes('restorePct')) {
          const rm = /\{"restorePct":(\d+)\}/.exec(expr)
          playerVol = rm ? Number(rm[1]) : 80
          muted = false
          return { hasPlayerApi: true, playerMuted: false, videoMuted: false, muted: false, restoredVolume: playerVol, actualVolume: playerVol, volume: playerVol / 100, paused, href: 'https://www.youtube.com/watch?v=ACC1' }
        }
        if (expr.includes('requestedPct')) {
          const m = /\{"act":"([^"]+)","requestedPct":([^}]+)\}/.exec(expr)
          const req = m && m[2] !== 'null' ? Number(m[2]) : playerVol
          playerVol = req
          if (req > 0) muted = false
          return { hasPlayerApi: true, requestedVolume: req, actualVolume: playerVol, playerVolume: playerVol, playerMuted: muted, htmlVideoVolume: playerVol / 100, volume: playerVol / 100, muted, paused, href: 'https://www.youtube.com/watch?v=ACC1' }
        }
        return null
      },
    }),
  })
  controller.activeTargetId = 'yt-1'
  controller.managedTargetIds.add('yt-1')

  const registry = new ToolRegistry({ workspace: dir, roots: [dir], allowWrites: false, approvalEngine: approval, permissionStore: permStore, browserController: controller })
  const memory = new MemoryStore()
  memory.setMediaContext({ query: 'test', targetId: 'yt-1', browser: 'edge', lastKnownVolume: 80, lastNonZeroVolume: 80, muted: false, mediaState: 'PLAYBACK_VERIFIED', playbackState: 'PLAYBACK_VERIFIED', ownedByJarvis: true })
  const orchestrator = new AgentOrchestrator({
    router: { getSelectedProvider: () => 'groq', async chat() { return { text: 'OK', toolCalls: [] } } },
    memory,
    toolRegistry: registry,
    allowWrites: false,
    defaultLanguage: 'uz-Latn',
    useUzbekPrompt: true,
    fastLocalRouting: true,
  })
  return { orchestrator, memory, isPaused: () => paused, isMuted: () => muted, getVol: () => playerVol, isClosed: () => closed, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('TTS lexicon normalizes JARVIS, YouTube, VaksinaMed, %, apostrophes and strips ALL internal metadata', () => {
  assert.equal(normalizeTtsApostrophes('o‘g‘il o’z ʻ ʼ'), "o'g'il o'z ' '")
  assert.equal(toSpokenUzbek('Men JARVISman. YouTube 80% ishlayapti, VaksinaMed.'), 'Men Jarvisman. Yutub sakson foiz ishlayapti, Vaksina Med.')
  assert.equal(toSpokenUzbek('JARVIS sizni tinglamoqda.'), 'Jarvis sizni tinglamoqda.')

  // Internal metadata, tool names, status tokens, PID/HWND, JSON, stack traces MUST NEVER be spoken!
  const dirty = 'YouTube’dan "Song" qo‘yildi (PLAYBACK_VERIFIED, +2.53s). browser_media_control PID 15192 HWND 3605588 AUDIO_OUTPUT_VERIFIED (chiqish: Speakers)'
  const clean = toSpokenUzbek(dirty)
  for (const banned of ['PLAYBACK_VERIFIED', 'AUDIO_OUTPUT_VERIFIED', 'browser_media_control', 'browser media control', '15192', '3605588', 'PID', 'HWND', '2.53s']) {
    assert.ok(!clean.includes(banned), `Leaked "${banned}" in spokenText: "${clean}"`)
  }
  assert.equal(toSpokenUzbek('{"tool":"browser_close","target":"youtube"}'), '')
  assert.equal(toSpokenUzbek('browser media control PLAYBACK_VERIFIED'), '')
  assert.equal(toSpokenUzbek('C:\\Users\\VAKSINA\\secret\\file.mjs'), '')
})

test('Bare "to‘xtat" pauses real video (NEVER closes tab) and NEVER gives false success when pause fails', async () => {
  const okEnv = makeEnv({ pauseOk: true })
  try {
    const res = await okEnv.orchestrator.runTurn({ userText: 'to‘xtat' })
    assert.equal(res.taskState, TASK_STATES.COMPLETED)
    assert.equal(res.mediaState, MEDIA_STATES.PAUSED_VERIFIED)
    assert.equal(res.verified, true)
    assert.equal(okEnv.isPaused(), true)
    assert.equal(okEnv.isClosed(), false)
    assert.equal(res.spokenText, "Videoni to'xtatdim.")
    assert.ok(!/PAUSED_VERIFIED|browser_media_control/i.test(res.spokenText))
  } finally {
    okEnv.cleanup()
  }

  const failEnv = makeEnv({ pauseOk: false })
  try {
    const res = await failEnv.orchestrator.runTurn({ userText: 'to‘xtat' })
    assert.equal(res.taskState, TASK_STATES.FAILED)
    assert.equal(res.verified, false)
    assert.equal(failEnv.isClosed(), false)
    assert.ok(!/to‘xtatdim\.$|Video to‘xtatildi/i.test(res.text))
    assert.match(res.spokenText, /to'xtata olmadim/i)
  } finally {
    failEnv.cleanup()
  }
})

test('SpokenText stays clean & metadata-free across mute, unmute, volume and close commands', async () => {
  const env = makeEnv()
  try {
    const m = await env.orchestrator.runTurn({ userText: 'ovozsiz qil' })
    assert.equal(m.mediaState, MEDIA_STATES.MUTED_VERIFIED)
    assert.equal(m.spokenText, "Ovozni o'chirdim.")
    assert.ok(!/MUTED_VERIFIED|0%/i.test(m.spokenText))

    const u = await env.orchestrator.runTurn({ userText: 'ovozni yoq' })
    assert.equal(u.mediaState, MEDIA_STATES.UNMUTED_VERIFIED)
    assert.equal(u.spokenText, 'Ovozni sakson foizda yoqdim.')

    const v = await env.orchestrator.runTurn({ userText: 'ovozni 80 foiz qil' })
    assert.equal(v.mediaState, MEDIA_STATES.VOLUME_VERIFIED)
    assert.equal(v.spokenText, 'Ovozni sakson foizga sozladim.')

    const c = await env.orchestrator.runTurn({ userText: "YouTube'ni yop" })
    assert.equal(c.mediaState, MEDIA_STATES.TAB_CLOSED)
    assert.equal(c.spokenText, 'Yutub oynasini yopdim.')
  } finally {
    env.cleanup()
  }
})

test('Apostrophe variants (U+02BC, U+02BB, U+2018, U+2019, ASCII) and Cyrillic phrases route identically', () => {
  const variants = [
    ["to'xtat", 'stop_speaking'],
    ['to‘xtat', 'stop_speaking'],
    ['to’xtat', 'stop_speaking'],
    ['toʻxtat', 'stop_speaking'],
    ['toʼxtat', 'stop_speaking'],
    ['bas qil', 'pause_media'],
    ['бас қил', 'pause_media'],
    ['pauza qil', 'pause_media'],
    ['пауза қил', 'pause_media'],
    ['yana boshla', 'media_control'],
    ["qayta qo'y", 'media_control'],
    ['ovozsiz qil', 'media_control'],
    ['овозсиз қил', 'media_control'],
    ['minimal qil', 'media_control'],
    ['maksimumga chiqar', 'media_control'],
  ]
  for (const [text, expectedIntent] of variants) {
    assert.equal(resolveLanguageTurn({ userText: text }).intent, expectedIntent, `Mismatch for "${text}"`)
  }
})
