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

test('breaking-news follow-up ("nma sababdan AQSh kubaga zarba berdi") auto-grounds via Kun.uz + Google News + article extract', async () => {
  const { fetchNewsArticleExtract } = await import('../bridge/web-news.mjs')

  assert.equal(shouldAutoGroundQuery('nma sababdan AQSh kubaga zarba berdi', 'conversation'), true)
  assert.equal(shouldAutoGroundQuery('bu haqida batafsil ayt', 'conversation'), true)

  // Blocks non-allowlisted article hosts (SSRF guard)
  const blocked = await fetchNewsArticleExtract('https://127.0.0.1/internal')
  assert.equal(blocked.ok, false)
  assert.equal(blocked.code, 'blocked_article_host')

  // Cleanly extracts paragraphs & normalizes Kun.uz Turkish diacritics
  const art = await fetchNewsArticleExtract('https://kun.uz/news/2026/12/29/sample', {
    fetchFn: async () => ({
      text: '<script>evil()</script><p>Barcha huquqlar himoyalangan 2026 Kun.uz sayti.</p><p>Yevropa Ittifoqining 26 davlati AQŞning Kubaga bergan zarbasidan so‘ng keskinlikni yumşatişga çaqirdi.</p>',
    }),
  })
  assert.equal(art.ok, true)
  assert.ok(art.text.includes('AQShning'))
  assert.ok(art.text.includes('yumshatishga'))
  assert.equal(art.text.includes('Barcha huquqlar'), false)

  // Kun.uz RSS + Google News RSS grounding in searchWebKnowledge
  const res = await searchWebKnowledge({
    query: 'nma sababdan AQSh kubaga zarba berdi',
    fetchFn: async (url) => {
      if (url.includes('kun.uz')) {
        return {
          ok: true,
          text: async () => '<rss><channel><item><title>Uç davlat AQŞdan Kubaga qayta zarba bermaslikni talab qildi</title><description>BMT Xavfsizlik Kengashi shoshilinch yigilish otkazadi.</description><link>https://kun.uz/news/2026/12/29/test</link></item></channel></rss>',
        }
      }
      if (url.includes('news.google.com')) {
        return {
          ok: true,
          text: async () => '<rss><channel><item><title>Trump calls Cuba a direct threat - AP News</title><source>AP News</source><pubDate>Mon, 29 Dec 2026 04:00:00 GMT</pubDate></item></channel></rss>',
        }
      }
      return { ok: true, json: async () => ({}) }
    },
  })
  assert.equal(res.ok, true)
  assert.ok(res.facts.some((f) => f.source === 'Kun.uz' && f.title.includes('AQShdan')))
  assert.ok(res.facts.some((f) => f.source === 'AP News'))
})

test('response style controls, ordinal news selection, and grounded follow-up memory work seamlessly', async () => {
  const { detectResponseStyle, extractNewsItemIndex } = await import('../bridge/web-knowledge.mjs')

  assert.equal(detectResponseStyle("to'liqroq ayt"), 'detailed')
  assert.equal(detectResponseStyle('batafsilroq tushuntir'), 'detailed')
  assert.equal(detectResponseStyle('qisqa qilib ayt'), 'short')
  assert.equal(detectResponseStyle('oddiy tilda tushuntir'), 'simple')
  assert.equal(detectResponseStyle("ro'yxat qilib ber"), 'bullets')
  assert.equal(detectResponseStyle('salom'), null)

  assert.equal(extractNewsItemIndex('3-chi yangilik haqida batafsil', 3), 2)
  assert.equal(extractNewsItemIndex('ikkinchisini qisqa qilib ayt', 3), 1)
  assert.equal(extractNewsItemIndex('birinchi xabarni oqi', 3), 0)
  assert.equal(extractNewsItemIndex('oxirgisi haqida', 3), 2)
  assert.equal(extractNewsItemIndex('salom jarvis', 3), -1)

  const mem = new MemoryStore()
  mem.setProjectContext('lastNewsItems', [
    { title: "Qozog'istonda 9 million kishi qarzda", summary: 'Real ish haqi pasaygan.', link: '', source: 'Kun.uz' },
    { title: "Nodirbek Abdusattorov rapid chempionatida to'rtinchi o'rinni oldi", summary: '13 turda 9.5 ochko.', link: '', source: 'Kun.uz' },
    { title: 'Uch davlat AQShdan Kubaga qayta zarba bermaslikni talab qildi', summary: 'BMT yigilish otkazadi.', link: '', source: 'Kun.uz' },
  ])

  const prompts = []
  let searchCalls = 0
  const orch = new AgentOrchestrator({
    memory: mem,
    router: {
      getSelectedProvider: () => 'mock',
      async chat(req) {
        prompts.push(req.systemPrompt)
        return { text: 'Tasdiqlangan javob (manba: Kun.uz).', toolCalls: [], provider: 'mock', model: 'mock' }
      },
    },
    toolRegistry: new ToolRegistry({
      workspace: process.cwd(),
      allowWrites: false,
      approvalEngine: new ApprovalEngine(),
      webKnowledgeFn: async ({ query }) => {
        searchCalls++
        return {
          ok: true,
          verified: true,
          facts: [{ source: 'AP News', title: `Match for ${query}`, summary: 'Verified detail.' }],
        }
      },
    }),
    useUzbekPrompt: true,
  })

  // Turn 1: initial question grounds on Kun.uz + AP News and caches `lastGroundedContext`
  const t1 = await orch.runTurn({ userText: 'nma sababdan AQSh kubaga zarba berdi' })
  assert.equal(t1.verified, true)
  assert.equal(searchCalls, 1)
  assert.ok(prompts[0].includes('Kubaga'))

  // Turn 2: "to'liqroq ayt" reuses cached context (0 extra searches!) + detailed style
  const t2 = await orch.runTurn({ userText: "to'liqroq ayt" })
  assert.equal(t2.verified, true)
  assert.equal(searchCalls, 1)
  assert.ok(prompts[1].includes('Kubaga'))
  assert.ok(prompts[1].includes("TO'LIQROQ"))

  // Turn 3: "qisqa qilib ayt" reuses cached context + short style
  const t3 = await orch.runTurn({ userText: 'qisqa qilib ayt' })
  assert.equal(t3.verified, true)
  assert.equal(searchCalls, 1)
  assert.ok(prompts[2].includes("QAT'IY QISQA"))

  // Turn 4: ordinal selection switches cleanly to item #2 (Abdusattorov)
  const t4 = await orch.runTurn({ userText: '2-chi yangilik haqida batafsil' })
  assert.equal(t4.verified, true)
  assert.equal(searchCalls, 2)
  assert.ok(prompts[3].includes('Abdusattorov'))
  assert.ok(prompts[3].includes("TO'LIQROQ"))
})
