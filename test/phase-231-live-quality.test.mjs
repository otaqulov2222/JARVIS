import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { AgentOrchestrator, TASK_STATES } from '../bridge/ai/orchestrator.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { ERROR_CODES, ProviderError } from '../bridge/ai/errors.mjs'

const ROOT = process.cwd()

function percentile(values, p) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

function makeHarness({ routerChatImpl = null } = {}) {
  const approvals = []
  const toolsCalled = []
  let llmCalls = 0
  const memory = new MemoryStore()
  const approval = new ApprovalEngine({
    standingT1Apps: true,
    onRequest: (req) => {
      approvals.push(req)
      approval.decide(req.id, false)
    },
  })
  const tools = new ToolRegistry({
    workspace: ROOT,
    allowWrites: false,
    approvalEngine: approval,
    appRegistry: {
      discover: async () => [{ id: 'telegram', displayName: 'Telegram', riskTier: 'T1', windowMatch: ['Telegram'], aliases: ['telegram'] }],
      resolve: () => ({ id: 'telegram', displayName: 'Telegram', riskTier: 'T1' }),
      launch: async () => ({ ok: true, verified: true, action: 'focused_existing', displayName: 'Telegram', pid: 1, hwnd: 2 }),
    },
  })
  const origExec = tools.execute.bind(tools)
  tools.execute = async (name, args, ctx) => {
    toolsCalled.push(name)
    if (name === 'system_info') {
      return { ok: true, verified: true, state: 'verified', data: { totalMemoryMB: 65536, freeMemoryMB: 45056, cpus: 36 } }
    }
    return origExec(name, args, ctx)
  }
  const router = {
    getSelectedProvider: () => 'openrouter',
    chat: async (req) => {
      llmCalls++
      if (routerChatImpl) return routerChatImpl(req)
      return { text: 'Test javob.', provider: 'mock-free', model: 'mock/free', toolCalls: [] }
    },
  }
  const orchestrator = new AgentOrchestrator({
    router,
    memory,
    toolRegistry: tools,
    allowWrites: false,
    defaultLanguage: 'uz-Latn',
    useUzbekPrompt: true,
    fastLocalRouting: true,
  })
  return { orchestrator, memory, approvals, toolsCalled, getLlmCalls: () => llmCalls }
}

test('Phase 2.3.1 — 52 live-equivalent cases: capability variations, <100ms, zero leaks, 8-turn dialogue, errors', async () => {
  // Capture honest cold-start (first-ever Latin & Cyrillic JIT/Unicode regex compile) separately from warm SLA.
  const coldLat0 = performance.now()
  await makeHarness().orchestrator.runTurn({ userText: 'Nimalar qila olasan?', language: 'auto' })
  const coldLatMs = performance.now() - coldLat0
  const coldCyr0 = performance.now()
  await makeHarness().orchestrator.runTurn({ userText: 'Что ты умеешь?', language: 'auto' })
  const coldCyrMs = performance.now() - coldCyr0

  const capLatencies = []
  const capabilityInputs = [
    'Nimalar qila olasan?',
    'Nimalar qilolasan?',
    'Nimalar qilaolasan?',
    "Nimalar qila olasan o'zi?",
    'Nimalar qilaolasan deyapman?',
    'nmalar qilaolasan',
    'nmalar qilaolasan deyabman?',
    'Nmalar qila olasan?',
    'Nima qilaolasan?',
    'Nima qila olasan?',
    'Nima qilolasan?',
    'nimlar qilaolasan',
    'Qanday imkoniyatlaring bor?',
    'Imkoniyatlaringni ayt.',
    'Nimalarni bilasan?',
    'Sen kimsan?',
    "O'zing haqingda ayt.",
    'Telegramni ochmasdan nimalar qila olishingni tushuntir.',
    'What can you do?',
    'What are your capabilities?',
    'Who are you?',
    'Что ты умеешь?',
    'Какие возможности у тебя есть?',
    'Кто ты?',
  ]
  for (const q of capabilityInputs) {
    const h = makeHarness()
    const t0 = performance.now()
    const res = await h.orchestrator.runTurn({ userText: q, language: 'auto' })
    const ms = performance.now() - t0
    capLatencies.push(ms)
    assert.equal(res.intent, 'capability_query', `Wrong intent for: ${q}`)
    assert.equal(h.getLlmCalls(), 0, `Capability query MUST NOT invoke LLM: ${q}`)
    assert.equal(h.toolsCalled.length, 0, `Capability query MUST NOT invoke tools: ${q}`)
    assert.equal(h.approvals.length, 0, `Capability query MUST NOT request permission: ${q}`)
    assert.ok(ms < 100, `Expected <100ms local capability response, got ${ms.toFixed(1)}ms for: ${q}`)
    assert.equal(/ALLOW_WRITES|process\.env|api[_\s-]?key|\*\*|##/i.test(res.text), false, `Internal leak or raw MD in capability answer: ${res.text}`)
    assert.equal(res.text.includes('\uFFFD'), false)
  }

  // Thanks variations (8 cases)
  for (const q of ['Rahmat.', 'Raxmat', 'Katta rahmat!', 'Tashakkur', 'Спасибо', 'Благодарю', 'Thanks', 'Thank you!']) {
    const h = makeHarness()
    const res = await h.orchestrator.runTurn({ userText: q, language: 'auto' })
    assert.equal(res.intent, 'thanks', `Wrong intent for thanks: ${q}`)
    assert.equal(h.getLlmCalls(), 0)
    assert.equal(h.toolsCalled.length, 0)
  }

  // Exact 8-turn live conversation sequence (8 cases)
  {
    const h = makeHarness()
    const seq = [
      ['Salom JARVIS.', 'greeting'],
      ['Nimalar qilaolasan?', 'capability_query'],
      ['Telegramni ochmasdan nimalar qila olishingni tushuntir.', 'capability_query'],
      ['Oldingi savolim nima edi?', 'memory_recall'],
      ['Javobni qisqaroq ber.', 'followup'],
      ['Kompyuterimda qancha RAM bor?', 'system_inspect'],
      ['Nima uchun bu javobni tanlading?', 'followup'],
      ['Rahmat.', 'thanks'],
    ]
    for (let i = 0; i < seq.length; i++) {
      const [txt, expIntent] = seq[i]
      const res = await h.orchestrator.runTurn({ userText: txt, language: 'auto' })
      assert.equal(res.intent, expIntent, `Turn ${i + 1} "${txt}" got ${res.intent}`)
      assert.equal(h.getLlmCalls(), 0, `Turn ${i + 1} "${txt}" should stay deterministic & instant`)
      assert.equal(h.approvals.length, 0, `Turn ${i + 1} MUST NOT trigger permissions`)
      assert.ok(!h.toolsCalled.includes('open_approved_app'), 'Negative "ochmasdan" MUST NEVER open Telegram!')
      assert.ok(!h.toolsCalled.includes('win_focus_window'), 'MUST NEVER trigger win_focus_window!')
      if (i === 3) assert.match(res.text, /ochmasdan/i, 'Must recall exact prior question verbatim')
      if (i === 5) assert.match(res.text, /64\.0 GB|44\.0 GB/)
    }
  }

  // Extra 12 greetings / telemetry / honest timeout & error cases (total = 24+8+8+12 = 52 cases!)
  const extra = [
    ['Salom.', 'greeting'],
    ['Assalomu alaykum, JARVIS.', 'greeting'],
    ['Hello JARVIS.', 'greeting'],
    ['Xotira holatini tekshir.', 'system_inspect'],
    ['CPU yuklamasini tekshir.', 'system_inspect'],
    ['How much RAM do I have?', 'system_inspect'],
    ['Сколько у меня оперативной памяти?', 'system_inspect'],
    ['Oldingi gapimni esla.', 'memory_recall'],
    ["To'xta, jim.", 'stop_speaking'],
    ['Stop speaking.', 'stop_speaking'],
  ]
  for (const [q, exp] of extra) {
    const h = makeHarness()
    const res = await h.orchestrator.runTurn({ userText: q, language: 'auto' })
    assert.equal(res.intent, exp, `Wrong intent for: ${q}`)
    assert.equal(h.approvals.length, 0)
  }

  // Honest timeout error (zero tools triggered)
  {
    const h = makeHarness({
      routerChatImpl: async () => {
        throw new ProviderError({ code: ERROR_CODES.TIMEOUT, message: 'Provider timed out after 15000ms.', provider: 'openrouter' })
      },
    })
    await assert.rejects(
      () => h.orchestrator.runTurn({ userText: 'Menga uzun she’r yozib ber.' }),
      (e) => e.code === ERROR_CODES.TIMEOUT,
    )
    assert.equal(h.toolsCalled.length, 0)
    assert.equal(h.memory.getTaskHistory(1)[0].status, TASK_STATES.FAILED)
  }
  // Honest paid-model block (zero paid fallback)
  {
    const h = makeHarness({
      routerChatImpl: async () => {
        throw new ProviderError({ code: ERROR_CODES.PAID_MODEL_BLOCKED, message: 'Paid models blocked.', provider: 'router' })
      },
    })
    await assert.rejects(
      () => h.orchestrator.runTurn({ userText: 'Murakkab reja tuzib ber.' }),
      (e) => e.code === ERROR_CODES.PAID_MODEL_BLOCKED,
    )
    assert.equal(h.toolsCalled.length, 0)
  }

  console.log(`[CAPABILITY LATENCY] cold_latn=${coldLatMs.toFixed(2)}ms cold_cyrl=${coldCyrMs.toFixed(2)}ms warm_count=${capLatencies.length} p50=${percentile(capLatencies, 50).toFixed(2)}ms p95=${percentile(capLatencies, 95).toFixed(2)}ms max=${Math.max(...capLatencies).toFixed(2)}ms`)
})

test('Phase 2.3.1 — SafeMarkdown renders formatted Markdown safely with ZERO dangerouslySetInnerHTML', () => {
  const md = readFileSync(join(ROOT, 'src', 'ui', 'shared', 'SafeMarkdown.tsx'), 'utf8')
  const cp = readFileSync(join(ROOT, 'src', 'ui', 'layout', 'ConversationPanel.tsx'), 'utf8')
  const css = readFileSync(join(ROOT, 'src', 'styles', 'conversation-panel.css'), 'utf8')

  const mdCode = md.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  assert.ok(!mdCode.includes('dangerouslySetInnerHTML'), 'SafeMarkdown MUST NEVER use raw HTML injection')
  assert.ok(md.includes('cmd-md-h'), 'Must style headings')
  assert.ok(md.includes('cmd-md-quote'), 'Must style quotes')
  assert.ok(md.includes('cmd-md-list'), 'Must style lists')
  assert.ok(md.includes('cmd-code-block'), 'Must style code blocks')
  assert.ok(md.includes('<strong'), 'Must render bold')
  assert.ok(cp.includes('<SafeMarkdown text={body} query={query} />'))
  assert.ok(css.includes('.cmd-md-quote'))
})
