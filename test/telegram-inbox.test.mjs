import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { checkTelegramInbox, extractUnreadBadgeCount } from '../bridge/windows/telegram-inbox.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { AgentOrchestrator, TASK_STATES } from '../bridge/ai/orchestrator.mjs'

test('telegram_check_inbox reads real Windows notification signals, extracts unread badge, redacts OTPs, and parses PS 5.1 AST', async () => {
  assert.equal(extractUnreadBadgeCount('Избранное – (37)'), 37)
  assert.equal(extractUnreadBadgeCount('Saved Messages - (5)'), 5)
  assert.equal(extractUnreadBadgeCount('Kozim aka SHERIK'), null)

  // Verify live PowerShell 5.1 AST parses cleanly with ZERO errors!
  let capturedScript = ''
  await checkTelegramInbox({
    mtprotoCheckFn: null,
    runner: async ({ script }) => {
      capturedScript = script
      return { ok: true, notificationAccess: 'Allowed', telegramRunning: false, notifications: [] }
    },
  })
  const astFile = join(tmpdir(), `jarvis-ast-inbox-${Date.now()}.ps1`)
  try {
    writeFileSync(astFile, `\uFEFF${capturedScript}`, 'utf8')
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${astFile.replace(/'/g, "''")}',[ref]$t,[ref]$e);if($e.Count){$e|ForEach-Object{$_.Message};exit 1};'OK'`],
      { encoding: 'utf8' },
    )
    assert.ok(out.includes('OK'), out)
  } finally {
    try { unlinkSync(astFile) } catch { /* ignore */ }
  }

  // Case 1: Active Telegram notifications present (OTP redacted!)
  const orch = new AgentOrchestrator({
    router: null,
    memory: new MemoryStore(),
    toolRegistry: new ToolRegistry({
      workspace: process.cwd(),
      allowWrites: false,
      approvalEngine: new ApprovalEngine(),
      checkTelegramInboxFn: async () => checkTelegramInbox({
        mtprotoCheckFn: null,
        runner: async () => ({
          ok: true,
          notificationAccess: 'Allowed',
          telegramRunning: true,
          windowTitle: 'Избранное – (37)',
          notifications: [
            { sender: 'Kozim aka SHERIK', preview: 'Salom, kod 994411', createdAt: '2026-12-28T08:15:00Z' },
          ],
        }),
      }),
    }),
    useUzbekPrompt: true,
  })
  const t1 = await orch.runTurn({ userText: 'telegramdan menga yozganlar bormi' })
  assert.equal(t1.taskState, TASK_STATES.COMPLETED)
  assert.equal(t1.verified, true)
  assert.deepEqual(t1.tools, ['telegram_check_inbox'])
  assert.ok(t1.text.includes('Kozim aka SHERIK'))
  assert.ok(t1.text.includes('37'))
  assert.equal(t1.text.includes('994411'), false, 'OTP must be redacted')

  // Case 2: Zero toasts, Telegram running with unread badge
  const orch2 = new AgentOrchestrator({
    router: null,
    memory: new MemoryStore(),
    toolRegistry: new ToolRegistry({
      workspace: process.cwd(),
      allowWrites: false,
      approvalEngine: new ApprovalEngine(),
      checkTelegramInboxFn: async () => checkTelegramInbox({
        mtprotoCheckFn: null,
        runner: async () => ({
          ok: true,
          notificationAccess: 'Allowed',
          telegramRunning: true,
          windowTitle: 'Избранное – (12)',
          notifications: [],
        }),
      }),
    }),
    useUzbekPrompt: true,
  })
  const t2 = await orch2.runTurn({ userText: 'telegramdan menga yozganlar bormi' })
  assert.equal(t2.taskState, TASK_STATES.COMPLETED)
  assert.equal(t2.verified, true)
  assert.ok(t2.text.includes('12'))
  assert.equal(t2.text.includes('ulanmagan'), false)
})
