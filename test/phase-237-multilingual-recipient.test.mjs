import assert from 'node:assert/strict'
import test from 'node:test'

import {
  normalizeChatLabel,
  verifyTelegramRecipientFromUia,
} from '../bridge/windows/telegram-adapter.mjs'

const WIN_RECT = { left: 0, top: 0, right: 1200, bottom: 800 }

test('Phase 2.3.7 — Multilingual self-chat normalization strips unread counts without weakening exact match', () => {
  assert.equal(normalizeChatLabel('Избранное'), 'избранное')
  assert.equal(normalizeChatLabel('Избранное - (32)'), 'избранное')
  assert.equal(normalizeChatLabel('  Saved   Messages (5)  '), 'saved messages')
  assert.equal(normalizeChatLabel('Saqlangan xabarlar (12)'), 'saqlangan xabarlar')
  // Similar but distinct names must NOT normalize to self-chat!
  assert.notEqual(normalizeChatLabel('Избранное 2'), 'избранное')
  assert.notEqual(normalizeChatLabel('Избранное - группа'), 'избранное')
  assert.notEqual(normalizeChatLabel('My Saved Messages'), 'saved messages')
  assert.notEqual(normalizeChatLabel('Saved Messages Backup'), 'saved messages')
})

test('Phase 2.3.7 — All 8 UIA recipient-verification acceptance scenarios', () => {
  // 1. Russian: Избранное
  const ru = verifyTelegramRecipientFromUia({
    windowRect: WIN_RECT,
    windowTitle: 'Избранное - (32)',
    isSelfChat: true,
    elements: [
      { name: 'Search', controlType: 'ControlType.Edit', rect: { left: 20, top: 20, right: 260, bottom: 55 } },
      { name: 'Избранное', controlType: 'ControlType.Text', rect: { left: 380, top: 20, right: 560, bottom: 55 } },
      { name: 'Write a message...', controlType: 'ControlType.Edit', rect: { left: 380, top: 730, right: 1120, bottom: 780 } },
    ],
  })
  assert.equal(ru.ok, true)
  assert.equal(ru.stage, 'verify_recipient')
  assert.equal(ru.recipientFound, true)
  assert.equal(ru.isSelfChat, true)
  assert.equal(ru.verified, true)
  assert.equal(ru.state, 'completed')
  assert.equal(ru.headerMatchesWindowTitle, true)

  // 2. English: Saved Messages
  const en = verifyTelegramRecipientFromUia({
    windowRect: WIN_RECT,
    windowTitle: 'Saved Messages',
    isSelfChat: true,
    elements: [
      { name: 'Saved Messages', controlType: 'ControlType.Text', rect: { left: 380, top: 20, right: 560, bottom: 55 } },
    ],
  })
  assert.equal(en.verified, true)
  assert.equal(en.state, 'completed')

  // 3. Uzbek: Saqlangan xabarlar
  const uz = verifyTelegramRecipientFromUia({
    windowRect: WIN_RECT,
    windowTitle: 'Saqlangan xabarlar',
    isSelfChat: true,
    elements: [
      { name: 'Saqlangan xabarlar', controlType: 'ControlType.Text', rect: { left: 380, top: 20, right: 620, bottom: 55 } },
    ],
  })
  assert.equal(uz.verified, true)

  // 4. Unread-count suffix on header itself: Избранное (32)
  const unread = verifyTelegramRecipientFromUia({
    windowRect: WIN_RECT,
    windowTitle: 'Избранное - (32)',
    isSelfChat: true,
    elements: [
      { name: 'Избранное (32)', controlType: 'ControlType.Text', rect: { left: 380, top: 20, right: 560, bottom: 55 } },
    ],
  })
  assert.equal(unread.verified, true)
  assert.equal(unread.normalizedHeader, 'избранное')

  // 5. Similar but incorrect contact name (must FAIL!)
  const similar = verifyTelegramRecipientFromUia({
    windowRect: WIN_RECT,
    windowTitle: 'Избранное 2',
    isSelfChat: true,
    elements: [
      { name: 'Избранное 2', controlType: 'ControlType.Text', rect: { left: 380, top: 20, right: 560, bottom: 55 } },
    ],
  })
  assert.equal(similar.verified, false)
  assert.equal(similar.state, 'failed')
  assert.equal(similar.code, 'wrong_active_chat')

  // 6. Saved Messages present ONLY in chat list, NOT selected (must FAIL!)
  const listOnly = verifyTelegramRecipientFromUia({
    windowRect: WIN_RECT,
    windowTitle: 'Избранное - (32)', // even if window title claims it!
    isSelfChat: true,
    elements: [
      { name: 'Избранное', controlType: 'ControlType.ListItem', rect: { left: 20, top: 140, right: 260, bottom: 200 } },
    ],
  })
  assert.equal(listOnly.verified, false)
  assert.equal(listOnly.state, 'failed')
  assert.equal(listOnly.code, 'recipient_in_chat_list_only')

  // 7. Another chat currently selected (Kozim aka SHERIK) while Избранное sits in sidebar (must FAIL!)
  const wrongChat = verifyTelegramRecipientFromUia({
    windowRect: WIN_RECT,
    windowTitle: 'Kozim aka SHERIK',
    isSelfChat: true,
    elements: [
      { name: 'Избранное', controlType: 'ControlType.ListItem', rect: { left: 20, top: 140, right: 260, bottom: 200 } },
      { name: 'Kozim aka SHERIK', controlType: 'ControlType.Text', rect: { left: 380, top: 20, right: 620, bottom: 55 } },
    ],
  })
  assert.equal(wrongChat.verified, false)
  assert.equal(wrongChat.code, 'recipient_in_chat_list_only')

  // 8. Missing UIA header (windowTitle alone MUST NOT pass!)
  const missing = verifyTelegramRecipientFromUia({
    windowRect: WIN_RECT,
    windowTitle: 'Избранное - (32)',
    isSelfChat: true,
    elements: [],
  })
  assert.equal(missing.verified, false)
  assert.equal(missing.code, 'missing_chat_header')

  // 9. Ambiguous headers matching two distinct self-chat labels (must FAIL!)
  const amb = verifyTelegramRecipientFromUia({
    windowRect: WIN_RECT,
    windowTitle: 'Избранное',
    isSelfChat: true,
    elements: [
      { name: 'Избранное', controlType: 'ControlType.Text', rect: { left: 380, top: 20, right: 560, bottom: 55 } },
      { name: 'Saved Messages', controlType: 'ControlType.Text', rect: { left: 600, top: 20, right: 800, bottom: 55 } },
    ],
  })
  assert.equal(amb.verified, false)
  assert.equal(amb.code, 'ambiguous_chat_header')
})
