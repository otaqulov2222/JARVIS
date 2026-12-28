/**
 * Free, zero-API-key, SSRF-safe live weather fetcher via Open-Meteo HTTPS API.
 *
 * Security invariants:
 *   - HTTPS only; strictly allowlisted hosts (`api.open-meteo.com`, `geocoding-api.open-meteo.com`).
 *   - Uses `bridge/net.mjs` `fetchText()` (DNS-rebinding & private-IP SSRF guard).
 *   - Never fabricates weather: returns honest unavailable error if offline.
 */

import { fetchText } from './net.mjs'

export const ALLOWED_WEATHER_HOSTS = new Set([
  'api.open-meteo.com',
  'geocoding-api.open-meteo.com',
])

export const DEFAULT_WEATHER_TIMEOUT_MS = 6_500
const DEFAULT_WEATHER_MAX_BYTES = 200_000

// Built-in instant coordinates for major Uzbekistan cities (saves geocoding round-trip!).
const KNOWN_CITIES = [
  { key: 'toshkent', aliases: ['toshkent', 'tashkent', 'ташкент', 'тошкент'], name: 'Toshkent', country: "O'zbekiston", lat: 41.2995, lon: 69.2401 },
  { key: 'samarqand', aliases: ['samarqand', 'samarkand', 'самарканд', 'самарқанд'], name: 'Samarqand', country: "O'zbekiston", lat: 39.6542, lon: 66.9597 },
  { key: 'buxoro', aliases: ['buxoro', 'bukhara', 'бухара', 'бухоро'], name: 'Buxoro', country: "O'zbekiston", lat: 39.7747, lon: 64.4286 },
  { key: 'fargona', aliases: ["farg'ona", 'fargona', 'fergana', 'фергана', 'фарғона'], name: "Farg'ona", country: "O'zbekiston", lat: 40.3842, lon: 71.7843 },
  { key: 'andijon', aliases: ['andijon', 'andijan', 'андижан', 'андижон'], name: 'Andijon', country: "O'zbekiston", lat: 40.7821, lon: 72.3442 },
  { key: 'namangan', aliases: ['namangan', 'наманган'], name: 'Namangan', country: "O'zbekiston", lat: 40.9983, lon: 71.6726 },
  { key: 'nukus', aliases: ['nukus', 'нукус'], name: 'Nukus', country: "O'zbekiston", lat: 42.4619, lon: 59.6166 },
  { key: 'qarshi', aliases: ['qarshi', 'karshi', 'карши', 'қарши'], name: 'Qarshi', country: "O'zbekiston", lat: 38.8606, lon: 65.7891 },
  { key: 'termiz', aliases: ['termiz', 'termez', 'термез', 'термиз'], name: 'Termiz', country: "O'zbekiston", lat: 37.2242, lon: 67.2783 },
  { key: 'urganch', aliases: ['urganch', 'urgench', 'ургенч', 'урганч'], name: 'Urganch', country: "O'zbekiston", lat: 41.55, lon: 60.6333 },
  { key: 'xiva', aliases: ['xiva', 'khiva', 'хива'], name: 'Xiva', country: "O'zbekiston", lat: 41.3775, lon: 60.3639 },
  { key: 'jizzax', aliases: ['jizzax', 'jizzakh', 'джизак', 'жиззах'], name: 'Jizzax', country: "O'zbekiston", lat: 40.1158, lon: 67.8422 },
  { key: 'navoiy', aliases: ['navoiy', 'navoi', 'навои', 'навоий'], name: 'Navoiy', country: "O'zbekiston", lat: 40.0844, lon: 65.3792 },
  { key: 'guliston', aliases: ['guliston', 'gulistan', 'гулистан', 'гулистон'], name: 'Guliston', country: "O'zbekiston", lat: 40.4897, lon: 68.7842 },
  { key: 'qoqon', aliases: ["qo'qon", 'qoqon', 'kokand', 'коканд', 'қўқон'], name: "Qo'qon", country: "O'zbekiston", lat: 40.5286, lon: 70.9425 },
  { key: 'chirchiq', aliases: ['chirchiq', 'chirchik', 'чирчик', 'чирчиқ'], name: 'Chirchiq', country: "O'zbekiston", lat: 41.4689, lon: 69.5822 },
  { key: 'olmaliq', aliases: ['olmaliq', 'almalyk', 'алмалык', 'олмалиқ'], name: 'Olmaliq', country: "O'zbekiston", lat: 40.8447, lon: 69.5983 },
  { key: 'moskva', aliases: ['moskva', 'moscow', 'москва'], name: 'Moskva', country: 'Rossiya', lat: 55.7558, lon: 37.6173 },
  { key: 'istanbul', aliases: ['istanbul', 'stambul', 'стамбул'], name: 'Istanbul', country: 'Turkiya', lat: 41.0082, lon: 28.9784 },
  { key: 'dubay', aliases: ['dubay', 'dubai', 'дубай'], name: 'Dubay', country: 'BAA', lat: 25.2048, lon: 55.2708 },
  { key: 'london', aliases: ['london', 'лондон'], name: 'London', country: 'Buyuk Britaniya', lat: 51.5072, lon: -0.1276 },
]

// WMO weather interpretation codes -> natural Uzbek / Russian / English descriptions.
export function describeWeatherCode(code, lang = 'uz') {
  const c = Number(code)
  const map = {
    0: { uz: 'Ochiq osmon', ru: 'Ясно', en: 'Clear sky' },
    1: { uz: 'Asosan ochiq', ru: 'Преимущественно ясно', en: 'Mainly clear' },
    2: { uz: 'Qisman bulutli', ru: 'Переменная облачность', en: 'Partly cloudy' },
    3: { uz: 'Bulutli', ru: 'Пасмурно', en: 'Overcast' },
    45: { uz: 'Tuman', ru: 'Туман', en: 'Fog' },
    48: { uz: 'Qirovli tuman', ru: 'Изморозь / туман', en: 'Rime fog' },
    51: { uz: 'Yengil mayda yomg‘ir', ru: 'Лёгкая морось', en: 'Light drizzle' },
    53: { uz: 'Mayda yomg‘ir', ru: 'Морось', en: 'Drizzle' },
    55: { uz: 'Kuchli mayda yomg‘ir', ru: 'Сильная морось', en: 'Dense drizzle' },
    56: { uz: 'Muzli mayda yomg‘ir', ru: 'Ледяная морось', en: 'Freezing drizzle' },
    57: { uz: 'Kuchli muzli mayda yomg‘ir', ru: 'Сильная ледяная морось', en: 'Heavy freezing drizzle' },
    61: { uz: 'Yengil yomg‘ir', ru: 'Небольшой дождь', en: 'Light rain' },
    63: { uz: 'Yomg‘ir', ru: 'Дождь', en: 'Rain' },
    65: { uz: 'Kuchli yomg‘ir', ru: 'Сильный дождь', en: 'Heavy rain' },
    66: { uz: 'Muzli yomg‘ir', ru: 'Ледяной дождь', en: 'Freezing rain' },
    67: { uz: 'Kuchli muzli yomg‘ir', ru: 'Сильный ледяной дождь', en: 'Heavy freezing rain' },
    71: { uz: 'Yengil qor', ru: 'Небольшой снег', en: 'Light snow' },
    73: { uz: 'Qor', ru: 'Снег', en: 'Snow' },
    75: { uz: 'Kuchli qor', ru: 'Сильный снег', en: 'Heavy snow' },
    77: { uz: 'Qor uchqunlari', ru: 'Снежные зёрна', en: 'Snow grains' },
    80: { uz: 'Qisqa muddatli yengil yomg‘ir', ru: 'Небольшой ливень', en: 'Light rain showers' },
    81: { uz: 'Jala yomg‘ir', ru: 'Ливень', en: 'Rain showers' },
    82: { uz: 'Kuchli jala', ru: 'Сильный ливень', en: 'Heavy rain showers' },
    85: { uz: 'Qisqa muddatli qor', ru: 'Снегопад', en: 'Snow showers' },
    86: { uz: 'Kuchli qor bo‘roni', ru: 'Сильный снегопад', en: 'Heavy snow showers' },
    95: { uz: 'Momaqaldiroq', ru: 'Гроза', en: 'Thunderstorm' },
    96: { uz: 'Do‘l bilan momaqaldiroq', ru: 'Гроза с градом', en: 'Thunderstorm with hail' },
    99: { uz: 'Kuchli do‘l va momaqaldiroq', ru: 'Сильная гроза с градом', en: 'Heavy thunderstorm with hail' },
  }
  const hit = map[c]
  if (hit) return lang === 'ru' ? hit.ru : lang === 'en' ? hit.en : hit.uz
  return lang === 'ru' ? 'Переменная погода' : lang === 'en' ? 'Mixed conditions' : 'O‘zgaruvchan havo'
}

function normalizeCityToken(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[‘’ʻʼ`ʹ]/g, "'")
    .trim()
}

export function lookupKnownCity(text) {
  const clean = normalizeCityToken(text)
  if (!clean) return null
  for (const city of KNOWN_CITIES) {
    for (const alias of city.aliases) {
      // Match whole word or with Uzbek/Russian locative suffixes ("toshkentda", "toshkentdagi", "samarqandga", "в ташкенте")
      const esc = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const re = new RegExp(`(?:^|[^\\p{L}])${esc}(?:da|dagi|dan|ga|ning|ni|dachi|e)?(?=$|[^\\p{L}])`, 'iu')
      if (re.test(clean)) return city
    }
  }
  return null
}

/**
 * Extract a city name from natural Uzbek/Russian/English weather queries.
 * Falls back to `defaultCity` (e.g. last queried city or "Toshkent").
 */
export function extractWeatherCity(rawText, defaultCity = 'Toshkent') {
  const hit = lookupKnownCity(rawText)
  if (hit) return hit.name

  const cleaned = String(rawText ?? '')
    .replace(/[‘’ʻʼ`ʹ]/g, "'")
    .replace(/\b(?:jarvis|jarviz|jarvys|jervis|жарвис)\b/gi, ' ')
    .replace(/\b(?:bugun\w*|ertaga\w*|indin\w*|hozir\w*|hafta\w*|ob[- ]?havo\w*|ov\s*havo\w*|obhavo\w*|havo\w*|harorat\w*|qanday|qanaqa|qancha|bo['']ladimi|boladimi|yog['']adimi|yogadimi|yomg['']ir\w*|qor\w*|issiq|sovuq|iliq|shamol|soyabon\w*|menga|ayt|aytib|ber|ko['']rsat|bilan|va|uchun|iltimos|today|tomorrow|weather|forecast|in|for|is|like|погода|прогноз|завтра|сегодня|в)\b/gi, ' ')
    .replace(/[?,!.;:()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (cleaned && cleaned.length >= 3 && cleaned.length <= 40) {
    const stripped = cleaned.replace(/(?:dachi|dagi|dan|da|ga|ni)$/i, '').trim()
    if (stripped.length >= 3) {
      return stripped[0].toUpperCase() + stripped.slice(1)
    }
  }
  return defaultCity
}

export function isAllowedWeatherUrl(rawUrl) {
  let u
  try {
    u = new URL(String(rawUrl ?? ''))
  } catch {
    return false
  }
  if (u.protocol !== 'https:') return false
  if (u.username || u.password) return false
  return ALLOWED_WEATHER_HOSTS.has(u.hostname.toLowerCase())
}

/**
 * Fetch live current weather + 3-day forecast from Open-Meteo (free, zero API key).
 */
export async function fetchWeather({
  city = 'Toshkent',
  language = 'uz',
  timeoutMs = DEFAULT_WEATHER_TIMEOUT_MS,
  fetchFn = null,
} = {}) {
  const doFetch = fetchFn ?? ((url) => fetchText(url, {
    maxBytes: DEFAULT_WEATHER_MAX_BYTES,
    timeoutMs,
    accept: 'application/json',
  }))

  let target = lookupKnownCity(city)
  if (!target) {
    const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(String(city ?? '').trim())}&count=1&language=en&format=json`
    if (!isAllowedWeatherUrl(geoUrl)) {
      return { ok: false, verified: false, state: 'failed', code: 'blocked_weather_host', error: 'Ob-havo manzili bloklandi.' }
    }
    try {
      const geoRes = await doFetch(geoUrl)
      const geoData = JSON.parse(String(geoRes?.text ?? '{}'))
      const first = Array.isArray(geoData?.results) ? geoData.results[0] : null
      if (!first || typeof first.latitude !== 'number' || typeof first.longitude !== 'number') {
        return {
          ok: false,
          verified: false,
          state: 'failed',
          code: 'city_not_found',
          error: `"${String(city ?? '').trim()}" shahri topilmadi.`,
        }
      }
      target = {
        key: String(first.name).toLowerCase(),
        name: String(first.name),
        country: String(first.country ?? ''),
        lat: first.latitude,
        lon: first.longitude,
      }
    } catch (err) {
      return {
        ok: false,
        verified: false,
        state: 'failed',
        code: 'weather_unavailable',
        error: 'Hozir ob-havo xizmatiga ulanib bo‘lmadi.',
        detail: String(err?.message ?? err).slice(0, 120),
      }
    }
  }

  const forecastUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${target.lat}&longitude=${target.lon}` +
    '&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
    '&timezone=auto&forecast_days=3'

  if (!isAllowedWeatherUrl(forecastUrl)) {
    return { ok: false, verified: false, state: 'failed', code: 'blocked_weather_host', error: 'Ob-havo manzili bloklandi.' }
  }

  try {
    const res = await doFetch(forecastUrl)
    const data = JSON.parse(String(res?.text ?? '{}'))
    const cur = data?.current
    const daily = data?.daily
    if (!cur || typeof cur.temperature_2m !== 'number') {
      return {
        ok: false,
        verified: false,
        state: 'failed',
        code: 'weather_invalid_response',
        error: 'Ob-havo ma’lumoti noto‘g‘ri formatda qaytdi.',
      }
    }

    const days = []
    if (Array.isArray(daily?.time)) {
      for (let i = 0; i < Math.min(3, daily.time.length); i++) {
        days.push({
          date: String(daily.time[i]),
          condition: describeWeatherCode(daily.weather_code?.[i], language),
          code: Number(daily.weather_code?.[i] ?? -1),
          tempMin: Number(daily.temperature_2m_min?.[i]),
          tempMax: Number(daily.temperature_2m_max?.[i]),
          precipProb: Number(daily.precipitation_probability_max?.[i] ?? 0),
        })
      }
    }

    const timeStr = String(cur.time ?? '')
    const hhmmMatch = /T(\d{2}:\d{2})/.exec(timeStr)

    return {
      ok: true,
      verified: true,
      state: 'verified',
      source: 'Open-Meteo',
      city: target.name,
      country: target.country,
      timezone: String(data?.timezone ?? ''),
      observedAt: timeStr,
      observedTime: hhmmMatch ? hhmmMatch[1] : '',
      current: {
        temp: Number(cur.temperature_2m),
        feelsLike: Number(cur.apparent_temperature ?? cur.temperature_2m),
        humidity: Number(cur.relative_humidity_2m ?? 0),
        windKmh: Number(cur.wind_speed_10m ?? 0),
        precipitationMm: Number(cur.precipitation ?? 0),
        code: Number(cur.weather_code ?? -1),
        condition: describeWeatherCode(cur.weather_code, language),
      },
      days,
      fetchedAt: new Date().toISOString(),
    }
  } catch (err) {
    return {
      ok: false,
      verified: false,
      state: 'failed',
      code: 'weather_unavailable',
      error: 'Hozir ob-havo xizmatiga ulanib bo‘lmadi.',
      detail: String(err?.message ?? err).slice(0, 120),
    }
  }
}
