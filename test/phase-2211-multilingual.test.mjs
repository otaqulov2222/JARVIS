import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { join } from 'node:path'
import { loadLanguageConfig, toPublicLanguageConfig } from '../bridge/language/language-profile.mjs'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { ModelRouter } from '../bridge/ai/model-router.mjs'
import { ProviderHealthMonitor } from '../bridge/ai/provider-health.mjs'
import { UsageMonitor } from '../bridge/ai/usage-monitor.mjs'
import { ProviderRegistry } from '../bridge/ai/provider-registry.mjs'
import { ERROR_CODES, ProviderError } from '../bridge/ai/errors.mjs'
import { ToolRegistry } from '../bridge/ai/tool-registry.mjs'
import { ApprovalEngine } from '../bridge/ai/approval-engine.mjs'

const ROOT = process.cwd()

test('Phase 2.2.11: separates uiLanguage from inputLanguage=auto (never forces Uzbek ASR)', () => {
  const cfg = loadLanguageConfig({})
  assert.equal(cfg.uiLanguage, 'uz-Latn')
  assert.equal(cfg.inputLanguage, 'auto')
  assert.equal(cfg.stt.forceLanguage, null)
  const pub = toPublicLanguageConfig(cfg)
  assert.equal(pub.uiLanguage, 'uz-Latn')
  assert.equal(pub.inputLanguage, 'auto')

  const voiceTs = readFileSync(join(ROOT, 'src', 'lib', 'voice.ts'), 'utf8')
  assert.match(voiceTs, /'x-jarvis-lang':\s*'auto'/)

  const workerPy = readFileSync(join(ROOT, 'bridge', 'speech', 'whisper_worker.py'), 'utf8')
  assert.match(workerPy, /gen_kwargs\["forced_decoder_ids"\] = None/)
  assert.match(workerPy, /gen_kwargs\["language"\] = None/)
  assert.match(workerPy, /extract_detected_language/)
  assert.match(workerPy, /resolve_model_label/)

  const serverMjs = readFileSync(join(ROOT, 'bridge', 'server.mjs'), 'utf8')
  assert.match(serverMjs, /\['uz', 'ru', 'en', 'auto'\]/)
})

test('Phase 2.2.11: resolveLanguageTurn mirrors Russian, English, Uzbek in auto mode', () => {
  const ru = resolveLanguageTurn({
    userText: 'Привет, проверь память компьютера',
    preferredLanguage: 'auto',
    detectedSpeechLanguage: 'ru',
  })
  assert.equal(ru.outputLanguage, 'ru')
  assert.equal(ru.rawTranscript, 'Привет, проверь память компьютера')

  const en = resolveLanguageTurn({
    userText: 'Open Chrome browser please',
    preferredLanguage: 'auto',
    detectedSpeechLanguage: 'en',
  })
  assert.equal(en.outputLanguage, 'en')

  const uz = resolveLanguageTurn({
    userText: "Telegramni och va Chrome'ni ko'rsat",
    preferredLanguage: 'auto',
  })
  assert.equal(uz.outputLanguage, 'uz-Latn')
  assert.equal(uz.detection.mixed, true)

  // Live screenshot regressions: even when preferredLanguage defaults to 'uz-Latn',
  // pure English and pure Russian turns MUST auto-respond in matching EN/RU!
  const hiEn = resolveLanguageTurn({ userText: 'hi Jarvis', preferredLanguage: 'uz-Latn' })
  assert.equal(hiEn.outputLanguage, 'en')
  assert.equal(hiEn.intent, 'greeting')
  const whatEn = resolveLanguageTurn({ userText: 'what are doing', preferredLanguage: 'uz-Latn' })
  assert.equal(whatEn.outputLanguage, 'en')
  const speakEn = resolveLanguageTurn({ userText: 'speak', preferredLanguage: 'uz-Latn' })
  assert.equal(speakEn.outputLanguage, 'en')
  const ruDef = resolveLanguageTurn({ userText: 'Привет, как дела?', preferredLanguage: 'uz-Latn' })
  assert.equal(ruDef.outputLanguage, 'ru')
  // Mixed Uzbek + English tech stays Uzbek!
  const uzMixed = resolveLanguageTurn({ userText: "Chrome'ni och", preferredLanguage: 'uz-Latn' })
  assert.equal(uzMixed.outputLanguage, 'uz-Latn')
})

test('Phase 2.2.11: cancelled requests NEVER poison provider health or trip circuit breakers', async () => {
  const registry = new ProviderRegistry([
    {
      id: 'openrouter',
      chat: async () => {
        throw new ProviderError({
          code: ERROR_CODES.CANCELLED,
          message: 'openrouter: request cancelled.',
          provider: 'openrouter',
          retryable: false,
          failoverAllowed: false,
        })
      },
    },
  ])
  const health = new ProviderHealthMonitor({ failureThreshold: 1, cooldownMs: 60_000 })
  const usage = new UsageMonitor()
  const router = new ModelRouter({
    config: {
      selectedProvider: 'openrouter',
      costPolicy: { freeOnly: true, allowPaidModels: false, autoTopUp: false },
      routing: { priority: ['openrouter'], maxRetries: 0, retryBaseDelayMs: 10, timeoutMs: 5000 },
      providers: {
        openrouter: {
          id: 'openrouter',
          label: 'OpenRouter',
          kind: 'cloud',
          enabled: true,
          hasCredentials: true,
          model: 'openrouter/free',
          maxRpm: 60,
          maxDailyRequests: 1000,
        },
      },
    },
    registry,
    healthMonitor: health,
    usageMonitor: usage,
  })

  await assert.rejects(
    () => router.chat({ messages: [{ role: 'user', content: 'salom' }] }),
    (err) => err.code === ERROR_CODES.CANCELLED,
  )
  const snap = health.snapshot('openrouter')
  assert.equal(snap.circuit, 'closed')
  assert.equal(snap.consecutiveFailures, 0)
  assert.equal(snap.lastErrorCode, null)
})

test('Phase 2.2.11: win_focus_window uses T1_STANDING for verified T1 apps, explicit approval for unknown windows', async () => {
  const asked = []
  const approval = new ApprovalEngine({
    standingT1Apps: true,
    onRequest: (req) => {
      asked.push(req)
      approval.decide(req.id, false)
    },
  })
  const fakeAppRegistry = {
    discover: async () => [
      { id: 'telegram', displayName: 'Telegram', riskTier: 'T1', windowMatch: ['Telegram'], aliases: ['telegram'] },
      { id: 'powershell', displayName: 'Windows PowerShell', riskTier: 'T3', windowMatch: ['PowerShell'], aliases: ['powershell'] },
    ],
    launch: async () => ({ ok: true }),
  }
  const tools = new ToolRegistry({
    workspace: ROOT,
    allowWrites: false,
    approvalEngine: approval,
    appRegistry: fakeAppRegistry,
  })
  const focusTool = tools.tools.get('win_focus_window')
  assert.ok(focusTool?.resolvePolicy)

  const t1Policy = await focusTool.resolvePolicy({ title: 'Telegram Desktop' })
  assert.deepEqual(t1Policy, { risk: 'low', policyTier: 'T1_STANDING' })

  const psPolicy = await focusTool.resolvePolicy({ title: 'Windows PowerShell' })
  assert.deepEqual(psPolicy, { risk: 'medium', policyTier: 'FOCUS_UNKNOWN' })

  const unknownPolicy = await focusTool.resolvePolicy({ title: 'Unknown Bank Dialog' })
  assert.deepEqual(unknownPolicy, { risk: 'medium', policyTier: 'FOCUS_UNKNOWN' })
})
