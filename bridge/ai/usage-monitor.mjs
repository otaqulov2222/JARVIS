/**
 * Per-provider usage, rate-limit (RPM), and daily quota monitoring.
 *
 * Keeps in-memory sliding windows so the router skips providers whose
 * configured free quota or rate limit is exhausted without hitting upstream.
 */

const DAY_MS = 24 * 60 * 60 * 1000
const MINUTE_MS = 60 * 1000

export class UsageMonitor {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now
    this.providers = new Map()
    this.totals = {
      requests: 0,
      successes: 0,
      errors: 0,
      rateLimits: 0,
      quotaExhausted: 0,
      failovers: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    }
  }

  _entry(providerId) {
    let e = this.providers.get(providerId)
    if (!e) {
      e = {
        requests: 0,
        successes: 0,
        errors: 0,
        rateLimits: 0,
        quotaExhausted: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        minuteTimestamps: [],
        dayTimestamps: [],
        quotaBlockedUntil: 0,
        rateLimitHeaders: null,
        lastUsedAt: null,
        lastErrorCode: null,
      }
      this.providers.set(providerId, e)
    }
    return e
  }

  _prune(entry, now) {
    const minCut = now - MINUTE_MS
    const dayCut = now - DAY_MS
    while (entry.minuteTimestamps.length && entry.minuteTimestamps[0] < minCut) {
      entry.minuteTimestamps.shift()
    }
    while (entry.dayTimestamps.length && entry.dayTimestamps[0] < dayCut) {
      entry.dayTimestamps.shift()
    }
  }

  canSend(providerId, { maxRpm = Infinity, maxDailyRequests = Infinity } = {}) {
    const now = this.now()
    const e = this._entry(providerId)
    this._prune(e, now)

    if (e.quotaBlockedUntil > now) {
      return {
        allowed: false,
        reason: 'quota_exhausted',
        retryAfterMs: e.quotaBlockedUntil - now,
      }
    }
    if (e.minuteTimestamps.length >= maxRpm) {
      const oldest = e.minuteTimestamps[0]
      return {
        allowed: false,
        reason: 'rate_limited',
        retryAfterMs: Math.max(1000, MINUTE_MS - (now - oldest)),
      }
    }
    if (e.dayTimestamps.length >= maxDailyRequests) {
      const oldest = e.dayTimestamps[0]
      return {
        allowed: false,
        reason: 'quota_exhausted',
        retryAfterMs: Math.max(1000, DAY_MS - (now - oldest)),
      }
    }
    return { allowed: true, reason: null, retryAfterMs: 0 }
  }

  recordRequest(providerId) {
    const now = this.now()
    const e = this._entry(providerId)
    this._prune(e, now)
    e.requests += 1
    e.minuteTimestamps.push(now)
    e.dayTimestamps.push(now)
    e.lastUsedAt = now
    this.totals.requests += 1
  }

  recordSuccess(providerId, usage = null, rateLimitHeaders = null) {
    const e = this._entry(providerId)
    e.successes += 1
    e.lastErrorCode = null
    this.totals.successes += 1
    if (usage && typeof usage === 'object') {
      const pt = Number(usage.promptTokens ?? usage.prompt_tokens ?? 0) || 0
      const ct = Number(usage.completionTokens ?? usage.completion_tokens ?? 0) || 0
      const tt = Number(usage.totalTokens ?? usage.total_tokens ?? pt + ct) || pt + ct
      e.promptTokens += pt
      e.completionTokens += ct
      e.totalTokens += tt
      this.totals.promptTokens += pt
      this.totals.completionTokens += ct
      this.totals.totalTokens += tt
    }
    if (rateLimitHeaders) {
      e.rateLimitHeaders = { ...rateLimitHeaders }
    }
  }

  recordError(providerId, code, retryAfterMs = null) {
    const now = this.now()
    const e = this._entry(providerId)
    e.errors += 1
    e.lastErrorCode = code ?? 'provider_error'
    this.totals.errors += 1

    if (code === 'rate_limited') {
      e.rateLimits += 1
      this.totals.rateLimits += 1
      e.quotaBlockedUntil = Math.max(e.quotaBlockedUntil, now + (retryAfterMs ?? 15_000))
    } else if (code === 'quota_exhausted' || code === 'billing_error') {
      e.quotaExhausted += 1
      this.totals.quotaExhausted += 1
      // Default cooldown: 1 hour on daily quota exhaustion unless header specifies otherwise.
      e.quotaBlockedUntil = Math.max(e.quotaBlockedUntil, now + (retryAfterMs ?? 60 * 60 * 1000))
    }
  }

  recordFailover() {
    this.totals.failovers += 1
  }

  snapshot(providerId) {
    const now = this.now()
    const e = this._entry(providerId)
    this._prune(e, now)
    return {
      requests: e.requests,
      successes: e.successes,
      errors: e.errors,
      rateLimits: e.rateLimits,
      quotaExhausted: e.quotaExhausted,
      rpmUsed: e.minuteTimestamps.length,
      dailyUsed: e.dayTimestamps.length,
      quotaBlocked: e.quotaBlockedUntil > now,
      quotaBlockedUntil: e.quotaBlockedUntil > now ? e.quotaBlockedUntil : null,
      promptTokens: e.promptTokens,
      completionTokens: e.completionTokens,
      totalTokens: e.totalTokens,
      rateLimitHeaders: e.rateLimitHeaders,
      lastUsedAt: e.lastUsedAt,
      lastErrorCode: e.lastErrorCode,
    }
  }

  allSnapshots() {
    const byProvider = {}
    for (const id of this.providers.keys()) {
      byProvider[id] = this.snapshot(id)
    }
    return {
      totals: { ...this.totals },
      providers: byProvider,
    }
  }
}
