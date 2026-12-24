import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { InstalledAppRegistry, defaultAppRegistry } from '../bridge/windows/app-registry.mjs'
import { resolveLanguageTurn } from '../bridge/language/language-router.mjs'
import { SpeechService } from '../bridge/speech/speech-service.mjs'
import { loadLanguageConfig } from '../bridge/language/language-profile.mjs'

test('Phase 2.2.7: InstalledAppRegistry filters uninstallers, rejects non-C: paths, and blocks arbitrary executables', async () => {
  const reg = new InstalledAppRegistry({
    runner: async () => ({
      count: 4,
      items: [
        { displayName: 'Telegram', exePath: 'C:\\Users\\VAKSINA\\AppData\\Roaming\\Telegram Desktop\\Telegram.exe', installSource: 'StartMenu' },
        { displayName: 'Деинсталлировать Telegram', exePath: 'C:\\Users\\VAKSINA\\AppData\\Roaming\\Telegram Desktop\\unins000.exe', installSource: 'StartMenu' },
        { displayName: 'ForeignApp', exePath: 'D:\\Apps\\foreign.exe', installSource: 'StartMenu' },
        { displayName: 'Cursor', exePath: 'C:\\Users\\VAKSINA\\AppData\\Local\\Programs\\cursor\\Cursor.exe', installSource: 'StartMenu' },
      ],
    }),
  })
  const list = await reg.discover({ force: true })
  assert.ok(list.some((a) => a.id === 'telegram'))
  assert.ok(list.some((a) => a.id === 'cursor'))
  assert.equal(list.some((a) => /unins/i.test(a.exePath)), false)
  assert.equal(list.some((a) => /^D:\\|^E:\\/i.test(a.exePath)), false)
  assert.equal(reg.resolve('tg')?.id, 'telegram')
  assert.equal(reg.resolve('телеграм')?.id, 'telegram')
  await assert.rejects(() => reg.launch('C:\\evil\\arbitrary.exe'), /topilmadi|ro‘yxatdan/)
})

test('Phase 2.2.7: Live Windows discovery finds Telegram, Antigravity, Cursor, Chrome, Edge strictly on C:', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('Windows only')
    return
  }
  const apps = await defaultAppRegistry.discover({ force: true })
  assert.ok(apps.length >= 5, `Expected >= 5 apps, got ${apps.length}`)
  for (const a of apps) {
    assert.match(a.exePath, /^C:\\/i, `Non-C: path discovered: ${a.exePath}`)
  }
  for (const id of ['telegram', 'antigravity', 'cursor', 'chrome', 'edge', 'notepad']) {
    const found = defaultAppRegistry.resolve(id)
    assert.ok(found, `Expected installed app "${id}" to be discovered`)
  }
  console.log('[LIVE APP REGISTRY]', JSON.stringify({
    total: apps.length,
    keyApps: ['telegram', 'antigravity', 'cursor', 'chrome', 'edge', 'excel', 'word', 'powershell']
      .map((k) => {
        const a = defaultAppRegistry.resolve(k)
        return a ? { id: a.id, name: a.displayName, exe: a.exePath, tier: a.riskTier } : { id: k, missing: true }
      }),
  }))
})

test('Phase 2.2.7: Uzbek greeting & target command routing handles ASR variants without mutating rawTranscript', () => {
  const cases = [
    { text: 'Salom JARVIS.', intent: 'greeting', entity: 'JARVIS' },
    { text: 'Assalomu alaykum, JARVIS.', intent: 'greeting', entity: 'JARVIS' },
    { text: 'Salom jari yuzmi', intent: 'greeting', entity: 'JARVIS' },
    { text: 'Telegramni och.', intent: 'open_resource', entity: 'Telegram', app: 'Telegram' },
    { text: 'Antigravity dasturini och.', intent: 'open_resource', entity: 'Antigravity', app: 'Antigravity' },
    { text: 'Chrome brauzerini och.', intent: 'open_resource', entity: 'Chrome', app: 'Chrome' },
    { text: 'Kompyuterimning xotirasini tekshir.', intent: 'system_inspect' },
  ]
  for (const c of cases) {
    const out = resolveLanguageTurn({ userText: c.text, preferredLanguage: 'uz-Latn' })
    assert.equal(out.rawTranscript, c.text)
    assert.equal(out.intent, c.intent, `Wrong intent for "${c.text}": got=${out.intent}`)
    if (c.entity) {
      assert.ok(out.resolvedEntities.some((e) => e.canonical === c.entity), `Missing entity ${c.entity} in "${c.text}"`)
    }
    if (c.app) {
      assert.equal(out.extractedParameters.app, c.app)
    }
  }
  const cursorTurn = resolveLanguageTurn({ userText: 'Cursor orqali mana shu promptni yubor.', preferredLanguage: 'uz-Latn' })
  assert.ok(cursorTurn.resolvedEntities.some((e) => e.canonical === 'Cursor'))
  assert.equal(cursorTurn.extractedParameters.app, 'Cursor')
})

test('Phase 2.2.7: manualStopLatch, sessionGen token, and TTS provider selector invariants hold', () => {
  const vsc = readFileSync(join(process.cwd(), 'src', 'lib', 'voice-session-controller.ts'), 'utf8')
  assert.match(vsc, /private manualStopLatch = true/)
  assert.match(vsc, /private sessionGen = 0/)
  assert.match(vsc, /this\.manualStopLatch = true/)
  assert.match(vsc, /if \(aborted\(\)\)\s*\{\s*releaseMic\(\)/)
  assert.match(vsc, /expectedGen !== this\.sessionGen/)

  const diag = readFileSync(join(process.cwd(), 'src', 'ui', 'Diagnostics.tsx'), 'utf8')
  assert.match(diag, /manual OFF latch/)
  assert.match(diag, /faol treklar/)

  const svc = new SpeechService({ languageConfig: loadLanguageConfig({}), preferredTtsProvider: 'gapiring-edge-v2', ttsFallbackToLocal: true })
  const st = svc.getStatus()
  assert.equal(st.tts.preferredProvider, 'gapiring-edge-v2')
  assert.equal(st.tts.fallbackToLocalUzbek, true)
})
