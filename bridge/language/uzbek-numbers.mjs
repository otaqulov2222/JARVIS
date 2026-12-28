/**
 * Natural Uzbek Number-to-Words & Spoken-Text Verbalizer for TTS (Gapiring Edge v2, ElevenLabs, etc.).
 *
 * Converts raw digits, decimals, dates, times, ordinals, percentages, units,
 * currencies, ranges, phone numbers, and list markers into smooth, human-like
 * spoken Uzbek Latin prose (with ASCII `'` apostrophes matching Gapiring's tokenizer).
 *
 * Zero external dependencies. Never mutates UI text — used strictly on `spokenText`.
 */

const ONES = ['', 'bir', 'ikki', 'uch', "to'rt", 'besh', 'olti', 'yetti', 'sakkiz', "to'qqiz"]
const TENS = ['', "o'n", 'yigirma', "o'ttiz", 'qirq', 'ellik', 'oltmish', 'yetmish', 'sakson', "to'qson"]
const SCALES = ['', 'ming', 'million', 'milliard', 'trillion']

const MONTHS_UZ = [
  '',
  'yanvar',
  'fevral',
  'mart',
  'aprel',
  'may',
  'iyun',
  'iyul',
  'avgust',
  'sentyabr',
  'oktyabr',
  'noyabr',
  'dekabr',
]

const VOWELS = new Set(['a', 'e', 'i', 'o', 'u'])

function convertUnder1000(n) {
  const num = Math.floor(Math.abs(n))
  if (num === 0) return ''
  const parts = []
  const h = Math.floor(num / 100)
  const rem = num % 100
  if (h > 0) {
    // Natural Uzbek: 100 = "yuz", 200 = "ikki yuz", 300 = "uch yuz"
    parts.push(h === 1 ? 'yuz' : `${ONES[h]} yuz`)
  }
  if (rem > 0) {
    const t = Math.floor(rem / 10)
    const o = rem % 10
    if (t > 0) parts.push(TENS[t])
    if (o > 0) parts.push(ONES[o])
  }
  return parts.join(' ')
}

/**
 * Convert an integer (0 .. 999,999,999,999,999) into natural Uzbek words.
 * Examples:
 *   0 -> "nol"
 *   100 -> "yuz"
 *   1000 -> "ming"
 *   2026 -> "ikki ming yigirma olti"
 *   1000000 -> "bir million"
 */
export function numberToUzbekWords(value) {
  const str = String(value ?? '').replace(/[\s,_]/g, '')
  if (!/^-?\d+$/.test(str)) return String(value ?? '')
  const negative = str.startsWith('-')
  const digits = negative ? str.slice(1) : str

  // Very long unseparated numbers (e.g. IDs / 13+ digits): read digit by digit cleanly
  if (digits.length > 15) {
    const spoken = digits.split('').map((d) => (d === '0' ? 'nol' : ONES[Number(d)])).join(' ')
    return negative ? `minus ${spoken}` : spoken
  }

  let num = BigInt(digits)
  if (num === 0n) return 'nol'

  const groups = []
  let scaleIdx = 0
  while (num > 0n) {
    const chunk = Number(num % 1000n)
    if (chunk > 0) {
      const words = convertUnder1000(chunk)
      const scale = SCALES[scaleIdx] ?? ''
      if (scaleIdx === 1 && chunk === 1) {
        // Natural Uzbek: 1000 = "ming", 1250 = "ming ikki yuz ellik" (NOT "bir ming")
        groups.unshift('ming')
      } else if (scale) {
        groups.unshift(`${words} ${scale}`)
      } else {
        groups.unshift(words)
      }
    }
    num /= 1000n
    scaleIdx++
  }

  const out = groups.join(' ')
  return negative ? `minus ${out}` : out
}

/**
 * Convert an integer into natural Uzbek ordinal form (`-nchi` after vowel, `-inchi` after consonant).
 * Examples: 1 -> "birinchi", 2 -> "ikkinchi", 6 -> "oltinchi", 20 -> "yigirmanchi", 50 -> "ellikinchi", 2026 -> "ikki ming yigirma oltinchi"
 */
export function toUzbekOrdinal(value) {
  const card = numberToUzbekWords(value)
  if (!card || card === String(value ?? '')) return card
  const lastChar = card[card.length - 1]?.toLowerCase() ?? ''
  return VOWELS.has(lastChar) ? `${card}nchi` : `${card}inchi`
}

/** Read decimal digits preserving leading zeros ("05" -> "nol besh", "5" -> "besh"). */
function readDecimalFraction(frac) {
  const f = String(frac ?? '')
  if (!f) return ''
  if (/^0+$/.test(f)) return ''
  if (f.startsWith('0') || f.length > 2) {
    return f.split('').map((d) => (d === '0' ? 'nol' : ONES[Number(d)])).join(' ')
  }
  return numberToUzbekWords(f)
}

/** Read a decimal or integer token (handles "17.5", "17,5", "15 000", "15,000", "-3.2"). */
export function readNumericToken(raw) {
  const s = String(raw ?? '').trim()
  // Thousand-separated integer: "15 000" or "15,000" or "1 250 000"
  if (/^-?\d{1,3}(?:[\s,]\d{3})+$/.test(s)) {
    return numberToUzbekWords(s.replace(/[\s,]/g, ''))
  }
  // Decimal with dot or comma: "17.5" or "17,5" or "2.05"
  const dec = /^(-?\d+)[.,](\d+)$/.exec(s)
  if (dec) {
    const intPart = numberToUzbekWords(dec[1])
    const fracPart = readDecimalFraction(dec[2])
    return fracPart ? `${intPart} butun ${fracPart}` : intPart
  }
  return numberToUzbekWords(s)
}

/** Read phone number segments naturally in Uzbek (e.g. "+998 90 123 45 67"). */
function readPhoneNumber(raw) {
  const trimmed = String(raw ?? '').trim()
  const hasPlus = trimmed.startsWith('+')
  const groups = trimmed.replace(/^\+/, '').split(/[\s\-()]+/).filter(Boolean)
  if (groups.length === 1 && groups[0].length >= 9) {
    // Unspaced Uzbekistan number: 998901234567 -> 998, 90, 123, 45, 67
    const d = groups[0]
    if (d.startsWith('998') && d.length === 12) {
      return `${hasPlus ? 'plyus ' : ''}${numberToUzbekWords(d.slice(0, 3))}, ${numberToUzbekWords(d.slice(3, 5))}, ${numberToUzbekWords(d.slice(5, 8))}, ${numberToUzbekWords(d.slice(8, 10))}, ${numberToUzbekWords(d.slice(10, 12))}`
    }
    return `${hasPlus ? 'plyus ' : ''}${d.split('').map((c) => (c === '0' ? 'nol' : ONES[Number(c)])).join(' ')}`
  }
  const spokenGroups = groups.map((g) => {
    if (g.startsWith('0') && g.length > 1) {
      return g.split('').map((c) => (c === '0' ? 'nol' : ONES[Number(c)])).join(' ')
    }
    return numberToUzbekWords(g)
  })
  return `${hasPlus ? 'plyus ' : ''}${spokenGroups.join(', ')}`
}

const UNIT_REPLACEMENTS = [
  ['Gbps', 'gigabit'],
  ['Mbps', 'megabit'],
  ['Kbps', 'kilobit'],
  ['GB', 'gigabayt'],
  ['MB', 'megabayt'],
  ['KB', 'kilobayt'],
  ['TB', 'terabayt'],
  ['GHz', 'gigagerts'],
  ['MHz', 'megagerts'],
  ['kHz', 'kilogerts'],
  ['Hz', 'gerts'],
  ['ms', 'millisekund'],
  ['fps', 'kadr'],
  ['km/h', 'kilometr soatiga'],
  ['km', 'kilometr'],
  ['sm', 'santimetr'],
  ['mm', 'millimetr'],
  ['kg', 'kilogramm'],
  ['gr', 'gramm'],
  ['sek', 'soniya'],
  ['daq', 'daqiqa'],
  ['min', 'daqiqa'],
  ['soat', 'soat'],
  ['kun', 'kun'],
  ['oy', 'oy'],
  ['yil', 'yil'],
]

function buildUnitRegex(unit) {
  const esc = unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\p{L}\\d])(-?\\d+(?:[.,]\\d+)?|-?\\d{1,3}(?:[\\s,]\\d{3})+)\\s*${esc}(?=$|[^\\p{L}\\p{N}])`, 'giu')
}

const COMPILED_UNITS = UNIT_REPLACEMENTS.map(([unit, word]) => [buildUnitRegex(unit), word])

/**
 * Verbalize all numbers, dates, times, currencies, percentages, units, ordinals,
 * ranges, phone numbers, and list markers in Uzbek text into natural spoken words.
 */
export function verbalizeUzbekNumbers(input) {
  let s = String(input ?? '')
  if (!s || !/\d/.test(s)) return s

  // 1. Phone numbers (+998 90 123 45 67, +998901234567)
  s = s.replace(/\+\d{1,3}(?:[\s\-()]*\d{2,4}){2,5}(?=$|[^\d])/g, (m) => readPhoneNumber(m))

  // 2. ISO dates: 2026-12-28 -> ikki ming yigirma oltinchi yil yigirma sakkizinchi dekabr
  s = s.replace(/\b((?:19|20)\d{2})-(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])\b/g, (_, y, mo, d) => {
    const monthName = MONTHS_UZ[Number(mo)]
    return `${toUzbekOrdinal(y)} yil ${toUzbekOrdinal(d)} ${monthName}`
  })

  // 3. Dot/slash dates: 28.12.2026 or 28/12/2026
  s = s.replace(/\b(0?[1-9]|[12]\d|3[01])[./](0?[1-9]|1[0-2])[./]((?:19|20)\d{2})\b/g, (_, d, mo, y) => {
    const monthName = MONTHS_UZ[Number(mo)]
    return `${toUzbekOrdinal(d)} ${monthName} ${toUzbekOrdinal(y)} yil`
  })

  // 3b. Short day.month date (e.g. "28.12", "01.05") before decimal parsing so "28.12" NEVER reads as "yigirma sakkiz butun o'n ikki"!
  s = s.replace(/\b(0?[1-9]|[12]\d|3[01])\.(0[1-9]|1[0-2])(?=\s|$|[\],;!?)])/g, (_, d, mo) => {
    const monthName = MONTHS_UZ[Number(mo)]
    return `${toUzbekOrdinal(d)} ${monthName}`
  })

  // 3c. Football/match scores like "1:1", "2:0", "3:2" -> "birga bir", "ikkiga nol", "uchga ikki"
  s = s.replace(/(^|[\s([,])(\d{1,2}):(\d{1,2})(?=$|[\s.,!?;:)\]])/g, (full, pre, a, b) => {
    // Only treat as score when second part is NOT 2 digits (times like "09:41", "00:00" go to step 5!).
    if (b.length === 2) return full
    const aWord = numberToUzbekWords(a)
    const last = aWord[aWord.length - 1]?.toLowerCase() ?? ''
    const suf = last === 'k' || last === 'q' ? 'ka' : 'ga'
    return `${pre}${aWord}${suf} ${numberToUzbekWords(b)}`
  })

  // 4. Multi-segment versions: v2.3.7 or 2.3.7 -> ikki nuqta uch nuqta yetti
  s = s.replace(/\bv?(\d+)\.(\d+)\.(\d+(?:\.\d+)*)\b/gi, (_, a, b, rest) => {
    const segs = [a, b, ...rest.split('.')].map((x) => numberToUzbekWords(x))
    return segs.join(' nuqta ')
  })

  // 5. Times: 09:41 / 09:05 / 09:00 / 14:30:15 (avoid double "soat soat")
  s = s.replace(/(?:(soat)\s+)?\b([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?\b/gi, (_, hasSoat, hh, mm, ss) => {
    const hWord = numberToUzbekWords(hh)
    const mNum = Number(mm)
    const mWord = mNum === 0
      ? ''
      : (mm.startsWith('0') ? `nol ${numberToUzbekWords(mm)}` : numberToUzbekWords(mm))
    const sWord = ss && Number(ss) > 0
      ? `, ${ss.startsWith('0') ? `nol ${numberToUzbekWords(ss)}` : numberToUzbekWords(ss)} soniya`
      : ''
    const core = [hWord, mWord].filter(Boolean).join(' ')
    return `${hasSoat ? 'soat ' : 'soat '}${core}${sWord}`.trim()
  })

  // 6. Temperatures: 24°C / 24 °C / -5°C
  s = s.replace(/(-?\d+(?:[.,]\d+)?)\s*°\s*C\b/gi, (_, n) => `${readNumericToken(n)} gradus`)
  s = s.replace(/(-?\d+(?:[.,]\d+)?)\s*°/g, (_, n) => `${readNumericToken(n)} gradus`)

  // 7. Currencies: $100, 100$, €50, 50€, 50 000 so'm
  s = s.replace(/\$\s*(\d{1,3}(?:[\s,]\d{3})*|\d+(?:[.,]\d+)?)/g, (_, n) => `${readNumericToken(n)} dollar`)
  s = s.replace(/(\d{1,3}(?:[\s,]\d{3})*|\d+(?:[.,]\d+)?)\s*\$/g, (_, n) => `${readNumericToken(n)} dollar`)
  s = s.replace(/€\s*(\d{1,3}(?:[\s,]\d{3})*|\d+(?:[.,]\d+)?)/g, (_, n) => `${readNumericToken(n)} yevro`)
  s = s.replace(/(\d{1,3}(?:[\s,]\d{3})*|\d+(?:[.,]\d+)?)\s*€/g, (_, n) => `${readNumericToken(n)} yevro`)

  // 8. Percentages (including decimal like 14.1% and attached suffix like 80%ga)
  s = s.replace(/(-?\d+(?:[.,]\d+)?)\s*%(ga|da|dan|ni|lik|gacha)?/gi, (_, n, suf = '') => {
    return `${readNumericToken(n)} foiz${suf ? suf.toLowerCase() : ''}`
  })

  // 9. Fractions / ratios like "17.5 / 63.8" or "2 / 3" (keep spaces around slash natural)
  s = s.replace(/(\d+(?:[.,]\d+)?)\s*\/\s*(\d+(?:[.,]\d+)?)/g, (_, a, b) => {
    return `${readNumericToken(a)} dan ${readNumericToken(b)}`
  })

  // 9b. Numeric ranges BEFORE unit matching so "10-15 kun" NEVER becomes "10 minus o'n besh kun"!
  s = s.replace(/\b(\d+)\s*[–-]\s*(\d+)\b/g, (_, a, b) => {
    return `${numberToUzbekWords(a)} dan ${numberToUzbekWords(b)} gacha`
  })

  // 10. Numeric units (GB, MB, KB, TB, ms, kHz, km, kg, ...)
  for (const [re, word] of COMPILED_UNITS) {
    s = s.replace(re, (_, n) => `${readNumericToken(n)} ${word}`)
  }
  // Standalone memory units left after slash ratios (e.g. "17.5 / 63.8 GB")
  s = s
    .replace(/\bGB\b/g, 'gigabayt')
    .replace(/\bMB\b/g, 'megabayt')
    .replace(/\bKB\b/g, 'kilobayt')
    .replace(/\bTB\b/g, 'terabayt')
    .replace(/\bCPU\b/g, 'protsessor')
    .replace(/\bRAM\b/g, 'operativ xotira')
  // Short "s" only when strictly seconds (e.g. "2.5 s" or "5s" after space/start)
  s = s.replace(/(^|[\s(])(\d+(?:[.,]\d+)?)\s*s(?=$|[\s.,!?;:)])/g, (_, lead, n) => `${lead}${readNumericToken(n)} soniya`)

  // 11. List markers at line start: "1. Toshkentda..." -> "Birinchi, Toshkentda..."
  s = s.replace(/(^|\n)\s*(\d{1,2})\.\s+/g, (_, lead, n) => {
    const ord = toUzbekOrdinal(n)
    const cap = ord ? ord[0].toUpperCase() + ord.slice(1) : n
    return `${lead}${cap}, `
  })

  // 12. Ordinals: "2026-yil", "2026-yilda", "28-dekabr", "17-tur", "1-o'rin", "3-chi", "5-inchi"
  s = s.replace(/\b(\d+)-(?:in)?chi\b/gi, (_, n) => toUzbekOrdinal(n))
  s = s.replace(/\b(\d+)-((?:yil|oy|kun|qavat|dars|sinf|bo['']lim|qism|o['']rin|raqam|band|sahifa|bosqich|tur|yanvar|fevral|mart|aprel|may|iyun|iyul|avgust|sentyabr|oktyabr|noyabr|dekabr)\w*)/gi, (_, n, noun) => {
    return `${toUzbekOrdinal(n)} ${noun}`
  })
  // Trailing standalone ordinal hyphen like "2- "
  s = s.replace(/\b(\d+)-(?=\s|$|[.,!?;:])/g, (_, n) => toUzbekOrdinal(n))

  // 13. Natural Uzbek counter "-ta": "3 ta" -> "uchta", "20 ta" -> "yigirmata"
  s = s.replace(/\b(\d{1,3}(?:[\s,]\d{3})*|\d+)\s*-?\s*ta\b/gi, (_, n) => {
    return `${numberToUzbekWords(n)}ta`
  })

  // 14. Attached Uzbek case suffixes: "10dan", "5ga", "-7 dan", "3da", "2ni", "100ga"
  s = s.replace(/(^|[^\p{L}\d])(-?\d+)\s*['’ʻʼ-]?\s*(dan|ga|da|ni|ning|lik|gacha)\b/giu, (_, pre, n, suf) => {
    const isRealNeg = n.startsWith('-') && (!pre || /[\s([=:,]/.test(pre))
    const numWord = n.startsWith('-') && !isRealNeg ? numberToUzbekWords(n.slice(1)) : numberToUzbekWords(n)
    return `${pre}${numWord}${suf.toLowerCase()}`
  })

  // 15. Remaining thousand-separated integers & decimals (handle "12 850.50" as ONE token so ".50" is NEVER stranded!)
  s = s.replace(/(^|[^\p{L}\d])(-?\d{1,3}(?:[\s,]\d{3})+[.,]\d+)(?![\p{L}\d])/gu, (_, pre, num) => {
    const clean = num.replace(/\s/g, '').replace(/,(\d{3})\b/g, '$1')
    const decMatch = /^(-?\d+)[.,](\d+)$/.exec(clean)
    if (!decMatch) return `${pre}${numberToUzbekWords(num)}`
    const frac = readDecimalFraction(decMatch[2])
    return frac ? `${pre}${numberToUzbekWords(decMatch[1])} butun ${frac}` : `${pre}${numberToUzbekWords(decMatch[1])}`
  })
  s = s.replace(/-?\d{1,3}(?:[\s,]\d{3})+(?=$|[^\d])/g, (m) => numberToUzbekWords(m))

  // 16. Remaining decimals ("17.5", "2,5") — avoid treating hyphens after letters (e.g. "GPT-4.5") as minus!
  s = s.replace(/(^|[^\p{L}\d])(-?\d+[.,]\d+)(?![\p{L}\d])/gu, (full, pre, num) => {
    const isRealNeg = num.startsWith('-') && (!pre || /[\s([=:,]/.test(pre))
    if (num.startsWith('-') && !isRealNeg) return `${pre}${readNumericToken(num.slice(1))}`
    return `${pre}${readNumericToken(num)}`
  })

  // 17. Remaining integers ("0", "20", "2026", "-5") — never read "GPT-4" as "GPT minus to'rt"!
  s = s.replace(/(^|[^\p{L}\d])(-?\d+)(?![\p{L}\d])/gu, (_, pre, num) => {
    const isRealNeg = num.startsWith('-') && (!pre || /[\s([=:,]/.test(pre))
    if (num.startsWith('-') && !isRealNeg) return `${pre}${numberToUzbekWords(num.slice(1))}`
    return `${pre}${numberToUzbekWords(num)}`
  })

  // Normalize any curly apostrophes inside generated text
  s = s.replace(/[‘’ʻʼ`ʹ]/g, "'")

  return s
}
