/**
 * Unified multi-provider ModelRouter.
 *
 * Guarantees:
 *   - Free-first cost policy: paid/unverified models are NEVER invoked when
 *     `JARVIS_FREE_ONLY=true` or `JARVIS_ALLOW_PAID_MODELS=false`.
 *   - Auth failures are NEVER retried with the same invalid key.
 *   - Bounded exponential backoff retries apply only to transient errors.
 *   - Circuit breaker & quota/RPM checks skip degraded providers cleanly.
 *   - Failover uses only explicitly enabled, approved free providers.
 *   - Switching providers preserves the full conversation history passed in.
 *   - All errors & failover events are redacted before logging or returning.
 */

import {
  ERROR_CODES,
  ProviderError,
  redactSecrets,
} from './errors.mjs'
import { evaluateModelCost, parseApprovedFreeModels } from './capability-registry.mjs'
import { collectConfigSecrets } from './provider-config.mjs'

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })

export class ModelRouter {
  constructor({
    config,
    registry,
    healthMonitor,
    usageMonitor,
    approvedFreeModels = parseApprovedFreeModels(),
    fetchFn = fetch,
    sleepFn = sleep,
    now = () => Date.now(),
  }) {
    this.config = config
    this.registry = registry
    this.health = healthMonitor
    this.usage = usageMonitor
    this.approvedFreeModels = approvedFreeModels
    this.fetchFn = fetchFn
    this.sleepFn = sleepFn
    this.now = now
    this.selectedProvider = config.selectedProvider ?? 'auto'
    this.activeProvider = null
    this.activeModel = null
    this.fallbackEvents = []
  }

  setProvider(providerId) {
    const id = String(providerId ?? 'auto').trim().toLowerCase()
    if (id !== 'auto' && !this.registry.get(id)) {
      throw new ProviderError({
        code: ERROR_CODES.INVALID_INPUT,
        message: `Unknown provider "${providerId}".`,
        provider: id,
        retryable: false,
        failoverAllowed: false,
      })
    }
    this.selectedProvider = id
    return this.selectedProvider
  }

  getSelectedProvider() {
    return this.selectedProvider
  }

  _recordFallback(event) {
    const entry = {
      at: this.now(),
      from: event.from,
      to: event.to ?? null,
      code: event.code,
      reason: redactSecrets(event.reason, collectConfigSecrets(this.config)).slice(0, 200),
    }
    this.fallbackEvents.push(entry)
    if (this.fallbackEvents.length > 50) this.fallbackEvents.shift()
    if (entry.to) this.usage.recordFailover()
  }

  getFallbackEvents(limit = 10) {
    return this.fallbackEvents.slice(-limit)
  }

  /**
   * Build the ordered candidate list based on selectedProvider + priority.
   */
  _candidates(overrideProvider = null) {
    const choice = (overrideProvider ?? this.selectedProvider ?? 'auto').toLowerCase()
    if (choice !== 'auto') {
      return [choice]
    }
    const order = [...(this.config.routing.priority ?? [])]
    for (const id of this.registry.list()) {
      if (!order.includes(id)) order.push(id)
    }
    return order
  }

  /**
   * Pre-flight eligibility check for a provider before spending a network call.
   */
  _checkCandidate(id, modelOverride = null) {
    const adapter = this.registry.get(id)
    const pCfg = this.config.providers[id]
    if (!adapter || !pCfg) {
      return { ok: false, code: ERROR_CODES.INVALID_INPUT, reason: `Provider "${id}" is not registered.` }
    }
    if (!pCfg.enabled) {
      return { ok: false, code: ERROR_CODES.PROVIDER_DISABLED, reason: `${pCfg.label} is disabled.` }
    }
    if (pCfg.kind !== 'local' && !pCfg.hasCredentials) {
      return { ok: false, code: ERROR_CODES.MISSING_CREDENTIALS, reason: `${pCfg.label} credentials are not configured.` }
    }
    const model = modelOverride ?? pCfg.model
    if (!model) {
      return { ok: false, code: ERROR_CODES.INVALID_MODEL, reason: `${pCfg.label} has no model configured.` }
    }
    const cost = evaluateModelCost({
      provider: id,
      model,
      costPolicy: this.config.costPolicy,
      approvedFreeModels: this.approvedFreeModels,
    })
    if (!cost.allowed) {
      return { ok: false, code: ERROR_CODES.PAID_MODEL_BLOCKED, reason: cost.reason }
    }
    const circuit = this.health.canAttempt(id)
    if (!circuit.allowed) {
      return {
        ok: false,
        code: ERROR_CODES.CIRCUIT_OPEN,
        reason: `${pCfg.label} circuit breaker is open (cooldown ${Math.ceil(circuit.retryAfterMs / 1000)}s).`,
      }
    }
    const quota = this.usage.canSend(id, {
      maxRpm: pCfg.maxRpm,
      maxDailyRequests: pCfg.maxDailyRequests,
    })
    if (!quota.allowed) {
      return {
        ok: false,
        code: quota.reason === 'quota_exhausted' ? ERROR_CODES.QUOTA_EXHAUSTED : ERROR_CODES.RATE_LIMITED,
        reason: `${pCfg.label} ${quota.reason.replace('_', ' ')} (wait ${Math.ceil(quota.retryAfterMs / 1000)}s).`,
      }
    }
    return { ok: true, adapter, config: pCfg, model }
  }

  /**
   * Execute one unified chat request with bounded retries, circuit breaker,
   * cost gating, and safe failover.
   */
  async chat({
    messages,
    systemPrompt = '',
    tools = [],
    provider = null,
    model = null,
    stream = true,
    signal,
    onEvent,
  }) {
    const choice = (provider ?? this.selectedProvider ?? 'auto').toLowerCase()
    const isAuto = choice === 'auto'
    const candidates = this._candidates(provider)
    const secrets = collectConfigSecrets(this.config)
    const attempts = []
    let lastError = null

    for (let i = 0; i < candidates.length; i++) {
      const id = candidates[i]
      const check = this._checkCandidate(id, isAuto ? null : model)
      if (!check.ok) {
        const err = new ProviderError({
          code: check.code,
          message: redactSecrets(check.reason, secrets),
          provider: id,
          model: isAuto ? this.config.providers[id]?.model ?? null : model,
          retryable: false,
          failoverAllowed: isAuto,
        })
        attempts.push({ provider: id, code: err.code, reason: err.message })
        lastError = err
        if (!isAuto) throw err
        continue
      }

      const { adapter, config: pCfg, model: activeModel } = check
      const maxRetries = this.config.routing.maxRetries ?? 2
      const baseDelay = this.config.routing.retryBaseDelayMs ?? 400

      for (let retry = 0; retry <= maxRetries; retry++) {
        if (signal?.aborted) {
          throw new ProviderError({
            code: ERROR_CODES.CANCELLED,
            message: 'Request cancelled.',
            provider: id,
            model: activeModel,
            retryable: false,
            failoverAllowed: false,
          })
        }

        const startedAt = this.now()
        let emittedAny = false
        const wrappedEvent = (ev) => {
          if (ev?.type === 'text' && ev.delta) emittedAny = true
          onEvent?.({ ...ev, provider: id, model: activeModel })
        }

        this.usage.recordRequest(id)
        try {
          const result = await adapter.chat({
            config: pCfg,
            model: activeModel,
            messages,
            systemPrompt,
            tools,
            stream,
            timeoutMs: this.config.routing.timeoutMs,
            signal,
            fetchFn: this.fetchFn,
            onEvent: wrappedEvent,
          })
          const latencyMs = this.now() - startedAt
          this.health.recordSuccess(id, latencyMs)
          this.usage.recordSuccess(id, result.usage, result.rateLimitHeaders)
          this.activeProvider = id
          this.activeModel = result.model ?? activeModel
          return {
            ...result,
            provider: id,
            model: result.model ?? activeModel,
            latencyMs,
            attempts,
          }
        } catch (rawErr) {
          const err =
            rawErr instanceof ProviderError
              ? rawErr
              : new ProviderError({
                  code: ERROR_CODES.PROVIDER_ERROR,
                  message: redactSecrets(rawErr?.message ?? String(rawErr), secrets),
                  provider: id,
                  model: activeModel,
                })

          lastError = err
          // User cancellations / barge-in stops MUST NEVER poison provider health
          // or trip circuit breakers (fixes false "no free AI provider available").
          if (err.code === ERROR_CODES.CANCELLED) throw err

          const openImmediately =
            err.code === ERROR_CODES.AUTH_INVALID || err.code === ERROR_CODES.BILLING_ERROR
          this.health.recordFailure(id, err.code, err.message, { openImmediately })
          this.usage.recordError(id, err.code, err.retryAfterMs)
          attempts.push({ provider: id, code: err.code, reason: err.message })

          // Never retry invalid auth, quota exhaustion, billing errors, or after partial text streamed.
          const canRetrySameProvider =
            err.retryable &&
            !emittedAny &&
            retry < maxRetries &&
            err.code !== ERROR_CODES.AUTH_INVALID &&
            err.code !== ERROR_CODES.MISSING_CREDENTIALS &&
            err.code !== ERROR_CODES.QUOTA_EXHAUSTED &&
            err.code !== ERROR_CODES.BILLING_ERROR &&
            err.code !== ERROR_CODES.PAID_MODEL_BLOCKED

          if (canRetrySameProvider) {
            const backoff = Math.min(
              err.retryAfterMs ?? baseDelay * 2 ** retry,
              4000,
            )
            await this.sleepFn(backoff, signal)
            continue
          }

          // Stop retrying this provider; decide whether to fail over.
          if (isAuto && !emittedAny && err.failoverAllowed) {
            const nextId = candidates[i + 1] ?? null
            if (nextId) {
              this._recordFallback({
                from: id,
                to: nextId,
                code: err.code,
                reason: err.message,
              })
            }
            break
          }

          throw err
        }
      }
    }

    const summary = attempts
      .map((a) => `${a.provider}: ${a.code}`)
      .join(', ')
    throw new ProviderError({
      code: ERROR_CODES.NO_PROVIDER_AVAILABLE,
      message: summary
        ? `No free AI provider is currently available (${summary}). Configure a valid provider key or enable local Ollama.`
        : 'No AI provider is configured. Set OPENROUTER_API_KEY, GROQ_API_KEY, GEMINI_API_KEY, or enable Ollama Local.',
      provider: 'router',
      retryable: false,
      failoverAllowed: false,
      cause: lastError,
    })
  }

  /**
   * Probe all enabled (or specified) providers safely.
   */
  async probeAll({ includeDisabled = false } = {}) {
    const results = {}
    for (const id of this.registry.list()) {
      const cfg = this.config.providers[id]
      if (!cfg) continue
      if (!includeDisabled && !cfg.enabled) continue
      if (cfg.kind !== 'local' && !cfg.hasCredentials) {
        this.health.recordProbe(id, {
          available: false,
          errorCode: ERROR_CODES.MISSING_CREDENTIALS,
          errorMessage: `${cfg.label} credentials are not configured.`,
        })
        results[id] = this.health.snapshot(id)
        continue
      }
      const adapter = this.registry.get(id)
      const res = await adapter.probe({
        config: cfg,
        fetchFn: this.fetchFn,
        timeoutMs: cfg.kind === 'local' ? 2500 : 5000,
      })
      this.health.recordProbe(id, res)
      results[id] = this.health.snapshot(id)
    }
    return results
  }

  /**
   * Secret-free summary for `/health`, `/providers`, and HUD diagnostics.
   */
  getStatusSnapshot() {
    const providers = this.registry.buildStatusList({
      config: this.config,
      healthMonitor: this.health,
      usageMonitor: this.usage,
      approvedFreeModels: this.approvedFreeModels,
    })
    const readyProviders = providers.filter(
      (p) =>
        p.enabled &&
        p.capabilities.freeAllowed &&
        (p.kind === 'local' || p.hasCredentials) &&
        Boolean(p.model) &&
        p.health.circuit !== 'open' &&
        !p.usage.quotaBlocked &&
        p.health.available !== false,
    )
    const active =
      (this.activeProvider && providers.find((p) => p.id === this.activeProvider)) ??
      (this.selectedProvider !== 'auto'
        ? providers.find((p) => p.id === this.selectedProvider)
        : readyProviders[0]) ??
      null

    return {
      ready: readyProviders.length > 0,
      selectedProvider: this.selectedProvider,
      activeProvider: this.activeProvider,
      activeModel: this.activeModel ?? active?.model ?? null,
      priority: [...(this.config.routing?.priority ?? [])],
      costPolicy: { ...this.config.costPolicy },
      providers,
      usage: this.usage.allSnapshots(),
      fallbackEvents: this.getFallbackEvents(10),
      message: readyProviders.length
        ? `${readyProviders.length} provider${readyProviders.length === 1 ? '' : 's'} ready (${readyProviders.map((p) => p.label).join(', ')}).`
        : 'No free AI provider ready. Configure OPENROUTER_API_KEY, GROQ_API_KEY, GEMINI_API_KEY, or enable Ollama Local.',
    }
  }
}
