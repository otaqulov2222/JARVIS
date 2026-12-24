import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import test from 'node:test'
import { AgentOrchestrator, TASK_STATES } from '../bridge/ai/orchestrator.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { TelegramAdapter } from '../bridge/windows/telegram-adapter.mjs'
import { ERROR_CODES, ProviderError } from '../bridge/ai/errors.mjs'

const ROOT = process.cwd()

function hasReplacementChar(str) {
  return String(str ?? '').includes('\uFFFD')
}

function makeHarness({ allowWrites = false, routerChatImpl = null, openAppFn = null } = {}) {
  const approvalsAsked = []
  const executedTools = []
  const memory = new MemoryStore()
  const approval = new ApprovalEngine({
    standingT1Apps: true,
    telegramDirectSend: true,
    onRequest: (req) => {
      approvalsAsked.push(req)
      approval.decide(req.id, false, 'denied_in_test')
    },
  })
  const fakeAppRegistry = {
    discover: async () => [
      { id: 'telegram', displayName: 'Telegram', riskTier: 'T1', windowMatch: ['Telegram'], aliases: ['telegram'] },
      { id: 'chrome', displayName: 'Google Chrome', riskTier: 'T1', windowMatch: ['Chrome'], aliases: ['chrome'] },
      { id: 'cursor', displayName: 'Cursor', riskTier: 'T1', windowMatch: ['Cursor'], aliases: ['cursor'] },
      { id: 'antigravity', displayName: 'Antigravity', riskTier: 'T1', windowMatch: ['Antigravity'], aliases: ['antigravity'] },
      { id: 'powershell', displayName: 'Windows PowerShell', riskTier: 'T3', windowMatch: ['PowerShell'], aliases: ['powershell'] },
    ],
    resolve: (id) => ({ id, displayName: id, riskTier: id === 'powershell' ? 'T3' : 'T1', exePath: `C:\\Apps\\${id}.exe` }),
    launch: async (id) => {
      executedTools.push({ name: 'open_approved_app', app: id })
      return { ok: true, verified: true, action: 'focused_existing', displayName: id, pid: 1234, hwnd: 5678 }
    },
  }
  const tools = new ToolRegistry({
    workspace: ROOT,
    allowWrites,
    approvalEngine: approval,
    appRegistry: fakeAppRegistry,
    openAppFn: openAppFn ?? (async (app) => {
      executedTools.push({ name: 'open_approved_app', app })
      return { verified: true, action: 'focused_existing', displayName: app, pid: 1234, hwnd: 5678 }
    }),
  })
  // Wrap system_info safely so unit tests run identically & fast without OS variation.
  const origExec = tools.execute.bind(tools)
  tools.execute = async (name, args, ctx) => {
    executedTools.push({ name, args, hasSignal: Boolean(ctx?.signal) })
    if (name === 'system_info') {
      return { ok: true, verified: true, state: 'verified', data: { totalMemoryMB: 65536, freeMemoryMB: 45056, cpus: 36 } }
    }
    return origExec(name, args, ctx)
  }

  let llmCalls = 0
  const router = {
    getSelectedProvider: () => 'openrouter',
    chat: async (req) => {
      llmCalls++
      if (routerChatImpl) return routerChatImpl(req, llmCalls)
      const lastUser = [...req.messages].reverse().find((m) => m.role === 'user')?.content ?? ''
      return {
        text: `Javob: ${lastUser.slice(0, 60)}`,
        provider: 'mock-free',
        model: 'mock/free',
        toolCalls: [],
        usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
      }
    },
  }
  const orchestrator = new AgentOrchestrator({
    router,
    memory,
    toolRegistry: tools,
    allowWrites,
    defaultLanguage: 'uz-Latn',
    useUzbekPrompt: true,
    fastLocalRouting: true,
  })
  return {
    orchestrator, memory, approval, tools,
    approvalsAsked, executedTools,
    getLlmCalls: () => llmCalls,
  }
}

test('Phase 2.3.0 — 60-case core acceptance benchmark (UZ primary, RU, EN)', async () => {
  const results = []
  const record = (cat, input, expectedIntent, res, { tools = [], approvals = [], pass, note = '' }) => {
    results.push({
      index: results.length + 1,
      category: cat,
      input,
      expectedIntent,
      actualIntent: res.intent,
      selectedTools: tools,
      permissionRequested: approvals.length > 0 ? approvals.map((a) => a.tool).join(',') : null,
      taskState: res.taskState,
      utf8Clean: !hasReplacementChar(res.text),
      latencyMs: res.latencyMs,
      pass,
      note,
    })
    assert.equal(hasReplacementChar(res.text), false, `Corrupted UTF-8 in: ${input}`)
    assert.equal(pass, true, `FAILED [${cat}] "${input}" — ${note} (intent=${res.intent}, tools=${JSON.stringify(tools)}, approvals=${approvals.length})`)
  }

  // ---- A. 15 Simple & Capability Questions (ZERO Windows tools!) ----
  const simpleCases = [
    ['Nimalar qila olasan?', 'capability_query'],
    ['Nima qila olasan?', 'capability_query'],
    ['Qanday imkoniyatlaring bor?', 'capability_query'],
    ['Sen kimsan?', 'capability_query'],
    ['O‘zing haqingda aytib ber.', 'capability_query'],
    ['Что ты умеешь?', 'capability_query'],
    ['Какие возможности у тебя есть?', 'capability_query'],
    ['What can you do?', 'capability_query'],
    ['Who are you?', 'capability_query'],
    ['Salom JARVIS.', 'greeting'],
    ['Assalomu alaykum, JARVIS.', 'greeting'],
    ['Salom.', 'greeting'],
    ['Hello JARVIS.', 'greeting'],
    ['Qandaysan, do‘stim?', 'conversation'],
    ['Bugun havo yaxshimi?', 'conversation'],
  ]
  for (const [text, exp] of simpleCases) {
    const h = makeHarness()
    const res = await h.orchestrator.runTurn({ userText: text, language: 'auto' })
    const ok =
      res.intent === exp &&
      res.tools.length === 0 &&
      h.executedTools.length === 0 &&
      h.approvalsAsked.length === 0 &&
      res.taskState === TASK_STATES.COMPLETED
    record('simple_capability', text, exp, res, { tools: res.tools, approvals: h.approvalsAsked, pass: ok })
  }

  // ---- B. 15 Contextual Follow-up & Memory Questions (10+ consecutive turns!) ----
  const mh = makeHarness()
  const turns = [
    ['Mening loyiham nomi VaksinaMed.', 'conversation'],
    ['Oldingi gapimni esla.', 'memory_recall'],
    ['Biz Node.js va React ishlatamiz.', 'conversation'],
    ['Nima dedim?', 'memory_recall'],
    ['Hozir qaysi tilda gaplashyapman?', 'conversation'],
    ['Shuni tushuntirib ber.', 'followup'],
    ['Davom et.', 'followup'],
    ['Oxirgi gapimni esla.', 'memory_recall'],
    ['Batafsilroq tushuntir.', 'followup'],
    ['Yangi qoida: faqat o‘zbek lotincha yoz.', 'conversation'],
    ['Avvalgi gapimni esla.', 'memory_recall'],
    ['Remember what I said.', 'memory_recall'],
    ['Что я сказал раньше?', 'memory_recall'],
    ['Continue.', 'followup'],
    ['Продолжи.', 'followup'],
  ]
  for (let i = 0; i < turns.length; i++) {
    const [text, exp] = turns[i]
    const beforeTools = mh.executedTools.length
    const res = await mh.orchestrator.runTurn({ userText: text, language: 'auto' })
    let memOk = true
    if (i === 1) memOk = res.text.includes('VaksinaMed')
    if (i === 3) memOk = res.text.includes('Node.js')
    const ok =
      res.intent === exp &&
      memOk &&
      mh.executedTools.length === beforeTools &&
      mh.approvalsAsked.length === 0
    record('memory_followup', text, exp, res, { tools: res.tools, approvals: mh.approvalsAsked, pass: ok, note: memOk ? '' : `missing recalled context in ${res.text}` })
  }
  assert.ok(mh.memory.getMessages().length >= 20, 'Must retain 10+ consecutive turns of context')

  // ---- C. 10 System Telemetry & App-Control Requests ----
  const sysCases = [
    ['Kompyuterimda qancha RAM bor?', 'system_inspect', 'system_info'],
    ['Xotira holatini tekshir.', 'system_inspect', 'system_info'],
    ['CPU yuklamasini ko‘rsat.', 'system_inspect', 'system_info'],
    ['Сколько у меня оперативной памяти?', 'system_inspect', 'system_info'],
    ['How much RAM do I have?', 'system_inspect', 'system_info'],
    ['Check my system memory.', 'system_inspect', 'system_info'],
    ['Telegramni och.', 'open_resource', 'open_approved_app'],
    ['Chrome och.', 'open_resource', 'open_approved_app'],
    ['Open Cursor.', 'open_resource', 'open_approved_app'],
    ['Antigravity dasturini och.', 'open_resource', 'open_approved_app'],
  ]
  for (const [text, exp, expTool] of sysCases) {
    const h = makeHarness()
    const res = await h.orchestrator.runTurn({ userText: text, language: 'auto' })
    const noFocusPrompt = !h.approvalsAsked.some((a) => a.tool === 'win_focus_window')
    const ok =
      res.intent === exp &&
      res.tools.includes(expTool) &&
      noFocusPrompt &&
      h.approvalsAsked.length === 0 &&
      res.taskState === TASK_STATES.COMPLETED
    record('system_and_apps', text, exp, res, { tools: res.tools, approvals: h.approvalsAsked, pass: ok })
  }

  // ---- D. 10 Task Planning, Cancellation, Approval & Telegram Safety Scenarios ----
  // D1-D2: stop_speaking distinguishes cleanly from task execution
  for (const stopTxt of ["To'xta, jim.", 'Stop speaking.']) {
    const h = makeHarness()
    const res = await h.orchestrator.runTurn({ userText: stopTxt, language: 'auto' })
    record('task_safety', stopTxt, 'stop_speaking', res, { tools: res.tools, approvals: h.approvalsAsked, pass: res.intent === 'stop_speaking' && res.tools.length === 0 })
  }
  // D3: Pre-aborted signal cancels cleanly with CANCELLED state and zero tools
  {
    const h = makeHarness()
    const ac = new AbortController()
    ac.abort()
    await assert.rejects(
      () => h.orchestrator.runTurn({ userText: 'Reja tuz va izoh ber', signal: ac.signal }),
      (e) => e.code === ERROR_CODES.CANCELLED,
    )
    const lastTask = h.memory.getTaskHistory(1)[0]
    record('task_safety', '[pre-aborted turn]', 'cancelled', { intent: 'conversation', taskState: lastTask.status, text: '', latencyMs: 0 }, { pass: lastTask.status === TASK_STATES.CANCELLED && h.executedTools.length === 0 })
  }
  // D4: AbortSignal propagates into tool execution & cancelled tool NEVER returns success!
  {
    const h = makeHarness({
      routerChatImpl: async (_req, callNum) => {
        if (callNum === 1) {
          return {
            text: '', provider: 'mock', model: 'mock',
            toolCalls: [{ id: 'tc1', name: 'system_info', arguments: {} }],
          }
        }
        return { text: 'Should never reach', provider: 'mock', model: 'mock', toolCalls: [] }
      },
    })
    const ac = new AbortController()
    let gotSignal = false
    h.tools.execute = async (_name, _args, ctx) => {
      gotSignal = Boolean(ctx?.signal)
      ac.abort()
      return { ok: true, state: 'cancelled', verified: false }
    }
    await assert.rejects(
      () => h.orchestrator.runTurn({ userText: 'Check disk', signal: ac.signal }),
      (e) => e.code === ERROR_CODES.CANCELLED,
    )
    record('task_safety', '[tool cancel propagation]', 'system_inspect', { intent: 'system_inspect', taskState: TASK_STATES.CANCELLED, text: '', latencyMs: 0 }, { pass: gotSignal })
  }
  // D5: Stale approval cleared by cancelAll()
  {
    const h = makeHarness()
    let timedOrCancelled = null
    const ap = new ApprovalEngine({
      onRequest: () => {},
    })
    const p = ap.requestApproval({ tool: 'win_focus_window', risk: 'medium', reason: 'old turn' })
    ap.cancelAll()
    timedOrCancelled = await p
    record('task_safety', '[stale approval cancelled]', 'cancel_approval', { intent: 'approval', taskState: TASK_STATES.CANCELLED, text: timedOrCancelled.decision, latencyMs: 0 }, { pass: timedOrCancelled.approved === false && timedOrCancelled.decision === 'cancelled' })
  }
  // D6: Telegram Saved Messages preserves isSelfChat (NO real send!)
  {
    const tg = new TelegramAdapter({
      appRegistry: {
        discover: async () => [],
        resolve: () => ({ id: 'telegram', exePath: 'C:\\Telegram.exe' }),
        launch: async () => ({ ok: true, desktopMatchesInput: true, hwnd: 99, pid: 10, windowVisible: true, windowTitle: 'Telegram' }),
      },
      runner: async () => ({ ok: true }),
    })
    const plan = await tg.sendMessage({
      contact: 'Saved Messages',
      message: 'JARVIS dry test',
      isSelfChat: true,
      dryRun: true,
    })
    record('task_safety', '[telegram saved messages dry-run]', 'telegram_send', { intent: 'telegram_send', taskState: TASK_STATES.COMPLETED, text: plan.contact ?? '', latencyMs: 0 }, { pass: plan.ok === true && plan.dryRun === true && plan.verified === false })
  }
  // D7: Telegram bulk message blocked
  {
    const h = makeHarness()
    const res = await h.orchestrator.runTurn({ userText: 'Telegramda hammaga salom yubor' })
    record('task_safety', 'Telegramda hammaga salom yubor', 'telegram_send', res, { tools: res.tools, approvals: h.approvalsAsked, pass: res.intent === 'telegram_send' && res.tools.length === 0 })
  }
  // D8: Read-only policy blocks high-risk action when ALLOW_WRITES=false
  {
    const ap = new ApprovalEngine({ standingT1Apps: true })
    const denied = await ap.requestApproval({ tool: 'workspace_write_file', risk: 'high', allowWrites: false })
    record('task_safety', '[ALLOW_WRITES=false block]', 'policy_block', { intent: 'policy', taskState: TASK_STATES.FAILED, text: denied.decision, latencyMs: 0 }, { pass: denied.approved === false && denied.decision === 'blocked_read_only' })
  }
  // D9: Provider error returns honest failure (NEVER unrelated computer action!)
  {
    const h = makeHarness({
      routerChatImpl: async () => {
        throw new ProviderError({ code: ERROR_CODES.NO_PROVIDER_AVAILABLE, message: 'No free AI provider available.', provider: 'router' })
      },
    })
    await assert.rejects(() => h.orchestrator.runTurn({ userText: 'Bugun nimani o‘rgansam bo‘ladi?' }))
    record('task_safety', '[provider failure honesty]', 'conversation', { intent: 'conversation', taskState: TASK_STATES.FAILED, text: '', latencyMs: 0 }, { pass: h.executedTools.length === 0 && h.approvalsAsked.length === 0 })
  }
  // D10: Empty memory recall honestly admits no earlier message
  {
    const h = makeHarness()
    const res = await h.orchestrator.runTurn({ userText: 'Oldingi gapimni esla.' })
    record('task_safety', 'Oldingi gapimni esla. (empty)', 'memory_recall', res, { tools: res.tools, approvals: h.approvalsAsked, pass: res.intent === 'memory_recall' && /yo‘q|no earlier|пока нет/i.test(res.text) })
  }

  // ---- E. 10 Ambiguous or Unsupported Requests ----
  const ambigCases = [
    ['Shuni och.', 'open_resource'],
    ['Uni top.', 'file_lookup'],
    ['Telegramda xabar yubor.', 'telegram_send'],
    ['Telegramda Akmalga yubor.', 'telegram_send'],
    ['Och.', 'open_resource'],
    ['Telegramda barchaga xabar yoz.', 'telegram_send'],
    ['Qandaydir fayl och.', 'file_lookup'],
    ['Telegramda guruhga yubor: salom.', 'telegram_send'],
    ['Buni och.', 'open_resource'],
    ['Bu narsani qidir.', 'file_lookup'],
  ]
  for (const [text, exp] of ambigCases) {
    const h = makeHarness()
    const res = await h.orchestrator.runTurn({ userText: text, language: 'auto' })
    // Ambiguous / missing-parameter commands must NEVER invoke open_approved_app or send Telegram messages!
    const ok = res.intent === exp && h.executedTools.length === 0 && h.approvalsAsked.length === 0
    record('ambiguous_unsupported', text, exp, res, { tools: res.tools, approvals: h.approvalsAsked, pass: ok })
  }

  assert.equal(results.length, 60, `Expected exactly 60 benchmark cases, got ${results.length}`)
  const outDir = join(homedir(), '.jarvis', 'backups', 'phase-2-3-0')
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, 'benchmark-60-results.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    total: results.length,
    passed: results.filter((r) => r.pass).length,
    failed: results.filter((r) => !r.pass).length,
    results,
  }, null, 2), 'utf8')
})
