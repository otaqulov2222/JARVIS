import test from 'node:test'
import assert from 'node:assert/strict'

import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { extractWeatherCity, fetchWeather, isAllowedWeatherUrl } from '../bridge/web-weather.mjs'
import { extractNewsTopic, filterNewsByTopic, parseRssItems } from '../bridge/web-news.mjs'
import { readFileSync } from 'node:fs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { AgentOrchestrator, TASK_STATES } from '../bridge/ai/orchestrator.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { toSpokenUzbek } from '../bridge/language/uzbek-tts-lexicon.mjs'

test('weather_query routing catches Uzbek typos and mixed casing ("ov havo", "JArvis")', () => {
  const cases = [
    'bugun Toshkent havo qanday JArvis',
    'ov havo qanday',
    'samarqandda obhavo',
    "ertaga Buxoroda yomg'ir yog'adimi?",
    'Toshkentda soyabon olib chiqaymi?',
    'погода в Ташкенте',
    'weather in London',
  ]
  for (const c of cases) {
    const r = resolveLanguageTurn({ userText: c })
    assert.equal(r.intent, 'weather_query', `expected weather_query for: ${c}`)
  }

  assert.equal(extractWeatherCity('bugun Toshkent havo qanday JArvis'), 'Toshkent')
  assert.equal(extractWeatherCity('samarqandda obhavo'), 'Samarqand')
  assert.equal(extractWeatherCity("ertaga Buxoroda yomg'ir yog'adimi?"), 'Buxoro')
  assert.equal(extractWeatherCity('ov havo qanday'), 'Toshkent')
})

test('web_weather enforces HTTPS allowlist and parses forecast accurately', async () => {
  assert.equal(isAllowedWeatherUrl('https://api.open-meteo.com/v1/forecast'), true)
  assert.equal(isAllowedWeatherUrl('http://api.open-meteo.com/v1/forecast'), false)
  assert.equal(isAllowedWeatherUrl('https://127.0.0.1/forecast'), false)

  const sample = JSON.stringify({
    timezone: 'Asia/Tashkent',
    current: {
      time: '2026-12-28T10:00',
      temperature_2m: -3.2,
      apparent_temperature: -6.8,
      relative_humidity_2m: 62,
      wind_speed_10m: 2.8,
      precipitation: 0,
      weather_code: 3,
    },
    daily: {
      time: ['2026-12-28', '2026-12-29'],
      weather_code: [3, 61],
      temperature_2m_max: [2.5, 4.1],
      temperature_2m_min: [-4.2, -1.5],
      precipitation_probability_max: [10, 75],
    },
  })

  const res = await fetchWeather({
    city: 'Toshkent',
    fetchFn: async () => ({ text: sample }),
  })
  assert.equal(res.ok, true)
  assert.equal(res.verified, true)
  assert.equal(res.city, 'Toshkent')
  assert.equal(res.current.temp, -3.2)
  assert.equal(res.current.condition, 'Bulutli')
  assert.equal(res.days.length, 2)
  assert.equal(res.days[1].precipProb, 75)
})

test('weather_query remembers lastWeatherCity for natural follow-ups ("ertagachi?", "samarqanddachi?")', async () => {
  const seenCities = []
  const memory = new MemoryStore()
  const approval = new ApprovalEngine()
  const reg = new ToolRegistry({
    workspace: process.cwd(),
    allowWrites: false,
    approvalEngine: approval,
    weatherFn: async ({ city }) => {
      seenCities.push(city)
      return {
        ok: true,
        verified: true,
        source: 'Open-Meteo',
        city,
        observedTime: '10:00',
        current: { temp: -3.2, feelsLike: -6.8, humidity: 62, windKmh: 2.8, condition: 'Bulutli' },
        days: [
          { date: '2026-12-28', tempMin: -4, tempMax: 3, precipProb: 10, condition: 'Bulutli' },
          { date: '2026-12-29', tempMin: -1, tempMax: 4, precipProb: 75, condition: 'Yengil yomg‘ir' },
        ],
      }
    },
    webNewsFn: async () => ({
      ok: true,
      verified: true,
      source: 'Kun.uz',
      items: [
        { title: 'Muhim yangilik', summary: 'Qisqa tafsilot.', category: 'Jahon', publishedLabel: '28.12 09:50', source: 'Kun.uz' },
      ],
    }),
  })
  const orch = new AgentOrchestrator({ router: null, memory, toolRegistry: reg, useUzbekPrompt: true })

  const r1 = await orch.runTurn({ userText: 'bugun Toshkent havo qanday JArvis' })
  assert.equal(r1.taskState, TASK_STATES.COMPLETED)
  assert.equal(r1.verified, true)
  assert.ok(r1.text.includes('Toshkent'))
  assert.ok(r1.text.includes('-3.2°C'))
  assert.ok(r1.text.includes('Bulutli'))
  assert.equal(/\d/.test(toSpokenUzbek(r1.spokenText)), false)

  const r2 = await orch.runTurn({ userText: 'ertagachi?' })
  assert.equal(r2.taskState, TASK_STATES.COMPLETED)
  assert.equal(seenCities[1], 'Toshkent')
  assert.ok(r2.spokenText.includes('Ertaga'))

  const r3 = await orch.runTurn({ userText: 'samarqanddachi?' })
  assert.equal(r3.taskState, TASK_STATES.COMPLETED)
  assert.equal(seenCities[2], 'Samarqand')

  const n1 = await orch.runTurn({ userText: "eng dolzarb yangiliklarni to'liq ber" })
  assert.equal(n1.taskState, TASK_STATES.COMPLETED)
  assert.ok(n1.text.includes('Qisqa tafsilot.'))
  assert.ok(n1.text.includes('Jahon'))
})

test('parseRssItems extracts Kun.uz summary, category, deduplicates, and normalizes diacritics', () => {
  const xml = `<rss><channel>
    <item>
      <title>Özbekistonda yangi qaror</title>
      <description><![CDATA[Bugun Toşkentda muhim yiğiliş bölib ötdi.]]></description>
      <category>Özbekiston</category>
      <pubDate>Mon, 28 Dec 2026 09:50:45 +0500</pubDate>
      <link>https://kun.uz/1</link>
    </item>
    <item>
      <title>Özbekistonda yangi qaror</title>
      <description>Duplicate</description>
      <pubDate>Mon, 28 Dec 2026 09:40:00 +0500</pubDate>
      <link>https://kun.uz/1-dup</link>
    </item>
  </channel></rss>`

  const items = parseRssItems(xml, { limit: 5, defaultSource: 'Kun.uz' })
  assert.equal(items.length, 1)
  assert.equal(items[0].title, 'O‘zbekistonda yangi qaror')
  assert.equal(items[0].summary, 'Bugun Toshkentda muhim yig‘ilish bo‘lib o‘tdi.')
  assert.equal(items[0].category, 'O‘zbekiston')
  assert.ok(items[0].publishedLabel.includes(':'))
})

test('soat nechi boldi triggers time_date_query (NEVER stop_speaking); bare boldi/bas still stops', async () => {
  assert.equal(resolveLanguageTurn({ userText: 'soat nechi boldi Jarvis' }).intent, 'time_date_query')
  assert.equal(resolveLanguageTurn({ userText: 'bugun qaysi sana' }).intent, 'time_date_query')
  assert.equal(resolveLanguageTurn({ userText: 'nima boldi' }).intent, 'conversation')
  assert.equal(resolveLanguageTurn({ userText: 'tayyor boldimi' }).intent, 'conversation')
  assert.equal(resolveLanguageTurn({ userText: 'ob havo qanday boldi' }).intent, 'weather_query')
  assert.equal(resolveLanguageTurn({ userText: 'boldi' }).intent, 'stop_speaking')
  assert.equal(resolveLanguageTurn({ userText: "bo'ldi, bas" }).intent, 'stop_speaking')
  assert.equal(resolveLanguageTurn({ userText: "jarvis to'xtat" }).intent, 'stop_speaking')

  const memory = new MemoryStore()
  const orch = new AgentOrchestrator({ router: null, memory, toolRegistry: null, useUzbekPrompt: true })
  const t = await orch.runTurn({ userText: 'soat nechi boldi Jarvis' })
  assert.equal(t.taskState, TASK_STATES.COMPLETED)
  assert.equal(t.verified, true)
  assert.match(t.text, /Hozir soat \d{2}:\d{2}/)
  assert.ok(!/To‘xtatdim/.test(t.text))
})

test('extractNewsTopic and filterNewsByTopic catch colloquial Uzbek typos ("buyicha", "fudbol", "IT ga bogliq")', () => {
  assert.equal(extractNewsTopic('futbol buyicha yangiliklar'), 'futbol')
  assert.equal(extractNewsTopic('fudbol boycha yengiliklar'), 'futbol')
  assert.equal(extractNewsTopic('futbol haqda xabarlar'), 'futbol')
  assert.equal(extractNewsTopic('IT ga bogliq yangiliklar bormi'), 'IT')
  assert.equal(extractNewsTopic('yangiliklar bugungi'), '')
  assert.equal(extractNewsTopic("eng so'ngi xabarlarni men bilan ulash eng top 3 ta xabarni"), '')
  assert.equal(extractNewsTopic('telegramdan emas google orqali'), '')
  assert.equal(extractNewsTopic('sport yangiliklari'), 'sport')
  assert.equal(extractNewsTopic('AI haqida eng dolzarb yangiliklar'), 'AI')

  const pool = [
    { title: "Samarqandda ichki ishlar tizimi o'zgaradi", summary: "Sun'iy intellekt texnologiyalari joriy etiladi.", category: "O'zbekiston" },
    { title: 'Toyota eng ishonchli avtomobil brendi', summary: 'Reytingda Honda yetakchi.', category: 'Avto' },
  ]
  const filtered = filterNewsByTopic(pool, 'IT')
  assert.equal(filtered.length, 1)
  assert.ok(filtered[0].title.includes('Samarqandda'))

  // Uzbek Cyrillic feeds auto-transliterate to clean Uzbek Latin & stale old items are dropped!
  const cyrXml = `<rss><channel>
    <item><title>Футбол бўйича Ўзбекистон ғалаба қозонди</title><pubDate>${new Date().toUTCString()}</pubDate><link>https://sports.uz/1</link></item>
    <item><title>Eski yangilik</title><pubDate>Thu, 07 May 2026 12:00:00 GMT</pubDate><link>https://sports.uz/old</link></item>
  </channel></rss>`
  const parsed = parseRssItems(cyrXml, { limit: 5, defaultSource: 'Sports.uz', targetScript: 'uz-Latn', maxAgeMs: 14 * 86400 * 1000 })
  assert.equal(parsed.length, 1)
  assert.ok(!/[а-яёўқғҳ]/i.test(parsed[0].title), `expected Latin translit, got: ${parsed[0].title}`)
  assert.ok(parsed[0].title.toLowerCase().includes('futbol'))
})

test('SafeMarkdown preserves ordered list numbering across indented news summaries', () => {
  const src = readFileSync(new URL('../src/ui/shared/SafeMarkdown.tsx', import.meta.url), 'utf8')
  assert.match(src, /start=\{Number\.isFinite\(firstNum\)/)
  assert.match(src, /cmd-md-li-sub/)
})
