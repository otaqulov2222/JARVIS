# JARVIS Multi-Provider AI Architecture Report

**Date:** 2026-12-23  
**Project Root:** `c:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main`  
**Status:** Architecture implemented, tested with mocked providers (**43/44 passed, 1 WSL skipped**), TypeScript + Vite production build passed, live bridge & frontend verified running on `127.0.0.1:8787` and `localhost:5173`.  
**Live AI API Evidence:** **Not claimed** — no provider API keys are configured and local Ollama is not running in this environment.

---

## 1. Architecture Changes

The existing JARVIS application (React 19 + Vite 8 + Three.js + Zustand + Node.js Bridge) was evolved in place into a **provider-independent personal AI agent platform** without creating a new app or removing existing features.

### New Backend Layer (`bridge/ai/`)
- **`errors.mjs`** — Unified `ProviderError` taxonomy (`auth_required`, `auth_invalid`, `missing_credentials`, `provider_disabled`, `paid_model_blocked`, `invalid_model`, `model_unavailable`, `rate_limited`, `quota_exhausted`, `billing_error`, `timeout`, `network_error`, `circuit_open`, `cancelled`, `no_provider_available`, `invalid_input`, `provider_error`), HTTP/thrown error normalization, `Retry-After` parsing, and `redactSecrets()`.
- **`provider-config.mjs`** — Backend-only environment loader (`loadEnvFile()` ignores `VITE_*` and never overwrites shell env), HTTPS / loopback base URL validation, strict free-first cost policy (`JARVIS_FREE_ONLY=true`, `JARVIS_ALLOW_PAID_MODELS=false`, `autoTopUp: false`), and secret-free `toPublicConfig()`.
- **`capability-registry.mjs`** — Model capability inspection (`streaming`, `toolCalling`, `vision`, `local`) and strict free-tier verification (`evaluateModelCost()`).
- **`usage-monitor.mjs`** — Per-provider sliding-window RPM & daily quota enforcement, token tracking, rate-limit header tracking, and failover counts.
- **`provider-health.mjs`** — Circuit breaker (`closed` / `open` / `half-open`), immediate opening on `auth_invalid` / `billing_error`, latency sampling, probe cache, and discovered model lists.
- **`providers/`**:
  - `openrouter.mjs` — OpenAI-compatible SSE streaming, delta `tool_calls` accumulation, default `openrouter/free`, `/models` probe (also exports shared OpenAI-compatible helpers).
  - `groq.mjs` — OpenAI-compatible SSE streaming, tool calling, `x-ratelimit-*` header capture, `/models` discovery.
  - `gemini.mjs` — Native v1beta API via `x-goog-api-key` header (never query string), `:streamGenerateContent?alt=sse` / `:generateContent`, `functionCall` / `functionResponse` normalization, `/models` discovery.
  - `ollama-cloud.mjs` — Native `/api/chat` Bearer auth, NDJSON streaming, tool-call normalization (disabled by default via `OLLAMA_CLOUD_ENABLED=false`).
  - `ollama-local.mjs` — Native loopback `127.0.0.1:11434/api/chat`, offline-capable, zero API key, `/tags` model check without auto-download (disabled by default via `OLLAMA_LOCAL_ENABLED=false`).
- **`provider-registry.mjs`** — Registers all 5 adapters and produces secret-free unified status snapshots.
- **`model-router.mjs`** — Unified routing (`auto` or explicit provider), pre-flight credential/cost/circuit/quota checks, bounded exponential backoff retries (never retries `auth_invalid`, `missing_credentials`, `quota_exhausted`, `billing_error`, or `paid_model_blocked`), failover only across enabled free providers, and fallback event logging.
- **`memory.mjs`** — Provider-independent 5-domain memory (`conversation`, `preferences`, `taskHistory`, `projectContext`, `approvedDocs` fenced as untrusted reference data). Scrubs secrets before storage; survives provider switching.
- **`approval-engine.mjs`** — Risk-tiered human confirmation gate (`low`: auto-approved within read-only scope; `medium`/`high`: explicit user approval; `high` hard-blocked when `ALLOW_WRITES=false`). Fail-closed when no UI is connected; includes redacted audit log.
- **`tool-registry.mjs`** — Internal local read-only tool registry (`system_info`, `app_state`, `workspace_read_file`, `workspace_search_files`, `read_clipboard` [consent], `open_approved_url` [consent + SSRF vetted], `open_approved_app` [consent + strict allowlist]). Enforces `bridge/policy.mjs` `pathProblem()`, no arbitrary shell, no unrestricted filesystem.
- **`orchestrator.mjs`** — Bounded multi-step agent loop (`maxSteps`, `maxExecutionMs`), intent detection, normalized tool-call execution, result feedback, and task-history recording.

### Bridge & Frontend Integration
- **`bridge/brain.mjs`** — Added `attachMultiProviderSession()` supporting all multi-provider WS operations (`ask`, `interrupt`, `reset`, `clear_memory`, `set_provider`, `list_providers`, `probe_providers`, `approve_action`, `deny_action`, `memory_status`, `get_usage`, `ping`, `reply`). Legacy `attachBrainSession()` preserved intact.
- **`bridge/server.mjs`** — Loads backend `.env` / `.env.local` safely, initializes `ModelRouter`, removes mandatory Anthropic auth (optional legacy mode via `JARVIS_USE_CLAUDE_SDK=1`), keeps all existing MCP/SSRF/Host/Origin/read-only protections intact, extends `GET /health`, and adds `GET /providers` and `POST /providers/probe`.
- **Frontend (`src/`)** — Preserved holographic HUD aesthetic; added live provider/cost pill, interactive provider selector (`AUTO`, `OPENROUTER`, `GROQ`, `GEMINI`, `OLLAMA CLOUD`, `OLLAMA LOCAL`) and per-provider diagnostics (state, auth, model, caps, latency, circuit breaker, RPM/daily quota, fallback events, totals) in `Diagnostics.tsx`, and human `APPROVE`/`DENY` card in `Hud.tsx`. Fixed `.diag` `pointer-events: auto` so diagnostics buttons and scrolling work.
- **Configuration** — Updated `.gitignore` (`.env`, `.env.*`, `!.env.example`) and `.env.example` with all required backend-only variables (zero secrets).

---

## 2. Changed & Added Files

**Added (`bridge/ai/`):**
- `bridge/ai/errors.mjs`
- `bridge/ai/provider-config.mjs`
- `bridge/ai/capability-registry.mjs`
- `bridge/ai/usage-monitor.mjs`
- `bridge/ai/provider-health.mjs`
- `bridge/ai/provider-registry.mjs`
- `bridge/ai/model-router.mjs`
- `bridge/ai/memory.mjs`
- `bridge/ai/approval-engine.mjs`
- `bridge/ai/tool-registry.mjs`
- `bridge/ai/orchestrator.mjs`
- `bridge/ai/providers/openrouter.mjs`
- `bridge/ai/providers/groq.mjs`
- `bridge/ai/providers/gemini.mjs`
- `bridge/ai/providers/ollama-cloud.mjs`
- `bridge/ai/providers/ollama-local.mjs`

**Added (Tests & Report):**
- `test/multi-provider.test.mjs`
- `JARVIS_MULTI_PROVIDER_REPORT.md`

**Modified:**
- `bridge/brain.mjs`
- `bridge/server.mjs`
- `.gitignore`
- `.env.example`
- `src/lib/capabilities.ts`
- `src/lib/bridge.ts`
- `src/lib/brain.ts`
- `src/store.ts`
- `src/App.tsx`
- `src/ui/Hud.tsx`
- `src/ui/Diagnostics.tsx`
- `src/index.css`

*(Note: Anthropic dependencies were audited and kept untouched; no dependencies were installed or removed.)*

---

## 3. Provider Integration Status

| Provider | Adapter & Protocol | Default Enabled | Live Credentials in Env | Live API Status |
|---|---|---|---|---|
| **OpenRouter** | OpenAI-compat SSE + tool calls (`openrouter/free`) | Auto when key set | Not configured | Mock-tested only |
| **Groq** | OpenAI-compat SSE + tool calls + rate-limit headers | Auto when key set | Not configured | Mock-tested only |
| **Google Gemini** | Native v1beta `x-goog-api-key` + SSE + `functionCall` | Auto when key set | Not configured | Mock-tested only |
| **Ollama Cloud** | Native `/api/chat` Bearer + NDJSON | **Disabled** (`OLLAMA_CLOUD_ENABLED=false`) | Not configured | Mock-tested only |
| **Ollama Local** | Native loopback `127.0.0.1:11434/api/chat` + NDJSON | **Disabled** (`OLLAMA_LOCAL_ENABLED=false`) | Not required | Not running locally |
| **Legacy Claude SDK** | Preserved behind `JARVIS_USE_CLAUDE_SDK=1` | Disabled by default | Not configured | Auth-required (Phase 1) |

---

## 4. Security Verification
- **Secrets backend-only:** No provider keys placed in `VITE_*` variables; `loadEnvFile()` explicitly skips `VITE_*`.
- **Zero secret exposure:** Verified via automated tests on `redactSecrets()`, `toPublicConfig()`, `GET /health`, and `GET /providers`.
- **Read-only enforced:** `ALLOW_WRITES=false` preserved; high-risk actions blocked in `ApprovalEngine`.
- **No arbitrary shell / unrestricted FS:** `ToolRegistry` enforces `bridge/policy.mjs` `pathProblem()` and explicit app/URL allowlists.
- **SSRF & Host/Origin guards:** Existing checks in `bridge/net.mjs` and `bridge/server.mjs` remain untouched. Cloud provider URLs validated as HTTPS non-loopback; Ollama Local restricted to loopback.
- **Cost policy enforced:** `JARVIS_FREE_ONLY=true` overrides `JARVIS_ALLOW_PAID_MODELS=true`; paid models blocked in `capability-registry.mjs` and `model-router.mjs`; `autoTopUp` is hard-coded `false`.
- **Git safety:** No `.git` directory exists in this workspace. `.gitignore` updated to protect `.env` and `.env.*` while keeping `.env.example`.

---

## 5. Test & Build Results
- **Test suite (`node --test`):** `44` tests — **43 passed, 0 failed, 1 skipped** (WSL-only test).
  - Covers: all 5 provider adapters, auth failures, missing credentials, paid-model blocking, free-first cost policy, secret redaction, `.env` loading, SSE/NDJSON streaming normalization, OpenAI/Gemini/Ollama tool-call normalization, rate-limit headers, RPM enforcement, exponential backoff retry, circuit breaker, failover without retrying invalid auth, memory preservation across provider switch, approval engine consent & read-only blocking, local workspace policy, multi-provider WS session stability, and real bridge `/health` + `/providers` secret-free responses.
- **TypeScript + Vite build (`npm.cmd run build`):** **Passed** (`✓ built in 1.80s`). *(One initial TS error in `src/lib/capabilities.ts` missing `providers: null` in direct-mode branch was fixed and rebuilt cleanly.)*
- **Live endpoints verified:**
  - `GET http://127.0.0.1:8787/health` → `200` (reports `freeOnly: true`, `allowPaidModels: false`, `autoTopUp: false`, all 5 providers, zero secrets).
  - `GET http://127.0.0.1:8787/providers` → `200` (5 providers, zero secrets).
  - `http://localhost:5173/` → `Vite v8.2.0` ready in `386 ms`.

---

## 6. Unresolved Blockers
1. **No live provider credentials configured:** None of `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `GEMINI_API_KEY`, or `OLLAMA_API_KEY` are set in the local backend environment, and Ollama Local is not running on `127.0.0.1:11434`. Live API responses cannot be tested until at least one free provider key is added to a local `.env` (or shell env) or local Ollama is installed/started with an approved model and `OLLAMA_LOCAL_ENABLED=true`.
2. **Account-specific free quotas:** Groq, Gemini, and Ollama Cloud free-tier limits vary by account and region; configure `GROQ_MODEL`, `GEMINI_MODEL`, and (if verified) `JARVIS_APPROVED_FREE_MODELS` explicitly for your account.
3. **Optional voice upgrade:** `ELEVENLABS_API_KEY` is not set; browser speech (`speechSynthesis` / `SpeechRecognition` in Chrome/Edge) remains the active fallback.
4. **Repository versioning:** Workspace has no `.git` directory; initializing Git is recommended before production changes.

---

## 7. Exact Next Recommended Phase
1. **Live Provider Smoke Test:** Create a local `.env` from `.env.example` with one verified free key (e.g., `OPENROUTER_API_KEY` with `OPENROUTER_MODEL=openrouter/free`, or enable `OLLAMA_LOCAL_ENABLED=true` with a local model), restart `npm start`, run `PROBE PROVIDERS` inside Diagnostics (`D`), and verify live streaming + tool calling + provider switching in Chrome/Edge.
2. **Phase 3 — Controlled MCP Bridge Tool Forwarding & Persistent Audit Log:** Bridge approved read-only tools from connected MCP servers (`jarvis_chrome`, `jarvis_eyes`, `jarvis_ui`, `jarvis`) into `ToolRegistry` with unified risk classifications and append-only local audit logging (keeping `ALLOW_WRITES=false` until explicit per-action write workflows are approved).
