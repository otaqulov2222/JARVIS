/**
 * Free, official, zero-API-key live currency exchange rate fetcher
 * via the Central Bank of Uzbekistan (`https://cbu.uz/uz/arkhiv-kursov-valyut/json/`).
 *
 * Supports USD, EUR, RUB, GBP, CNY, KZT, TRY and exact amount conversions (`100 dollar necha so'm`).
 */

import { fetchText } from './net.mjs'

export const ALLOWED_CURRENCY_HOSTS = new Set(['cbu.uz'])
export const CBU_API_URL = 'https://cbu.uz/uz/arkhiv-kursov-valyut/json/'
export const DEFAULT_CURRENCY_TIMEOUT_MS = 6_500
const DEFAULT_CURRENCY_MAX_BYTES = 400_000

const CURRENCY_META = [
  { code: 'USD', label: 'AQSH dollari', aliases: [/\b(?:usd|dollar\w*|доллар\w*|бак\w*)\b/i, /\$/] },
  { code: 'EUR', label: 'Yevro', aliases: [/\b(?:eur|yevro\w*|евро\w*)\b/i, /€/] },
  { code: 'RUB', label: 'Rossiya rubli', aliases: [/\b(?:rub|rubl\w*|рубл\w*)\b/i, /₽/] },
  { code: 'GBP', label: 'Angliya funti', aliases: [/\b(?:gbp|funt\w*|фунт\w*)\b/i, /£/] },
  { code: 'CNY', label: 'Xitoy yuani', aliases: [/\b(?:cny|yuan\w*|юан\w*)\b/i] },
  { code: 'KZT', label: "Qozog'iston tengesi", aliases: [/\b(?:kzt|tenge\w*|тенге)\b/i] },
  { code: 'TRY', label: 'Turkiya lirasi', aliases: [/\b(?:try|lira\w*|лир\w*)\b/i] },
]

export function isAllowedCurrencyUrl(rawUrl) {
  let u
  try {
    u = new URL(String(rawUrl ?? ''))
  } catch {
    return false
  }
  if (u.protocol !== 'https:') return false
  if (u.username || u.password) return false
  return ALLOWED_CURRENCY_HOSTS.has(u.hostname.toLowerCase())
}

/** Detect requested currency codes & optional conversion amount from natural Uzbek text. */
export function parseCurrencyQuery(text) {
  const s = String(text ?? '')
  const matchedCodes = []
  for (const c of CURRENCY_META) {
    if (c.aliases.some((re) => re.test(s))) matchedCodes.push(c.code)
  }
  // Extract amount: e.g. "100 dollar", "$100", "250 yevro", "50 000 rubl"
  const amtMatch =
    /(?:^|[^\p{L}\d])(\d{1,3}(?:[\s,]\d{3})+|\d+(?:[.,]\d+)?)\s*(?:dollar\w*|usd|yevro\w*|eur|rubl\w*|rub|funt\w*|gbp|yuan\w*|tenge\w*|lira\w*|\$|€|₽)/iu.exec(s) ||
    /(?:\$|€|₽)\s*(\d{1,3}(?:[\s,]\d{3})+|\d+(?:[.,]\d+)?)/iu.exec(s)
  let amount = null
  if (amtMatch) {
    const numStr = amtMatch[1].replace(/\s/g, '').replace(/,(\d{3})\b/g, '$1').replace(',', '.')
    const n = Number(numStr)
    if (Number.isFinite(n) && n > 0 && n <= 1e12) amount = n
  }
  const wantsAll = /(valyuta\w*\s+kurs\w*|kurs\s+valyut|barcha\s+kurs|asosiy\s+kurs|kurslar\b)/i.test(s) && matchedCodes.length === 0
  return {
    codes: matchedCodes.length > 0 ? matchedCodes : (wantsAll ? ['USD', 'EUR', 'RUB', 'GBP'] : ['USD', 'EUR', 'RUB']),
    amount,
    wantsAll,
  }
}

/**
 * Fetch official live exchange rates from the Central Bank of Uzbekistan (CBU.uz).
 */
export async function fetchCurrencyRates({
  codes = ['USD', 'EUR', 'RUB'],
  amount = null,
  timeoutMs = DEFAULT_CURRENCY_TIMEOUT_MS,
  fetchFn = null,
} = {}) {
  if (!isAllowedCurrencyUrl(CBU_API_URL)) {
    return { ok: false, verified: false, state: 'failed', code: 'blocked_host', error: 'Valyuta manzili bloklandi.' }
  }
  const doFetch = fetchFn ?? ((url) => fetchText(url, {
    maxBytes: DEFAULT_CURRENCY_MAX_BYTES,
    timeoutMs,
    accept: 'application/json',
  }))

  try {
    const res = await doFetch(CBU_API_URL)
    const arr = JSON.parse(String(res?.text ?? '[]'))
    if (!Array.isArray(arr) || arr.length === 0) {
      return { ok: false, verified: false, state: 'failed', code: 'currency_empty', error: 'Valyuta kurslari ma’lumoti bo‘sh qaytdi.' }
    }
    const want = new Set((Array.isArray(codes) && codes.length > 0 ? codes : ['USD', 'EUR', 'RUB']).map((c) => String(c).toUpperCase()))
    const rates = []
    for (const c of want) {
      const hit = arr.find((item) => String(item?.Ccy ?? '').toUpperCase() === c)
      if (!hit) continue
      const rate = Number(hit.Rate)
      const diff = Number(hit.Diff)
      const meta = CURRENCY_META.find((m) => m.code === c)
      rates.push({
        code: c,
        nameUz: meta?.label || String(hit.CcyNm_UZ ?? c),
        nominal: Number(hit.Nominal) || 1,
        rate,
        diff: Number.isFinite(diff) ? diff : 0,
        date: String(hit.Date ?? ''),
        ...(amount && Number.isFinite(rate) ? { convertedUzs: Number((amount * (rate / (Number(hit.Nominal) || 1))).toFixed(2)) } : {}),
      })
    }
    if (rates.length === 0) {
      return { ok: false, verified: false, state: 'failed', code: 'currency_not_found', error: 'So‘ralgan valyuta topilmadi.' }
    }
    return {
      ok: true,
      verified: true,
      state: 'verified',
      source: 'Markaziy bank (CBU.uz)',
      date: rates[0].date,
      amount: amount ?? null,
      rates,
      fetchedAt: new Date().toISOString(),
    }
  } catch (err) {
    return {
      ok: false,
      verified: false,
      state: 'failed',
      code: 'currency_unavailable',
      error: 'Hozir valyuta kurslari xizmatiga ulanib bo‘lmadi.',
      detail: String(err?.message ?? err).slice(0, 120),
    }
  }
}
