/**
 * Context-aware, confidence-scored Uzbek entity & brand resolver (Phase 2.2.3).
 *
 * CRITICAL INVARIANT:
 *   - NEVER mutates `rawTranscript`.
 *   - Applies ASR misrecognition repairs (e.g. "kromi" -> "Chrome",
 *     "jarvirus" -> "JARVIS") ONLY when surrounding context supports it.
 *   - Returns confidence scores and preserves original matched span.
 */

export const ENTITY_CATALOG = Object.freeze([
  {
    canonical: 'JARVIS',
    kind: 'assistant',
    exact: ['jarvis', 'j.a.r.v.i.s.', 'жарвис'],
    fuzzy: ['jarvirus', 'jarviz', 'jarvys', 'jervis', 'janriy aytsa', 'jari yuzmi', 'jari yuz', 'jar yuz', 'жарвиз', 'жарвирус'],
    contextRe: null, // Wake word / vocative is valid anywhere
  },
  {
    canonical: 'Chrome',
    kind: 'app',
    exact: ['chrome', 'google chrome', 'хром'],
    fuzzy: ['kromi', 'krome', 'krom', 'hrom', 'hromi', 'chorme', 'crome', 'кроми'],
    contextRe: /(och|dastur|brauzer|oyna|sahifa|yop|ishga|open|launch|browser|close|открой|закрой|оч|дастур)/i,
  },
  {
    canonical: 'Edge',
    kind: 'app',
    exact: ['edge', 'microsoft edge'],
    fuzzy: ['edj', 'эдж'],
    contextRe: /(och|dastur|brauzer|yop|open|launch|browser|close|открой|закрой)/i,
  },
  {
    canonical: 'Antigravity',
    kind: 'app',
    exact: ['antigravity', 'антигравити'],
    fuzzy: ['anti gravity', 'antigravit', 'antigravty', 'антигравитация'],
    contextRe: /(och|dastur|loyiha|project|yop|open|launch|close|ide|открой|закрой|лойиҳа)/i,
  },
  {
    canonical: 'Cursor',
    kind: 'app',
    exact: ['cursor', 'курсор'],
    fuzzy: ['kursor', 'kurser', 'curser'],
    contextRe: /(och|dastur|loyiha|kod|project|yop|open|launch|close|ide|открой|закрой)/i,
  },
  {
    canonical: 'Telegram',
    kind: 'app',
    exact: ['telegram', 'телеграм'],
    fuzzy: ['telegran', 'teligram', 'telergam', 'telegarm', 'telgram', 'telegrm', 'teleram', 'telegaram', 'телеграм', 'телегрем'],
    contextRe: /(och|yop|dastur|xabar|kontakt|yoz|yubor|o['ʼʻ’`]?chir|ochir|tahrir|o['ʼʻ’`]?zgartir|open|close|message|chat|send|delete|edit|открой|закрой|удали|измени)/i,
  },
  {
    canonical: 'YouTube',
    kind: 'web_app',
    exact: ['youtube', 'ютуб'],
    fuzzy: ['yutub', 'yutube', 'youttube', 'youutube', 'youtub', 'yotube', 'yuotube', 'yutubb', 'ютуб'],
    contextRe: null,
  },
  {
    canonical: 'Excel',
    kind: 'app',
    exact: ['excel', 'microsoft excel', 'эксель'],
    fuzzy: ['eksil', 'eksel', 'эксел'],
    contextRe: null,
  },
  {
    canonical: 'Word',
    kind: 'app',
    exact: ['word', 'microsoft word'],
    fuzzy: ['vord', 'ворд'],
    contextRe: /(och|dastur|hujjat|fayl|doc|docx|open|открой)/i,
  },
  {
    canonical: 'PowerShell',
    kind: 'app',
    exact: ['powershell', 'повершелл'],
    fuzzy: ['povershel', 'power shell'],
    contextRe: null,
  },
  {
    canonical: 'Windows',
    kind: 'os',
    exact: ['windows', 'виндовс'],
    fuzzy: ['vindovs', 'vindos'],
    contextRe: null,
  },
  {
    canonical: 'Notepad',
    kind: 'app',
    exact: ['notepad'],
    fuzzy: ['bloknot', 'блокнот'],
    contextRe: /(och|dastur|open|launch|yoz|открой)/i,
  },
  {
    canonical: 'VaksinaMed',
    kind: 'project',
    exact: ['vaksinamed', 'vaksina med', 'ваксинамед'],
    fuzzy: ['vaksina-med', 'vaktsinamed', 'vaksina met'],
    contextRe: null,
  },
  {
    canonical: 'GitHub',
    kind: 'web_app',
    exact: ['github', 'гитхаб'],
    fuzzy: ['git hub', 'gitxab'],
    contextRe: null,
  },
])

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Damerau-Levenshtein distance (treats adjacent transpositions like "telergam" -> "telegram" as cost 1). */
function damerauLevenshtein(a, b) {
  const m = a.length
  const n = b.length
  if (Math.abs(m - n) > 2) return 99
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))
  for (let i = 0; i <= m; i++) dp[i][0] = i
  for (let j = 0; j <= n; j++) dp[0][j] = j
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1)
      }
    }
  }
  return dp[m][n]
}

const UZ_CASE_SUFFIX_RE = /['’`ʻ]?(?:dagi|dan|ning|ini|lar|lari|larni|ni|da|ga|ни|да|га|дан|нинг)$/iu

export function resolveEntities(normalizedText, searchText = normalizedText) {
  const haystack = String(normalizedText ?? '')
  const lower = haystack.toLowerCase()
  const searchLower = String(searchText ?? '').toLowerCase()
  const combined = `${lower} ${searchLower}`

  const resolved = []
  let adjusted = haystack

  for (const entry of ENTITY_CATALOG) {
    let matched = false
    for (const term of entry.exact) {
      // Allow Uzbek/Russian agglutinative case suffixes (e.g. "телеграмни", "chrome'ni")
      const re = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRe(term)}(?:['’\`ʻ]?(?:ni|da|ga|dan|ning|ini|lar|lari|larni|ни|да|га|дан|нинг))?(?=[^\\p{L}\\p{N}]|$)`, 'iu')
      if (re.test(haystack)) {
        resolved.push({
          canonical: entry.canonical,
          kind: entry.kind,
          matched: term,
          confidence: 0.98,
          contextualRepair: false,
        })
        matched = true
        break
      }
    }
    if (matched) continue

    // Fuzzy/ASR repair requires contextual evidence when contextRe is defined.
    if (entry.contextRe && !entry.contextRe.test(combined)) continue

    for (const fuzz of entry.fuzzy) {
      const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${escapeRe(fuzz)})((?:['’\`ʻ]?(?:ni|da|ga|dan|ning|ini|lar|lari|larni|ни|да|га|дан|нинг))?)(?=[^\\p{L}\\p{N}]|$)`, 'iu')
      const m = re.exec(adjusted)
      if (m) {
        resolved.push({
          canonical: entry.canonical,
          kind: entry.kind,
          matched: m[2],
          confidence: entry.contextRe ? 0.84 : 0.88,
          contextualRepair: true,
        })
        // Repair only in normalizedTranscript, NEVER in rawTranscript!
        adjusted = adjusted.replace(re, `$1${entry.canonical}$3`)
        matched = true
        break
      }
    }
    if (matched) continue

    // General typo tolerance for app/web_app names (e.g. "telegamni", "youttubedan", "poweshellni").
    if (entry.kind === 'app' || entry.kind === 'web_app') {
      const target = entry.canonical.toLowerCase()
      const maxDist = target.length >= 7 ? 2 : target.length >= 5 ? 1 : 0
      if (maxDist > 0) {
        const tokenRe = /[\p{L}\p{N}'’`ʻ]+/gu
        let tm
        while ((tm = tokenRe.exec(adjusted)) !== null) {
          const fullTok = tm[0]
          const stem = fullTok.replace(UZ_CASE_SUFFIX_RE, '')
          const stemLow = stem.toLowerCase()
          if (stemLow.length < 4 || Math.abs(stemLow.length - target.length) > maxDist) continue
          if (damerauLevenshtein(stemLow, target) <= maxDist) {
            const suffix = fullTok.slice(stem.length)
            resolved.push({
              canonical: entry.canonical,
              kind: entry.kind,
              matched: stem,
              confidence: entry.contextRe ? 0.82 : 0.86,
              contextualRepair: true,
            })
            adjusted =
              adjusted.slice(0, tm.index) +
              entry.canonical +
              suffix +
              adjusted.slice(tm.index + fullTok.length)
            break
          }
        }
      }
    }
  }

  return {
    resolvedEntities: resolved,
    repairedTranscript: adjusted,
  }
}
