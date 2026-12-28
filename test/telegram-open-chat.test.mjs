import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { extractTelegramChatOpenQuery, isSavedMessagesOrSaralangan, openTelegramChat } from '../bridge/windows/telegram-open-chat.mjs'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { AgentOrchestrator, TASK_STATES } from '../bridge/ai/orchestrator.mjs'

test('telegram_open_chat parses Saralangan/Saved Messages and channels without hijacking send/delete/edit', async () => {
  assert.equal(isSavedMessagesOrSaralangan('saralangan xabarlar'), true)
  assert.equal(isSavedMessagesOrSaralangan('Saralangan xabarlar kanali'), true)
  assert.equal(isSavedMessagesOrSaralangan('saqlangan xabarlar'), true)
  assert.equal(isSavedMessagesOrSaralangan('Избранное'), true)
  assert.equal(isSavedMessagesOrSaralangan('Kun.uz'), false)

  assert.equal(resolveLanguageTurn({ userText: 'saralangan xabarlar kanali och' }).intent, 'telegram_open_chat_query')
  assert.equal(resolveLanguageTurn({ userText: 'saqlangan xabarlarni och' }).intent, 'telegram_open_chat_query')
  assert.equal(resolveLanguageTurn({ userText: 'Kun.uz kanalini och' }).intent, 'telegram_open_chat_query')
  assert.equal(resolveLanguageTurn({ userText: 'qolda qidirib tanla' }).intent, 'telegram_open_chat_query')
  assert.equal(resolveLanguageTurn({ userText: 'telegramdan Ali ga salom deb yoz' }).intent, 'telegram_send')
  assert.equal(resolveLanguageTurn({ userText: 'salom xabarini ochir' }).intent, 'telegram_delete')

  const p1 = extractTelegramChatOpenQuery('saralangan xabarlar kanali och')
  assert.equal(p1.isSelfChat, true)

  const p2 = extractTelegramChatOpenQuery('Kun.uz kanalini och')
  assert.equal(p2.isSelfChat, false)
  assert.equal(p2.query, 'Kun.uz')

  const calls = []
  const orch = new AgentOrchestrator({
    router: null,
    memory: new MemoryStore(),
    toolRegistry: new ToolRegistry({
      workspace: process.cwd(),
      allowWrites: false,
      approvalEngine: new ApprovalEngine(),
      openTelegramChatFn: async (args) => {
        calls.push(args)
        return openTelegramChat({
          ...args,
          runner: async ({ input }) => ({
            ok: true,
            verified: true,
            titleAfter: input.isSelfChat ? 'Избранное' : input.query,
            method: input.isSelfChat ? 'ctrl_0' : 'search',
          }),
        })
      },
    }),
    useUzbekPrompt: true,
  })

  const t1 = await orch.runTurn({ userText: 'saralangan xabarlar kanali och' })
  assert.equal(t1.taskState, TASK_STATES.COMPLETED)
  assert.equal(t1.verified, true)
  assert.deepEqual(t1.tools, ['telegram_open_chat'])
  assert.ok(t1.text.includes('Избранное'))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].isSelfChat, true)

  // Follow-up "qolda qidirib tanla" reuses lastTelegramChatOpen instead of giving manual instructions!
  const t2 = await orch.runTurn({ userText: 'qolda qidirib tanla' })
  assert.equal(t2.taskState, TASK_STATES.COMPLETED)
  assert.equal(t2.verified, true)
  assert.equal(calls.length, 2)

  // Verify real PowerShell 5.1 AST parses PS_OPEN_CHAT_SCRIPT with ZERO errors!
  let capturedScript = ''
  await openTelegramChat({
    query: 'Saved Messages',
    isSelfChat: true,
    runner: async ({ script }) => { capturedScript = script; return { ok: true, verified: true } },
  })
  const astFile = join(tmpdir(), `jarvis-ast-openchat-${Date.now()}.ps1`)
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
})
