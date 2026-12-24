# JARVIS Phase 2.3.2 — Regression Report

**Date:** 2026-12-24  
**Scope:** Verify Phase 2.3.1 deterministic routing, tool restraint, permission isolation, and Uzbek response quality remain intact.

## 1. Five Required Regression Prompts (Verified In-Process via `AgentOrchestrator`)

| # | Prompt | Intent | Provider | Latency (ms) | LLM Calls | Tools Called | Approvals | Status |
|---|---|---|---|---:|---:|---|---:|---|
| 1 | `nmalar qilaolasan` | `capability_query` | `local-fast` | `71.54` (cold 1st call) | `0` | none | `0` | **PASS** |
| 2 | `Nimalar qila olasan?` | `capability_query` | `local-fast` | `2.80` | `0` | none | `0` | **PASS** |
| 3 | `Oldingi gapimni esla.` | `memory_recall` | `local-fast` | `1.02` | `0` | none | `0` | **PASS** |
| 4 | `Javobni qisqaroq ber.` | `followup` | `local-fast` | `2.82` | `0` | none | `0` | **PASS** |
| 5 | `Kompyuterimda qancha RAM bor?` | `system_inspect` | `local-fast` | `18.94` | `0` | `system_info` (read-only) | `0` | **PASS** |

Exact response highlights:
- `#1` & `#2`: Natural Uzbek capability summary with **zero** `ALLOW_WRITES=false` leaks and **zero** Markdown.
- `#3`: `Oldingi gaplaringizdan oxirgisi: "Nimalar qila olasan?".` (exact verbatim recall).
- `#4`: `Qisqacha: Oldingi gaplaringizdan oxirgisi: "Nimalar qila olasan?".`
- `#5`: `Xotira: 63.8 GB dan 42.7 GB bo‘sh (33% band), 36 ta CPU oqimi.` (mocked `system_info` payload in test harness).

## 2. Live Running Bridge Note (`PID 24176`)

- `Get-CimInstance Win32_Process` confirmed Bridge **`PID 24176`** (`24.12.2026 15:21:01`) has **NOT yet been restarted** since before Phase 2.3.1 backend edits.
- Therefore, Phase 2.3.1 deterministic routing on the live port `8787` process is **PENDING owner restart** in the owner's normal `Default`-desktop PowerShell window.
- Frontend `SafeMarkdown.tsx` and `.cmd-md*` CSS rules remain live on `http://localhost:5173` (verified in Phase 2.3.1 Chromium check: `0` console errors, `final_step_102.png`).

## 3. Environment & Policy Integrity

- **Zero** repository source files modified during Phase 2.3.2.
- **Zero** permanent changes to `JARVIS_PROVIDER_PRIORITY` (still `openrouter,groq,gemini,ollama-local,ollama-cloud`).
- **Zero** changes to Telegram permissions, `ALLOW_WRITES=false`, `FREE_ONLY=true`, `ALLOW_PAID_MODELS=false`, `GROQ_STT_ENABLED=false`, Whisper production ASR, GigaAM flags (`false`), or `src/scene/*`.
- **Zero** secrets read, printed, or exposed.
- **`C:` drive only** (`D:`/`E:` untouched).
- **Phase 2.4 NOT started** — stopping for owner review and approval.
