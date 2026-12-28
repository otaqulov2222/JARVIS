import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { homedir } from 'node:os'

import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { AgentOrchestrator, TASK_STATES, detectTextualToolCallMarkup } from '../bridge/ai/orchestrator.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { normalizeHttpError, ERROR_CODES } from '../bridge/ai/errors.mjs'
import { classifyConnectivityStatus, checkInternetConnectivity, resetConnectivityCache } from '../bridge/net-status.mjs'
import { pathProblem, fileRoots } from '../bridge/policy.mjs'
import { BrowserController } from '../bridge/windows/browser-controller.mjs'
import { TelegramAdapter } from '../bridge/windows/telegram-adapter.mjs'

const neverLlm = {
  getSelectedProvider: () => 'auto',
  async chat() {
    throw new Error('LLM must not be called for deterministic commands!')
  },
}

test('1.1 Qalaysan? returns exact spelling "Yaxshiman, rahmat. Siz-chi, boshliq?"', async () => {
  const orch = new AgentOrchestrator({ router: neverLlm, memory: new MemoryStore(), defaultLanguage: 'uz-Latn', useUzbekPrompt: true })
  const res = await orch.runTurn({ userText: 'Qalaysan?' })
  assert.equal(res.intent, 'wellbeing')
  assert.equal(res.text, 'Yaxshiman, rahmat. Siz-chi, boshliq?')
  assert.ok(!/yaximan/i.test(res.text))
})

test('1.2 Internet vs provider vs web search states are strictly separated', async () => {
  assert.equal(classifyConnectivityStatus({ internetOnline: false, providerAvailable: true, webSearchAvailable: false }), 'internet_offline')
  assert.equal(classifyConnectivityStatus({ internetOnline: true, providerAvailable: false, webSearchAvailable: false }), 'provider_unavailable')
  assert.equal(classifyConnectivityStatus({ internetOnline: true, providerAvailable: true, webSearchAvailable: false }), 'web_search_unavailable')
  assert.equal(classifyConnectivityStatus({ internetOnline: true, providerAvailable: true, webSearchAvailable: true }), 'online')

  resetConnectivityCache()
  const okRes = await checkInternetConnectivity({ lookupFn: async () => ({ address: '8.8.8.8' }), useCache: false })
  assert.equal(okRes.internetOnline, true)
  assert.equal(okRes.webSearchAvailable, false)

  const failRes = await checkInternetConnectivity({ lookupFn: async () => { throw new Error('ENOTFOUND') }, useCache: false })
  assert.equal(failRes.internetOnline, false)
})

test('1.3 Raw taskkill JSON is blocked and "telegramni yop" routes to graceful close_approved_app', async () => {
  assert.equal(detectTextualToolCallMarkup('{"name":"system","arguments":{"cmd":"taskkill /IM Telegram.exe /F"}}'), true)
  const closedCalls = []
  const toolRegistry = {
    getSchemas: () => [],
    async execute(name, args) {
      closedCalls.push({ name, args })
      return { ok: true, verified: true, data: { displayName: 'Telegram Desktop', closed: false, hiddenToTray: true, status: 'HIDDEN_TO_TRAY' } }
    },
  }
  const orch = new AgentOrchestrator({ router: neverLlm, memory: new MemoryStore(), toolRegistry, defaultLanguage: 'uz-Latn', useUzbekPrompt: true })
  const res = await orch.runTurn({ userText: 'telegramni yop' })
  assert.equal(closedCalls.length, 1)
  assert.equal(closedCalls[0].name, 'close_approved_app')
  assert.equal(closedCalls[0].args.app.toLowerCase(), 'telegram')
  assert.match(res.text, /tray/i)
  assert.ok(!/taskkill|\{"name"/i.test(res.text))
})

test('1.5 Chrome preference persists and never silently falls back to Edge when Chrome is missing', async () => {
  const mem = new MemoryStore()
  const orch = new AgentOrchestrator({ router: neverLlm, memory: mem, defaultLanguage: 'uz-Latn', useUzbekPrompt: true })
  const prefRes = await orch.runTurn({ userText: "Brauzer sifatida Google Chrome'dan foydalan, Microsoft Edge'dan emas." })
  assert.equal(mem.getPreferences().preferredBrowser, 'chrome')
  assert.match(prefRes.text, /Google Chrome/)

  const bc = new BrowserController({
    fetchJsonFn: async () => null,
    detectBrowserFn: async () => ({
      browser: 'edge',
      executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      edgeExe: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      chromeExe: null,
    }),
  })
  const launch = await bc.ensureBrowser({ preferBrowser: 'chrome' })
  assert.equal(launch.ok, false)
  assert.equal(launch.code, 'preferred_browser_not_found')
  assert.match(launch.error, /Edge/)
})

test('1.6 Desktop folder scope allows ~/Desktop/POM while blocking .env and other drives', () => {
  const desktop = join(homedir(), 'Desktop')
  const roots = fileRoots({ workspace: join(homedir(), '.jarvis', 'workspace'), extra: [desktop] })
  assert.equal(pathProblem(join(desktop, 'POM'), { cwd: desktop, roots }), null)
  assert.ok(pathProblem(join(desktop, 'POM', '.env'), { cwd: desktop, roots }) !== null)
  assert.ok(pathProblem('D:\\secret.txt', { cwd: desktop, roots }) !== null)
  assert.ok(pathProblem(join(homedir(), '.jarvis', 'permissions.json'), { cwd: desktop, roots }) !== null)
})

test('1.7 General RAM question is NOT misrouted to local system_inspect', () => {
  const q1 = resolveLanguageTurn({ userText: 'Eng kuchli RAM qaysi?', preferredLanguage: 'uz-Latn' })
  assert.equal(q1.intent, 'conversation')
  const q2 = resolveLanguageTurn({ userText: 'RAM xotirani tekshir', preferredLanguage: 'uz-Latn' })
  assert.equal(q2.intent, 'system_inspect')
})

test('1.8 HTTP 413 on Groq is classified as rate_limited (not billing_error) and allows free failover', () => {
  const err = normalizeHttpError({ provider: 'groq', model: 'openai/gpt-oss-120b', status: 413, bodyText: 'Request too large for model' })
  assert.equal(err.code, ERROR_CODES.RATE_LIMITED)
  assert.equal(err.failoverAllowed, true)
  assert.notEqual(err.code, ERROR_CODES.BILLING_ERROR)
})

test('Telegram Delete for Everyone: send -> verify -> delete, strict for_me vs for_everyone, and missing ID safety', async () => {
  const calls = []
  let delOk = true
  let sendOk = true
  const mem = new MemoryStore()
  const toolRegistry = {
    getSchemas: () => [],
    async execute(name, args) {
      calls.push({ name, args })
      if (name === 'telegram_send_message') {
        return sendOk
          ? { ok: true, verified: true, data: { deliveryStatus: 'DELIVERED_VERIFIED' } }
          : { ok: false, verified: false, error: 'contact_not_found' }
      }
      if (name === 'telegram_delete_message') {
        return delOk
          ? { ok: true, verified: true, data: { status: 'DELETED_VERIFIED', scope: args.scope } }
          : { ok: false, verified: false, error: 'Telegram ikkala tomon uchun o‘chirishni bermadi.' }
      }
      return { ok: false, verified: false }
    },
  }
  const orch = new AgentOrchestrator({ router: neverLlm, memory: mem, toolRegistry, defaultLanguage: 'uz-Latn', useUzbekPrompt: true })

  // A. Full send + delete for everyone
  const ok = await orch.runTurn({ userText: "Saydirasulovga 2 ta qizil yurakcha yubor va ikkala tomon uchun ham o'chir" })
  assert.equal(ok.verified, true)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].name, 'telegram_send_message')
  assert.equal(calls[0].args.message, '❤️❤️')
  assert.equal(calls[1].name, 'telegram_delete_message')
  assert.equal(calls[1].args.scope, 'for_everyone')
  assert.match(ok.text, /siz va qabul qiluvchi uchun o‘chirdim/i)

  // B. Partial: send succeeds, delete for everyone NOT confirmed -> FAILED honestly!
  calls.length = 0
  delOk = false
  const partial = await orch.runTurn({ userText: "Saydirasulovga 2 ta qizil yurakcha yubor va ikkala tomon uchun ham o'chir" })
  assert.equal(partial.taskState, TASK_STATES.FAILED)
  assert.equal(partial.verified, false)
  assert.match(partial.text, /yuborildi, ammo ikkala tomon uchun o‘chirish tasdiqlanmadi/i)

  // C. Send fails -> delete NEVER called!
  calls.length = 0
  sendOk = false
  const sendFail = await orch.runTurn({ userText: "Saydirasulovga 2 ta qizil yurakcha yubor va ikkala tomon uchun ham o'chir" })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'telegram_send_message')
  assert.equal(sendFail.taskState, TASK_STATES.FAILED)

  // D. Adapter rejects missing message ID without touching UIA
  const adapter = new TelegramAdapter({ runner: async () => { throw new Error('Should not run!') } })
  const missing = await adapter.deleteMessage({ contact: 'Saydirasulov', message: '', scope: 'for_everyone' })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'missing_message_id')
})
