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
import { AgentOrchestrator, TASK_STATES, detectTextualToolCallMarkup, sanitizeUserFacingMessage } from '../bridge/ai/orchestrator.mjs'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'

function makeMockEnv({
  initialTabs,
  videoInitiallyPaused = false,
  pauseSucceeds = true,
  closeSucceeds = true,
  llmReply = null,
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-yt-stop-'))
  const permStore = new ScopedPermissionStore({
    filePath: join(dir, 'permissions.json'),
    env: {},
  })
  permStore.setCapability('APP_CONTROL', true)
  permStore.setCapability('TELEGRAM_DIRECT_SEND', true)
  let approvalPrompts = 0
  const approval = new ApprovalEngine({
    permissionStore: permStore,
    onRequest: (rec) => {
      approvalPrompts += 1
      approval.decide(rec.id, false, 'unexpected modal prompt')
    },
  })

  let tabs = (initialTabs ?? [
    { id: 'yt-1', type: 'page', title: 'YouTube', url: 'https://www.youtube.com/watch?v=K4UfaJL9dVM', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/yt-1' },
    { id: 'personal-1', type: 'page', title: 'Personal Docs', url: 'https://docs.example.com/private', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/personal-1' },
  ]).map((t) => ({ ...t }))
  let pausedState = videoInitiallyPaused
  const actions = []
  const closedIds = []

  const controller = new BrowserController({
    fetchJsonFn: async (url) => {
      if (url.endsWith('/json/version')) {
        return { Browser: 'Edg/159.0.4402.78', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/1' }
      }
      if (url.endsWith('/json/list')) {
        return tabs.map((t) => ({ ...t }))
      }
      return null
    },
    closeTargetFn: async ({ targetId }) => {
      actions.push(`close:${targetId}`)
      if (!closeSucceeds) return { ok: false, status: 500, error: 'Mock close failure' }
      closedIds.push(targetId)
      tabs = tabs.filter((t) => t.id !== targetId)
      return { ok: true, status: 200 }
    },
    activateWindowFn: async () => ({ ok: true, pid: 1234, hwnd: 5678, isForeground: true, activationResult: 'foreground_verified' }),
    createClientFn: () => ({
      async connect() {},
      async send() { return {} },
      async evaluate(expr) {
        if (expr.includes('pauseVideo')) {
          const isRecheck = !expr.includes('wasPaused')
          if (!isRecheck) actions.push('pause_eval')
          const wasPaused = pausedState
          if (pauseSucceeds) pausedState = true
          return {
            hasVideo: true,
            wasPaused,
            paused: pausedState,
            playerStateApi: pausedState ? 2 : 1,
            currentTime: 42.5,
            title: 'Jahongir Otajonov - Ayol makri - YouTube',
            href: 'https://www.youtube.com/watch?v=K4UfaJL9dVM',
          }
        }
        return {
          hasVideo: true,
          paused: pausedState,
          currentTime: 42.5,
          title: 'Jahongir Otajonov - Ayol makri - YouTube',
          href: 'https://www.youtube.com/watch?v=K4UfaJL9dVM',
        }
      },
      close() {},
    }),
  })
  controller.activeTargetId = 'yt-1'
  controller.managedTargetIds.add('yt-1')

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
    query: 'Jahongir Otajonov Ayol makri',
    selectedTitle: 'Jahongir Otajonov - Ayol makri',
    selectedUrl: 'https://www.youtube.com/watch?v=K4UfaJL9dVM',
    mediaState: 'PLAYBACK_VERIFIED',
    targetId: 'yt-1',
    browser: 'edge',
  })

  const router = {
    getSelectedProvider: () => 'groq',
    async chat() {
      return llmReply ?? { text: 'OK', toolCalls: [], provider: 'groq', model: 'mock', usage: {} }
    },
  }

  const orchestrator = new AgentOrchestrator({
    router,
    memory,
    toolRegistry: registry,
    allowWrites: false,
    defaultLanguage: 'uz-Latn',
    useUzbekPrompt: true,
    fastLocalRouting: true,
  })

  return {
    dir,
    controller,
    registry,
    memory,
    orchestrator,
    actions,
    closedIds,
    getTabs: () => tabs,
    isPaused: () => pausedState,
    getApprovalPrompts: () => approvalPrompts,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

test('Uzbek stop, pause, close, resume and combined intents classify accurately', () => {
  const cases = [
    ['bo‘ldi, YouTube\'ni yop, musiqani to‘xtat', 'close_browser', { closeTarget: 'youtube', stopAndClose: true }],
    ['boldi youtubeni yop musiqani', 'close_browser', { closeTarget: 'youtube', stopAndClose: true }],
    ['musiqani to‘xtatib, oynani yop', 'close_browser', { closeTarget: 'youtube', stopAndClose: true }],
    ['YouTube\'ni yop', 'close_browser', { closeTarget: 'youtube', stopAndClose: false }],
    ['brauzerni yop', 'close_browser', { closeTarget: 'browser', stopAndClose: false }],
    ['musiqani o‘chir', 'stop_media', { mediaAction: 'pause' }],
    ['qo‘shiqni to‘xtat', 'stop_media', { mediaAction: 'pause' }],
    ['musiqani to‘xtat', 'stop_media', { mediaAction: 'pause' }],
    ['videoni pauza qil', 'pause_media', { mediaAction: 'pause' }],
    ['davom ettir', 'media_control', { mediaAction: 'resume' }],
    ['yana qo‘y', 'media_control', { mediaAction: 'resume' }],
    ['ovozini o‘chir', 'media_control', { mediaAction: 'mute' }],
    ['To‘xta!', 'stop_speaking', {}],
  ]

  for (const [text, expectedIntent, expectedParams] of cases) {
    const turn = resolveLanguageTurn({ userText: text })
    assert.equal(turn.intent, expectedIntent, `Intent mismatch for "${text}"`)
    for (const [k, v] of Object.entries(expectedParams)) {
      assert.equal(turn.extractedParameters[k], v, `Param "${k}" mismatch for "${text}"`)
    }
  }
})

test('1. "musiqani to‘xtat" pauses playback ONLY and never closes tab or browser', async () => {
  const env = makeMockEnv()
  try {
    const res = await env.orchestrator.runTurn({ userText: 'musiqani to‘xtat' })
    assert.equal(res.taskState, TASK_STATES.COMPLETED)
    assert.equal(res.mediaState, MEDIA_STATES.PAUSED_VERIFIED)
    assert.equal(res.verified, true)
    assert.deepEqual(res.tools, ['browser_media_control'])
    assert.equal(env.isPaused(), true)
    assert.equal(env.closedIds.length, 0)
    assert.equal(env.getTabs().length, 2)
    assert.equal(env.getApprovalPrompts(), 0)
    const states = res.taskLifecycle.map((s) => s.state)
    assert.ok(states.includes('STOPPING_PLAYBACK'))
    assert.ok(states.includes('PAUSED_VERIFIED'))
    assert.ok(!states.includes('CLOSING_TAB'))
  } finally {
    env.cleanup()
  }
})

test('2. "YouTube\'ni yop" closes ONLY managed YouTube tab and preserves personal tabs', async () => {
  const env = makeMockEnv()
  try {
    const res = await env.orchestrator.runTurn({ userText: "YouTube'ni yop" })
    assert.equal(res.taskState, TASK_STATES.COMPLETED)
    assert.equal(res.mediaState, MEDIA_STATES.TAB_CLOSED)
    assert.equal(res.verified, true)
    assert.deepEqual(res.tools, ['browser_close'])
    assert.deepEqual(env.closedIds, ['yt-1'])
    assert.equal(env.getTabs().length, 1)
    assert.equal(env.getTabs()[0].id, 'personal-1')
    assert.equal(env.getApprovalPrompts(), 0)
  } finally {
    env.cleanup()
  }
})

test('3. "boldi youtubeni yop musiqani" pauses first, verifies paused, then closes ONLY managed YouTube tab', async () => {
  const env = makeMockEnv()
  try {
    const res = await env.orchestrator.runTurn({ userText: 'boldi youtubeni yop musiqani' })
    assert.equal(res.taskState, TASK_STATES.COMPLETED)
    assert.equal(res.mediaState, MEDIA_STATES.TAB_CLOSED)
    assert.equal(res.verified, true)
    assert.equal(res.text, 'Musiqa to‘xtatildi va YouTube oynasi yopildi.')
    assert.deepEqual(res.tools, ['browser_media_control', 'browser_close'])
    assert.deepEqual(env.actions, ['pause_eval', 'close:yt-1'])
    assert.equal(env.isPaused(), true)
    assert.deepEqual(env.closedIds, ['yt-1'])
    assert.deepEqual(env.getTabs().map((t) => t.id), ['personal-1'])
    const states = res.taskLifecycle.map((s) => s.state)
    assert.ok(states.indexOf('STOPPING_PLAYBACK') < states.indexOf('PAUSED_VERIFIED'))
    assert.ok(states.indexOf('PAUSED_VERIFIED') < states.indexOf('CLOSING_TAB'))
    assert.ok(states.indexOf('CLOSING_TAB') < states.indexOf('TAB_CLOSED'))
    assert.ok(states.indexOf('TAB_CLOSED') < states.indexOf('COMPLETED'))
  } finally {
    env.cleanup()
  }
})

test('4. "brauzerni yop" closes managed tabs only and NEVER touches unrelated personal tabs', async () => {
  const env = makeMockEnv()
  try {
    const res = await env.orchestrator.runTurn({ userText: 'brauzerni yop' })
    assert.equal(res.taskState, TASK_STATES.COMPLETED)
    assert.deepEqual(env.closedIds, ['yt-1'])
    assert.deepEqual(env.getTabs().map((t) => t.id), ['personal-1'])
  } finally {
    env.cleanup()
  }
})

test('5. Partial failure: pause succeeds but close fails -> PARTIAL_SUCCESS (NEVER false COMPLETED)', async () => {
  const env = makeMockEnv({ closeSucceeds: false })
  try {
    const res = await env.orchestrator.runTurn({ userText: 'boldi youtubeni yop musiqani' })
    assert.equal(res.taskState, TASK_STATES.PARTIAL_SUCCESS)
    assert.equal(res.mediaState, MEDIA_STATES.PAUSED_VERIFIED)
    assert.equal(res.verified, false)
    assert.match(res.text, /Musiqa to‘xtatildi, lekin YouTube oynasi yopilmadi/)
    assert.ok(!/browser_close|browser_media_control|youtube_stop_playback/i.test(res.text))
  } finally {
    env.cleanup()
  }
})

test('6. Duplicate stop and duplicate close commands create ZERO duplicate tool actions', async () => {
  const env = makeMockEnv()
  try {
    const s1 = await env.orchestrator.runTurn({ userText: 'musiqani to‘xtat' })
    assert.equal(s1.taskState, TASK_STATES.COMPLETED)
    assert.equal(env.actions.length, 1)

    const s2 = await env.orchestrator.runTurn({ userText: 'musiqani to‘xtat' })
    assert.equal(s2.taskState, TASK_STATES.COMPLETED)
    assert.deepEqual(s2.tools, [])
    assert.equal(env.actions.length, 1)

    const c1 = await env.orchestrator.runTurn({ userText: "YouTube'ni yop" })
    assert.equal(c1.taskState, TASK_STATES.COMPLETED)
    assert.deepEqual(env.closedIds, ['yt-1'])

    const c2 = await env.orchestrator.runTurn({ userText: "YouTube'ni yop" })
    assert.equal(c2.taskState, TASK_STATES.COMPLETED)
    assert.deepEqual(c2.tools, [])
    assert.deepEqual(env.closedIds, ['yt-1'])
  } finally {
    env.cleanup()
  }
})

test('7. Internal tool names and raw JSON tool payloads never leak to the UI', async () => {
  const env = makeMockEnv({
    llmReply: {
      text: 'Kechirasiz, browser_close va youtube_stop_playback vositalari chaqirilmadi.',
      toolCalls: [],
      provider: 'groq',
      model: 'mock',
      usage: {},
    },
  })
  try {
    assert.equal(detectTextualToolCallMarkup('{"tool":"browser_close","target":"youtube"}'), true)
    assert.equal(detectTextualToolCallMarkup('{"name":"youtube_stop_playback"}'), true)
    assert.ok(!/browser_close|youtube_stop_playback/i.test(sanitizeUserFacingMessage('browser_close xatosi')))

    const regOutcome = await env.registry.execute('youtube_stop_playback', {})
    assert.equal(regOutcome.ok, false)
    assert.ok(!/youtube_stop_playback/i.test(regOutcome.error))

    const llmRes = await env.orchestrator.runTurn({ userText: 'qandaydir g‘alati amal bajar' })
    assert.equal(llmRes.taskState, TASK_STATES.FAILED)
    assert.equal(llmRes.blockedTextualToolCall, true)
    assert.ok(!/browser_close|youtube_stop_playback|browser_media_control/i.test(llmRes.text))
  } finally {
    env.cleanup()
  }
})
