/**
 * Append-only redacted audit logger for JARVIS Windows & local tool actions.
 *
 * Security invariants:
 *   - Every tool attempt (allowed, denied, timed out, failed) is logged.
 *   - Secret values are scrubbed via `redactSecrets()` before writing.
 *   - Bounded in-memory ring buffer + append-only JSONL disk persistence.
 */

import { appendFileSync, existsSync, mkdirSync, openSync, readSync, closeSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { redactSecrets } from '../ai/errors.mjs'

const MAX_MEMORY_ENTRIES = 250
const MAX_VERIFICATION_JSON_CHARS = 900
const AUDIT_TAIL_READ_BYTES = 256 * 1024

function extractRecipientFromEntry(entry) {
  if (!entry || entry.tool !== 'telegram_send_message') return null
  if (entry.status !== 'ok' || entry.state !== 'verified') return null
  let ver = null
  const rawVer = typeof entry.verification === 'string' ? entry.verification : null
  try {
    ver = rawVer != null ? JSON.parse(rawVer) : entry.verification
  } catch {
    // Legacy entries created before MAX_VERIFICATION_JSON_CHARS was raised may be truncated at 300 chars.
    if (
      rawVer &&
      /"verified"\s*:\s*true\b/.test(rawVer) &&
      /"state"\s*:\s*"verified"/.test(rawVer) &&
      !/"deliveryStatus"\s*:\s*"(?!DELIVERED_VERIFIED)[^"]*"/.test(rawVer)
    ) {
      const ntMatch = /"normalizedTitle"\s*:\s*"([^"]{1,120})"/.exec(rawVer)
      ver = {
        verified: true,
        state: 'verified',
        ...(ntMatch ? { binding: { normalizedTitle: ntMatch[1] } } : {}),
      }
    } else {
      ver = null
    }
  }
  if (!ver || ver.verified !== true) return null
  if (ver.deliveryStatus && ver.deliveryStatus !== 'DELIVERED_VERIFIED') return null

  let contact = null
  let isSelfChat = false
  if (ver.recipient && typeof ver.recipient === 'object' && typeof ver.recipient.contact === 'string') {
    contact = ver.recipient.contact.trim()
    isSelfChat = Boolean(ver.recipient.isSelfChat)
  } else if (typeof ver.recipient === 'string' && ver.recipient.trim()) {
    contact = ver.recipient.trim()
    isSelfChat = Boolean(ver.isSelfChat)
  }
  // Fallback strictly for older audit entries recorded before `verification.recipient` existed.
  // Never reads, returns, or persists message contents!
  if (!contact && typeof entry.argsPreview === 'string') {
    try {
      const parsedArgs = JSON.parse(entry.argsPreview)
      const c = parsedArgs?.contact ?? parsedArgs?.contact_name ?? ''
      if (typeof c === 'string' && c.trim()) {
        contact = c.trim()
        isSelfChat = Boolean(parsedArgs?.isSelfChat)
      }
    } catch {
      const m = /"(?:contact|contact_name)"\s*:\s*"([^"]{1,100})"/.exec(entry.argsPreview)
      if (m) contact = m[1].trim()
    }
  }
  if (!contact && ver.binding?.normalizedTitle && typeof ver.binding.normalizedTitle === 'string') {
    const nt = ver.binding.normalizedTitle.trim()
    if (nt && nt !== 'telegram') contact = nt
  }
  if (!contact) return null
  return {
    contact,
    isSelfChat,
    verifiedAt: entry.at ?? null,
    source: 'audit_log',
  }
}

export class AuditLogger {
  constructor({ filePath = null, extraSecrets = () => [] } = {}) {
    this.filePath = filePath
    this.extraSecrets = extraSecrets
    this.entries = []
    if (this.filePath) {
      try {
        mkdirSync(dirname(this.filePath), { recursive: true })
      } catch {
        /* non-fatal */
      }
    }
  }

  record({
    tool,
    risk = 'unknown',
    decision = 'unknown',
    state = null,
    status = 'unknown',
    durationMs = 0,
    args = {},
    verification = null,
    error = null,
    source = 'local',
  }) {
    const secrets = this.extraSecrets()
    let argsPreview = '{}'
    try {
      argsPreview = redactSecrets(JSON.stringify(args ?? {}), secrets).slice(0, 400)
    } catch {
      argsPreview = '[unserializable]'
    }

    const entry = {
      at: new Date().toISOString(),
      tool: String(tool ?? 'unknown'),
      source,
      risk,
      decision,
      ...(state != null ? { state: String(state) } : {}),
      status,
      durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
      argsPreview,
      ...(verification != null
        ? { verification: redactSecrets(JSON.stringify(verification), secrets).slice(0, MAX_VERIFICATION_JSON_CHARS) }
        : {}),
      ...(error != null ? { error: redactSecrets(String(error), secrets).slice(0, 300) } : {}),
    }

    this.entries.push(entry)
    if (this.entries.length > MAX_MEMORY_ENTRIES) this.entries.shift()

    if (this.filePath) {
      try {
        appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, 'utf8')
      } catch {
        /* non-fatal */
      }
    }

    return entry
  }

  recent(limit = 50) {
    return this.entries.slice(-Math.min(MAX_MEMORY_ENTRIES, Math.max(1, Number(limit) || 50)))
  }

  /**
   * Recover the most recent DELIVERED_VERIFIED Telegram recipient identifier
   * (contact name ONLY — never message contents, chat histories, or secrets).
   */
  getLastVerifiedTelegramRecipient() {
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      const hit = extractRecipientFromEntry(this.entries[i])
      if (hit) return hit
    }
    if (!this.filePath || !existsSync(this.filePath)) return null
    let fd = null
    try {
      const st = statSync(this.filePath)
      const size = st.size
      if (size <= 0) return null
      const readLen = Math.min(size, AUDIT_TAIL_READ_BYTES)
      const start = Math.max(0, size - readLen)
      const buf = Buffer.alloc(readLen)
      fd = openSync(this.filePath, 'r')
      const bytesRead = readSync(fd, buf, 0, readLen, start)
      const text = buf.subarray(0, bytesRead).toString('utf8')
      const lines = text.split(/\r?\n/)
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i].trim()
        if (!line || !line.includes('telegram_send_message')) continue
        try {
          const entry = JSON.parse(line)
          const hit = extractRecipientFromEntry(entry)
          if (hit) return hit
        } catch {
          /* skip partial leading or corrupt line */
        }
      }
    } catch {
      return null
    } finally {
      if (fd !== null) {
        try { closeSync(fd) } catch { /* ignore */ }
      }
    }
    return null
  }

  count() {
    return this.entries.length
  }
}
