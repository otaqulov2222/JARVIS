#!/usr/bin/env node
/**
 * Controlled Default-desktop Telegram Saved Messages verifier & single-shot sender.
 *
 * Usage (on your unlocked Windows Default desktop):
 *   node scripts/verify-telegram-saved-messages.mjs          # read-only verification (default)
 *   node scripts/verify-telegram-saved-messages.mjs --send   # ONE authorized Saved Messages test send
 */

import { defaultTelegramAdapter, defaultPermissionStore } from '../bridge/windows/telegram-adapter.mjs'

const doSend = process.argv.includes('--send')
const TEST_MESSAGE = 'JARVIS: Telegram xabar yuborish testi muvaffaqiyatli.'

const perm = defaultPermissionStore.getStatus()
console.log('PERMISSIONS:', JSON.stringify({
  telegramDirectSend: perm.telegramDirectSend,
  APP_CONTROL: perm.capabilities.APP_CONTROL,
  SHELL_EXECUTION: perm.capabilities.SHELL_EXECUTION,
}))

const verify = await defaultTelegramAdapter.verifyRecipient({
  contact: 'Saved Messages',
  isSelfChat: true,
})
console.log('VERIFY_RESULT:', JSON.stringify(verify, null, 2))

if (!doSend) {
  console.log('MODE: READ_ONLY_CHECK (no message sent)')
  process.exit(verify.verified ? 0 : 1)
}

if (!perm.telegramDirectSend) {
  console.log('ABORT: TELEGRAM_DIRECT_SEND is false')
  process.exit(1)
}
if (!verify.verified) {
  console.log('ABORT: Saved Messages recipient verification failed — refusing to send.')
  process.exit(1)
}

const sent = await defaultTelegramAdapter.sendMessage({
  contact: 'Saved Messages',
  isSelfChat: true,
  message: TEST_MESSAGE,
  expectedPid: verify.pid,
  expectedHwnd: verify.hwnd,
})
console.log('SEND_RESULT:', JSON.stringify(sent, null, 2))
console.log('FINAL_STATUS:', sent.status)
console.log('HAS_REPLACEMENT_CHAR:', JSON.stringify(sent).includes('\uFFFD'))
process.exit(sent.status === 'SUCCESS' ? 0 : 1)
