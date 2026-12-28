/**
 * Free, zero-API-key, SSRF-safe live football scores, team schedules & standings fetcher
 * via ESPN's public Soccer API (`site.api.espn.com`).
 *
 * Supports:
 *   - APL (English Premier League / `eng.1`)
 *   - La Liga (`esp.1`)
 *   - Bundesliga (`ger.1`)
 *   - Seriya A (`ita.1`)
 *   - Liga 1 (`fra.1`)
 *   - Chempionlar Ligasi (`uefa.champions`)
 *   - Yevropa Ligasi (`uefa.europa`)
 *   - Club-level upcoming fixtures ("Liverpoolni keyingi oyini qachon", "Real Madrid o'yini", etc.)
 */

import { fetchText } from './net.mjs'

export const ALLOWED_FOOTBALL_HOSTS = new Set(['site.api.espn.com'])
export const DEFAULT_FOOTBALL_TIMEOUT_MS = 6_500
const DEFAULT_FOOTBALL_MAX_BYTES = 500_000
const TEAM_CACHE_TTL_MS = 24 * 60 * 60 * 1000
const teamListCache = new Map() // leagueCode -> { fetchedAt, teams: [{ id, name, key }] }

const LEAGUES = [
  { code: 'eng.1', name: 'APL (Angliya Premyer-ligasi)', aliases: [/\b(?:apl|epl)\b/i, /angliya/i, /prem[yi]?er[\s-]*liga/i, /premier\s+league/i, /англи/i, /апл/i] },
  { code: 'esp.1', name: 'La Liga (Ispaniya)', aliases: [/la\s*liga/i, /ispaniya/i, /ла\s*лига/i, /испан/i] },
  { code: 'ger.1', name: 'Bundesliga (Germaniya)', aliases: [/bundesliga/i, /germaniya/i, /бундеслиг/i, /герман/i] },
  { code: 'ita.1', name: 'Seriya A (Italiya)', aliases: [/seriya?\s*a/i, /serie\s*a/i, /italiya/i, /серия\s*а/i, /итал/i] },
  { code: 'fra.1', name: 'Liga 1 (Fransiya)', aliases: [/liga\s*1/i, /ligue\s*1/i, /fransiya/i, /лига\s*1/i, /франц/i] },
  { code: 'uefa.champions', name: 'Chempionlar Ligasi (UEFA)', aliases: [/chempionlar\s+liga/i, /\bechl\b/i, /\bucl\b/i, /champions\s+league/i, /лига\s+чемпион/i] },
  { code: 'uefa.europa', name: 'Yevropa Ligasi (UEFA)', aliases: [/yevropa\s+liga/i, /europa\s+league/i, /лига\s+европ/i] },
]

// Well-known clubs with Uzbek/Russian/English spellings mapped to ESPN league + search key.
const KNOWN_TEAMS = [
  // APL
  { league: 'eng.1', name: 'Liverpool', match: 'liverpool', re: /liverp[ou]{1,2}l|ливерпул/i },
  { league: 'eng.1', name: 'Arsenal', match: 'arsenal', re: /\barsenal|арсенал/i },
  { league: 'eng.1', name: 'Manchester City', match: 'manchester city', re: /man(?:chester)?\s*(?:siti|city)|ман(?:\s*сити|честер\s*сити)/i },
  { league: 'eng.1', name: 'Manchester United', match: 'manchester united', re: /man(?:chester)?\s*(?:yunayted|united|utd)|ман(?:\s*юнайтед|честер\s*юнайтед)/i },
  { league: 'eng.1', name: 'Chelsea', match: 'chelsea', re: /chels[ei]|челси/i },
  { league: 'eng.1', name: 'Tottenham Hotspur', match: 'tottenham', re: /totten[hx]em|tottenham|тоттенхэм/i },
  { league: 'eng.1', name: 'Aston Villa', match: 'aston villa', re: /aston\s*villa|астон\s*вилла/i },
  { league: 'eng.1', name: 'Newcastle United', match: 'newcastle', re: /nyukasl|newcastle|ньюкасл/i },
  { league: 'eng.1', name: 'Brighton & Hove Albion', match: 'brighton', re: /brayton|brighton|брайтон/i },
  { league: 'eng.1', name: 'Everton', match: 'everton', re: /everton|эвертон/i },
  { league: 'eng.1', name: 'Leeds United', match: 'leeds', re: /\blids\b|leeds|лидс/i },
  { league: 'eng.1', name: 'Crystal Palace', match: 'crystal palace', re: /kristal\s*pelas|crystal\s*palace|кристал\s*пэлас/i },
  { league: 'eng.1', name: 'Brentford', match: 'brentford', re: /brentford|брентфорд/i },
  { league: 'eng.1', name: 'Nottingham Forest', match: 'nottingham forest', re: /nottingem|nottingham/i },
  { league: 'eng.1', name: 'Fulham', match: 'fulham', re: /fulxem|fulham|фулхэм/i },
  // La Liga
  { league: 'esp.1', name: 'Real Madrid', match: 'real madrid', re: /real\s*madrid|реал\s*мадрид|\breal\b/i },
  { league: 'esp.1', name: 'Barcelona', match: 'barcelona', re: /barselona|barcelona|\bbarsa\b|барселон/i },
  { league: 'esp.1', name: 'Atletico Madrid', match: 'atletico', re: /atletiko|atletico|atlético|атлетико/i },
  // Bundesliga
  { league: 'ger.1', name: 'Bayern Munich', match: 'bayern', re: /bavariya|bayern|бавари/i },
  { league: 'ger.1', name: 'Borussia Dortmund', match: 'dortmund', re: /borussiya|dortmund|борусси/i },
  { league: 'ger.1', name: 'Bayer Leverkusen', match: 'leverkusen', re: /bayer\s*lever|leverkusen|байер/i },
  // Serie A
  { league: 'ita.1', name: 'Juventus', match: 'juventus', re: /yuventus|juventus|ювентус/i },
  { league: 'ita.1', name: 'AC Milan', match: 'ac milan', re: /\bmilan\b|милан/i },
  { league: 'ita.1', name: 'Internazionale', match: 'internazionale', re: /\binter\b|интер\b/i },
  { league: 'ita.1', name: 'Napoli', match: 'napoli', re: /napoli|наполи/i },
  { league: 'ita.1', name: 'AS Roma', match: 'roma', re: /\broma\b|рома\b/i },
  // Ligue 1
  { league: 'fra.1', name: 'Paris Saint-Germain', match: 'paris saint-germain', re: /\bpsj\b|\bpsg\b|parij|paris\s*saint|псж/i },
  { league: 'fra.1', name: 'Marseille', match: 'marseille', re: /marsel|marseille|марсел/i },
]

export function detectFootballTeam(text) {
  const s = String(text ?? '')
  for (const t of KNOWN_TEAMS) {
    if (t.re.test(s)) return t
  }
  return null
}

export function detectFootballLeague(text) {
  const s = String(text ?? '')
  for (const l of LEAGUES) {
    if (l.aliases.some((re) => re.test(s))) return l
  }
  const team = detectFootballTeam(s)
  if (team) return LEAGUES.find((l) => l.code === team.league) ?? LEAGUES[0]
  return LEAGUES[0] // Default to APL (most popular in Uzbekistan)
}

export function isAllowedFootballUrl(rawUrl) {
  let u
  try {
    u = new URL(String(rawUrl ?? ''))
  } catch {
    return false
  }
  if (u.protocol !== 'https:') return false
  if (u.username || u.password) return false
  return ALLOWED_FOOTBALL_HOSTS.has(u.hostname.toLowerCase())
}

function toYyyymmdd(d) {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
}

function formatLocalKickoff(isoStr) {
  const ts = Date.parse(String(isoStr ?? ''))
  if (!Number.isFinite(ts)) return { dateKey: '', dateLabel: '', timeLabel: '' }
  const d = new Date(ts)
  const day = String(d.getDate()).padStart(2, '0')
  const mon = String(d.getMonth() + 1).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return {
    dateKey: toYyyymmdd(d),
    dateLabel: `${day}.${mon}`,
    timeLabel: `${hh}:${mm}`,
  }
}

function parseEvents(data) {
  const events = Array.isArray(data?.events) ? data.events : []
  return events.map((e) => {
    const comp = e?.competitions?.[0]
    const competitors = Array.isArray(comp?.competitors) ? comp.competitors : []
    const home = competitors.find((c) => c?.homeAway === 'home') ?? competitors[0]
    const away = competitors.find((c) => c?.homeAway === 'away') ?? competitors[1]
    const stType = e?.status?.type ?? {}
    const state = String(stType.state ?? 'pre') // 'pre' | 'in' | 'post'
    const clock = String(e?.status?.displayClock ?? '').trim()
    const ko = formatLocalKickoff(e?.date)
    let statusUz = 'Rejalashtirilgan'
    if (state === 'post') statusUz = 'Yakunlandi'
    else if (state === 'in') statusUz = clock ? `Jonli (${clock})` : 'Jonli'
    const homeName = String(home?.team?.displayName ?? home?.team?.name ?? '—')
    const awayName = String(away?.team?.displayName ?? away?.team?.name ?? '—')
    return {
      id: String(e?.id ?? ''),
      date: String(e?.date ?? ''),
      dateKey: ko.dateKey,
      dateLabel: ko.dateLabel,
      timeLabel: ko.timeLabel,
      home: homeName,
      away: awayName,
      homeScore: home?.score != null && state !== 'pre' ? String(home.score) : null,
      awayScore: away?.score != null && state !== 'pre' ? String(away.score) : null,
      state,
      statusUz,
      ...(e?.league?.name ? { leagueName: String(e.league.name) } : {}),
    }
  })
}

async function resolveTeamId(leagueCode, teamQuery, doFetch) {
  const cached = teamListCache.get(leagueCode)
  let teams = cached && (Date.now() - cached.fetchedAt) < TEAM_CACHE_TTL_MS ? cached.teams : null
  if (!teams) {
    const teamsUrl = `https://site.api.espn.com/apis/site/v2/sports/soccer/${leagueCode}/teams`
    if (!isAllowedFootballUrl(teamsUrl)) return null
    const res = await doFetch(teamsUrl)
    const data = JSON.parse(String(res?.text ?? '{}'))
    const raw = data?.sports?.[0]?.leagues?.[0]?.teams ?? []
    teams = raw.map((x) => ({
      id: String(x?.team?.id ?? ''),
      name: String(x?.team?.displayName ?? x?.team?.name ?? ''),
      key: String(x?.team?.displayName ?? x?.team?.name ?? '').toLowerCase(),
    })).filter((t) => t.id && t.name)
    if (teams.length > 0) teamListCache.set(leagueCode, { fetchedAt: Date.now(), teams })
  }
  const q = String(teamQuery ?? '').toLowerCase()
  return teams.find((t) => t.key.includes(q)) ?? teams.find((t) => q.includes(t.key)) ?? null
}

/**
 * Fetch live football matches (today in local time + upcoming fallback), team fixtures, or standings.
 */
export async function fetchFootballData({
  league = 'eng.1',
  team = '',
  mode = 'matches', // 'matches' | 'standings'
  when = 'today', // 'today' | 'tomorrow' | 'upcoming'
  now = new Date(),
  timeoutMs = DEFAULT_FOOTBALL_TIMEOUT_MS,
  fetchFn = null,
} = {}) {
  const teamMeta = team ? (detectFootballTeam(team) ?? { league, name: team, match: String(team).toLowerCase() }) : null
  const leagueCode = teamMeta?.league || league
  const leagueMeta = LEAGUES.find((l) => l.code === leagueCode) ?? detectFootballLeague(leagueCode)
  const doFetch = fetchFn ?? ((url) => fetchText(url, {
    maxBytes: DEFAULT_FOOTBALL_MAX_BYTES,
    timeoutMs,
    accept: 'application/json',
  }))

  // Team-specific upcoming schedule ("Liverpoolni keyingi oyini qachon", "Arsenal o'yini")
  if (teamMeta && mode === 'matches') {
    try {
      const resolved = await resolveTeamId(leagueMeta.code, teamMeta.match || teamMeta.name, doFetch)
      if (!resolved) {
        return {
          ok: false,
          verified: false,
          state: 'failed',
          code: 'team_not_found',
          error: `"${teamMeta.name}" jamoasi ${leagueMeta.name} ro‘yxatida topilmadi.`,
        }
      }
      const schedUrl = `https://site.api.espn.com/apis/site/v2/sports/soccer/${leagueMeta.code}/teams/${resolved.id}/schedule?fixture=true`
      if (!isAllowedFootballUrl(schedUrl)) {
        return { ok: false, verified: false, state: 'failed', code: 'blocked_host', error: 'Futbol manzili bloklandi.' }
      }
      const res = await doFetch(schedUrl)
      const data = JSON.parse(String(res?.text ?? '{}'))
      const nowMs = now.getTime()
      const upcoming = parseEvents(data)
        .filter((e) => !e.date || Date.parse(e.date) >= nowMs - 3 * 3600_000)
        .slice(0, 5)
      return {
        ok: true,
        verified: true,
        state: 'verified',
        mode: 'team_matches',
        source: 'ESPN Soccer',
        team: resolved.name,
        league: leagueMeta.name,
        leagueCode: leagueMeta.code,
        matches: upcoming,
        fetchedAt: new Date().toISOString(),
      }
    } catch (err) {
      return {
        ok: false,
        verified: false,
        state: 'failed',
        code: 'football_unavailable',
        error: 'Hozir futbol o‘yinlari xizmatiga ulanib bo‘lmadi.',
        detail: String(err?.message ?? err).slice(0, 120),
      }
    }
  }

  if (mode === 'standings') {
    const url = `https://site.api.espn.com/apis/v2/sports/soccer/${leagueMeta.code}/standings`
    if (!isAllowedFootballUrl(url)) {
      return { ok: false, verified: false, state: 'failed', code: 'blocked_host', error: 'Futbol manzili bloklandi.' }
    }
    try {
      const res = await doFetch(url)
      const data = JSON.parse(String(res?.text ?? '{}'))
      const entries = data?.children?.[0]?.standings?.entries
      if (!Array.isArray(entries) || entries.length === 0) {
        return { ok: false, verified: false, state: 'failed', code: 'standings_empty', error: 'Turnir jadvali hozircha mavjud emas.' }
      }
      const stat = (e, name) => e?.stats?.find((s) => s?.name === name)?.value ?? ''
      const table = entries.slice(0, 10).map((e, idx) => ({
        rank: Number(stat(e, 'rank')) || idx + 1,
        team: String(e?.team?.displayName ?? e?.team?.name ?? '—'),
        played: Number(stat(e, 'gamesPlayed')) || 0,
        points: Number(stat(e, 'points')) || 0,
      }))
      table.sort((a, b) => a.rank - b.rank)
      return {
        ok: true,
        verified: true,
        state: 'verified',
        mode: 'standings',
        source: 'ESPN Soccer',
        league: leagueMeta.name,
        leagueCode: leagueMeta.code,
        standings: table,
        fetchedAt: new Date().toISOString(),
      }
    } catch (err) {
      return {
        ok: false,
        verified: false,
        state: 'failed',
        code: 'football_unavailable',
        error: 'Hozir futbol ma’lumotlari xizmatiga ulanib bo‘lmadi.',
        detail: String(err?.message ?? err).slice(0, 120),
      }
    }
  }

  // Matches mode: fetch yesterday & today single-day ESPN scoreboards in parallel (ESPN returns 400 for 3-day ranges!)
  // so Tashkent UTC+5 early-morning matches (e.g. 2026-12-27T20:00Z -> 2026-12-28 01:00) are NEVER missed!
  const targetDay = new Date(now.getTime())
  if (when === 'tomorrow') targetDay.setDate(targetDay.getDate() + 1)
  const targetKey = toYyyymmdd(targetDay)
  const prev = new Date(targetDay.getTime() - 86_400_000)
  const dayUrls = [
    `https://site.api.espn.com/apis/site/v2/sports/soccer/${leagueMeta.code}/scoreboard?dates=${toYyyymmdd(prev)}`,
    `https://site.api.espn.com/apis/site/v2/sports/soccer/${leagueMeta.code}/scoreboard?dates=${targetKey}`,
  ]
  const defaultUrl = `https://site.api.espn.com/apis/site/v2/sports/soccer/${leagueMeta.code}/scoreboard`

  if (!dayUrls.every(isAllowedFootballUrl) || !isAllowedFootballUrl(defaultUrl)) {
    return { ok: false, verified: false, state: 'failed', code: 'blocked_host', error: 'Futbol manzili bloklandi.' }
  }

  try {
    const seenIds = new Set()
    const allRange = []
    const responses = await Promise.all(dayUrls.map((u) => doFetch(u)))
    for (const res of responses) {
      const data = JSON.parse(String(res?.text ?? '{}'))
      for (const ev of parseEvents(data)) {
        if (ev.id && seenIds.has(ev.id)) continue
        if (ev.id) seenIds.add(ev.id)
        allRange.push(ev)
      }
    }
    const dayMatches = allRange.filter((e) => e.dateKey === targetKey)
    if (dayMatches.length > 0 && when !== 'upcoming') {
      return {
        ok: true,
        verified: true,
        state: 'verified',
        mode: 'matches',
        when,
        hasTargetDayMatches: true,
        source: 'ESPN Soccer',
        league: leagueMeta.name,
        leagueCode: leagueMeta.code,
        matches: dayMatches,
        fetchedAt: new Date().toISOString(),
      }
    }

    const upRes = await doFetch(defaultUrl)
    const upData = JSON.parse(String(upRes?.text ?? '{}'))
    const upcoming = parseEvents(upData)
    return {
      ok: true,
      verified: true,
      state: 'verified',
      mode: 'matches',
      when,
      hasTargetDayMatches: false,
      source: 'ESPN Soccer',
      league: leagueMeta.name,
      leagueCode: leagueMeta.code,
      matches: upcoming.slice(0, 8),
      fetchedAt: new Date().toISOString(),
    }
  } catch (err) {
    return {
      ok: false,
      verified: false,
      state: 'failed',
      code: 'football_unavailable',
      error: 'Hozir futbol o‘yinlari xizmatiga ulanib bo‘lmadi.',
      detail: String(err?.message ?? err).slice(0, 120),
    }
  }
}
