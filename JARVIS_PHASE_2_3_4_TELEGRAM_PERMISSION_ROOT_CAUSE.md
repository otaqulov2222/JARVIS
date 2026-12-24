# JARVIS Phase 2.3.4 — Telegram Permission Root Cause Report

**Date:** 2026-12-24  
**Observed Live Failure:** After Telegram Desktop launched and user supplied recipient `"Kozim aka SHERIK"` and message `"salom"`, JARVIS returned:  
`"Telegram orqali xabar yuborish amalga oshirilmadi. Hozirgi o‘qish-rejimida..."`

## 1. Verified Config vs Runtime State

| Source | `allowWrites` | `standingT1Apps` | `telegramDirectSend` |
|---|---|---|---|
| `C:\Users\VAKSINA\.jarvis\permissions.json` (before Phase 2.3.4) | `false` (env) | `true` | **`true`** (`updatedAt: 2026-12-24T06:57:35.593Z`) |
| Live `GET http://127.0.0.1:8787/permissions` (`PID 24176`) | `false` | `true` | **`true`** |

**Conclusion:** The permission store did **NOT** reset `telegramDirectSend` to `false`. Runtime `ApprovalEngine` already had `policyTier === 'TELEGRAM_DIRECT_SEND'` auto-approved independently of `ALLOW_WRITES=false`.

## 2. Actual Root Causes

1. **System prompt contradiction (`bridge/language/uzbek-prompt.mjs:29, 72`):**  
   The system prompt sent to the LLM explicitly stated `"Xavfsizlik holati: faqat o'qish rejimi (ALLOW_WRITES=false). O'zgartirish/o'chirish amallarini bajarmang."` — **without** informing the LLM that `TELEGRAM_DIRECT_SEND=true` (and now scoped `FILE_*` operations) are independently authorized. When a multi-turn Telegram request (`"Kozim aka SHERIK"` → `"salom"`) reached the LLM, the model saw `ALLOW_WRITES=false` and refused with `"Hozirgi o‘qish-rejimida..."`.
2. **Missing idempotency / duplicate-send guard (`bridge/windows/telegram-adapter.mjs`):**  
   Auto-approved `TELEGRAM_DIRECT_SEND` executions had no `approvalId`, so `ToolRegistry._inFlightDispatches` could not block duplicate `(contact, message)` sends within a short window.
3. **Silent `ok: true` masking on tool failure (`bridge/ai/tool-registry.mjs:304`):**  
   When `def.execute()` returned `{ ok: false, code, error }` without throwing (e.g., `duplicate_send_blocked`, `recipient_not_verified`, `stale_window_binding`), `ToolRegistry.execute()` previously wrapped it as `{ ok: true, data: result }`. Fixed to propagate `ok: false` and `error` honestly.
4. **Missing optional `expectedPid`/`expectedHwnd` binding guard (`bridge/windows/telegram-adapter.mjs`):**  
   Added explicit stale window binding check returning `stale_window_binding` when runtime PID/HWND diverges.

## 3. Fixes Applied

- Updated `bridge/language/uzbek-prompt.mjs` and `bridge/ai/orchestrator.mjs` to pass live effective capabilities (`YOQILGAN=[...]`, `BLOKLANGAN=[...]`) into the system prompt on every turn.
- Updated `bridge/windows/telegram-adapter.mjs` with `dedupeWindowMs` idempotency guard (`duplicate_send_blocked`) and `expectedPid`/`expectedHwnd` stale-binding refusal (`stale_window_binding`).
- Updated `bridge/ai/tool-registry.mjs` to propagate `result.ok === false` and `result.error` faithfully.
- Backups preserved at `C:\Users\VAKSINA\.jarvis\backups\phase-2-3-4\`.
