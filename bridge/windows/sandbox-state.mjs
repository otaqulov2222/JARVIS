/**
 * Strict reader & validator for ~/.jarvis/sandbox-state.json.
 *
 * Defends against:
 *   - UTF-8 BOM (EF BB BF) emitted by Windows PowerShell 5.1 Set-Content -Encoding UTF8
 *   - Leading garbage lines / prefixes (e.g. "1\n[...]")
 *   - Array-wrapped or non-object JSON documents
 *   - Missing or wrong-typed schema fields
 *   - Truncated / mid-write transient files (via bounded retry)
 */

import { readFileSync } from 'node:fs'

function formatCtx(filePath) {
  return filePath ? ` [${filePath}]` : ''
}

export function parseSandboxState(raw, { filePath = '' } = {}) {
  const ctx = formatCtx(filePath)
  if (typeof raw !== 'string') {
    throw new Error(`Malformed sandbox state${ctx}: expected string content.`)
  }
  const hadBom = raw.startsWith('\uFEFF')
  // Remove exactly one leading U+FEFF UTF-8 BOM if present, then trim only ASCII whitespace
  // so a second stray U+FEFF is NOT silently swallowed by String.prototype.trim().
  const withoutBom = hadBom ? raw.slice(1) : raw
  const cleaned = withoutBom.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '')
  if (!cleaned) {
    throw new Error(`Malformed sandbox state${ctx}: file is empty (bom=${hadBom}, rawBytes=${Buffer.byteLength(raw, 'utf8')}).`)
  }
  if (!cleaned.startsWith('{') || !cleaned.endsWith('}')) {
    throw new Error(
      `Malformed sandbox state${ctx}: expected a single JSON object (bom=${hadBom}, startsWith=${JSON.stringify(cleaned.slice(0, 20))}).`,
    )
  }

  let parsed
  try {
    parsed = JSON.parse(cleaned)
  } catch (err) {
    throw new Error(
      `Malformed sandbox state${ctx}: invalid JSON (${err.message}; bom=${hadBom}, preview=${JSON.stringify(cleaned.slice(0, 40))}).`,
    )
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Malformed sandbox state${ctx}: root value must be a JSON object.`)
  }

  // Strict schema validation (preserves exact existing schema).
  const reqStrings = ['title', 'buttonText', 'textValue', 'comboSelected', 'updatedAt']
  for (const k of reqStrings) {
    if (typeof parsed[k] !== 'string') {
      throw new Error(`Malformed sandbox state${ctx}: field "${k}" must be a string.`)
    }
  }
  const reqInts = ['pid', 'hwnd', 'buttonClicks']
  for (const k of reqInts) {
    if (!Number.isInteger(parsed[k]) || parsed[k] < (k === 'buttonClicks' ? 0 : 1)) {
      throw new Error(`Malformed sandbox state${ctx}: field "${k}" must be a valid integer.`)
    }
  }
  const reqBools = ['checkBoxChecked', 'radioSelected', 'comboDroppedDown', 'treeExpanded']
  for (const k of reqBools) {
    if (typeof parsed[k] !== 'boolean') {
      throw new Error(`Malformed sandbox state${ctx}: field "${k}" must be a boolean.`)
    }
  }

  return parsed
}

export async function readSandboxState(filePath, { retries = 3, delayMs = 40 } = {}) {
  let lastErr
  for (let i = 0; i <= retries; i++) {
    try {
      const raw = readFileSync(filePath, 'utf8')
      return parseSandboxState(raw, { filePath })
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        throw new Error(`Missing sandbox state file [${filePath}]: file does not exist.`)
      }
      lastErr = err
      if (i < retries) {
        await new Promise((r) => setTimeout(r, delayMs))
      }
    }
  }
  throw lastErr
}
