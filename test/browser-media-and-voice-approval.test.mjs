import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { AgentOrchestrator, TASK_STATES } from '../bridge/ai/orchestrator.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { ScopedPermissionStore } from '../bridge/windows/telegram-adapter.mjs'
import { BrowserController, MEDIA_STATES, detectDefaultBrowser } from '../bridge/windows/browser-controller.mjs'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'

function makeEnv(workspace, browserControllerImpl = null) {
  const permStore = new ScopedPermissionStore({ filePath: join(workspace, 'perm.json'), env: {} })
  permStore.setCapability('APP_CONTROL', true)
  let approvalPrompts = 0
  const approval = new ApprovalEngine({
    permissionStore: permStore,
    onRequest: (rec) => {
      approvalPrompts++
      approval.decide(rec.id, false, 'unexpected modal prompt')
    },
  })
  const memory = new MemoryStore()
  const toolRegistry = new ToolRegistry({
    workspace,
    roots: [workspace],
    allowWrites: false,
    permissionStore: permStore,
    approvalEngine: approval,
    browserController: browserControllerImpl,
    openUrlFn: browserControllerImpl ? null : async (href) => ({ opened: true, verified: true, url: href }),
  })
  const router = {
    getSelectedProvider: () => 'groq',
    chat: async () => ({ text: 'unexpected llm call', provider: 'groq', model: 'mock', toolCalls: [] }),
  }
  const orchestrator = new AgentOrchestrator({
    router,
    memory,
    toolRegistry,
    useUzbekPrompt: true,
    allowWrites: false,
  })
  return { permStore, approval, memory, toolRegistry, orchestrator, getPrompts: () => approvalPrompts }
}

test('1. Persistent APP_CONTROL opens YouTube without modal approval while blocking SSRF & high-risk writes', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'jarvis-br-1-'))
  try {
    const h = makeEnv(ws)
    const ok = await h.toolRegistry.execute('open_approved_url', { url: 'https://www.youtube.com' })
    assert.equal(ok.ok, true)
    assert.equal(ok.decision, 'app_control_approved')
    assert.equal(h.getPrompts(), 0, 'Must NOT trigger modal approval when APP_CONTROL=true!')

    // SSRF loopback URL must still be denied!
    const ssrf = await h.toolRegistry.execute('open_approved_url', { url: 'http://127.0.0.1:8787/health' })
    assert.equal(ssrf.ok, false)
    assert.equal(ssrf.decision, 'denied_ssrf')

    // High-risk permanent write still blocked when ALLOW_WRITES=false!
    const hi = await h.toolRegistry.execute('win_mouse_action', {
      action: 'left_click',
      x: 5,
      y: 5,
      targetWindowTitle: 'Chrome',
    })
    assert.equal(hi.ok, false)
    assert.equal(hi.decision, 'blocked_read_only')
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('2, 3 & 4. Voice approval confirms/denies pending approval ID once and rejects expired approvals', async () => {
  let asked = null
  const eng = new ApprovalEngine({
    timeoutMs: 1200,
    onRequest: (rec) => { asked = rec },
  })
  const p1 = eng.requestApproval({ tool: 'custom_medium', risk: 'medium', reason: 'Test approve' })
  assert.equal(eng.hasPending(), true)
  assert.equal(eng.getLatestPending().id, asked.id)
  const d1 = eng.decide(asked.id, true, 'voice_or_text_confirmation')
  assert.equal(d1.ok, true)
  const r1 = await p1
  assert.equal(r1.approved, true)
  // Duplicate decision MUST be refused!
  const dDup = eng.decide(asked.id, true, 'duplicate')
  assert.equal(dDup.ok, false)

  // Denial flow
  const p2 = eng.requestApproval({ tool: 'custom_medium', risk: 'medium', reason: 'Test deny' })
  const d2 = eng.decide(asked.id, false, 'voice_or_text_confirmation')
  assert.equal(d2.ok, true)
  assert.equal((await p2).approved, false)

  // Expired approval flow
  const shortEng = new ApprovalEngine({
    timeoutMs: 25,
    onRequest: (rec) => { asked = rec },
  })
  const p3 = shortEng.requestApproval({ tool: 'custom_medium', risk: 'medium', reason: 'Test expire' })
  await new Promise((r) => setTimeout(r, 40))
  const r3 = await p3
  assert.equal(r3.approved, false)
  assert.equal(r3.decision, 'timed_out')
})

test('5 & 6. Default browser detection works on Windows & disconnected CDP reports honest unavailable', async () => {
  if (process.platform === 'win32') {
    const def = await detectDefaultBrowser()
    assert.ok(['edge', 'chrome', 'unavailable'].includes(def.browser))
  }
  const bc = new BrowserController({
    fetchJsonFn: async () => null,
    detectBrowserFn: async () => ({ browser: 'unavailable', executablePath: null }),
  })
  const st = await bc.getStatus()
  assert.equal(st.available, false)
  assert.equal(st.status, 'unavailable')
  const playRes = await bc.youtubeSearchAndPlay({ query: 'test' })
  assert.equal(playRes.ok, false)
  assert.equal(playRes.verified, false)
  assert.equal(playRes.mediaState, MEDIA_STATES.FAILED)
})

test('7, 8, 9, 10, 11, 12, 13 & 14. Exact Uzbek YouTube intent, composite PLAYBACK_VERIFIED lifecycle, PLAYER_OPENED honesty & follow-ups', async () => {
  for (const phrase of [
    'browserdan youtubeni och va Jahongir Otajonovni Ayol makri musiqasini qo‘y',
    "Jahongir Otajonov Ayol makri musiqasini YouTube'dan qo‘y",
  ]) {
    const turn = resolveLanguageTurn({ userText: phrase })
    assert.equal(turn.intent, 'media_play', phrase)
    assert.match(turn.extractedParameters.mediaQuery, /Jahongir\s+Otajonov/i)
    assert.match(turn.extractedParameters.mediaQuery, /Ayol\s+makri/i)
    assert.equal(turn.extractedParameters.pickIndex, 0)
    assert.equal(turn.extractedParameters.play, true)
  }

  for (const [phrase, expectedAction] of [
    ['endi shu musiqani qo‘y', 'play'],
    ['birinchi videoni qo‘y', 'pick'],
    ['play tugmasini bos', 'play'],
    ['ovozini balandroq qil', 'volume_up'],
    ['ovozini pasaytir', 'volume_down'],
    ['davom ettir', 'resume'],
    ['keyingi qo‘shiqni qo‘y', 'next'],
  ]) {
    const turn = resolveLanguageTurn({ userText: phrase })
    assert.equal(turn.intent, 'media_control', phrase)
    assert.equal(turn.extractedParameters.mediaAction, expectedAction, phrase)
  }

  const ws = mkdtempSync(join(tmpdir(), 'jarvis-br-yt-'))
  try {
    let fakeMode = 'verified'
    const fakeBrowser = {
      getStatus: async () => ({ available: true, status: 'connected', browser: 'edge', tabs: [] }),
      openUrl: async (url) => ({ ok: true, opened: true, verified: true, url }),
      youtubeSearchAndPlay: async ({ query, pickIndex }) => {
        if (fakeMode === 'player_only') {
          return {
            ok: false,
            mediaState: 'PLAYER_OPENED',
            verified: false,
            query,
            selectedTitle: 'Jahongir Otajonov - Ayol makri',
            error: 'Player hali paused holatida.',
          }
        }
        return {
          ok: true,
          mediaState: 'PLAYBACK_VERIFIED',
          lifecycle: ['PENDING', 'APP_OPENED', 'SEARCHING', 'RESULT_SELECTED', 'PLAYER_OPENED', 'PLAYING', 'PLAYBACK_VERIFIED'],
          verified: true,
          state: 'verified',
          browser: 'edge',
          query,
          pickIndex,
          selectedTitle: 'Jahongir Otajonov - Ayol makri',
          selectedUrl: 'https://www.youtube.com/watch?v=TEST12345',
          muted: false,
          volume: 0.8,
          currentTimeStart: 0.2,
          currentTimeEnd: 2.0,
          deltaSec: 1.8,
        }
      },
      mediaControl: async ({ action }) => {
        if (fakeMode === 'disconnected') {
          return { ok: false, mediaState: 'FAILED', verified: false, status: 'unavailable', error: 'Brauzer uzilgan.' }
        }
        return { ok: true, mediaState: action === 'pause' ? 'PLAYER_OPENED' : 'PLAYING', verified: true, state: 'verified', volume: 1 }
      },
    }
    const h = makeEnv(ws, fakeBrowser)

    // A. PLAYER_OPENED must NOT complete or verify playback!
    fakeMode = 'player_only'
    const notYet = await h.orchestrator.runTurn({ userText: "Jahongir Otajonov Ayol makri musiqasini YouTube'dan qo‘y" })
    assert.equal(notYet.verified, false)
    assert.equal(notYet.mediaState, 'PLAYER_OPENED')
    assert.notEqual(notYet.taskState, TASK_STATES.COMPLETED)
    assert.equal(h.getPrompts(), 0)

    // B. PLAYBACK_VERIFIED completes cleanly!
    fakeMode = 'verified'
    const played = await h.orchestrator.runTurn({ userText: 'browserdan youtubeni och va Jahongir Otajonovni Ayol makri musiqasini qo‘y' })
    assert.equal(played.verified, true)
    assert.equal(played.taskState, TASK_STATES.COMPLETED)
    assert.equal(played.mediaState, 'PLAYBACK_VERIFIED')
    assert.match(played.text, /PLAYBACK_VERIFIED/)
    assert.equal(h.getPrompts(), 0)

    // C. Follow-up commands use saved media context!
    const vol = await h.orchestrator.runTurn({ userText: 'ovozini balandroq qil' })
    assert.equal(vol.verified, true)
    const paused = await h.orchestrator.runTurn({ userText: 'to‘xtat' })
    assert.equal(paused.verified, true)
    const resumed = await h.orchestrator.runTurn({ userText: 'davom ettir' })
    assert.equal(resumed.verified, true)

    // D. Disconnected browser reports honest FAILED (never false success!).
    fakeMode = 'disconnected'
    const disc = await h.orchestrator.runTurn({ userText: 'keyingi qo‘shiqni qo‘y' })
    assert.equal(disc.verified, false)
    assert.equal(disc.taskState, TASK_STATES.FAILED)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})
