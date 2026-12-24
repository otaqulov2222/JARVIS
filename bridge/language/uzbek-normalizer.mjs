/**
 * Uzbek text normalizer:
 *   - Canonicalizes all Uzbek apostrophe glyphs (’, ʻ, ʼ, ‘, `) to ASCII `'`
 *     outside URLs/paths/code.
 *   - Fixes common conversational / ASR spelling variations without altering
 *     technical identifiers, filenames, URLs, numbers, or dates.
 *   - Optionally provides a Latin-script normalized form for Cyrillic inputs
 *     while keeping `original` intact.
 */

import { SPELLING_VARIANTS } from './terminology-dictionary.mjs'
import { cyrillicToLatin } from './uzbek-transliteration.mjs'

const APOSTROPHE_VARIANTS = /[\u2018\u2019\u02BB\u02BC\u02B9\u2032\u0060\u00B4]/g
const PRESERVE_RE = /(`[^`]*`|https?:\/\/\S+|[A-Za-z]:\\[^\s,;]+|\/[\w.-]+(?:\/[\w.-]+)+|[\w.+-]+@[\w-]+\.[\w.-]+)/g

export function normalizeUzbekApostrophes(text) {
  return String(text ?? '').replace(APOSTROPHE_VARIANTS, "'")
}

export function normalizeUzbekText(text, { transliterateCyrillic = false } = {}) {
  const original = String(text ?? '')
  if (!original.trim()) {
    return { original, normalized: '', searchText: '', variantsApplied: 0, preservedEntities: [] }
  }

  const preservedEntities = []
  const tokens = []
  let working = original.replace(PRESERVE_RE, (m) => {
    preservedEntities.push(m)
    const key = `\uE002${tokens.length}\uE003`
    tokens.push(m)
    return key
  })

  working = normalizeUzbekApostrophes(working)
    .replace(/\uFEFF/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s+([,.;!?])/g, '$1')
    .trim()

  let variantsApplied = 0
  for (const [pattern, replacement] of SPELLING_VARIANTS) {
    working = working.replace(pattern, () => {
      variantsApplied++
      return replacement
    })
  }

  // Collapse accidental repeated apostrophes inside o''/g''
  working = working.replace(/([oOgG])'{2,}/g, "$1'")

  const normalized = working.replace(/\uE002(\d+)\uE003/g, (_, idx) => tokens[Number(idx)] ?? '')
  const searchText = transliterateCyrillic ? cyrillicToLatin(normalized) : normalized

  return {
    original,
    normalized,
    searchText,
    variantsApplied,
    preservedEntities,
  }
}
