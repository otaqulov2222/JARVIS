/**
 * Natural Uzbek Number-to-Words & Spoken-Text Verbalizer for Frontend TTS.
 * Mirror of `bridge/language/uzbek-numbers.mjs` so browser-side TTS (Gapiring,
 * ElevenLabs, and native fallback) all pronounce numbers like a real human speaker.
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

function convertUnder1000(n: number): string {
  const num = Math.floor(Math.abs(n))
  if (num === 0) return ''
  const parts: string[] = []
  const h = Math.floor(num / 100)
  const rem = num % 100
  if (h > 0) parts.push(h === 1 ? 'yuz' : `${ONES[h]} yuz`)
  if (rem > 0) {
    const t = Math.floor(rem / 10)
    const o = rem % 10
    if (t > 0) parts.push(TENS[t])
    if (o > 0) parts.push(ONES[o])
  }
  return parts.join(' ')
}

export function numberToUzbekWords(value: string | number): string {
  const str = String(value ?? '').replace(/[\s,_]/g, '')
  if (!/^-?\d+$/.test(str)) return String(value ?? '')
  const negative = str.startsWith('-')
  const digits = negative ? str.slice(1) : str

  if (digits.length > 15) {
    const spoken = digits.split('').map((d) => (d === '0' ? 'nol' : ONES[Number(d)])).join(' ')
    return negative ? `minus ${spoken}` : spoken
  }

  let num = BigInt(digits)
  if (num === 0n) return 'nol'

  const groups: string[] = []
  let scaleIdx = 0
  while (num > 0n) {
    const chunk = Number(num % 1000n)
    if (chunk > 0) {
      const words = convertUnder1000(chunk)
      const scale = SCALES[scaleIdx] ?? ''
      if (scaleIdx === 1 && chunk === 1) groups.unshift('ming')
      else if (scale) groups.unshift(`${words} ${scale}`)
      else groups.unshift(words)
    }
    num /= 1000n
    scaleIdx++
  }

  const out = groups.join(' ')
  return negative ? `minus ${out}` : out
}

export function toUzbekOrdinal(value: string | number): string {
  const card = numberToUzbekWords(value)
  if (!card || card === String(value ?? '')) return card
  const lastChar = card[card.length - 1]?.toLowerCase() ?? ''
  return VOWELS.has(lastChar) ? `${card}nchi` : `${card}inchi`
}

function readDecimalFraction(frac: string): string {
  const f = String(frac ?? '')
  if (!f || /^0+$/.test(f)) return ''
  if (f.startsWith('0') || f.length > 2) {
    return f.split('').map((d) => (d === '0' ? 'nol' : ONES[Number(d)])).join(' ')
  }
  return numberToUzbekWords(f)
}

export function readNumericToken(raw: string): string {
  const s = String(raw ?? '').trim()
  if (/^-?\d{1,3}(?:[\s,]\d{3})+$/.test(s)) {
    return numberToUzbekWords(s.replace(/[\s,]/g, ''))
  }
  const dec = /^(-?\d+)[.,](\d+)$/.exec(s)
  if (dec) {
    const intPart = numberToUzbekWords(dec[1])
    const fracPart = readDecimalFraction(dec[2])
    return fracPart ? `${intPart} butun ${fracPart}` : intPart
  }
  return numberToUzbekWords(s)
}

function readPhoneNumber(raw: string): string {
  const trimmed = String(raw ?? '').trim()
  const hasPlus = trimmed.startsWith('+')
  const groups = trimmed.replace(/^\+/, '').split(/[\s\-()]+/).filter(Boolean)
  if (groups.length === 1 && groups[0].length >= 9) {
    const d = groups[0]
    if (d.startsWith('998') && d.length === 12) {
      return `${hasPlus ? 'plyus ' : ''}${numberToUzbekWords(d.slice(0, 3))}, ${numberToUzbekWords(d.slice(3, 5))}, ${numberToUzbekWords(d.slice(5, 8))}, ${numberToUzbekWords(d.slice(8, 10))}, ${numberToUzbekWords(d.slice(10, 12))}`
    }
    return `${hasPlus ? 'plyus ' : ''}${d.split('').map((c) => (c === '0' ? 'nol' : ONES[Number(c)])).join(' ')}`
  }
  const spokenGroups = groups.map((g) => (
    g.startsWith('0') && g.length > 1
      ? g.split('').map((c) => (c === '0' ? 'nol' : ONES[Number(c)])).join(' ')
      : numberToUzbekWords(g)
  ))
  return `${hasPlus ? 'plyus ' : ''}${spokenGroups.join(', ')}`
}

const UNIT_REPLACEMENTS: Array<[string, string]> = [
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

const COMPILED_UNITS: Array<[RegExp, string]> = UNIT_REPLACEMENTS.map(([unit, word]) => {
  const esc = unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return [new RegExp(`(?<![\\p{L}\\d])(-?\\d+(?:[.,]\\d+)?|-?\\d{1,3}(?:[\\s,]\\d{3})+)\\s*${esc}(?=$|[^\\p{L}\\p{N}])`, 'giu'), word]
})

export function verbalizeUzbekNumbers(input: string): string {
  let s = String(input ?? '')
  if (!s || !/\d/.test(s)) return s

  s = s.replace(/\+\d{1,3}(?:[\s\-()]*\d{2,4}){2,5}(?=$|[^\d])/g, (m) => readPhoneNumber(m))

  s = s.replace(/\b((?:19|20)\d{2})-(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])\b/g, (_, y, mo, d) => {
    const monthName = MONTHS_UZ[Number(mo)]
    return `${toUzbekOrdinal(y)} yil ${toUzbekOrdinal(d)} ${monthName}`
  })

  s = s.replace(/\b(0?[1-9]|[12]\d|3[01])[./](0?[1-9]|1[0-2])[./]((?:19|20)\d{2})\b/g, (_, d, mo, y) => {
    const monthName = MONTHS_UZ[Number(mo)]
    return `${toUzbekOrdinal(d)} ${monthName} ${toUzbekOrdinal(y)} yil`
  })

  s = s.replace(/\b(0?[1-9]|[12]\d|3[01])\.(0[1-9]|1[0-2])(?=\s|$|[\],;!?)])/g, (_, d, mo) => {
    const monthName = MONTHS_UZ[Number(mo)]
    return `${toUzbekOrdinal(d)} ${monthName}`
  })

  s = s.replace(/(^|[\s([,])(\d{1,2}):(\d{1,2})(?=$|[\s.,!?;:)\]])/g, (full, pre, a, b) => {
    if (b.length === 2) return full
    const aWord = numberToUzbekWords(a)
    const last = aWord[aWord.length - 1]?.toLowerCase() ?? ''
    const suf = last === 'k' || last === 'q' ? 'ka' : 'ga'
    return `${pre}${aWord}${suf} ${numberToUzbekWords(b)}`
  })

  s = s.replace(/\bv?(\d+)\.(\d+)\.(\d+(?:\.\d+)*)\b/gi, (_, a, b, rest: string) => {
    return [a, b, ...rest.split('.')].map((x) => numberToUzbekWords(x)).join(' nuqta ')
  })

  s = s.replace(/(?:soat\s+)?\b([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?\b/gi, (_, hh, mm, ss) => {
    const hWord = numberToUzbekWords(hh)
    const mNum = Number(mm)
    const mWord = mNum === 0
      ? ''
      : (mm.startsWith('0') ? `nol ${numberToUzbekWords(mm)}` : numberToUzbekWords(mm))
    const sWord = ss && Number(ss) > 0
      ? `, ${ss.startsWith('0') ? `nol ${numberToUzbekWords(ss)}` : numberToUzbekWords(ss)} soniya`
      : ''
    const core = [hWord, mWord].filter(Boolean).join(' ')
    return `soat ${core}${sWord}`.trim()
  })

  s = s.replace(/(-?\d+(?:[.,]\d+)?)\s*°\s*C\b/gi, (_, n) => `${readNumericToken(n)} gradus`)
  s = s.replace(/(-?\d+(?:[.,]\d+)?)\s*°/g, (_, n) => `${readNumericToken(n)} gradus`)

  s = s.replace(/\$\s*(\d{1,3}(?:[\s,]\d{3})*|\d+(?:[.,]\d+)?)/g, (_, n) => `${readNumericToken(n)} dollar`)
  s = s.replace(/(\d{1,3}(?:[\s,]\d{3})*|\d+(?:[.,]\d+)?)\s*\$/g, (_, n) => `${readNumericToken(n)} dollar`)
  s = s.replace(/€\s*(\d{1,3}(?:[\s,]\d{3})*|\d+(?:[.,]\d+)?)/g, (_, n) => `${readNumericToken(n)} yevro`)
  s = s.replace(/(\d{1,3}(?:[\s,]\d{3})*|\d+(?:[.,]\d+)?)\s*€/g, (_, n) => `${readNumericToken(n)} yevro`)

  s = s.replace(/(-?\d+(?:[.,]\d+)?)\s*%(ga|da|dan|ni|lik|gacha)?/gi, (_, n, suf = '') => {
    return `${readNumericToken(n)} foiz${suf ? suf.toLowerCase() : ''}`
  })

  s = s.replace(/(\d+(?:[.,]\d+)?)\s*\/\s*(\d+(?:[.,]\d+)?)/g, (_, a, b) => {
    return `${readNumericToken(a)} dan ${readNumericToken(b)}`
  })

  s = s.replace(/\b(\d+)\s*[–-]\s*(\d+)\b/g, (_, a, b) => {
    return `${numberToUzbekWords(a)} dan ${numberToUzbekWords(b)} gacha`
  })

  for (const [re, word] of COMPILED_UNITS) {
    s = s.replace(re, (_, n) => `${readNumericToken(n)} ${word}`)
  }
  s = s
    .replace(/\bGB\b/g, 'gigabayt')
    .replace(/\bMB\b/g, 'megabayt')
    .replace(/\bKB\b/g, 'kilobayt')
    .replace(/\bTB\b/g, 'terabayt')
    .replace(/\bCPU\b/g, 'protsessor')
    .replace(/\bRAM\b/g, 'operativ xotira')
  s = s.replace(/(^|[\s(])(\d+(?:[.,]\d+)?)\s*s(?=$|[\s.,!?;:)])/g, (_, lead, n) => `${lead}${readNumericToken(n)} soniya`)

  s = s.replace(/(^|\n)\s*(\d{1,2})\.\s+/g, (_, lead, n) => {
    const ord = toUzbekOrdinal(n)
    const cap = ord ? ord[0].toUpperCase() + ord.slice(1) : n
    return `${lead}${cap}, `
  })

  s = s.replace(/\b(\d+)-(?:in)?chi\b/gi, (_, n) => toUzbekOrdinal(n))
  s = s.replace(/\b(\d+)-((?:yil|oy|kun|qavat|dars|sinf|bo['']lim|qism|o['']rin|raqam|band|sahifa|bosqich|tur|yanvar|fevral|mart|aprel|may|iyun|iyul|avgust|sentyabr|oktyabr|noyabr|dekabr)\w*)/gi, (_, n, noun) => {
    return `${toUzbekOrdinal(n)} ${noun}`
  })
  s = s.replace(/\b(\d+)-(?=\s|$|[.,!?;:])/g, (_, n) => toUzbekOrdinal(n))

  s = s.replace(/\b(\d{1,3}(?:[\s,]\d{3})*|\d+)\s*-?\s*ta\b/gi, (_, n) => {
    return `${numberToUzbekWords(n)}ta`
  })

  s = s.replace(/(^|[^\p{L}\d])(-?\d+)\s*['’ʻʼ-]?\s*(dan|ga|da|ni|ning|lik|gacha)\b/giu, (_, pre, n, suf) => {
    const isRealNeg = n.startsWith('-') && (!pre || /[\s([=:,]/.test(pre))
    const numWord = n.startsWith('-') && !isRealNeg ? numberToUzbekWords(n.slice(1)) : numberToUzbekWords(n)
    return `${pre}${numWord}${suf.toLowerCase()}`
  })

  s = s.replace(/(^|[^\p{L}\d])(-?\d{1,3}(?:[\s,]\d{3})+[.,]\d+)(?![\p{L}\d])/gu, (_, pre, num) => {
    const clean = num.replace(/\s/g, '').replace(/,(\d{3})\b/g, '$1')
    const decMatch = /^(-?\d+)[.,](\d+)$/.exec(clean)
    if (!decMatch) return `${pre}${numberToUzbekWords(num)}`
    const frac = readDecimalFraction(decMatch[2])
    return frac ? `${pre}${numberToUzbekWords(decMatch[1])} butun ${frac}` : `${pre}${numberToUzbekWords(decMatch[1])}`
  })
  s = s.replace(/-?\d{1,3}(?:[\s,]\d{3})+(?=$|[^\d])/g, (m) => numberToUzbekWords(m))
  s = s.replace(/(^|[^\p{L}\d])(-?\d+[.,]\d+)(?![\p{L}\d])/gu, (_, pre, num) => {
    const isRealNeg = num.startsWith('-') && (!pre || /[\s([=:,]/.test(pre))
    if (num.startsWith('-') && !isRealNeg) return `${pre}${readNumericToken(num.slice(1))}`
    return `${pre}${readNumericToken(num)}`
  })
  s = s.replace(/(^|[^\p{L}\d])(-?\d+)(?![\p{L}\d])/gu, (_, pre, num) => {
    const isRealNeg = num.startsWith('-') && (!pre || /[\s([=:,]/.test(pre))
    if (num.startsWith('-') && !isRealNeg) return `${pre}${numberToUzbekWords(num.slice(1))}`
    return `${pre}${numberToUzbekWords(num)}`
  })

  s = s.replace(/[‘’ʻʼ`ʹ]/g, "'")
  return s
}
