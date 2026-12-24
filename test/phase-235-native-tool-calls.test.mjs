import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  AgentOrchestrator,
  TASK_STATES,
  detectTextualToolCallMarkup,
  validateStructuredToolCall,
} from '../bridge/ai/orchestrator.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { buildUzbekSystemPrompt } from '../bridge/language/uzbek-prompt.mjs'
import { ScopedPermissionStore, TelegramAdapter } from '../bridge/windows/telegram-adapter.mjs'

test('Phase 2.3.5 — Exact live Telegram phrase resolves contact, message & intent without literal "telegram"', () => {
  const turn = resolveLanguageTurn({
    userText: 'Kozim aka SHERIK kontaktiga yoz salom deb',
    preferredLanguage: 'auto',
    defaultLanguage: 'uz-Latn',
  })
  assert.equal(turn.intent, 'telegram_send')
  assert.equal(turn.extractedParameters.contact, 'Kozim aka SHERIK')
  assert.equal(turn.extractedParameters.message, 'salom')
  assert.equal(turn.ambiguityStatus, 'clear')

  const turn2 = resolveLanguageTurn({
    userText: 'SHERIK kontaktiga salom deb yoz',
    preferredLanguage: 'auto',
    defaultLanguage: 'uz-Latn',
  })
  assert.equal(turn2.intent, 'telegram_send')
  assert.equal(turn2.extractedParameters.contact, 'SHERIK')
  assert.equal(turn2.extractedParameters.message, 'salom')
})

test('Phase 2.3.5A — Structured native tool call: allowlist -> schema check -> execute -> toolCallId preserved -> final Uzbek reply', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'jarvis-235-'))
  try {
    const memory = new MemoryStore()
    const approval = new ApprovalEngine()
    const tools = new ToolRegistry({
      workspace: ws,
      roots: [ws],
      allowWrites: false,
      approvalEngine: approval,
      extraTools: [
        {
          name: 'diagnostic_echo',
          risk: 'low',
          description: 'Harmless read-only echo test tool.',
          parameters: {
            type: 'object',
            properties: { value: { type: 'string' } },
            required: ['value'],
          },
          execute: async ({ value }) => ({ echoed: value, verified: true, state: 'verified' }),
        },
      ],
    })

    let step = 0
    const seenToolMessages = []
    const router = {
      chat: async ({ messages, tools: passedTools }) => {
        step++
        assert.ok(Array.isArray(passedTools) && passedTools.some((t) => t.name === 'diagnostic_echo'))
        if (step === 1) {
          return {
            provider: 'groq',
            model: 'openai/gpt-oss-120b',
            text: '',
            toolCalls: [{ id: 'fc_diag_01', name: 'diagnostic_echo', arguments: { value: 'salom_jarvis' } }],
            usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
          }
        }
        const toolMsg = messages.find((m) => m.role === 'tool' && m.toolCallId === 'fc_diag_01')
        assert.ok(toolMsg, 'Original toolCallId MUST be preserved in reasoning loop')
        seenToolMessages.push(JSON.parse(toolMsg.content))
        return {
          provider: 'groq',
          model: 'openai/gpt-oss-120b',
          text: 'Diagnostika muvaffaqiyatli: salom_jarvis.',
          toolCalls: [],
          usage: { promptTokens: 15, completionTokens: 8, totalTokens: 23 },
        }
      },
    }

    const orch = new AgentOrchestrator({
      router,
      memory,
      toolRegistry: tools,
      defaultLanguage: 'uz-Latn',
      useUzbekPrompt: true,
      fastLocalRouting: true,
    })

    const res = await orch.runTurn({ userText: 'Fayl diagnostic_echo vositasini ishlatib tekshir.', language: 'auto' })
    assert.equal(res.taskState, TASK_STATES.COMPLETED)
    assert.deepEqual(res.tools, ['diagnostic_echo'])
    assert.equal(seenToolMessages.length, 1)
    assert.equal(seenToolMessages[0].verified, true)
    assert.equal(seenToolMessages[0].data.echoed, 'salom_jarvis')
    assert.match(res.text, /salom_jarvis/)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('Phase 2.3.5B — Malformed textual <tool_call> XML is blocked, NEVER executed, and marks task FAILED', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'jarvis-235-xml-'))
  try {
    const leaked = `<tool_call>\n<function=telegram_send_message>\n<parameter=message>\nsalom\n</parameter>\n<parameter=contact>\nSHERIK\n</parameter>\n</function>\n</tool_call>`
    assert.equal(detectTextualToolCallMarkup(leaked), true)
    assert.equal(detectTextualToolCallMarkup('Oddiy tabiiy javob.'), false)

    const tools = new ToolRegistry({ workspace: ws, roots: [ws], allowWrites: false, approvalEngine: new ApprovalEngine() })
    let execCalled = false
    const orig = tools.execute.bind(tools)
    tools.execute = async (...a) => {
      execCalled = true
      return orig(...a)
    }

    const orch = new AgentOrchestrator({
      router: {
        chat: async () => ({
          provider: 'openrouter',
          model: 'openrouter/free',
          text: leaked,
          toolCalls: [],
        }),
      },
      memory: new MemoryStore(),
      toolRegistry: tools,
      defaultLanguage: 'uz-Latn',
      useUzbekPrompt: true,
      fastLocalRouting: true,
    })

    const res = await orch.runTurn({ userText: 'Menga murakkab reja yozib ber.', language: 'auto' })
    assert.equal(res.taskState, TASK_STATES.FAILED)
    assert.equal(res.blockedTextualToolCall, true)
    assert.equal(execCalled, false, 'Textual <tool_call> MUST NOT execute arbitrary tools')
    assert.equal(res.text.includes('<function='), false, 'Raw XML must never be shown as assistant reply')
    assert.equal(res.tools.length, 0)

    // Unregistered / malformed structured tool calls rejected by allowlist & schema validator
    assert.equal(validateStructuredToolCall({ id: '1', name: 'arbitrary_exec', arguments: {} }, tools).code, 'unregistered_tool')
    assert.equal(validateStructuredToolCall({ id: '2', name: 'telegram_send_message', arguments: { _raw: '{bad' } }, tools).code, 'malformed_tool_args')
    assert.equal(validateStructuredToolCall({ id: '3', name: 'telegram_send_message', arguments: { contact: 'Ali' } }, tools).code, 'missing_required_param')
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('Phase 2.3.5C — Telegram dry-run routes SHERIK/salom cleanly; tool-free prompt forbids <tool_call>', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'jarvis-235-tg-'))
  try {
    const store = new ScopedPermissionStore({ filePath: join(ws, 'perm.json'), env: {} })
    store.setTelegramDirectSend(true)
    const received = []
    const tg = new TelegramAdapter({
      appRegistry: {
        discover: async () => [{ id: 'telegram', displayName: 'Telegram', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }],
        resolve: () => ({ id: 'telegram', displayName: 'Telegram', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }),
        launch: async () => ({ action: 'focused_existing', pid: 7777, hwnd: 8888, windowVisible: true, desktopMatchesInput: true, windowTitle: 'Telegram' }),
      },
      runner: async ({ input }) => {
        received.push(input)
        return { ok: true, verified: false }
      },
    })
    const registry = new ToolRegistry({
      workspace: ws,
      roots: [ws],
      allowWrites: false,
      permissionStore: store,
      approvalEngine: new ApprovalEngine({ permissionStore: store }),
      telegramAdapter: tg,
    })

    const dry = await registry.execute('telegram_send_message', {
      contact: 'SHERIK',
      message: 'salom',
      dryRun: true,
    })
    assert.equal(dry.ok, true)
    assert.equal(dry.decision, 'telegram_direct_send_approved')
    assert.equal(dry.verified, false, 'Dry-run must NEVER claim verified delivery')
    assert.equal(dry.data.contact, 'SHERIK')
    assert.equal(dry.data.dryRun, true)
    assert.equal(received.length, 0, 'Dry-run must NOT invoke live send script')

    // Tool-free system prompt explicitly forbids tool calls and <tool_call> XML
    const noToolPrompt = buildUzbekSystemPrompt({
      outputLanguage: 'uz-Latn',
      allowWrites: false,
      toolsAvailable: false,
      capabilities: { TELEGRAM_DIRECT_SEND: true },
    })
    assert.match(noToolPrompt, /hech qanday vosita|No tools/i)
    assert.match(noToolPrompt, /<tool_call>/i)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})
