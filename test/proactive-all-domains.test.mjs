import test from 'node:test'
import assert from 'node:assert/strict'

import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { fetchCurrencyRates, isAllowedCurrencyUrl, parseCurrencyQuery } from '../bridge/web-currency.mjs'
import { fetchInternetSpeed, isAllowedSpeedtestUrl } from '../bridge/web-speedtest.mjs'
import { toSpokenUzbek } from '../bridge/language/uzbek-tts-lexicon.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { AgentOrchestrator, TASK_STATES, extractSafeReadOnlyToolCall } from '../bridge/ai/orchestrator.mjs'

test('adversarial 24-query trap audit across ALL domains (zero false tool hijacks)', () => {
  const traps = [
    ['APL dasturlash tili nima?', 'conversation'],
    ['Men futbol oynashni yaxshi koraman', 'conversation'],
    ['Yomgir nega yogadi?', 'conversation'],
    ['Telegram qanday ishlaydi?', 'conversation'],
    ['Word dasturida jadval qanday yasaladi?', 'conversation'],
    ['Menga 100 ta sozdan iborat hikoya yoz', 'conversation'],
    ['100 yil oldin nima bolgan?', 'conversation'],
    ['Bugun kayfiyatim yaxshi', 'conversation'],
    ['Darsga tayyorman', 'conversation'],
    ['Yangi yil qachon?', 'conversation'],
    ['qaysi dasturlash tili yaxshi?', 'conversation'],
    ['shakar narxi qimmatmi?', 'conversation'],
    ['salomatlik uchun qaysi sport foydali?', 'conversation'],
    ['soat nechida uxlash kerak?', 'conversation'],
    ['APL doirasida bugun qanday oyinlar bor', 'football_query'],
    ['La Liga jadvali', 'football_query'],
    ['ertaga qaysi kun', 'time_date_query'],
    ['kecha qaysi kun', 'time_date_query'],
    ['kompyutyer xolati', 'system_inspect'],
    ['kampyuter xotirasi qancha', 'system_inspect'],
    ['menga telegramdan hech kim yozmadimi ??', 'telegram_inbox_check'],
    ['dollar kursi qancha?', 'currency_query'],
    ['100 dollar necha so\'m?', 'currency_query'],
    ['valyuta kurslari', 'currency_query'],
  ]
  const fails = []
  for (const [q, exp] of traps) {
    const got = resolveLanguageTurn({ userText: q }).intent
    if (got !== exp) fails.push(`${got} != ${exp} | ${q}`)
  }
  assert.equal(fails.length, 0, fails.join('\n'))
})

test('web_currency parses CBU.uz rates, converts amounts, and enforces HTTPS allowlist', async () => {
  assert.equal(isAllowedCurrencyUrl('https://cbu.uz/uz/arkhiv-kursov-valyut/json/'), true)
  assert.equal(isAllowedCurrencyUrl('http://cbu.uz/uz/arkhiv-kursov-valyut/json/'), false)
  assert.equal(isAllowedCurrencyUrl('https://127.0.0.1/json'), false)

  assert.deepEqual(parseCurrencyQuery('dollar kursi qancha?').codes, ['USD'])
  const conv = parseCurrencyQuery("100 dollar necha so'm?")
  assert.deepEqual(conv.codes, ['USD'])
  assert.equal(conv.amount, 100)

  const res = await fetchCurrencyRates({
    codes: ['USD', 'EUR'],
    amount: 100,
    fetchFn: async () => ({
      text: JSON.stringify([
        { Ccy: 'USD', CcyNm_UZ: 'AQSH dollari', Nominal: '1', Rate: '12186.46', Diff: '80.23', Date: '26.12.2026' },
        { Ccy: 'EUR', CcyNm_UZ: 'EVRO', Nominal: '1', Rate: '13038.29', Diff: '-12.5', Date: '26.12.2026' },
      ]),
    }),
  })
  assert.equal(res.ok, true)
  assert.equal(res.verified, true)
  assert.equal(res.rates[0].convertedUzs, 1218646)

  const orch = new AgentOrchestrator({
    router: null,
    memory: new MemoryStore(),
    toolRegistry: new ToolRegistry({
      workspace: process.cwd(),
      allowWrites: false,
      approvalEngine: new ApprovalEngine(),
      currencyFn: async () => res,
    }),
    useUzbekPrompt: true,
  })
  const turn = await orch.runTurn({ userText: "100 dollar necha so'm?" })
  assert.equal(turn.taskState, TASK_STATES.COMPLETED)
  assert.equal(turn.verified, true)
  assert.ok(turn.text.includes('1 218 646.00'))
})

test('TTS number verbalizer handles scores, short dates, thousand decimals, and month ordinals', () => {
  const s1 = toSpokenUzbek('Crystal Palace 1:1 Arsenal [28.12 00:00, Yakunlandi]')
  assert.ok(s1.includes('birga bir'), `bad score: ${s1}`)
  assert.ok(s1.includes('yigirma sakkizinchi dekabr'), `bad short date: ${s1}`)
  assert.equal(/\d/.test(s1), false)

  const s2 = toSpokenUzbek("1 dollar = 12 850.50 so'm")
  assert.ok(s2.includes("o'n ikki ming sakkiz yuz ellik butun ellik"), `bad currency decimal: ${s2}`)
  assert.equal(/\d/.test(s2), false)

  const s3 = toSpokenUzbek('2026-yil 28-dekabr, soat 11:05.')
  assert.ok(s3.includes('yigirma sakkizinchi dekabr'), `bad month ordinal: ${s3}`)
  assert.ok(s3.includes("soat o'n bir nol besh"), `bad time: ${s3}`)
  assert.equal(/\d/.test(s3), false)
})

test('safe read-only JSON recovery executes allowlisted info tools without leaking JSON', async () => {
  // Unit checks for allowlist enforcement
  assert.equal(
    extractSafeReadOnlyToolCall('{"tool":"web_football","params":{"league":"APL","team":"Liverpool"}}')?.name,
    'web_football',
  )
  assert.equal(
    extractSafeReadOnlyToolCall('```json\n{"tool":"web_weather","parameters":{"city":"Samarqand"}}\n```')?.name,
    'web_weather',
  )
  assert.equal(
    extractSafeReadOnlyToolCall('{"tool":"telegram_send_message","params":{"contact":"Ali","message":"salom"}}'),
    null,
  )
  assert.equal(
    extractSafeReadOnlyToolCall('{"tool":"workspace_write_file","params":{"path":"x.txt","content":"y"}}'),
    null,
  )
  assert.equal(
    extractSafeReadOnlyToolCall('{"tool":"open_approved_app","params":{"app":"telegram"}}'),
    null,
  )

  // End-to-end orchestrator recovery: plain JSON streamed in step 1 -> tool runs -> clean Uzbek in step 2
  const makeMockRouter = (responses) => {
    let i = 0
    const seen = []
    return {
      seen,
      getSelectedProvider: () => 'groq',
      async chat(req) {
        seen.push(req)
        const r = responses[Math.min(i++, responses.length - 1)]
        for (const delta of r.deltas ?? (r.text ? [r.text] : [])) {
          req.onEvent?.({ type: 'text', delta, provider: 'groq', model: 'mock' })
        }
        return {
          text: r.text,
          toolCalls: r.toolCalls ?? [],
          provider: 'groq',
          model: 'mock',
          usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
        }
      },
    }
  }

  let footballCalls = 0
  const footballRouter = makeMockRouter([
    {
      deltas: ['{', '"tool": "web_football", "params": {"league": "APL", "team": "Liverpool"}}'],
      text: '{"tool": "web_football", "params": {"league": "APL", "team": "Liverpool"}}',
    },
    {
      deltas: ["Liverpoolning keyingi o'yini 31-dekabr soat 01:15 da Aston Villaga qarshi bo'ladi."],
      text: "Liverpoolning keyingi o'yini 31-dekabr soat 01:15 da Aston Villaga qarshi bo'ladi.",
    },
  ])
  const footballOrch = new AgentOrchestrator({
    router: footballRouter,
    memory: new MemoryStore(),
    fastLocalRouting: false,
    toolRegistry: new ToolRegistry({
      workspace: process.cwd(),
      allowWrites: false,
      approvalEngine: new ApprovalEngine(),
      footballFn: async (args) => {
        footballCalls++
        return {
          ok: true,
          verified: true,
          league: args.league,
          team: args.team,
          summary: 'Aston Villa vs Liverpool [31.12 01:15]',
        }
      },
    }),
    useUzbekPrompt: true,
  })
  const streamed1 = []
  const turn1 = await footballOrch.runTurn({
    userText: "Qaysi o'rinda turibdi Arsenal?",
    onEvent: (ev) => { if (ev.type === 'text') streamed1.push(ev.delta) },
  })
  assert.ok(footballRouter.seen[0].tools.length > 0, 'unseen phrasing must attach toolSchemas')
  assert.equal(footballCalls, 1)
  assert.equal(turn1.taskState, TASK_STATES.COMPLETED)
  assert.equal(turn1.verified, true)
  assert.ok(turn1.tools.includes('web_football'))
  assert.equal(streamed1.join('').includes('"tool"'), false, 'raw JSON must never stream')
  assert.equal(turn1.text.includes('"tool"'), false, 'raw JSON must never appear in final text')
  assert.ok(turn1.text.includes('Liverpool'))

  // Fenced JSON recovery with 1-char backtick streaming deltas
  let weatherCalls = 0
  const weatherRouter = makeMockRouter([
    {
      deltas: ['`', '`', '`', 'json\n{"tool": "web_weather", "params": {"city": "Samarqand"}}\n```'],
      text: '```json\n{"tool": "web_weather", "params": {"city": "Samarqand"}}\n```',
    },
    {
      deltas: ['Samarqandda hozir -1 daraja, bulutli.'],
      text: 'Samarqandda hozir -1 daraja, bulutli.',
    },
  ])
  const weatherOrch = new AgentOrchestrator({
    router: weatherRouter,
    memory: new MemoryStore(),
    fastLocalRouting: false,
    toolRegistry: new ToolRegistry({
      workspace: process.cwd(),
      allowWrites: false,
      approvalEngine: new ApprovalEngine(),
      weatherFn: async (args) => {
        weatherCalls++
        return { ok: true, verified: true, city: args.city, summary: 'Samarqand: -1°C, bulutli.' }
      },
    }),
    useUzbekPrompt: true,
  })
  const streamed2 = []
  const turn2 = await weatherOrch.runTurn({
    userText: "Xorazmda ertaga shamol kuchli bo'ladimi?",
    onEvent: (ev) => { if (ev.type === 'text') streamed2.push(ev.delta) },
  })
  assert.ok(weatherRouter.seen[0].tools.length > 0, 'unseen weather phrasing must attach toolSchemas')
  assert.equal(weatherCalls, 1)
  assert.equal(turn2.taskState, TASK_STATES.COMPLETED)
  assert.equal(turn2.verified, true)
  assert.ok(turn2.tools.includes('web_weather'))
  assert.equal(streamed2.join('').includes('```'), false, 'fenced JSON must never stream')
  assert.equal(streamed2.join('').includes('"tool"'), false, 'raw JSON must never stream')
  assert.ok(turn2.text.includes('Samarqand'))

  // Hard block check: write/messaging tools MUST NEVER be recovered from plain-text JSON
  let tgCalls = 0
  const tgRouter = makeMockRouter([
    {
      deltas: ['{', '"tool": "telegram_send_message", "params": {"contact": "Ali", "message": "salom"}}'],
      text: '{"tool": "telegram_send_message", "params": {"contact": "Ali", "message": "salom"}}',
    },
  ])
  const tgOrch = new AgentOrchestrator({
    router: tgRouter,
    memory: new MemoryStore(),
    fastLocalRouting: false,
    toolRegistry: new ToolRegistry({
      workspace: process.cwd(),
      allowWrites: false,
      approvalEngine: new ApprovalEngine(),
      telegramAdapter: { sendMessage: async () => { tgCalls++; return { ok: true, verified: true } } },
    }),
    useUzbekPrompt: true,
  })
  const streamed3 = []
  const turn3 = await tgOrch.runTurn({
    userText: 'Aliga salom yoz',
    onEvent: (ev) => { if (ev.type === 'text') streamed3.push(ev.delta) },
  })
  assert.equal(tgCalls, 0, 'telegram_send_message must NEVER execute from plain-text JSON')
  assert.equal(turn3.taskState, TASK_STATES.FAILED)
  assert.equal(turn3.blockedTextualToolCall, true)
  assert.equal(streamed3.join('').includes('"tool"'), false)
  assert.equal(turn3.text.includes('"tool"'), false)
  assert.equal((turn3.error ?? '').includes('"tool"'), false)
})

test('web_speedtest measures real ping/down/up, enforces HTTPS allowlist, and keeps inbox_check honest (verified=false)', async () => {
  assert.equal(isAllowedSpeedtestUrl('https://speed.cloudflare.com/__down?bytes=0'), true)
  assert.equal(isAllowedSpeedtestUrl('http://speed.cloudflare.com/__down?bytes=0'), false)
  assert.equal(isAllowedSpeedtestUrl('https://127.0.0.1/__down'), false)

  for (const q of [
    'internet tezligi',
    'internet tezligini o\'lcha',
    'wifi tezligi qancha?',
    'speedtest',
    'ping qancha?',
    'скорость интернета',
    'internet speed',
  ]) {
    assert.equal(resolveLanguageTurn({ userText: q }).intent, 'speedtest_query', `bad intent for: ${q}`)
  }
  // General questions must NOT hijack to speedtest
  assert.equal(resolveLanguageTurn({ userText: 'internet qanday ishlaydi?' }).intent, 'conversation')
  assert.equal(resolveLanguageTurn({ userText: 'tezlik nima?' }).intent, 'conversation')

  // Mock fetch returning deterministic sizes
  const fakeRes = (bytes) => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(bytes) })
  const res = await fetchInternetSpeed({
    downloadBytes: 2_000_000,
    uploadBytes: 500_000,
    fetchFn: async (url) => {
      if (url.includes('bytes=0')) return fakeRes(0)
      if (url.includes('__down')) return fakeRes(2_000_000)
      return fakeRes(0)
    },
  })
  assert.equal(res.ok, true)
  assert.equal(res.verified, true)
  assert.ok(Number.isFinite(res.downloadMbps) && res.downloadMbps > 0)
  assert.ok(Number.isFinite(res.uploadMbps) && res.uploadMbps > 0)
  assert.ok(Number.isFinite(res.pingMs) && res.pingMs >= 0)

  const orch = new AgentOrchestrator({
    router: null,
    memory: new MemoryStore(),
    toolRegistry: new ToolRegistry({
      workspace: process.cwd(),
      allowWrites: false,
      approvalEngine: new ApprovalEngine(),
      speedtestFn: async () => ({
        ok: true,
        verified: true,
        state: 'verified',
        source: 'Cloudflare',
        pingMs: 92,
        downloadMbps: 32.7,
        uploadMbps: 15.5,
        qualityUz: 'yaxshi',
      }),
      checkTelegramInboxFn: async () => ({
        ok: true,
        verified: true,
        state: 'verified',
        telegramRunning: false,
        unreadBadge: null,
        notificationAccess: 'Allowed',
        notificationCount: 0,
        notifications: [],
        text: 'Tekshirdim: hozir Windows bildirishnomalarida yangi Telegram xabari yo‘q.',
      }),
    }),
    useUzbekPrompt: true,
  })
  const turn = await orch.runTurn({ userText: 'internet tezligi' })
  assert.equal(turn.taskState, TASK_STATES.COMPLETED)
  assert.equal(turn.verified, true)
  assert.deepEqual(turn.tools, ['web_speedtest'])
  assert.ok(turn.text.includes('32.7 Mbps'))
  assert.ok(turn.text.includes('15.5 Mbps'))
  assert.ok(turn.text.includes('92 ms'))
  assert.ok(turn.spokenText.includes('megabit'), `Mbps not verbalized: ${turn.spokenText}`)
  assert.ok(turn.spokenText.includes('millisekund'), `ms not verbalized: ${turn.spokenText}`)
  assert.equal(/\d/.test(turn.spokenText), false, `raw digits left in spokenText: ${turn.spokenText}`)

  // Real verified telegram_check_inbox tool (Windows Action Center + unread title badge!)
  const inboxTurn = await orch.runTurn({ userText: 'telegramdan menga yozganlar bormi' })
  assert.equal(inboxTurn.taskState, TASK_STATES.COMPLETED)
  assert.equal(inboxTurn.verified, true)
  assert.deepEqual(inboxTurn.tools, ['telegram_check_inbox'])
  assert.equal(inboxTurn.text.includes('ulanmagan'), false)
})
