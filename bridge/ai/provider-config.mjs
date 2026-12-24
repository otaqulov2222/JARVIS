/**
 * Secure backend-only multi-provider configuration & cost policy loader.
 *
 * Security invariants:
 *   - Reads environment variables exclusively on the Node.js bridge.
 *   - Never reads VITE_* variables for secrets.
 *   - Never prints, returns, or serializes raw API keys.
 *   - Free-only cost control is ON by default; paid models are blocked.
 *   - Ollama Cloud and Ollama Local default to disabled until explicitly enabled.
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const PROVIDER_IDS = Object.freeze([
  'openrouter',
  'groq',
  'gemini',
  'ollama-cloud',
  'ollama-local',
])

export const SELECTABLE_PROVIDERS = Object.freeze(['auto', ...PROVIDER_IDS])

/**
 * Parse a simple `.env` file without adding any external dependency.
 * Never overwrites variables that are already present in `process.env`.
 */
export function loadEnvFile(filePath, targetEnv = process.env) {
  const full = resolve(filePath)
  if (!existsSync(full)) return { loaded: false, path: full, count: 0 }
  let raw
  try {
    raw = readFileSync(full, 'utf8')
  } catch {
    return { loaded: false, path: full, count: 0 }
  }
  let count = 0
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    // Refuse to load VITE_* secrets into bridge config.
    if (key.startsWith('VITE_')) continue
    if (!/^[A-Z0-9_]+$/i.test(key)) continue
    if (Object.prototype.hasOwnProperty.call(targetEnv, key) && targetEnv[key] !== undefined) continue
    let val = trimmed.slice(eq + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1)
    }
    targetEnv[key] = val
    count++
  }
  return { loaded: true, path: full, count }
}

const str = (v) => {
  const s = typeof v === 'string' ? v.trim() : ''
  return s === '' ? undefined : s
}

const bool = (v, fallback = false) => {
  if (typeof v === 'boolean') return v
  const s = str(v)?.toLowerCase()
  if (s === undefined) return fallback
  if (s === 'true' || s === '1' || s === 'yes' || s === 'on') return true
  if (s === 'false' || s === '0' || s === 'no' || s === 'off') return false
  return fallback
}

const posInt = (v, fallback, min = 1, max = 1_000_000) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.floor(n)))
}

const trimSlash = (url) => url.replace(/\/+$/, '')

/**
 * Validate a provider base URL. Cloud endpoints must use HTTPS; local Ollama
 * must stay on loopback HTTP/HTTPS to prevent SSRF via misconfiguration.
 */
export function validateBaseUrl(rawUrl, { allowLoopbackHttp = false, fallback }) {
  const candidate = str(rawUrl) ?? fallback
  let parsed
  try {
    parsed = new URL(candidate)
  } catch {
    return fallback
  }
  const host = parsed.hostname.toLowerCase()
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
  if (allowLoopbackHttp) {
    if (!isLoopback) return fallback
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallback
    return trimSlash(parsed.href)
  }
  if (parsed.protocol !== 'https:') return fallback
  if (isLoopback) return fallback
  return trimSlash(parsed.href)
}

/**
 * Build full multi-provider configuration from backend environment variables.
 * Secrets stay inside the returned object only for server-side adapters; use
 * `toPublicConfig()` before sending anything over HTTP or WebSocket.
 */
export function loadProviderConfig(env = process.env) {
  const requested = (str(env.JARVIS_PROVIDER) ?? 'auto').toLowerCase()
  const selectedProvider = SELECTABLE_PROVIDERS.includes(requested) ? requested : 'auto'

  const freeOnly = bool(env.JARVIS_FREE_ONLY, true)
  const allowPaidModels = bool(env.JARVIS_ALLOW_PAID_MODELS, false)

  // Strict invariant: if freeOnly is true, paid models are ALWAYS blocked.
  const effectiveAllowPaid = !freeOnly && allowPaidModels

  const openrouterKey = str(env.OPENROUTER_API_KEY)
  const groqKey = str(env.GROQ_API_KEY)
  const geminiKey = str(env.GEMINI_API_KEY)
  const ollamaCloudKey = str(env.OLLAMA_API_KEY)

  const openrouterEnabled = bool(env.OPENROUTER_ENABLED, Boolean(openrouterKey))
  const groqEnabled = bool(env.GROQ_ENABLED, Boolean(groqKey))
  const geminiEnabled = bool(env.GEMINI_ENABLED, Boolean(geminiKey))
  // Explicitly disabled by default until account pricing/limits are verified.
  const ollamaCloudEnabled = bool(env.OLLAMA_CLOUD_ENABLED, false)
  // Explicitly disabled by default; no auto-downloads.
  const ollamaLocalEnabled = bool(env.OLLAMA_LOCAL_ENABLED, false)

  const config = {
    selectedProvider,
    costPolicy: {
      freeOnly,
      allowPaidModels: effectiveAllowPaid,
      autoTopUp: false, // Hard-coded off
      maxDailyRequestsPerProvider: posInt(env.JARVIS_MAX_DAILY_REQUESTS, 500, 1, 100_000),
      maxRequestsPerMinutePerProvider: posInt(env.JARVIS_MAX_RPM, 20, 1, 10_000),
    },
    routing: {
      timeoutMs: posInt(env.JARVIS_AI_TIMEOUT_MS, 30_000, 1000, 180_000),
      maxRetries: posInt(env.JARVIS_AI_MAX_RETRIES, 2, 0, 5),
      retryBaseDelayMs: posInt(env.JARVIS_AI_RETRY_BASE_MS, 400, 50, 5000),
      circuitFailureThreshold: posInt(env.JARVIS_CIRCUIT_THRESHOLD, 3, 1, 20),
      circuitCooldownMs: posInt(env.JARVIS_CIRCUIT_COOLDOWN_MS, 60_000, 1000, 600_000),
      priority: (str(env.JARVIS_PROVIDER_PRIORITY) ?? 'groq,openrouter,gemini,ollama-local,ollama-cloud')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s) => PROVIDER_IDS.includes(s)),
    },
    agent: {
      maxSteps: posInt(env.JARVIS_AGENT_MAX_STEPS, 6, 1, 20),
      maxExecutionMs: posInt(env.JARVIS_AGENT_MAX_MS, 60_000, 2000, 300_000),
    },
    providers: {
      openrouter: {
        id: 'openrouter',
        label: 'OpenRouter',
        kind: 'cloud',
        enabled: openrouterEnabled,
        apiKey: openrouterKey ?? null,
        hasCredentials: Boolean(openrouterKey),
        baseUrl: validateBaseUrl(env.OPENROUTER_BASE_URL, {
          fallback: 'https://openrouter.ai/api/v1',
        }),
        model: str(env.OPENROUTER_MODEL) ?? 'openrouter/free',
        maxDailyRequests: posInt(env.OPENROUTER_MAX_DAILY_REQUESTS, 200, 1, 100_000),
        maxRpm: posInt(env.OPENROUTER_MAX_RPM, 20, 1, 10_000),
        extraHeaders: {
          ...(str(env.OPENROUTER_SITE_URL) ? { 'HTTP-Referer': str(env.OPENROUTER_SITE_URL) } : {}),
          'X-Title': str(env.OPENROUTER_APP_TITLE) ?? 'JARVIS',
        },
      },
      groq: {
        id: 'groq',
        label: 'Groq',
        kind: 'cloud',
        enabled: groqEnabled,
        apiKey: groqKey ?? null,
        hasCredentials: Boolean(groqKey),
        baseUrl: validateBaseUrl(env.GROQ_BASE_URL, {
          fallback: 'https://api.groq.com/openai/v1',
        }),
        model: str(env.GROQ_MODEL) ?? null,
        maxDailyRequests: posInt(env.GROQ_MAX_DAILY_REQUESTS, 500, 1, 100_000),
        maxRpm: posInt(env.GROQ_MAX_RPM, 30, 1, 10_000),
      },
      gemini: {
        id: 'gemini',
        label: 'Google Gemini',
        kind: 'cloud',
        enabled: geminiEnabled,
        apiKey: geminiKey ?? null,
        hasCredentials: Boolean(geminiKey),
        baseUrl: validateBaseUrl(env.GEMINI_BASE_URL, {
          fallback: 'https://generativelanguage.googleapis.com/v1beta',
        }),
        model: str(env.GEMINI_MODEL) ?? null,
        maxDailyRequests: posInt(env.GEMINI_MAX_DAILY_REQUESTS, 500, 1, 100_000),
        maxRpm: posInt(env.GEMINI_MAX_RPM, 15, 1, 10_000),
      },
      'ollama-cloud': {
        id: 'ollama-cloud',
        label: 'Ollama Cloud',
        kind: 'cloud',
        enabled: ollamaCloudEnabled,
        apiKey: ollamaCloudKey ?? null,
        hasCredentials: Boolean(ollamaCloudKey),
        baseUrl: validateBaseUrl(env.OLLAMA_CLOUD_BASE_URL, {
          fallback: 'https://ollama.com/api',
        }),
        model: str(env.OLLAMA_CLOUD_MODEL) ?? null,
        maxDailyRequests: posInt(env.OLLAMA_CLOUD_MAX_DAILY_REQUESTS, 200, 1, 100_000),
        maxRpm: posInt(env.OLLAMA_CLOUD_MAX_RPM, 15, 1, 10_000),
      },
      'ollama-local': {
        id: 'ollama-local',
        label: 'Ollama Local',
        kind: 'local',
        enabled: ollamaLocalEnabled,
        apiKey: null,
        hasCredentials: true, // No API key required for local inference
        baseUrl: validateBaseUrl(env.OLLAMA_LOCAL_BASE_URL, {
          allowLoopbackHttp: true,
          fallback: 'http://127.0.0.1:11434/api',
        }),
        model: str(env.OLLAMA_LOCAL_MODEL) ?? null,
        maxDailyRequests: posInt(env.OLLAMA_LOCAL_MAX_DAILY_REQUESTS, 100_000, 1, 1_000_000),
        maxRpm: posInt(env.OLLAMA_LOCAL_MAX_RPM, 120, 1, 10_000),
      },
    },
  }

  return config
}

/**
 * Collect all secret values currently loaded in config (for redaction only).
 */
export function collectConfigSecrets(config) {
  const out = []
  for (const p of Object.values(config?.providers ?? {})) {
    if (p?.apiKey) out.push(p.apiKey)
  }
  return out
}

/**
 * Return a completely secret-free projection safe for `/health`, `/providers`,
 * and WebSocket frames.
 */
export function toPublicConfig(config) {
  const providers = {}
  for (const [id, p] of Object.entries(config.providers)) {
    providers[id] = {
      id: p.id,
      label: p.label,
      kind: p.kind,
      enabled: p.enabled,
      hasCredentials: p.hasCredentials,
      baseUrl: p.baseUrl,
      model: p.model,
      maxDailyRequests: p.maxDailyRequests,
      maxRpm: p.maxRpm,
    }
  }
  return {
    selectedProvider: config.selectedProvider,
    costPolicy: { ...config.costPolicy },
    routing: { ...config.routing },
    agent: { ...config.agent },
    providers,
  }
}
