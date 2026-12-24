/**
 * Model capability registry & strict free-tier verification.
 *
 * Cost policy:
 *   - Paid models are blocked whenever `freeOnly === true` or
 *     `allowPaidModels === false`.
 *   - OpenRouter MUST route via `openrouter/free` or an explicit `:free` model
 *     unless paid models are explicitly allowed.
 *   - Groq and Gemini free-tier availability varies per account, so we verify
 *     against known free-tier catalogs and allow explicit operator allowlists
 *     (`JARVIS_APPROVED_FREE_MODELS`) rather than silently guessing paid models.
 */

const KNOWN_OPENROUTER_FREE = new Set(['openrouter/free'])

// Known Groq free-tier model IDs (accounts vary; always double-check quota via 429 headers).
const KNOWN_GROQ_FREE_PATTERNS = [
  /^llama-3(\.\d+)?-\d+b/i,
  /^llama3-\d+b/i,
  /^mixtral-8x7b/i,
  /^gemma2?-\d+b/i,
  /^qwen/i,
  /^deepseek-r1-distill/i,
  /^openai\/gpt-oss-/i,
]

// Known Gemini free-tier model IDs (AI Studio free tier varies per project/region).
const KNOWN_GEMINI_FREE_PATTERNS = [
  /^gemini-3\.8-flash$/i,
  /^gemini-2\.5-flash(-lite)?$/i,
  /^gemini-2\.0-flash(-lite)?$/i,
  /^gemini-1\.5-flash(-8b)?$/i,
]

// Paid flagship patterns that must NEVER run when freeOnly is enabled.
const EXPLICIT_PAID_PATTERNS = [
  /^anthropic\//i,
  /^openai\/gpt-4/i,
  /^openai\/o1/i,
  /^openai\/o3/i,
  /^google\/gemini-.*pro/i,
  /^gemini-.*-pro/i,
  /^claude-/i,
  /-pro$/i,
]

export function parseApprovedFreeModels(env = process.env) {
  const raw = typeof env.JARVIS_APPROVED_FREE_MODELS === 'string' ? env.JARVIS_APPROVED_FREE_MODELS : ''
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  )
}

/**
 * Determine whether a provider/model pair is verified free-tier.
 *
 * Returns `{ allowed, tier, reason }`.
 */
export function evaluateModelCost({
  provider,
  model,
  costPolicy = { freeOnly: true, allowPaidModels: false },
  approvedFreeModels = new Set(),
}) {
  const m = String(model ?? '').trim()
  if (!m) {
    return { allowed: false, tier: 'unknown', reason: 'No model configured.' }
  }

  // Local Ollama runs on user hardware with no API billing.
  if (provider === 'ollama-local') {
    return { allowed: true, tier: 'local-free', reason: 'Local model inference (zero API cost).' }
  }

  const paidAllowed = !costPolicy.freeOnly && Boolean(costPolicy.allowPaidModels)

  // Explicit operator allowlist (key format: "provider:model" or bare "model")
  const explicitlyApprovedFree =
    approvedFreeModels.has(`${provider}:${m}`) || approvedFreeModels.has(m)

  if (provider === 'openrouter') {
    const isFree = KNOWN_OPENROUTER_FREE.has(m) || m.endsWith(':free') || explicitlyApprovedFree
    if (isFree) {
      return { allowed: true, tier: 'free', reason: 'Verified OpenRouter free model.' }
    }
    return paidAllowed
      ? { allowed: true, tier: 'paid', reason: 'Paid models explicitly enabled.' }
      : {
          allowed: false,
          tier: 'paid',
          reason: `Blocked paid OpenRouter model "${m}". Use "openrouter/free" or a ":free" variant.`,
        }
  }

  if (provider === 'ollama-cloud') {
    if (explicitlyApprovedFree) {
      return { allowed: true, tier: 'free', reason: 'Explicitly approved free Ollama Cloud model.' }
    }
    return paidAllowed
      ? { allowed: true, tier: 'paid-or-unverified', reason: 'Paid/cloud tier explicitly allowed.' }
      : {
          allowed: false,
          tier: 'unverified',
          reason: `Ollama Cloud model "${m}" pricing is unverified under free-only policy.`,
        }
  }

  // Reject explicit flagship paid patterns first unless paid is enabled.
  if (EXPLICIT_PAID_PATTERNS.some((re) => re.test(m)) && !explicitlyApprovedFree) {
    return paidAllowed
      ? { allowed: true, tier: 'paid', reason: 'Paid models explicitly enabled.' }
      : {
          allowed: false,
          tier: 'paid',
          reason: `Blocked paid model "${m}" under JARVIS_FREE_ONLY policy.`,
        }
  }

  if (provider === 'groq') {
    const isFree = explicitlyApprovedFree || KNOWN_GROQ_FREE_PATTERNS.some((re) => re.test(m))
    if (isFree) {
      return { allowed: true, tier: 'free-tier', reason: 'Groq free-tier model pattern (account quota still applies).' }
    }
    return paidAllowed
      ? { allowed: true, tier: 'paid-or-unverified', reason: 'Paid models explicitly enabled.' }
      : {
          allowed: false,
          tier: 'unverified',
          reason: `Groq model "${m}" is not in the verified free-tier list. Add it to JARVIS_APPROVED_FREE_MODELS after verifying account quota.`,
        }
  }

  if (provider === 'gemini') {
    const isFree = explicitlyApprovedFree || KNOWN_GEMINI_FREE_PATTERNS.some((re) => re.test(m))
    if (isFree) {
      return { allowed: true, tier: 'free-tier', reason: 'Gemini free-tier model pattern (account quota still applies).' }
    }
    return paidAllowed
      ? { allowed: true, tier: 'paid-or-unverified', reason: 'Paid models explicitly enabled.' }
      : {
          allowed: false,
          tier: 'unverified',
          reason: `Gemini model "${m}" is not in the verified free-tier list. Add it to JARVIS_APPROVED_FREE_MODELS after verifying account quota.`,
        }
  }

  return paidAllowed
    ? { allowed: true, tier: 'unverified', reason: 'Paid/unverified allowed by policy.' }
    : { allowed: false, tier: 'unverified', reason: `Unverified provider/model "${provider}:${m}".` }
}

/**
 * Inspect normalized capabilities for a provider + model pair.
 */
export function getModelCapabilities(provider, model, costPolicy, approvedFreeModels) {
  const m = String(model ?? '').trim().toLowerCase()
  const cost = evaluateModelCost({ provider, model, costPolicy, approvedFreeModels })

  const base = {
    provider,
    model: model ?? null,
    streaming: true,
    toolCalling: false,
    vision: false,
    local: provider === 'ollama-local',
    tier: cost.tier,
    freeAllowed: cost.allowed,
    costReason: cost.reason,
  }

  switch (provider) {
    case 'openrouter':
      return {
        ...base,
        streaming: true,
        // openrouter/free routes dynamically across free models; tool support depends on routed target.
        toolCalling: m !== 'openrouter/free' || true,
        vision: /vision|vl|gemini|gpt-4o|llava|pixtral/i.test(m),
      }
    case 'groq':
      return {
        ...base,
        streaming: true,
        toolCalling: Boolean(m) && !/whisper|guard|tts/i.test(m),
        vision: /vision|llama-4/i.test(m),
      }
    case 'gemini':
      return {
        ...base,
        streaming: true,
        toolCalling: Boolean(m),
        vision: /gemini/i.test(m),
      }
    case 'ollama-cloud':
      return {
        ...base,
        streaming: true,
        toolCalling: Boolean(m),
        vision: /vision|llava|gemma3|llama3\.2-vision|qwen.*vl/i.test(m),
      }
    case 'ollama-local':
      return {
        ...base,
        streaming: true,
        toolCalling: Boolean(m) && /llama3\.[123]|qwen|mistral|tool|deepseek|gemma3|command/i.test(m),
        vision: /vision|llava|bakllava|gemma3|qwen.*vl/i.test(m),
      }
    default:
      return base
  }
}
