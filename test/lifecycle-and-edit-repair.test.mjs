import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { APP_LIFECYCLE_STATES, InstalledAppRegistry } from '../bridge/windows/app-registry.mjs'
import { TelegramAdapter } from '../bridge/windows/telegram-adapter.mjs'
import { AgentOrchestrator, TASK_STATES, sanitizeUserFacingMessage } from '../bridge/ai/orchestrator.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'

const neverLlm = {
  getSelectedProvider: () => 'auto',
  async chat() {
    throw new Error('LLM must not be called for deterministic lifecycle/edit commands!')
  },
}

function makeFakeRegistry(runner) {
  const reg = new InstalledAppRegistry({ runner, fileExistsFn: () => true })
  reg._lastScanAt = Date.now()
  reg._apps.set('telegram', {
    id: 'telegram',
    displayName: 'Telegram Desktop',
    aliases: ['telegram', 'телеграм'],
    exePath: 'C:\\Users\\VAKSINA\\AppData\\Roaming\\Telegram Desktop\\Telegram.exe',
    processMatch: ['Telegram'],
    windowMatch: ['Telegram'],
    riskTier: 'T1',
    sensitiveActionsTier: 'T3',
    capabilities: ['launch', 'focus'],
  })
  reg._apps.set('powershell', {
    id: 'powershell',
    displayName: 'Windows PowerShell',
    aliases: ['powershell', 'windows powershell'],
    exePath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    processMatch: ['powershell'],
    windowMatch: ['PowerShell'],
    riskTier: 'T3',
    sensitiveActionsTier: 'T3',
    capabilities: ['launch'],
  })
  return reg
}

test('Lifecycle states are exported and close() strictly protects host/parent PID and unowned T3 PowerShell', async () => {
  assert.equal(APP_LIFECYCLE_STATES.NOT_RUNNING, 'NOT_RUNNING')
  assert.equal(APP_LIFECYCLE_STATES.RUNNING_VISIBLE, 'RUNNING_VISIBLE')
  assert.equal(APP_LIFECYCLE_STATES.RUNNING_MINIMIZED, 'RUNNING_MINIMIZED')
  assert.equal(APP_LIFECYCLE_STATES.RUNNING_TRAY, 'RUNNING_TRAY')
  assert.equal(APP_LIFECYCLE_STATES.STARTING, 'STARTING')
  assert.equal(APP_LIFECYCLE_STATES.RESTORING, 'RESTORING')
  assert.equal(APP_LIFECYCLE_STATES.CLOSING, 'CLOSING')
  assert.equal(APP_LIFECYCLE_STATES.EXITED, 'EXITED')

  const runnerCalls = []
  const reg = makeFakeRegistry(async (req) => {
    runnerCalls.push(req)
    return {
      ok: true,
      status: 'APP_EXITED',
      lifecycle: 'EXITED',
      closed: true,
      hiddenToTray: false,
      processCountBefore: 1,
      processCountAfter: 0,
      windowsSignalled: 1,
    }
  })

  // Self PID blocked
  const selfRes = await reg.close('powershell', { targetPid: process.pid })
  assert.equal(selfRes.ok, false)
  assert.equal(selfRes.code, 'protected_host_process')

  // Parent PID blocked
  if (process.ppid > 0) {
    const parentRes = await reg.close('powershell', { targetPid: process.ppid })
    assert.equal(parentRes.ok, false)
    assert.equal(parentRes.code, 'protected_host_process')
  }

  // Unowned T3 PowerShell blocked
  const unownedRes = await reg.close('powershell')
  assert.equal(unownedRes.ok, false)
  assert.equal(unownedRes.code, 't3_close_blocked')
  assert.equal(runnerCalls.length, 0)

  // Explicit JARVIS-owned T3 PowerShell PID allowed via WM_CLOSE
  const ownedRes = await reg.close('powershell', { targetPid: 99999, targetHwnd: 123456 })
  assert.equal(ownedRes.ok, true)
  assert.equal(ownedRes.status, 'APP_EXITED')
  assert.equal(ownedRes.lifecycle, 'EXITED')
  assert.equal(runnerCalls.length, 1)
  assert.equal(runnerCalls[0].input.targetPid, 99999)
  assert.equal(runnerCalls[0].input.targetHwnd, 123456)
  assert.equal(runnerCalls[0].input.selfPid, process.pid)
  assert.equal(runnerCalls[0].input.parentPid, process.ppid)
})

test('close() honestly separates APP_EXITED vs WINDOW_HIDDEN (RUNNING_TRAY) and orchestrator uses clean Uzbek messages', async () => {
  const mem = new MemoryStore()
  let nextResult = {
    ok: true,
    verified: true,
    data: { displayName: 'Telegram Desktop', closed: false, hiddenToTray: true, status: 'WINDOW_HIDDEN', lifecycle: 'RUNNING_TRAY' },
  }
  const toolRegistry = {
    getSchemas: () => [],
    async execute(name) {
      assert.equal(name, 'close_approved_app')
      return nextResult
    },
  }
  const orch = new AgentOrchestrator({ router: neverLlm, memory: mem, toolRegistry, defaultLanguage: 'uz-Latn', useUzbekPrompt: true })

  const trayRes = await orch.runTurn({ userText: 'telegramni yop' })
  assert.equal(trayRes.verified, true)
  assert.equal(trayRes.text, 'Telegram Desktop oynasi yashirildi, lekin jarayon hali tray’da ishlayapti.')
  assert.ok(!/to['‘’]liq yopildi/i.test(trayRes.text))

  nextResult = {
    ok: true,
    verified: true,
    data: { displayName: 'Telegram Desktop', closed: true, hiddenToTray: false, status: 'APP_EXITED', lifecycle: 'EXITED', exitMethod: 'ctrl_q' },
  }
  const exitRes = await orch.runTurn({ userText: 'telegramni yop' })
  assert.equal(exitRes.verified, true)
  assert.equal(exitRes.text, 'Telegram Desktop to‘liq yopildi.')
})

test('"dasturni toliq yop" uses lastAppOpened with fullExit=true, handles PARTIAL_SUCCESS, and strips empty "()" from PID text', async () => {
  assert.equal(resolveLanguageTurn({ userText: 'dasturni toliq yop', preferredLanguage: 'uz-Latn' }).intent, 'close_app')
  assert.equal(resolveLanguageTurn({ userText: "telegramni to'liq yop", preferredLanguage: 'uz-Latn' }).intent, 'close_app')
  assert.equal(resolveLanguageTurn({ userText: 'butunlay yop', preferredLanguage: 'uz-Latn' }).intent, 'close_app')

  const cleaned = sanitizeUserFacingMessage('Telegram jarayoni ishlamoqda (PID 12345), lekin oyna tiklanmadi.')
  assert.ok(!/\(\s*\)/.test(cleaned), `Empty parens remained: ${cleaned}`)
  assert.ok(!/PID/i.test(cleaned))

  const mem = new MemoryStore()
  const calls = []
  let closeMode = 'tray'
  const toolRegistry = {
    getSchemas: () => [],
    async execute(name, args) {
      calls.push({ name, args })
      if (name === 'open_approved_app') {
        return { ok: true, verified: true, data: { displayName: 'Telegram Desktop', action: 'restored_from_tray', pid: 555, hwnd: 888 } }
      }
      if (name === 'close_approved_app') {
        return closeMode === 'tray'
          ? { ok: true, verified: true, data: { displayName: 'Telegram Desktop', closed: false, hiddenToTray: true, status: 'WINDOW_HIDDEN', lifecycle: 'RUNNING_TRAY', exitMethod: 'incomplete' } }
          : { ok: true, verified: true, data: { displayName: 'Telegram Desktop', closed: true, hiddenToTray: false, status: 'APP_EXITED', lifecycle: 'EXITED', exitMethod: 'ctrl_q' } }
      }
      throw new Error(`Unexpected tool: ${name}`)
    },
  }
  const orch = new AgentOrchestrator({ router: neverLlm, memory: mem, toolRegistry, defaultLanguage: 'uz-Latn', useUzbekPrompt: true })

  // 1. Open Telegram (restored from tray) -> records lastAppOpened
  const openRes = await orch.runTurn({ userText: 'telegram dasturini och' })
  assert.equal(openRes.taskState, TASK_STATES.COMPLETED)
  assert.equal(openRes.text, 'Telegram Desktop tray’dan tiklandi va tasdiqlandi.')
  assert.equal(mem.projectContext.lastAppOpened, 'Telegram')

  // 2. "dasturni toliq yop" when process remains in tray -> honest PARTIAL_SUCCESS, NOT false full exit!
  const partialRes = await orch.runTurn({ userText: 'dasturni toliq yop' })
  assert.equal(partialRes.taskState, TASK_STATES.PARTIAL_SUCCESS)
  assert.equal(partialRes.verified, false)
  assert.equal(calls[1].name, 'close_approved_app')
  assert.equal(calls[1].args.app, 'Telegram')
  assert.equal(calls[1].args.fullExit, true)
  assert.equal(partialRes.text, 'Telegram Desktop oynasi yashirildi, lekin jarayon hali tray’da ishlayapti.')

  // 3. "dasturni toliq yop" when Ctrl+Q / tray Quit exits Telegram -> COMPLETED + clears lastAppOpened!
  closeMode = 'exit'
  const exitRes = await orch.runTurn({ userText: 'dasturni toliq yop' })
  assert.equal(exitRes.taskState, TASK_STATES.COMPLETED)
  assert.equal(exitRes.verified, true)
  assert.equal(exitRes.text, 'Telegram Desktop to‘liq yopildi.')
  // Verify exact user phrase "ajoyib endi telegramni toliq yop" routes to close_app with fullExit=true
  assert.equal(resolveLanguageTurn({ userText: 'ajoyib endi telegramni toliq yop', preferredLanguage: 'uz-Latn' }).intent, 'close_app')
  const userCloseRes = await orch.runTurn({ userText: 'ajoyib endi telegramni toliq yop' })
  assert.equal(userCloseRes.taskState, TASK_STATES.COMPLETED)
  assert.equal(calls.at(-1).name, 'close_approved_app')
  assert.equal(calls.at(-1).args.fullExit, true)
  assert.equal(calls.at(-1).args.app, 'Telegram')
})

test('yangi powershell och records managed window -> men yangisini yop closes ONLY that PID/HWND', async () => {
  const mem = new MemoryStore()
  const calls = []
  const toolRegistry = {
    getSchemas: () => [],
    async execute(name, args) {
      calls.push({ name, args })
      if (name === 'open_approved_app') {
        return {
          ok: true,
          verified: true,
          data: {
            displayName: 'Windows PowerShell',
            action: 'opened_new_window',
            isNewWindow: true,
            pid: 42424,
            hwnd: 778899,
            desktopMatchesInput: true,
          },
        }
      }
      if (name === 'close_approved_app') {
        return {
          ok: true,
          verified: true,
          data: {
            displayName: 'Windows PowerShell',
            closed: true,
            hiddenToTray: false,
            status: 'APP_EXITED',
            lifecycle: 'EXITED',
          },
        }
      }
      throw new Error(`Unexpected tool: ${name}`)
    },
  }
  const orch = new AgentOrchestrator({ router: neverLlm, memory: mem, toolRegistry, defaultLanguage: 'uz-Latn', useUzbekPrompt: true })

  const openTurn = await orch.runTurn({ userText: 'yangi powershell och' })
  assert.equal(openTurn.taskState, TASK_STATES.COMPLETED)
  assert.equal(openTurn.verified, true)
  assert.deepEqual(mem.getLatestManagedWindow('powershell')?.pid, 42424)
  assert.deepEqual(mem.getLatestManagedWindow('powershell')?.hwnd, 778899)

  assert.equal(resolveLanguageTurn({ userText: 'men yangisini yop', preferredLanguage: 'uz-Latn' }).intent, 'close_app')
  const closeTurn = await orch.runTurn({ userText: 'men yangisini yop' })
  assert.equal(closeTurn.taskState, TASK_STATES.COMPLETED)
  assert.equal(closeTurn.verified, true)
  assert.equal(closeTurn.text, 'Windows PowerShell to‘liq yopildi.')
  assert.equal(calls.at(-1).name, 'close_approved_app')
  assert.equal(calls.at(-1).args.app, 'powershell')
  assert.equal(calls.at(-1).args.targetPid, 42424)
  assert.equal(calls.at(-1).args.targetHwnd, 778899)
  assert.equal(mem.getLatestManagedWindow('powershell'), null)
})

test('telegram_edit_message is registered, validates inputs, and catches ElementNotAvailableException cleanly', async () => {
  const reg = new ToolRegistry({
    workspace: process.cwd(),
    appRegistry: makeFakeRegistry(async () => ({})),
    telegramAdapter: new TelegramAdapter({
      appRegistry: makeFakeRegistry(async () => ({})),
      runner: async () => {
        throw new Error('ElementNotAvailableException at C:\\Users\\VAKSINA\\AppData\\Local\\Temp\\jarvis-ps-123.ps1:99')
      },
    }),
  })
  const schemas = reg.getSchemas()
  assert.ok(schemas.some((s) => s.name === 'telegram_edit_message'))
  assert.ok(schemas.some((s) => s.name === 'telegram_delete_message'))
  assert.ok(schemas.some((s) => s.name === 'close_approved_app'))

  const adapter = new TelegramAdapter({
    appRegistry: makeFakeRegistry(async () => ({})),
    runner: async () => {
      throw new Error('ElementNotAvailableException at C:\\Users\\VAKSINA\\AppData\\Local\\Temp\\jarvis-ps-123.ps1:99')
    },
  })

  const missingOld = await adapter.editMessage({ contact: 'SHERIK', oldMessage: '', newMessage: 'salomlar' })
  assert.equal(missingOld.ok, false)
  assert.equal(missingOld.code, 'missing_message_id')

  const missingNew = await adapter.editMessage({ contact: 'SHERIK', oldMessage: 'salom', newMessage: '' })
  assert.equal(missingNew.ok, false)
  assert.equal(missingNew.code, 'missing_new_message')

  const errRes = await adapter.editMessage({ contact: 'SHERIK', oldMessage: 'salom', newMessage: 'salomlar' })
  assert.equal(errRes.ok, false)
  assert.equal(errRes.verified, false)
  assert.equal(errRes.code, 'telegram_uia_transient')
  assert.ok(!/ElementNotAvailableException|\.ps1|jarvis-ps-/i.test(errRes.error))
  assert.ok(!/telegram_edit_message/i.test(sanitizeUserFacingMessage('telegram_edit_message xato')))
})

test('Follow-up edit and delete reuse lastSentTelegramMessage without re-asking recipient', async () => {
  const mem = new MemoryStore()
  mem.setLastSentTelegramMessage({ contact: 'SHERIK', isSelfChat: false, message: 'salom', verified: true })
  const calls = []
  const toolRegistry = {
    getSchemas: () => [],
    async execute(name, args) {
      calls.push({ name, args })
      if (name === 'telegram_edit_message') {
        return { ok: true, verified: true, data: { status: 'EDITED_VERIFIED' } }
      }
      if (name === 'telegram_delete_message') {
        return { ok: true, verified: true, data: { status: 'DELETED_VERIFIED', scope: args.scope } }
      }
      throw new Error(`Unexpected tool: ${name}`)
    },
  }
  const orch = new AgentOrchestrator({ router: neverLlm, memory: mem, toolRegistry, defaultLanguage: 'uz-Latn', useUzbekPrompt: true })

  // Edit with -ga suffix on new text ("salomlarga o'zgartir") must NOT steal contact!
  const editRes1 = await orch.runTurn({ userText: "salom xabarini salomlarga o'zgartir" })
  assert.equal(editRes1.taskState, TASK_STATES.COMPLETED)
  assert.equal(editRes1.text, 'Xabar tahrirlandi.')
  assert.equal(calls[0].name, 'telegram_edit_message')
  assert.equal(calls[0].args.contact, 'SHERIK')
  assert.equal(calls[0].args.oldMessage, 'salom')
  assert.equal(calls[0].args.newMessage, 'salomlar')
  assert.equal(mem.getLastSentTelegramMessage()?.message, 'salomlar')

  // Explicit contact + deb o'zgartir
  const editRes2 = await orch.runTurn({ userText: "Ali'ga salomlar xabarini hayr deb o'zgartir" })
  assert.equal(editRes2.taskState, TASK_STATES.COMPLETED)
  assert.equal(calls[1].args.contact, 'Ali')
  assert.equal(calls[1].args.oldMessage, 'salomlar')
  assert.equal(calls[1].args.newMessage, 'hayr')

  // Delete follow-up without repeating recipient
  const delRes = await orch.runTurn({ userText: "hayr xabarini o'chir" })
  assert.equal(delRes.taskState, TASK_STATES.COMPLETED)
  assert.equal(calls[2].name, 'telegram_delete_message')
  assert.equal(calls[2].args.scope, 'for_everyone')
  assert.equal(calls[2].args.message, 'hayr')

  // clearConversation wipes lastSentTelegramMessage
  mem.clearConversation()
  assert.equal(mem.getLastSentTelegramMessage(), null)
})

test('Live screenshot regressions: "telergamni yop", "youttube dan ... qo", and "yozgan salom xabarini o\'chirib tashla"', async () => {
  // 1. Typo close: "telergamni yop" -> close_app with app="Telegram"
  const r1 = resolveLanguageTurn({ userText: 'telergamni yop', preferredLanguage: 'uz-Latn' })
  assert.equal(r1.intent, 'close_app')
  assert.equal(r1.extractedParameters.app, 'Telegram')

  // 2. Typo play: "youttube dan AGA ni Xushla mani musiqasini qo" -> media_play with clean query
  const r2 = resolveLanguageTurn({ userText: 'youttube dan AGA ni Xushla mani musiqasini qo', preferredLanguage: 'uz-Latn' })
  assert.equal(r2.intent, 'media_play')
  assert.equal(r2.extractedParameters.mediaQuery, 'AGA Xushla mani')
  assert.equal(r2.extractedParameters.play, true)

  // 3. Delete after real send: "yozgan salom xabarini o'chirib tashla" -> message="salom" (NOT "yozgan salom"!)
  const mem = new MemoryStore()
  mem.setLastSentTelegramMessage({ contact: 'saydirasulov', isSelfChat: false, message: 'salom', verified: true })
  const calls = []
  const toolRegistry = {
    getSchemas: () => [],
    async execute(name, args) {
      calls.push({ name, args })
      if (name === 'close_approved_app') {
        return { ok: true, verified: true, data: { displayName: 'Telegram Desktop', closed: false, hiddenToTray: true, status: 'WINDOW_HIDDEN', lifecycle: 'RUNNING_TRAY' } }
      }
      if (name === 'youtube_search_and_play') {
        return { ok: true, verified: true, data: { title: 'AGA - Xushla mani', playbackState: 'PLAYBACK_VERIFIED', mediaState: 'PLAYBACK_VERIFIED', url: 'https://www.youtube.com/watch?v=abc123def45' } }
      }
      if (name === 'telegram_delete_message') {
        return { ok: true, verified: true, data: { status: 'DELETED_VERIFIED', scope: args.scope } }
      }
      throw new Error(`Unexpected tool: ${name}`)
    },
  }
  const orch = new AgentOrchestrator({ router: neverLlm, memory: mem, toolRegistry, defaultLanguage: 'uz-Latn', useUzbekPrompt: true })

  const closeRes = await orch.runTurn({ userText: 'telergamni yop' })
  assert.equal(closeRes.taskState, TASK_STATES.COMPLETED)
  assert.equal(calls[0].name, 'close_approved_app')
  assert.equal(calls[0].args.app, 'Telegram')

  const playRes = await orch.runTurn({ userText: 'youttube dan AGA ni Xushla mani musiqasini qo' })
  assert.equal(playRes.taskState, TASK_STATES.COMPLETED)
  assert.equal(calls[1].name, 'youtube_search_and_play')
  assert.equal(calls[1].args.query, 'AGA Xushla mani')

  const delRes = await orch.runTurn({ userText: "yozgan salom xabarini o'chirib tashla" })
  assert.equal(delRes.taskState, TASK_STATES.COMPLETED)
  assert.equal(calls[2].name, 'telegram_delete_message')
  assert.equal(calls[2].args.contact, 'saydirasulov')
  assert.equal(calls[2].args.message, 'salom')
  assert.ok(!/yozgan/i.test(calls[2].args.message))

  // 4. Generic delete reference: "yozgan xabarimni o'chirib tashla" falls back to lastSent.message
  const delRef = await orch.runTurn({ userText: "yozgan xabarimni o'chirib tashla" })
  assert.equal(delRef.taskState, TASK_STATES.COMPLETED)
  assert.equal(calls[3].args.contact, 'saydirasulov')
  assert.equal(calls[3].args.message, 'salom')

  // 5. Screenshot edit phrase: "yozgan salom xabarini tahrirla qalaysan deb tahrirla" -> old="salom", new="qalaysan"
  const editToolRegistry = {
    getSchemas: () => [],
    async execute(name, args) {
      calls.push({ name, args })
      return { ok: true, verified: true, data: { status: 'EDITED_VERIFIED' } }
    },
  }
  const editOrch = new AgentOrchestrator({ router: neverLlm, memory: mem, toolRegistry: editToolRegistry, defaultLanguage: 'uz-Latn', useUzbekPrompt: true })
  const editPhraseRes = await editOrch.runTurn({ userText: 'yozgan salom xabarini tahrirla qalaysan deb tahrirla' })
  assert.equal(editPhraseRes.taskState, TASK_STATES.COMPLETED)
  assert.equal(calls.at(-1).name, 'telegram_edit_message')
  assert.equal(calls.at(-1).args.contact, 'saydirasulov')
  assert.equal(calls.at(-1).args.oldMessage, 'salom')
  assert.equal(calls.at(-1).args.newMessage, 'qalaysan')

  // 6. Dec 28 live regressions:
  //    - "endi telegramdan saydirasulov kontaktiga salom deb yoz" -> contact="saydirasulov" (NOT "endi telegramdan saydirasulov"!)
  const dec28Turn = resolveLanguageTurn({ userText: 'endi telegramdan saydirasulov kontaktiga salom deb yoz', preferredLanguage: 'uz-Latn' })
  assert.equal(dec28Turn.intent, 'telegram_send')
  assert.equal(dec28Turn.extractedParameters.contact, 'saydirasulov')
  assert.equal(dec28Turn.extractedParameters.message, 'salom')

  //    - Failed contact_not_found -> "saydirasulov kontaktini nazarda tutdim" retries with pending message "salom"
  const retryMem = new MemoryStore()
  const retryCalls = []
  let firstSend = true
  const retryRegistry = {
    getSchemas: () => [],
    async execute(name, args) {
      retryCalls.push({ name, args })
      if (firstSend) {
        firstSend = false
        return { ok: false, verified: false, data: { code: 'contact_not_found' }, error: 'topilmadi' }
      }
      return { ok: true, verified: true, data: { deliveryStatus: 'DELIVERED_VERIFIED' } }
    },
  }
  const retryOrch = new AgentOrchestrator({ router: neverLlm, memory: retryMem, toolRegistry: retryRegistry, defaultLanguage: 'uz-Latn', useUzbekPrompt: true })
  const failTurn = await retryOrch.runTurn({ userText: 'endi telegramdan saydirasulovx kontaktiga salom deb yoz' })
  assert.equal(failTurn.taskState, TASK_STATES.FAILED)
  const corrTurn = await retryOrch.runTurn({ userText: 'saydirasulov kontaktini nazarda tutdim' })
  assert.equal(corrTurn.taskState, TASK_STATES.COMPLETED)
  assert.equal(corrTurn.verified, true)
  assert.equal(retryCalls[1].name, 'telegram_send_message')
  assert.equal(retryCalls[1].args.contact, 'saydirasulov')
  assert.equal(retryCalls[1].args.message, 'salom')

  //    - Delete without apostrophe: "salom xabarini ochir"
  const delNoApos = resolveLanguageTurn({ userText: 'salom xabarini ochir', preferredLanguage: 'uz-Latn' })
  assert.equal(delNoApos.intent, 'telegram_delete')

  //    - Comprehensive Uzbek delete/edit phrasing matrix (incl. "kontaktidagi", "chatidagi", "yozilgan", "dagi", "ga")
  const matrixCalls = []
  const matrixMem = new MemoryStore()
  matrixMem.setLastSentTelegramMessage({ contact: 'saydirasulov', isSelfChat: false, message: 'salom', verified: true })
  const matrixReg = {
    getSchemas: () => [],
    async execute(name, args) {
      matrixCalls.push({ name, args })
      return { ok: true, verified: true, data: { status: name === 'telegram_edit_message' ? 'EDITED_VERIFIED' : 'DELETED_VERIFIED' } }
    },
  }
  const matrixOrch = new AgentOrchestrator({ router: neverLlm, memory: matrixMem, toolRegistry: matrixReg, defaultLanguage: 'uz-Latn', useUzbekPrompt: true })
  const deletePhrases = [
    ["telegramdan saydirasulov kontaktidagi salom xabarini o'chir", 'saydirasulov', 'salom'],
    ["saydirasulov kontaktidagi salom xabarini o'chir", 'saydirasulov', 'salom'],
    ["saydirasulov chatidagi salom xabarini o'chir", 'saydirasulov', 'salom'],
    ["saydirasulovdagi salom xabarini o'chir", 'saydirasulov', 'salom'],
    ["yozilgan salom xabarini o'chir", 'saydirasulov', 'salom'],
    ["endi telegramdan saydirasulovga yozgan salom xabarini o'chir", 'saydirasulov', 'salom'],
    ["yozgan xabarimni o'chirib tashla", 'saydirasulov', 'salom'],
  ]
  for (const [phrase, wantC, wantM] of deletePhrases) {
    matrixCalls.length = 0
    const r = await matrixOrch.runTurn({ userText: phrase })
    assert.equal(r.taskState, TASK_STATES.COMPLETED, `Delete failed for: ${phrase}`)
    assert.equal(matrixCalls[0].name, 'telegram_delete_message')
    assert.equal(matrixCalls[0].args.contact, wantC, `Wrong contact for: ${phrase}`)
    assert.equal(matrixCalls[0].args.message, wantM, `Wrong message for: ${phrase}`)
  }
  const editPhrases = [
    ["saydirasulov kontaktidagi salom xabarini qalaysan deb tahrirla", 'saydirasulov', 'salom', 'qalaysan'],
    ["telegramdan saydirasulovga yozgan salom xabarini tahrirla qalaysan deb tahrirla", 'saydirasulov', 'salom', 'qalaysan'],
  ]
  for (const [phrase, wantC, wantOld, wantNew] of editPhrases) {
    matrixCalls.length = 0
    const r = await matrixOrch.runTurn({ userText: phrase })
    assert.equal(r.taskState, TASK_STATES.COMPLETED, `Edit failed for: ${phrase}`)
    assert.equal(matrixCalls[0].name, 'telegram_edit_message')
    assert.equal(matrixCalls[0].args.contact, wantC, `Wrong contact for: ${phrase}`)
    assert.equal(matrixCalls[0].args.oldMessage, wantOld, `Wrong oldMessage for: ${phrase}`)
    assert.equal(matrixCalls[0].args.newMessage, wantNew, `Wrong newMessage for: ${phrase}`)
  }
})

test('PowerShell 5.1 AST parses launch, close (with Ctrl+Q + tray quit), editMessage, and deleteMessage cleanly', { skip: process.platform !== 'win32' }, async () => {
  const scripts = []
  const reg = makeFakeRegistry(async (req) => {
    scripts.push({ name: req.input.fullExit !== undefined ? 'app-close' : 'app-launch', script: req.script })
    return { ok: true, closed: true, status: 'APP_EXITED', lifecycle: 'EXITED', exitMethod: 'ctrl_q', verified: true }
  })
  await reg.launch('telegram')
  await reg.close('telegram', { fullExit: true })

  const adapter = new TelegramAdapter({
    appRegistry: reg,
    runner: async (req) => {
      scripts.push({ name: req.input.newMessage ? 'tg-edit' : 'tg-delete', script: req.script })
      return { ok: true, verified: true, status: req.input.newMessage ? 'EDITED_VERIFIED' : 'DELETED_VERIFIED' }
    },
  })
  await adapter.editMessage({ contact: 'SHERIK', oldMessage: 'salom', newMessage: 'salomlar' })
  await adapter.deleteMessage({ contact: 'saydirasulov', message: 'salom', scope: 'for_everyone' })

  assert.equal(scripts.length, 4)
  for (const { name, script } of scripts) {
    assert.ok(!script.includes('${'), `Unexpanded template placeholder in ${name}`)
    assert.ok(!/taskkill\s+\/f/i.test(script), `Forbidden taskkill /F found in ${name}`)
    const tmpFile = join(tmpdir(), `jarvis-ast-test-${name}-${process.pid}.ps1`)
    writeFileSync(tmpFile, '\uFEFF' + script, 'utf8')
    try {
      const escaped = tmpFile.replace(/'/g, "''")
      const out = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `$t=$null; $e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${escaped}', [ref]$t, [ref]$e); if ($e.Count -gt 0) { $e | ForEach-Object { $_.Message }; exit 2 } else { 'OK' }`,
        ],
        { encoding: 'utf8' },
      )
      assert.equal(out.trim(), 'OK', `PowerShell AST error in ${name}: ${out}`)
    } finally {
      try { unlinkSync(tmpFile) } catch {}
    }
  }
})
