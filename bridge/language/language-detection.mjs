/**
 * Fast, deterministic language & code-switching detector for:
 *   - uz-Latn  (Uzbek Latin)
 *   - uz-Cyrl  (Uzbek Cyrillic)
 *   - uz-ru    (Uzbek + Russian mixed speech)
 *   - uz-en    (Uzbek + English technical code-switching)
 *   - ru       (Russian)
 *   - en       (English)
 */

import {
  ENGLISH_MARKERS,
  PROTECTED_TERMS,
  RUSSIAN_MARKERS,
  TECH_ENGLISH_WORDS,
  UZBEK_CYRILLIC_CHARS,
  UZBEK_LATIN_MARKERS,
} from './terminology-dictionary.mjs'
import { normalizeUzbekApostrophes } from './uzbek-normalizer.mjs'

const UZ_LAT_SET = new Set(UZBEK_LATIN_MARKERS)
const RU_SET = new Set(RUSSIAN_MARKERS)
const EN_SET = new Set(ENGLISH_MARKERS)
const TECH_SET = new Set(TECH_ENGLISH_WORDS)
const APP_TERM_SET = new Set(PROTECTED_TERMS.map((t) => t.toLowerCase()))

const UZ_SUFFIX_RE = /(?:ning|dagi|larni|lardan|larga|lar|gan|yapman|yapti|imiz|ingiz|imning|sini|ni|ga|da|dan|ib|ish|qil|cha)$/i

export function detectLanguage(text) {
  const cleaned = normalizeUzbekApostrophes(String(text ?? '')).trim()
  if (!cleaned) {
    return {
      language: 'uz-Latn',
      script: 'latin',
      confidence: 0,
      mixed: false,
      latinRatio: 0,
      cyrillicRatio: 0,
      uzbekScore: 0,
      russianScore: 0,
      englishScore: 0,
      techTerms: [],
    }
  }

  const cyrCount = (cleaned.match(/[А-Яа-яЁёЎўҚқҒғҲҳ]/g) ?? []).length
  const latCount = (cleaned.match(/[A-Za-z]/g) ?? []).length
  const letterTotal = cyrCount + latCount
  const cyrillicRatio = letterTotal ? cyrCount / letterTotal : 0
  const latinRatio = letterTotal ? latCount / letterTotal : 0
  const hasUzbekCyrChar = UZBEK_CYRILLIC_CHARS.test(cleaned)

  const words = cleaned
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)

  let uzbekScore = hasUzbekCyrChar ? 3 : 0
  let russianScore = 0
  let englishScore = 0
  const techTerms = []

  for (const w of words) {
    const bare = w.replace(/'[a-z]{1,4}$/i, '') // e.g. Chrome'ni -> Chrome
    if (TECH_SET.has(bare) || TECH_SET.has(w)) {
      techTerms.push(bare)
    }
    if (UZ_LAT_SET.has(w) || UZ_LAT_SET.has(bare)) {
      uzbekScore += 2
    } else if (/^[a-z']+$/i.test(w) && UZ_SUFFIX_RE.test(w) && w.length >= 4 && !EN_SET.has(w)) {
      uzbekScore += 1
    }
    if (/[oOgG]'/.test(w)) uzbekScore += 1.5
    if (RU_SET.has(w)) russianScore += 2
    if (EN_SET.has(w)) englishScore += 2
  }

  // Case suffixes attached to English/Russian nouns (e.g. "Chrome'ni", "Excel'da", "окно'ни")
  if (/[A-Za-zА-Яа-яЁёЎўҚқҒғҲҳ]{2,}'(ni|da|ga|dan|ning|dagi|larni|ни|да|га|дан|нинг|даги|ларни)/i.test(cleaned)) {
    uzbekScore += 3
  }
  const hasAppTerm = words.some((w) => APP_TERM_SET.has(w.replace(/'[a-z]{1,4}$/i, '')))

  const uniqueTech = [...new Set(techTerms)]
  let language = 'uz-Latn'
  let script = 'latin'
  let mixed = false
  let confidence = 0.6

  if (cyrillicRatio >= 0.45 && latinRatio >= 0.12) {
    // Mixed Cyrillic + Latin: separate Uzbek+Russian/English from pure Russian + Latin app/tech names.
    script = 'mixed'
    if (hasUzbekCyrChar || uzbekScore >= 2) {
      mixed = true
      language = uniqueTech.length > 0 || englishScore > 0 ? 'uz-en' : 'uz-ru'
      confidence = 0.85
    } else if (russianScore >= 2 && uzbekScore === 0) {
      // Pure Russian sentence containing Latin product/tech words (e.g. "Открой Telegram." / "Открой Chrome.")
      language = 'ru'
      mixed = uniqueTech.length > 0 || hasAppTerm
      confidence = 0.86
    } else if (uniqueTech.length > 0) {
      // Uzbek Cyrillic (without exclusive ў/қ/ғ/ҳ) mixed with English tech term (e.g. "Янги Excel жадвал яратиб бер.")
      language = 'uz-en'
      mixed = true
      confidence = 0.8
    } else {
      mixed = true
      language = russianScore > uzbekScore ? 'uz-ru' : 'uz-Latn'
      confidence = 0.72
    }
  } else if (cyrillicRatio >= 0.5) {
    script = 'cyrillic'
    if (hasUzbekCyrChar) {
      if (russianScore >= 2) {
        language = 'uz-ru'
        mixed = true
        confidence = 0.84
      } else {
        language = 'uz-Cyrl'
        confidence = 0.92
      }
    } else if (russianScore >= 2 && uzbekScore === 0) {
      language = 'ru'
      confidence = 0.86
    } else if (uzbekScore > 0 && russianScore > 0) {
      language = 'uz-ru'
      mixed = true
      confidence = 0.78
    } else {
      language = russianScore > 0 ? 'ru' : 'uz-Cyrl'
      confidence = russianScore > 0 ? 0.74 : 0.62
    }
  } else {
    if (cyrCount > 0 && russianScore >= 2 && uzbekScore === 0) {
      // Short Russian command paired with a longer Latin app/tech name (e.g. "Открой Telegram.")
      script = 'mixed'
      language = 'ru'
      mixed = uniqueTech.length > 0 || hasAppTerm
      confidence = 0.84
    } else {
      script = 'latin'
      if (uzbekScore >= 2 && uniqueTech.length > 0) {
        language = 'uz-en'
        mixed = true
        confidence = 0.9
      } else if (uzbekScore >= 2 && englishScore >= 4 && englishScore > uzbekScore) {
        language = 'en'
        confidence = 0.8
      } else if (uzbekScore >= 1.5) {
        language = 'uz-Latn'
        confidence = Math.min(0.96, 0.68 + uzbekScore * 0.05)
      } else if (englishScore >= 2 || (englishScore > 0 && uniqueTech.length > 0)) {
        language = 'en'
        confidence = Math.min(0.94, 0.68 + englishScore * 0.06)
      } else if (uniqueTech.length > 0 && /'/.test(cleaned)) {
        language = 'uz-en'
        mixed = true
        confidence = 0.72
      } else {
        language = 'uz-Latn'
        confidence = 0.5
      }
    }
  }

  return {
    language,
    script,
    confidence: Number(confidence.toFixed(2)),
    mixed,
    latinRatio: Number(latinRatio.toFixed(2)),
    cyrillicRatio: Number(cyrillicRatio.toFixed(2)),
    uzbekScore,
    russianScore,
    englishScore,
    techTerms: uniqueTech,
  }
}
