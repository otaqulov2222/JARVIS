import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { BrowserController, MEDIA_STATES } from '../bridge/windows/browser-controller.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ScopedPermissionStore } from '../bridge/windows/telegram-adapter.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { AgentOrchestrator, TASK_STATES } from '../bridge/ai/orchestrator.mjs'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'

function makeMatrixEnv({ tabsInit = null, forceMuteFail = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-media-matrix-'))
  const permStore = new ScopedPermissionStore({ filePath: join(dir, 'perm.json'), env: {} })
  permStore.setCapability('APP_CONTROL', true)
  const approval = new ApprovalEngine({ permissionStore: permStore })

  let tabs = (tabsInit ?? [
    { id: 'yt-managed', type: 'page', title: 'YT', url: 'https://www.youtube.com/watch?v=MAIN1', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/yt-managed' },
    { id: 'yt-other', type: 'page', title: 'Other YT', url: 'https://www.youtube.com/watch?v=OTHER2', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/yt-other' },
    { id: 'personal-tab', type: 'page', title: 'Docs', url: 'https://docs.example.com', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/personal' },
  ]).map((t) => ({ ...t }))

  const state = {
    paused: false,
    muted: false,
    playerVol: 80,
    time: 12.0,
  }
  const sessionCalls = []
  const closedIds = []

  const controller = new BrowserController({
    fetchJsonFn: async (url) => {
      if (url.endsWith('/json/version')) return { Browser: 'Edg/159', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/browser' }
      if (url.endsWith('/json/list')) return tabs.map((t) => ({ ...t }))
      return null
    },
    closeTargetFn: async ({ targetId }) => {
      closedIds.push(targetId)
      tabs = tabs.filter((t) => t.id !== targetId)
      return { ok: true, status: 200 }
    },
    activateWindowFn: async () => ({ ok: true, pid: 5555, hwnd: 7777, isForeground: true, activationResult: 'foreground_verified' }),
    probeAudioOutputFn: async () => ({
      ok: true,
      audioSessionActive: true,
      audioSignalDetected: !state.muted && !state.paused && state.playerVol > 0,
      physicalOutputVerified: false,
      defaultEndpoint: { name: 'Headphones', id: 'ep', masterVolume: 1, muted: false, endpointPeak: state.muted ? 0 : 0.2 },
      browserSession: { found: true, pid: 5555, processName: 'msedge', active: true, volume: 1, muted: state.muted, peak: state.muted ? 0 : 0.2 },
    }),
    setSessionVolumeFn: async (opts) => {
      sessionCalls.push(opts)
      return { ok: true, updated: 1, pid: 5555, volume: opts.volume ?? 1, muted: Boolean(opts.muted) }
    },
    createClientFn: () => ({
      connect: async () => {},
      close: () => {},
      send: async () => ({}),
      evaluate: async (expr) => {
        if (expr.includes('pauseVideo')) {
          const wasPaused = state.paused
          state.paused = true
          return {
            hasVideo: true,
            wasPaused,
            paused: true,
            playerStateApi: 2,
            currentTime: state.time,
            title: 'Song - YouTube',
            href: 'https://www.youtube.com/watch?v=MAIN1',
          }
        }
        if (expr.includes('mp.mute()') && expr.includes('alreadyMuted')) {
          const beforeVol = state.playerVol
          const alreadyMuted = state.muted
          if (!forceMuteFail) state.muted = true
          return {
            hasPlayerApi: true,
            alreadyMuted,
            playerMuted: state.muted,
            videoMuted: state.muted,
            muted: state.muted,
            beforeVolume: beforeVol,
            actualVolume: state.playerVol,
            volume: Number((state.playerVol / 100).toFixed(2)),
            paused: state.paused,
            title: 'Song - YouTube',
            href: 'https://www.youtube.com/watch?v=MAIN1',
          }
        }
        if (expr.includes('restorePct')) {
          const m = /\{"restorePct":(\d+)\}/.exec(expr)
          const restorePct = m ? Number(m[1]) : 80
          state.muted = false
          state.playerVol = restorePct
          return {
            hasPlayerApi: true,
            playerMuted: false,
            videoMuted: false,
            muted: false,
            restoredVolume: restorePct,
            actualVolume: state.playerVol,
            volume: Number((state.playerVol / 100).toFixed(2)),
            paused: state.paused,
            title: 'Song - YouTube',
            href: 'https://www.youtube.com/watch?v=MAIN1',
          }
        }
        if (expr.includes('requestedPct')) {
          const m = /\{"act":"([^"]+)","requestedPct":([^}]+)\}/.exec(expr)
          const req = m && m[2] !== 'null' ? Number(m[2]) : null
          if (m?.[1] === 'set_volume' && req !== null) {
            state.playerVol = req
            if (req > 0) state.muted = false
          }
          return {
            hasPlayerApi: true,
            requestedVolume: req,
            actualVolume: state.playerVol,
            beforePlayerVolume: state.playerVol,
            beforeHtmlVolume: state.playerVol / 100,
            beforeMuted: state.muted,
            playerVolume: state.playerVol,
            playerMuted: state.muted,
            htmlVideoVolume: Number(((state.playerVol / 100) * 0.45).toFixed(3)),
            volume: Number((state.playerVol / 100).toFixed(2)),
            muted: state.muted,
            paused: state.paused,
            title: 'Song - YouTube',
            href: 'https://www.youtube.com/watch?v=MAIN1',
          }
        }
        if (expr.includes('v.play()')) {
          state.paused = false
          return 'resolved'
        }
        if (expr.includes('v.muted = false')) return true
        if (expr.includes('moviePlayer') && expr.includes('mainVideo')) {
          if (!state.paused) state.time += 0.9
          return {
            hasVideo: true,
            videoConnected: true,
            hasMoviePlayer: true,
            playerDomReady: true,
            playerInteractable: true,
            videoId: 'MAIN1',
            href: 'https://www.youtube.com/watch?v=MAIN1',
            title: 'Song - YouTube',
            readyState: 3,
            networkState: 2,
            paused: state.paused,
            ended: false,
            muted: state.muted,
            volume: state.playerVol / 100,
            playerMutedApi: state.muted,
            playerVolumeApi: state.playerVol,
            currentTime: state.time,
          }
        }
        return null
      },
    }),
  })
  controller.activeTargetId = 'yt-managed'
  controller.activePid = 5555
  controller.managedTargetIds.add('yt-managed')

  const registry = new ToolRegistry({
    workspace: dir,
    roots: [dir],
    allowWrites: false,
    approvalEngine: approval,
    permissionStore: permStore,
    browserController: controller,
  })
  const memory = new MemoryStore()
  memory.setMediaContext({
    query: 'Test song',
    targetId: 'yt-managed',
    browser: 'edge',
    browserPid: 5555,
    videoId: 'MAIN1',
    lastKnownVolume: 80,
    lastNonZeroVolume: 80,
    muted: false,
    mediaState: 'PLAYBACK_VERIFIED',
    playbackState: 'PLAYBACK_VERIFIED',
    ownedByJarvis: true,
  })

  const orchestrator = new AgentOrchestrator({
    router: { getSelectedProvider: () => 'groq', async chat() { return { text: 'llm', toolCalls: [] } } },
    memory,
    toolRegistry: registry,
    allowWrites: false,
    defaultLanguage: 'uz-Latn',
    useUzbekPrompt: true,
    fastLocalRouting: true,
  })

  return {
    controller,
    memory,
    orchestrator,
    state,
    sessionCalls,
    closedIds,
    getTabs: () => tabs,
    setTabs: (t) => { tabs = t },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

test('Uzbek Latin, Cyrillic & STT variants route deterministically without falling into play/conversation', () => {
  const cases = [
    ['videoni pauze qil', 'pause_media', 'pause', undefined],
    ['pauza qil', 'pause_media', 'pause', undefined],
    ["pauzaga qo'y", 'pause_media', 'pause', undefined],
    ["to'xtatib tur", 'pause_media', 'pause', undefined],
    ['паузе қил', 'pause_media', 'pause', undefined],
    ['тўхтатиб тур', 'pause_media', 'pause', undefined],
    ['ovozsiz qil', 'media_control', 'mute', undefined],
    ['musiqani ovozsiz qil', 'media_control', 'mute', undefined],
    ["ovozni o'chir", 'media_control', 'mute', undefined],
    ['овозсиз қил', 'media_control', 'mute', undefined],
    ['ovozni yoq', 'media_control', 'unmute', undefined],
    ['ovozsiz holatdan chiqar', 'media_control', 'unmute', undefined],
    ['musiqani ovozli qil', 'media_control', 'unmute', undefined],
    ['ovozini qaytar', 'media_control', 'unmute', undefined],
    ['овозини қайтар', 'media_control', 'unmute', undefined],
    ['100% qil', 'media_control', 'set_volume', 100],
    ['80 foiz qil', 'media_control', 'set_volume', 80],
    ["80 ga qo'y", 'media_control', 'set_volume', 80],
    ['maksimum', 'media_control', 'set_volume', 100],
    ['minimum', 'media_control', 'set_volume', 0],
    ['balandroq qil', 'media_control', 'volume_up', undefined],
    ['pasaytir', 'media_control', 'volume_down', undefined],
    ["qo'yib yubor", 'media_control', 'resume', undefined],
    ['davom ettir', 'media_control', 'resume', undefined],
  ]
  for (const [text, expectedIntent, expectedAction, expectedVal] of cases) {
    const r = resolveLanguageTurn({ userText: text })
    assert.equal(r.intent, expectedIntent, `Intent mismatch for "${text}"`)
    assert.equal(r.extractedParameters.mediaAction, expectedAction, `Action mismatch for "${text}"`)
    if (expectedVal !== undefined) assert.equal(r.extractedParameters.mediaValue, expectedVal, `Val mismatch for "${text}"`)
  }
})

test('Real failures A, B & C fixed end-to-end: pauze, ovozsiz qil (NOT 0%), and 100% qil (NOT play!)', async () => {
  const env = makeMatrixEnv()
  try {
    // A. "videoni pauze qil" -> PAUSED_VERIFIED (no manual prompt!)
    const paused = await env.orchestrator.runTurn({ userText: 'videoni pauze qil' })
    assert.equal(paused.taskState, TASK_STATES.COMPLETED)
    assert.equal(paused.mediaState, MEDIA_STATES.PAUSED_VERIFIED)
    assert.equal(paused.verified, true)
    assert.equal(env.state.paused, true)
    assert.ok(!/tugmasini bosing/i.test(paused.text))

    // B. "ovozsiz qil" -> MUTED_VERIFIED (preserves volume=80, NEVER calls set_volume(0)!)
    const muted = await env.orchestrator.runTurn({ userText: 'ovozsiz qil' })
    assert.equal(muted.taskState, TASK_STATES.COMPLETED)
    assert.equal(muted.mediaState, MEDIA_STATES.MUTED_VERIFIED)
    assert.equal(muted.verified, true)
    assert.equal(env.state.muted, true)
    assert.equal(env.state.playerVol, 80)
    assert.ok(!/0% ga sozlandi/i.test(muted.text))

    // Unmute restores exact lastNonZeroVolume (80%)
    const unmuted = await env.orchestrator.runTurn({ userText: 'ovozni yoq' })
    assert.equal(unmuted.taskState, TASK_STATES.COMPLETED)
    assert.equal(unmuted.mediaState, MEDIA_STATES.UNMUTED_VERIFIED)
    assert.equal(env.state.muted, false)
    assert.equal(env.state.playerVol, 80)

    // C. "100% qil" -> set_volume(100) -> VOLUME_VERIFIED (NEVER PLAYBACK_VERIFIED!)
    const v100 = await env.orchestrator.runTurn({ userText: '100% qil' })
    assert.equal(v100.taskState, TASK_STATES.COMPLETED)
    assert.equal(v100.mediaState, MEDIA_STATES.VOLUME_VERIFIED)
    assert.equal(env.state.playerVol, 100)
    assert.match(v100.text, /100%/)
    assert.ok(!/PLAYBACK_VERIFIED/.test(v100.text))

    // Sequence: 10% -> Mute -> Unmute -> restores 10%!
    await env.orchestrator.runTurn({ userText: 'ovozni 10 foiz qil' })
    assert.equal(env.state.playerVol, 10)
    await env.orchestrator.runTurn({ userText: 'ovozsiz qil' })
    assert.equal(env.state.muted, true)
    assert.equal(env.state.playerVol, 10)
    await env.orchestrator.runTurn({ userText: 'ovozsiz holatdan chiqar' })
    assert.equal(env.state.muted, false)
    assert.equal(env.state.playerVol, 10)

    // Duplicate mute skips redundant tool call
    const m1 = await env.orchestrator.runTurn({ userText: 'ovozsiz qil' })
    assert.deepEqual(m1.tools, ['browser_media_control'])
    const m2 = await env.orchestrator.runTurn({ userText: 'ovozsiz qil' })
    assert.deepEqual(m2.tools, [])
    assert.equal(m2.mediaState, MEDIA_STATES.MUTED_VERIFIED)
  } finally {
    env.cleanup()
  }
})

test('Bare "100% qil" WITHOUT active media context asks for clarification instead of playing', async () => {
  const env = makeMatrixEnv()
  try {
    env.memory.clearConversation()
    const res = await env.orchestrator.runTurn({ userText: '100% qil' })
    assert.equal(res.taskState, TASK_STATES.NEEDS_CLARIFICATION)
    assert.equal(res.verified, false)
    assert.deepEqual(res.tools, [])
  } finally {
    env.cleanup()
  }
})

test('Mute read-back failure NEVER reports MUTED_VERIFIED ("ovozsiz qilindi")', async () => {
  const env = makeMatrixEnv({ forceMuteFail: true })
  try {
    const res = await env.orchestrator.runTurn({ userText: 'ovozsiz qil' })
    assert.equal(res.taskState, TASK_STATES.FAILED)
    assert.equal(res.verified, false)
    assert.notEqual(res.mediaState, MEDIA_STATES.MUTED_VERIFIED)
  } finally {
    env.cleanup()
  }
})

test('Stale targetId returns NO_ACTIVE_MEDIA_TARGET (never hijacks another YouTube tab) & preserves other tabs on close', async () => {
  const env = makeMatrixEnv()
  try {
    // Simulate managed target closing externally while yt-other remains open!
    env.setTabs(env.getTabs().filter((t) => t.id !== 'yt-managed'))
    const res = await env.controller.mediaControl({ action: 'pause', targetId: 'yt-managed' })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'NO_ACTIVE_MEDIA_TARGET')

    // Restore yt-managed and verify managed-only browser close leaves yt-other + personal-tab untouched!
    env.setTabs([
      { id: 'yt-managed', type: 'page', title: 'YT', url: 'https://www.youtube.com/watch?v=MAIN1', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/yt-managed' },
      { id: 'yt-other', type: 'page', title: 'Other YT', url: 'https://www.youtube.com/watch?v=OTHER2', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/yt-other' },
      { id: 'personal-tab', type: 'page', title: 'Docs', url: 'https://docs.example.com', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/personal' },
    ])
    const closed = await env.controller.closeManagedTarget({ target: 'browser', targetId: 'yt-managed' })
    assert.equal(closed.ok, true)
    assert.equal(closed.mediaState, MEDIA_STATES.BROWSER_CLOSED)
    assert.deepEqual(env.closedIds, ['yt-managed'])
    assert.deepEqual(env.getTabs().map((t) => t.id), ['yt-other', 'personal-tab'])
  } finally {
    env.cleanup()
  }
})
