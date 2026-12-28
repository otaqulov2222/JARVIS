/**
 * Zero-dependency TLS IMAP (read-only EXAMINE) and SMTP (implicit TLS) client
 * strictly allowlisted to Gmail (`imap.gmail.com:993`, `smtp.gmail.com:465`).
 *
 * Security invariants:
 *   - Uses `EXAMINE INBOX` + `BODY.PEEK` so reading NEVER alters unread flags.
 *   - Strict TLS certificate verification (`rejectUnauthorized: true`).
 *   - Bounded socket timeout + AbortSignal cancellation.
 *   - Never logs or returns passwords/tokens.
 */

import tls from 'node:tls'
import {
  buildMimeEmail,
  classifyEmail,
  decodeMimeWords,
  extractEmailAddress,
  extractEmailBodyText,
  isValidEmailAddress,
  parseRawHeaders,
  redactOtpCodes,
} from './gmail-codec.mjs'

export const GMAIL_IMAP_HOST = 'imap.gmail.com'
export const GMAIL_IMAP_PORT = 993
export const GMAIL_SMTP_HOST = 'smtp.gmail.com'
export const GMAIL_SMTP_PORT = 465
const DEFAULT_TIMEOUT_MS = 12_000

function escapeImapString(s) {
  return `"${String(s ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function connectTls({ host, port, timeoutMs = DEFAULT_TIMEOUT_MS, signal }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Gmail so‘rovi bekor qilindi.'))
    const socket = tls.connect({
      host,
      port,
      servername: host,
      rejectUnauthorized: true,
    })
    const timer = setTimeout(() => {
      socket.destroy(new Error(`TLS ulanish vaqti tugadi (${host}:${port}).`))
    }, timeoutMs)
    const onAbort = () => {
      socket.destroy(new Error('Gmail so‘rovi bekor qilindi.'))
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
    }
    socket.once('secureConnect', () => {
      cleanup()
      resolve(socket)
    })
    socket.once('error', (err) => {
      cleanup()
      reject(err)
    })
  })
}

class ImapSession {
  constructor(socket, timeoutMs = DEFAULT_TIMEOUT_MS) {
    this.socket = socket
    this.timeoutMs = timeoutMs
    this.buf = Buffer.alloc(0)
    this.seq = 0
    this.waiter = null
    this.closed = false
    socket.on('data', (chunk) => {
      this.buf = Buffer.concat([this.buf, chunk])
      this._flush()
    })
    socket.on('error', (err) => {
      if (this.waiter) {
        const w = this.waiter
        this.waiter = null
        clearTimeout(w.timer)
        w.reject(err)
      }
    })
    socket.on('close', () => {
      this.closed = true
      if (this.waiter) {
        const w = this.waiter
        this.waiter = null
        clearTimeout(w.timer)
        w.reject(new Error('IMAP ulanishi yopildi.'))
      }
    })
  }

  _flush() {
    if (!this.waiter) return
    const { tag, mode, resolve, reject, timer } = this.waiter
    const str = this.buf.toString('latin1')
    if (mode === 'greeting') {
      const nl = str.indexOf('\r\n')
      if (nl !== -1) {
        const line = str.slice(0, nl)
        this.buf = this.buf.subarray(nl + 2)
        this.waiter = null
        clearTimeout(timer)
        if (/^\* OK/i.test(line)) resolve(line)
        else reject(new Error(`IMAP greeting xatosi: ${line.slice(0, 80)}`))
      }
      return
    }
    const re = new RegExp(`(?:^|\\r\\n)${tag} (OK|NO|BAD)([^\\r\\n]*)\\r\\n`)
    const m = re.exec(str)
    if (m) {
      const endPos = m.index + m[0].length
      const rawBuf = this.buf.subarray(0, endPos)
      this.buf = this.buf.subarray(endPos)
      this.waiter = null
      clearTimeout(timer)
      if (m[1] === 'OK') resolve(rawBuf)
      else reject(new Error(`IMAP ${m[1]}: ${m[2].trim().slice(0, 120)}`))
    }
  }

  readGreeting() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('IMAP greeting vaqti tugadi.')), this.timeoutMs)
      this.waiter = { tag: '', mode: 'greeting', resolve, reject, timer }
      this._flush()
    })
  }

  command(cmd) {
    if (this.closed) return Promise.reject(new Error('IMAP ulanishi yopiq.'))
    const tag = `A${++this.seq}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null
        reject(new Error(`IMAP buyruq vaqti tugadi: ${cmd.split(' ')[0]}`))
      }, this.timeoutMs)
      this.waiter = { tag, mode: 'tag', resolve, reject, timer }
      this.socket.write(`${tag} ${cmd}\r\n`)
    })
  }

  close() {
    try {
      this.socket.end()
    } catch { /* ignore */ }
  }
}

/** Parse IMAP FETCH responses extracting `{N}\r\n<literal>` blocks by UID. */
function parseImapFetchLiterals(rawBuf) {
  const s = rawBuf.toString('utf8')
  const items = []
  let pos = 0
  while (pos < s.length) {
    const start = s.indexOf('* ', pos)
    if (start === -1) break
    const headEnd = s.indexOf('\r\n', start)
    if (headEnd === -1) break
    const head = s.slice(start, headEnd)
    if (!/\bFETCH\b/i.test(head)) {
      pos = headEnd + 2
      continue
    }
    const uid = Number((/UID\s+(\d+)/i.exec(head) || [])[1] || 0)
    const unread = !/\\Seen\b/i.test((/FLAGS\s*\(([^)]*)\)/i.exec(head) || [])[1] || '')
    const parts = []
    let cursor = headEnd
    while (true) {
      const litMatch = /\{(\d+)\}\r\n/.exec(s.slice(Math.max(start, cursor - 256), cursor + 2))
      if (!litMatch) break
      const byteStart = Buffer.byteLength(s.slice(0, Math.max(start, cursor - 256) + litMatch.index + litMatch[0].length), 'utf8')
      const litLen = Number(litMatch[1])
      if (byteStart + litLen > rawBuf.length) break
      const litStr = rawBuf.subarray(byteStart, byteStart + litLen).toString('utf8')
      const label = s.slice(Math.max(start, cursor - 80), Math.max(start, cursor - 256) + litMatch.index)
      parts.push({ label, value: litStr })
      const nextCharPos = rawBuf.indexOf('\r\n', byteStart + litLen)
      if (nextCharPos === -1) break
      const nextLine = rawBuf.subarray(byteStart + litLen, nextCharPos).toString('utf8')
      if (!nextLine.includes('{')) {
        pos = nextCharPos + 2
        break
      }
      cursor = Buffer.byteLength(s.slice(0), 'utf8') > 0 ? s.indexOf('\r\n', Math.max(start, cursor - 256) + litMatch.index + litMatch[0].length + 1) : headEnd + 2
      break
    }
    if (parts.length === 0) {
      pos = headEnd + 2
      continue
    }
    items.push({ uid, unread, headerRaw: parts[0]?.value ?? '' })
    if (pos <= start) pos = headEnd + 2
  }
  return items
}

/** Robust byte-accurate IMAP FETCH response parser for FLAGS + UID + HEADER + optional TEXT. */
export function parseImapFetchBuffer(rawBuf) {
  const results = []
  let i = 0
  while (i < rawBuf.length) {
    const fetchIdx = rawBuf.indexOf(Buffer.from(' FETCH ('), i)
    if (fetchIdx === -1) break
    let lineStart = rawBuf.lastIndexOf(0x0a, fetchIdx)
    lineStart = lineStart === -1 ? 0 : lineStart + 1
    let cur = fetchIdx + ' FETCH ('.length
    let uid = 0
    let unread = true
    const literals = []
    let depth = 1
    while (cur < rawBuf.length && depth > 0) {
      const b = rawBuf[cur]
      if (b === 0x28) { depth++; cur++; continue } // (
      if (b === 0x29) { depth--; cur++; continue } // )
      if (b === 0x7b) { // {N}\r\n<bytes>
        const closeBrace = rawBuf.indexOf(0x7d, cur)
        const crlf = rawBuf.indexOf(Buffer.from('\r\n'), closeBrace)
        if (closeBrace > cur && crlf === closeBrace + 1) {
          const len = parseInt(rawBuf.subarray(cur + 1, closeBrace).toString('ascii'), 10)
          const label = rawBuf.subarray(Math.max(lineStart, cur - 60), cur).toString('ascii').toUpperCase()
          const startData = crlf + 2
          const endData = Math.min(rawBuf.length, startData + len)
          literals.push({ label, data: rawBuf.subarray(startData, endData).toString('utf8') })
          cur = endData
          continue
        }
      }
      if (depth === 1) {
        const chunk = rawBuf.subarray(cur, Math.min(rawBuf.length, cur + 80)).toString('ascii')
        const uMatch = /^UID (\d+)/i.exec(chunk)
        if (uMatch) { uid = Number(uMatch[1]); cur += uMatch[0].length; continue }
        const fMatch = /^FLAGS \(([^)]*)\)/i.exec(chunk)
        if (fMatch) { unread = !/\\Seen\b/i.test(fMatch[1]); cur += fMatch[0].length; continue }
      }
      cur++
    }
    const headerLit = literals.find((l) => l.label.includes('HEADER'))?.data ?? ''
    const textLit = literals.find((l) => l.label.includes('TEXT'))?.data ?? ''
    const fullLit = literals.find((l) => l.label.includes('BODY[]') || l.label.includes('PEEK[]'))?.data ?? ''
    if (uid > 0 || headerLit || fullLit) {
      results.push({ uid, unread, headerRaw: headerLit, textRaw: textLit, fullRaw: fullLit })
    }
    i = cur
  }
  return results
}

function parseUidSearchList(rawBuf) {
  const s = rawBuf.toString('ascii')
  const m = /\* SEARCH([^\r\n]*)/i.exec(s)
  if (!m) return []
  return m[1]
    .trim()
    .split(/\s+/)
    .map((x) => Number(x))
    .filter((n) => Number.isInteger(n) && n > 0)
}

/**
 * Strictly READ-ONLY Gmail inbox listing via IMAP `EXAMINE INBOX`.
 * NEVER marks unread emails as read!
 */
export async function imapListInbox({
  email,
  appPassword,
  max = 12,
  unreadOnly = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal,
}) {
  if (!isValidEmailAddress(email)) throw new Error('Gmail manzili yaroqsiz.')
  const pw = String(appPassword ?? '').replace(/\s+/g, '')
  if (pw.length < 8) throw new Error('Gmail App Password sozlanmagan yoki noto‘g‘ri.')

  const socket = await connectTls({ host: GMAIL_IMAP_HOST, port: GMAIL_IMAP_PORT, timeoutMs, signal })
  const session = new ImapSession(socket, timeoutMs)
  try {
    await session.readGreeting()
    await session.command(`LOGIN ${escapeImapString(email)} ${escapeImapString(pw)}`)
    await session.command('EXAMINE INBOX') // STRICTLY READ-ONLY!

    const unreadBuf = await session.command('UID SEARCH UNSEEN')
    const unreadUids = parseUidSearchList(unreadBuf)
    const searchBuf = unreadOnly ? unreadBuf : await session.command('UID SEARCH ALL')
    const allUids = parseUidSearchList(searchBuf)
    const targetUids = allUids.slice(-Math.max(1, Math.min(25, Number(max) || 12))).reverse()

    const messages = []
    if (targetUids.length > 0) {
      const uidSet = targetUids.join(',')
      const fetchBuf = await session.command(
        `UID FETCH ${uidSet} (UID FLAGS BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE MESSAGE-ID REFERENCES)] BODY.PEEK[TEXT]<0.1200>)`,
      )
      const parsed = parseImapFetchBuffer(fetchBuf)
      parsed.sort((a, b) => targetUids.indexOf(a.uid) - targetUids.indexOf(b.uid))
      for (const item of parsed) {
        const hdrs = parseRawHeaders(item.headerRaw)
        const fromDecoded = decodeMimeWords(hdrs.from || '')
        const fromEmail = extractEmailAddress(fromDecoded)
        const fromName = fromDecoded.replace(/<[^>]+>/g, '').replace(/^["']|["']$/g, '').trim()
        const subject = decodeMimeWords(hdrs.subject || '(mavzusiz)')
        const snippet = redactOtpCodes(extractEmailBodyText(item.textRaw)).replace(/\s+/g, ' ').slice(0, 220)
        const category = classifyEmail({ from: fromDecoded, subject, snippet })
        messages.push({
          uid: item.uid,
          unread: item.unread,
          from: fromDecoded,
          fromName,
          fromEmail,
          subject,
          date: hdrs.date || '',
          messageId: hdrs['message-id'] || null,
          references: hdrs.references || null,
          snippet,
          category,
        })
      }
    }
    try { await session.command('LOGOUT') } catch { /* ignore */ }
    return {
      ok: true,
      verified: true,
      email,
      unreadCount: unreadUids.length,
      totalCount: allUids.length,
      messages,
      fetchedAt: new Date().toISOString(),
    }
  } finally {
    session.close()
  }
}

/** Read a single email message body via `BODY.PEEK[]` (never marks read). */
export async function imapGetMessage({
  email,
  appPassword,
  uid,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal,
}) {
  if (!isValidEmailAddress(email)) throw new Error('Gmail manzili yaroqsiz.')
  const pw = String(appPassword ?? '').replace(/\s+/g, '')
  const safeUid = Number(uid)
  if (!Number.isInteger(safeUid) || safeUid <= 0) throw new Error('Xat UID raqami yaroqsiz.')

  const socket = await connectTls({ host: GMAIL_IMAP_HOST, port: GMAIL_IMAP_PORT, timeoutMs, signal })
  const session = new ImapSession(socket, timeoutMs)
  try {
    await session.readGreeting()
    await session.command(`LOGIN ${escapeImapString(email)} ${escapeImapString(pw)}`)
    await session.command('EXAMINE INBOX')
    const fetchBuf = await session.command(
      `UID FETCH ${safeUid} (UID FLAGS BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE MESSAGE-ID REFERENCES REPLY-TO)] BODY.PEEK[TEXT]<0.6000>)`,
    )
    const item = parseImapFetchBuffer(fetchBuf)[0]
    try { await session.command('LOGOUT') } catch { /* ignore */ }
    if (!item) throw new Error('Xat topilmadi.')
    const hdrs = parseRawHeaders(item.headerRaw)
    const fromDecoded = decodeMimeWords(hdrs.from || '')
    const replyTo = extractEmailAddress(decodeMimeWords(hdrs['reply-to'] || hdrs.from || ''))
    const subject = decodeMimeWords(hdrs.subject || '(mavzusiz)')
    const body = redactOtpCodes(extractEmailBodyText(item.textRaw)).slice(0, 2500)
    return {
      ok: true,
      verified: true,
      email,
      uid: safeUid,
      unread: item.unread,
      from: fromDecoded,
      replyTo,
      subject,
      date: hdrs.date || '',
      messageId: hdrs['message-id'] || null,
      references: hdrs.references || null,
      body,
    }
  } finally {
    session.close()
  }
}

class SmtpSession {
  constructor(socket, timeoutMs = DEFAULT_TIMEOUT_MS) {
    this.socket = socket
    this.timeoutMs = timeoutMs
    this.buf = ''
    this.waiter = null
    socket.on('data', (chunk) => {
      this.buf += chunk.toString('utf8')
      this._flush()
    })
    socket.on('error', (err) => {
      if (this.waiter) {
        const w = this.waiter
        this.waiter = null
        clearTimeout(w.timer)
        w.reject(err)
      }
    })
  }

  _flush() {
    if (!this.waiter) return
    const lines = this.buf.split('\r\n')
    for (let i = 0; i < lines.length - 1; i++) {
      if (/^\d{3} /.test(lines[i])) {
        const resp = lines.slice(0, i + 1).join('\r\n')
        const code = Number(lines[i].slice(0, 3))
        this.buf = lines.slice(i + 1).join('\r\n')
        const w = this.waiter
        this.waiter = null
        clearTimeout(w.timer)
        w.resolve({ code, text: resp })
        return
      }
    }
  }

  waitReply() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null
        reject(new Error('SMTP javob vaqti tugadi.'))
      }, this.timeoutMs)
      this.waiter = { resolve, reject, timer }
      this._flush()
    })
  }

  async send(line, expectedCodes) {
    this.socket.write(`${line}\r\n`)
    const r = await this.waitReply()
    if (expectedCodes && !expectedCodes.includes(r.code)) {
      throw new Error(`SMTP xatosi (${r.code}): ${r.text.replace(/[\r\n]+/g, ' ').slice(0, 120)}`)
    }
    return r
  }

  close() {
    try { this.socket.end() } catch { /* ignore */ }
  }
}

/** Send a verified email via Gmail SMTP implicit TLS (`smtp.gmail.com:465`). */
export async function smtpSendEmail({
  email,
  appPassword,
  displayName = 'Firdavs',
  to,
  subject,
  body,
  inReplyTo = null,
  references = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal,
}) {
  const pw = String(appPassword ?? '').replace(/\s+/g, '')
  if (pw.length < 8) throw new Error('Gmail App Password sozlanmagan yoki noto‘g‘ri.')
  const { raw, messageId } = buildMimeEmail({ from: email, displayName, to, subject, body, inReplyTo, references })
  const dotStuffed = raw.replace(/\r\n\./g, '\r\n..')

  const socket = await connectTls({ host: GMAIL_SMTP_HOST, port: GMAIL_SMTP_PORT, timeoutMs, signal })
  const session = new SmtpSession(socket, timeoutMs)
  try {
    const greet = await session.waitReply()
    if (greet.code !== 220) throw new Error(`SMTP greeting xatosi (${greet.code})`)
    await session.send('EHLO jarvis.local', [250])
    const authToken = Buffer.from(`\0${email}\0${pw}`, 'utf8').toString('base64')
    await session.send(`AUTH PLAIN ${authToken}`, [235])
    await session.send(`MAIL FROM:<${email}>`, [250])
    await session.send(`RCPT TO:<${to.trim()}>`, [250, 251])
    await session.send('DATA', [354])
    const done = await session.send(`${dotStuffed}\r\n.`, [250])
    try { await session.send('QUIT', [221, 250]) } catch { /* ignore */ }
    return {
      ok: true,
      verified: true,
      from: email,
      to: to.trim(),
      subject,
      messageId,
      smtpResponse: done.text.replace(/[\r\n]+/g, ' ').slice(0, 80),
      sentAt: new Date().toISOString(),
    }
  } finally {
    session.close()
  }
}

export { parseImapFetchLiterals }
