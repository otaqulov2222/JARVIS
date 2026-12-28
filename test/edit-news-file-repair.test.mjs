import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { AgentOrchestrator, TASK_STATES } from '../bridge/ai/orchestrator.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { buildUzbekSystemPrompt } from '../bridge/language/uzbek-prompt.mjs'
import {
  fetchTopNews,
  isAllowedNewsUrl,
  normalizeUzbekNewsText,
  parseRssItems,
} from '../bridge/web-news.mjs'
import {
  buildMinimalDocxBuffer,
  createAndOpenDocument,
  getLocalDateStamp,
} from '../bridge/windows/doc-creator.mjs'

function makePermissionStore(caps = {}) {
  return {
    isStandingT1Enabled: () => true,
    isTelegramDirectSendEnabled: () => true,
    hasCapability: (k) => Boolean(caps[k]),
  }
}

test('telegram_edit strips repeated "<old> xabari" prefix from newMessage', async () => {
  const editedCalls = []
  const memory = new MemoryStore()
  memory.setLastVerifiedTelegramRecipient({ contact: 'saydirasulov', verified: true })
  const toolRegistry = {
    getSchemas: () => [],
    execute: async (name, args) => {
      if (name === 'telegram_edit_message') {
        editedCalls.push(args)
        return { ok: true, verified: true, data: { edited: true } }
      }
      return { ok: false, verified: false }
    },
  }
  const orch = new AgentOrchestrator({ router: null, memory, toolRegistry, useUzbekPrompt: true })

  const cases = [
    {
      input: "qalaysan xabarini tahrirla qalaysan xabari qalaysiz deb o'zgartir",
      expectedContact: 'saydirasulov',
      expectedOld: 'qalaysan',
      expectedNew: 'qalaysiz',
    },
    {
      input: 'yozgan salom xabarini tahrirla qalaysan deb tahrirla',
      expectedContact: 'saydirasulov',
      expectedOld: 'salom',
      expectedNew: 'qalaysan',
    },
    {
      input: "saydirasulov kontaktidagi qalaysan xabarini qalaysiz deb o'zgartir",
      expectedContact: 'saydirasulov',
      expectedOld: 'qalaysan',
      expectedNew: 'qalaysiz',
    },
    {
      input: 'saydirasulov kontaktidagi salom xabarini tahrirla assalom deb',
      expectedContact: 'saydirasulov',
      expectedOld: 'salom',
      expectedNew: 'assalom',
    },
  ]

  for (const c of cases) {
    editedCalls.length = 0
    memory.setLastVerifiedTelegramRecipient({ contact: 'saydirasulov', verified: true })
    const res = await orch.runTurn({ userText: c.input })
    assert.equal(res.taskState, TASK_STATES.COMPLETED, `failed on: ${c.input}`)
    assert.equal(editedCalls.length, 1, `expected 1 edit call for: ${c.input}`)
    assert.equal(editedCalls[0].contact, c.expectedContact)
    assert.equal(editedCalls[0].oldMessage, c.expectedOld)
    assert.equal(editedCalls[0].newMessage, c.expectedNew, `bad newMessage for: ${c.input}`)
  }
})

test('telegram_delete saves pending clarification so "salom xabarini" executes directly', async () => {
  const deleteCalls = []
  const memory = new MemoryStore()
  memory.setLastVerifiedTelegramRecipient({ contact: 'saydirasulov', verified: true })
  const toolRegistry = {
    getSchemas: () => [],
    execute: async (name, args) => {
      if (name === 'telegram_delete_message') {
        deleteCalls.push(args)
        return { ok: true, verified: true, data: { deleted: true } }
      }
      return { ok: false, verified: false }
    },
  }
  const orch = new AgentOrchestrator({ router: null, memory, toolRegistry, useUzbekPrompt: true })

  const step1 = await orch.runTurn({ userText: "9:16 da yuborilgan xabarni ham o'chir" })
  assert.equal(step1.taskState, TASK_STATES.NEEDS_CLARIFICATION)
  assert.equal(memory.getPendingTelegramClarification()?.reason, 'missing_delete_message')
  assert.equal(memory.getPendingTelegramClarification()?.contact, 'saydirasulov')

  const step2 = await orch.runTurn({ userText: 'salom xabarini' })
  assert.equal(step2.taskState, TASK_STATES.COMPLETED)
  assert.equal(step2.verified, true)
  assert.equal(deleteCalls.length, 1)
  assert.equal(deleteCalls[0].contact, 'saydirasulov')
  assert.equal(deleteCalls[0].message, 'salom')
  assert.equal(memory.getPendingTelegramClarification(), null)
})

test('news_search routing separates live news from Telegram messages', () => {
  const r1 = resolveLanguageTurn({ userText: "eng so'ngi xabarlarni men bilan ulash eng top 3 ta xabarni" })
  assert.equal(r1.intent, 'news_search')

  const r2 = resolveLanguageTurn({ userText: 'telegramdan emas google orqali' })
  assert.equal(r2.intent, 'news_search')

  const r3 = resolveLanguageTurn({ userText: 'bugungi yangiliklar' })
  assert.equal(r3.intent, 'news_search')

  // Real Telegram send must STILL route to telegram_send!
  const tg = resolveLanguageTurn({ userText: 'saydirasulov kontaktiga salom deb yoz' })
  assert.equal(tg.intent, 'telegram_send')
})

test('web_news_search parses RSS safely, enforces host allowlist, and fails honestly offline', async () => {
  assert.equal(isAllowedNewsUrl('https://kun.uz/uz/news/rss'), true)
  assert.equal(isAllowedNewsUrl('https://news.google.com/rss?hl=uz&gl=UZ&ceid=UZ:uz'), true)
  assert.equal(isAllowedNewsUrl('http://kun.uz/uz/news/rss'), false)
  assert.equal(isAllowedNewsUrl('https://127.0.0.1/rss'), false)
  assert.equal(isAllowedNewsUrl('https://evil.example/rss'), false)

  const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <item><title><![CDATA[Birinchi &amp; muhim yangilik]]></title><link>https://kun.uz/1</link><pubDate>Mon, 28 Dec 2026 09:00:00 GMT</pubDate></item>
  <item><title>Ikkinchi yangilik - Kun.uz</title><source>Kun.uz</source><link>https://kun.uz/2</link></item>
  <item><title>Uchinchi yangilik</title><link>https://kun.uz/3</link></item>
  <item><title>To'rtinchi yangilik</title><link>https://kun.uz/4</link></item>
</channel></rss>`

  const parsed = parseRssItems(sampleXml, { limit: 3, defaultSource: 'Kun.uz' })
  assert.equal(parsed.length, 3)
  assert.equal(parsed[0].title, 'Birinchi & muhim yangilik')
  assert.equal(parsed[1].title, 'Ikkinchi yangilik')

  const okRes = await fetchTopNews({
    limit: 3,
    source: 'google',
    fetchFn: async (url) => {
      assert.ok(url.startsWith('https://news.google.com/rss'))
      return { text: sampleXml }
    },
  })
  assert.equal(okRes.ok, true)
  assert.equal(okRes.verified, true)
  assert.equal(okRes.items.length, 3)

  const offlineRes = await fetchTopNews({
    limit: 3,
    fetchFn: async () => { throw new Error('ENOTFOUND') },
  })
  assert.equal(offlineRes.ok, false)
  assert.equal(offlineRes.verified, false)
  assert.equal(offlineRes.code, 'news_unavailable')
})

test('create_and_open_document builds valid OOXML .docx, uses local date, never overwrites, and respects policy', async () => {
  const docx = buildMinimalDocxBuffer('Salom JARVIS')
  // ZIP PK\x03\x04 magic signature
  assert.equal(docx[0], 0x50)
  assert.equal(docx[1], 0x4b)
  assert.equal(docx[2], 0x03)
  assert.equal(docx[3], 0x04)
  const rawStr = docx.toString('latin1')
  assert.ok(rawStr.includes('[Content_Types].xml'))
  assert.ok(rawStr.includes('_rels/.rels'))
  assert.ok(rawStr.includes('word/document.xml'))

  const tempHome = mkdtempSync(join(tmpdir(), 'jarvis-doc-test-'))
  try {
    const fixedDate = new Date(2026, 11, 28, 9, 45, 0) // 2026-12-28 local
    assert.equal(getLocalDateStamp(fixedDate), '2026-12-28')

    const openedPaths = []
    const r1 = await createAndOpenDocument({
      fileName: '',
      docType: 'docx',
      folder: 'desktop',
      home: tempHome,
      now: fixedDate,
      openFileFn: async (p) => {
        openedPaths.push(p)
        return { opened: true }
      },
    })
    assert.equal(r1.ok, true)
    assert.equal(r1.verified, true)
    assert.equal(r1.fileName, '2026-12-28.docx')
    assert.equal(r1.opened, true)
    assert.equal(existsSync(r1.path), true)
    assert.ok(readFileSync(r1.path).length > 200)

    // Second call with same date MUST NOT overwrite — creates "2026-12-28 (2).docx"
    const r2 = await createAndOpenDocument({
      fileName: '',
      docType: 'docx',
      folder: 'desktop',
      home: tempHome,
      now: fixedDate,
      openFileFn: async (p) => {
        openedPaths.push(p)
        return { opened: true }
      },
    })
    assert.equal(r2.ok, true)
    assert.equal(r2.fileName, '2026-12-28 (2).docx')
    assert.equal(openedPaths.length, 2)

    // Secret filename blocked
    const rSecret = await createAndOpenDocument({
      fileName: '.env',
      docType: 'txt',
      folder: 'desktop',
      home: tempHome,
      openFileFn: async () => ({ opened: true }),
    })
    assert.equal(rSecret.ok, false)

    // ToolRegistry respects FILE_CREATE capability while ALLOW_WRITES=false
    const permStore = makePermissionStore({ FILE_CREATE: true })
    const approval = new ApprovalEngine({ permissionStore: permStore })
    const reg = new ToolRegistry({
      workspace: tempHome,
      allowWrites: false,
      approvalEngine: approval,
      permissionStore: permStore,
      webNewsFn: async () => ({
        ok: true,
        verified: true,
        source: 'Kun.uz',
        items: [{ title: 'Test yangilik', source: 'Kun.uz', url: 'https://kun.uz/1' }],
      }),
      createDocFn: async (args) => createAndOpenDocument({
        ...args,
        home: tempHome,
        now: fixedDate,
        openFileFn: async () => ({ opened: true }),
      }),
    })

    const memory = new MemoryStore()
    const orch = new AgentOrchestrator({ router: null, memory, toolRegistry: reg, useUzbekPrompt: true })

    const docTurn = await orch.runTurn({ userText: 'ishchi stolda bugungi sana nomi bilan yangi file och' })
    assert.equal(docTurn.taskState, TASK_STATES.COMPLETED)
    assert.equal(docTurn.verified, true)
    assert.ok(docTurn.text.includes('2026-12-28'))
    assert.equal(docTurn.text.includes('2023-'), false)
    assert.equal(docTurn.text.includes('<foydalanuvchi>'), false)

    const saveFollowup = await orch.runTurn({ userText: 'desktopga saqla' })
    assert.equal(saveFollowup.taskState, TASK_STATES.COMPLETED)
    assert.equal(saveFollowup.verified, true)

    const newsTurn = await orch.runTurn({ userText: "eng so'ngi xabarlarni men bilan ulash eng top 3 ta xabarni" })
    assert.equal(newsTurn.taskState, TASK_STATES.COMPLETED)
    assert.equal(newsTurn.verified, true)
    assert.ok(newsTurn.text.includes('Test yangilik'))
  } finally {
    rmSync(tempHome, { recursive: true, force: true })
  }
})

test('create_document blocked when FILE_CREATE=false and ALLOW_WRITES=false', async () => {
  const permStore = makePermissionStore({ FILE_CREATE: false })
  const approval = new ApprovalEngine({ permissionStore: permStore })
  const reg = new ToolRegistry({
    workspace: tmpdir(),
    allowWrites: false,
    approvalEngine: approval,
    permissionStore: permStore,
    createDocFn: async () => ({ ok: true, verified: true }),
  })
  const res = await reg.execute('create_and_open_document', { docType: 'docx', folder: 'desktop' })
  assert.equal(res.ok, false)
  assert.equal(res.verified, false)
})

test('buildUzbekSystemPrompt injects real local YYYY-MM-DD date', () => {
  const today = getLocalDateStamp()
  const prompt = buildUzbekSystemPrompt({ outputLanguage: 'uz-Latn', allowWrites: false })
  assert.ok(prompt.includes(today))
})

test('normalizeUzbekNewsText converts Kun.uz Turkish diacritics to standard Uzbek Latin', () => {
  assert.equal(
    normalizeUzbekNewsText('Toşkentda 20 yoşli haydovçi tösiqqa urdi — Özbekiston, Şahar, Çorva, Ğalla'),
    'Toshkentda 20 yoshli haydovchi to‘siqqa urdi — O‘zbekiston, Shahar, Chorva, G‘alla',
  )
  const kunXml = '<rss><channel><item><title>Özbekiston va Toşkentda uçraşuv</title><link>https://kun.uz/1</link></item></channel></rss>'
  const parsed = parseRssItems(kunXml, { limit: 1, defaultSource: 'Kun.uz' })
  assert.equal(parsed[0].title, 'O‘zbekiston va Toshkentda uchrashuv')
})

test('doc-creator uses object signature for runWindowsScript', () => {
  const src = readFileSync(new URL('../bridge/windows/doc-creator.mjs', import.meta.url), 'utf8')
  assert.match(src, /runWindowsScript\(\s*\{\s*script,/s)
  assert.match(src, /input:\s*\{\s*path:\s*String\(filePath\)\s*\}/s)
})
