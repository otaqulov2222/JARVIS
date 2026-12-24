# JARVIS Phase 2.3.0 — Full Core Architecture Root Cause Audit

**Date:** 2026-12-24  
**Status:** **`VERIFIED`** (every reported symptom traced to exact source lines & live telemetry before implementing fixes)

---

## 1. End-to-End Pipeline Trace & Verified Defects

```text
User Input → Normalization → Language Detection → Conversation Context
  → Intent Classification → Task Planning → Permission Policy
  → Tool Selection → Tool Execution → Result Verification
  → Assistant Response → Conversation Memory
```

| # | Reported Symptom | Exact Verified Root Cause | File & Line |
|---|---|---|---|
| **1** | `"Nimalar qila olasan?"` misunderstood / slow (`~18 s`) | Classified as generic `'conversation'` → dispatched to `openrouter/free` which routed to `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` (**`18,394 ms` live!**). No capability intent class or honest local capability answer. | [language-router.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/language-router.mjs), [orchestrator.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/orchestrator.mjs), live `GET /providers` |
| **2** | Stale **`win_focus_window`** approval card coincided with `"Nimalar qila olasan?"` | `attachMultiProviderSession` aborted `activeAbort` on new user turns **without** calling `approvalEngine.cancelAll()`, leaving stale permission cards from an earlier turn pinned on screen! | [brain.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/brain.mjs) (`913–919`) |
| **3** | Cancelled tasks kept executing tools | `AgentOrchestrator.runTurn()` called `this.toolRegistry.execute(call.name, call.arguments)` **without** passing `{ signal }`, severing AbortSignal propagation. | [orchestrator.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/orchestrator.mjs) (`292`) |
| **4** | `"Oldingi gapimni esla."` / context recall failed | No `memory_recall` / follow-up intent class; no deterministic memory retrieval when user asks about their prior statement; no rolling summary of trimmed turns in `MemoryStore`. | [memory.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/memory.mjs), [language-router.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/language-router.mjs) |
| **5** | Russian `"Сколько у меня оперативной памяти?"` missed `system_inspect` | `detectMultilingualIntent()` lacked `"оперативной"`, `"оперативная"`, `"памяти"` inflection patterns. | [language-router.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/language-router.mjs) (`68`) |
| **6** | Telegram Saved Messages failed even with `isSelfChat: true` | `TelegramAdapter.sendMessage()` **dropped `isSelfChat`** when forwarding options to `this.prepareMessage(...)`. | [telegram-adapter.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/telegram-adapter.mjs) (`230–231`) |
| **7** | Corrupted Unicode / mojibake risk in Windows helper | `native-runner.mjs:34` set `[Console]::OutputEncoding = UTF8` but omitted `$OutputEncoding = [System.Text.Encoding]::UTF8` in Windows PowerShell 5.1; `stderr`/stdout encoding inconsistency possible. | [native-runner.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/native-runner.mjs) (`34`) |
| **8** | No canonical 8-state task lifecycle | `orchestrator.mjs` emitted ad-hoc statuses (`'ok'` / error code) instead of a unified `CREATED → PLANNING → WAITING_PERMISSION → EXECUTING → VERIFYING → COMPLETED \| FAILED \| CANCELLED` state machine with `taskId`. | [orchestrator.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/orchestrator.mjs) |
| **9** | System prompt lacked explicit tool-restraint guidance | `uzbek-prompt.mjs` did not explicitly instruct LLMs to **never** call `win_focus_window` or OS tools on capability/general questions or read-only telemetry. | [uzbek-prompt.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/language/uzbek-prompt.mjs) |
| **10** | Live provider latency imbalance | Live `GET /providers`: `openrouter` (`nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free`) = **`18,394 ms`**, `groq` (`openai/gpt-oss-120b`) = **`429 ms`**, `gemini` (`gemini-3.8-flash`) = **`326 ms`**. | live `GET /providers` |

---

## 2. Backup Plan

All modified files will be backed up to `C:\Users\VAKSINA\.jarvis\backups\phase-2-3-0\` prior to editing.  
Security preserved: `C:` only (`93.41 GB` free), `ALLOW_WRITES=false`, `FREE_ONLY=true`, `ALLOW_PAID_MODELS=false`, `GROQ_STT_ENABLED=false`, `TELEGRAM_DIRECT_SEND=true`, Whisper remains production ASR, GigaAM flags remain `false`.
