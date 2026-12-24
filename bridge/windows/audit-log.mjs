/**
 * Append-only redacted audit logger for JARVIS Windows & local tool actions.
 *
 * Security invariants:
 *   - Every tool attempt (allowed, denied, timed out, failed) is logged.
 *   - Secret values are scrubbed via `redactSecrets()` before writing.
 *   - Bounded in-memory ring buffer + append-only JSONL disk persistence.
 */

import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { redactSecrets } from '../ai/errors.mjs'

const MAX_MEMORY_ENTRIES = 250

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
        ? { verification: redactSecrets(JSON.stringify(verification), secrets).slice(0, 300) }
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

  count() {
    return this.entries.length
  }
}
