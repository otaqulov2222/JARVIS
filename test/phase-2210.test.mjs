import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { rmSync } from 'node:fs'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { ScopedPermissionStore, TelegramAdapter, validateTelegramMessageRequest } from '../bridge/windows/telegram-adapter.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { InstalledAppRegistry } from '../bridge/windows/app-registry.mjs'
import { AgentOrchestrator } from '../bridge/ai/orchestrator.mjs'
import { MemoryStore } from '../bridge/ai/memory.mjs'

function makeFakeAppRegistry() {
  return new InstalledAppRegistry({
    fileExistsFn: () => true,
    runner: async ({ input }) => {
      if (input?.exePath) {
        return {
          action: 'focused_existing',
          alreadyRunning: true,
          launched: false,
          processSeen: true,
          windowVisible: true,
          pid: 27680,
          processName: 'Telegram',
          windowTitle: 'Telegram',
          hwnd: 526064,
          desktopMatchesInput: true,
          verified: true,
        }
      }
      return {
        count: 1,
        items: [
          {
            displayName: 'Telegram Desktop',
            exePath: 'C:\\Users\\test\\AppData\\Roaming\\Telegram Desktop\\Telegram.exe',
            installSource: 'StartMenu',
          },
        ],
      }
    },
  })
}

describe('Phase 2.2.10 — Uzbek Telegram Intent & Slot Extraction', () => {
  it('extracts telegram_send, contact, and message in Uzbek Latin & Cyrillic', () => {
    const r1 = resolveLanguageTurn({ userText: 'Telegramdan Akmalga salom deb yoz.' })
    assert.equal(r1.intent, 'telegram_send')
    assert.equal(r1.extractedParameters.contact, 'Akmal')
    assert.equal(r1.extractedParameters.message, 'salom')
    assert.equal(r1.ambiguityStatus, 'clear')

    const r2 = resolveLanguageTurn({ userText: 'Telegramni och va Akmalga salom deb yoz.' })
    assert.equal(r2.intent, 'telegram_send')
    assert.equal(r2.extractedParameters.contact, 'Akmal')
    assert.equal(r2.extractedParameters.message, 'salom')

    const r3 = resolveLanguageTurn({ userText: 'Телеграмдан Акмалга салом деб ёз.' })
    assert.equal(r3.intent, 'telegram_send')
    assert.equal(r3.extractedParameters.contact, 'Акмал')
    assert.equal(r3.extractedParameters.message, 'салом')
  })

  it('resolves Saved Messages / self-chat and extracts exact colon-delimited message without false contact pollution', () => {
    const exactCmd =
      "Telegramni och, Saved Messages bo'limiga quyidagi xabarni yubor: JARVIS test: Telegram orqali xabar yuborish funksiyasi ishlayapti."
    const r = resolveLanguageTurn({ userText: exactCmd })
    assert.equal(r.intent, 'telegram_send')
    assert.equal(r.extractedParameters.isSelfChat, true)
    assert.equal(r.extractedParameters.recipientType, 'self')
    assert.equal(r.extractedParameters.contact, 'Saved Messages')
    assert.equal(
      r.extractedParameters.message,
      'JARVIS test: Telegram orqali xabar yuborish funksiyasi ishlayapti.',
    )
    assert.equal(r.ambiguityStatus, 'clear')
    assert.equal(r.clarificationQuestion, null)

    const saq = resolveLanguageTurn({ userText: 'Saqlangan xabarlarga quyidagi xabarni yubor: Salom dunyo' })
    assert.equal(saq.intent, 'telegram_send')
    assert.equal(saq.extractedParameters.isSelfChat, true)
    assert.equal(saq.extractedParameters.message, 'Salom dunyo')

    const self1 = resolveLanguageTurn({ userText: "Telegramdan o'zimga xabar yubor: Ertaga uchrashuv bor" })
    assert.equal(self1.intent, 'telegram_send')
    assert.equal(self1.extractedParameters.isSelfChat, true)
    assert.equal(self1.extractedParameters.message, 'Ertaga uchrashuv bor')

    const self2 = resolveLanguageTurn({ userText: "O'zimning xabarlarimga yoz: Test 123" })
    assert.equal(self2.intent, 'telegram_send')
    assert.equal(self2.extractedParameters.isSelfChat, true)
    assert.equal(self2.extractedParameters.message, 'Test 123')

    const val = validateTelegramMessageRequest({
      contact: 'Saved Messages',
      message: 'JARVIS test: Telegram orqali xabar yuborish funksiyasi ishlayapti.',
      isSelfChat: true,
    })
    assert.equal(val.ok, true)
    assert.equal(val.recipientType, 'self')
    assert.equal(val.matchType, 'self_chat')
  })

  it('flags missing recipient, missing message, and blocks bulk/group requests', () => {
    const noRec = resolveLanguageTurn({ userText: 'Telegramdan xabar yoz.' })
    assert.equal(noRec.intent, 'telegram_send')
    assert.equal(noRec.ambiguityStatus, 'missing_recipient')

    const noMsg = resolveLanguageTurn({ userText: 'Telegramdan Akmalga xabar yoz.' })
    assert.equal(noMsg.intent, 'telegram_send')
    assert.equal(noMsg.ambiguityStatus, 'missing_message')

    const bulk = resolveLanguageTurn({ userText: 'Telegramdan hammaga salom deb yoz.' })
    assert.equal(bulk.intent, 'telegram_send')
    assert.equal(bulk.ambiguityStatus, 'bulk_blocked')
  })
})

describe('Phase 2.2.10 — Scoped TELEGRAM_DIRECT_SEND Permission & Adapter Safety', () => {
  it('disambiguates contacts and blocks bulk/ambiguous/empty sends', () => {
    assert.equal(validateTelegramMessageRequest({ contact: 'Akmal', message: 'salom', candidates: ['Akmal', 'Akmal Karimov'] }).matchType, 'exact')
    assert.equal(validateTelegramMessageRequest({ contact: 'Ak', message: 'salom', candidates: ['Akmal', 'Akbar'] }).code, 'ambiguous_contact')
    assert.equal(validateTelegramMessageRequest({ contact: 'Unknown', message: 'salom', candidates: ['Akmal'] }).code, 'contact_not_found')
    assert.equal(validateTelegramMessageRequest({ contact: 'Work Group', message: 'salom' }).code, 'bulk_or_group_blocked')
    assert.equal(validateTelegramMessageRequest({ contact: 'Akmal', message: '' }).code, 'missing_message')
  })

  it('honours opt-in revocable TELEGRAM_DIRECT_SEND without enabling global ALLOW_WRITES', async () => {
    const permPath = join(tmpdir(), `jarvis-perm-test-${Date.now()}.json`)
    try {
      const store = new ScopedPermissionStore({ filePath: permPath, env: {} })
      assert.equal(store.isTelegramDirectSendEnabled(), false)

      let prompts = 0
      const approval = new ApprovalEngine({
        permissionStore: store,
        onRequest: (rec) => {
          prompts++
          approval.decide(rec.id, false, 'denied by test')
        },
      })
      const appReg = makeFakeAppRegistry()
      const tgAdapter = new TelegramAdapter({
        appRegistry: appReg,
        runner: async () => ({
          ok: true,
          stage: 'recipient_verified',
          state: 'completed',
          verified: false,
          recipientMatchedInUia: true,
          pid: 27680,
          hwnd: 526064,
        }),
      })
      const tools = new ToolRegistry({
        workspace: tmpdir(),
        roots: [tmpdir()],
        allowWrites: false,
        approvalEngine: approval,
        appRegistry: appReg,
        telegramAdapter: tgAdapter,
      })

      // Default OFF: prompts explicitly!
      const denied = await tools.execute('telegram_send_message', { contact: 'Akmal', message: 'salom' })
      assert.equal(denied.ok, false)
      assert.equal(prompts, 1)

      // Opt-in ON: runs with ZERO prompts even while ALLOW_WRITES=false!
      store.setTelegramDirectSend(true)
      const allowed = await tools.execute('telegram_send_message', { contact: 'Akmal', message: 'salom' })
      assert.equal(allowed.ok, true)
      assert.equal(allowed.decision, 'telegram_direct_send_approved')
      assert.equal(allowed.verified, false, 'must NOT claim verified delivery without sent-bubble observation')
      assert.equal(prompts, 1, 'no extra prompt while TELEGRAM_DIRECT_SEND is enabled')

      // Global ALLOW_WRITES=false MUST still block high-risk write tools!
      const mouseBlocked = await tools.execute('win_mouse_action', {
        action: 'left_click',
        x: 5,
        y: 5,
        targetWindowTitle: 'Telegram',
      })
      assert.equal(mouseBlocked.ok, false)
      assert.equal(mouseBlocked.decision, 'blocked_read_only')

      // Revoke immediately restores explicit confirmation!
      store.setTelegramDirectSend(false)
      const revoked = await tools.execute('telegram_send_message', { contact: 'Akmal', message: 'salom' })
      assert.equal(revoked.ok, false)
      assert.equal(prompts, 2)
    } finally {
      try { rmSync(permPath, { force: true }) } catch {}
    }
  })
})

describe('Phase 2.2.10 — Fast Deterministic Local Routing', () => {
  it('routes greeting, app launch, system_info, and bulk block locally with ZERO LLM calls', async () => {
    let llmCalls = 0
    const fakeRouter = {
      chat: async () => {
        llmCalls++
        return { text: 'LLM fallback answer', provider: 'mock', model: 'mock', toolCalls: [], usage: {} }
      },
    }
    const appReg = makeFakeAppRegistry()
    const approval = new ApprovalEngine()
    const tools = new ToolRegistry({
      workspace: tmpdir(),
      roots: [tmpdir()],
      allowWrites: false,
      approvalEngine: approval,
      appRegistry: appReg,
    })
    const orch = new AgentOrchestrator({
      router: fakeRouter,
      memory: new MemoryStore(),
      toolRegistry: tools,
      useUzbekPrompt: true,
      fastLocalRouting: true,
    })

    const g = await orch.runTurn({ userText: 'Salom JARVIS.' })
    assert.equal(g.routingMode, 'deterministic_fast')
    assert.equal(llmCalls, 0)
    assert.match(g.text, /Salom/i)

    const app = await orch.runTurn({ userText: 'Telegramni och.' })
    assert.equal(app.routingMode, 'deterministic_fast')
    assert.deepEqual(app.tools, ['open_approved_app'])
    assert.equal(llmCalls, 0)
    assert.match(app.text, /Telegram/i)

    const mem = await orch.runTurn({ userText: 'Kompyuterimning xotirasini tekshir.' })
    assert.equal(mem.routingMode, 'deterministic_fast')
    assert.deepEqual(mem.tools, ['system_info'])
    assert.equal(llmCalls, 0)
    assert.match(mem.text, /Xotira:/i)

    const bulk = await orch.runTurn({ userText: 'Telegramdan hammaga salom deb yoz.' })
    assert.equal(bulk.routingMode, 'deterministic_fast')
    assert.equal(llmCalls, 0)
    assert.match(bulk.text, /ommaviy/i)

    // Complex conversation still routes to LLM cleanly.
    const complex = await orch.runTurn({ userText: 'Menga kvant fizikasi haqida qisqacha tushuntirib ber.' })
    assert.equal(complex.routingMode, 'llm')
    assert.equal(llmCalls, 1)
  })
})
