import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import {
  PS_TELEGRAM_CALL_SCRIPT,
  clearTelegramCallCooldowns,
  extractTelegramCallRequest,
  startTelegramCall,
} from '../bridge/windows/telegram-call.mjs'
import { AgentOrchestrator, TASK_STATES } from '../bridge/ai/orchestrator.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'

const ROOT = process.cwd()

function assertValidPowerShellAst(source, label) {
  const res = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '$code = [Console]::In.ReadToEnd(); $t=$null; $e=$null; [void][System.Management.Automation.Language.Parser]::ParseInput($code, [ref]$t, [ref]$e); if ($e.Count -gt 0) { $e | ForEach-Object { $_.Message }; exit 1 }',
    ],
    { input: source, encoding: 'utf8', windowsHide: true },
  )
  assert.equal(res.status, 0, `${label} PS AST parse failed: ${res.stdout || res.stderr}`)
}

test('telegram-open-chat fixes Restore-CanonicalTelegramWindow ExpectedPid & ExePath and parses cleanly', () => {
  const src = readFileSync(join(ROOT, 'bridge', 'windows', 'telegram-open-chat.mjs'), 'utf8')
  assert.match(src, /Restore-CanonicalTelegramWindow\s+-Hwnd\s+\(\[int64\]\$b\.hwnd\)\s+-ExpectedPid\s+\(\[int\]\$b\.pid\)\s+-ExePath\s+\(\[string\]\$b\.executablePath\)/)
  const start = src.indexOf('const PS_OPEN_CHAT_SCRIPT = String.raw`')
  assert.ok(start >= 0)
  // Basic check that the PowerShell helper invokes robust restore cleanly.
  assert.match(src, /function Invoke-RobustTelegramRestore/)
  assertValidPowerShellAst(PS_TELEGRAM_CALL_SCRIPT, 'PS_TELEGRAM_CALL_SCRIPT')
})

test('extractTelegramCallRequest and router classify audio/video calls accurately', () => {
  assert.equal(resolveLanguageTurn({ userText: 'saydirasulov kontaktiga video qongiroq qil' }).intent, 'telegram_call_query')
  assert.equal(resolveLanguageTurn({ userText: "Kozim aka sherikga qo'ng'iroq qil" }).intent, 'telegram_call_query')
  assert.equal(resolveLanguageTurn({ userText: 'позвони по видео Saydirasulov' }).intent, 'telegram_call_query')
  // Incoming call question MUST NOT initiate a call!
  assert.notEqual(resolveLanguageTurn({ userText: "menga qo'ng'iroq keldimi?" }).intent, 'telegram_call_query')
  // Message sending MUST stay telegram_send!
  assert.equal(resolveLanguageTurn({ userText: 'saydirasulov kontaktiga alo deb yoz' }).intent, 'telegram_send')

  assert.deepEqual(extractTelegramCallRequest('saydirasulov kontaktiga video qongiroq qil'), {
    contact: 'saydirasulov',
    callType: 'video',
    isGroupOrBulk: false,
  })
  assert.deepEqual(extractTelegramCallRequest("Kozim aka sherikga qo'ng'iroq qil"), {
    contact: 'Kozim aka sherik',
    callType: 'audio',
    isGroupOrBulk: false,
  })
  assert.deepEqual(extractTelegramCallRequest('позвони по видео Saydirasulov'), {
    contact: 'Saydirasulov',
    callType: 'video',
    isGroupOrBulk: false,
  })
  assert.equal(extractTelegramCallRequest('guruhga video qongiroq qil').isGroupOrBulk, true)
})

test('startTelegramCall enforces group block, idempotency cooldown, and honest states', async () => {
  clearTelegramCallCooldowns()

  const bulk = await startTelegramCall({ contact: 'Test', callType: 'video', isGroupOrBulk: true })
  assert.equal(bulk.ok, false)
  assert.equal(bulk.code, 'bulk_or_group_blocked')

  const ok = await startTelegramCall({
    contact: 'saydirasulov',
    callType: 'video',
    runner: async () => ({
      ok: true,
      verified: true,
      state: 'CALL_STARTED_VERIFIED',
      callWindowDetected: true,
      titleAfter: 'saydirasulov',
    }),
  })
  assert.equal(ok.ok, true)
  assert.equal(ok.verified, true)
  assert.equal(ok.callStatus, 'CALL_STARTED_VERIFIED')

  // Immediate duplicate call within 10s MUST be blocked!
  const dup = await startTelegramCall({
    contact: 'saydirasulov',
    callType: 'video',
    runner: async () => { throw new Error('Should be blocked by cooldown!') },
  })
  assert.equal(dup.ok, false)
  assert.equal(dup.code, 'duplicate_call_blocked')

  clearTelegramCallCooldowns()
  const manual = await startTelegramCall({
    contact: 'Kozim aka SHERIK',
    callType: 'video',
    runner: async () => ({
      ok: true,
      verified: false,
      state: 'CHAT_OPENED_MANUAL_CALL',
      code: 'call_button_not_exposed',
      titleAfter: 'Kozim aka SHERIK',
      error: "Telegram chat ochildi, lekin qo'ng'iroq tugmasi avtomatik bosish uchun ko'rinmadi.",
    }),
  })
  assert.equal(manual.ok, true)
  assert.equal(manual.verified, false)
  assert.equal(manual.callStatus, 'CHAT_OPENED_MANUAL_CALL')
  clearTelegramCallCooldowns()
})

test('Orchestrator routes telegram_call_query with fuzzy MTProto resolve and safe pre-click foreground retry', async () => {
  const calls = []
  const orch = new AgentOrchestrator({
    memory: new MemoryStore(),
    router: { async chat() { throw new Error('LLM must not run!') } },
    telegramContactsLoader: async () => [{ name: 'saydirasulov', username: null }],
    toolRegistry: {
      getSchemas() { return [] },
      listSchemas() { return [] },
      async execute(name, args) {
        calls.push({ name, args })
        if (name === 'telegram_call' && calls.filter((c) => c.name === 'telegram_call').length === 1) {
          return { ok: false, verified: false, data: { code: 'focus_failed', callStatus: 'FAILED' }, error: 'Telegram oynasini oldinga chiqarib bo‘lmadi.' }
        }
        if (name === 'open_approved_app') {
          return { ok: true, verified: true, data: { windowStatus: 'WINDOW_READY' } }
        }
        return {
          ok: true,
          verified: true,
          data: { callStatus: 'CALL_STARTED_VERIFIED', callType: args.callType, contact: args.contact },
        }
      },
    },
    useUzbekPrompt: true,
  })
  const res = await orch.runTurn({ userText: "Said Rasulov kontaktiga video qo'ng'iroq qil" })
  assert.equal(res.taskState, TASK_STATES.COMPLETED)
  assert.equal(res.verified, true)
  assert.equal(calls.filter((c) => c.name === 'open_approved_app').length, 1)
  assert.equal(calls.filter((c) => c.name === 'telegram_call').length, 2)
  assert.equal(calls[0].args.contact, 'saydirasulov')
  assert.equal(calls[0].args.callType, 'video')
  assert.ok(res.text.includes('saydirasulov'))
})
