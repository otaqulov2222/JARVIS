/**
 * Node.js wrapper for the isolated local Telegram MTProto read-only worker.
 *
 * Security invariants:
 *   - Credentials & StringSession live strictly at C:\Users\VAKSINA\.jarvis\telegram\config.json.
 *   - Runs with `shell: false`, strict timeout, and AbortSignal cancellation.
 *   - Never logs api_hash, session tokens, 2FA passwords, or OTP codes.
 *   - Falls back cleanly to Windows Action Center check when MTProto is not yet logged in.
 */

import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { redactOtpCodes } from '../gmail/gmail-codec.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_TG_PYTHON = join(homedir(), '.jarvis', 'venv-tg', 'Scripts', 'python.exe')
export const DEFAULT_TG_CONFIG_PATH = join(homedir(), '.jarvis', 'telegram', 'config.json')
export const DEFAULT_TG_WORKER_PATH = join(__dirname, 'tg_mtproto_worker.py')

export function isMtprotoConfigured({
  pythonPath = DEFAULT_TG_PYTHON,
  configPath = DEFAULT_TG_CONFIG_PATH,
} = {}) {
  return existsSync(pythonPath) && existsSync(configPath)
}

export function runMtprotoWorker({
  args = ['--inbox'],
  pythonPath = DEFAULT_TG_PYTHON,
  workerPath = DEFAULT_TG_WORKER_PATH,
  configPath = DEFAULT_TG_CONFIG_PATH,
  timeoutMs = 15_000,
  signal,
} = {}) {
  return new Promise((resolve, reject) => {
    if (!existsSync(pythonPath)) {
      return reject(new Error('Telegram MTProto Python muhiti topilmadi.'))
    }
    if (signal?.aborted) {
      return reject(new Error('Telegram tekshiruvi bekor qilindi.'))
    }
    const env = { ...process.env, PYTHONIOENCODING: 'utf-8', JARVIS_TG_CONFIG: configPath }
    const child = spawn(pythonPath, [workerPath, ...args], {
      shell: false,
      windowsHide: true,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const done = (fn, val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      fn(val)
    }
    const onAbort = () => {
      try { child.kill() } catch { /* ignore */ }
      done(reject, new Error('Telegram tekshiruvi bekor qilindi.'))
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* ignore */ }
      done(reject, new Error('Telegram API javob vaqti tugadi.'))
    }, timeoutMs)
    signal?.addEventListener?.('abort', onAbort, { once: true })
    child.stdout.on('data', (d) => { stdout += d.toString('utf8') })
    child.stderr.on('data', (d) => { stderr += d.toString('utf8') })
    child.on('error', (err) => done(reject, err))
    child.on('close', (code) => {
      const trimmed = stdout.trim()
      if (trimmed) {
        try {
          const lastLine = trimmed.split(/\r?\n/).pop()
          return done(resolve, JSON.parse(lastLine))
        } catch {
          /* fall through */
        }
      }
      if (code !== 0) {
        return done(reject, new Error(stderr.trim().slice(0, 160) || `Worker exited (${code})`))
      }
      done(reject, new Error('Telegram worker bo‘sh javob qaytardi.'))
    })
  })
}

export function formatMtprotoInbox(data, { outputLanguage = 'uz-Latn' } = {}) {
  const isEn = outputLanguage === 'en'
  const isRu = outputLanguage === 'ru'
  const dialogs = Array.isArray(data?.dialogs) ? data.dialogs : []
  const totalChats = Number(data?.totalUnreadChats ?? dialogs.length)
  const totalMsgs = Number(data?.totalUnreadMessages ?? 0)

  if (totalChats === 0 || dialogs.length === 0) {
    const text = isEn
      ? 'Checked your Telegram account directly: no unread messages right now.'
      : isRu
        ? 'Проверил ваш Telegram напрямую: непрочитанных сообщений сейчас нет.'
        : 'Telegram akkauntingizni bevosita tekshirdim: hozir o‘qilmagan xabarlar yo‘q.'
    const spoken = isEn
      ? 'You have no unread Telegram messages.'
      : isRu
        ? 'Непрочитанных сообщений в Telegram нет.'
        : 'Telegramda o\'qilmagan xabarlar yo\'q, boshliq.'
    return { text, spokenText: spoken }
  }

  const personal = dialogs.filter((d) => d.chatType === 'personal')
  const bots = dialogs.filter((d) => d.chatType === 'bot')
  const groups = dialogs.filter((d) => d.chatType === 'group')
  const channels = dialogs.filter((d) => d.chatType === 'channel')

  const fmt = (d) => {
    const name = String(d.name || 'Noma’lum').slice(0, 48)
    const cnt = Number(d.unreadCount || 0)
    const prev = redactOtpCodes(String(d.preview || '')).replace(/\s+/g, ' ').trim().slice(0, 90)
    let time = ''
    if (d.sentAt) {
      const dt = new Date(d.sentAt)
      if (!Number.isNaN(dt.getTime())) {
        time = ` ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
      }
    }
    return prev
      ? `  - ${name} (${cnt} ta${time}): ${prev}`
      : `  - ${name} (${cnt} ta${time})`
  }

  const lines = [
    isEn
      ? `Telegram unread summary: ${totalChats} chats, ${totalMsgs} unread messages:`
      : isRu
        ? `Сводка непрочитанных в Telegram: ${totalChats} чатов, ${totalMsgs} сообщений:`
        : `Telegram akkauntingizda ${totalChats} ta o‘qilmagan chat (jami ${totalMsgs} ta xabar):`,
  ]
  if (personal.length) {
    lines.push(isEn ? 'Personal contacts:' : isRu ? 'Личные контакты:' : 'Shaxsiy kontaktlar:')
    for (const d of personal.slice(0, 10)) lines.push(fmt(d))
  }
  if (bots.length) {
    lines.push(isEn ? 'Bots:' : isRu ? 'Боты:' : 'Botlar:')
    for (const d of bots.slice(0, 5)) lines.push(fmt(d))
  }
  if (groups.length) {
    lines.push(isEn ? 'Groups:' : isRu ? 'Группы:' : 'Guruhlar:')
    for (const d of groups.slice(0, 6)) lines.push(fmt(d))
  }
  if (channels.length) {
    lines.push(isEn ? 'Channels:' : isRu ? 'Каналы:' : 'Kanallar:')
    for (const d of channels.slice(0, 6)) lines.push(fmt(d))
  }

  const spokenNames = personal.slice(0, 3).map((d) => d.name).join(', ')
  const spokenText = personal.length > 0
    ? (isEn
        ? `You have unread messages from ${personal.length} contacts, including ${spokenNames}.`
        : isRu
          ? `У вас непрочитанные сообщения от ${personal.length} контактов: ${spokenNames}.`
          : `Shaxsiy kontaktlardan ${personal.length} kishi yozgan: ${spokenNames}.`)
    : (isEn
        ? `No unread personal contacts. You have ${totalChats} unread groups or channels.`
        : isRu
          ? `Личных непрочитанных нет. Непрочитанных групп и каналов: ${totalChats}.`
          : `Shaxsiy kontaktlardan yangi xabar yo'q, lekin ${totalChats} ta guruh yoki kanalda o'qilmagan xabarlar bor.`)

  return { text: lines.join('\n'), spokenText }
}

export async function checkTelegramInboxMtproto({
  outputLanguage = 'uz-Latn',
  signal,
  runner = runMtprotoWorker,
  configuredCheck = isMtprotoConfigured,
} = {}) {
  if (!configuredCheck()) {
    return {
      ok: false,
      verified: false,
      configured: false,
      code: 'tg_mtproto_not_configured',
    }
  }
  try {
    const res = await runner({ args: ['--inbox', '--max', '100'], signal })
    if (!res?.ok) {
      return {
        ok: false,
        verified: false,
        configured: true,
        code: res?.code || 'tg_mtproto_error',
        error: res?.error || 'Telegram API xatosi.',
      }
    }
    const formatted = formatMtprotoInbox(res, { outputLanguage })
    return {
      ok: true,
      verified: true,
      configured: true,
      source: 'telegram_mtproto',
      state: 'verified',
      totalUnreadChats: res.totalUnreadChats ?? 0,
      totalUnreadMessages: res.totalUnreadMessages ?? 0,
      personalCount: res.personalCount ?? 0,
      dialogs: res.dialogs ?? [],
      text: formatted.text,
      spokenText: formatted.spokenText,
      checkedAt: new Date().toISOString(),
    }
  } catch (err) {
    return {
      ok: false,
      verified: false,
      configured: true,
      code: 'tg_mtproto_failed',
      error: String(err?.message ?? err).slice(0, 160),
    }
  }
}

let _contactsCache = { at: 0, contacts: [] }

export function clearTelegramContactsCache() {
  _contactsCache = { at: 0, contacts: [] }
}

/**
 * Read-only cached list of real Telegram personal dialog names/usernames (NO messages, NO phones)
 * for safe phonetic/typo recovery when Telegram Desktop substring search returns contact_not_found.
 */
export async function listTelegramContactsMtproto({
  cacheMs = 5 * 60 * 1000,
  signal,
  runner = runMtprotoWorker,
  configuredCheck = isMtprotoConfigured,
} = {}) {
  const now = Date.now()
  if (_contactsCache.contacts.length > 0 && now - _contactsCache.at < cacheMs) {
    return _contactsCache.contacts
  }
  if (!configuredCheck()) return []
  try {
    const res = await runner({ args: ['--contacts', '--max', '150'], timeoutMs: 8_000, signal })
    if (!res?.ok || !Array.isArray(res.contacts)) return []
    const cleaned = res.contacts
      .map((c) => ({
        name: String(c?.name ?? '').trim(),
        username: c?.username ? String(c.username).trim() : null,
      }))
      .filter((c) => c.name.length >= 2)
    if (cleaned.length > 0) {
      _contactsCache = { at: now, contacts: cleaned }
    }
    return cleaned
  } catch {
    return []
  }
}
