/**
 * Controlled Uzbek Latin <-> Cyrillic transliteration.
 *
 * Strictly preserves:
 *   - URLs, emails, file paths, code blocks / inline backticks
 *   - Product, app, and brand names (Chrome, Excel, Antigravity, JARVIS, PDF...)
 *   - Numbers, dates, times, and technical acronyms
 */

import { PROTECTED_TERMS } from './terminology-dictionary.mjs'

const PROTECTED_PATTERN = new RegExp(
  [
    '`[^`]*`',
    'https?:\\/\\/\\S+',
    '[A-Za-z]:\\\\[^\\s,;]+',
    '\\/[\\w.-]+(?:\\/[\\w.-]+)+',
    '[\\w.+-]+@[\\w-]+\\.[\\w.-]+',
    ...PROTECTED_TERMS
      .slice()
      .sort((a, b) => b.length - a.length)
      .map((t) => `\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`),
  ].join('|'),
  'g',
)

function protectSegments(text) {
  const tokens = []
  const masked = text.replace(PROTECTED_PATTERN, (match) => {
    const key = `\uE000${tokens.length}\uE001`
    tokens.push(match)
    return key
  })
  return { masked, tokens }
}

function restoreSegments(text, tokens) {
  return text.replace(/\uE000(\d+)\uE001/g, (_, idx) => tokens[Number(idx)] ?? '')
}

function normalizeApostrophesForMap(s) {
  return s.replace(/[\u2018\u2019\u02BB\u02BC\u0060\u00B4]/g, "'")
}

// Cyrillic -> Latin (context-sensitive for е/ц/ъ/ь)
const CYR_TO_LAT = new Map([
  ['А', 'A'], ['а', 'a'],
  ['Б', 'B'], ['б', 'b'],
  ['В', 'V'], ['в', 'v'],
  ['Г', 'G'], ['г', 'g'],
  ['Ғ', "G'"], ['ғ', "g'"],
  ['Д', 'D'], ['д', 'd'],
  ['Ё', 'Yo'], ['ё', 'yo'],
  ['Ж', 'J'], ['ж', 'j'],
  ['З', 'Z'], ['з', 'z'],
  ['И', 'I'], ['и', 'i'],
  ['Й', 'Y'], ['й', 'y'],
  ['К', 'K'], ['к', 'k'],
  ['Қ', 'Q'], ['қ', 'q'],
  ['Л', 'L'], ['л', 'l'],
  ['М', 'M'], ['м', 'm'],
  ['Н', 'N'], ['н', 'n'],
  ['О', 'O'], ['о', 'o'],
  ['П', 'P'], ['п', 'p'],
  ['Р', 'R'], ['р', 'r'],
  ['С', 'S'], ['с', 's'],
  ['Т', 'T'], ['т', 't'],
  ['У', 'U'], ['у', 'u'],
  ['Ў', "O'"], ['ў', "o'"],
  ['Ф', 'F'], ['ф', 'f'],
  ['Х', 'X'], ['х', 'x'],
  ['Ҳ', 'H'], ['ҳ', 'h'],
  ['Ч', 'Ch'], ['ч', 'ch'],
  ['Ш', 'Sh'], ['ш', 'sh'],
  ['Ъ', "'"], ['ъ', "'"],
  ['Ь', ''], ['ь', ''],
  ['Э', 'E'], ['э', 'e'],
  ['Ю', 'Yu'], ['ю', 'yu'],
  ['Я', 'Ya'], ['я', 'ya'],
  ['Ы', 'I'], ['ы', 'i'],
  ['Щ', 'Sh'], ['щ', 'sh'],
])

const VOWELS_CYR = /[АаЕеЁёИиОоУуЎўЭэЮюЯя]/

export function cyrillicToLatin(text) {
  if (!text) return ''
  const { masked, tokens } = protectSegments(String(text))
  let out = ''
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i]
    const prev = i > 0 ? masked[i - 1] : ''
    const isStart = i === 0 || !/[А-Яа-яЁёЎўҚқҒғҲҳ]/.test(prev)
    if (ch === 'Е' || ch === 'е') {
      const upper = ch === 'Е'
      out += isStart || VOWELS_CYR.test(prev) || prev === 'ъ' || prev === 'ь'
        ? (upper ? 'Ye' : 'ye')
        : (upper ? 'E' : 'e')
      continue
    }
    if (ch === 'Ц' || ch === 'ц') {
      const upper = ch === 'Ц'
      out += isStart || !VOWELS_CYR.test(prev)
        ? (upper ? 'S' : 's')
        : (upper ? 'Ts' : 'ts')
      continue
    }
    out += CYR_TO_LAT.has(ch) ? CYR_TO_LAT.get(ch) : ch
  }
  return restoreSegments(out, tokens)
}

// Latin -> Cyrillic (digraphs checked before single letters)
const LAT_DIGRAPHS = [
  ["O'", 'Ў'], ["o'", 'ў'],
  ["G'", 'Ғ'], ["g'", 'ғ'],
  ['SH', 'Ш'], ['Sh', 'Ш'], ['sh', 'ш'],
  ['CH', 'Ч'], ['Ch', 'Ч'], ['ch', 'ч'],
  ['YA', 'Я'], ['Ya', 'Я'], ['ya', 'я'],
  ['YO', 'Ё'], ['Yo', 'Ё'], ['yo', 'ё'],
  ['YU', 'Ю'], ['Yu', 'Ю'], ['yu', 'ю'],
  ['YE', 'Е'], ['Ye', 'Е'], ['ye', 'е'],
  ['TS', 'Ц'], ['Ts', 'Ц'], ['ts', 'ц'],
]

const LAT_SINGLE = new Map([
  ['A', 'А'], ['a', 'а'],
  ['B', 'Б'], ['b', 'б'],
  ['D', 'Д'], ['d', 'д'],
  ['F', 'Ф'], ['f', 'ф'],
  ['G', 'Г'], ['g', 'г'],
  ['H', 'Ҳ'], ['h', 'ҳ'],
  ['I', 'И'], ['i', 'и'],
  ['J', 'Ж'], ['j', 'ж'],
  ['K', 'К'], ['k', 'к'],
  ['L', 'Л'], ['l', 'л'],
  ['M', 'М'], ['m', 'м'],
  ['N', 'Н'], ['n', 'н'],
  ['O', 'О'], ['o', 'о'],
  ['P', 'П'], ['p', 'п'],
  ['Q', 'Қ'], ['q', 'қ'],
  ['R', 'Р'], ['r', 'р'],
  ['S', 'С'], ['s', 'с'],
  ['T', 'Т'], ['t', 'т'],
  ['U', 'У'], ['u', 'у'],
  ['V', 'В'], ['v', 'в'],
  ['X', 'Х'], ['x', 'х'],
  ['Y', 'Й'], ['y', 'й'],
  ['Z', 'З'], ['z', 'з'],
  ['C', 'С'], ['c', 'с'],
  ['W', 'В'], ['w', 'в'],
])

export function latinToCyrillic(text) {
  if (!text) return ''
  const { masked, tokens } = protectSegments(String(text))
  const norm = normalizeApostrophesForMap(masked)
  let out = ''
  let i = 0
  while (i < norm.length) {
    let matched = false
    for (const [lat, cyr] of LAT_DIGRAPHS) {
      if (norm.startsWith(lat, i)) {
        out += cyr
        i += lat.length
        matched = true
        break
      }
    }
    if (matched) continue

    const ch = norm[i]
    const prev = i > 0 ? norm[i - 1] : ''
    const isStart = i === 0 || !/[A-Za-z']/.test(prev)
    if (ch === 'E' || ch === 'e') {
      out += isStart ? (ch === 'E' ? 'Э' : 'э') : (ch === 'E' ? 'Е' : 'е')
      i++
      continue
    }
    if (ch === "'") {
      // Tutuq belgisi between letters becomes ъ; case suffixes like Chrome'ni keep clean separation.
      const next = i + 1 < norm.length ? norm[i + 1] : ''
      if (/[A-Za-z]/.test(prev) && /[A-Za-z]/.test(next)) {
        out += 'ъ'
      } else {
        out += "'"
      }
      i++
      continue
    }
    out += LAT_SINGLE.has(ch) ? LAT_SINGLE.get(ch) : ch
    i++
  }
  return restoreSegments(out, tokens)
}

export function convertUzbekScript(text, targetScript) {
  if (targetScript === 'uz-Cyrl') return latinToCyrillic(text)
  if (targetScript === 'uz-Latn') return cyrillicToLatin(text)
  return String(text ?? '')
}
