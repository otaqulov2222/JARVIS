import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { AgentOrchestrator, TASK_STATES, sanitizeUserFacingMessage } from '../bridge/ai/orchestrator.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { TelegramAdapter } from '../bridge/windows/telegram-adapter.mjs'

const neverLlm = {
  getSelectedProvider: () => 'auto',
  async chat() {
    throw new Error('LLM should NOT be called for deterministic routing!')
  },
}

test('1. Telegram stale ElementNotAvailableException returns clean Uzbek error (zero stack trace/.ps1 leak)', async () => {
  const fakeAppRegistry = {
    discover: async () => [],
    resolve: () => ({ id: 'telegram', displayName: 'Telegram Desktop', exePath: 'C:\\Telegram\\Telegram.exe', riskTier: 'T1' }),
    launch: async () => ({ verified: true, desktopMatchesInput: true, pid: 1001, hwnd: 2002, windowStatus: 'WINDOW_READY', windowTitle: 'Saved Messages' }),
  }
  const adapter = new TelegramAdapter({
    appRegistry: fakeAppRegistry,
    runner: async () => {
      throw new Error('Exception calling "FindAll" with "2" argument(s): ElementNotAvailableException at C:\\Users\\VAKSINA\\AppData\\Local\\Temp\\jarvis-ps-24352-abc.ps1:1389')
    },
  })
  const res = await adapter.sendMessage({ contact: 'Saydirasulov', message: 'Salom' })
  assert.equal(res.ok, false)
  assert.equal(res.verified, false)
  assert.equal(res.code, 'telegram_uia_transient')
  assert.equal(res.error, 'Telegram bilan aloqa vaqtincha uzildi. Xabar yuborilganini tekshirish kerak.')
  assert.ok(!/ElementNotAvailableException|jarvis-ps-|FindAll|\.ps1/i.test(res.error))

  const sanitized = sanitizeUserFacingMessage('Error: Exception calling "FindAll" ElementNotAvailableException C:\\Users\\VAKSINA\\AppData\\Local\\Temp\\jarvis-ps-24352-x.ps1')
  assert.ok(!/ElementNotAvailableException|jarvis-ps-|FindAll|\.ps1/i.test(sanitized))

  const src = readFileSync(resolve('bridge/windows/telegram-adapter.mjs'), 'utf8')
  assert.match(src, /catch \[System\.Windows\.Automation\.ElementNotAvailableException\]/)
  assert.match(src, /\$uiaStaleCount/)
})

test('2. "yangi powershell och" and "men yangisini och dedim" request newWindow=true and NEVER trigger close_app', async () => {
  const launchCalls = []
  const mem = new MemoryStore()
  const toolRegistry = {
    getSchemas: () => [],
    async execute(name, args) {
      launchCalls.push({ name, args })
      return {
        ok: true,
        verified: true,
        data: {
          displayName: 'Windows PowerShell',
          action: args.newWindow ? 'opened_new_window' : 'focused_existing',
          isNewWindow: Boolean(args.newWindow),
          pid: args.newWindow ? 9999 : 1111,
          hwnd: args.newWindow ? 8888 : 2222,
        },
      }
    },
  }
  const orch = new AgentOrchestrator({ router: neverLlm, memory: mem, toolRegistry, defaultLanguage: 'uz-Latn', useUzbekPrompt: true })

  const r1 = await orch.runTurn({ userText: 'yangi powershell och' })
  assert.equal(r1.verified, true)
  assert.equal(launchCalls.length, 1)
  assert.equal(launchCalls[0].name, 'open_approved_app')
  assert.equal(launchCalls[0].args.newWindow, true)
  assert.match(r1.text, /yangi oynasi ochildi/i)
  assert.ok(!/PID|HWND/i.test(r1.text))

  // Follow-up: "men yangisini och dedim" MUST reuse lastAppOpened with newWindow=true (NOT close_app!)
  const tFollow = resolveLanguageTurn({ userText: 'men yangisini och dedim', preferredLanguage: 'uz-Latn' })
  assert.equal(tFollow.intent, 'open_resource')
  const r2 = await orch.runTurn({ userText: 'men yangisini och dedim' })
  assert.equal(launchCalls.length, 2)
  assert.equal(launchCalls[1].name, 'open_approved_app')
  assert.equal(launchCalls[1].args.newWindow, true)
  assert.equal(r2.verified, true)
  assert.ok(!/yopish bloklangan/i.test(r2.text))

  // "powershellni yop" remains strictly close_app (never mixed with open_resource!)
  const tClose = resolveLanguageTurn({ userText: 'powershellni yop', preferredLanguage: 'uz-Latn' })
  assert.equal(tClose.intent, 'close_app')
})

test('3. "boldi tuhta" pauses active YouTube (PAUSED_VERIFIED), fails honestly on disconnect, and speech-only stop leaves video playing', async () => {
  let pauseOk = true
  const pauseCalls = []
  const mem = new MemoryStore()
  const toolRegistry = {
    getSchemas: () => [],
    async execute(name, args) {
      if (name === 'browser_media_control') {
        pauseCalls.push(args)
        if (!pauseOk) return { ok: false, verified: false, error: 'browser_disconnected' }
        return { ok: true, verified: true, data: { mediaState: 'PAUSED_VERIFIED', targetId: 'yt-1' } }
      }
      return { ok: false, verified: false }
    },
  }
  const orch = new AgentOrchestrator({ router: neverLlm, memory: mem, toolRegistry, defaultLanguage: 'uz-Latn', useUzbekPrompt: true })

  // Speech-only stop leaves YouTube untouched.
  mem.setMediaContext({ targetId: 'yt-1', mediaState: 'PLAYBACK_VERIFIED', playbackState: 'PLAYBACK_VERIFIED', ownedByJarvis: true })
  const sp = await orch.runTurn({ userText: "JARVIS gapirishni to'xtat" })
  assert.equal(pauseCalls.length, 0)
  assert.equal(sp.spokenText, "To'xtatdim.")

  // "boldi tuhta" MUST pause active YouTube and verify PAUSED_VERIFIED!
  const p1 = await orch.runTurn({ userText: 'boldi tuhta' })
  assert.equal(pauseCalls.length, 1)
  assert.equal(p1.mediaState, 'PAUSED_VERIFIED')
  assert.equal(p1.verified, true)

  // Failed pause MUST NOT report false "To‘xtatdim."!
  pauseOk = false
  mem.setMediaContext({ targetId: 'yt-1', mediaState: 'PLAYBACK_VERIFIED', playbackState: 'PLAYBACK_VERIFIED', ownedByJarvis: true })
  const pFail = await orch.runTurn({ userText: 'boldi tuhta' })
  assert.equal(pFail.taskState, TASK_STATES.FAILED)
  assert.equal(pFail.verified, false)
  assert.ok(!/^To‘xtatdim\.$/i.test(pFail.text))
})
