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
    fuzzy: ['kromi', 'krome', 'krom', 'hrom', 'hromi', 'кроми'],
    contextRe: /(och|dastur|brauzer|oyna|sahifa|yop|ishga|open|launch|browser|открой|оч|дастур)/i,
  },
  {
    canonical: 'Edge',
    kind: 'app',
    exact: ['edge', 'microsoft edge'],
    fuzzy: ['edj', 'эдж'],
    contextRe: /(och|dastur|brauzer|open|launch|browser|открой)/i,
  },
  {
    canonical: 'Antigravity',
    kind: 'app',
    exact: ['antigravity', 'антигравити'],
    fuzzy: ['anti gravity', 'antigravit', 'антигравитация'],
    contextRe: /(och|dastur|loyiha|project|open|launch|ide|открой|лойиҳа)/i,
  },
  {
    canonical: 'Cursor',
    kind: 'app',
    exact: ['cursor', 'курсор'],
    fuzzy: ['kursor', 'kurser'],
    contextRe: /(och|dastur|loyiha|kod|project|open|launch|ide|открой)/i,
  },
  {
    canonical: 'Telegram',
    kind: 'app',
    exact: ['telegram', 'телеграм'],
    fuzzy: ['telegran', 'teligram', 'телеграм'],
    contextRe: /(och|dastur|xabar|kontakt|yoz|open|message|chat|открой)/i,
  },
  {
    canonical: 'YouTube',
    kind: 'web_app',
    exact: ['youtube', 'ютуб'],
    fuzzy: ['yutub', 'yutube', 'ютуб'],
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
      const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${escapeRe(fuzz)})(?=[^\\p{L}\\p{N}]|$)`, 'iu')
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
        adjusted = adjusted.replace(re, `$1${entry.canonical}`)
        break
      }
    }
  }

  return {
    resolvedEntities: resolved,
    repairedTranscript: adjusted,
  }
}
