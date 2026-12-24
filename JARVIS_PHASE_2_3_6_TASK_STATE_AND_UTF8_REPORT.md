# JARVIS Phase 2.3.6 — Task State & UTF-8 Report

**Date:** 2026-12-24

## 1. End-to-End Task State Fix (No False `Yakunlangan`!)

| Layer | Change | Result |
|---|---|---|
| [`bridge/ai/orchestrator.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/ai/orchestrator.mjs) | Fast-route Telegram failure returns `taskState: TASK_STATES.FAILED, verified: false, error`. Native tool-call loop tracks `failedToolError` / `verifiedOutcome` and sets `TASK_STATES.FAILED` whenever any tool fails or `telegram_send_message` is unverified. Also returns `selectedProvider`, `actualProvider`, `actualModel`, `failoverOccurred`, `nativeToolCallsReturned`, `toolExecuted`. | **PASS** |
| [`bridge/brain.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/brain.mjs#L959-L970) | Forwards `taskState`, `verified`, `error`, and full provider-consistency metadata inside WebSocket `done` frame. | **PASS** |
| [`src/lib/bridge.ts`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/lib/bridge.ts) | Threads `taskState`, `verified`, and `error` through `ask()` return value (previously discarded!). | **PASS** |
| [`src/App.tsx`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/src/App.tsx#L242-L275) | Maps `FAILED` → `'failed'` (**`Xatolik`**, red badge + error notification), `CANCELLED` → `'cancelled'`, `verified === true` → `'verified'` (**`Tasdiqlangan`**), never hardcoding `'completed'`. | **PASS** |

## 2. End-to-End UTF-8 Encoding Fix (Zero `\uFFFD`)

1. [`bridge/windows/native-runner.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/native-runner.mjs):
   - Switched PowerShell 5.1 invocation to **`-EncodedCommand <utf16le-base64>`** (immune to ACP/OEM codepage & quoting corruption).
   - Accumulates `stdout`/`stderr` as `Buffer[]` and decodes UTF-8 **once** on `close` (eliminates split multi-byte `\uFFFD` corruption).
   - Strips optional leading UTF-8 BOM (`\uFEFF`).
2. [`bridge/windows/telegram-adapter.mjs`](file:///c:/Users/VAKSINA/Desktop/jarvis-main/jarvis-main/bridge/windows/telegram-adapter.mjs):
   - PowerShell returns ASCII-safe `code` values only; all user-facing Uzbek diagnostic strings (`o‘`, `g‘`, `—`) are constructed cleanly in Node.js UTF-8.
3. **Live Windows PowerShell 5.1 UTF-8 Round-Trip Verified (`Phase 2.3.6A`):**
   - `uzLatn`: `'Telegram PID o‘zgardi — xabar yuborilmadi. O‘zbekiston, g‘alaba.'` — exact match, **`0` `\uFFFD`**.
   - `ru`: `'Избранное — Восстановить сообщение'` — exact match, **`0` `\uFFFD`**.
   - `uzCyrl`: `'Сақланган хабарлар — Ўзбекистон'` — exact match, **`0` `\uFFFD`**.
