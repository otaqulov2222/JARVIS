# JARVIS Phase 2.3.3 — Permanent Free Provider Priority Report

**Date:** 2026-12-24  
**Status:** **CONFIGURATION PERSISTED & REGRESSION VERIFIED — LIVE BRIDGE RESTART PENDING OWNER (`Default` Desktop)**  
**Phase boundary:** STOP after Phase 2.3.3. Do NOT start Phase 2.4.

## 1. Previous vs New Canonical Priority

| Item | Value |
|---|---|
| File updated | [`bridge/ai/provider-config.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/provider-config.mjs#L151) |
| Previous default priority | `openrouter,groq,gemini,ollama-local,ollama-cloud` |
| **New persisted default priority** | **`groq,openrouter,gemini,ollama-local,ollama-cloud`** |
| `.env` override check | `JARVIS_PROVIDER_PRIORITY` is **not set** in `.env` (`.env` was not modified). |
| Other stale defaults in `bridge/`, `test/`, `src/` | None found. |

Unchanged settings verified:
- Provider model identifiers (`openai/gpt-oss-120b`, `openrouter/free`, `gemini-3.8-flash`), completion token limits, retry policies, Telegram permissions, Whisper production ASR, GigaAM flags (`false`), and `src/scene/*` were **not** modified.

## 2. Backup Locations

- `C:\Users\VAKSINA\.jarvis\backups\phase-2-3-3\provider-config.mjs` (`9,957` bytes)
- `C:\Users\VAKSINA\.jarvis\backups\phase-2-3-3\multi-provider.test.mjs`

## 3. Actual Provider / Model & Controlled Fallback Verification

### A. Real Runtime Auto-Selection (Isolated Process Loading Real `.env`, Zero Secrets Printed)
- `RUNTIME_PRIORITY`: `groq,openrouter,gemini,ollama-local,ollama-cloud`
- `RUNTIME_SELECTED`: `auto`
- `CANDIDATES`: `groq,openrouter,gemini,ollama-local,ollama-cloud`
- `COST_POLICY`: `{"freeOnly":true,"allowPaidModels":false,"autoTopUp":false,"maxDailyRequestsPerProvider":500,"maxRequestsPerMinutePerProvider":20}`
- Live normal `auto` request result:
  - **`provider`: `"groq"`**, **`model`: `"openai/gpt-oss-120b"`**, **`latencyMs`: `675.8`**, `usage`: `{ promptTokens: 108, completionTokens: 32, totalTokens: 140 }`
  - *(Note: the diagnostic probe explicitly sent `max_tokens: 32` to minimize token usage; `gpt-oss-120b` consumed those 32 tokens on reasoning (`text: ""`). Production token limits were NOT changed.)*

### B. Controlled Mock Fallback Verification (Zero Unnecessary Cloud Requests)
1. **Normal `auto` request:** selected **`groq`** (`openai/gpt-oss-120b`), `called: ["groq"]`.
2. **Simulated Groq `rate_limited`:** failed over cleanly to **`openrouter`** (`openrouter/free`), `called: ["groq", "openrouter"]`, NOT Gemini.
3. **Simulated Groq `rate_limited` + OpenRouter `provider_error`:** failed over to **`gemini`** (`gemini-3.8-flash`), `called: ["groq", "openrouter", "gemini"]`.

## 4. Free-Tier & Security Verification

- `FREE_ONLY=true`
- `ALLOW_PAID_MODELS=false`
- `AUTO_TOP_UP=false`
- No paid model selected or allowed. Paid model request test (`anthropic/claude-3.5-sonnet`) rejected with `paid_model_blocked`.
- No new API keys or accounts added. Zero credentials printed or exposed.
- `ALLOW_WRITES=false`, `GROQ_STT_ENABLED=false`, Whisper production ASR, `JARVIS_GIGAAM_ENABLED=false`, `JARVIS_GIGAAM_SHADOW_MODE=false`.
- `C:` drive only (`93.38 GB` free observed during telemetry test; `D:`/`E:` untouched).

## 5. Regression Test Results

Updated [`test/multi-provider.test.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/test/multi-provider.test.mjs):
- Added assertion guarding the new canonical default priority `['groq','openrouter','gemini','ollama-local','ollama-cloud']` (line 94).
- Added explicit `JARVIS_PROVIDER_PRIORITY: 'openrouter,groq'` to the existing `auth_invalid` failover mock test (line 284) so it continues testing OpenRouter-auth-failure → Groq failover cleanly.

Full regression run (`node --test`):
- **`157 PASS, 0 FAIL, 1 SKIP (WSL)`** (`158` tests, `12` suites, `20,102.4 ms`, exit code `0`).

## 6. Live Running Bridge Status (`PID 24176`) — Why Not Restarted Here

- Verified running Bridge: **`PID 24176`**, parent `powershell.exe` (`PID 26740`), started `2026-12-24 15:21:01` (currently still reporting `openrouter` / `liquid/lfm-3-1.7b:free`).
- Verified current agent shell desktop: **`exebox-NK32F4MVWLVY6W5XXTEC755ZRB`** (isolated desktop, NOT `Default`).
- Restarting `bridge/server.mjs` from this isolated shell would break interactive Windows desktop access (Telegram, Chrome, Explorer window focus, screen capture). Therefore `PID 24176` was **intentionally left running** for the owner to restart in their normal unlocked Windows PowerShell window:

```powershell
Stop-Process -Id 24176
Set-Location 'C:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main'
node bridge/server.mjs
```

After restarting, confirm `GET http://127.0.0.1:8787/providers` lists Groq first and the next open-ended chat request uses **`groq` / `openai/gpt-oss-120b`** (while capability queries use `local-fast` from Phase 2.3.1).
