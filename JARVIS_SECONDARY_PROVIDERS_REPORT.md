# JARVIS Secondary Providers Activation & Verification Report

**Date:** 2026-12-23  
**Project Root:** `c:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main`  
**Security Policy:** `JARVIS_FREE_ONLY=true`, `JARVIS_ALLOW_PAID_MODELS=false`, `ALLOW_WRITES=false`, `AUTO_TOP_UP=false`  
**Secret Handling:** Zero API keys were displayed, logged, or modified.

---

## 1. Executive Summary

| Provider | Model | Free-Tier Verification | Live Generation | Tool Calling | Status |
|---|---|---|---|---|---|
| **OpenRouter** | `openrouter/free` | Verified (`:free` auto-router) | **HTTP 200** (`particle-ai/particle-1:free`, `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free`, `recursive/flint-v1.1:free`) | Supported | **LIVE** (preserved) |
| **Groq** | `openai/gpt-oss-120b` | **Verified Free Plan headers:** `100` RPD / `8,000` TPM (matches published Free Plan limits; not paid Developer tier) | **HTTP 200** (`685 ms` standalone; `658 ms` via JARVIS WS) | **Verified HTTP 200** (`425 ms`, emitted `system_info`) | **LIVE (Free Tier)** |
| **Google Gemini** | `gemini-3.8-flash` | Official Google AI Studio Free Tier exists (account billing tier not queryable via API key) | **HTTP 503 UNAVAILABLE** (`"high demand"`, after initial `12s` timeout) | Timed out / blocked by 503 | **CONFIGURED — NOT LIVE (upstream 503)** |
| **Ollama Cloud** | *(unset)* | Unverified | Not attempted | — | **DISABLED** |
| **Ollama Local** | *(unset)* | Local/free (not running) | Not attempted | — | **DISABLED** |

---

## 2. Discovered Model IDs

- **Groq (11 models discovered via `/models`, HTTP 200, `385 ms`):**
  `openai/gpt-oss-120b` (**present**), `openai/gpt-oss-20b`, `openai/gpt-oss-safeguard-20b`, `qwen/qwen3.8-27b`, `allam-2-7b`, `meta-llama/llama-prompt-guard-2-86m`, `meta-llama/llama-prompt-guard-2-22m`, `whisper-large-v3-turbo`, `whisper-large-v3`, `canopylabs/orpheus-v1-english`, `canopylabs/orpheus-arabic-saudi`.
- **Google Gemini (50 models discovered via `/models`, HTTP 200, `332 ms`):**
  `gemini-3.8-flash` (**present**), `gemini-3.7-flash`, `gemini-3.6-flash`, `gemini-3.5-flash`, `gemini-3.5-flash-lite`, `gemini-2.5-flash`, `gemini-2.5-flash-lite`, `gemini-2.5-pro`, `gemini-flash-latest`, `gemini-flash-lite-latest`, etc.

---

## 3. Configuration Changes Made

Only model selection & free-tier limit values were modified (no secrets touched, no dependencies installed):

1. **[bridge/ai/capability-registry.mjs](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/capability-registry.mjs):**
   - Added `/^gemini-3\.8-flash$/i` to `KNOWN_GEMINI_FREE_PATTERNS` after confirming official Google AI Studio Free Tier eligibility.
   - `openai/gpt-oss-120b` already matched `/^openai\/gpt-oss-/i`.
2. **`.env` (surgical model-line update only — no API keys read or printed):**
   - `GROQ_MODEL=openai/gpt-oss-120b`
   - `GEMINI_MODEL=gemini-3.8-flash`
   - `GROQ_MAX_RPM=10` (matches Groq's published Free Plan 10 RPM)
   - `GROQ_MAX_DAILY_REQUESTS=100` (matches observed live header `x-ratelimit-limit-requests: 100`)

---

## 4. Bounded 128-Token Direct Verification Results

### A. Groq (`openai/gpt-oss-120b`) — Standalone Generation (`max_completion_tokens: 128`)
- **HTTP Status:** `200`
- **Latency:** `685 ms`
- **Model ID returned:** `openai/gpt-oss-120b`
- **Response:** `"Groq is online."`
- **Finish Reason:** `stop`
- **Usage:** `prompt_tokens: 83`, `completion_tokens: 65` (`reasoning_tokens: 51`), `total_tokens: 148`
- **Rate-Limit Headers (Free Plan confirmation):**
  - `x-ratelimit-limit-requests`: `100` (`remaining`: `99`, `reset`: `14m24s`)
  - `x-ratelimit-limit-tokens`: `8000` (`remaining`: `7789`, `reset`: `1.582s`)

### B. Groq (`openai/gpt-oss-120b`) — Standalone Tool Calling (`max_completion_tokens: 128`)
- **HTTP Status:** `200`
- **Latency:** `425 ms`
- **Tool Call Returned:** `[{ "id": "fc_68464e2d-8b6f-4f48-8028-f80d93ff4adf", "type": "function", "function": { "name": "system_info", "arguments": "{}" } }]`
- **Usage:** `prompt_tokens: 129`, `completion_tokens: 36` (`reasoning_tokens: 17`), `total_tokens: 165`
- **Rate-Limit Headers:** `100` RPD (`remaining`: `98`), `8000` TPM (`remaining`: `7650`)

### C. Google Gemini (`gemini-3.8-flash`) — Metadata & Generation (`maxOutputTokens: 128`)
- **Metadata (`GET /v1beta/models/gemini-3.8-flash`):** `HTTP 200`
  - `displayName`: `"Gemini 3.8 Flash"`
  - `inputTokenLimit`: `1048576`
  - `outputTokenLimit`: `65536`
  - `supportedGenerationMethods`: `["generateContent", "countTokens", "createCachedContent", "batchGenerateContent"]`
- **Initial Generation & Tool Checks (`12s` timeout):** Aborted due to timeout (`12,007 ms` / `12,005 ms`).
- **Follow-up Generation Checks (`20s` / `25s` timeout):**
  - With `thinkingConfig.thinkingBudget: 0`: **`HTTP 503 UNAVAILABLE`** (`3,652 ms`) — `"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later."`
  - With default config: **`HTTP 503 UNAVAILABLE`** (`2,606 ms`) — same upstream error.
- **Note on Billing Verification:** Google's API key endpoints do not expose whether a Cloud billing account is linked to the AI Studio project. Users must verify in Google AI Studio that the project remains on the Free Tier (no billing attached) to guarantee zero charges.

---

## 5. End-to-End JARVIS WebSocket Verification (`ws://127.0.0.1:8787`)

1. **Test 1 — OpenRouter sets memory (`t1`):**
   - Provider/Model: `openrouter` → `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free`
   - Latency: `2628 ms` | Usage: `2923 in / 233 out / 3156 total`
   - Response: `"Cobalt-42 noted, sir."`
2. **Test 2 — Switch to Groq (Session Continuity, `t2`):**
   - Event: `provider_changed` (`memoryPreserved: true`, `turnCount: 1`)
   - Provider/Model: `groq` → `openai/gpt-oss-120b`
   - Latency: `658 ms` | Usage: `2563 in / 96 out / 2659 total`
   - Response: `"The token is Cobalt-42, sir."` (**PASS**)
3. **Test 3 — Groq Live Tool Calling (`t3`):**
   - Emitted `TOOL: {"type":"tool","name":"system_info","ask":"t3"}` (**tool call executed locally!**)
   - On the follow-up reasoning step, Groq returned HTTP 429 due to its **8,000 TPM free-tier ceiling** (3 consecutive full-prompt requests exceeded 8,000 tokens within ~10s).
   - Bridge handled it cleanly: `ERROR: {"code":"quota_exhausted","message":"groq: free quota exhausted.","provider":"groq","recoverable":false}` — **no crash, WS remained open.**
4. **Test 4 — Gemini `gemini-3.8-flash` explicit test (`t4`):**
   - Returned `ERROR: {"code":"provider_error","message":"gemini: upstream error (HTTP 503).","provider":"gemini","recoverable":true}` — **no crash, WS remained open.**
5. **Test 5 — Auto Mode Failover Preserving Memory (`t5`):**
   - Routed automatically to `openrouter` → `recursive/flint-v1.1:free`
   - Latency: `11202 ms` | Usage: `2809 in / 273 out / 3082 total`
   - Response: `"Cobalt-42."` (**PASS — memory preserved after Groq 429 and Gemini 503!**)
6. **Final Socket State:** `WS STILL OPEN: true`.

---

## 6. Findings & Recommended Follow-Ups

1. **Gemini `gemini-3.8-flash` status:** Configured as requested and present in the account's model catalog, but **NOT LIVE** right now due to upstream Google `HTTP 503 UNAVAILABLE` (high demand). Retry later when demand eases, or explicitly approve another free-tier Gemini model (`gemini-2.5-flash` / `gemini-2.5-flash-lite`) if immediate Gemini failover is desired.
2. **Groq 8,000 TPM free-tier tuning (recommended next optimization):** Because the JARVIS system prompt + 7 tool schemas consume ~2,500–2,900 input tokens per call, rapid multi-step tool loops on `openai/gpt-oss-120b` quickly approach the `8,000` TPM ceiling. Two clean improvements for the next iteration:
   - Distinguish per-minute **TPM** HTTP 429 (`rate_limited`, short cooldown) from **RPD / daily quota** HTTP 429 (`quota_exhausted`, 1h cooldown) in `bridge/ai/errors.mjs`.
   - Use a compact system prompt + minimal tool schemas on tight-TPM free providers.
3. **Unverified / untouched providers:** `ollama-cloud` remains disabled (`OLLAMA_CLOUD_ENABLED=false`); `ollama-local` remains disabled.
4. **Account billing confirmation:** Groq headers strongly match the Free Plan (`100` RPD / `8,000` TPM). Verify on Groq Console and Google AI Studio that no paid billing plan is attached to guarantee zero billing.
