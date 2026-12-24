import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import {
  inspectCodePoints,
  normalizeChatLabel,
  verifyTelegramActiveChatMultiSignal,
  verifyTelegramRecipientFromUia,
} from '../bridge/windows/telegram-adapter.mjs'

const FULL_PANE = {
  chatWidgetCount: 1,
  topBarInChatWidget: true,
  listInChatWidget: true,
  inputInChatWidget: true,
  searchOverlayActive: false,
}

test('Phase 2.3.9A — Explicit bidi control normalization + code-point inspection (never silently strips unknown chars)', () => {
  const withBidi = '\u200EИзбранное – (37)'
  assert.equal(normalizeChatLabel(withBidi), 'избранное')
  assert.equal(inspectCodePoints(withBidi, 2)[0], 'U+200E')
  assert.equal(inspectCodePoints(withBidi, 2)[1], 'U+0418')

  // Unknown literal '?' MUST NOT be silently stripped!
  assert.notEqual(normalizeChatLabel('?Избранное – (37)'), 'избранное')
  assert.equal(normalizeChatLabel('Избранное – (37)'), 'избранное')
  assert.equal(normalizeChatLabel('Saved Messages (4)'), 'saved messages')
  assert.equal(normalizeChatLabel('Saqlangan xabarlar - (1)'), 'saqlangan xabarlar')
})

test('Phase 2.3.9B — Multi-signal active chat verification (all 8 signals A–H + switch-chat negative control)', () => {
  // 1. Saved Messages open with all 8 signals -> PASS
  const sm = verifyTelegramActiveChatMultiSignal({
    exeVerified: true,
    pid: 31840,
    hwnd: 3605588,
    windowTitle: '\u200EИзбранное – (37)',
    paneEvidence: FULL_PANE,
    isSelfChat: true,
  })
  assert.equal(sm.ok, true)
  assert.equal(sm.verified, true)
  assert.equal(sm.state, 'completed')
  assert.equal(sm.recipientFound, true)
  assert.equal(sm.signals.A_exeAndPidVerified, true)
  assert.equal(sm.signals.B_hwndBound, true)
  assert.equal(sm.signals.C_nativeTitleExactMatch, true)
  assert.equal(sm.signals.D_singleChatWidget, true)
  assert.equal(sm.signals.E_topBarInChatWidget, true)
  assert.equal(sm.signals.F_listInChatWidget, true)
  assert.equal(sm.signals.G_inputInChatWidget, true)
  assert.equal(sm.signals.H_noSearchOverlay, true)

  // 2. Switch to ordinary contact -> FAIL (wrong_active_chat)
  const other = verifyTelegramActiveChatMultiSignal({
    exeVerified: true,
    pid: 31840,
    hwnd: 3605588,
    windowTitle: 'Kozim aka SHERIK',
    paneEvidence: FULL_PANE,
    isSelfChat: true,
  })
  assert.equal(other.verified, false)
  assert.equal(other.state, 'failed')
  assert.equal(other.code, 'wrong_active_chat')

  // 3. Switch back to Saved Messages -> PASS
  const back = verifyTelegramActiveChatMultiSignal({
    exeVerified: true,
    pid: 31840,
    hwnd: 3605588,
    windowTitle: 'Избранное - (38)',
    paneEvidence: FULL_PANE,
    isSelfChat: true,
  })
  assert.equal(back.verified, true)
  assert.equal(back.state, 'completed')

  // 4. Title matches but missing active InputField -> FAIL
  const missingPane = verifyTelegramActiveChatMultiSignal({
    exeVerified: true,
    pid: 31840,
    hwnd: 3605588,
    windowTitle: 'Избранное - (37)',
    paneEvidence: { ...FULL_PANE, inputInChatWidget: false },
    isSelfChat: true,
  })
  assert.equal(missingPane.verified, false)
  assert.equal(missingPane.code, 'missing_active_chat_pane')

  // 5. Two ChatWidgets -> FAIL (ambiguous_chat_pane)
  const ambPane = verifyTelegramActiveChatMultiSignal({
    exeVerified: true,
    pid: 31840,
    hwnd: 3605588,
    windowTitle: 'Избранное - (37)',
    paneEvidence: { ...FULL_PANE, chatWidgetCount: 2 },
    isSelfChat: true,
  })
  assert.equal(ambPane.verified, false)
  assert.equal(ambPane.code, 'ambiguous_chat_pane')

  // 6. Active search overlay -> FAIL (search_overlay_active)
  const search = verifyTelegramActiveChatMultiSignal({
    exeVerified: true,
    pid: 31840,
    hwnd: 3605588,
    windowTitle: 'Избранное - (37)',
    paneEvidence: { ...FULL_PANE, searchOverlayActive: true },
    isSelfChat: true,
  })
  assert.equal(search.verified, false)
  assert.equal(search.code, 'search_overlay_active')

  // 7. Invalid PID/HWND -> FAIL
  const badPid = verifyTelegramActiveChatMultiSignal({
    exeVerified: false,
    pid: 0,
    hwnd: 0,
    windowTitle: 'Избранное - (37)',
    paneEvidence: FULL_PANE,
    isSelfChat: true,
  })
  assert.equal(badPid.verified, false)
  assert.equal(badPid.code, 'target_pid_mismatch')
})

test('Phase 2.3.9C — TopBarWidget buttons (Поиск сообщений, Меню чата, Информация, Назад) excluded & audit dumper is privacy-safe', () => {
  const res = verifyTelegramRecipientFromUia({
    windowRect: { left: 0, top: 0, right: 1200, bottom: 800 },
    windowTitle: 'Избранное - (37)',
    isSelfChat: true,
    elements: [
      { name: 'Назад', controlType: 'ControlType.Button', rect: { left: 360, top: 45, right: 400, bottom: 75 } },
      { name: 'Поиск сообщений', controlType: 'ControlType.Button', rect: { left: 900, top: 45, right: 940, bottom: 75 } },
      { name: 'Меню чата', controlType: 'ControlType.Button', rect: { left: 950, top: 45, right: 990, bottom: 75 } },
      { name: 'Информация', controlType: 'ControlType.Button', rect: { left: 1000, top: 45, right: 1040, bottom: 75 } },
    ],
  })
  assert.equal(res.verified, false)
  assert.equal(res.code, 'missing_chat_header', 'Поиск сообщений MUST NEVER be reported as activeHeaderFound!')

  // Static privacy check on dump-telegram-uia.mjs
  const src = readFileSync(join(process.cwd(), 'scripts', 'dump-telegram-uia.mjs'), 'utf8')
  assert.ok(src.includes('GetWindowTextW'), 'Must use Unicode-safe GetWindowTextW')
  assert.ok(src.includes('CharSet.Unicode'), 'Must specify CharSet.Unicode')
  assert.ok(src.includes("if ($ct -eq 'ControlType.Button')"), 'Must NEVER collect ListItem/DataItem/message names')
  assert.ok(src.includes('REDACTED'), 'Must redact non-allowlisted names')
  assert.ok(src.includes('telegram-uia-audit-redacted.json'), 'Must write to redacted audit filename')
})
