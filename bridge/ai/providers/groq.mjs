/**
 * Groq provider adapter (OpenAI-compatible interface, model discovery,
 * streaming, tool calling, and rate-limit header capture).
 */

import { runOpenAiCompatibleChat, probeOpenAiCompatibleModels } from './openrouter.mjs'

export const groqAdapter = {
  id: 'groq',
  chat({ config, ...rest }) {
    return runOpenAiCompatibleChat({
      provider: 'groq',
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      model: rest.model ?? config.model,
      ...rest,
    })
  },
  probe({ config, fetchFn, timeoutMs }) {
    return probeOpenAiCompatibleModels({
      provider: 'groq',
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      fetchFn,
      timeoutMs,
    })
  },
}
