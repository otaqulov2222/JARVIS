/**
 * Normalized AI provider error taxonomy and secret redaction.
 *
 * Security invariant: no error message, log line, or payload returned from
 * this layer may ever contain raw API keys, bearer tokens, or cookies.
 */

export const ERROR_CODES = Object.freeze({
  AUTH_REQUIRED: 'auth_required',
  AUTH_INVALID: 'auth_invalid',
  MISSING_CREDENTIALS: 'missing_credentials',
  PROVIDER_DISABLED: 'provider_disabled',
  PAID_MODEL_BLOCKED: 'paid_model_blocked',
  INVALID_MODEL: 'invalid_model',
  MODEL_UNAVAILABLE: 'model_unavailable',
  RATE_LIMITED: 'rate_limited',
  QUOTA_EXHAUSTED: 'quota_exhausted',
  BILLING_ERROR: 'billing_error',
  TIMEOUT: 'timeout',
  NETWORK_ERROR: 'network_error',
  CIRCUIT_OPEN: 'circuit_open',
  CANCELLED: 'cancelled',
  NO_PROVIDER_AVAILABLE: 'no_provider_available',
  INVALID_INPUT: 'invalid_input',
  PROVIDER_ERROR: 'provider_error',
})

/**
 * Redact known secret patterns and any explicit secret values from a string.
 */
export function redactSecrets(input, extraSecrets = []) {
  let out = String(input ?? '')
  for (const secret of extraSecrets) {
    if (typeof secret === 'string' && secret.trim().length >= 6) {
      out = out.split(secret.trim()).join('[REDACTED]')
    }
  }
  // Common provider token formats
  out = out
    .replace(/\bsk-or-v1-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .replace(/\bsk-ant-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED]')
    .replace(/\bgsk_[A-Za-z0-9_-]{16,}\b/g, '[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/(x-goog-api-key|xi-api-key|authorization)(\s*[:=]\s*)(["']?)[^\s"',;}]+/gi, '$1$2$3[REDACTED]')
    .replace(/(api[_-]?key|token|secret|password)(\s*[:=]\s*)(["']?)[^\s"',;}]{8,}/gi, '$1$2$3[REDACTED]')
  return out
}

export class ProviderError extends Error {
  constructor({
    code = ERROR_CODES.PROVIDER_ERROR,
    message = 'Provider request failed.',
    provider = 'unknown',
    model = null,
    status = null,
    retryable = false,
    failoverAllowed = true,
    retryAfterMs = null,
    cause = null,
  } = {}) {
    super(redactSecrets(message))
    this.name = 'ProviderError'
    this.code = code
    this.provider = provider
    this.model = model
    this.status = status
    this.retryable = retryable
    this.failoverAllowed = failoverAllowed
    this.retryAfterMs = retryAfterMs
    this.cause = cause
  }

  toPublicJSON() {
    return {
      code: this.code,
      message: redactSecrets(this.message),
      provider: this.provider,
      model: this.model,
      status: this.status,
      retryable: this.retryable,
      failoverAllowed: this.failoverAllowed,
      ...(this.retryAfterMs != null ? { retryAfterMs: this.retryAfterMs } : {}),
    }
  }
}

/**
 * Parse Retry-After header (seconds or HTTP date) into milliseconds.
 */
export function parseRetryAfterMs(headerValue) {
  if (!headerValue) return null
  const trimmed = String(headerValue).trim()
  const secs = Number(trimmed)
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(secs * 1000, 120_000)
  }
  const dateMs = Date.parse(trimmed)
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.min(dateMs - Date.now(), 120_000))
  }
  return null
}

/**
 * Normalize an HTTP error response from any AI provider into a ProviderError.
 */
export function normalizeHttpError({
  provider,
  model = null,
  status,
  bodyText = '',
  retryAfterHeader = null,
  extraSecrets = [],
}) {
  const safeBody = redactSecrets(bodyText, extraSecrets).slice(0, 400)
  const lower = safeBody.toLowerCase()
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader)

  if (status === 401 || status === 403) {
    return new ProviderError({
      code: ERROR_CODES.AUTH_INVALID,
      message: `${provider}: authentication failed (HTTP ${status}). Verify backend credentials.`,
      provider,
      model,
      status,
      retryable: false, // Never retry the same invalid key
      failoverAllowed: true, // May fall back to a DIFFERENT enabled provider
    })
  }

  if (status === 429) {
    const isQuota =
      lower.includes('quota') ||
      lower.includes('daily') ||
      lower.includes('exhausted') ||
      lower.includes('limit reached') ||
      lower.includes('insufficient')
    return new ProviderError({
      code: isQuota ? ERROR_CODES.QUOTA_EXHAUSTED : ERROR_CODES.RATE_LIMITED,
      message: isQuota
        ? `${provider}: free quota exhausted.`
        : `${provider}: rate limit reached. Try again shortly.`,
      provider,
      model,
      status,
      retryable: !isQuota,
      failoverAllowed: true,
      retryAfterMs,
    })
  }

  if (status === 413 || lower.includes('request too large') || lower.includes('payload too large')) {
    return new ProviderError({
      code: ERROR_CODES.RATE_LIMITED,
      message: `${provider}: request payload exceeded free-tier token limit (HTTP ${status}).`,
      provider,
      model,
      status,
      retryable: false,
      failoverAllowed: true,
    })
  }

  if (status === 402 || lower.includes('insufficient credits') || lower.includes('billing')) {
    return new ProviderError({
      code: ERROR_CODES.BILLING_ERROR,
      message: `${provider}: billing or credit limit reached (HTTP ${status}).`,
      provider,
      model,
      status,
      retryable: false,
      failoverAllowed: true,
    })
  }

  if (status === 404 || lower.includes('model not found') || lower.includes('does not exist')) {
    return new ProviderError({
      code: ERROR_CODES.MODEL_UNAVAILABLE,
      message: `${provider}: model "${model ?? 'unknown'}" is unavailable (HTTP ${status}).`,
      provider,
      model,
      status,
      retryable: false,
      failoverAllowed: true,
    })
  }

  if (status === 400 && (lower.includes('model') || lower.includes('not supported'))) {
    return new ProviderError({
      code: ERROR_CODES.INVALID_MODEL,
      message: `${provider}: invalid model configuration (${safeBody || `HTTP ${status}`}).`,
      provider,
      model,
      status,
      retryable: false,
      failoverAllowed: true,
    })
  }

  if (status >= 500 || status === 408) {
    return new ProviderError({
      code: status === 408 ? ERROR_CODES.TIMEOUT : ERROR_CODES.PROVIDER_ERROR,
      message: `${provider}: upstream error (HTTP ${status}).`,
      provider,
      model,
      status,
      retryable: true,
      failoverAllowed: true,
      retryAfterMs,
    })
  }

  return new ProviderError({
    code: ERROR_CODES.PROVIDER_ERROR,
    message: `${provider}: request failed (HTTP ${status})${safeBody ? ` — ${safeBody}` : ''}.`,
    provider,
    model,
    status,
    retryable: false,
    failoverAllowed: true,
  })
}

/**
 * Normalize a thrown network / abort / generic error into a ProviderError.
 */
export function normalizeThrownError({ provider, model = null, error, extraSecrets = [] }) {
  if (error instanceof ProviderError) return error
  const msg = redactSecrets(error?.message ?? String(error ?? 'unknown error'), extraSecrets)
  const lower = msg.toLowerCase()
  if (error?.name === 'AbortError' || lower.includes('aborted')) {
    const isTimeout = lower.includes('timeout') || error?.name === 'TimeoutError'
    return new ProviderError({
      code: isTimeout ? ERROR_CODES.TIMEOUT : ERROR_CODES.CANCELLED,
      message: isTimeout ? `${provider}: request timed out.` : `${provider}: request cancelled.`,
      provider,
      model,
      retryable: isTimeout,
      failoverAllowed: isTimeout,
      cause: error,
    })
  }
  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    error?.name === 'TimeoutError'
  ) {
    return new ProviderError({
      code: ERROR_CODES.TIMEOUT,
      message: `${provider}: request timed out.`,
      provider,
      model,
      retryable: true,
      failoverAllowed: true,
      cause: error,
    })
  }
  if (
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('econnreset') ||
    lower.includes('fetch failed') ||
    lower.includes('network')
  ) {
    return new ProviderError({
      code: ERROR_CODES.NETWORK_ERROR,
      message: `${provider}: network error (${msg}).`,
      provider,
      model,
      retryable: true,
      failoverAllowed: true,
      cause: error,
    })
  }
  return new ProviderError({
    code: ERROR_CODES.PROVIDER_ERROR,
    message: `${provider}: ${msg}`,
    provider,
    model,
    retryable: false,
    failoverAllowed: true,
    cause: error,
  })
}
