import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { AuditLogger } from '../bridge/windows/audit-log.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import {
  AgentOrchestrator,
  TASK_STATES,
  canonicalizeTelegramToolArgs,
  detectTextualToolCallMarkup,
  validateStructuredToolCall,
} from '../bridge/ai/orchestrator.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ScopedPermissionStore, TelegramAdapter } from '../bridge/windows/telegram-adapter.mjs'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { extractBareRecipientReply } from '../bridge/language/slot-extractor.mjs'

function makeHarness({ workspace, runnerImpl, initialTelegramRecipient = null, routerImpl = null }) {
  const permStore = new ScopedPermissionStore({ filePath: join(workspace, 'perm.json'), env: {} })
  permStore.setTelegramDirectSend(true)
  const auditPath = join(workspace, 'audit.jsonl')
  const audit = new AuditLogger({ filePath: auditPath })
  const memory = new MemoryStore({
    persistPath: join(workspace, 'mem.json'),
    initialTelegramRecipient,
  })
  const tgAdapter = new TelegramAdapter({
    appRegistry: {
      discover: async () => [{ id: 'telegram', displayName: 'Telegram Desktop', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }],
      resolve: () => ({ id: 'telegram', displayName: 'Telegram Desktop', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }),
      launch: async () => ({
        action: 'focused_existing',
        pid: 28528,
        hwnd: 2491516,
        windowVisible: true,
        windowStatus: 'WINDOW_READY',
        desktopMatchesInput: true,
        verified: true,
      }),
    },
    runner: runnerImpl,
  })
  const approval = new ApprovalEngine({ permissionStore: permStore })
  const toolRegistry = new ToolRegistry({
    workspace,
    roots: [workspace],
    allowWrites: false,
    permissionStore: permStore,
    approvalEngine: approval,
    auditLogger: audit,
    telegramAdapter: tgAdapter,
  })
  const router = routerImpl ?? {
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
  return { audit, auditPath, memory, toolRegistry, orchestrator, permStore }
}

const OK_SEND = async () => ({
  ok: true,
  status: 'SUCCESS',
  windowStatus: 'WINDOW_READY',
  verified: true,
  sentBubbleObserved: true,
  pid: 28528,
  hwnd: 2491516,
})

test('1 & 2. Last DELIVERED_VERIFIED recipient is remembered, excludes message text & recovers across Bridge restart via audit.jsonl', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'jarvis-tg-ctx-1-'))
  try {
    const h = makeHarness({ workspace: ws, runnerImpl: OK_SEND })
    const r1 = await h.orchestrator.runTurn({ userText: 'telegram dasturidan Kozim aka SHERIK kontaktiga yoz Salom deb' })
    assert.equal(r1.verified, true)
    assert.equal(r1.deliveryStatus, 'DELIVERED_VERIFIED')
    assert.equal(h.memory.getLastVerifiedTelegramRecipient().contact, 'Kozim aka SHERIK')

    // Message text must NEVER be stored inside `lastVerifiedTelegramRecipient` or `verification` JSON.
    assert.equal('message' in h.memory.getLastVerifiedTelegramRecipient(), false)
    const auditRaw = readFileSync(h.auditPath, 'utf8')
    const lastLine = JSON.parse(auditRaw.trim().split('\n').pop())
    assert.equal(JSON.parse(lastLine.verification).recipient.contact, 'Kozim aka SHERIK')
    assert.equal(lastLine.verification.includes('Salom'), false)

    // Simulate Bridge restart: fresh AuditLogger + fresh MemoryStore seeded from audit.jsonl!
    const restartedAudit = new AuditLogger({ filePath: h.auditPath })
    const recovered = restartedAudit.getLastVerifiedTelegramRecipient()
    assert.ok(recovered)
    assert.equal(recovered.contact, 'Kozim aka SHERIK')
    assert.equal(recovered.isSelfChat, false)
    assert.equal('message' in recovered, false)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('3. All Uzbek follow-up expressions route to telegram_send & resolve last recipient', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'jarvis-tg-ctx-3-'))
  try {
    for (const phrase of [
      'ketdik deb yoz yana shu kontaktga',
      'shu odamga ketdik deb yoz',
      'unga "ketdik" deb yoz',
      "o'sha odamga ketdik deb yubor",
      'xuddi shu kontaktga ketdik deb yoz',
      'avvalgi kontaktga ketdik deb yoz',
      'unga yana yoz: ketdik',
    ]) {
      const turn = resolveLanguageTurn({ userText: phrase })
      assert.equal(turn.intent, 'telegram_send', `Expected telegram_send for: ${phrase}`)
      assert.equal(turn.extractedParameters.useLastRecipient, true, `Expected useLastRecipient for: ${phrase}`)
      assert.equal(turn.extractedParameters.message, 'ketdik', `Expected message="ketdik" for: ${phrase}`)
    }
    for (const noMsg of ['unga yana yoz', "o'sha odamga yubor"]) {
      const turn = resolveLanguageTurn({ userText: noMsg })
      assert.equal(turn.intent, 'telegram_send', noMsg)
      assert.equal(turn.extractedParameters.useLastRecipient, true, noMsg)
    }

    // End-to-end execution using remembered last recipient!
    const calls = []
    const h = makeHarness({
      workspace: ws,
      initialTelegramRecipient: { contact: 'Kozim aka SHERIK', isSelfChat: false, source: 'audit_log' },
      runnerImpl: async ({ input }) => {
        calls.push({ contact: input.contact, message: input.message })
        return OK_SEND()
      },
    })
    const res = await h.orchestrator.runTurn({ userText: 'ketdik deb yoz yana shu kontaktga' })
    assert.equal(res.verified, true)
    assert.equal(res.deliveryStatus, 'DELIVERED_VERIFIED')
    assert.equal(res.routingMode, 'deterministic_fast')
    assert.deepEqual(calls, [{ contact: 'Kozim aka SHERIK', message: 'ketdik' }])
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('4, 5, 6 & 11. Pending clarification preserves original message, merges bare recipient reply, executes native tool ONCE & never marks clarification COMPLETED', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'jarvis-tg-ctx-4-'))
  try {
    const calls = []
    const h = makeHarness({
      workspace: ws,
      initialTelegramRecipient: null, // No prior contact yet -> must ask clarification!
      runnerImpl: async ({ input }) => {
        calls.push({ contact: input.contact, message: input.message })
        return OK_SEND()
      },
    })

    const q1 = await h.orchestrator.runTurn({ userText: 'ketdik deb yoz yana shu kontaktga' })
    assert.equal(q1.taskState, TASK_STATES.NEEDS_CLARIFICATION)
    assert.equal(q1.needsClarification, true)
    assert.equal(q1.verified, false)
    assert.equal(calls.length, 0)
    assert.equal(h.memory.getPendingTelegramClarification().message, 'ketdik')

    // Bare recipient reply: "Kozim aka SHERIK ga"
    assert.deepEqual(extractBareRecipientReply('Kozim aka SHERIK ga'), { contact: 'Kozim aka SHERIK', isSelfChat: false })
    const q2 = await h.orchestrator.runTurn({ userText: 'Kozim aka SHERIK ga' })
    assert.equal(q2.verified, true)
    assert.equal(q2.deliveryStatus, 'DELIVERED_VERIFIED')
    assert.equal(q2.routingMode, 'deterministic_fast')
    assert.deepEqual(calls, [{ contact: 'Kozim aka SHERIK', message: 'ketdik' }])
    assert.equal(h.memory.getPendingTelegramClarification(), null, 'Pending state must clear after dispatch')

    // Repeating the bare recipient MUST NOT resend the same message!
    const q3 = await h.orchestrator.runTurn({ userText: 'Kozim aka SHERIK ga' })
    assert.equal(calls.length, 1, 'Must NEVER send twice!')
    assert.equal(q3.verified, false)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('7. Raw JSON tool payloads & <tool_call> XML are blocked and canonical contact_name alias is normalized', async () => {
  assert.equal(detectTextualToolCallMarkup('{"tool":"telegram_send_message","contact_name":"Kozim aka SHERIK","message":"ketdik"}'), true)
  assert.equal(detectTextualToolCallMarkup('{"contact":"Kozim aka SHERIK","message":"Salom"}'), true)
  assert.equal(detectTextualToolCallMarkup('<tool_call><function=telegram_send_message>'), true)
  assert.equal(detectTextualToolCallMarkup('Salom, qanday yordam beray?'), false)

  assert.deepEqual(
    canonicalizeTelegramToolArgs('telegram_send_message', { contact_name: 'Kozim aka SHERIK', message: 'ketdik' }),
    { contact: 'Kozim aka SHERIK', message: 'ketdik' },
  )

  const ws = mkdtempSync(join(tmpdir(), 'jarvis-tg-ctx-7-'))
  try {
    const h = makeHarness({
      workspace: ws,
      runnerImpl: OK_SEND,
      routerImpl: {
        getSelectedProvider: () => 'groq',
        chat: async () => ({
          text: '{"name":"telegram_send_message","arguments":{"contact_name":"Kozim aka SHERIK","message":"ketdik"}}',
          provider: 'groq',
          model: 'mock',
          toolCalls: [],
        }),
      },
    })
    const valid = validateStructuredToolCall(
      { id: 'c1', name: 'telegram_send_message', arguments: { contact_name: 'Kozim aka SHERIK', message: 'ketdik' } },
      h.toolRegistry,
    )
    assert.equal(valid.ok, true)
    assert.equal(valid.arguments.contact, 'Kozim aka SHERIK')

    const blocked = await h.orchestrator.runTurn({ userText: 'bu nima haqida?' })
    assert.equal(blocked.taskState, TASK_STATES.FAILED)
    assert.equal(blocked.blockedTextualToolCall, true)
    assert.equal(blocked.text.includes('telegram_send_message'), false)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('8. Pending clarification expires strictly after 5-minute TTL', () => {
  const mem = new MemoryStore()
  const t0 = 1_700_000_000_000
  mem.setPendingTelegramClarification({ message: 'ketdik', reason: 'missing_recipient', now: t0 })
  assert.equal(mem.getPendingTelegramClarification({ now: t0 + 4 * 60_000 }).message, 'ketdik')
  assert.equal(mem.getPendingTelegramClarification({ now: t0 + 5 * 60_000 }), null)
  assert.equal(mem.pendingTelegramClarification, null)
})

test('9 & 10. Two sequential contacts do not mix & failed send never updates lastVerifiedTelegramRecipient or returns false success', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'jarvis-tg-ctx-9-'))
  try {
    const sent = []
    let failNext = false
    const h = makeHarness({
      workspace: ws,
      runnerImpl: async ({ input }) => {
        if (failNext) return { ok: false, status: 'FAILED', windowStatus: 'FAILED', code: 'contact_not_found' }
        sent.push({ contact: input.contact, message: input.message })
        return OK_SEND()
      },
    })
    const a = await h.orchestrator.runTurn({ userText: 'telegram dasturidan Kozim aka SHERIK kontaktiga yoz Salom deb' })
    assert.equal(a.verified, true)
    assert.equal(h.memory.getLastVerifiedTelegramRecipient().contact, 'Kozim aka SHERIK')

    // Failed send to another contact MUST NOT overwrite lastVerifiedTelegramRecipient or claim success!
    failNext = true
    const bad = await h.orchestrator.runTurn({ userText: 'telegram dasturidan Ali kontaktiga yoz test deb' })
    assert.equal(bad.verified, false)
    assert.equal(bad.taskState, TASK_STATES.FAILED)
    assert.equal(h.memory.getLastVerifiedTelegramRecipient().contact, 'Kozim aka SHERIK')

    // Successful send to second contact updates last recipient cleanly!
    failNext = false
    const b = await h.orchestrator.runTurn({ userText: 'telegram dasturidan Ali kontaktiga yoz rahmat deb' })
    assert.equal(b.verified, true)
    assert.equal(h.memory.getLastVerifiedTelegramRecipient().contact, 'Ali')
    assert.deepEqual(sent, [
      { contact: 'Kozim aka SHERIK', message: 'Salom' },
      { contact: 'Ali', message: 'rahmat' },
    ])
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})
