import { useStore } from '../store'

/**
 * Localized filler speech so Gapiring Edge v2 Uzbek TTS never speaks hardcoded
 * English lines like "Yes, sir?" during an Uzbek session.
 */

type PoolSet = {
  working: string[]
  acknowledge: string[]
  attention: string[]
  browser: string[]
  search: string[]
  files: string[]
  system: string[]
}

const POOLS: Record<'uz-Latn' | 'uz-Cyrl' | 'en', PoolSet> = {
  'uz-Latn': {
    working: ['Bajarilmoqda.', 'Tekshirilmoqda.', 'Tayyorlanmoqda.', 'Qidirilmoqda.'],
    acknowledge: ['Tushunarli.', 'Hoziroq bajaraman.', 'Boshlandi.'],
    attention: ['Labbay, eshitaman.', 'JARVIS sizni tinglamoqda.', 'Buyruqni ayting.'],
    browser: ['Brauzer ochilmoqda.', 'Sahifa tekshirilmoqda.'],
    search: ['Qidiruv bajarilmoqda.', "Ma'lumot qidirilmoqda."],
    files: ['Fayllar tekshirilmoqda.', 'Loyiha qidirilmoqda.'],
    system: ['Tizim xotirasi tekshirilmoqda.', 'Kompyuter holati tekshirilmoqda.'],
  },
  'uz-Cyrl': {
    working: ['Бажарилмоқда.', 'Текширилмоқда.', 'Тайёрланмоқда.', 'Қидирилмоқда.'],
    acknowledge: ['Тушунарли.', 'Ҳозироқ бажараман.', 'Бошланди.'],
    attention: ['Лаббай, эшитаман.', 'JARVIS сизни тингламоқда.', 'Буйруқни айтинг.'],
    browser: ['Браузер очилмоқда.', 'Саҳифа текширилмоқда.'],
    search: ['Қидирув бажарилмоқда.', 'Маълумот қидирилмоқда.'],
    files: ['Файллар текширилмоқда.', 'Лойиҳа қидирилмоқда.'],
    system: ['Тизим хотираси текширилмоқда.', 'Компьютер ҳолати текширилмоқда.'],
  },
  en: {
    working: ['Working on it.', 'Checking now.', 'Processing.'],
    acknowledge: ['Understood.', 'Starting now.'],
    attention: ['Listening.', 'Go ahead.'],
    browser: ['Opening browser.', 'Checking page.'],
    search: ['Searching.', 'Checking records.'],
    files: ['Checking files.', 'Searching workspace.'],
    system: ['Checking system status.'],
  },
}

const lastIdx: Record<string, number> = {}

function pick(key: string, items: string[]): string {
  if (!items.length) return ''
  if (items.length === 1) return items[0]
  let idx = lastIdx[key] ?? -1
  while (idx === (lastIdx[key] ?? -1)) {
    idx = Math.floor(Math.random() * items.length)
  }
  lastIdx[key] = idx
  return items[idx]
}

function currentSet(): PoolSet {
  const lang = useStore.getState().language
  if (lang === 'uz-Cyrl') return POOLS['uz-Cyrl']
  if (lang === 'en') return POOLS.en
  return POOLS['uz-Latn']
}

export function working(): string {
  return pick('working', currentSet().working)
}

export function acknowledge(): string {
  return pick('acknowledge', currentSet().acknowledge)
}

export function attention(): string {
  return pick('attention', currentSet().attention)
}

export function forTool(toolName: string): string {
  const name = toolName.toLowerCase()
  const s = currentSet()
  if (/browser|chrome|url/.test(name)) return pick('browser', s.browser)
  if (/search|web|fetch/.test(name)) return pick('search', s.search)
  if (/file|workspace|read/.test(name)) return pick('files', s.files)
  if (/system|running_apps|window|display|screen/.test(name)) return pick('system', s.system)
  return pick('working', s.working)
}
