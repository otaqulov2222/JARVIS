/**
 * Gmail MIME/RFC-2047/RFC-5322 codec, HTML stripper, OTP redactor,
 * Uzbek email classifier, and executive report builder.
 *
 * Zero external dependencies. Never logs or exposes credentials or OTP codes.
 */

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/

export function isValidEmailAddress(addr) {
  const s = String(addr ?? '').trim()
  if (!s || /[\r\n<>]/.test(s) || s.length > 254) return false
  return EMAIL_RE.test(s)
}

export function sanitizeHeaderValue(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim()
}

export function extractEmailAddress(fromHeader) {
  const s = String(fromHeader ?? '')
  const m = /<([^<>]+@[^<>]+)>/.exec(s)
  const raw = (m ? m[1] : s).trim()
  return isValidEmailAddress(raw) ? raw.toLowerCase() : null
}

function decodeCharsetBuffer(buf, charset = 'utf-8') {
  const cs = String(charset || 'utf-8').toLowerCase().trim()
  const mapped = cs === 'utf8' ? 'utf-8'
    : cs === 'latin1' || cs === 'us-ascii' || cs === 'ascii' ? 'iso-8859-1'
      : cs === 'cp1251' ? 'windows-1251'
        : cs
  try {
    return new TextDecoder(mapped, { fatal: false }).decode(buf)
  } catch {
    return buf.toString('utf8')
  }
}

export function decodeQuotedPrintable(input, charset = 'utf-8') {
  const cleaned = String(input ?? '').replace(/=\r?\n/g, '')
  const bytes = []
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
      bytes.push(parseInt(cleaned.slice(i + 1, i + 3), 16))
      i += 2
    } else {
      const ch = cleaned.charCodeAt(i)
      if (ch < 256) bytes.push(ch)
      else {
        for (const b of Buffer.from(cleaned[i], 'utf8')) bytes.push(b)
      }
    }
  }
  return decodeCharsetBuffer(Buffer.from(bytes), charset)
}

/** Decode RFC 2047 encoded words: =?UTF-8?B?...?= and =?UTF-8?Q?...?= */
export function decodeMimeWords(input) {
  const s = String(input ?? '')
  if (!s.includes('=?')) return s
  // Collapse whitespace between adjacent encoded words per RFC 2047 §6.2
  const collapsed = s.replace(/(\?=)\s+(=\?)/g, '$1$2')
  return collapsed.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, charset, enc, payload) => {
    try {
      if (enc.toUpperCase() === 'B') {
        return decodeCharsetBuffer(Buffer.from(payload, 'base64'), charset)
      }
      return decodeQuotedPrintable(payload.replace(/_/g, ' '), charset)
    } catch {
      return payload
    }
  })
}

export function encodeMimeWordUtf8(input) {
  const s = sanitizeHeaderValue(input)
  if (!s) return ''
  if (/^[\x20-\x7E]*$/.test(s)) return s
  return `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`
}

/** Strip HTML tags/CSS boilerplate into clean readable plain text. */
export function stripHtmlToText(html) {
  const raw = String(html ?? '')
  if (!raw) return ''
  return raw
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/[\u200B-\u200F\uFEFF\u00AD\u034F]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
}

/** Extract clean plain text from raw RFC 5322 email body (handles simple multipart). */
export function extractEmailBodyText(rawBody) {
  const s = String(rawBody ?? '')
  if (!s) return ''
  // If HTML-like without MIME boundaries, strip directly
  if (!/^--[\w'()+_,./:=?-]+/m.test(s)) {
    return stripHtmlToText(s)
  }
  const parts = s.split(/\r?\n--[^\r\n]+\r?\n/)
  let plain = ''
  let htmlFallback = ''
  for (const part of parts) {
    const sep = part.indexOf('\r\n\r\n') !== -1 ? '\r\n\r\n' : '\n\n'
    const idx = part.indexOf(sep)
    if (idx === -1) continue
    const hdr = part.slice(0, idx)
    const body = part.slice(idx + sep.length).replace(/\r?\n--[^\r\n]+--\s*$/s, '').trim()
    const ctMatch = /content-type:\s*([^;\r\n]+)(?:;[^\r\n]*charset=["']?([^"';\r\n]+)["']?)?/i.exec(hdr)
    const ct = (ctMatch?.[1] || '').toLowerCase()
    const cs = ctMatch?.[2] || 'utf-8'
    const cte = (/content-transfer-encoding:\s*([^\r\n]+)/i.exec(hdr)?.[1] || '').toLowerCase().trim()
    if (!ct.includes('text/plain') && !ct.includes('text/html')) continue
    let decoded = body
    if (cte === 'base64') {
      try {
        decoded = decodeCharsetBuffer(Buffer.from(body.replace(/\s+/g, ''), 'base64'), cs)
      } catch { /* keep raw */ }
    } else if (cte === 'quoted-printable') {
      decoded = decodeQuotedPrintable(body, cs)
    }
    if (ct.includes('text/plain') && !plain) plain = stripHtmlToText(decoded)
    else if (ct.includes('text/html') && !htmlFallback) htmlFallback = stripHtmlToText(decoded)
  }
  return (plain || htmlFallback || stripHtmlToText(s)).trim()
}

/** Never read or display OTP/verification/2FA codes aloud or in summaries. */
export function redactOtpCodes(text) {
  const s = String(text ?? '')
  return s.replace(
    /((?:kod|code|код\s+подтверждения|verification\s+code|otp|one[- ]time\s+password|tasdiqlash\s+kodi|пароль|pin)[^\d\n]{0,24})\b(\d{4,8})\b/giu,
    '$1[MAXFIY_KOD]',
  )
}

/** Parse RFC 5322 headers into a lowercase-keyed map. */
export function parseRawHeaders(raw) {
  const unfolded = String(raw ?? '').replace(/\r?\n[ \t]+/g, ' ')
  const out = {}
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const k = line.slice(0, colon).trim().toLowerCase()
    const v = line.slice(colon + 1).trim()
    if (k && !out[k]) out[k] = v
  }
  return out
}

/** Classify email into clean Uzbek categories for executive reporting. */
export function classifyEmail({ from = '', subject = '', snippet = '' } = {}) {
  const blob = `${from} ${subject} ${snippet}`.toLowerCase()
  if (/(run failed|blocked deployment|downtime|outage|incident|critical|uptime report|sync failed|error:|500 |ssl expir|domain expir|quota exceeded|payment failed)/i.test(blob)) {
    return { key: 'texnik_kritik', label: 'Shoshilinch / Texnik', priority: 1 }
  }
  if (/(оповещение системы безопасности|security alert|кто-то входит|код подтверждения|verification code|new sign[- ]in|вы передали некоторые|password|two-step|2fa|unusual activity|xavfsizlik)/i.test(blob)) {
    return { key: 'xavfsizlik', label: 'Xavfsizlik', priority: 2 }
  }
  if (/(github|vercel|render|railway|cloudflare|gitlab|jira|linear|notion|figma|openai|anthropic|groq|google cloud|yandex cloud|hh\.uz|vakansiya|invoice|to['’`]?lov)/i.test(blob)) {
    return { key: 'ish_loyiha', label: 'Ish / Loyiha', priority: 3 }
  }
  if (/(newsletter|sale|discount|chegirma|aksiya|deal ends|off a year|facebook|friend suggestion|dribbble|digest|promo|unsubscribe|muddati o.tgan)/i.test(blob)) {
    return { key: 'yangilik_aksiya', label: 'Yangilik / Aksiya', priority: 4 }
  }
  return { key: 'shaxsiy', label: 'Shaxsiy / Boshqa', priority: 3 }
}

/** Build a clean RFC 5322 MIME email safely (prevents header injection). */
export function buildMimeEmail({
  from,
  displayName = 'Firdavs',
  to,
  subject,
  body,
  inReplyTo = null,
  references = null,
  date = new Date(),
}) {
  const cleanFrom = String(from ?? '').trim()
  const cleanTo = String(to ?? '').trim()
  if (!isValidEmailAddress(cleanFrom)) throw new Error('Jo‘natuvchi email manzili yaroqsiz.')
  if (!isValidEmailAddress(cleanTo)) throw new Error('Qabul qiluvchi email manzili yaroqsiz.')
  const safeName = sanitizeHeaderValue(displayName)
  const fromHdr = safeName ? `${encodeMimeWordUtf8(safeName)} <${cleanFrom}>` : cleanFrom
  const subjHdr = encodeMimeWordUtf8(subject || 'Xabar')
  const msgId = `<jarvis.${Date.now()}.${Math.random().toString(36).slice(2, 10)}@${cleanFrom.split('@')[1]}>`
  const lines = [
    `From: ${fromHdr}`,
    `To: ${cleanTo}`,
    `Subject: ${subjHdr}`,
    `Date: ${date.toUTCString()}`,
    `Message-ID: ${msgId}`,
  ]
  if (inReplyTo && /^<[^<>\r\n]+>$/.test(inReplyTo.trim())) {
    lines.push(`In-Reply-To: ${inReplyTo.trim()}`)
  }
  if (references && !/[\r\n]/.test(references)) {
    lines.push(`References: ${references.trim()}`)
  }
  lines.push(
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
  )
  const b64 = Buffer.from(String(body ?? ''), 'utf8').toString('base64')
  const wrapped = b64.replace(/.{1,76}/g, '$&\r\n')
  return { raw: `${lines.join('\r\n')}\r\n${wrapped}`, messageId: msgId }
}

/** Build a concise, professional Uzbek report across 1 or more accounts. */
export function buildGmailReportUz(accountResults) {
  const sections = []
  const spokenParts = []
  for (const acc of accountResults) {
    if (!acc.ok) {
      sections.push(`• ${acc.email}: tekshirib bo‘lmadi — ${acc.error}`)
      continue
    }
    const msgs = Array.isArray(acc.messages) ? acc.messages : []
    const unreadCount = Number(acc.unreadCount ?? msgs.filter((m) => m.unread).length)
    const urgent = msgs.filter((m) => m.category?.key === 'texnik_kritik')
    const sec = msgs.filter((m) => m.category?.key === 'xavfsizlik')
    const work = msgs.filter((m) => m.category?.key === 'ish_loyiha')
    const news = msgs.filter((m) => m.category?.key === 'yangilik_aksiya' || m.category?.key === 'shaxsiy')

    const header = `${acc.email} — ${unreadCount} ta o‘qilmagan xat (oxirgi ${msgs.length} tasi ko‘rildi):`
    const lines = [header]
    const fmt = (m) => {
      const fromShort = (m.fromName || m.fromEmail || 'Noma’lum').slice(0, 32)
      const subj = redactOtpCodes(m.subject || '(mavzusiz)').slice(0, 90)
      return `  - [${m.unread ? 'Yangi' : 'O‘qilgan'}] ${fromShort}: ${subj}`
    }
    if (urgent.length) {
      lines.push('  Shoshilinch / Texnik:')
      for (const m of urgent.slice(0, 4)) lines.push(fmt(m))
    }
    if (sec.length) {
      lines.push('  Xavfsizlik:')
      for (const m of sec.slice(0, 3)) lines.push(fmt(m))
    }
    if (work.length) {
      lines.push('  Ish / Loyiha:')
      for (const m of work.slice(0, 3)) lines.push(fmt(m))
    }
    if (news.length) {
      lines.push('  Yangilik / Boshqa:')
      for (const m of news.slice(0, 3)) lines.push(fmt(m))
    }
    if (msgs.length === 0) lines.push('  - Yangi xat topilmadi.')
    sections.push(lines.join('\n'))

    const shortName = acc.email.split('@')[0]
    if (urgent.length) {
      spokenParts.push(`${shortName} pochtasida ${unreadCount} ta o'qilmagan xat bor, shundan ${urgent.length} tasi shoshilinch texnik ogohlantirish`)
    } else {
      spokenParts.push(`${shortName} pochtasida ${unreadCount} ta o'qilmagan xat bor`)
    }
  }
  return {
    text: sections.join('\n\n'),
    spokenText: spokenParts.length ? `${spokenParts.join('. ')}.` : 'Pochtani tekshirib bo‘lmadi.',
  }
}
