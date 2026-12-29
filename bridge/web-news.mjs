/**
 * Free, zero-API-key, SSRF-safe live news fetcher via verified allowlisted HTTPS RSS feeds.
 *
 * Security invariants:
 *   - HTTPS only; strictly allowlisted public news RSS hosts.
 *   - Uses `bridge/net.mjs` `fetchText()` (DNS-rebinding & private-IP SSRF guard).
 *   - Uzbek requests return ONLY fresh, Uzbek-language items (Uzbek Latin by default via
 *     `cyrillicToLatin()` for Uzbek Cyrillic feeds like Sports.uz / BBC Uzbek).
 *   - Never silently falls back to stale months-old or Russian articles when user asked in Uzbek.
 *   - Zero external dependencies, FREE_ONLY compatible.
 */

import { fetchText } from './net.mjs'
import { cyrillicToLatin } from './language/uzbek-transliteration.mjs'

export const ALLOWED_NEWS_HOSTS = new Set([
  'kun.uz',
  'www.gazeta.uz',
  'sports.uz',
  'feeds.bbci.co.uk',
  'news.google.com',
])

export const DEFAULT_NEWS_MAX_BYTES = 1_000_000
export const DEFAULT_NEWS_TIMEOUT_MS = 6_500
// Reject stale months-old articles (e.g. May/August) from "latest news" results!
export const MAX_NEWS_AGE_MS = 14 * 24 * 60 * 60 * 1000

function decodeXmlEntities(str) {
  return String(str ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#0*39;|&#x0*27;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const code = parseInt(h, 16)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''
    })
}

/**
 * Normalize Kun.uz's Turkish-diacritic Uzbek Latin (`ş`, `ç`, `ö`, `ğ`) to standard Uzbek Latin
 * so headlines and summaries display naturally and pronounce properly in TTS.
 */
export function normalizeUzbekNewsText(str) {
  return String(str ?? '')
    .replace(/Ş/g, 'Sh')
    .replace(/ş/g, 'sh')
    .replace(/Ç/g, 'Ch')
    .replace(/ç/g, 'ch')
    .replace(/Ö/g, 'O‘')
    .replace(/ö/g, 'o‘')
    .replace(/Ğ/g, 'G‘')
    .replace(/ğ/g, 'g‘')
}

function stripTags(str) {
  let out = String(str ?? '')
  // Decode TWICE for feeds like Sports.uz that double-escape HTML entities inside RSS descriptions.
  out = decodeXmlEntities(out)
  out = decodeXmlEntities(out)
  return out
    .replace(/<[^>]+>/g, ' ')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractTag(block, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i')
  const m = re.exec(block)
  return m ? m[1] : ''
}

function formatPublishedLabel(pubDate) {
  const ts = Date.parse(String(pubDate ?? ''))
  if (!Number.isFinite(ts)) return ''
  const d = new Date(ts)
  const day = String(d.getDate()).padStart(2, '0')
  const mon = String(d.getMonth() + 1).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${day}.${mon} ${hh}:${mm}`
}

function isLikelyRussianOnly(text) {
  const s = String(text ?? '')
  if (!/[а-яё]/i.test(s)) return false
  // Explicit Uzbek Cyrillic letters prove it is Uzbek, not Russian.
  if (/[ўқғҳ]/i.test(s)) return false
  // Common Russian function words / letters absent in Uzbek.
  if (/[ыщ]/i.test(s)) return true
  return /(?:^|\s)(?:в|по|на|для|из|от|при|что|как|его|её|их|после|прошел|заявил|стало)(?=\s|$)/i.test(s)
}

function damerauLevenshtein(a, b) {
  const la = a.length
  const lb = b.length
  if (la === 0) return lb
  if (lb === 0) return la
  const dp = Array.from({ length: la + 1 }, () => new Array(lb + 1).fill(0))
  for (let i = 0; i <= la; i++) dp[i][0] = i
  for (let j = 0; j <= lb; j++) dp[0][j] = j
  for (let i = 1; i <= la; i++) {
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1)
      }
    }
  }
  return dp[la][lb]
}

const NEWS_STOPWORDS = [
  'boyicha', 'buyicha', 'boycha', 'buycha', 'haqida', 'xaqida', 'haqda', 'xaqda',
  'bogliq', 'boglik', 'tegishli', 'oid', 'sohasida', 'sohasidagi', 'sohasi', 'soha',
  'yunalishida', 'yonalishida', 'yunalishi', 'yonalishi', 'yunalish', 'yonalish',
  'olamida', 'olami', 'kursi', 'kurs', 'mavzusi', 'mavzusida', 'gap', 'nimalar', 'bolyapti',
  'yangilik', 'yangiliklar', 'yangilikla', 'yangililar', 'yengilik', 'yengiliklar',
  'xabar', 'xabarlar', 'xabarla', 'bugun', 'bugungi', 'kecha', 'kechagi',
  'hozir', 'hozirgi', 'oxirgi', 'songi', 'songgi', 'dolzarb', 'muhim', 'asosiy',
  'kerak', 'kerakli', 'toliq', 'batafsil', 'menga', 'iltimos', 'bilan', 'ulash',
  'ber', 'bergin', 'ayt', 'aytib', 'korsat', 'chiqar', 'top', 'bormi', 'qanday',
  'qaysi', 'nima', 'google', 'orqali', 'googledan', 'telegram', 'telegramdan',
  'emas', 'internet', 'internetdan', 'jarvis', 'jarviz', 'kunuz', 'bbc', 'uchun', 'ham',
  'eng', 'men', 'menga', 'biz', 'bizga', 'sen', 'senga', 'siz', 'sizga', 'uni', 'buni', 'shuni',
  'bu', 'shu', 'osha', 'mana', 'va', 'yoki', 'esa', 'edi', 'ta', 'ga', 'dan', 'da', 'ni',
  'bormikin', 'bormu', 'ekan', 'qil', 'qilib', 'berib', 'aytgan', 'topib', 'chiq', 'bor', 'yoq',
]

const STOPWORD_SET = new Set(NEWS_STOPWORDS)

function isNewsStopwordOrTypo(word) {
  const clean = String(word ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!clean || clean.length < 2) return true
  if (/^\d+$/.test(clean)) return true
  if (STOPWORD_SET.has(clean)) return true
  // Never let a real domain keyword ("dollar", "talim", "tibbiyot", "boks", "sport", "futbol", ...) fuzzy-collide with a stopword!
  if (Object.prototype.hasOwnProperty.call(TOPIC_SYNONYMS, clean)) return false
  // Fuzzy match protects against typoed postpositions/verbs ("buycha", "byicha", "xaqida", "yengiliklar") safely.
  const FUZZY_SAFE = ['boyicha', 'buyicha', 'haqida', 'bogliq', 'tegishli', 'sohasida', 'sohasidagi', 'yunalishida', 'yonalishida', 'yangilik', 'yangiliklar', 'xabarlar', 'iltimos', 'telegram', 'internet']
  for (const sw of FUZZY_SAFE) {
    if (sw.length >= 8 && clean.length >= 7 && Math.abs(sw.length - clean.length) <= 2) {
      if (damerauLevenshtein(clean, sw) <= 2) return true
    } else if (sw.length >= 6 && clean.length >= 5 && Math.abs(sw.length - clean.length) <= 1) {
      if (damerauLevenshtein(clean, sw) <= 1) return true
    }
  }
  return false
}

const TOPIC_CANONICAL = [
  [/^(?:fudbol|futbol|futboll|футбол)\w*$/i, 'futbol'],
  [/^(?:sport|спорт)\w*$/i, 'sport'],
  [/^(?:uzb|ozbekiston|uzbekiston|o'zbekiston|ўзбекистон)\w*$/i, "O'zbekiston"],
  [/^(?:it|а[й]?ти)$/i, 'IT'],
  [/^(?:ai|sun'iy\s+intellekt|сунъий\s+интеллект|ии)$/i, 'AI'],
  [/^(?:texnolog|технологи)\w*$/i, 'texnologiya'],
  [/^(?:avto|mashina|авто|машин)\w*$/i, 'avto'],
  [/^(?:iqtisod|moliya|biznes|эконом|финанс)\w*$/i, 'iqtisod'],
  [/^(?:jahon|dunyo|мир)\w*$/i, 'jahon'],
  [/^(?:siyosat|политик)\w*$/i, 'siyosat'],
]

const TOPIC_SYNONYMS = {
  it: ['it', 'texnolog', "sun'iy intellekt", 'ai', 'dastur', 'raqamli', 'kiber', 'startap', 'internet', 'kompyuter', 'smartfon', 'ilova', 'google', 'apple', 'microsoft', 'openai', 'chip'],
  ai: ["sun'iy intellekt", 'ai', 'it', 'texnolog', 'neyrotarmoq', 'openai', 'chatgpt', 'gemini'],
  texnologiya: ['texnolog', 'it', "sun'iy intellekt", 'raqamli', 'smartfon', 'kompyuter', 'internet', 'kiber', 'dastur'],
  sport: ['sport', 'futbol', 'boks', 'ufc', 'olimpiada', 'shaxmat', 'tennis', 'kurash', 'chempion', 'kubok', 'liga', 'gol', 'murabbiy', 'jamoa'],
  futbol: ['futbol', 'chempion', 'liga', 'gol', 'murabbiy', 'darvozabon', 'hujumchi', 'klub', 'siti', 'barselona', 'real madrid', 'liverpul', 'arsenal', 'chelsi', 'psj', 'bavariya', 'yuventus', 'milan', 'donnarumma', 'ronaldu', 'messi', 'mbappe', 'xoland', 'apl', 'uefa', 'fifa', 'mtj', 'paxtakor', 'nasaf'],
  avto: ['avto', 'avtomobil', 'mashina', 'toyota', 'byd', 'chevrolet', 'kia', 'honda', 'hyundai', 'tesla', 'bmw', 'mercedes', 'lacetti', 'cobalt', 'gentra', 'elektromobil'],
  iqtisod: ['iqtisod', 'moliya', 'bank', 'dollar', 'valyuta', 'soliq', 'bozor', 'savdo', 'narx', 'investitsiya', 'biznes', 'byudjet', 'kredit', 'eksport', 'import'],
  dollar: ['dollar', 'valyuta', 'kurs', 'so\'m', 'bank', 'yevro', 'markaziy bank', 'iqtisod'],
  talim: ["ta'lim", 'maktab', 'otm', 'universitet', 'talaba', 'imtihon', 'dtm', 'oqituvchi', "o'qituvchi", 'stipendiya', 'vazirlik'],
  tibbiyot: ['tibbiyot', 'shifokor', 'sog\'liq', 'kasallik', 'dori', 'shifoxona', 'vaksina', 'operatsiya', 'ssv'],
  boks: ['boks', 'jang', 'chempion', 'ring', 'nokaut', 'wba', 'wbc', 'ibf', 'jalolov', 'madrimov', 'ahmadaliyev'],
  siyosat: ['siyosat', 'prezident', 'vazir', 'parlament', 'hukumat', 'qaror', 'qonun', 'diplomat', 'siyosiy', 'elchi', 'sammit'],
  jahon: ['jahon', 'dunyo', 'aqsh', 'rossiya', 'yevropa', 'xitoy', 'turkiya', 'ukraina', 'yaqin sharq', 'tramp', 'putin', 'kuba', 'eron', 'isroil'],
  ozbekiston: ["o'zbekiston", 'toshkent', 'samarqand', 'buxoro', "farg'ona", 'andijon', 'namangan', 'qarshi', 'termiz', 'nukus', 'jizzax', 'navoiy', 'xiva', 'urganch'],
}

const SPORTS_TOPICS = new Set(['sport', 'futbol', 'boks', 'ufc', 'tennis', 'shaxmat', 'olimpiada', 'kurash', 'basketbol', 'voleybol'])

function normalizeMatchText(str) {
  return String(str ?? '')
    .toLowerCase()
    .replace(/[‘’ʻʼ`ʹ]/g, "'")
}

/**
 * Extract a clean news topic from ANY natural Uzbek/colloquial phrasing while
 * structurally rejecting ALL stopwords and typoed postpositions (`buyicha`, `boycha`, `xaqda`, etc.)!
 */
export function extractNewsTopic(rawText) {
  const s = String(rawText ?? '')
    .replace(/[‘’ʻʼ`ʹ]/g, "'")
    .replace(/[?,!.;:()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  const tokens = s.split(' ').filter(Boolean)
  const meaningful = []
  for (const rawTok of tokens) {
    // Strip Uzbek case suffix before stopword check (e.g. "futboldan" -> "futbol", "yangiliklarni" -> "yangilik")
    const base = rawTok.toLowerCase().replace(/(?:lari|larni|lar|dagi|dan|ga|ni|ning|da)$/i, '')
    if (isNewsStopwordOrTypo(rawTok) || (base.length >= 4 && isNewsStopwordOrTypo(base))) continue
    // Skip pure count markers ("3", "3ta", "5ta")
    if (/^\d+(?:ta)?$/i.test(rawTok)) continue
    meaningful.push(rawTok)
  }

  if (meaningful.length === 0) return ''
  // Keep at most 2 concise topic tokens, but if first token is already a known canonical domain, use it cleanly!
  const cleanFirst = meaningful[0].replace(/(?:dagi|dan|ga|ni|ning|da)$/i, '')
  // If user asked "bugun dunyoda nimalar bolyapti" (generic overview without a niche subject), treat as general fresh news
  if (/^(?:dunyo|dunyoda)$/i.test(cleanFirst) && /nimalar|nima/i.test(s)) return ''
  const joined = meaningful.slice(0, 2).join(' ')
  for (const [re, canon] of TOPIC_CANONICAL) {
    if (re.test(joined) || re.test(cleanFirst)) return canon
  }
  return cleanFirst.length >= 2 ? cleanFirst : joined
}

export function isAllowedNewsUrl(rawUrl) {
  let u
  try {
    u = new URL(String(rawUrl ?? ''))
  } catch {
    return false
  }
  if (u.protocol !== 'https:') return false
  if (u.username || u.password) return false
  return ALLOWED_NEWS_HOSTS.has(u.hostname.toLowerCase())
}

/**
 * Parse standard RSS 2.0 XML `<item>` entries safely without external dependencies.
 * Extracts title, clean word-boundary summary, category, source, link, and formatted time.
 * When `targetScript === 'uz-Latn'`, auto-transliterates Uzbek Cyrillic feeds (`sports.uz`, `BBC Uzbek`)
 * into clean Uzbek Latin while preserving brands/URLs!
 */
export function parseRssItems(
  xml,
  {
    limit = 3,
    defaultSource = '',
    targetScript = 'uz-Latn',
    maxAgeMs = 0,
    nowMs = Date.now(),
  } = {},
) {
  const maxItems = Math.max(1, Math.min(40, Number(limit) || 3))
  const text = String(xml ?? '')
  const rawItems = []
  const seenTitles = new Set()
  const itemRe = /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi
  let match
  while ((match = itemRe.exec(text)) !== null && rawItems.length < 60) {
    const block = match[1]
    let rawTitle = stripTags(extractTag(block, 'title'))
    let rawDesc = stripTags(extractTag(block, 'description'))
    let rawCategory = stripTags(extractTag(block, 'category'))
    const rawLink = decodeXmlEntities(extractTag(block, 'link')).trim()
    const pubDate = stripTags(extractTag(block, 'pubDate'))
    const source = stripTags(extractTag(block, 'source')) || defaultSource
    if (!rawTitle) continue

    const pubTs = Date.parse(pubDate) || 0
    if (maxAgeMs > 0 && pubTs > 0 && (nowMs - pubTs) > maxAgeMs) continue

    // Google News titles often end with " - Source Name"; keep title clean if source matches.
    let title = rawTitle
    if (source && title.endsWith(` - ${source}`)) {
      title = title.slice(0, -(` - ${source}`).length).trim()
    }
    const isKunUz = /kun\.?uz/i.test(defaultSource) || /kun\.?uz/i.test(source)
    if (isKunUz) {
      title = normalizeUzbekNewsText(title)
      if (rawDesc) rawDesc = normalizeUzbekNewsText(rawDesc)
      if (rawCategory) rawCategory = normalizeUzbekNewsText(rawCategory)
    }

    // When replying in Uzbek Latin, convert Uzbek Cyrillic feeds cleanly to Uzbek Latin!
    if (targetScript === 'uz-Latn' && /[а-яёўқғҳ]/i.test(title) && !isLikelyRussianOnly(title)) {
      title = cyrillicToLatin(title)
      if (rawDesc && /[а-яёўқғҳ]/i.test(rawDesc) && !isLikelyRussianOnly(rawDesc)) {
        rawDesc = cyrillicToLatin(rawDesc)
      }
      if (rawCategory && /[а-яёўқғҳ]/i.test(rawCategory)) {
        rawCategory = cyrillicToLatin(rawCategory)
      }
    }

    const dedupKey = normalizeMatchText(title).replace(/[^a-zа-яёўқғҳ0-9]/gi, '').slice(0, 60)
    if (!dedupKey || seenTitles.has(dedupKey)) continue
    seenTitles.add(dedupKey)

    let summary = rawDesc
    if (
      !summary ||
      summary.toLowerCase() === title.toLowerCase() ||
      summary.toLowerCase().startsWith(title.toLowerCase().slice(0, 40)) ||
      /https?:\/\//i.test(summary)
    ) {
      summary = ''
    }
    if (summary.length > 320) {
      const cut = summary.slice(0, 320)
      const lastSpace = cut.lastIndexOf(' ')
      summary = `${(lastSpace > 120 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\s]+$/, '')}…`
    }
    summary = summary.trim()
    const safeLink = /^https?:\/\//i.test(rawLink) ? rawLink : ''
    rawItems.push({
      title: title.slice(0, 260),
      ...(summary ? { summary } : {}),
      ...(rawCategory ? { category: rawCategory.slice(0, 40) } : {}),
      source: source.slice(0, 80),
      url: safeLink.slice(0, 500),
      pubDate: pubDate.slice(0, 80),
      publishedLabel: formatPublishedLabel(pubDate),
      _ts: pubTs,
    })
  }

  rawItems.sort((a, b) => (b._ts || 0) - (a._ts || 0))
  return rawItems.slice(0, maxItems).map(({ _ts, ...rest }) => rest)
}

export function filterNewsByTopic(items, topic) {
  const cleanTopic = normalizeMatchText(topic).trim()
  if (!cleanTopic || !Array.isArray(items) || items.length === 0) return items ?? []
  const key = cleanTopic.replace(/['\s-]/g, '')
  const synonyms = TOPIC_SYNONYMS[key] ?? [cleanTopic]
  const matches = []
  for (const it of items) {
    const hay = normalizeMatchText(`${it.title ?? ''} ${it.summary ?? ''} ${it.category ?? ''}`)
    let hit = false
    for (const term of synonyms) {
      if (term.length <= 3) {
        const re = new RegExp(`(?:^|[^\\p{L}\\d])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^\\p{L}\\d])`, 'iu')
        if (re.test(hay)) { hit = true; break }
      } else if (hay.includes(term)) {
        hit = true
        break
      }
    }
    if (hit) matches.push(it)
  }
  return matches
}

function buildNewsCandidates({ query = '', source = 'auto', language = 'uz' } = {}) {
  const cleanQuery = String(query ?? '').trim().slice(0, 120)
  const enc = encodeURIComponent(cleanQuery)
  if (source === 'google') {
    return cleanQuery
      ? [
          { name: 'Google News (UZ)', url: `https://news.google.com/rss/search?q=${enc}&hl=uz&gl=UZ&ceid=UZ:uz` },
          { name: 'Google News (RU)', url: `https://news.google.com/rss/search?q=${enc}&hl=ru&gl=RU&ceid=RU:ru` },
        ]
      : [
          { name: 'Google News (UZ)', url: 'https://news.google.com/rss?hl=uz&gl=UZ&ceid=UZ:uz' },
          { name: 'Google News (RU)', url: 'https://news.google.com/rss?hl=ru&gl=RU&ceid=RU:ru' },
        ]
  }
  if (source === 'kunuz') return [{ name: 'Kun.uz', url: 'https://kun.uz/uz/news/rss' }]
  if (source === 'gazeta') return [{ name: 'Gazeta.uz', url: 'https://www.gazeta.uz/oz/rss/' }]
  if (source === 'sports') return [{ name: 'Sports.uz', url: 'https://sports.uz/rss' }]
  if (source === 'bbc') return [{ name: 'BBC Uzbek', url: 'https://feeds.bbci.co.uk/uzbek/rss.xml' }]

  if (language === 'ru') {
    return cleanQuery
      ? [{ name: 'Google News (RU)', url: `https://news.google.com/rss/search?q=${enc}&hl=ru&gl=RU&ceid=RU:ru` }]
      : [{ name: 'Google News (RU)', url: 'https://news.google.com/rss?hl=ru&gl=RU&ceid=RU:ru' }]
  }
  if (language === 'en') {
    return cleanQuery
      ? [{ name: 'Google News (EN)', url: `https://news.google.com/rss/search?q=${enc}&hl=en-US&gl=US&ceid=US:en` }]
      : [{ name: 'Google News (EN)', url: 'https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en' }]
  }

  // Uzbek default: 100% genuine, fresh Uzbek news sources!
  return [
    { name: 'Kun.uz', url: 'https://kun.uz/uz/news/rss' },
    { name: 'Gazeta.uz', url: 'https://www.gazeta.uz/oz/rss/' },
    { name: 'BBC Uzbek', url: 'https://feeds.bbci.co.uk/uzbek/rss.xml' },
  ]
}

/**
 * Fetch top fresh live news headlines from allowlisted free HTTPS RSS feeds.
 * For Uzbek requests, strictly prioritizes Uzbek-language feeds (Kun.uz, Gazeta.uz,
 * Sports.uz, BBC Uzbek) and transliterates Uzbek Cyrillic to Uzbek Latin!
 */
export async function fetchTopNews({
  query = '',
  limit = 3,
  source = 'auto',
  language = 'uz',
  timeoutMs = DEFAULT_NEWS_TIMEOUT_MS,
  maxAgeMs = MAX_NEWS_AGE_MS,
  fetchFn = null,
} = {}) {
  const maxItems = Math.max(1, Math.min(10, Number(limit) || 3))
  const cleanQuery = String(query ?? '').trim().slice(0, 120)
  const targetScript = language === 'uz' ? 'uz-Latn' : null
  const doFetch = fetchFn ?? ((url) => fetchText(url, {
    maxBytes: DEFAULT_NEWS_MAX_BYTES,
    timeoutMs,
    accept: 'application/rss+xml, application/xml, text/xml, */*;q=0.1',
  }))

  let lastError = ''

  // Uzbek topic-aware path: pull ONLY fresh Uzbek feeds (Sports.uz FIRST for football/sport!), zero Russian spam!
  if (cleanQuery && source === 'auto' && language === 'uz') {
    const topicKey = normalizeMatchText(cleanQuery).replace(/['\s-]/g, '')
    const isSport = SPORTS_TOPICS.has(topicKey)
    const uzFeeds = isSport
      ? [
          { name: 'Sports.uz', url: 'https://sports.uz/rss' },
          { name: 'Kun.uz', url: 'https://kun.uz/uz/news/rss' },
          { name: 'Gazeta.uz', url: 'https://www.gazeta.uz/oz/rss/' },
        ]
      : [
          { name: 'Kun.uz', url: 'https://kun.uz/uz/news/rss' },
          { name: 'Gazeta.uz', url: 'https://www.gazeta.uz/oz/rss/' },
          { name: 'BBC Uzbek', url: 'https://feeds.bbci.co.uk/uzbek/rss.xml' },
        ]

    const collected = []
    const seen = new Set()
    const sourcesUsed = []
    const addUnique = (arr, srcLabel) => {
      const before = collected.length
      for (const it of arr) {
        if (targetScript === 'uz-Latn' && isLikelyRussianOnly(it.title)) continue
        const dk = normalizeMatchText(it.title).replace(/[^a-zа-яёўқғҳ0-9]/gi, '').slice(0, 60)
        if (!dk || seen.has(dk)) continue
        seen.add(dk)
        collected.push({ ...it, source: it.source || srcLabel })
        if (collected.length >= maxItems) break
      }
      if (collected.length > before && !sourcesUsed.includes(srcLabel)) {
        sourcesUsed.push(srcLabel)
      }
    }

    for (const feed of uzFeeds) {
      if (collected.length >= maxItems) break
      if (!isAllowedNewsUrl(feed.url)) continue
      try {
        const res = await doFetch(feed.url)
        const pool = parseRssItems(res?.text ?? '', {
          limit: 40,
          defaultSource: feed.name,
          targetScript,
          maxAgeMs,
        })
        const matched = filterNewsByTopic(pool, cleanQuery)
        if (matched.length > 0) addUnique(matched, feed.name)
      } catch (err) {
        lastError = err?.message ? String(err.message).slice(0, 120) : 'fetch_failed'
      }
    }

    if (collected.length > 0) {
      return {
        ok: true,
        verified: true,
        state: 'verified',
        source: sourcesUsed.join(' + ') || 'Kun.uz',
        query: cleanQuery,
        fetchedAt: new Date().toISOString(),
        items: collected.slice(0, maxItems),
      }
    }

    return {
      ok: false,
      verified: false,
      state: 'failed',
      code: 'news_topic_empty',
      items: [],
      error: `Hozir "${cleanQuery}" mavzusi bo‘yicha so‘nggi yangi o‘zbekcha xabar topilmadi.`,
      detail: lastError,
    }
  }

  // General news or explicit source (e.g. user explicitly asked "google orqali")
  const candidates = buildNewsCandidates({ query: cleanQuery, source, language })
  for (const cand of candidates) {
    if (!isAllowedNewsUrl(cand.url)) {
      lastError = 'blocked_news_host'
      continue
    }
    try {
      const res = await doFetch(cand.url)
      const items = parseRssItems(res?.text ?? '', {
        limit: maxItems,
        defaultSource: cand.name,
        targetScript: source === 'google' ? null : targetScript,
        maxAgeMs: source === 'google' ? 0 : maxAgeMs,
      })
      if (items.length > 0) {
        return {
          ok: true,
          verified: true,
          state: 'verified',
          source: cand.name,
          feedUrl: cand.url,
          query: cleanQuery,
          fetchedAt: new Date().toISOString(),
          items,
        }
      }
      lastError = 'empty_feed'
    } catch (err) {
      lastError = err?.message ? String(err.message).slice(0, 120) : 'fetch_failed'
    }
  }

  return {
    ok: false,
    verified: false,
    state: 'failed',
    code: 'news_unavailable',
    items: [],
    error: 'Hozir jonli yangiliklar manbalariga ulanib bo‘lmadi.',
    detail: lastError,
  }
}

/**
 * Safely fetch & extract clean main body paragraphs from ONE allowlisted HTTPS news article
 * (SSRF-guarded via `bridge/net.mjs` `fetchText()`). Used for natural follow-up questions
 * like "nma sababdan AQSh kubaga zarba berdi" right after showing a headline.
 */
export async function fetchNewsArticleExtract(
  rawUrl,
  { timeoutMs = 6_000, maxChars = 2_600, signal, fetchFn } = {},
) {
  const url = String(rawUrl ?? '').trim()
  if (!url || !isAllowedNewsUrl(url)) {
    return { ok: false, verified: false, code: 'blocked_article_host', text: '' }
  }
  try {
    const res = fetchFn
      ? await fetchFn(url, { timeoutMs, maxBytes: 1_500_000, signal })
      : await fetchText(url, {
          timeoutMs,
          maxBytes: 1_500_000,
          signal,
          headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1' },
        })
    const html = String(res?.text ?? '')
    if (!html) return { ok: false, verified: false, code: 'empty_article', text: '' }
    const cleaned = html.replace(/<(script|style|nav|header|footer|aside|noscript)[\s\S]*?<\/\1>/gi, ' ')
    const isKunUz = /(?:^|\.)kun\.uz$/i.test(new URL(url).hostname)
    const seen = new Set()
    const paragraphs = []
    let total = 0
    for (const m of cleaned.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)) {
      let p = stripTags(m[1])
      if (isKunUz) p = normalizeUzbekNewsText(p)
      if (p.length < 55) continue
      if (/(?:barcha huquqlar|huquqlar himoya|reklama|elektron manzil|oav sifatida|guvohnoma|tahririyat|telegram\s+kanalimizga|obuna\s+bo['‘’]?ling|©)/i.test(p)) {
        continue
      }
      const key = p.toLowerCase().slice(0, 64)
      if (seen.has(key)) continue
      seen.add(key)
      if (total + p.length > maxChars && paragraphs.length > 0) break
      paragraphs.push(p)
      total += p.length
      if (paragraphs.length >= 10) break
    }
    if (paragraphs.length === 0) {
      return { ok: false, verified: false, code: 'no_paragraphs', text: '' }
    }
    return {
      ok: true,
      verified: true,
      url,
      text: paragraphs.join('\n').slice(0, maxChars),
      paragraphCount: paragraphs.length,
    }
  } catch (err) {
    return {
      ok: false,
      verified: false,
      code: 'article_fetch_failed',
      text: '',
      detail: String(err?.message ?? err).slice(0, 100),
    }
  }
}
