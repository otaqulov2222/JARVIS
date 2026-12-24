import { BACKEND, BRIDGE_HTTP_URL, env } from '../config'

/**
 * What speech and AI brain capabilities are actually available, probed once at
 * boot (and refreshable on demand).
 *
 * All secrets remain exclusively in the local bridge backend. This module
 * reads only non-sensitive booleans and engine/auth state labels from `/health`.
 */

export type Capabilities = {
  /** ElevenLabs speech-to-text (Scribe) is reachable via the bridge. */
  stt: boolean
  /** ElevenLabs text-to-speech is reachable via the bridge. */
  tts: boolean
}

export type BrainHealth = {
  ready: boolean
  executableAvailable: boolean
  executableSource: string
  claudeBundled: boolean
  claudeCliOnPath: boolean
  authState: 'configured' | 'unauthenticated' | string
  authSource: string
  model: string
  effort: string
  allowWrites: boolean
  message: string
}

export type ProviderInfo = {
  id: string
  label: string
  kind: 'cloud' | 'local'
  enabled: boolean
  model: string | null
  baseUrl: string
  hasCredentials: boolean
  authStatus: string
  connectionState: string
  capabilities: {
    streaming: boolean
    toolCalling: boolean
    vision: boolean
    local: boolean
    tier: string
    freeAllowed: boolean
    costReason: string
  }
  health: {
    circuit: string
    consecutiveFailures: number
    openUntil: number | null
    available: boolean | null
    lastLatencyMs: number | null
    avgLatencyMs: number | null
    lastCheckedAt: number | null
    lastErrorCode: string | null
    lastErrorMessage: string | null
    availableModelsCount: number
  }
  usage: {
    requests: number
    successes: number
    errors: number
    rateLimits: number
    quotaExhausted: number
    rpmUsed: number
    dailyUsed: number
    maxRpm: number
    maxDailyRequests: number
    quotaBlocked: boolean
    totalTokens: number
  }
  availableModels: string[]
}

export type ProvidersSnapshot = {
  ready: boolean
  selectedProvider: string
  activeProvider: string | null
  activeModel: string | null
  costPolicy: {
    freeOnly: boolean
    allowPaidModels: boolean
    autoTopUp: boolean
    maxDailyRequestsPerProvider: number
    maxRequestsPerMinutePerProvider: number
  }
  providers: ProviderInfo[]
  usage: {
    totals: {
      requests: number
      successes: number
      errors: number
      rateLimits: number
      quotaExhausted: number
      failovers: number
      totalTokens: number
    }
  }
  fallbackEvents: Array<{
    at: number
    from: string
    to: string | null
    code: string
    reason: string
  }>
  message: string
}

export type SpeechStatus = {
  stt: {
    provider: string
    model: string
    language: string
    localReady: boolean
    blocker: string | null
  }
  tts: {
    provider: string
    model: string
    localReady: boolean
    preferredVoice: string
    blocker: string | null
  }
  metrics: {
    lastSttLatencyMs: number | null
    lastTtsLatencyMs: number | null
  }
}

export type HealthSnapshot = {
  reachable: boolean
  stt: boolean
  tts: boolean
  ttsEngine: string
  sttEngine: string
  elevenlabsConfigured: boolean
  brain: BrainHealth | null
  providers: ProvidersSnapshot | null
  speech: SpeechStatus | null
  probedAt: number
}

/** Browser-only until the probe says otherwise. Safe default: the app works. */
let current: Capabilities = { stt: false, tts: false }
let snapshot: HealthSnapshot = {
  reachable: false,
  stt: false,
  tts: false,
  ttsEngine: 'browser',
  sttEngine: 'browser',
  elevenlabsConfigured: false,
  brain: null,
  providers: null,
  speech: null,
  probedAt: 0,
}
let probed = false

/** The last known capabilities. Read synchronously by the voice and speech
 *  layers; accurate once `probeCapabilities` has resolved during boot. */
export function caps(): Capabilities {
  return current
}

export function healthSnapshot(): HealthSnapshot {
  return snapshot
}

export function brainHealth(): BrainHealth | null {
  return snapshot.brain
}

export function capabilitiesProbed(): boolean {
  return probed
}

/**
 * Ask the bridge what engines and AI brain state exist. Never throws: a failed
 * probe records `reachable: false` and leaves browser fallbacks in place.
 */
export async function probeCapabilities(): Promise<Capabilities> {
  if (BACKEND !== 'bridge') {
    current = { stt: false, tts: false }
    snapshot = {
      reachable: true,
      stt: false,
      tts: false,
      ttsEngine: 'browser',
      sttEngine: 'browser',
      elevenlabsConfigured: false,
      brain: {
        ready: Boolean(env.anthropicKey),
        executableAvailable: true,
        executableSource: 'direct-api',
        claudeBundled: false,
        claudeCliOnPath: false,
        authState: env.anthropicKey ? 'configured' : 'unauthenticated',
        authSource: env.anthropicKey ? 'direct_env' : 'none',
        model: 'claude-opus-5',
        effort: 'default',
        allowWrites: false,
        message: env.anthropicKey
          ? 'Direct API mode configured.'
          : 'No API key configured for direct mode.',
      },
      providers: null,
      speech: null,
      probedAt: Date.now(),
    }
    probed = true
    return current
  }

  try {
    const res = await fetch(`${BRIDGE_HTTP_URL}/health`, {
      signal: AbortSignal.timeout(3000),
    })
    if (res.ok) {
      const h = (await res.json()) as {
        ok?: boolean
        stt?: boolean
        tts?: boolean
        engines?: {
          tts?: string
          stt?: string
          elevenlabsConfigured?: boolean
        }
        brain?: BrainHealth
        providers?: ProvidersSnapshot
        speech?: SpeechStatus
      }
      const stt = Boolean(h.stt)
      const tts = Boolean(h.tts)
      current = { stt, tts }
      snapshot = {
        reachable: Boolean(h.ok ?? true),
        stt,
        tts,
        ttsEngine: h.engines?.tts ?? (tts ? 'elevenlabs' : 'browser'),
        sttEngine: h.engines?.stt ?? (stt ? 'elevenlabs' : 'browser'),
        elevenlabsConfigured: Boolean(h.engines?.elevenlabsConfigured ?? (tts || stt)),
        brain: h.brain ?? null,
        providers: h.providers ?? null,
        speech: h.speech ?? null,
        probedAt: Date.now(),
      }
    } else {
      snapshot = { ...snapshot, reachable: false, probedAt: Date.now() }
    }
  } catch {
    snapshot = { ...snapshot, reachable: false, probedAt: Date.now() }
  }
  probed = true
  return current
}

/** A short human label for the HUD: what voice stack is actually in play. */
export function engineLabel(): string {
  const st = snapshot.speech
  if (st?.stt.localReady && st?.tts.localReady) {
    return `${st.stt.provider} + ${st.tts.provider}`
  }
  if (st?.tts.localReady) return st.tts.provider
  const c = current
  if (c.stt && c.tts) return 'local-bridge'
  if (c.tts) return 'local-tts'
  if (env.elevenKey && BACKEND !== 'bridge') return 'ElevenLabs'
  return 'browser'
}
