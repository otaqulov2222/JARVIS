import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import {
  extractTelegramPaneEvidenceFromSnapshot,
  verifyTelegramActiveChatMultiSignal,
  TelegramAdapter,
} from '../bridge/windows/telegram-adapter.mjs'

const REAL_QT_AID_NODES = [
  {
    automationId: 'MainWidget.class HistoryView::ChatWidget',
    parentAutomationId: 'MainWidget',
    className: '', // Real Telegram Qt often omits ClassName!
    controlType: 'ControlType.Group',
    isOffscreen: false,
  },
  {
    automationId: 'MainWidget.class HistoryView::ChatWidget.class HistoryView::TopBarWidget',
    parentAutomationId: 'MainWidget.class HistoryView::ChatWidget',
    className: '',
    controlType: 'ControlType.Group',
    isOffscreen: false,
  },
  {
    automationId: 'MainWidget.class HistoryView::ChatWidget.class Ui::ElasticScroll.class HistoryView::ListWidget',
    parentAutomationId: 'MainWidget.class HistoryView::ChatWidget.class Ui::ElasticScroll',
    className: '',
    controlType: 'ControlType.List',
    isOffscreen: false,
  },
  {
    automationId: 'MainWidget.class HistoryView::ChatWidget.class Ui::InputField',
    parentAutomationId: 'MainWidget.class HistoryView::ChatWidget',
    className: '',
    controlType: 'ControlType.Edit',
    isOffscreen: false,
    isPassword: false,
  },
]

test('Phase 2.3.10A — AutomationId ancestry resolves A–H when ClassName is empty & blocks cross-ChatWidget nodes', () => {
  const ev = extractTelegramPaneEvidenceFromSnapshot(REAL_QT_AID_NODES)
  assert.equal(ev.chatWidgetCount, 1)
  assert.equal(ev.topBarInChatWidget, true)
  assert.equal(ev.listInChatWidget, true)
  assert.equal(ev.inputInChatWidget, true)
  assert.equal(ev.searchOverlayActive, false)

  const ok = verifyTelegramActiveChatMultiSignal({
    exeVerified: true,
    pid: 25752,
    hwnd: 3933204,
    windowTitle: '\u200EИзбранное – (37)',
    paneEvidence: ev,
    isSelfChat: true,
  })
  assert.equal(ok.verified, true)
  assert.equal(ok.state, 'completed')
  assert.equal(ok.recipientFound, true)
  for (const [k, v] of Object.entries(ok.signals)) {
    assert.equal(v, true, `Expected signal ${k} to be true`)
  }

  // Controls from a DIFFERENT ChatWidget prefix MUST NOT satisfy D–G!
  const crossNodes = [
    REAL_QT_AID_NODES[0],
    {
      automationId: 'OtherWindow.class HistoryView::ChatWidget.class HistoryView::TopBarWidget',
      parentAutomationId: 'OtherWindow.class HistoryView::ChatWidget',
      className: '',
      controlType: 'ControlType.Group',
      isOffscreen: false,
    },
  ]
  const crossEv = extractTelegramPaneEvidenceFromSnapshot(crossNodes)
  assert.equal(crossEv.chatWidgetCount, 1)
  assert.equal(crossEv.topBarInChatWidget, false, 'Must reject TopBar from a different ChatWidget!')

  // Two visible ChatWidgets -> ambiguous, rejected!
  const twoCw = extractTelegramPaneEvidenceFromSnapshot([
    REAL_QT_AID_NODES[0],
    { ...REAL_QT_AID_NODES[0], automationId: 'Secondary.class HistoryView::ChatWidget' },
  ])
  assert.equal(twoCw.chatWidgetCount, 2)
  assert.equal(twoCw.topBarInChatWidget, false)
})

test('Phase 2.3.10B — Mid-snapshot change rejected cleanly & ordinary contact fails wrong_active_chat', async () => {
  // 1. Mid-snapshot title/PID change -> snapshot_changed
  const tg = new TelegramAdapter({
    appRegistry: {
      discover: async () => [{ id: 'telegram', displayName: 'Telegram Desktop', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }],
      resolve: () => ({ id: 'telegram', displayName: 'Telegram Desktop', exePath: 'C:\\Telegram.exe', riskTier: 'T1' }),
    },
    runner: async () => ({
      ok: true,
      snapshotStable: false,
      pid: 25752,
      postPid: 25752,
      hwnd: 3933204,
      titleBefore: 'Избранное – (37)',
      windowTitle: 'Kozim aka SHERIK',
      structuralNodes: REAL_QT_AID_NODES,
    }),
  })
  const changed = await tg.verifyRecipient({ contact: 'Saved Messages', isSelfChat: true })
  assert.equal(changed.verified, false)
  assert.equal(changed.code, 'snapshot_changed')

  // 2. Ordinary contact -> wrong_active_chat
  const other = verifyTelegramActiveChatMultiSignal({
    exeVerified: true,
    pid: 25752,
    hwnd: 3933204,
    windowTitle: 'Kozim aka SHERIK',
    paneEvidence: extractTelegramPaneEvidenceFromSnapshot(REAL_QT_AID_NODES),
    isSelfChat: true,
  })
  assert.equal(other.verified, false)
  assert.equal(other.code, 'wrong_active_chat')

  // 3. Privacy check: inspect-telegram-structure.mjs NEVER reads .Name or .Value!
  const src = readFileSync(join(process.cwd(), 'scripts', 'inspect-telegram-structure.mjs'), 'utf8')
  assert.equal(/\.Current\.Name|\$c\.Name|\$c\.Value|ValuePattern\)\.Current\.Value/i.test(src), false, 'Structural inspector MUST NEVER read Name or Value!')
  assert.ok(src.includes('parentAutomationId'))
  assert.ok(src.includes('zero_name_zero_value_structural_only'))
})
