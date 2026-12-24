# JARVIS Phase 2.3.0 — Task Lifecycle, Cancellation, Permissions & Telegram/UTF-8 Report

**Date:** 2026-12-24  
**Status:** **`VERIFIED`**

---

## 1. Canonical 8-State Task Lifecycle ([bridge/ai/orchestrator.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/orchestrator.mjs))

Exported `TASK_STATES`:
`CREATED` → `PLANNING` → `WAITING_PERMISSION` → `EXECUTING` → `VERIFYING` → `COMPLETED` | `FAILED` | `CANCELLED`

- Unique `taskId` generated per turn (`task_<ts>_<rand>`), emitted via `task_state` events and returned on WebSocket `done` frames in [bridge/brain.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/brain.mjs).
- **`AbortSignal` propagation fixed (`orchestrator.mjs`):** LLM-selected tool calls now pass `{ signal }` into `toolRegistry.execute(call.name, call.arguments, { signal })`; checked both before AND after execution so cancelled tool results can **never** become successful responses.

---

## 2. Stale Approval & Permission Fix ([bridge/brain.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/brain.mjs))

- **Exact bug fixed:** Previously, starting a new user turn aborted `activeAbort` **without** calling `approvalEngine.cancelAll()`, allowing an old `win_focus_window` approval prompt to linger right alongside `"Nimalar qila olasan?"`!
- Now **both** new turns and `interrupt` call `approvalEngine.cancelAll()` immediately.
- Verified read-only policy: `ALLOW_WRITES=false` blocks high-risk writes (`blocked_read_only`), `system_info` never triggers `win_focus_window` or write prompts, and `TOOL_FREE_INTENTS` (`greeting`, `capability_query`, `memory_recall`, `stop_speaking`, `conversation`, `followup`) pass `tools: []` so LLMs **cannot** invoke unrelated OS tools.

---

## 3. Telegram Saved Messages & PowerShell UTF-8 Fixes

- **[bridge/windows/telegram-adapter.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/telegram-adapter.mjs):** Fixed `sendMessage()` dropping **`isSelfChat`** when calling `prepareMessage(...)`. Dry-run verified (`ok: true, dryRun: true, verified: false` — no real contact message sent during tests). Existing HWND/PID ownership checks (`GetWindowThreadProcessId`) preserved intact.
- **[bridge/windows/native-runner.mjs](file:///C:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/native-runner.mjs):** Added `[Console]::InputEncoding = UTF8` and **`$OutputEncoding = [System.Text.Encoding]::UTF8`** alongside `[Console]::OutputEncoding = UTF8` so Uzbek/Russian Unicode strings survive PowerShell 5.1 cleanly without replacement characters (`\uFFFD`).
