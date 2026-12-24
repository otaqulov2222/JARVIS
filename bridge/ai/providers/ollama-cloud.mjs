/**
 * Ollama Cloud native chat adapter (`https://ollama.com/api`).
 *
 * Disabled by default (`OLLAMA_CLOUD_ENABLED=false`) until account pricing and
 * usage limits are verified by the operator.
 * Also exports shared Ollama NDJSON streaming helpers reused by ollama-local.
 */

import {
  ERROR_CODES,
  ProviderError,
  normalizeHttpError,
  normalizeThrownError,
} from '../errors.mjs'

export function toOllamaMessages(messages = [], systemPrompt = '') {
  const out = []
  if (systemPrompt && systemPrompt.trim()) {
    out.push({ role: 'system', content: systemPrompt.trim() })
  }
  for (const m of messages) {
    if (!m) continue
    if (m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
      out.push({
        role: 'assistant',
        content: m.content ?? '',
        tool_calls: m.toolCalls.map((tc) => ({
          function: {
            name: tc.name,
            arguments: tc.arguments && typeof tc.arguments === 'object' ? tc.arguments : {},
          },
        })),
      })
    } else if (m.role === 'tool') {
      out.push({
        role: 'tool',
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? {}),
      })
    } else {
      out.push({ role: m.role, content: String(m.content ?? '') })
    }
  }
  return out
}

export function toOllamaTools(tools = []) {
  if (!Array.isArray(tools) || !tools.length) return undefined
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description ?? '',
      parameters: t.parameters ?? { type: 'object', properties: {} },
    },
  }))
}

function normalizeOllamaToolCalls(rawCalls, startSeq = 0) {
  if (!Array.isArray(rawCalls)) return { calls: [], nextSeq: startSeq }
  let seq = startSeq
  const calls = []
  for (const tc of rawCalls) {
    const fn = tc?.function
    if (!fn?.name) continue
    let args = fn.arguments
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args)
      } catch {
        args = { _raw: args }
      }
    }
    calls.push({
      id: tc.id || `ollama_call_${++seq}`,
      name: fn.name,
      arguments: args && typeof args === 'object' ? args : {},
    })
  }
  return { calls, nextSeq: seq }
}

export async function runOllamaChat({
  provider,
  baseUrl,
  apiKey = null,
  requireAuth = false,
  model,
  messages,
  systemPrompt = '',
  tools = [],
  stream = true,
  timeoutMs = 30_000,
  signal,
  fetchFn = fetch,
  onEvent,
}) {
  if (requireAuth && !apiKey) {
    throw new ProviderError({
      code: ERROR_CODES.MISSING_CREDENTIALS,
      message: `${provider}: OLLAMA_API_KEY is not configured.`,
      provider,
      model,
      retryable: false,
      failoverAllowed: true,
    })
  }
  if (!model) {
    throw new ProviderError({
      code: ERROR_CODES.INVALID_MODEL,
      message: `${provider}: no model configured.`,
      provider,
      retryable: false,
      failoverAllowed: true,
    })
  }

  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(Object.assign(new Error('timeout'), { name: 'TimeoutError' })),
    timeoutMs,
  )
  const onParentAbort = () => controller.abort(signal.reason)
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer)
      throw normalizeThrownError({ provider, model, error: signal.reason })
    }
    signal.addEventListener('abort', onParentAbort, { once: true })
  }

  const headers = { 'content-type': 'application/json' }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`

  const body = {
    model,
    messages: toOllamaMessages(messages, systemPrompt),
    stream,
  }
  const ollamaTools = toOllamaTools(tools)
  if (ollamaTools) body.tools = ollamaTools

  try {
    const res = await fetchFn(`${baseUrl.replace(/\/+$/, '')}/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    })

    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw normalizeHttpError({
        provider,
        model,
        status: res.status,
        bodyText: errText,
        retryAfterHeader: res.headers?.get?.('retry-after'),
        extraSecrets: apiKey ? [apiKey] : [],
      })
    }

    const contentType = String(res.headers?.get?.('content-type') ?? '').toLowerCase()
    if (!stream || (contentType.includes('application/json') && !contentType.includes('ndjson'))) {
      const data = await res.json()
      const text = data?.message?.content ?? ''
      if (text) onEvent?.({ type: 'text', delta: text })
      const { calls } = normalizeOllamaToolCalls(data?.message?.tool_calls)
      for (const tc of calls) onEvent?.({ type: 'tool_call', call: tc })
      const pt = data?.prompt_eval_count ?? 0
      const ct = data?.eval_count ?? 0
      return {
        provider,
        model: data?.model ?? model,
        text,
        toolCalls: calls,
        usage: pt || ct ? { promptTokens: pt, completionTokens: ct, totalTokens: pt + ct } : null,
        rateLimitHeaders: null,
        finishReason: data?.done_reason ?? 'stop',
      }
    }

    const reader = res.body?.getReader?.()
    if (!reader) {
      throw new ProviderError({
        code: ERROR_CODES.PROVIDER_ERROR,
        message: `${provider}: response body is not readable.`,
        provider,
        model,
      })
    }

    const decoder = new TextDecoder()
    let buf = ''
    let fullText = ''
    const allCalls = []
    let callSeq = 0
    let usage = null
    let finishReason = 'stop'
    let resolvedModel = model

    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() ?? ''

      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line) continue
        let chunk
        try {
          chunk = JSON.parse(line)
        } catch {
          continue
        }
        if (chunk?.error) {
          throw new ProviderError({
            code: ERROR_CODES.PROVIDER_ERROR,
            message: `${provider}: ${chunk.error}`,
            provider,
            model: resolvedModel,
          })
        }
        if (chunk?.model) resolvedModel = chunk.model
        const delta = chunk?.message?.content ?? ''
        if (delta) {
          fullText += delta
          onEvent?.({ type: 'text', delta })
        }
        if (chunk?.message?.tool_calls) {
          const norm = normalizeOllamaToolCalls(chunk.message.tool_calls, callSeq)
          callSeq = norm.nextSeq
          allCalls.push(...norm.calls)
        }
        if (chunk?.done) {
          finishReason = chunk.done_reason ?? 'stop'
          const pt = chunk.prompt_eval_count ?? 0
          const ct = chunk.eval_count ?? 0
          if (pt || ct) usage = { promptTokens: pt, completionTokens: ct, totalTokens: pt + ct }
        }
      }
    }

    for (const tc of allCalls) onEvent?.({ type: 'tool_call', call: tc })
    return {
      provider,
      model: resolvedModel,
      text: fullText,
      toolCalls: allCalls,
      usage,
      rateLimitHeaders: null,
      finishReason,
    }
  } catch (err) {
    throw normalizeThrownError({
      provider,
      model,
      error: err,
      extraSecrets: apiKey ? [apiKey] : [],
    })
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onParentAbort)
  }
}

export async function probeOllamaTags({
  provider,
  baseUrl,
  apiKey = null,
  requireAuth = false,
  expectedModel = null,
  timeoutMs = 5000,
  fetchFn = fetch,
}) {
  if (requireAuth && !apiKey) {
    return {
      available: false,
      latencyMs: null,
      models: [],
      errorCode: ERROR_CODES.MISSING_CREDENTIALS,
      errorMessage: `${provider}: OLLAMA_API_KEY is not configured.`,
    }
  }
  const start = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const headers = {}
  if (apiKey) headers.authorization = `Bearer ${apiKey}`
  try {
    const res = await fetchFn(`${baseUrl.replace(/\/+$/, '')}/tags`, {
      method: 'GET',
      headers,
      signal: controller.signal,
    })
    const latencyMs = Date.now() - start
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      const err = normalizeHttpError({
        provider,
        status: res.status,
        bodyText: text,
        extraSecrets: apiKey ? [apiKey] : [],
      })
      return {
        available: false,
        latencyMs,
        models: [],
        errorCode: err.code,
        errorMessage: err.message,
      }
    }
    const data = await res.json().catch(() => ({}))
    const models = Array.isArray(data?.models)
      ? data.models.map((m) => m.name ?? m.model).filter(Boolean).slice(0, 100)
      : []
    if (expectedModel && models.length > 0) {
      const found = models.some(
        (m) => m === expectedModel || m.startsWith(`${expectedModel}:`),
      )
      if (!found) {
        return {
          available: false,
          latencyMs,
          models,
          errorCode: ERROR_CODES.MODEL_UNAVAILABLE,
          errorMessage: `${provider}: model "${expectedModel}" is not installed locally (auto-download disabled).`,
        }
      }
    }
    return { available: true, latencyMs, models, errorCode: null, errorMessage: null }
  } catch (err) {
    const norm = normalizeThrownError({
      provider,
      error: err,
      extraSecrets: apiKey ? [apiKey] : [],
    })
    return {
      available: false,
      latencyMs: Date.now() - start,
      models: [],
      errorCode: norm.code,
      errorMessage: norm.message,
    }
  } finally {
    clearTimeout(timer)
  }
}

export const ollamaCloudAdapter = {
  id: 'ollama-cloud',
  chat({ config, ...rest }) {
    return runOllamaChat({
      provider: 'ollama-cloud',
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      requireAuth: true,
      model: rest.model ?? config.model,
      ...rest,
    })
  },
  probe({ config, fetchFn, timeoutMs }) {
    return probeOllamaTags({
      provider: 'ollama-cloud',
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      requireAuth: true,
      expectedModel: null,
      fetchFn,
      timeoutMs,
    })
  },
}
