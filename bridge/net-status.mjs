/**
 * Separates three independent connectivity states so JARVIS never misreports
 * "internet offline" when only a web-search tool or AI provider is unavailable:
 *   1. internetOnline     — real DNS lookup against public hostname
 *   2. providerAvailable  — passed from ModelRouter status snapshot
 *   3. webSearchAvailable — honest boolean (false unless a live search tool is wired)
 */

import { lookup } from 'node:dns/promises'

const CACHE_TTL_MS = 15_000
let cachedState = null

export function classifyConnectivityStatus({
  internetOnline,
  providerAvailable = true,
  webSearchAvailable = false,
}) {
  if (!internetOnline) return 'internet_offline'
  if (!providerAvailable) return 'provider_unavailable'
  if (!webSearchAvailable) return 'web_search_unavailable'
  return 'online'
}

export async function checkInternetConnectivity({
  host = 'dns.google',
  timeoutMs = 1800,
  lookupFn = lookup,
  useCache = true,
} = {}) {
  const now = Date.now()
  if (useCache && cachedState && now - cachedState.at < CACHE_TTL_MS) {
    return cachedState.value
  }
  let dnsOk = false
  try {
    await Promise.race([
      lookupFn(host),
      new Promise((_, reject) => setTimeout(() => reject(new Error('dns_timeout')), timeoutMs)),
    ])
    dnsOk = true
  } catch {
    dnsOk = false
  }
  const value = {
    internetOnline: dnsOk,
    dnsOk,
    webSearchAvailable: false,
    checkedAt: new Date(now).toISOString(),
  }
  if (useCache) cachedState = { at: now, value }
  return value
}

export function resetConnectivityCache() {
  cachedState = null
}
