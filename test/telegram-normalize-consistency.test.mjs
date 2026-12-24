import assert from 'node:assert/strict'
import test from 'node:test'

import {
  normalizeTelegramChatTitle,
  isSelfChatRecipient,
  TelegramAdapter,
} from '../bridge/windows/telegram-adapter.mjs'
import { runWindowsScript } from '../bridge/windows/native-runner.mjs'

const CASES = [
  ['Избранное – (25)', 'избранное', true],
  ['Избранное - (40)', 'избранное', true],
  ['Избранное', 'избранное', true],
  ['\u200EИзбранное – (25)', 'избранное', true],
  ['\u200FИзбранное - (40)', 'избранное', true],
  ["Ko'zim aka SHERIK – (40)", "ko'zim aka sherik", false],
  ['Saved Messages – (3)', 'saved messages', true],
  ['Saqlangan xabarlar - (1)', 'saqlangan xabarlar', true],
  // Negative non-matches (must NOT match Saved Messages!)
  ['Избранное 2', 'избранное 2', false],
  ['Избранное - группа', 'избранное - группа', false],
]

const REAL_QT_NODES = [
  { automationId: 'MainWidget.class HistoryView::ChatWidget', parentAutomationId: 'MainWidget', className: '', controlType: 'ControlType.Group', isOffscreen: false },
  { automationId: 'MainWidget.class HistoryView::ChatWidget.class HistoryView::TopBarWidget', parentAutomationId: 'MainWidget.class HistoryView::ChatWidget', className: '', controlType: 'ControlType.Group', isOffscreen: false },
  { automationId: 'MainWidget.class HistoryView::ChatWidget.class Ui::ElasticScroll.class HistoryView::ListWidget', parentAutomationId: 'MainWidget.class HistoryView::ChatWidget.class Ui::ElasticScroll', className: '', controlType: 'ControlType.List', isOffscreen: false },
  { automationId: 'MainWidget.class HistoryView::ChatWidget.class Ui::InputField', parentAutomationId: 'MainWidget.class HistoryView::ChatWidget', className: '', controlType: 'ControlType.Edit', isOffscreen: false, isPassword: false },
]

test('normalizeTelegramChatTitle — exact parity across Node.js AND live Windows PowerShell 5.1 send-path helper', async () => {
  for (const [input, expected, shouldBeSelf] of CASES) {
    assert.equal(normalizeTelegramChatTitle(input), expected, `JS failed for: ${input}`)
    assert.equal(isSelfChatRecipient(normalizeTelegramChatTitle(input)), shouldBeSelf, `Self-chat check failed for: ${input}`)
  }

  if (process.platform === 'win32') {
    const psOut = await runWindowsScript({
      input: { items: CASES.map(([raw]) => raw) },
      script: String.raw`
        function Normalize-TgTitle([string]$raw) {
          if (-not $raw) { return "" }
          $s = $raw.Normalize([System.Text.NormalizationForm]::FormC)
          $s = [regex]::Replace($s, "[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]", "")
          $s = [regex]::Replace($s, "\s*(?:[-\u2013\u2014]\s*)?\(\s*\d+\s*\)\s*$", "")
          $s = [regex]::Replace($s, "\s+", " ").Trim().ToLowerInvariant()
          return $s
        }
        $out = @()
        foreach ($it in $Params.items) { $out += (Normalize-TgTitle ([string]$it)) }
        @{ results = $out } | ConvertTo-Json -Compress
      `,
    })
    assert.deepEqual(psOut.results, CASES.map(([, exp]) => exp), 'PowerShell Normalize-TgTitle MUST match JS normalizeTelegramChatTitle identically!')
  }
})

test('snapshot_changed — ignores unread counter tick (25 -> 26), still rejects real chat switch & PID change', async () => {
  const makeAdapter = (snap) =>
    new TelegramAdapter({
      appRegistry: {
        discover: async () => [{ id: 'telegram', displayName: 'Telegram Desktop', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }],
        resolve: () => ({ id: 'telegram', displayName: 'Telegram Desktop', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }),
      },
      runner: async () => snap,
    })

  // 1. Unread counter changed (25 -> 26) during UIA scan -> STILL SAME CHAT, MUST PASS!
  const unreadTick = await makeAdapter({
    ok: true,
    handleStable: true,
    pid: 25752,
    postPid: 25752,
    hwnd: 3933204,
    titleBefore: '\u200EИзбранное – (25)',
    windowTitle: '\u200EИзбранное – (26)',
    structuralNodes: REAL_QT_NODES,
  }).verifyRecipient({ contact: 'Saved Messages', isSelfChat: true })
  assert.equal(unreadTick.verified, true)
  assert.equal(unreadTick.state, 'completed')
  assert.equal(unreadTick.normalizedWindowTitle, 'избранное')
  assert.equal(unreadTick.unreadCountChanged, true)

  // 2. Actual chat identity changed during scan -> MUST REJECT with snapshot_changed!
  const switched = await makeAdapter({
    ok: true,
    handleStable: true,
    pid: 25752,
    postPid: 25752,
    hwnd: 3933204,
    titleBefore: 'Избранное – (25)',
    windowTitle: "Ko'zim aka SHERIK – (40)",
    structuralNodes: REAL_QT_NODES,
  }).verifyRecipient({ contact: 'Saved Messages', isSelfChat: true })
  assert.equal(switched.verified, false)
  assert.equal(switched.code, 'snapshot_changed')

  // 3. PID changed during scan -> MUST REJECT with snapshot_changed!
  const pidChanged = await makeAdapter({
    ok: true,
    handleStable: false,
    pid: 25752,
    postPid: 99999,
    hwnd: 3933204,
    titleBefore: 'Избранное – (25)',
    windowTitle: 'Избранное – (25)',
    structuralNodes: REAL_QT_NODES,
  }).verifyRecipient({ contact: 'Saved Messages', isSelfChat: true })
  assert.equal(pidChanged.verified, false)
  assert.equal(pidChanged.code, 'snapshot_changed')
})
