import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { runWindowsScript } from '../bridge/windows/native-runner.mjs'
import { ScopedPermissionStore, TelegramAdapter } from '../bridge/windows/telegram-adapter.mjs'
import { AgentOrchestrator, TASK_STATES } from '../bridge/ai/orchestrator.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'

test('Phase 2.3.6A — native-runner UTF-8 round-trip preserves Uzbek apostrophes, Cyrillic & em-dash (ZERO U+FFFD)', async () => {
  if (process.platform !== 'win32') return
  const sample = {
    uzLatn: 'Telegram PID o‘zgardi — xabar yuborilmadi. O‘zbekiston, g‘alaba.',
    ru: 'Избранное — Восстановить сообщение',
    uzCyrl: 'Сақланган хабарлар — Ўзбекистон',
  }
  const out = await runWindowsScript({
    input: sample,
    timeoutMs: 8000,
    script: `@{ uzLatn = [string]$Params.uzLatn; ru = [string]$Params.ru; uzCyrl = [string]$Params.uzCyrl } | ConvertTo-Json -Compress`,
  })
  assert.equal(out.uzLatn, sample.uzLatn)
  assert.equal(out.ru, sample.ru)
  assert.equal(out.uzCyrl, sample.uzCyrl)
  for (const v of Object.values(out)) {
    assert.equal(String(v).includes('\uFFFD'), false, `Replacement char found in: ${v}`)
  }
})

test('Phase 2.3.6B — TelegramAdapter returns clean Uzbek errors (no U+FFFD), passes Saved Messages aliases & blocks stale PID', async () => {
  const seenInputs = []
  const fakeApps = {
    discover: async () => [{ id: 'telegram', displayName: 'Telegram Desktop', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }],
    resolve: () => ({ id: 'telegram', displayName: 'Telegram Desktop', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }),
    launch: async () => ({ action: 'focused_existing', pid: 31840, hwnd: 12345, windowVisible: true, desktopMatchesInput: true, windowTitle: 'Telegram' }),
  }
  const tg = new TelegramAdapter({
    appRegistry: fakeApps,
    runner: async ({ input }) => {
      seenInputs.push(input)
      return { ok: false, code: 'target_pid_mismatch', expectedPid: 31840, actualPid: 99999 }
    },
  })

  const res = await tg.sendMessage({
    contact: 'Saved Messages',
    isSelfChat: true,
    message: 'JARVIS Phase 2.3.5 test: xabar yuborish tekshiruvi.',
  })
  assert.equal(res.ok, false)
  assert.equal(res.verified, false)
  assert.equal(res.state, 'failed')
  assert.equal(res.code, 'target_pid_mismatch')
  assert.equal(res.error.includes('\uFFFD'), false)
  assert.match(res.error, /o‘zgardi|mos kelmadi/i)
  assert.deepEqual(seenInputs[0].aliases, ['Saved Messages', 'Избранное', 'Saqlangan xabarlar', 'Сақланган хабарлар'])

  // Stale caller PID/HWND rejected
  const stale = await tg.sendMessage({
    contact: 'Ali',
    message: 'salom',
    expectedPid: 1000,
    expectedHwnd: 12345,
  })
  assert.equal(stale.ok, false)
  assert.equal(stale.code, 'stale_window_binding')
  assert.equal(stale.error.includes('\uFFFD'), false)

  // AppRegistry strictly binds by PID — never title-only fallback to unrelated apps
  const appRegSrc = readFileSync(join(process.cwd(), 'bridge', 'windows', 'app-registry.mjs'), 'utf8')
  assert.equal(appRegSrc.includes('if (-not $matchPid -and $t)'), false, 'Title-only cross-process fallback must be removed')
  assert.ok(appRegSrc.includes('$pidMap.ContainsKey([int]$wpid)'))
})

test('Phase 2.3.6C — Failed Telegram delivery ALWAYS yields taskState=FAILED & verified=false (never Yakunlangan)', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'jarvis-236-'))
  try {
    const store = new ScopedPermissionStore({ filePath: join(ws, 'perm.json'), env: {} })
    store.setTelegramDirectSend(true)
    const tg = new TelegramAdapter({
      appRegistry: {
        discover: async () => [{ id: 'telegram', displayName: 'Telegram Desktop', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }],
        resolve: () => ({ id: 'telegram', displayName: 'Telegram Desktop', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }),
        launch: async () => ({ action: 'focused_existing', pid: 31840, hwnd: 12345, windowVisible: true, desktopMatchesInput: true }),
      },
      runner: async () => ({ ok: false, code: 'target_pid_mismatch' }),
    })
    const registry = new ToolRegistry({
      workspace: ws,
      roots: [ws],
      allowWrites: false,
      permissionStore: store,
      approvalEngine: new ApprovalEngine({ permissionStore: store }),
      telegramAdapter: tg,
    })

    // 1. Fast-route Telegram failure -> FAILED (never COMPLETED!)
    const orch = new AgentOrchestrator({
      router: { getSelectedProvider: () => 'auto', chat: async () => ({ text: 'unused' }) },
      memory: new MemoryStore(),
      toolRegistry: registry,
      defaultLanguage: 'uz-Latn',
      useUzbekPrompt: true,
      fastLocalRouting: true,
    })
    const r1 = await orch.runTurn({
      userText: 'Telegramni och, Saved Messages bo‘limiga quyidagi xabarni yubor: JARVIS Phase 2.3.5 test: xabar yuborish tekshiruvi.',
      language: 'auto',
    })
    assert.equal(r1.taskState, TASK_STATES.FAILED)
    assert.equal(r1.verified, false)
    assert.equal(r1.text.includes('\uFFFD'), false)
    assert.ok(r1.error)

    // 2. Native LLM tool-call Telegram failure -> FAILED + provider consistency metadata recorded!
    let step = 0
    const orchLlm = new AgentOrchestrator({
      router: {
        getSelectedProvider: () => 'auto',
        chat: async () => {
          step++
          if (step === 1) {
            return {
              provider: 'groq',
              model: 'openai/gpt-oss-120b',
              attempts: [{ provider: 'groq', code: 'retry' }],
              text: '',
              toolCalls: [{ id: 'fc_tg_1', name: 'telegram_send_message', arguments: { contact: 'Saved Messages', isSelfChat: true, message: 'test 2' } }],
            }
          }
          return {
            provider: 'groq',
            model: 'openai/gpt-oss-120b',
            attempts: [],
            text: 'Telegram xabari yuborilmadi: PID mos kelmadi.',
            toolCalls: [],
          }
        },
      },
      memory: new MemoryStore(),
      toolRegistry: registry,
      defaultLanguage: 'uz-Latn',
      useUzbekPrompt: true,
      fastLocalRouting: false,
    })
    const r2 = await orchLlm.runTurn({ userText: 'Telegram Saved Messages ga xabar yubor: test 2', language: 'auto' })
    assert.equal(r2.taskState, TASK_STATES.FAILED)
    assert.equal(r2.verified, false)
    assert.equal(r2.selectedProvider, 'auto')
    assert.equal(r2.actualProvider, 'groq')
    assert.equal(r2.actualModel, 'openai/gpt-oss-120b')
    assert.equal(r2.failoverOccurred, true)
    assert.equal(r2.nativeToolCallsReturned, 1)
    assert.equal(r2.toolExecuted, true)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})
