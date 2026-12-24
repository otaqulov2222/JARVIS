/**
 * OpenRouter provider adapter (OpenAI-compatible SSE + function calling).
 *
 * Also exports shared OpenAI-compatible message/tool/SSE helpers reused by
 * the Groq adapter so streaming & tool-call normalization live in one place.
 */

import {
  ERROR_CODES,
  ProviderError,
  normalizeHttpError,
  normalizeThrownError,
} from '../errors.mjs'

/**
 * Convert unified conversation messages to OpenAI-compatible chat messages.
 */
export function toOpenAiMessages(messages = [], systemPrompt = '') {
  const out = []
  if (systemPrompt && systemPrompt.trim()) {
    out.push({ role: 'system', content: systemPrompt.trim() })
  }
  for (const m of messages) {
    if (!m) continue
    if (m.role === 'system') {
      out.push({ role: 'system', content: String(m.content ?? '') })
    } else if (m.role === 'assistant') {
      const msg = { role: 'assistant', content: m.content ?? '' }
      if (Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
        msg.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments:
              typeof tc.arguments === 'string'
                ? tc.arguments
                : JSON.stringify(tc.arguments ?? {}),
          },
        }))
        if (!msg.content) msg.content = null
      }
      out.push(msg)
    } else if (m.role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: m.toolCallId ?? m.id ?? 'call_unknown',
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? {}),
      })
    } else {
      out.push({ role: 'user', content: String(m.content ?? '') })
    }
  }
  return out
}

/**
 * Convert unified tool schemas to OpenAI function-calling format.
 */
export function toOpenAiTools(tools = []) {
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

export function extractRateLimitHeaders(headers) {
  if (!headers || typeof headers.get !== 'function') return null
  const out = {}
  for (const k of [
    'x-ratelimit-limit-requests',
    'x-ratelimit-remaining-requests',
    'x-ratelimit-reset-requests',
    'x-ratelimit-limit-tokens',
    'x-ratelimit-remaining-tokens',
    'x-ratelimit-reset-tokens',
    'retry-after',
  ]) {
    const v = headers.get(k)
    if (v != null && v !== '') out[k] = v
  }
  return Object.keys(out).length ? out : null
}

function safeParseArgs(raw) {
  if (raw && typeof raw === 'object') return raw
  const s = String(raw ?? '').trim()
  if (!s) return {}
  try {
    return JSON.parse(s)
  } catch {
    return { _raw: s }
  }
}

/**
 * Shared OpenAI-compatible chat request runner with SSE streaming & tool-call
 * accumulation (plus JSON fallback for non-streaming responses).
 */
export async function runOpenAiCompatibleChat({
  provider,
  baseUrl,
  apiKey,
  extraHeaders = {},
  model,
  messages,
  systemPrompt = '',
  tools = [],
  stream = true,
  timeoutMs = 30_000,
  signal,
  fetchFn = fetch,
  onEvent,
  extraSecrets = [],
}) {
  if (!apiKey) {
    throw new ProviderError({
      code: ERROR_CODES.MISSING_CREDENTIALS,
      message: `${provider}: API key is not configured.`,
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
      throw normalizeThrownError({ provider, model, error: signal.reason ?? new DOMException('Aborted', 'AbortError') })
    }
    signal.addEventListener('abort', onParentAbort, { once: true })
  }

  const body = {
    model,
    messages: toOpenAiMessages(messages, systemPrompt),
    stream,
  }
  const openAiTools = toOpenAiTools(tools)
  if (openAiTools) body.tools = openAiTools

  try {
    const res = await fetchFn(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
        ...extraHeaders,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })

    const rateLimitHeaders = extractRateLimitHeaders(res.headers)
    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      throw normalizeHttpError({
        provider,
        model,
        status: res.status,
        bodyText: errText,
        retryAfterHeader: res.headers?.get?.('retry-after'),
        extraSecrets: [apiKey, ...extraSecrets],
      })
    }

    const contentType = String(res.headers?.get?.('content-type') ?? '').toLowerCase()

    // Non-streaming JSON response
    if (!stream || contentType.includes('application/json')) {
      const data = await res.json()
      const choice = data?.choices?.[0] ?? {}
      const msg = choice.message ?? {}
      const text = typeof msg.content === 'string' ? msg.content : ''
      if (text) onEvent?.({ type: 'text', delta: text })
      const toolCalls = Array.isArray(msg.tool_calls)
        ? msg.tool_calls.map((tc, i) => ({
            id: tc.id || `call_${i + 1}`,
            name: tc.function?.name ?? '',
            arguments: safeParseArgs(tc.function?.arguments),
          }))
        : []
      for (const tc of toolCalls) onEvent?.({ type: 'tool_call', call: tc })
      return {
        provider,
        model: data?.model ?? model,
        text,
        toolCalls,
        usage: data?.usage
          ? {
              promptTokens: data.usage.prompt_tokens ?? 0,
              completionTokens: data.usage.completion_tokens ?? 0,
              totalTokens: data.usage.total_tokens ?? 0,
            }
          : null,
        rateLimitHeaders,
        finishReason: choice.finish_reason ?? 'stop',
      }
    }

    // SSE streaming parser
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
    let resolvedModel = model
    let finishReason = 'stop'
    let usage = null
    const toolAcc = new Map() // index -> { id, name, argsRaw }

    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() ?? ''

      for (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line || !line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (payload === '[DONE]') continue
        let chunk
        try {
          chunk = JSON.parse(payload)
        } catch {
          continue
        }
        if (chunk?.error) {
          throw new ProviderError({
            code: ERROR_CODES.PROVIDER_ERROR,
            message: `${provider}: ${chunk.error.message ?? JSON.stringify(chunk.error)}`,
            provider,
            model: resolvedModel,
            retryable: false,
            failoverAllowed: true,
          })
        }
        if (chunk?.model) resolvedModel = chunk.model
        if (chunk?.usage) {
          usage = {
            promptTokens: chunk.usage.prompt_tokens ?? 0,
            completionTokens: chunk.usage.completion_tokens ?? 0,
            totalTokens: chunk.usage.total_tokens ?? 0,
          }
        }
        const choice = chunk?.choices?.[0]
        if (!choice) continue
        if (choice.finish_reason) finishReason = choice.finish_reason
        const delta = choice.delta ?? {}
        if (typeof delta.content === 'string' && delta.content) {
          fullText += delta.content
          onEvent?.({ type: 'text', delta: delta.content })
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const part of delta.tool_calls) {
            const idx = part.index ?? 0
            let acc = toolAcc.get(idx)
            if (!acc) {
              acc = { id: part.id || `call_${idx + 1}`, name: '', argsRaw: '' }
              toolAcc.set(idx, acc)
            }
            if (part.id) acc.id = part.id
            if (part.function?.name) acc.name += part.function.name
            if (part.function?.arguments) acc.argsRaw += part.function.arguments
          }
        }
      }
    }

    const toolCalls = [...toolAcc.values()]
      .filter((tc) => tc.name)
      .map((tc) => ({
        id: tc.id,
        name: tc.name,
        arguments: safeParseArgs(tc.argsRaw),
      }))
    for (const tc of toolCalls) onEvent?.({ type: 'tool_call', call: tc })

    return {
      provider,
      model: resolvedModel,
      text: fullText,
      toolCalls,
      usage,
      rateLimitHeaders,
      finishReason,
    }
  } catch (err) {
    throw normalizeThrownError({
      provider,
      model,
      error: err,
      extraSecrets: [apiKey, ...extraSecrets],
    })
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onParentAbort)
  }
}

export async function probeOpenAiCompatibleModels({
  provider,
  baseUrl,
  apiKey,
  extraHeaders = {},
  timeoutMs = 6000,
  fetchFn = fetch,
}) {
  if (!apiKey) {
    return {
      available: false,
      latencyMs: null,
      models: [],
      errorCode: ERROR_CODES.MISSING_CREDENTIALS,
      errorMessage: `${provider}: API key is not configured.`,
    }
  }
  const start = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchFn(`${baseUrl.replace(/\/+$/, '')}/models`, {
      method: 'GET',
      headers: { authorization: `Bearer ${apiKey}`, ...extraHeaders },
      signal: controller.signal,
    })
    const latencyMs = Date.now() - start
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      const err = normalizeHttpError({
        provider,
        status: res.status,
        bodyText: text,
        extraSecrets: [apiKey],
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
    const models = Array.isArray(data?.data)
      ? data.data.map((m) => m.id).filter(Boolean).slice(0, 100)
      : []
    return { available: true, latencyMs, models, errorCode: null, errorMessage: null }
  } catch (err) {
    const norm = normalizeThrownError({ provider, error: err, extraSecrets: [apiKey] })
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

export const openrouterAdapter = {
  id: 'openrouter',
  chat({ config, ...rest }) {
    return runOpenAiCompatibleChat({
      provider: 'openrouter',
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      extraHeaders: config.extraHeaders,
      model: rest.model ?? config.model ?? 'openrouter/free',
      ...rest,
    })
  },
  probe({ config, fetchFn, timeoutMs }) {
    return probeOpenAiCompatibleModels({
      provider: 'openrouter',
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      extraHeaders: config.extraHeaders,
      fetchFn,
      timeoutMs,
    })
  },
}
