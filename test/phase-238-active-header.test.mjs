import assert from 'node:assert/strict'
import test from 'node:test'

import { verifyTelegramRecipientFromUia } from '../bridge/windows/telegram-adapter.mjs'

const WIN_RECT = { left: 0, top: 0, right: 1200, bottom: 800 }

test('Phase 2.3.8 — Generic chrome controls (Развернуть, Свернуть, Закрыть, Menu, Search) are NEVER treated as active chat headers', () => {
  // Exact reproduction of live failure: ONLY chrome buttons exposed in top band (no chat header)
  const chromeOnly = verifyTelegramRecipientFromUia({
    windowRect: WIN_RECT,
    windowTitle: 'Избранное - (36)',
    isSelfChat: true,
    elements: [
      { name: 'Свернуть', controlType: 'ControlType.Button', parentChain: 'TitleBar < Window', rect: { left: 1020, top: 0, right: 1080, bottom: 32 } },
      { name: 'Развернуть', controlType: 'ControlType.Button', parentChain: 'TitleBar < Window', rect: { left: 1080, top: 0, right: 1140, bottom: 32 } },
      { name: 'Закрыть', controlType: 'ControlType.Button', parentChain: 'TitleBar < Window', rect: { left: 1140, top: 0, right: 1200, bottom: 32 } },
      { name: 'Развернуть', controlType: 'ControlType.Button', rect: { left: 600, top: 20, right: 640, bottom: 50 } },
      { name: '36', controlType: 'ControlType.Text', rect: { left: 450, top: 20, right: 480, bottom: 45 } },
      { name: 'Меню', controlType: 'ControlType.Button', rect: { left: 950, top: 20, right: 990, bottom: 50 } },
      { name: 'Поиск', controlType: 'ControlType.Button', rect: { left: 900, top: 20, right: 940, bottom: 50 } },
    ],
  })
  assert.equal(chromeOnly.verified, false)
  assert.equal(chromeOnly.code, 'missing_chat_header', 'MUST return missing_chat_header instead of wrong_active_chat=Развернуть!')
  assert.equal(chromeOnly.activeHeaderFound, undefined)
  assert.ok(chromeOnly.regionCounts.ignoredChromeControls >= 5)

  // Real active Избранное header alongside chrome buttons MUST verify cleanly!
  const withHeader = verifyTelegramRecipientFromUia({
    windowRect: WIN_RECT,
    windowTitle: 'Избранное - (36)',
    isSelfChat: true,
    elements: [
      { name: 'Свернуть', controlType: 'ControlType.Button', parentChain: 'TitleBar < Window', rect: { left: 1020, top: 0, right: 1080, bottom: 32 } },
      { name: 'Развернуть', controlType: 'ControlType.Button', parentChain: 'TitleBar < Window', rect: { left: 1080, top: 0, right: 1140, bottom: 32 } },
      { name: 'Закрыть', controlType: 'ControlType.Button', parentChain: 'TitleBar < Window', rect: { left: 1140, top: 0, right: 1200, bottom: 32 } },
      { name: 'Избранное', controlType: 'ControlType.Text', parentChain: 'Group < Custom < Window', rect: { left: 390, top: 45, right: 560, bottom: 75 } },
      { name: 'Поиск', controlType: 'ControlType.Edit', rect: { left: 20, top: 45, right: 260, bottom: 75 } },
    ],
  })
  assert.equal(withHeader.ok, true)
  assert.equal(withHeader.verified, true)
  assert.equal(withHeader.matchedHeader, 'Избранное')
  assert.equal(withHeader.headerMatchesWindowTitle, true)
  assert.equal(withHeader.state, 'completed')

  // TitleBar descendant named "Избранное" MUST still be rejected!
  const titleBarOnly = verifyTelegramRecipientFromUia({
    windowRect: WIN_RECT,
    windowTitle: 'Избранное - (36)',
    isSelfChat: true,
    elements: [
      { name: 'Избранное', controlType: 'ControlType.Text', parentChain: 'TitleBar < Window', rect: { left: 400, top: 5, right: 560, bottom: 28 } },
    ],
  })
  assert.equal(titleBarOnly.verified, false)
  assert.equal(titleBarOnly.code, 'missing_chat_header')

  // Wrong active chat ("Kozim aka SHERIK") alongside "Развернуть" reports Kozim aka SHERIK (NOT Развернуть!)
  const wrongChat = verifyTelegramRecipientFromUia({
    windowRect: WIN_RECT,
    windowTitle: 'Kozim aka SHERIK',
    isSelfChat: true,
    elements: [
      { name: 'Развернуть', controlType: 'ControlType.Button', rect: { left: 600, top: 20, right: 640, bottom: 50 } },
      { name: 'Kozim aka SHERIK', controlType: 'ControlType.Text', rect: { left: 390, top: 45, right: 620, bottom: 75 } },
    ],
  })
  assert.equal(wrongChat.verified, false)
  assert.equal(wrongChat.code, 'wrong_active_chat')
  assert.equal(wrongChat.activeHeaderFound, 'Kozim aka SHERIK')
})
