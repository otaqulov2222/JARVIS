/**
 * Provider health tracker & circuit breaker.
 *
 * Prevents hammering a failing or unauthenticated provider while automatically
 * allowing recovery probes once the cooldown window elapses (half-open state).
 */

export class ProviderHealthMonitor {
  constructor({
    failureThreshold = 3,
    cooldownMs = 60_000,
    now = () => Date.now(),
  } = {}) {
    this.failureThreshold = failureThreshold
    this.cooldownMs = cooldownMs
    this.now = now
    this.states = new Map()
  }

  _get(id) {
    let s = this.states.get(id)
    if (!s) {
      s = {
        circuit: 'closed', // 'closed' | 'open' | 'half-open'
        consecutiveFailures: 0,
        openUntil: 0,
        lastLatencyMs: null,
        avgLatencyMs: null,
        latencySamples: [],
        lastCheckedAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        available: null, // null = unknown, true/false after probe or call
        availableModels: [],
      }
      this.states.set(id, s)
    }
    return s
  }

  canAttempt(id) {
    const s = this._get(id)
    const now = this.now()
    if (s.circuit === 'open') {
      if (now >= s.openUntil) {
        s.circuit = 'half-open'
        return { allowed: true, state: 'half-open', retryAfterMs: 0 }
      }
      return { allowed: false, state: 'open', retryAfterMs: s.openUntil - now }
    }
    return { allowed: true, state: s.circuit, retryAfterMs: 0 }
  }

  recordSuccess(id, latencyMs = null) {
    const s = this._get(id)
    s.circuit = 'closed'
    s.consecutiveFailures = 0
    s.openUntil = 0
    s.available = true
    s.lastErrorCode = null
    s.lastErrorMessage = null
    s.lastCheckedAt = this.now()
    if (typeof latencyMs === 'number' && Number.isFinite(latencyMs) && latencyMs >= 0) {
      s.lastLatencyMs = Math.round(latencyMs)
      s.latencySamples.push(s.lastLatencyMs)
      if (s.latencySamples.length > 20) s.latencySamples.shift()
      s.avgLatencyMs = Math.round(
        s.latencySamples.reduce((a, b) => a + b, 0) / s.latencySamples.length,
      )
    }
  }

  recordFailure(id, code, message = '', { openImmediately = false } = {}) {
    const s = this._get(id)
    const now = this.now()
    s.consecutiveFailures += 1
    s.lastCheckedAt = now
    s.lastErrorCode = code ?? 'provider_error'
    s.lastErrorMessage = String(message ?? '').slice(0, 200)
    if (code === 'auth_invalid' || code === 'missing_credentials' || code === 'network_error') {
      s.available = false
    }
    if (openImmediately || s.consecutiveFailures >= this.failureThreshold || s.circuit === 'half-open') {
      s.circuit = 'open'
      // Longer cooldown for invalid credentials so we don't spam the same bad key.
      const mult = code === 'auth_invalid' ? 5 : 1
      s.openUntil = now + this.cooldownMs * mult
    }
  }

  recordProbe(id, { available, latencyMs = null, models = null, errorCode = null, errorMessage = null }) {
    const s = this._get(id)
    s.available = Boolean(available)
    s.lastCheckedAt = this.now()
    if (Array.isArray(models)) s.availableModels = models.slice(0, 100)
    if (available) {
      s.lastErrorCode = null
      s.lastErrorMessage = null
      if (typeof latencyMs === 'number' && Number.isFinite(latencyMs)) {
        s.lastLatencyMs = Math.round(latencyMs)
      }
      if (s.circuit === 'open' || s.circuit === 'half-open') {
        s.circuit = 'closed'
        s.consecutiveFailures = 0
        s.openUntil = 0
      }
    } else {
      s.lastErrorCode = errorCode ?? 'unavailable'
      s.lastErrorMessage = errorMessage ? String(errorMessage).slice(0, 200) : null
    }
  }

  snapshot(id) {
    const s = this._get(id)
    const now = this.now()
    const effectiveCircuit =
      s.circuit === 'open' && now >= s.openUntil ? 'half-open' : s.circuit
    return {
      circuit: effectiveCircuit,
      consecutiveFailures: s.consecutiveFailures,
      openUntil: effectiveCircuit === 'open' ? s.openUntil : null,
      available: s.available,
      lastLatencyMs: s.lastLatencyMs,
      avgLatencyMs: s.avgLatencyMs,
      lastCheckedAt: s.lastCheckedAt,
      lastErrorCode: s.lastErrorCode,
      lastErrorMessage: s.lastErrorMessage,
      availableModelsCount: s.availableModels.length,
    }
  }

  getAvailableModels(id) {
    return [...this._get(id).availableModels]
  }
}
