import test from 'node:test'
import assert from 'node:assert/strict'

import { checkTelegramInboxMtproto, formatMtprotoInbox } from '../bridge/telegram/telegram-mtproto.mjs'
import { checkTelegramInbox } from '../bridge/windows/telegram-inbox.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { AgentOrchestrator, TASK_STATES } from '../bridge/ai/orchestrator.mjs'

test('Telegram MTProto inbox formatter separates personal contacts vs groups/channels and redacts OTPs', async () => {
  const sample = {
    ok: true,
    verified: true,
    source: 'telegram_mtproto',
    totalUnreadChats: 3,
    totalUnreadMessages: 17,
    personalCount: 1,
    groupCount: 1,
    channelCount: 1,
    dialogs: [
      { name: 'Kozim aka SHERIK', chatType: 'personal', unreadCount: 2, preview: 'Salom, kod 778899', sentAt: '2026-12-28T08:10:00Z' },
      { name: 'JARVIS Dev', chatType: 'group', unreadCount: 5, preview: 'Build tayyor', sentAt: '2026-12-28T08:05:00Z' },
      { name: 'Kun.uz', chatType: 'channel', unreadCount: 10, preview: 'Yangilik', sentAt: '2026-12-28T07:50:00Z' },
    ],
  }
  const fUz = formatMtprotoInbox(sample, { outputLanguage: 'uz-Latn' })
  assert.ok(fUz.text.includes('Shaxsiy kontaktlar:'))
  assert.ok(fUz.text.includes('Kozim aka SHERIK (2 ta'))
  assert.ok(fUz.text.includes('Guruhlar:'))
  assert.ok(fUz.text.includes('Kanallar:'))
  assert.equal(fUz.text.includes('778899'), false, 'OTP must be redacted')
  assert.ok(fUz.spokenText.includes('Kozim aka SHERIK'))

  const res = await checkTelegramInboxMtproto({
    configuredCheck: () => true,
    runner: async () => sample,
  })
  assert.equal(res.ok, true)
  assert.equal(res.verified, true)
  assert.equal(res.source, 'telegram_mtproto')

  // Orchestrator routes "telegramdan menga yozganlar bormi" straight to exact MTProto results when configured!
  const orch = new AgentOrchestrator({
    router: null,
    memory: new MemoryStore(),
    toolRegistry: new ToolRegistry({
      workspace: process.cwd(),
      allowWrites: false,
      approvalEngine: new ApprovalEngine(),
      checkTelegramInboxFn: async () => checkTelegramInbox({
        mtprotoCheckFn: async () => res,
        runner: async () => { throw new Error('Should not fall back when MTProto succeeded!') },
      }),
    }),
    useUzbekPrompt: true,
  })
  const turn = await orch.runTurn({ userText: 'telegramdan menga yozganlar bormi' })
  assert.equal(turn.taskState, TASK_STATES.COMPLETED)
  assert.equal(turn.verified, true)
  assert.ok(turn.text.includes('Kozim aka SHERIK'))
  assert.equal(turn.text.includes('778899'), false)
})
