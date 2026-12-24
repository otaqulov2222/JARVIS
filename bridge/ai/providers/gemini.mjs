/**
 * Google Gemini native v1beta provider adapter.
 *
 * Uses `x-goog-api-key` header (never puts API keys in query strings).
 * Normalizes Gemini `functionCall` / `functionResponse` and SSE streaming.
 */

import {
  ERROR_CODES,
  ProviderError,
  normalizeHttpError,
  normalizeThrownError,
} from '../errors.mjs'

function sanitizeSchemaForGemini(schema) {
  if (!schema || typeof schema !== 'object') return { type: 'object', properties: {} }
  const out = {}
  if (schema.type) out.type = schema.type
  if (schema.description) out.description = schema.description
  if (Array.isArray(schema.enum)) out.enum = schema.enum
  if (Array.isArray(schema.required)) out.required = schema.required
  if (schema.properties && typeof schema.properties === 'object') {
    out.properties = {}
    for (const [k, v] of Object.entries(schema.properties)) {
      out.properties[k] = sanitizeSchemaForGemini(v)
    }
  }
  if (schema.items) out.items = sanitizeSchemaForGemini(schema.items)
  return out
}

export function toGeminiContents(messages = [], systemPrompt = '') {
  let systemText = systemPrompt ? systemPrompt.trim() : ''
  const contents = []

  for (const m of messages) {
    if (!m) continue
    if (m.role === 'system') {
      systemText = [systemText, String(m.content ?? '').trim()].filter(Boolean).join('\n\n')
      continue
    }
    if (m.role === 'assistant') {
      const parts = []
      if (m.content) parts.push({ text: String(m.content) })
      if (Array.isArray(m.toolCalls)) {
        for (const tc of m.toolCalls) {
          parts.push({
            functionCall: {
              name: tc.name,
              args: tc.arguments && typeof tc.arguments === 'object' ? tc.arguments : {},
            },
          })
        }
      }
      if (parts.length) contents.push({ role: 'model', parts })
      continue
    }
    if (m.role === 'tool') {
      let responseObj
      if (typeof m.content === 'string') {
        try {
          responseObj = JSON.parse(m.content)
        } catch {
          responseObj = { result: m.content }
        }
      } else {
        responseObj = m.content ?? {}
      }
      contents.push({
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: m.name ?? m.toolName ?? 'tool',
              response:
                responseObj && typeof responseObj === 'object' && !Array.isArray(responseObj)
                  ? responseObj
                  : { result: responseObj },
            },
          },
        ],
      })
      continue
    }
    contents.push({ role: 'user', parts: [{ text: String(m.content ?? '') }] })
  }

  return {
    contents,
    systemInstruction: systemText ? { parts: [{ text: systemText }] } : undefined,
  }
}

export function toGeminiTools(tools = []) {
  if (!Array.isArray(tools) || !tools.length) return undefined
  return [
    {
      functionDeclarations: tools.map((t) => ({
        name: t.name,
        description: t.description ?? '',
        parameters: sanitizeSchemaForGemini(t.parameters),
      })),
    },
  ]
}

function normalizeGeminiPayload(data, callSeqStart = 0) {
  const candidate = data?.candidates?.[0] ?? {}
  const parts = candidate.content?.parts ?? []
  let text = ''
  const toolCalls = []
  let seq = callSeqStart
  for (const p of parts) {
    if (typeof p?.text === 'string' && p.text) text += p.text
    if (p?.functionCall?.name) {
      toolCalls.push({
        id: `gemini_call_${++seq}`,
        name: p.functionCall.name,
        arguments:
          p.functionCall.args && typeof p.functionCall.args === 'object'
            ? p.functionCall.args
            : {},
      })
    }
  }
  const usage = data?.usageMetadata
    ? {
        promptTokens: data.usageMetadata.promptTokenCount ?? 0,
        completionTokens: data.usageMetadata.candidatesTokenCount ?? 0,
        totalTokens: data.usageMetadata.totalTokenCount ?? 0,
      }
    : null
  return {
    text,
    toolCalls,
    usage,
    finishReason: candidate.finishReason ?? 'STOP',
    nextSeq: seq,
  }
}

export const geminiAdapter = {
  id: 'gemini',
  async chat({
    config,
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
    const apiKey = config.apiKey
    const activeModel = model ?? config.model
    if (!apiKey) {
      throw new ProviderError({
        code: ERROR_CODES.MISSING_CREDENTIALS,
        message: 'gemini: GEMINI_API_KEY is not configured.',
        provider: 'gemini',
        model: activeModel,
        retryable: false,
        failoverAllowed: true,
      })
    }
    if (!activeModel) {
      throw new ProviderError({
        code: ERROR_CODES.INVALID_MODEL,
        message: 'gemini: no GEMINI_MODEL configured.',
        provider: 'gemini',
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
        throw normalizeThrownError({ provider: 'gemini', model: activeModel, error: signal.reason })
      }
      signal.addEventListener('abort', onParentAbort, { once: true })
    }

    const cleanBase = config.baseUrl.replace(/\/+$/, '')
    const modelPath = activeModel.startsWith('models/') ? activeModel : `models/${activeModel}`
    const url = stream
      ? `${cleanBase}/${modelPath}:streamGenerateContent?alt=sse`
      : `${cleanBase}/${modelPath}:generateContent`

    const { contents, systemInstruction } = toGeminiContents(messages, systemPrompt)
    const body = { contents }
    if (systemInstruction) body.systemInstruction = systemInstruction
    const geminiTools = toGeminiTools(tools)
    if (geminiTools) body.tools = geminiTools

    try {
      const res = await fetchFn(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })

      if (!res.ok) {
        const errText = await res.text().catch(() => '')
        throw normalizeHttpError({
          provider: 'gemini',
          model: activeModel,
          status: res.status,
          bodyText: errText,
          retryAfterHeader: res.headers?.get?.('retry-after'),
          extraSecrets: [apiKey],
        })
      }

      const contentType = String(res.headers?.get?.('content-type') ?? '').toLowerCase()
      if (!stream || contentType.includes('application/json')) {
        const data = await res.json()
        const norm = normalizeGeminiPayload(data)
        if (norm.text) onEvent?.({ type: 'text', delta: norm.text })
        for (const tc of norm.toolCalls) onEvent?.({ type: 'tool_call', call: tc })
        return {
          provider: 'gemini',
          model: activeModel,
          text: norm.text,
          toolCalls: norm.toolCalls,
          usage: norm.usage,
          rateLimitHeaders: null,
          finishReason: norm.finishReason,
        }
      }

      const reader = res.body?.getReader?.()
      if (!reader) {
        throw new ProviderError({
          code: ERROR_CODES.PROVIDER_ERROR,
          message: 'gemini: response body is not readable.',
          provider: 'gemini',
          model: activeModel,
        })
      }

      const decoder = new TextDecoder()
      let buf = ''
      let fullText = ''
      const allToolCalls = []
      let usage = null
      let finishReason = 'STOP'
      let callSeq = 0

      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        const lines = buf.split(/\r?\n/)
        buf = lines.pop() ?? ''

        for (const rawLine of lines) {
          const line = rawLine.trim()
          if (!line.startsWith('data:')) continue
          const payload = line.slice(5).trim()
          if (!payload || payload === '[DONE]') continue
          let chunk
          try {
            chunk = JSON.parse(payload)
          } catch {
            continue
          }
          const norm = normalizeGeminiPayload(chunk, callSeq)
          callSeq = norm.nextSeq
          if (norm.text) {
            fullText += norm.text
            onEvent?.({ type: 'text', delta: norm.text })
          }
          if (norm.toolCalls.length) {
            allToolCalls.push(...norm.toolCalls)
          }
          if (norm.usage) usage = norm.usage
          if (norm.finishReason) finishReason = norm.finishReason
        }
      }

      for (const tc of allToolCalls) onEvent?.({ type: 'tool_call', call: tc })
      return {
        provider: 'gemini',
        model: activeModel,
        text: fullText,
        toolCalls: allToolCalls,
        usage,
        rateLimitHeaders: null,
        finishReason,
      }
    } catch (err) {
      throw normalizeThrownError({
        provider: 'gemini',
        model: activeModel,
        error: err,
        extraSecrets: [apiKey],
      })
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onParentAbort)
    }
  },

  async probe({ config, fetchFn = fetch, timeoutMs = 6000 }) {
    const apiKey = config.apiKey
    if (!apiKey) {
      return {
        available: false,
        latencyMs: null,
        models: [],
        errorCode: ERROR_CODES.MISSING_CREDENTIALS,
        errorMessage: 'gemini: GEMINI_API_KEY is not configured.',
      }
    }
    const start = Date.now()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetchFn(`${config.baseUrl.replace(/\/+$/, '')}/models`, {
        method: 'GET',
        headers: { 'x-goog-api-key': apiKey },
        signal: controller.signal,
      })
      const latencyMs = Date.now() - start
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        const err = normalizeHttpError({
          provider: 'gemini',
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
      const models = Array.isArray(data?.models)
        ? data.models
            .filter(
              (m) =>
                !Array.isArray(m.supportedGenerationMethods) ||
                m.supportedGenerationMethods.includes('generateContent'),
            )
            .map((m) => String(m.name ?? '').replace(/^models\//, ''))
            .filter(Boolean)
            .slice(0, 100)
        : []
      return { available: true, latencyMs, models, errorCode: null, errorMessage: null }
    } catch (err) {
      const norm = normalizeThrownError({ provider: 'gemini', error: err, extraSecrets: [apiKey] })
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
  },
}
