/**
 * Registry of all supported AI provider adapters.
 */

import { openrouterAdapter } from './providers/openrouter.mjs'
import { groqAdapter } from './providers/groq.mjs'
import { geminiAdapter } from './providers/gemini.mjs'
import { ollamaCloudAdapter } from './providers/ollama-cloud.mjs'
import { ollamaLocalAdapter } from './providers/ollama-local.mjs'
import { getModelCapabilities } from './capability-registry.mjs'

const DEFAULT_ADAPTERS = [
  openrouterAdapter,
  groqAdapter,
  geminiAdapter,
  ollamaCloudAdapter,
  ollamaLocalAdapter,
]

export class ProviderRegistry {
  constructor(adapters = DEFAULT_ADAPTERS) {
    this.adapters = new Map()
    for (const adapter of adapters) {
      if (adapter?.id) this.adapters.set(adapter.id, adapter)
    }
  }

  get(id) {
    return this.adapters.get(id) ?? null
  }

  list() {
    return [...this.adapters.keys()]
  }

  /**
   * Build a secret-free status snapshot combining config, capabilities,
   * health/circuit-breaker state, and usage metrics.
   */
  buildStatusList({ config, healthMonitor, usageMonitor, approvedFreeModels }) {
    return this.list().map((id) => {
      const cfg = config.providers[id]
      if (!cfg) return null
      const caps = getModelCapabilities(id, cfg.model, config.costPolicy, approvedFreeModels)
      const health = healthMonitor.snapshot(id)
      const usage = usageMonitor.snapshot(id)

      let authStatus = 'missing_credentials'
      if (cfg.kind === 'local') {
        authStatus = 'not_required'
      } else if (cfg.hasCredentials) {
        authStatus =
          health.lastErrorCode === 'auth_invalid' ? 'invalid' : 'configured'
      }

      let connectionState = 'disabled'
      if (cfg.enabled) {
        if (!cfg.hasCredentials && cfg.kind !== 'local') {
          connectionState = 'missing_credentials'
        } else if (!cfg.model) {
          connectionState = 'no_model'
        } else if (!caps.freeAllowed) {
          connectionState = 'blocked_by_cost_policy'
        } else if (health.circuit === 'open') {
          connectionState = 'circuit_open'
        } else if (usage.quotaBlocked) {
          connectionState = 'quota_exhausted'
        } else if (health.available === true) {
          connectionState = 'connected'
        } else if (health.available === false) {
          connectionState = 'unavailable'
        } else {
          connectionState = 'ready'
        }
      }

      return {
        id,
        label: cfg.label,
        kind: cfg.kind,
        enabled: cfg.enabled,
        model: cfg.model,
        baseUrl: cfg.baseUrl,
        hasCredentials: cfg.hasCredentials,
        authStatus,
        connectionState,
        capabilities: caps,
        health,
        usage: {
          ...usage,
          maxRpm: cfg.maxRpm,
          maxDailyRequests: cfg.maxDailyRequests,
        },
        availableModels: healthMonitor.getAvailableModels(id),
      }
    }).filter(Boolean)
  }
}
