/**
 * Ollama Local native chat adapter (`http://127.0.0.1:11434/api`).
 *
 * Offline-capable, requires no API key, and never auto-downloads large models.
 */

import { runOllamaChat, probeOllamaTags } from './ollama-cloud.mjs'

export const ollamaLocalAdapter = {
  id: 'ollama-local',
  chat({ config, ...rest }) {
    return runOllamaChat({
      provider: 'ollama-local',
      baseUrl: config.baseUrl,
      apiKey: null,
      requireAuth: false,
      model: rest.model ?? config.model,
      ...rest,
    })
  },
  probe({ config, fetchFn, timeoutMs }) {
    return probeOllamaTags({
      provider: 'ollama-local',
      baseUrl: config.baseUrl,
      apiKey: null,
      requireAuth: false,
      expectedModel: config.model,
      fetchFn,
      timeoutMs: timeoutMs ?? 3000,
    })
  },
}
