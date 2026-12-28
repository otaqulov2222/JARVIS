import test from 'node:test'
import assert from 'node:assert/strict'

import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { extractParameters } from '../bridge/language/slot-extractor.mjs'
import { detectFootballLeague, fetchFootballData, isAllowedFootballUrl } from '../bridge/web-football.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { AgentOrchestrator, TASK_STATES } from '../bridge/ai/orchestrator.mjs'

test('football_query handles APL/La Liga/UCL matches & standings (never APL language games!)', () => {
  assert.equal(resolveLanguageTurn({ userText: "APL doirasida bugun qanday o'yinlar bor" }).intent, 'football_query')
  assert.equal(resolveLanguageTurn({ userText: 'APL turnir jadvali' }).intent, 'football_query')
  assert.equal(resolveLanguageTurn({ userText: "ertaga La Liga o'yinlari" }).intent, 'football_query')
  assert.equal(resolveLanguageTurn({ userText: 'Chempionlar ligasi matchlari' }).intent, 'football_query')
  assert.equal(detectFootballLeague("APL doirasida bugun qanday o'yinlar bor").code, 'eng.1')
  assert.equal(detectFootballLeague('La Liga').code, 'esp.1')
  assert.equal(detectFootballLeague('Bundesliga').code, 'ger.1')
  assert.equal(detectFootballLeague('Seriya A').code, 'ita.1')
  assert.equal(isAllowedFootballUrl('https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard'), true)
  assert.equal(isAllowedFootballUrl('http://site.api.espn.com/test'), false)
  assert.equal(isAllowedFootballUrl('https://127.0.0.1/test'), false)
})

test('web_football parses matches and standings accurately', async () => {
  const res = await fetchFootballData({
    league: 'eng.1',
    mode: 'matches',
    when: 'today',
    now: new Date('2026-12-28T05:00:00Z'),
    fetchFn: async () => ({
      text: JSON.stringify({
        events: [
          {
            id: '1',
            date: '2026-12-28T15:00:00Z',
            status: { type: { state: 'post' } },
            competitions: [{
              competitors: [
                { homeAway: 'home', team: { displayName: 'Crystal Palace' }, score: '1' },
                { homeAway: 'away', team: { displayName: 'Arsenal' }, score: '1' },
              ],
            }],
          },
        ],
      }),
    }),
  })
  assert.equal(res.ok, true)
  assert.equal(res.verified, true)
  assert.equal(res.hasTargetDayMatches, true)
  assert.equal(res.matches[0].home, 'Crystal Palace')
  assert.equal(res.matches[0].homeScore, '1')
  assert.equal(res.matches[0].statusUz, 'Yakunlandi')
})

test('Telegram negative/incoming questions NEVER trigger telegram_send or "hech" contact', async () => {
  const q1 = 'menga telegramdan hech kim yozmadimi ??'
  const q2 = 'birorta odam menga yozmadimi'
  assert.equal(resolveLanguageTurn({ userText: q1 }).intent, 'telegram_inbox_check')
  assert.equal(resolveLanguageTurn({ userText: q2 }).intent, 'telegram_inbox_check')
  assert.notEqual(extractParameters(q1).contact, 'hech')

  const sendCalls = []
  const memory = new MemoryStore()
  // Even if a pending missing_message existed, asking a negative question without `?` MUST NOT send it!
  memory.setPendingTelegramClarification({ contact: 'saydirasulov', reason: 'missing_message' })
  const reg = new ToolRegistry({
    workspace: process.cwd(),
    allowWrites: false,
    approvalEngine: new ApprovalEngine(),
  })
  const origExec = reg.execute.bind(reg)
  reg.execute = async (name, args, ctx) => {
    if (name === 'telegram_send_message') sendCalls.push(args)
    return origExec(name, args, ctx)
  }
  const orch = new AgentOrchestrator({ router: null, memory, toolRegistry: reg, useUzbekPrompt: true })

  const r1 = await orch.runTurn({ userText: q1 })
  assert.equal(r1.taskState, TASK_STATES.COMPLETED)
  assert.ok(!/hechga/i.test(r1.text))
  assert.equal(sendCalls.length, 0)

  const r2 = await orch.runTurn({ userText: q2 })
  assert.equal(r2.taskState, TASK_STATES.COMPLETED)
  assert.equal(sendCalls.length, 0)
  assert.equal(memory.getPendingTelegramClarification(), null)
})

test('Liverpoolni keyingi oyini qachon & Real Madrid + telegramdan menga xabar yozganlar borimi + stream JSON leak blocked', async () => {
  assert.equal(resolveLanguageTurn({ userText: 'Liverpoolni keyingi oyini qachon' }).intent, 'football_query')
  assert.equal(resolveLanguageTurn({ userText: "Real Madridning keyingi o'yini qachon" }).intent, 'football_query')
  assert.equal(resolveLanguageTurn({ userText: 'telegramdan menga xabar yozganlar borimi' }).intent, 'telegram_inbox_check')
  assert.notEqual(extractParameters('telegramdan menga xabar yozganlar borimi').contact, 'men')

  // Streamed raw JSON {"tool":"web_football",...} MUST NEVER leak to onEvent or response text/error!
  const streamed = []
  const leakRouter = {
    getSelectedProvider: () => 'groq',
    chat: async ({ onEvent }) => {
      const payload = '{ "tool": "web_football", "params": { "league": "APL", "team": "Liverpool" } }'
      onEvent?.({ type: 'text', delta: '{ "tool": ' })
      onEvent?.({ type: 'text', delta: '"web_football", "params": { "league": "APL" } }' })
      return { text: payload, toolCalls: [], provider: 'groq', model: 'test' }
    },
  }
  const leakOrch = new AgentOrchestrator({ router: leakRouter, memory: new MemoryStore(), toolRegistry: null, useUzbekPrompt: true })
  const leakRes = await leakOrch.runTurn({
    userText: 'qandaydir g‘alati savol',
    onEvent: (ev) => { if (ev.type === 'text') streamed.push(ev.delta) },
  })
  assert.equal(leakRes.taskState, TASK_STATES.FAILED)
  assert.equal(streamed.join(''), '')
  assert.ok(!leakRes.text.includes('"tool"'))
  assert.ok(!leakRes.error.includes('"tool"'))
})

test('kompyutyer xolati routes to system_inspect and returns real verified telemetry', async () => {
  assert.equal(resolveLanguageTurn({ userText: 'kompyutyer xolati' }).intent, 'system_inspect')
  assert.equal(resolveLanguageTurn({ userText: 'kampyuter holati qanday' }).intent, 'system_inspect')

  const memory = new MemoryStore()
  const reg = new ToolRegistry({ workspace: process.cwd(), allowWrites: false, approvalEngine: new ApprovalEngine() })
  const orch = new AgentOrchestrator({ router: null, memory, toolRegistry: reg, useUzbekPrompt: true })
  const r = await orch.runTurn({ userText: 'kompyutyer xolati' })
  assert.equal(r.taskState, TASK_STATES.COMPLETED)
  assert.equal(r.verified, true)
  assert.ok(r.tools.includes('system_info'))
  assert.match(r.text, /xotira:\s+[\d.]+\s+GB/i)
})
