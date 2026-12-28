import test from 'node:test'
import assert from 'node:assert/strict'

import {
  daysUntilNewYear,
  fetchOnThisDay,
  formatKnowledgeContextBlock,
  isAllowedKnowledgeUrl,
  searchWebKnowledge,
  shouldAutoGroundQuery,
} from '../bridge/web-knowledge.mjs'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { AgentOrchestrator, TASK_STATES } from '../bridge/ai/orchestrator.mjs'

test('web-knowledge enforces HTTPS allowlist, exact New Year math, and auto-grounding trigger rules', () => {
  assert.equal(isAllowedKnowledgeUrl('https://uz.wikipedia.org/w/api.php'), true)
  assert.equal(isAllowedKnowledgeUrl('https://en.wikipedia.org/api/rest_v1/feed/onthisday/selected/12/28'), true)
  assert.equal(isAllowedKnowledgeUrl('https://api.duckduckgo.com/?q=test&format=json'), true)
  assert.equal(isAllowedKnowledgeUrl('http://en.wikipedia.org/api'), false)
  assert.equal(isAllowedKnowledgeUrl('https://127.0.0.1/api'), false)

  const ny = daysUntilNewYear(new Date(2026, 11, 28))
  assert.equal(ny.nextYear, 2027)
  assert.equal(ny.days, 4)

  assert.equal(resolveLanguageTurn({ userText: 'bugun qanday kun sifatida tarixga krgan' }).intent, 'on_this_day_query')
  assert.equal(resolveLanguageTurn({ userText: 'Tarixda qanday kun sifatida qolgan?' }).intent, 'on_this_day_query')
  assert.equal(resolveLanguageTurn({ userText: 'tarixda bugun' }).intent, 'on_this_day_query')
  assert.equal(shouldAutoGroundQuery("O'zbekiston mustaqillik deklaratsiyasi qachon qabul qilingan?"), true)
  assert.equal(shouldAutoGroundQuery('Amir Temur haqida malumot ber'), true)
  assert.equal(shouldAutoGroundQuery('salom'), false)
  assert.equal(shouldAutoGroundQuery('rahmat'), false)
  assert.equal(shouldAutoGroundQuery('menga hikoya yoz'), false)
})

test('on_this_day_query uses verified Wikipedia facts + exact countdown and auto-grounding injects verified context', async () => {
  const otd = await fetchOnThisDay({
    date: new Date(2026, 11, 28),
    fetchFn: async () => ({
      ok: true,
      json: async () => ({
        selected: [{ year: 2018, text: 'Netflix released Black Mirror: Bandersnatch.' }],
      }),
    }),
  })
  assert.equal(otd.ok, true)
  assert.equal(otd.verified, true)
  assert.equal(otd.daysUntilNewYear, 4)

  const searchRes = await searchWebKnowledge({
    query: 'Amir Temur',
    fetchFn: async (url) => {
      if (url.includes('list=search')) {
        return { ok: true, json: async () => ({ query: { search: [{ title: 'Amir Temur', snippet: 'Buyuk sarkarda.' }] } }) }
      }
      if (url.includes('prop=extracts')) {
        return { ok: true, json: async () => ({ query: { pages: { 1: { extract: 'Amir Temur (1336–1405) — buyuk sarkarda va davlat arbobi.' } } } }) }
      }
      return { ok: true, json: async () => ({}) }
    },
  })
  assert.equal(searchRes.ok, true)
  assert.equal(searchRes.verified, true)
  const block = formatKnowledgeContextBlock(searchRes)
  assert.ok(block.includes('1336–1405'))

  let capturedSystemPrompt = ''
  const mockRouter = {
    getSelectedProvider: () => 'groq',
    async chat(req) {
      capturedSystemPrompt = req.systemPrompt
      return {
        text: "Amir Temur 1336–1405-yillarda yashagan buyuk sarkarda va davlat arbobi (manba: Wikipedia).",
        toolCalls: [],
        provider: 'groq',
        model: 'mock',
      }
    },
  }
  const orch = new AgentOrchestrator({
    router: mockRouter,
    memory: new MemoryStore(),
    toolRegistry: new ToolRegistry({
      workspace: process.cwd(),
      allowWrites: false,
      approvalEngine: new ApprovalEngine(),
      onThisDayFn: async () => otd,
      webKnowledgeFn: async () => searchRes,
    }),
    useUzbekPrompt: true,
  })

  // 1. Auto web-grounding on general factual question
  const turn = await orch.runTurn({ userText: 'Amir Temur haqida qisqa malumot ber?' })
  assert.equal(turn.taskState, TASK_STATES.COMPLETED)
  assert.equal(turn.verified, true)
  assert.ok(turn.tools.includes('web_search_knowledge'))
  assert.ok(capturedSystemPrompt.includes('TASDIQLANGAN_INTERNET_MA'))
  assert.ok(capturedSystemPrompt.includes('1336–1405'))

  // 2. Real verified "bugun qanday kun sifatida tarixga krgan"
  const otdOrch = new AgentOrchestrator({
    router: null,
    memory: new MemoryStore(),
    toolRegistry: new ToolRegistry({
      workspace: process.cwd(),
      allowWrites: false,
      approvalEngine: new ApprovalEngine(),
      onThisDayFn: async () => otd,
    }),
    useUzbekPrompt: true,
  })
  const tOtd = await otdOrch.runTurn({ userText: 'bugun qanday kun sifatida tarixga krgan' })
  assert.equal(tOtd.taskState, TASK_STATES.COMPLETED)
  assert.equal(tOtd.verified, true)
  assert.ok(tOtd.text.includes('4 kun qoldi'))
  assert.ok(tOtd.text.includes('2018'))
  assert.equal(tOtd.text.includes('31-avgust'), false)
})
